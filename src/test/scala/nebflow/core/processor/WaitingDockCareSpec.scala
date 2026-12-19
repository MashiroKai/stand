package nebflow.core.processor

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{ActorRef, ActorSystem, AgentCommand, AgentEvent, AgentKind, AgentRecord, AgentStatus, Behavior}
import nebflow.agent.{AgentLibrary, SharedResources, SubAgentTaskStore}
import nebflow.core.compact.HistoryArchiver
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.gateway.WsHub
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.{
  FallbackAttempt,
  LlmHandle,
  LlmRequest,
  LlmResponse,
  PathUtil,
  StreamChunk,
  SubAgentTask,
  ThinkingConfig
}

import scala.concurrent.duration.*

/**
 * 旧 Waiting 停靠看护死代码已删除。本 spec 保留零动作负控：
 * 无论停靠 actor 死活，扫描都不翻任务台账、不投 root、不广播 WS；
 * 活停靠也不因 lastActivityMs 过旧被 Stop。真正的 delegate 待命由
 * DelegateStandbyWatch 按 standbySince 看护。
 */
class WaitingDockCareSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 60.seconds

  private val watchdogLogTmp: os.Path = os.temp.dir(prefix = "waiting-dock-care-events")

  private val tempRoot: os.Path = os.pwd / "target" / "test-waiting-dock-care"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot)

  override def beforeAll(): Unit = WatchdogEventLog.setLogDirForTest(watchdogLogTmp.toNIO)

  override def afterAll(): Unit =
    WatchdogEventLog.resetLogDirForTest()
    PathUtil.setDataRoot(originalRoot)

  private def fakeLlm: LlmHandle[IO] = new LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
    ): fs2.Stream[IO, StreamChunk] = fs2.Stream.empty

  private def mkResources(system: ActorSystem): IO[SharedResources] =
    for
      dispatcher <- cats.effect.std.Dispatcher.parallel[IO].allocated.map(_._1)
      rateLimiter <- RateLimiter.create()
      tracker <- FileChangeTracker.create(os.pwd.toString)
      fileLocks <- FileLockManager.create
      thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
      modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
      voiceMuted <- Ref.of[IO, Boolean](false)
      sessionStore = SessionStore(tempRoot / "sessions", tempRoot / "tasks")
      store = new SubAgentTaskStore(tempRoot / "subagent-tasks")
    yield SharedResources(
      llm = fakeLlm,
      dispatcher = dispatcher,
      sessionStore = sessionStore,
      projectRoot = os.pwd,
      thinkingConfigRef = thinkingRef,
      rateLimiter = rateLimiter,
      fileChangeTracker = tracker,
      contextWindow = 100_000,
      agentLibrary = new AgentLibrary(tempRoot / "agents"),
      taskStore = FileTaskStore,
      historyArchiver = HistoryArchiver.fileSystem(tempRoot / "archives"),
      fileLockManager = fileLocks,
      sessionModelOverrides = modelOverrides,
      providerRegistry = null,
      healthMonitor = ProviderHealthMonitor(null),
      actorSystem = system,
      subAgentTaskStore = store,
      voiceMutedRef = voiceMuted
    )

  private def mkRecordingRef(
    system: ActorSystem,
    name: String,
    log: Ref[IO, List[AgentCommand]]
  ): IO[ActorRef[AgentCommand]] =
    system.spawn(
      new Behavior[AgentCommand]:
        def receive(ctx: nebflow.actor.ActorContext[AgentCommand], msg: AgentCommand): IO[Behavior[AgentCommand]] =
          log.update(_ :+ msg).as(this)
      ,
      name
    )

  private def mkSup(system: ActorSystem, name: String): IO[ActorRef[AgentEvent]] =
    system.spawn(
      new Behavior[AgentEvent]:
        def receive(ctx: nebflow.actor.ActorContext[AgentEvent], msg: AgentEvent): IO[Behavior[AgentEvent]] =
          IO.pure(this)
      ,
      name
    )

  private def recordTask(resources: SharedResources, taskId: String): IO[Unit] =
    resources.subAgentTaskStore.recordTask(
      SubAgentTask(
        taskId = taskId,
        parentSessionId = "root-1",
        agentName = "nebflow",
        prompt = "brief",
        description = s"task for $taskId",
        status = "running",
        retryCount = 0,
        spawnedAt = 1L,
        completedAt = None,
        lastError = None,
        source = "delegate"
      )
    )

  // ── ① 负控：旧 Waiting 死停靠看护已删除 ─────────────────────────────

  test("① dead docked Waiting session: legacy care stays absent — no ledger flip, root escalation or WS broadcast") {
    val system = ActorSystem(s"wdc-1-${scala.util.Random.nextInt(100000)}")
    for
      resources <- mkResources(system)
      rootReceived <- Ref.of[IO, List[AgentCommand]](Nil)
      root <- mkRecordingRef(system, "root-sink", rootReceived)
      _ <- resources.agentRegistry.update(_ + ("root-1" -> AgentRecord("root-1", root, AgentKind.Root, "root-1")))
      // 停靠会话：actor 已死（dock 期崩溃且监督者同亡的形态）。
      received <- Ref.of[IO, List[AgentCommand]](Nil)
      dockedRef <- mkRecordingRef(system, "docked-child", received)
      _ <- system.stop(dockedRef)
      _ <- resources.agentRegistry.update(
        _ + ("d-w1" -> AgentRecord(
          "d-w1",
          dockedRef,
          AgentKind.Delegate,
          "root-1",
          parentSessionId = "root-1",
          status = AgentStatus.Waiting
        ))
      )
      _ <- recordTask(resources, "d-w1")
      ws <- Ref.of[IO, List[Json]](Nil)
      wsHub = new WsHub()
      _ <- wsHub.registerListener(json => ws.update(_ :+ json))
      _ <- TaskStuckWatcher.scan(resources, wsHub, thresholdMs = 10 * 60 * 1000L)
      task <- resources.subAgentTaskStore.findByTaskId("d-w1")
      rootGot <- rootReceived.get
      wsGot <- ws.get
      _ <- IO(system.stopAll.handleErrorWith(_ => IO.unit))
    yield
      assertEquals(task.map(_.status), Some("running"), "the legacy waiting-dock terminal write is gone")
      assertEquals(task.flatMap(_.lastError), None)
      assertEquals(rootGot, Nil, "no legacy waiting-dock escalation")
      assertEquals(wsGot, Nil, "no legacy waiting-dock broadcast")
    end for
  }

  // ── ② 负控：活停靠零动作 ─────────────────────────────────────────────

  test(
    "② LIVE docked Waiting session: zero action — no Stop, no ledger flip (stale lastActivityMs is NOT a criterion)"
  ) {
    val system = ActorSystem(s"wdc-2-${scala.util.Random.nextInt(100000)}")
    for
      resources <- mkResources(system)
      rootReceived <- Ref.of[IO, List[AgentCommand]](Nil)
      root <- mkRecordingRef(system, "root-sink-2", rootReceived)
      _ <- resources.agentRegistry.update(_ + ("root-1" -> AgentRecord("root-1", root, AgentKind.Root, "root-1")))
      dockReceived <- Ref.of[IO, List[AgentCommand]](Nil)
      dockedRef <- mkRecordingRef(system, "docked-child-2", dockReceived) // 活停靠
      _ <- resources.agentRegistry.update(
        _ + ("d-v1" -> AgentRecord(
          "d-v1",
          dockedRef,
          AgentKind.Delegate,
          "root-1",
          parentSessionId = "root-1",
          status = AgentStatus.Waiting,
          // 故意放一个很旧的 lastActivityMs：时间不得成为判据（红线）。
          lastActivityMs = 1L
        ))
      )
      _ <- recordTask(resources, "d-v1")
      ws <- Ref.of[IO, List[Json]](Nil)
      wsHub = new WsHub()
      _ <- wsHub.registerListener(json => ws.update(_ :+ json))
      _ <- TaskStuckWatcher.scan(resources, wsHub, thresholdMs = 10 * 60 * 1000L)
      dockGot <- dockReceived.get
      task <- resources.subAgentTaskStore.findByTaskId("d-v1")
      rootGot <- rootReceived.get
      wsGot <- ws.get
      _ <- IO(system.stopAll.handleErrorWith(_ => IO.unit))
    yield
      assertEquals(dockGot, Nil, "no Stop / no command is sent to a live docked session")
      assertEquals(task.map(_.status), Some("running"), "the task ledger row is untouched")
      assertEquals(rootGot, Nil, "no escalation for a live docked session")
      assertEquals(wsGot, Nil, "no taskStuck broadcast for a live docked session")
    end for
  }
end WaitingDockCareSpec
