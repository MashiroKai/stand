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
import nebflow.shared.killgate.KillPermit

import scala.concurrent.duration.*

/**
 * **AS-SCN-001～004 的四态端到端贯穿**（作者 2026-12-13 放行单第 4 项；`agent-supervision`
 * spec 的四个场景）。
 *
 * 本 spec 走**看门狗真实链路**（`TaskStuckWatcher.scan` → `suspectGate` → `KillGate.request`），
 * 逐个钉死门禁的四种终态及其副作用面：
 *
 *  | 场景 | 装配 | 断言 |
 *  | --- | --- | --- |
 *  | AS-SCN-001 检测器只产嫌疑 | 判官 `pass` | 零动作（不发 AgentCommand、不 Cancel 桥）、只落 `kill-gate-verdict` |
 *  | AS-SCN-002 没有判官 | 判官腿未装配 | `Triggered`：类④（有在飞 LLM）零动作；legacy 腿照旧（fail-safe） |
 *  | 越权/坏判词 | 判官 `escalate` | 出卡（`Escalated`）、零动作；卡面装了才出卡号 |
 *  | 去重 | 同段第二拍 | `Deduplicated`：不调判官、不再出卡、零动作 |
 *  | AS-SCN-004 票不能授权别的动作/过期/复用 | 真实执行点 | 被拒不执行（严格模式抛错） |
 */
