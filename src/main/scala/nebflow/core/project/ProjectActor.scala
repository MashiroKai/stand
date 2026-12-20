package nebflow.core.project

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.actor.*
import nebflow.core.AgentRuntimePort
import nebflow.shared.NebflowLogger

/**
 * ProjectActor —— 每项目一个的常驻 actor（#5195 裁剪：生命周期面 + 项目级事件帧）。
 *
 * 节点引擎 / Flow Map / 分发器（TriggerDispatcher）已随 #5195 节点引擎整面退役；
 * 本对象保留项目挂载面的生命周期骨架（Shutdown → Behaviors.stopped）与项目级事件帧
 * 构造单点（projectCreated / projectArchived / projectDescriptionUpdated /
 * projectUnmounted / projectRemounted）。
 */

/** Project 运行时（项目挂载面入口；store/engine/board 已随节点引擎退役删除）。 */
case class ProjectRuntime(
  project: ProjectDef,
  system: ActorSystem,
  resources: AgentRuntimePort,
  actorRef: Option[ActorRef[ProjectActor.ProjectCommand]] = None
)

/** 全局注册表：project name → runtime。 */
object ProjectRuntimeRegistry:
  private val logger = NebflowLogger.forName("stand.project.registry")
  private val runtimes = Ref.unsafe[IO, Map[String, ProjectRuntime]](Map.empty)

  def register(rt: ProjectRuntime): IO[Unit] = runtimes.update(_ + (rt.project.name -> rt))
  def unregister(name: String): IO[Unit] = runtimes.update(_ - name)

  def rename(oldName: String, updatedProject: ProjectDef): IO[Unit] =
    runtimes.update { m =>
      m.get(oldName)
        .orElse(m.values.find(rt => rt.project.name.equalsIgnoreCase(oldName) || ProjectStore.effectiveId(rt.project) == ProjectStore.effectiveId(updatedProject)))
        .fold(m) { rt =>
          (m - rt.project.name) + (updatedProject.name -> rt.copy(project = updatedProject))
        }
    }

  /**
   * 取项目运行时：精确 key 匹配优先（无回归），否则对 project.name 做
   * equalsIgnoreCase 兜底，再兜底匹配不可变项目 ID（`ProjectStore.effectiveId`）。
   */
  def get(name: String): IO[Option[ProjectRuntime]] =
    val clean = Option(name).map(_.trim).getOrElse("")
    runtimes.get.map { m =>
      m.get(name)
        .orElse(m.values.find(_.project.name.equalsIgnoreCase(clean)))
        .orElse(m.values.find(rt => clean.nonEmpty && ProjectStore.effectiveId(rt.project) == clean))
    }
  def all: IO[List[ProjectRuntime]] = runtimes.get.map(_.values.toList)
  def clear: IO[Unit] = runtimes.set(Map.empty)

  /**
   * 启动自动挂载：磁盘已有项目 → 幂等挂载。#46 fail-soft：单项目失败记 WARN 跳过；
   * 设备离线/未知原因登记 DeferredDeviceMounts 待补挂。
   */
  def mountAll(
    projects: List[ProjectDef],
    rootSessionId: String,
    system: ActorSystem,
    resources: AgentRuntimePort,
    wsSend: Option[Json => IO[Unit]] = None,
    skipStaleReap: Boolean = false
  ): IO[Int] =
    projects.foldLeft(IO.pure(0)) { (acc, pd) =>
      acc.flatMap { n =>
        get(pd.name).flatMap {
          case Some(_) => IO.pure(n)
          case None =>
            mount(pd, system, resources, wsSend, rootSessionId, skipStaleReap = skipStaleReap)
              .as(n + 1)
              .handleErrorWith(e =>
                logger.warn(s"Project '${pd.name}' mount skipped: ${e.getMessage}") *>
                  DeferredDeviceMounts.onMountRefused(pd, e) *>
                  IO.pure(n)
              )
        }
      }
    }

  /** 挂载项目：spawn actor + 注册 runtime（幂等，已挂载直接返回）。 */
  def mount(
    project: ProjectDef,
    system: ActorSystem,
    resources: AgentRuntimePort,
    wsSend: Option[Json => IO[Unit]],
    rootSessionId: String,
    ttlDisplayMs: Long = 86_400_000L,
    ttlCheckIntervalSec: Int = 30,
    skipStaleReap: Boolean = false,
    dispatcherIdleWindowMs: Option[Long] = None,
    dispatcherLifecycleAnchorTaskTerminal: Option[Boolean] = None,
    dispatcherMaxConcurrentSessions: Option[Int] = None
  ): IO[ProjectRuntime] =
    get(project.name).flatMap {
      case Some(rt) => IO.pure(rt)
      case None if ProjectStore.deviceOrigin(project).isDefined =>
        DeviceProjectMount.prepare(project, resources).flatMap { _ =>
          mountAtWorkspace(project, system, resources, rootSessionId)
        }
      case None =>
        mountAtWorkspace(project, system, resources, rootSessionId)
    }

  private def mountAtWorkspace(
    project: ProjectDef,
    system: ActorSystem,
    resources: AgentRuntimePort,
    rootSessionId: String
  ): IO[ProjectRuntime] =
    for
      // M4：`notify.quietMs` 配置键校验单点随挂载保留（超限可行动报错 fail-fast；
      // 键名对外冻结）。
      _ <- IO.fromEither(
        NotifyPolicy
          .parseQuietMs(project.notifyConfig.flatMap(_.quietMs))
          .leftMap(msg => new RuntimeException(s"Project '${project.name}' config rejected: $msg"))
      )
      actorRef <- system.spawn(
        ProjectActor(
          ProjectActor.ProjectConfig(
            project = project,
            system = system,
            resources = resources,
            rootSessionId = rootSessionId
          )
        ),
        s"project-${project.name.take(20)}"
      )
      rt = ProjectRuntime(project, system, resources, Some(actorRef))
      _ <- register(rt)
    yield rt

