package nebflow.core.tools

import cats.effect.IO
import cats.syntax.all.*
import io.circe.JsonObject
import nebflow.core.entity.BuiltinAgents
import nebflow.core.project.*

/** Test-only node fixture used by engine specs after the retired NodeEdit tool was deleted.
 *  Builds a NodeDef straight into the store (no tool validation / no receipt text contract),
 *  wires edges through the surviving NodeTools helpers, and starts entry nodes the same way
 *  the engine expects. */
object TestNodeEdit:
  def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    NodeTools.resolveRuntime(input("project").flatMap(_.asString), ctx).flatMap {
      case Left(err) => IO.pure(Left(ToolError(err)))
      case Right(rt) =>
        val nodename = input("nodename").flatMap(_.asString).getOrElse("")
        rt.store.snapshot.flatMap { snap =>
          snap.nodes.values.find(_.name == nodename) match
            case Some(existing) => editExisting(rt, existing, input)
            case None => createNode(rt, nodename, input)
        }
    }

  private def createNode(rt: ProjectRuntime, nodename: String, input: JsonObject): IO[Either[ToolError, String]] =
    val nodeId = s"n-${java.util.UUID.randomUUID().toString.take(8)}"
    val task = input("task").flatMap(_.asString)
    val description = input("description").flatMap(_.asString).map(_.trim)
    val descriptionLong = input("descriptionLong").flatMap(_.asString).map(_.trim)
    val plugins = input("plugins").flatMap(_.asArray).toList.flatten.flatMap(_.asString)
    val inIds = NodeTools.parseIn(input("in")).getOrElse(Nil)
    val depsIds = NodeTools.parseIn(input("deps")).getOrElse(Nil)
    val outEdges = NodeTools.parseOut(input("out")).getOrElse(Nil)
    val notifyPolicy = input("notify").flatMap(_.asString)
    val notifyDispatcher = input("notifyDispatcher").flatMap(_.asBoolean).getOrElse(false)
    val role = input("role").flatMap(_.asString).getOrElse(NodeRoles.Task)
    val chainId = input("chainId").flatMap(_.asString)
    val now = System.currentTimeMillis()
    val node = NodeDef(
      id = nodeId,
      name = nodename,
      agent = BuiltinAgents.ExecutorName,
      task = task,
      description = description,
      descriptionLong = descriptionLong,
      deps = depsIds,
      notifyDispatcher = notifyDispatcher,
      notifyPolicy = notifyPolicy,
      out = OutEdge.canonical(outEdges),
      status = if task.isDefined && inIds.isEmpty then NodeLifecycle.Pending else NodeLifecycle.Wiring,
      plugins = plugins,
      role = role,
      chainId = chainId,
      createdAt = now
    )
    rt.store.combinedNodes.flatMap { chainBefore =>
      rt.store
        .mutateWithResult { s =>
          val withNode = s.copy(nodes = s.nodes + (nodeId -> node))
          val insNodes = inIds.foldLeft(withNode.nodes)((acc, upId) => NodeTools.appendEdgeTo(acc, upId, nodeId))
          val withIns = withNode.copy(nodes = insNodes)
          val withInList = inIds.foldLeft(withIns) { (acc, upId) =>
            acc.nodes.get(nodeId) match
              case Some(n) => acc.copy(nodes = acc.nodes.updated(nodeId, n.copy(in = (n.in :+ upId).distinct)))
              case None => acc
          }
          val outNodes = outEdges.foldLeft(withInList.nodes)((acc, e) =>
            if e.to != OutEdge.RootTarget && !OutEdge.isLoopEdge(e) then
              OutEdge.resolveTargetId(acc, e.to) match
                case Some(tid) =>
                  acc.get(tid) match
                    case Some(tn) => acc.updated(tid, tn.copy(in = (tn.in :+ nodeId).distinct))
                    case None => acc
                case None => acc
            else acc
          )
          val nodesAfter = outNodes.updated(nodeId, outNodes(nodeId).copy(out = OutEdge.canonical(outEdges)))
          (s.copy(nodes = nodesAfter), NodeTools.createdEdgeViews(nodeId, s.nodes, nodesAfter))
        }
        .flatMap { case (s, edgeViews) =>
          FlowMapEventLog.appendEdgeChanges(rt.project.workspace, rt.project.name, edgeViews) *>
            rt.engine.emitCreated(s.nodes(nodeId)) *>
            NodeTools.emitWiringUpdates(rt, inIds ++ outEdges.map(_.to).filterNot(_ == OutEdge.RootTarget)) *>
            NodeTools.runDetached(rt, s"deliver retained upstream results -> $nodeId")(
              inIds.traverse_ { upId =>
                rt.store.findNode(upId).flatMap {
                  case Some(up) if up.result.isDefined && NodeLifecycle.Terminal.contains(up.status) =>
                    if s.nodes(nodeId).merge && up.status == NodeLifecycle.Failed then IO.unit
                    else rt.engine.deliverOutTo(up, nodeId, up.result.get)
                  case _ => IO.unit
                }
              }
            ) *>
            (if !(task.isDefined && inIds.isEmpty) then
               NodeTools.runDetached(rt, s"D1-deps settle -> $nodeId")(
                 rt.store.getNode(nodeId).flatMap {
                   case Some(n)
                       if (n.status == NodeLifecycle.Wiring || n.status == NodeLifecycle.Pending)
                         && n.in.forall(n.deliveredTo.contains) =>
                     rt.engine.depsSatisfied(n).flatMap(ok => if ok then rt.engine.startNode(n.id) else IO.unit)
                   case _ => IO.unit
                 }
               )
             else IO.unit) *>
            (if task.isDefined && inIds.isEmpty then
               NodeTools.runDetached(rt, s"start entry node $nodeId")(rt.engine.startNode(nodeId))
             else IO.unit) *>
            NodeTools.emitChainMembershipChanges(rt, chainBefore) *>
            IO.pure(
              Right(
                s"Node '$nodename' ($nodeId) created" +
                  (if outEdges.isEmpty then "\\n" + NodeTools.wiringGapHint(nodename, nodeId).mkString("\\n") else "")
              )
            )
        }
    }

  private def editExisting(
    rt: ProjectRuntime,
    existing: NodeDef,
    input: JsonObject
  ): IO[Either[ToolError, String]] =
    val notifyFlagInput = input("notifyDispatcher").flatMap(_.asBoolean)
    if notifyFlagInput.isDefined && !Set(NodeLifecycle.Wiring, NodeLifecycle.Pending, NodeLifecycle.Running).contains(existing.status) then
      IO.pure(
        Left(
          ToolError(
            s"notifyDispatcher can only be set or withdrawn before completion (wiring/pending/running) — " +
              s"node '${existing.name}' is ${existing.status}"
          )
        )
      )
    else
      editExistingInDomain(rt, existing, input)

  private def editExistingInDomain(
    rt: ProjectRuntime,
    existing: NodeDef,
    input: JsonObject
  ): IO[Either[ToolError, String]] =
    val pluginsOpt = input("plugins").flatMap(_.asArray).map(_.flatMap(_.asString).toList)
    val inRefs = NodeTools.parseIn(input("in")).getOrElse(Nil)
    val outChange = input("out").flatMap(_.asString)
    val oldOutTargets = existing.out.map(_.to).filterNot(_ == OutEdge.RootTarget)
    for
      snap0 <- rt.store.snapshot
      resolvedIns = inRefs.flatMap { ref =>
        if snap0.nodes.contains(ref) then Some(ref)
        else snap0.nodes.values.find(_.name == ref).map(_.id)
      }
      updated = existing.copy(
        task = input("task").flatMap(_.asString).orElse(existing.task),
        description = input("description").flatMap(_.asString).map(_.trim).orElse(existing.description),
        descriptionLong = input("descriptionLong").flatMap(_.asString).map(_.trim).orElse(existing.descriptionLong),
        plugins = pluginsOpt.getOrElse(existing.plugins),
        notifyDispatcher = input("notifyDispatcher").flatMap(_.asBoolean).getOrElse(existing.notifyDispatcher),
        notifyPolicy = input("notify").flatMap(_.asString).orElse(existing.notifyPolicy),
        role = input("role").flatMap(_.asString).getOrElse(existing.role),
        chainId = input("chainId").flatMap(_.asString).orElse(existing.chainId),
        in = (existing.in ++ resolvedIns).distinct
      )
      _ <- rt.store.mutate { s =>
        val withFields = s.nodes.updated(existing.id, updated)
        val wired = resolvedIns.foldLeft(withFields)((acc, upId) => NodeTools.appendEdgeTo(acc, upId, existing.id))
        s.copy(nodes = wired)
      }
      _ <- outChange match
        case Some(raw) =>
          val parsed = NodeTools.parseOut(Some(io.circe.Json.fromString(raw))).getOrElse(Nil)
          NodeTools.setOut(rt, existing.id, parsed)
        case None => IO.unit
      fresh <- rt.store.snapshot
      cur = fresh.nodes.getOrElse(existing.id, updated)
      touched = (resolvedIns ++ oldOutTargets ++ cur.out.map(_.to).filterNot(_ == OutEdge.RootTarget)).distinct
        .filterNot(_ == existing.id)
        .flatMap { ref =>
          if fresh.nodes.contains(ref) then Some(ref)
          else fresh.nodes.values.find(_.name == ref).map(_.id)
        }
      _ <- rt.engine.emitUpdated(cur)
      _ <- NodeTools.emitWiringUpdates(rt, touched)
      _ <- NodeTools.runDetached(rt, s"deliver retained upstream results -> ${existing.id}")(
        resolvedIns.traverse_ { upId =>
          rt.store.findNode(upId).flatMap {
            case Some(up) if up.result.isDefined && NodeLifecycle.Terminal.contains(up.status) =>
              rt.engine.deliverOutTo(up, existing.id, up.result.get)
            case _ => IO.unit
          }
        }
      )
      _ <- (outChange.isDefined && existing.result.isDefined && NodeLifecycle.Terminal.contains(existing.status)) match
        case true =>
          val hadRoot = existing.out.exists(_.to == OutEdge.RootTarget)
          val newlyWired = cur.out
            .filterNot(OutEdge.isLoopEdge)
            .filter(e =>
              if e.to == OutEdge.RootTarget then !hadRoot
              else !oldOutTargets.contains(e.to)
            )
            .map(e =>
              if e.to == OutEdge.RootTarget then e
              else
                fresh.nodes.get(e.to) match
                  case Some(_) => e
                  case None =>
                    fresh.nodes.values.find(_.name == e.to).map(n => e.copy(to = n.id)).getOrElse(e)
            )
          if newlyWired.isEmpty then IO.unit
          else
            NodeTools.runDetached(rt, s"deliver retained result ${existing.id} -> ${newlyWired.map(_.to).mkString(",")}")(
              newlyWired.traverse_(e => rt.engine.deliverOutTo(existing, e.to, existing.result.get))
            )
        case false => IO.unit
    yield Right(s"Node '${existing.name}' (${existing.id}) edited")