class KillGateFourStatesWiringSpec extends CatsEffectSuite:

  private val watchdogLogTmp = os.temp.dir(prefix = "killgate-four-states")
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

  private def mkRecordingEvt(record: Ref[IO, List[AgentEvent]]): Behavior[AgentEvent] =
    def loop: Behavior[AgentEvent] =
      Behaviors.receiveMessage[AgentEvent](evt => record.update(_ :+ evt).as(loop))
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

  private def eventsOfType(tpe: String): IO[List[io.circe.Json]] =
    IO.blocking {
      val f = watchdogLogTmp / s"${java.time.LocalDate.now()}_events.jsonl"
      if !os.exists(f) then Nil
      else os.read.lines(f).toList.flatMap(l => io.circe.parser.parse(l).toOption)
    }.map(_.filter(_.hcursor.get[String]("type").toOption.contains(tpe)))

  /** 类④ 形态（有在飞 LLM ⇒ `recoverable=false`，节点级腿结构性跳过）：最干净的「零动作」载体。 */
  private def providerHangRecord(
    sid: String,
    agentRef: ActorRef[AgentCommand],
    bridgeRef: ActorRef[AgentEvent],
    now: Long
  ): AgentRecord =
    AgentRecord(
      sessionId = sid,
      ref = agentRef,
      kind = AgentKind.Flow,
      rootSessionId = s"root-$sid",
      startedAt = now - 30 * 60 * 1000L,
      status = AgentStatus.Processing,
      lastActivityMs = now - threshold - 1000L,
      supervisorRef = Some(bridgeRef)
    )

  private def withGate[A](
    judge: Option[KillGateJudge.Face],
    card: Option[KillGate.CardFace]
  )(body: => A): A =
    KillGate.clearJudge()
    KillGate.clearCard()
    KillGate.SegmentLedger.clear()
    nebflow.shared.killgate.JudgeVerdictLedger.clear()
    judge.foreach(KillGate.setJudge)
    card.foreach(KillGate.setCard)
    try body
    finally
      KillGate.clearJudge()
      KillGate.clearCard()
      KillGate.SegmentLedger.clear()
      nebflow.shared.killgate.JudgeVerdictLedger.clear()

  private val passFace = new KillGateJudge.Face:
    def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
      IO.pure("""{"decision":"pass","reason":"the progress is fresh"}""")

  private val escalateFace = new KillGateJudge.Face:
    def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
      IO.pure("""{"decision":"escalate_human","reason":"cannot tell"}""")

  private def scanOnce(resources: SharedResources, sid: String): IO[(List[AgentCommand], List[AgentEvent])] =
    for
      agentReceived <- Ref.of[IO, List[AgentCommand]](Nil)
      bridgeReceived <- Ref.of[IO, List[AgentEvent]](Nil)
      system <- IO(resources.actorSystem)
      agentRef <- system.spawn(mkRecordingActor(agentReceived), s"fs-agent-$sid")
      bridgeRef <- system.spawn(mkRecordingEvt(bridgeReceived), s"fs-bridge-$sid")
      now = System.currentTimeMillis()
      rec = providerHangRecord(sid, agentRef, bridgeRef, now)
      _ <- resources.agentRegistry.set(Map(sid -> rec))
      // 在飞 LLM 请求 ⇒ 本会话被分成类④（recoverable=false）：任何「动作」都会在
      // 桥面留下 Cancelled 帧，任何「kill」都会进 AgentCommand 队列——零动作因此可观测。
      _ <- nebflow.llm.LlmInterface.registerInflight(Some(sid))
      stopCounts <- Ref.of[IO, Map[String, Int]](Map.empty)
      pendingL3 <- Ref.of[IO, List[TaskStuckWatcher.PendingL3]](Nil)
      _ <- TaskStuckWatcher.scan(resources, new WsHub(), threshold, stopCounts, pendingL3)
      _ <- IO.sleep(200.millis)
      cmds <- agentReceived.get
      evts <- bridgeReceived.get
      _ <- nebflow.llm.LlmInterface.cancelAllInflight()
      _ <- IO(system.stopAll.attempt.void.unsafeRunSync())
    yield (cmds, evts)

  private def resources(): IO[(SharedResources, os.Path, ActorSystem)] =
    for
      tmp <- IO(os.temp.dir())
      system <- IO(ActorSystem(s"four-states-${java.util.UUID.randomUUID().toString.take(8)}"))
      res <- mkResources(system, tmp)
    yield (res, tmp, system)

  test("AS-SCN-001: a judge 'pass' means zero action — the detector only produced a suspect") {
    withGate(Some(passFace), None) {
      val (cmds, evts, detected) = (for
        (res, _, _) <- resources()
        r <- scanOnce(res, "fs-pass")
        detected <- eventsOfType(TaskStuckWatcher.StuckDetectedType)
      yield (r._1, r._2, detected)).unsafeRunSync()
      assertEquals(cmds, Nil, "judge pass ⇒ no AgentCommand at all")
      assert(!evts.exists(_.isInstanceOf[AgentEvent.Cancelled]), "judge pass ⇒ no bridge Cancelled frame")
      assert(
        detected.exists(_.hcursor.get[String]("sessionId").toOption.contains("fs-pass")),
        s"the suspect is still auditable in the log (stuck-detected must land); got ${detected.size} line(s): " +
          detected.map(_.noSpaces).mkString(" | ")
      )
    }
  }

  test("AS-SCN-002: no judge assembled is the fail-safe — Triggered, and a class-④ suspect performs nothing") {
    withGate(None, None) {
      val (cmds, evts) = (for
        (res, _, _) <- resources()
        r <- scanOnce(res, "fs-nojudge")
      yield r).unsafeRunSync()
      assertEquals(cmds, Nil, "no judge ⇒ Triggered ⇒ the legacy ladder runs, but class ④ has no node-level leg")
      assert(!evts.exists(_.isInstanceOf[AgentEvent.Cancelled]), "no bridge cancel either")
    }
  }

  test("escalate: a card is produced and nothing is executed while the human has not clicked") {
    withGate(
      Some(escalateFace),
      Some(
        new KillGate.CardFace:
          def escalate(
            s: KillGate.Suspect,
            l: List[KillPermit.Action],
            reason: String,
            onApprove: (String, String) => IO[Unit]
          ): IO[String] =
            IO.pure("card-fs-1")
      )
    ) {
      val (cmds, evts) = (for
        (res, _, _) <- resources()
        r <- scanOnce(res, "fs-escalate")
      yield r).unsafeRunSync()
      assertEquals(cmds, Nil, "等卡 = 零动作（没人点就不动手）")
      assert(!evts.exists(_.isInstanceOf[AgentEvent.Cancelled]))
    }
  }

  test("AS-SCN-003 + dedup: the second tick of the same segment never calls the judge again and never acts") {
    val calls = new java.util.concurrent.atomic.AtomicInteger(0)
    val counting = new KillGateJudge.Face:
      def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
        IO(calls.incrementAndGet()) *> IO.pure("""{"decision":"pass","reason":"once"}""")
    withGate(Some(counting), None) {
      val (first, second, _) = (for
        (res, _, _) <- resources()
        agentReceived <- Ref.of[IO, List[AgentCommand]](Nil)
        system <- IO(res.actorSystem)
        agentRef <- system.spawn(mkRecordingActor(agentReceived), "fs-dedup-agent")
        bridgeRef <- system.spawn(mkRecordingEvt(Ref.unsafe(List.empty[AgentEvent])), "fs-dedup-bridge")
        now = System.currentTimeMillis()
        rec = providerHangRecord("fs-dedup", agentRef, bridgeRef, now)
        _ <- res.agentRegistry.set(Map("fs-dedup" -> rec))
        stopCounts <- Ref.of[IO, Map[String, Int]](Map.empty)
        pendingL3 <- Ref.of[IO, List[TaskStuckWatcher.PendingL3]](Nil)
        assess1 <- IO(TaskStuckWatcher.assessDetailed(rec, now, threshold)).map(_.get)
        skip1 <- TaskStuckWatcher.suspectGate(
          rec,
          assess1,
          TaskStuckWatcher.classify(rec, assess1, now, 0, cwdAlive = None),
          None
        )
        skip2 <- TaskStuckWatcher.suspectGate(
          rec,
          assess1,
          TaskStuckWatcher.classify(rec, assess1, now, 0, cwdAlive = None),
          None
        )
        state <- IO(
          KillGate.SegmentLedger
            .hit(
              KillGate.SegmentLedger.keyOf(
                KillGate.Suspect(
                  suspectId = "fs-dedup",
                  sessionId = "fs-dedup",
                  kind = rec.kind.toString,
                  suspicion = KillGate.Suspicion.Stuck,
                  requestedLadder = List(KillPermit.Action.StopChild)
                )
              )
            )
        )
        _ <- IO(system.stopAll.attempt.void.unsafeRunSync())
      yield (skip1, skip2, state)).unsafeRunSync()
      assert(first, "the judge said pass ⇒ this tick is skipped")
      assert(second, "the second tick of the same segment is deduplicated (still zero action)")
      assertEquals(calls.get(), 1, "the judge is asked exactly once per segment")
    }
  }

  test("AS-SCN-004: a permit cannot authorize another action, outlive its window, or be consumed twice") {
    val strict = KillPermit.detectorKill("fs-s4", KillPermit.Action.StopChild, "spec")
    KillGate.consume(strict, KillPermit.Action.StopChild, "fs-s4").unsafeRunSync() // 第一次：合法
    intercept[IllegalStateException] {
      KillGate.consume(strict, KillPermit.Action.StopChild, "fs-s4").unsafeRunSync() // 复用 ⇒ 拒
    }
    val wrongAction = KillPermit.detectorKill("fs-s4", KillPermit.Action.StopChild, "spec")
    intercept[IllegalStateException] {
      KillGate.consume(wrongAction, KillPermit.Action.CancelInflight, "fs-s4").unsafeRunSync()
    }
    val expired = KillPermit.detectorKill("fs-s4", KillPermit.Action.StopChild, "spec", nowMs = 1L)
    intercept[IllegalStateException] {
      KillGate.consume(expired, KillPermit.Action.StopChild, "fs-s4").unsafeRunSync()
    }
  }