end ProjectRuntimeRegistry

object ProjectActor:
  private val logger = NebflowLogger.forName("stand.project.actor")

  // ============================================================
  // 项目级事件帧（单点构造）
  // ============================================================

  def projectCreatedFrame(
    pd: ProjectDef,
    mounted: Boolean,
    bots: List[nebflow.core.BotRecord] = Nil
  ): Json =
    Json.obj(
      "type" -> "projectCreated".asJson,
      "project" -> pd.name.asJson,
      "row" -> Json.obj(
        "name" -> pd.name.asJson,
        "workspace" -> pd.workspace.asJson,
        "agentFile" -> pd.agentFile.asJson,
        "description" -> pd.description.asJson,
        "createdAt" -> pd.createdAt.asJson,
        "origin" -> pd.origin
          .fold(Json.Null)(o => Json.obj("device" -> o.device.asJson, "path" -> o.path.asJson)),
        "device" -> ProjectStore.effectiveDevice(pd).asJson,
        "local" -> ProjectStore.isLocalDevice(pd).asJson,
        "botIds" -> bots.map(_.id).asJson,
        "botNames" -> bots.map(_.name).asJson,
        "bots" -> bots
          .map(b =>
            Json.obj(
              "id" -> b.id.asJson,
              "name" -> b.name.asJson,
              "isDefault" -> b.isDefault.asJson
            )
          )
          .asJson
      ),
      "mounted" -> mounted.asJson
    )

  def projectArchivedFrame(name: String, archivedAt: Long): Json =
    Json.obj(
      "type" -> "projectArchived".asJson,
      "project" -> name.asJson,
      "archivedAt" -> archivedAt.asJson
    )

  def projectDescriptionUpdatedFrame(name: String, description: String, updatedAt: Long): Json =
    Json.obj(
      "type" -> "projectDescriptionUpdated".asJson,
      "project" -> name.asJson,
      "description" -> description.asJson,
      "updatedAt" -> updatedAt.asJson
    )

  def projectUnmountedFrame(name: String, unmountedAt: Long): Json =
    Json.obj(
      "type" -> "projectUnmounted".asJson,
      "project" -> name.asJson,
      "unmountedAt" -> unmountedAt.asJson
    )

  def projectRemountedFrame(pd: ProjectDef, remountedAt: Long): Json =
    Json.obj(
      "type" -> "projectRemounted".asJson,
      "project" -> pd.name.asJson,
      "row" -> Json.obj(
        "name" -> pd.name.asJson,
        "workspace" -> pd.workspace.asJson,
        "agentFile" -> pd.agentFile.asJson,
        "description" -> pd.description.asJson,
        "createdAt" -> pd.createdAt.asJson,
        "origin" -> pd.origin
          .fold(Json.Null)(o => Json.obj("device" -> o.device.asJson, "path" -> o.path.asJson)),
        "device" -> ProjectStore.effectiveDevice(pd).asJson
      ),
      "remountedAt" -> remountedAt.asJson
    )

  /** 项目对话指令面（裁剪后只剩生命周期 Shutdown；分发器/答案重入/TTL/取消均已退役）。 */
  enum ProjectCommand:
    case Shutdown
  end ProjectCommand

  val SourceTask: String = "task"
  val SourceDispatch: String = "dispatch"
  val DispatcherAgentName = "project-dispatcher"

  /**
   * 分发器会话 id 前缀（sessionId = "dispatcher-<uuid8>"）。读侧兼容字面量保留：
   * 历史转录与存量面板/AgentControl 行仍按此前缀识别（#5195 后无新生产点）。
   */
  val DispatcherSessionPrefix = "dispatcher-"

  case class ProjectConfig(
    project: ProjectDef,
    system: ActorSystem,
    resources: AgentRuntimePort,
    rootSessionId: String
  )

  def apply(cfg: ProjectConfig): Behavior[ProjectCommand] =
    Behaviors.receiveMessage {
      case ProjectCommand.Shutdown => IO.pure(Behaviors.stopped[ProjectCommand])
    }
end ProjectActor
