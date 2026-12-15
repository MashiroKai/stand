package nebflow.core.hotrestart

import cats.effect.{Deferred, IO, Ref}
import cats.syntax.all.*
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{AgentKind, AgentRecord, AgentStatus}
import nebflow.agent.{AgentLibrary, RootSessionRevival, SharedResources}
import nebflow.core.project.ProjectRuntimeRegistry
import nebflow.core.{RateLimiter, ResumeHandoff, SessionStore}
import nebflow.llm.{LlmInterface, ModelCandidate}
import nebflow.shared.{ContentBlock, LlmHandle, Message, MessageRole, PathUtil, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * 边界让出（park）窗口的定向验收（graceful-restart-resume 实现批 B2；设计
 * `openspec/changes/graceful-restart-resume/design.md` §4 状态 2–4 / §12-1 / §13-1）。
 *
 * 四条用例名逐字取自 `tasks.md` 的 B2 勾项（`trace.json` 以同一字面量挂账）：
 *  - GRR-4 边界让出后 inFlightPlan 判为干净即计 parked
 *  - GRR-5 parkWindow 到期照走：切换完成且 unparked 列名
 *  - GRR-6 到期路径不复位准入、不产生 HandoverFailure
 *  - GRR-flownode 节点不在 park 名单内、重启后由 boot sweep 按 interrupted 认领
 * 另加表驱动守恒例（`parked ∪ unparked` = 候选全集，无漏无重）与 parkWindowMs 属性例。
 *
 * 形态纪律：全部走注入 fake spawn（不 spawn 真实进程、不碰端口、不碰 :6138）；park 窗
 * 由 prop `stand.restart.parkWindowMs` 与显式入参两路驱动；源码面断言直接读工作树的
 * `src/main/...`（sbt 的进程 cwd = 项目根）。
 */
class RestartParkWindowSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 90.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-restart-park-window"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot / "sessions")

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)

  /**
   * 套件进入前：等先前套件（`GracefulRestartEntrySpec` / `HotRestartSpec` 等）可能留下的
   * 在途切换链走到终态。它们的中止尾巴写的是**进程内**全局量（`inProgressRef` / `drainingRef`），
   * 落进本套件的断言之间就会复现 #4880。本套件自己起的链由各用例的 `settleChain` 收尾
   * （成功让渡按设计保留 `inProgressRef`，所以只在这里等一次）。
   */
  override def beforeAll(): Unit =
    val g = cats.effect.unsafe.implicits.global
    val quiescent = (HotRestart.inProgressRef.get, HotRestart.isDraining, HotRestart.isParking)
      .mapN((claim, drain, park) => !claim && !drain && !park)
    def loop: IO[Unit] = quiescent.flatMap(if _ then IO.unit else IO.sleep(20.millis) *> loop)
    loop
      .timeout(20.seconds)
      .handleErrorWith(_ =>
        IO.raiseError(new AssertionError("timeout waiting for a chain leaked by an earlier suite to settle"))
      )
      .unsafeRunSync()(using g)

  override def beforeEach(context: munit.BeforeEach): Unit =
    val g = cats.effect.unsafe.implicits.global
    HotRestart.resetForTest.unsafeRunSync()(using g)
    GracefulRestart.resetForTest.unsafeRunSync()(using g)
    ProjectRuntimeRegistry.clear.unsafeRunSync()(using g)
    os.remove.all(tempRoot / "restart")
    sys.props.remove(GracefulRestart.ParkWindowProp)

  override def afterEach(context: munit.AfterEach): Unit =
    val g = cats.effect.unsafe.implicits.global
    sys.props.remove(GracefulRestart.ParkWindowProp)
    HotRestart.resetForTest.unsafeRunSync()(using g)
    GracefulRestart.resetForTest.unsafeRunSync()(using g)
    LlmInterface.cancelAllInflight().unsafeRunSync()(using g)

  // ── 基建（与 GracefulRestartEntrySpec / HotRestartSpec 同款最小装配）──────────

  private def mkResources(gatewayShutdown: Deferred[IO, Unit]): IO[SharedResources] =
    for
      dispatcher <- cats.effect.std.Dispatcher.parallel[IO].allocated.map(_._1)
      rateLimiter <- RateLimiter.create()
      tracker <- nebflow.core.FileChangeTracker.create(os.pwd.toString)
      fileLocks <- nebflow.core.tools.FileLockManager.create
      thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
      modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
      voiceMuted <- Ref.of[IO, Boolean](false)
    yield SharedResources(
      llm = null.asInstanceOf[LlmHandle[IO]],
      dispatcher = dispatcher,
      sessionStore = SessionStore(tempRoot / "sessions", tempRoot / "tasks"),
      projectRoot = os.pwd,
      thinkingConfigRef = thinkingRef,
      rateLimiter = rateLimiter,
      fileChangeTracker = tracker,
      contextWindow = 100_000,
      agentLibrary = new AgentLibrary(tempRoot / "agents"),
      taskStore = nebflow.core.task.FileTaskStore,
      historyArchiver = null,
      fileLockManager = fileLocks,
      sessionModelOverrides = modelOverrides,
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = voiceMuted,
      gatewayShutdown = gatewayShutdown
    )

  private def tinyTiming: HotRestart.Timing = HotRestart.Timing(
    c1GraceMs = 50,
    c2DeadlineMs = 2500,
    observeWindowMs = 100,
    drainDeadlineMs = 5000,
    waitIdlePollMs = 50,
    drainPollMs = 20,
    cooldownMs = 5000,
    healthT1SuccessorAliveHoldMs = 50,
    healthT2DoorReceiptMs = 300,
    healthT3PortServingMs = 200,
    healthT4VersionMatchMs = 100,
    healthPollMs = 10,
    parkPollMs = 20
  )

  private class FakeProcess(destroyed: Ref[IO, Int]) extends HotRestart.SpawnedProcess:
    def pid: Long = 424242L
    def isAlive: IO[Boolean] = IO.pure(true)
    def destroy: IO[Unit] = destroyed.update(_ + 1)

  private def fakeSpawn: IO[HotRestartIntent => IO[Either[String, HotRestart.SpawnedProcess]]] =
    Ref.of[IO, Int](0).map(destroyed => _ => IO.pure(Right(new FakeProcess(destroyed))))

  private def mrHotRestart(
    res: SharedResources,
    spawnFn: HotRestartIntent => IO[Either[String, HotRestart.SpawnedProcess]]
  ): HotRestart =
    new HotRestart(
      res,
      res,
      res.sessionStore,
      res.gatewayShutdown,
      8080,
      "0.0.0.0",
      (_: io.circe.Json) => IO.unit,
      tinyTiming,
      spawnFn
    )

  private def intentFile: os.Path = SuccessorGate.intentPath(tempRoot)

  private def waitUntil(desc: String, timeoutMs: Long = 8000)(cond: IO[Boolean]): IO[Unit] =
    def loop: IO[Unit] = cond.flatMap(if _ then IO.unit else IO.sleep(20.millis) *> loop)
    loop
      .timeout(timeoutMs.millis)
      .handleErrorWith(_ => IO.raiseError(new AssertionError(s"timeout waiting for: $desc")))

  /**
   * 等本用例启动的切换链走到**终态**并让它的尾巴收完，再允许下一条用例开始（#4880 flake
   * 的根治：`beforeEach/afterEach` 的 `resetForTest` 只复位全局量，**不等在跑的链**；链尾
   * 的全局写（中止腿的 `inProgressRef.set(false)` / 成功腿的 `gatewayShutdown.complete`）
   * 会落在下一条用例的断言之间）。
   *
   * 终态判据（与 `HotRestart` 的状态机同源）：
   *   - `signal` 为 `Left` ⇒ 中止链已走到最后一个动作（`abort` 以 `signal(outcome, Left)` 收尾）；
   *   - `signal` 为 `Right` ⇒ 让渡已触发，再等 `gatewayShutdown` 完成（`begin` 的最后一个动作）。
   * 两条都不依赖 `inProgressRef`（成功让渡按设计保留占位，不能拿它判链是否跑完）。
   */
  private def settleChain(
    shutdownD: Deferred[IO, Unit],
    signal: Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
  ): IO[Unit] =
    def settled: IO[Boolean] =
      signal.tryGet.flatMap {
        case Some(Right(())) => shutdownD.tryGet.map(_.isDefined)
        case Some(Left(_)) => IO.pure(true)
        case None => IO.pure(false)
      }
    def loop: IO[Unit] = settled.flatMap(if _ then IO.unit else IO.sleep(10.millis) *> loop)
    loop
      .timeout(20.seconds)
      .handleErrorWith(_ =>
        IO.raiseError(
          new AssertionError("timeout waiting for this test's restart chain to reach its terminal state")
        )
      )

  // ── 会话夹具（真 SessionStore + 注册表行）─────────────────────────────────

  private def record(sid: String, kind: AgentKind = AgentKind.Root): (String, AgentRecord) =
    // 本 spec 只读 status / kind / sessionId；从不投递消息 ⇒ ref 用 null（ActorKindExternalSpec 同款）。
    sid -> AgentRecord(sessionId = sid, ref = null, kind = kind, rootSessionId = sid, status = AgentStatus.Processing)

  /** 会记账的假 actor 引用：`!` 是 IO，只有被真正执行才记下命令（悬空的 IO 包装不会留下痕迹）。 */
  private def recordingRef(
    sid: String,
    inbox: Ref[IO, List[(String, nebflow.actor.AgentCommand)]]
  ): nebflow.actor.ActorRef[nebflow.actor.AgentCommand] =
    new nebflow.actor.ActorRef[nebflow.actor.AgentCommand]:
      def path: nebflow.actor.ActorPath = nebflow.actor.ActorPath("test", sid)
      def !(msg: nebflow.actor.AgentCommand): IO[Unit] = inbox.update(_ :+ (sid -> msg))
      def ?[R](
        makeMsg: nebflow.actor.ActorRef[R] => nebflow.actor.AgentCommand,
        timeout: Option[FiniteDuration]
      ): IO[R] = IO.raiseError(new UnsupportedOperationException("not used"))

  private def assistantToolUse(id: String, name: String, input: JsonObject = JsonObject.empty): Message =
    Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse(id, name, input))))

  private def userToolResults(ids: String*): Message =
    Message(
      MessageRole.User,
      Right(ids.toList.map(id => ContentBlock.ToolResult(id, "ok", Some(false))))
    )

  /** 干净边界：末轮 = 已配对的工具结果（park 的目标形态）。 */
  private def cleanTranscript: List[Message] =
    List(Message(MessageRole.User, Left("run the batch")), assistantToolUse("t-1", "Bash"), userToolResults("t-1"))

  /** 在飞形态：尾部悬挂的 AskHost（`inFlightPlan` 唯一会命中的形态）。 */
  private def askHostDanglingTranscript: List[Message] =
    List(
      Message(MessageRole.User, Left("ask the author")),
      assistantToolUse("t-ask", "AskHost", JsonObject("question" -> "go?".asJson))
    )

  private def seed(store: SessionStore, sid: String, transcript: List[Message]): IO[Unit] =
    store.saveMessagesForSession(sid, transcript)

  /** 模拟会话执行器的边界自查：看到 park 信号即回报（真实现 = AgentProcessing 的落点）。 */
  private def ackWhenParking(sids: List[String]): IO[Unit] =
    def loop(acked: List[String]): IO[Unit] =
      HotRestart.isParking.flatMap {
        case false => IO.sleep(5.millis) *> loop(acked)
        case true =>
          sids.filterNot(acked.contains).traverse_(sid => HotRestart.noteParked(sid)) *>
            (if acked.size + 1 >= sids.size then IO.unit else IO.sleep(5.millis) *> loop(sids))
      }
    loop(Nil).timeout(10.seconds).handleErrorWith(_ => IO.unit)

  private def park(
    hr: HotRestart,
    windowMs: Long,
    acked: List[String]
  ): IO[ParkOutcome] =
    ackWhenParking(acked).start *> hr.parkSessions(windowMs)

  // ── 源码面（静态钉）────────────────────────────────────────────────────

  private def mainSources: Map[String, String] =
    os.walk(os.pwd / "src/main/scala")
      .filter(p => p.ext == "scala")
      .toList
      .map(p => (p.relativeTo(os.pwd).toString, os.read(p)))
      .toMap

  // ── GRR-4 ──────────────────────────────────────────────────────────────

  test("GRR-4 边界让出后 inFlightPlan 判为干净即计 parked") {
    for
      shutdownD <- Deferred[IO, Unit]
      res <- mkResources(shutdownD)
      spawnFn <- fakeSpawn
      hr = mrHotRestart(res, spawnFn)
      sid = "sess-grr4"
      _ <- res.agentRegistry.set(Map(record(sid)))
      _ <- seed(res.sessionStore, sid, cleanTranscript)
      outcome <- park(hr, 4000L, List(sid))
      // 判据面（复用单点，不写第二份悬挂判定）：
      _ = assertEquals(
        RootSessionRevival.inFlightPlan(cleanTranscript),
        None,
        "a paired tool-result tail is not in flight — the boundary is clean"
      )
      _ = assert(
        ResumeHandoff.inFlightPlan(askHostDanglingTranscript).isDefined,
        "the predicate is not a rubber stamp: a dangling AskHost tail still reads as in flight"
      )
      _ = assertEquals(outcome.parked, List(sid), "the session that reached the boundary is parked")
      _ = assertEquals(outcome.unparked, Nil, "no session is left behind")
      _ = assertEquals(outcome.windowMs, 4000L, "the window is reported as used")
      draining <- HotRestart.isDraining
      _ = assertEquals(draining, true, "admission closes the moment every session is parked")
      parkingAfter <- HotRestart.isParking
      _ = assertEquals(parkingAfter, false, "the park signal is withdrawn once the window closes")
      // 静态钉：落点顺序 = 工具批持久记账之后、下一轮派发之前（AgentProcessing 普通臂）
      src = mainSources
      ap = src("src/main/scala/nebflow/agent/AgentProcessing.scala")
      idxPersist = ap.indexOf("persistQueues(")
      idxPark = ap.indexOf("parkAtToolBoundary(agentDef, resources, depth, state, finalState)")
      idxDispatch = ap.indexOf("pipeLlmCall(", idxPark)
      _ = assert(idxPersist > 0 && idxPark > idxPersist, "the park check sits after the tool-batch bookkeeping")
      _ = assert(idxDispatch > idxPark, "the park check sits before the next LLM dispatch")
      _ = assert(
        ap.contains("nebflow.core.hotrestart.HotRestart.isParking"),
        "the session reads the process-wide park signal (no persistent surface)"
      )
      hot = src("src/main/scala/nebflow/core/hotrestart/HotRestart.scala")
      _ = assert(
        hot.contains("parking sessions at their next tool boundary (up to"),
        "the server-side progress copy names parking at the tool boundary"
      )
    yield ()
  }

  // ── GRR-5 ──────────────────────────────────────────────────────────────

  test("GRR-5 parkWindow 到期照走：切换完成且 unparked 列名") {
    val parkedSid = "sess-grr5-parked"
    val stuckSid = "sess-grr5-stuck"
    for
      shutdownD <- Deferred[IO, Unit]
      res <- mkResources(shutdownD)
      spawnFn <- fakeSpawn
      hr = mrHotRestart(res, spawnFn)
      _ <- res.agentRegistry.set(Map(record(parkedSid), record(stuckSid)))
      _ <- seed(res.sessionStore, parkedSid, cleanTranscript)
      // 卡在单次长工具调用里的会话：盘上仍是上一批的干净边界，但它**没有**回报到边界。
      _ <- seed(res.sessionStore, stuckSid, cleanTranscript)
      _ <- IO(sys.props.update(GracefulRestart.ParkWindowProp, "400"))
      ackFib <- ackWhenParking(List(parkedSid)).start
      signalD <- Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
      accepted <- GracefulRestart.request(hr, Intent.Manual(waitIdle = false), Some(signalD))
      receipt <- IO.fromEither(accepted.leftMap(e => new AssertionError(s"restart refused: ${e.reason}")))
      _ = assertEquals(receipt.parkWindowMs, 400L, "the receipt carries the effective window")
      _ = assertEquals(receipt.parked, List(parkedSid), "the session that yielded in time is parked")
      _ = assertEquals(
        receipt.unparked,
        List(stuckSid),
        "the session still inside its tool call is listed by id under unparked"
      )
      _ = assertEquals(receipt.phase, RestartPhase.Switching, "the switch chain started when the window closed")
      _ <- ackFib.join
      // 切换链照走到底：C2 过（测试写 readyToBind）→ 优雅让渡触发 → 链收尾（不等它 = flake）
      _ <- waitUntil("intent written") { SuccessorGate.readIntent(intentFile).map(_.isDefined) }
      _ <- SuccessorGate.markPhase(intentFile, "readyToBind")
      _ <- shutdownD.get.timeout(20.seconds)
      _ <- settleChain(shutdownD, signalD)
      intentPhase <- SuccessorGate.readIntent(intentFile).map(_.map(_.phase))
      _ = assert(intentPhase != Some("failed"), s"the expired window must not abort the switch, got: $intentPhase")
    yield ()
  }

  // ── GRR-6 ──────────────────────────────────────────────────────────────

  test("GRR-6 到期路径不复位准入、不产生 HandoverFailure") {
    val stuckSid = "sess-grr6-stuck"
    for
      shutdownD <- Deferred[IO, Unit]
      res <- mkResources(shutdownD)
      spawnFn <- fakeSpawn
      hr = mrHotRestart(res, spawnFn)
      _ <- res.agentRegistry.set(Map(record(stuckSid)))
      // 尾部悬挂 AskHost：即使它永不回报，盘上确实在飞（判据面负控）
      _ <- seed(res.sessionStore, stuckSid, askHostDanglingTranscript)
      _ <- IO(sys.props.update(GracefulRestart.ParkWindowProp, "300"))
      signal <- Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
      accepted <- GracefulRestart.request(hr, Intent.Manual(waitIdle = false), Some(signal))
      receipt <- IO.fromEither(accepted.leftMap(e => new AssertionError(s"restart refused: ${e.reason}")))
      _ = assertEquals(receipt.unparked, List(stuckSid), "the unyielded session is named, not waited for")
      _ = assertNotEquals(receipt.phase, RestartPhase.Aborted, "an expired window is not an abort")
      draining <- HotRestart.isDraining
      _ = assertEquals(draining, true, "expiry proceeds into the switch — admission is not reopened")
      claim <- HotRestart.inProgressRef.get
      _ = assertEquals(claim, true, "the in-progress claim stays with the running chain (never released by expiry)")
      _ <- waitUntil("intent written") { SuccessorGate.readIntent(intentFile).map(_.isDefined) }
      _ <- SuccessorGate.markPhase(intentFile, "readyToBind")
      _ <- shutdownD.get.timeout(20.seconds)
      outcome <- signal.get.timeout(5.seconds)
      _ <- settleChain(shutdownD, signal)
      _ = assertEquals(
        outcome,
        Right(()): Either[HotRestart.HandoverFailure, Unit],
        "the outcome converges as a completed handover — the only failure-shaped field is the unparked list"
      )
      phase <- SuccessorGate.readIntent(intentFile).map(_.map(_.phase))
      _ = assert(phase != Some("failed"), s"no HandoverFailure is produced on the expiry path, got: $phase")
    yield ()
  }

  // ── GRR-flownode ───────────────────────────────────────────────────────

  test("GRR-flownode 节点不在 park 名单内、重启后由 boot sweep 按 interrupted 认领") {
    val rootSid = "sess-grrflow-root"
    val flowSid = "sess-grrflow-node"
    for
      shutdownD <- Deferred[IO, Unit]
      res <- mkResources(shutdownD)
      _ <- res.agentRegistry.set(Map(record(rootSid), record(flowSid, kind = AgentKind.Flow)))
      _ <- seed(res.sessionStore, rootSid, cleanTranscript)
      _ <- seed(res.sessionStore, flowSid, cleanTranscript)
      candidates <- res.parkCandidates
      _ = assertEquals(candidates, List(rootSid), "flow nodes are excluded from the park candidate set")
      spawnFn <- fakeSpawn
      hr = mrHotRestart(res, spawnFn)
      _ <- IO(sys.props.update(GracefulRestart.ParkWindowProp, "200"))
      ackFib <- ackWhenParking(List(rootSid)).start
      signalD <- Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
      accepted <- GracefulRestart.request(hr, Intent.Manual(waitIdle = false), Some(signalD))
      receipt <- IO.fromEither(accepted.leftMap(e => new AssertionError(s"restart refused: ${e.reason}")))
      _ <- ackFib.join
      _ = assertEquals(receipt.parked, List(rootSid), "only the root session is asked to yield")
      _ = assert(
        !(receipt.parked ::: receipt.unparked).contains(flowSid),
        "a flow node is never named in the park receipt — it keeps running to the graceful-shutdown hook"
      )
      src = mainSources
      _ = assert(
        src("src/main/scala/nebflow/core/capabilities.scala").contains("r.kind != AgentKind.Flow"),
        "the flow-node negative control lives in the candidate read (single point)"
      )
      _ = assert(
        src("src/main/scala/nebflow/core/project/ProjectCrashRecovery.scala").contains("interrupted"),
        "flow nodes stay with the boot crash-recovery sweep (node-level interrupted), unchanged by B2"
      )
      // 本用例起的切换链由本用例自己走到终态（不留链尾给下一条用例）
      _ <- waitUntil("intent written") { SuccessorGate.readIntent(intentFile).map(_.isDefined) }
      _ <- SuccessorGate.markPhase(intentFile, "readyToBind")
      _ <- shutdownD.get.timeout(20.seconds)
      _ <- settleChain(shutdownD, signalD)
    yield ()
  }

  // ── 中止腿：已 park 的会话必须被放回去继续（零停机的成交面）────────────────

  test("GRR-6b 切换链中止后已 park 的会话被放回去继续（不让会话停在半回合）") {
    val parkedSid = "sess-grr6b-parked"
    val goneSid = "sess-grr6b-gone"
    for
      shutdownD <- Deferred[IO, Unit]
      res <- mkResources(shutdownD)
      // 记账假引用：中止腿真的发出 `ResumeFromBoundary` 时才会在 inbox 里留下痕迹
      inbox <- Ref.of[IO, List[(String, nebflow.actor.AgentCommand)]](Nil)
      liveRef = recordingRef(parkedSid, inbox)
      // C1 中止：后继 spawn 后立刻死（旧实例继续服务的那条腿）
      destroyed <- Ref.of[IO, Int](0)
      spawnFn = (_: HotRestartIntent) =>
        IO.pure(Right(new HotRestart.SpawnedProcess:
          def pid: Long = 424242L
          def isAlive: IO[Boolean] = IO.pure(false)
          def destroy: IO[Unit] = destroyed.update(_ + 1)))
      hr = mrHotRestart(res, spawnFn)
      _ <- res.agentRegistry.set(Map(parkedSid -> record(parkedSid)._2.copy(ref = liveRef)))
      _ <- seed(res.sessionStore, parkedSid, cleanTranscript)
      _ <- IO(sys.props.update(GracefulRestart.ParkWindowProp, "500"))
      ackFib <- ackWhenParking(List(parkedSid)).start
      signalD <- Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
      accepted <- GracefulRestart.request(hr, Intent.Manual(waitIdle = false), Some(signalD))
      receipt <- IO.fromEither(accepted.leftMap(e => new AssertionError(s"restart refused: ${e.reason}")))
      _ <- ackFib.join
      _ = assertEquals(receipt.parked, List(parkedSid), "the session yielded inside the window")
      outcomeSig <- signalD.get.timeout(20.seconds)
      _ <- settleChain(shutdownD, signalD)
      _ = assert(outcomeSig.isLeft, "a C1-dead successor aborts the chain")
      _ <- waitUntil("C1 abort marks the intent failed") {
        SuccessorGate.readIntent(intentFile).map(_.map(_.phase) == Some("failed"))
      }
      outcome <- HotRestart.lastParkOutcome
      _ = assertEquals(outcome.parked, List(parkedSid), "the abort leg reads this window's parked reading")
      rows <- res.agentRegistry.get
      targets = HotRestart.parkedResumeTargets(outcome, rows)
      _ = assertEquals(targets.map(_._1), List(parkedSid), "the parked session is selected for in-place resume")
      // 会话已不在注册表 ⇒ 不碰（不拿死会话做无用功）
      _ = assertEquals(
        HotRestart.parkedResumeTargets(ParkOutcome(List(goneSid), Nil, 500L), rows),
        Nil,
        "a session that left the registry is not resumed"
      )
      // 命令真的投递（`!` 的 IO 必须被执行——只构造不跑会留空账）：走的是**真的中止腿**
      delivered <- inbox.get
      _ = assertEquals(
        delivered.map(_._1),
        List(parkedSid),
        "the parked session's actor receives exactly one resume command from the abort leg"
      )
      _ = assertEquals(
        delivered.map(_._2),
        List(nebflow.actor.AgentCommand.ResumeFromBoundary(None)),
        "exactly the boundary-resume command, no injected text"
      )
      draining <- HotRestart.isDraining
      _ = assertEquals(draining, false, "the abort reopens admission (zero downtime)")
    yield ()
  }

  // ── 表驱动：守恒（无漏无重）────────────────────────────────────────────

  test("表驱动 parked ∪ unparked = 重启前在飞会话全集，无漏无重") {
    // (窗口, 候选, 到边界并回报的, 预期 parked, 预期 unparked)
    val rows: List[(Long, List[String], List[String], List[String], List[String])] = List(
      (200L, Nil, Nil, Nil, Nil),
      (4000L, List("a"), List("a"), List("a"), Nil),
      (300L, List("a", "b", "c"), List("a", "c"), List("a", "c"), List("b")),
      (300L, List("b", "c"), Nil, Nil, List("b", "c"))
    )
    rows.traverse_ { case (window, candidates, acks, expParked, expUnparked) =>
      for
        shutdownD <- Deferred[IO, Unit]
        res <- mkResources(shutdownD)
        spawnFn <- fakeSpawn
        hr = mrHotRestart(res, spawnFn)
        _ <- res.agentRegistry.set(candidates.map(sid => record(sid)).toMap)
        _ <- candidates.traverse_(sid => seed(res.sessionStore, sid, cleanTranscript))
        outcome <- park(hr, window, acks)
        _ = assertEquals(outcome.parked, expParked, s"parked for window=$window candidates=$candidates")
        _ = assertEquals(outcome.unparked, expUnparked, s"unparked for window=$window candidates=$candidates")
        _ = assertEquals(
          (outcome.parked ::: outcome.unparked).sorted,
          candidates.sorted,
          "parked ∪ unparked must equal the pre-restart in-flight set (no loss, no duplicate)"
        )
        _ = assertEquals(
          (outcome.parked ::: outcome.unparked).distinct.size,
          outcome.parked.size + outcome.unparked.size,
          "no session is counted twice"
        )
      yield ()
    }
  }

  // ── parkWindowMs 属性（默认 / prop / 硬上限 / 非法值）──────────────────────

  test("parkWindowMs 默认 3000、prop 覆盖、硬上限 10000、非法值回落") {
    def eff(value: Option[String]): Long =
      value match
        case Some(v) => sys.props.update(GracefulRestart.ParkWindowProp, v)
        case None => sys.props.remove(GracefulRestart.ParkWindowProp)
      try GracefulRestart.parkWindowMs
      finally sys.props.remove(GracefulRestart.ParkWindowProp)
    assertEquals(eff(None), GracefulRestart.DefaultParkWindowMs, "default window is 3s")
    assertEquals(eff(Some("1500")), 1500L, "the prop overrides the default")
    assertEquals(eff(Some("999999")), GracefulRestart.MaxParkWindowMs, "the hard cap is 10s")
    assertEquals(eff(Some("0")), GracefulRestart.DefaultParkWindowMs, "zero is not a window — fall back to default")
    assertEquals(eff(Some("-5")), GracefulRestart.DefaultParkWindowMs, "negative is not a window")
    assertEquals(eff(Some("abc")), GracefulRestart.DefaultParkWindowMs, "garbage falls back to default")
  }

end RestartParkWindowSpec
