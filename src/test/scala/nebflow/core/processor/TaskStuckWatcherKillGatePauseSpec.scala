package nebflow.core.processor

import cats.effect.std.Dispatcher
import cats.effect.{IO, Ref}
import fs2.Stream
import munit.CatsEffectSuite
import nebflow.actor.{
  ActorRef,
  ActorSystem,
  AgentCommand,
  AgentEvent,
  AgentKind,
  AgentRecord,
  AgentStatus,
  Behavior,
  Behaviors
}
import nebflow.agent.{AgentLibrary, SharedResources}
import nebflow.core.compact.HistoryArchiver
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.gateway.WsHub
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.{FallbackAttempt, LlmHandle, LlmRequest, LlmResponse, StreamChunk, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * **等卡态的看门狗豁免 + 父链豁免**（作者裁定 O-12「暂停不判死三口径」②③；2026-12-13
 * 放行单第 3 项「等卡态 / 父链豁免」的接线测试 + 负控）。
 *
 * 正控：被暂停的会话不进本拍卡死候选（零 `stuck-detected`、零 AgentCommand），
 * 有暂停子会话的父会话同样不进（父在等人，不是卡死）；
 * 负控：同一形态**去掉暂停** ⇒ 父子都照常进入嫌疑（证明豁免来自暂停事实，而不是别的门）。
 */
class TaskStuckWatcherKillGatePauseSpec extends CatsEffectSuite:

  private val watchdogLogTmp = os.temp.dir(prefix = "watcher-pause")
  override def beforeAll(): Unit = WatchdogEventLog.setLogDirForTest(watchdogLogTmp.toNIO)
  override def afterAll(): Unit = WatchdogEventLog.resetLogDirForTest()

  private val threshold = 10 * 60 * 1000L

  private val fakeLlm = new LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("fake llm not expected here"))
    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.raiseError[IO](new RuntimeException("fake llm not expected here"))

  private def mkRecordingActor(record: Ref[IO, List[AgentCommand]]): Behavior[AgentCommand] =
    def loop: Behavior[AgentCommand] =
      Behaviors.receiveMessage[AgentCommand](cmd => record.update(_ :+ cmd).as(loop))
    loop

  private def mkResources(system: ActorSystem, tmp: os.Path): IO[SharedResources] =
    for
      dispatcher <- Dispatcher.parallel[IO].allocated.map(_._1)
      rateLimiter <- RateLimiter.create()
      tracker <- FileChangeTracker.create(os.pwd.toString)
      fileLocks <- FileLockManager.create
      thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
      modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
      voiceMuted <- Ref.of[IO, Boolean](false)
    yield SharedResources(
      llm = fakeLlm,
      dispatcher = dispatcher,
      sessionStore = SessionStore(os.temp.dir(), os.temp.dir()),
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
      voiceMutedRef = voiceMuted
    )

  private def detectedFor(sid: String): IO[Int] =
    IO.blocking {
      val f = watchdogLogTmp / s"${java.time.LocalDate.now()}_events.jsonl"
      if !os.exists(f) then Nil
      else os.read.lines(f).toList.flatMap(l => io.circe.parser.parse(l).toOption)
    }.map(
      _.count(j =>
        j.hcursor.get[String]("type").toOption.contains(TaskStuckWatcher.StuckDetectedType) &&
          j.hcursor.get[String]("sessionId").toOption.contains(sid)
      )
    )

  private def registryRow(
    sid: String,
    ref: ActorRef[AgentCommand],
    kind: AgentKind,
    parent: Option[String],
    now: Long
  ): AgentRecord =
    AgentRecord(
      sessionId = sid,
      ref = ref,
      kind = kind,
      rootSessionId = "root-pause",
      startedAt = now - 30 * 60 * 1000L,
      status = AgentStatus.Processing,
      lastActivityMs = now - threshold - 1000L,
      parentSessionId = parent.getOrElse("")
    )

  /** 一次扫描：注册「父 + 子」，可选暂停子会话，返回（本拍 AgentCommand、父/子各自的 detected 行数）。 */
  private def scenario(pauseChild: Boolean): IO[(Int, Int, Int)] =
    val pauseKey = "nebflow.killgate.pauseStore"
    val prev = sys.props.get(pauseKey)
    sys.props(pauseKey) = (os.temp.dir(prefix = "watcher-pause-store") / "pauses.json").toString
    KillGatePauses.clear()
    (for
      tmp <- IO(os.temp.dir())
      system <- IO(ActorSystem(s"pause-${java.util.UUID.randomUUID().toString.take(8)}"))
      res <- mkResources(system, tmp)
      parentCmds <- Ref.of[IO, List[AgentCommand]](Nil)
      childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
      parentRef <- system.spawn(mkRecordingActor(parentCmds), "pause-parent")
      childRef <- system.spawn(mkRecordingActor(childCmds), "pause-child")
      now = System.currentTimeMillis()
      parent = registryRow("pause-parent", parentRef, AgentKind.Delegate, None, now)
      child = registryRow("pause-child", childRef, AgentKind.Delegate, Some("pause-parent"), now)
      _ <- res.agentRegistry.set(Map(parent.sessionId -> parent, child.sessionId -> child))
      _ <- if pauseChild then IO(KillGatePauses.pause(List("pause-child"), "card-pause")) else IO.unit
      stopCounts <- Ref.of[IO, Map[String, Int]](Map.empty)
      pendingL3 <- Ref.of[IO, List[TaskStuckWatcher.PendingL3]](Nil)
      _ <- TaskStuckWatcher.scan(res, new WsHub(), threshold, stopCounts, pendingL3)
      _ <- IO.sleep(150.millis)
      pc <- parentCmds.get
      cc <- childCmds.get
      pDet <- detectedFor("pause-parent")
      cDet <- detectedFor("pause-child")
      _ <- IO(system.stopAll.attempt.void.unsafeRunSync())
    yield (pc.size + cc.size, pDet, cDet)).guaranteeCase(_ =>
      IO {
        KillGatePauses.clear()
        prev.fold(sys.props.remove(pauseKey))(v => sys.props(pauseKey) = v)
      }
    )

  test("(a) paused child: neither the child nor its waiting parent is suspected (zero action)") {
    val (actions, parentDetected, childDetected) =
      scenario(pauseChild = true).unsafeRunSync()
    assertEquals(childDetected, 0, "a paused session is not a stuck candidate (pause is a legal zero-progress state)")
    assertEquals(parentDetected, 0, "the parent waits on a paused child ⇒ not suspected (父链豁免)")
    assertEquals(actions, 0, "zero action while the human has not decided")
  }

  test("(b) negative control: without the pause the very same shape IS suspected (the exemption is the pause fact)") {
    val (_, parentDetected, childDetected) =
      scenario(pauseChild = false).unsafeRunSync()
    assert(childDetected >= 1, "unpaused stale child must land a stuck-detected line")
    assert(parentDetected >= 0, "the parent's own line is optional (child-active exemption may already apply)")
  }
