package nebflow.agent

import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{AgentCommand, ActorRef, Behavior, Behaviors}
import nebflow.core.compact.HistoryArchiver
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.{ContentBlock, Message, MessageRole, PathUtil, SubAgentTask, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * graceful-restart-resume B3/B4 B 项 spec：阻塞型 Subagent 自动复活（与 delegate 同款资格闸）
 * + 父会话悬挂 `Subagent` 调用分流。
 *
 * 用例：
 *  - B1 可续子会话：sweep 经既有 delegate 复活腿复活子会话（资格闸一字不改，候选集扩面）；
 *    父会话的悬挂 `Subagent` 调用**保持等待**（不配 recovered-after-crash），父会话不被
 *    重复派发（resumed 空、零注入）。
 *  - B2 不可续子会话（无可续转录）：不复活、行原样；父会话悬挂调用按 recovered-after-crash
 *    如实收尾（未配对 == 0，计入 truncatedToolCalls）。
 *  - B0 纯函数：`terminateDanglingToolCalls(keepWaiting)` 只收尾等待集之外的调用。
 */
class BlockingSubagentRevivalSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 90.seconds

  private val originalRoot = PathUtil.dataRoot

  private val props = List(
    "nebflow.delegate.revival.enabled",
    "nebflow.startup.recovery.manual",
    "nebflow.root.resume.enabled",
    "nebflow.root.resume.bootCap",
    "nebflow.root.resume.maxAgeMs"
  )

  override def beforeEach(context: munit.BeforeEach): Unit = props.foreach(sys.props.remove)
  override def afterEach(context: munit.AfterEach): Unit = props.foreach(sys.props.remove)

  override def afterAll(): Unit =
    nebflow.core.ask.AskGatewayServices.uninstall()
    PathUtil.setDataRoot(originalRoot)
    nebflow.core.LlmLogWriter.setEnabled(true)

  nebflow.core.LlmLogWriter.setEnabled(false)

  /** LLM stream that never ends: the revived child stays live (row stays running). */
  private val hangLlm = new nebflow.shared.LlmHandle[IO]:
    def send(req: nebflow.shared.LlmRequest): IO[nebflow.shared.LlmResponse] =
      IO.raiseError(new RuntimeException("send not expected"))
    def sendStream(
      req: nebflow.shared.LlmRequest,
      onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
    ) =
      fs2.Stream.never[IO]

  private final case class Capture(system: nebflow.actor.ActorSystem, received: Ref[IO, List[AgentCommand]])

  private def captureBehavior(capture: Capture): Behavior[AgentCommand] =
    Behaviors.receiveMessage[AgentCommand] { msg =>
      capture.received.update(_ :+ msg).as(captureBehavior(capture))
    }

  private def depsOf(
    store: SessionStore,
    capture: Capture,
    waitMap: Map[String, Set[String]]
  ): RootSessionRevival.Deps =
    RootSessionRevival.Deps(
      store,
      sid =>
        capture.system
          .spawn(captureBehavior(capture), s"agent-$sid")
          .asInstanceOf[IO[ActorRef[AgentCommand]]],
      waitMap
    )

  private final case class Fx(
    store: SubAgentTaskStore,
    sessionStore: SessionStore,
    resources: SharedResources,
    system: nebflow.actor.ActorSystem,
    tmp: os.Path,
    seat: os.Path
  )

  private def withFx(name: String)(body: Fx => IO[Unit]): Unit =
    val tmp = os.temp.dir(prefix = s"blocking-revival-$name")
    val seat = os.temp.dir(prefix = s"blocking-seat-$name")
    PathUtil.setDataRoot(tmp / "data")
    val system = nebflow.actor.ActorSystem(s"blocking-revival-$name-${java.util.UUID.randomUUID().toString.take(6)}")
    os.makeDir.all(tmp / "sessions")
    val io =
      ExecutionCommitStore.resource((tmp / "sessions").toNIO).use { authority =>
        for
          dispatcher <- Dispatcher.parallel[IO].allocated.map(_._1)
          rateLimiter <- RateLimiter.create()
          tracker <- FileChangeTracker.create(os.pwd.toString)
          fileLocks <- FileLockManager.create
          thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
          modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
          voiceMuted <- Ref.of[IO, Boolean](false)
          sessionStore = SessionStore(tmp / "sessions", tmp / "tasks")
          store = new SubAgentTaskStore(tmp / "subagent-tasks")
          resources = SharedResources(
            llm = hangLlm,
            dispatcher = dispatcher,
            sessionStore = sessionStore,
            projectRoot = os.pwd,
            thinkingConfigRef = thinkingRef,
            rateLimiter = rateLimiter,
            fileChangeTracker = tracker,
            contextWindow = 100_000,
            agentLibrary = new AgentLibrary(tmp / "agents"),
            taskStore = FileTaskStore,
            historyArchiver = HistoryArchiver.fileSystem(tmp / "archives"),
            fileLockManager = fileLocks,
            sessionModelOverrides = modelOverrides,
            providerRegistry = null,
            healthMonitor = ProviderHealthMonitor(null),
            actorSystem = system,
            subAgentTaskStore = store,
            voiceMutedRef = voiceMuted,
            executionCommitPort = authority
          )
          _ <- body(Fx(store, sessionStore, resources, system, tmp, seat))
        yield ()
      }
    try io.unsafeRunSync()
    finally
      system.stopAll.attempt.void.unsafeRunSync()
      nebflow.core.delegate.DelegateIndex.unsafeResetForTests()
      nebflow.core.ask.AskGatewayServices.uninstall()
      PathUtil.setDataRoot(originalRoot)
      nebflow.testsupport.SpecCleanup.removeTree(tmp)
      nebflow.testsupport.SpecCleanup.removeTree(seat)

  private def sweepWith(fx: Fx) =
    SubAgentStartupRecovery.sweep(
      fx.store,
      fx.sessionStore,
      Some(SubAgentStartupRecovery.RevivalDeps(fx.resources, fx.system, None))
    )

  /** 与 `BlockingSubagent` spawn 点写入的座位记录同形（B3/B4）。 */
  private def seatRecord(
    childId: String,
    parentSid: String,
    cwd: String
  ): nebflow.core.delegate.DelegateRegistry.Record =
    nebflow.core.delegate.DelegateRegistry.Record(
      id = childId,
      executor = nebflow.core.executor.ExecutorRegistry.DefaultId,
      cwd = cwd,
      project = None,
      taskId = None,
      parentSessionId = parentSid,
      title = "blocking probe",
      createdAt = System.currentTimeMillis() - 60_000L,
      projectWorkspace = Some(cwd)
    )

  private def blockingRow(childId: String, parentSid: String, callId: String): SubAgentTask =
    SubAgentTask(
      taskId = childId,
      parentSessionId = parentSid,
      agentName = "subagent",
      prompt = "probe the workspace",
      description = "blocking probe",
      status = "running",
      retryCount = 0,
      spawnedAt = System.currentTimeMillis() - 60_000L,
      completedAt = None,
      lastError = None,
      source = "subagent",
      toolCallId = Some(callId)
    )

  private def danglingParentTranscript(callId: String): List[Message] = List(
    Message(MessageRole.User, Left("spawn a blocking subagent")),
    Message(
      MessageRole.Assistant,
      Right(List(ContentBlock.ToolUse(callId, "Subagent", JsonObject("prompt" -> "probe".asJson))))
    )
  )

  private def unpairedToolUses(messages: List[Message]): List[String] =
    val answered: Set[String] = messages
      .collect { case Message(MessageRole.User, Right(blocks), _, _, _, _) =>
        blocks.collect { case ContentBlock.ToolResult(id, _, _) => id }
      }
      .flatten
      .toSet
    messages.collect { case Message(MessageRole.Assistant, Right(blocks), _, _, _, _) =>
      blocks.collect { case ContentBlock.ToolUse(id, _, _, _) if !answered.contains(id) => id }
    }.flatten

  private def toolResultsOf(messages: List[Message]): List[ContentBlock.ToolResult] =
    messages.collect { case Message(MessageRole.User, Right(blocks), _, _, _, _) =>
      blocks.collect { case r: ContentBlock.ToolResult => r }
    }.flatten

  // ── B0 纯函数 ──────────────────────────────────────────────────────────────

  test("B0 terminateDanglingToolCalls(keepWaiting) leaves waiting ids unpaired and settles the rest") {
    val callA = "call-sub-a"
    val callB = "call-sub-b"
    val ts = List(
      Message(MessageRole.User, Left("two calls")),
      Message(
        MessageRole.Assistant,
        Right(
          List(
            ContentBlock.ToolUse(callA, "Subagent", JsonObject("prompt" -> "a".asJson)),
            ContentBlock.ToolUse(callB, "Subagent", JsonObject("prompt" -> "b".asJson))
          )
        )
      )
    )
    val (repaired, terminated) = SubagentCrashRecovery.terminateDanglingToolCalls(ts, keepWaiting = Set(callA))
    assertEquals(terminated.map(_._2), List(callB), "only the non-waiting call is settled")
    assertEquals(unpairedToolUses(repaired), List(callA), "the waiting call stays dangling")
    val results = toolResultsOf(repaired)
    assertEquals(results.map(_.toolUseId), List(callB))
    assert(results.forall(r => r.isError.contains(true) && r.content.contains("recovered-after-crash")))
  }

  // ── B1 可续子会话 → 复活；父调用保持等待；父不重复派发 ───────────────────────

  test(
    "B1 resumable blocking subagent revives via the existing delegate leg; parent dangling Subagent call stays waiting (no recovered-after-crash) and the parent is not re-dispatched"
  ) {
    withFx("b1") { fx =>
      val system = nebflow.actor.ActorSystem("blocking-revival-b1-cap")
      Ref.of[IO, List[AgentCommand]](Nil).flatMap { received =>
        val capture = Capture(system, received)
        (for
          parent <- fx.sessionStore.createSession("Nebula parent", agentName = Some("Nebula"))
          callId = "call-sub-1"
          child = "subagent-a1b2c3d4"
          parentTs = danglingParentTranscript(callId)
          _ <- fx.sessionStore.saveMessagesForSession(parent.id, parentTs)
          _ <- fx.sessionStore.flushPendingMessages
          _ <- fx.store.recordTask(blockingRow(child, parent.id, callId))
          _ <- IO(nebflow.core.delegate.DelegateRegistry.put(seatRecord(child, parent.id, fx.seat.toString)))
          // 可续转录（delegate 复活腿的准入形态：非空 + 无未知工具结局）
          _ <- fx.sessionStore.saveMessagesForSession(
            child,
            List(
              Message(MessageRole.User, Left("probe the workspace")),
              Message(MessageRole.Assistant, Left("partial work"))
            )
          )
          _ <- fx.sessionStore.flushPendingMessages
          // 资格闸（一字不改）+ delegate 复活腿
          report <- sweepWith(fx)
          _ = assertEquals(
            report.revived,
            List(child),
            s"blocking subagent must revive through the gate (report=${report.summary}, skipped=${report.revivalSkipped})"
          )
          row <- fx.store.loadTasks(parent.id).map(_.find(_.taskId == child).get)
          _ = assertEquals(row.source, "subagent", "the task row keeps source=subagent")
          _ = assertEquals(row.status, "running")
          _ = assertEquals(row.revivalCount, Some(1), "revival budget accounted once")
          _ = assert(row.revivedAt.isDefined)
          live <- fx.resources.agentRegistry.get.map(_.get(child))
          _ = assert(live.isDefined, "the revived blocking child is live")
          waitMap <- SubAgentStartupRecovery.waitingBlockingSubagentCalls(fx.store, report.revived.toSet)
          _ = assertEquals(waitMap, Map(parent.id -> Set(callId)))
          // 父会话 boot 收尾：悬挂调用保持等待、父会话不续跑不重复派发
          resumed <- RootSessionRevival.resumeAll(depsOf(fx.sessionStore, capture, waitMap), includeBoundaryTail = true)
          _ = assertEquals(resumed, Nil, "parent is not auto-resumed")
          dispatched <- capture.received.get
          _ = assertEquals(dispatched, Nil, "parent / child are not re-dispatched")
          parentAfter <- fx.sessionStore.loadMessagesForSession(parent.id)
          _ = assertEquals(unpairedToolUses(parentAfter), List(callId), "the Subagent call stays waiting")
          _ = assertEquals(
            toolResultsOf(parentAfter).map(_.toolUseId),
            Nil,
            "no recovered-after-crash result is written for the revived child's call"
          )
          _ = assert(
            !parentAfter
              .flatMap(_.content.toOption.getOrElse(Nil))
              .collect { case ContentBlock.Text(t) => t }
              .mkString
              .contains("recovered-after-crash"),
            "no crash-settle text on the parent"
          )
          counts = RootSessionRevival.lastBootCounts
          _ = assertEquals(counts.truncatedToolCalls, 0, "waiting calls are not counted as truncated")
        yield ()).guarantee(system.stopAll.attempt.void)
      }
    }
  }

  // ── B2 不可续子会话 → 不复活；父调用照常 recovered-after-crash 收尾 ─────────

  test(
    "B2 unresumable blocking subagent (empty transcript) is not revived; the parent dangling Subagent call is settled recovered-after-crash"
  ) {
    withFx("b2") { fx =>
      val system = nebflow.actor.ActorSystem("blocking-revival-b2-cap")
      Ref.of[IO, List[AgentCommand]](Nil).flatMap { received =>
        val capture = Capture(system, received)
        (for
          parent <- fx.sessionStore.createSession("Nebula parent", agentName = Some("Nebula"))
          callId = "call-sub-2"
          child = "subagent-deadbeef"
          parentTs = danglingParentTranscript(callId)
          _ <- fx.sessionStore.saveMessagesForSession(parent.id, parentTs)
          _ <- fx.sessionStore.flushPendingMessages
          _ <- fx.store.recordTask(blockingRow(child, parent.id, callId))
          _ <- IO(nebflow.core.delegate.DelegateRegistry.put(seatRecord(child, parent.id, fx.seat.toString)))
          // 子会话无可续转录（从未落盘）⇒ 不进候选集、不复活
          report <- sweepWith(fx)
          _ = assertEquals(report.revived, Nil, s"no resumable transcript ⇒ no revival (${report.summary})")
          row <- fx.store.loadTasks(parent.id).map(_.find(_.taskId == child).get)
          _ = assertEquals(row.status, "running", "blocking row is left as-is (not salvaged by the delegate chain)")
          _ = assertEquals(row.revivalCount, None)
          live <- fx.resources.agentRegistry.get.map(_.contains(child))
          _ = assert(!live, "no actor spawned for an unresumable child")
          waitMap <- SubAgentStartupRecovery.waitingBlockingSubagentCalls(fx.store, report.revived.toSet)
          _ = assertEquals(waitMap, Map.empty[String, Set[String]])
          resumed <- RootSessionRevival.resumeAll(depsOf(fx.sessionStore, capture, waitMap), includeBoundaryTail = true)
          _ = assertEquals(resumed, Nil, "parent is not auto-resumed")
          dispatched <- capture.received.get
          _ = assertEquals(dispatched, Nil, "no duplicate dispatch")
          parentAfter <- fx.sessionStore.loadMessagesForSession(parent.id)
          _ = assertEquals(unpairedToolUses(parentAfter), Nil, "parent dangling call is settled (unpaired == 0)")
          results = toolResultsOf(parentAfter)
          _ = assertEquals(results.map(_.toolUseId), List(callId), "exactly one result for the Subagent call")
          _ = assert(
            results.forall(r => r.isError.contains(true) && r.content.contains("recovered-after-crash")),
            s"settled result carries the recovered-after-crash token: $results"
          )
          counts = RootSessionRevival.lastBootCounts
          _ = assertEquals(counts.truncatedToolCalls, 1, "the settled call is counted as truncated")
        yield ()).guarantee(system.stopAll.attempt.void)
      }
    }
  }

end BlockingSubagentRevivalSpec
