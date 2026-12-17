package nebflow.core.processor

import cats.effect.std.Dispatcher
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import fs2.Stream
import munit.CatsEffectSuite
import nebflow.actor.*
import nebflow.agent.{AgentLibrary, SharedResources, SubAgentTaskStore}
import nebflow.core.compact.HistoryArchiver
import nebflow.core.delegate.{DelegateFreeze, DelegateRegistry}
import nebflow.core.mail.SessionMailbox
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.gateway.WsHub
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*
import nebflow.shared.killgate.KillPermit

import scala.concurrent.duration.*

/**
 * #5247 —— stuck 自动出口（无裁决卡挂出时的自动重启 / 仅通知 / 超预算冻结）红→绿锚。
 *
 * 作者裁定（2026-12-17 23:06）：「自动重启并通知（推荐）——判定卡死后先销毁卡住的
 * 工具子进程树，再从检查点续跑；沿用现有重启预算（5 分钟内最多 2 次），超限转冻结并
 * 通知你一次。」
 *
 * 用例矩阵（任务书 1–5）：
 *   - stuck + 无裁决卡（判官 escalate + 卡面未挂出）⇒ 触发既有重启路径；
 *   - stuck + 有挂起裁决卡 / 卡真的挂出过 ⇒ 不动（维持等人，不越过人工裁决）；
 *   - 有进展的长任务 ⇒ 不动（误杀防护；即使预算已满也不冻结）；
 *   - 预算内第 2 次 ⇒ 重启；第 3 次（超预算）⇒ 冻结（非 failed）+ 单次通知
 *     （重复扫描不重复通知）；
 *   - 无进度传感器的工具（Grep）⇒ 拿不准只通知一次、不重启；
 *   - 结构化日志（watchdog 事件面）逐次自动重启/冻结各一条。
 */
class StuckAutoRestartSpec extends CatsEffectSuite:

  private val threshold = 10 * 60 * 1000L

  private val watchdogLogTmp = os.temp.dir(prefix = "stuck-auto-watchdog")
  private val originalRoot = PathUtil.dataRoot
  private var dataBase: os.Path = os.temp.dir(prefix = "stuck-auto-data")

  override def beforeAll(): Unit =
    WatchdogEventLog.setLogDirForTest(watchdogLogTmp.toNIO)
    PathUtil.setDataRoot(dataBase)

  override def afterAll(): Unit =
    WatchdogEventLog.resetLogDirForTest()
    PathUtil.setDataRoot(originalRoot)
    try os.remove.all(dataBase)
    catch case _: Throwable => ()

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
      sessionStore = SessionStore(tmp / "sessions", tmp / "tasks"),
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
      subAgentTaskStore = new SubAgentTaskStore(tmp / "subagent-tasks"),
      voiceMutedRef = voiceMuted
    )

  private val escalateFace = new KillGateJudge.Face:
    def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
      IO.pure("""{"decision":"escalate_human","reason":"cannot tell"}""")

  /** 清门禁全局态 → 装配 → 跑程序 → 清干净（沿用 KillGateFourStatesWiringSpec 同款纪律）。 */
  private def runCase[A](
    judge: Option[KillGateJudge.Face],
    card: Option[KillGate.CardFace]
  )(program: => A): A =
    KillGate.clearJudge()
    KillGate.clearCard()
    KillGate.SegmentLedger.clear()
    KillGatePauses.clear()
    nebflow.shared.killgate.JudgeVerdictLedger.clear()
    judge.foreach(KillGate.setJudge)
    card.foreach(KillGate.setCard)
    try program
    finally
      KillGate.clearJudge()
      KillGate.clearCard()
      KillGate.SegmentLedger.clear()
      KillGatePauses.clear()
      nebflow.shared.killgate.JudgeVerdictLedger.clear()

  private def withRig[A](f: (ActorSystem, SharedResources, os.Path) => IO[A]): A =
    val system = ActorSystem(s"stuck-auto-${scala.util.Random.nextInt(1000000)}")
    val tmp = os.temp.dir(prefix = "nb-stuck-auto-")
    val program = mkResources(system, tmp).flatMap(res => f(system, res, tmp))
    try program.unsafeRunSync()
    finally
      system.stopAll.attempt.void.unsafeRunSync()
      try os.remove.all(tmp)
      catch case _: Throwable => ()

  private def uid(tag: String): String =
    s"delegate-auto-$tag-${System.nanoTime() % 100000000L}"

  private def mkTask(parentSid: String, sid: String, desc: String, now: Long): SubAgentTask =
    SubAgentTask(
      taskId = sid,
      parentSessionId = parentSid,
      agentName = "Worker",
      prompt = desc,
      description = desc,
      status = "running",
      retryCount = 0,
      spawnedAt = now - 1000L,
      completedAt = None,
      lastError = None,
      source = "delegate"
    )

  private def mkDelegateRecord(sid: String, parentSid: String, cwd: String, now: Long): DelegateRegistry.Record =
    DelegateRegistry.Record(
      id = sid,
      executor = "nebflow",
      cwd = cwd,
      project = None,
      taskId = None,
      parentSessionId = parentSid,
      title = s"stuck auto spec $sid",
      createdAt = now - 1000L
    )

  private def delegateRec(
    sid: String,
    parentSid: String,
    childRef: ActorRef[AgentCommand],
    supRef: ActorRef[AgentEvent],
    parentRef: ActorRef[AgentCommand],
    now: Long,
    toolName: Option[String],
    toolStartedAt: Long,
    lastProgressSignalAt: Long,
    lastActivityMs: Long = -1L
  ): AgentRecord =
    AgentRecord(
      sessionId = sid,
      ref = childRef,
      kind = AgentKind.Delegate,
      rootSessionId = parentSid,
      parentRef = Some(parentRef),
      parentSessionId = parentSid,
      supervisorRef = Some(supRef),
      startedAt = now - 30 * 60 * 1000L,
      status = AgentStatus.Processing,
      lastActivityMs = if lastActivityMs >= 0L then lastActivityMs else now - threshold - 1000L,
      turnStartedAt = now - threshold - 1000L,
      currentToolName = toolName,
      currentToolStartedAt = toolStartedAt,
      lastProgressSignalAt = lastProgressSignalAt
    )

  private def newHub: IO[(WsHub, Ref[IO, List[io.circe.Json]])] =
    for
      hub <- IO(new WsHub())
      frames <- Ref.of[IO, List[io.circe.Json]](Nil)
      _ <- hub.registerListener(json => frames.update(_ :+ json))
    yield (hub, frames)

  private def watchdogEvents(sid: String, eventType: String): IO[List[io.circe.Json]] =
    IO.blocking {
      val f = watchdogLogTmp / s"${java.time.LocalDate.now()}_events.jsonl"
      if !os.exists(f) then Nil
      else os.read.lines(f).toList.flatMap(l => io.circe.parser.parse(l).toOption)
    }.map(
      _.filter(j =>
        j.hcursor.get[String]("type").toOption.contains(eventType) &&
          j.hcursor.get[String]("sessionId").toOption.contains(sid)
      )
    )

  private def mailboxEvents(parentSid: String): IO[List[AgentCommand.ExternalEvent]] =
    for
      pending <- SessionMailbox.scanPending(parentSid)
      taken <- SessionMailbox.scanTaken(parentSid)
    yield (pending ++ taken).map(_.event)

  private def framesOfType(frames: List[io.circe.Json], tpe: String, sid: String): List[io.circe.Json] =
    frames.filter(j =>
      j.hcursor.get[String]("type").toOption.contains(tpe) &&
        j.hcursor.get[String]("sessionId").toOption.contains(sid)
    )

  // ── 纯判据（误杀判据三态 / 预算判词）─────────────────────────────────────

  test(
    "pure judge: fresh progress signal = Progressing (never killed); stale Bash = NoProgress; stale Grep = Inconclusive"
  ) {
    val now = 1_000_000_000L
    def rec(tool: Option[String], started: Long, progress: Long): AgentRecord =
      AgentRecord(
        sessionId = "pure",
        ref = null,
        kind = AgentKind.Delegate,
        rootSessionId = "root",
        status = AgentStatus.Processing,
        lastActivityMs = now - 11 * 60 * 1000L,
        currentToolName = tool,
        currentToolStartedAt = started,
        lastProgressSignalAt = progress
      )
    val staleTool = now - 11 * 60 * 1000L
    assertEquals(
      StuckAutoRestart.judgeEvidence(rec(Some("Bash"), staleTool, now - 5_000L), now),
      StuckAutoRestart.Evidence.Progressing,
      "fresh progress signal on a long-running tool ⇒ Progressing (anti-false-kill)"
    )
    assertEquals(
      StuckAutoRestart.judgeEvidence(rec(Some("Bash"), staleTool, 0L), now),
      StuckAutoRestart.Evidence.NoProgress,
      "Bash phase with stale/no progress signal ⇒ NoProgress (existing activity bridge no-progress)"
    )
    assertEquals(
      StuckAutoRestart.judgeEvidence(rec(Some("Grep"), staleTool, 0L), now),
      StuckAutoRestart.Evidence.Inconclusive,
      "a tool with no progress sensor ⇒ Inconclusive (notify only, do not restart)"
    )
    assertEquals(
      StuckAutoRestart.judgeEvidence(rec(None, 0L, 0L), now),
      StuckAutoRestart.Evidence.NoProgress,
      "no tool in flight, event stream stalled, no in-flight LLM ⇒ NoProgress"
    )
    // 预算：5 分钟内最多 2 次；第 3 次 ⇒ Freeze；冻结后不再动作。
    val t0 = now
    val s1 = StuckAutoRestart.recordRestart(StuckAutoRestart.State(), t0 - 200_000L)
    assertEquals(StuckAutoRestart.decide(s1, t0), StuckAutoRestart.BudgetDecision.Restart(2))
    val s2 = StuckAutoRestart.recordRestart(s1, t0 - 100_000L)
    assertEquals(StuckAutoRestart.decide(s2, t0), StuckAutoRestart.BudgetDecision.Freeze(2))
    val frozen = StuckAutoRestart.recordFrozen(s2, t0)
    assertEquals(StuckAutoRestart.decide(frozen, t0), StuckAutoRestart.BudgetDecision.AlreadyFrozen)
    // 窗口滑过 5 分钟后旧重启出窗 ⇒ 可再次 Restart(1)。
    val afterWindow = s2.copy(restartAtMs = List(t0 - 6 * 60 * 1000L, t0 - 7 * 60 * 1000L))
    assertEquals(StuckAutoRestart.decide(afterWindow, t0), StuckAutoRestart.BudgetDecision.Restart(1))
  }

  // ── 1) stuck + 无裁决卡 → 触发既有重启路径 ────────────────────────────────

  test("stuck Bash delegate with no adjudication card is auto-restarted via the existing restart path") {
    runCase(Some(escalateFace), None) {
      withRig { (_, res, tmp) =>
        for
          now <- IO(System.currentTimeMillis())
          sid = uid("restart")
          parentSid = s"parent-$sid"
          _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
          _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "wire the pipeline", now))
          _ <- IO(DelegateRegistry.put(mkDelegateRecord(sid, parentSid, tmp.toString, now)))
          childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
          childRef <- res.actorSystem.spawn(mkRecordingActor(childCmds), s"$sid-child")
          supEvts <- Ref.of[IO, List[AgentEvent]](Nil)
          supRef <- res.actorSystem.spawn(mkRecordingEvt(supEvts), s"$sid-sup")
          parentCmds <- Ref.of[IO, List[AgentCommand]](Nil)
          parentRef <- res.actorSystem.spawn(mkRecordingActor(parentCmds), s"$sid-parent")
          rec = delegateRec(
            sid,
            parentSid,
            childRef,
            supRef,
            parentRef,
            now,
            toolName = Some("Bash"),
            toolStartedAt = now - threshold - 1000L,
            lastProgressSignalAt = 0L
          )
          _ <- res.agentRegistry.set(Map(sid -> rec))
          (hub, frames) <- newHub
          budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](Map.empty)
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(200.millis)
          cmds <- childCmds.get
          tasks <- res.subAgentTaskStore.loadTasks(parentSid)
          ws <- frames.get
          evs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
          budgetNow <- budget.get
        yield
          val stops = cmds.collect { case s: AgentCommand.Stop => s }
          assertEquals(stops.size, 1, s"exactly one Stop must be sent, got $cmds")
          assertEquals(
            stops.head.permit.action,
            KillPermit.Action.TerminateTurn,
            "restart must reuse the TerminateTurn permit of the manual restart path"
          )
          assertEquals(
            tasks.find(_.taskId == sid).map(_.status),
            Some("restarting"),
            "task row transitions to restarting (same as manual restart)"
          )
          val stuckFrames = framesOfType(ws, "taskStuck", sid)
          assertEquals(stuckFrames.size, 1, s"one taskStuck broadcast expected, got ${ws.map(_.noSpaces)}")
          assertEquals(stuckFrames.head.hcursor.get[String]("action").toOption, Some("restart"))
          assertEquals(evs.size, 1, "exactly one structured stuck-auto-restart event")
          val ev = evs.head
          assertEquals(ev.hcursor.get[String]("outcome").toOption, Some("restart"))
          assertEquals(ev.hcursor.get[String]("toolName").toOption, Some("Bash"))
          assertEquals(ev.hcursor.get[String]("evidence").toOption, Some("no-progress"))
          assertEquals(ev.hcursor.get[Int]("attempt").toOption, Some(1))
          assertEquals(ev.hcursor.get[Int]("restartsInWindow").toOption, Some(1))
          assertEquals(budgetNow.get(sid).map(_.recent(now).size), Some(1))
      }
    }
  }

  // ── 2) stuck + 有裁决卡 → 不动（维持等人）──────────────────────────────────

  test("stuck delegate with an open adjudication card is left alone (zero action, waits for the human)") {
    runCase(Some(escalateFace), None) {
      withRig { (_, res, tmp) =>
        for
          now <- IO(System.currentTimeMillis())
          sid = uid("pending")
          parentSid = s"parent-$sid"
          _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
          _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "pending card task", now))
          childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
          childRef <- res.actorSystem.spawn(mkRecordingActor(childCmds), s"$sid-child")
          supRef <- res.actorSystem.spawn(mkRecordingEvt(Ref.unsafe(List.empty[AgentEvent])), s"$sid-sup")
          parentRef <- res.actorSystem.spawn(mkRecordingActor(Ref.unsafe(List.empty[AgentCommand])), s"$sid-parent")
          rec = delegateRec(
            sid,
            parentSid,
            childRef,
            supRef,
            parentRef,
            now,
            toolName = Some("Bash"),
            toolStartedAt = now - threshold - 1000L,
            lastProgressSignalAt = 0L
          )
          _ <- res.agentRegistry.set(Map(sid -> rec))
          // 该会话已有挂起裁决卡 / pending ask。
          _ <- res.pendingAdjudicationRef.set(Some((_: String) => IO.pure(true)))
          (hub, frames) <- newHub
          budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](Map.empty)
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(150.millis)
          cmds <- childCmds.get
          tasks <- res.subAgentTaskStore.loadTasks(parentSid)
          ws <- frames.get
          autoEvs1 <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
          autoEvs2 <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoFrozenType)
          det <- watchdogEvents(sid, TaskStuckWatcher.StuckDetectedType)
        yield
          assert(
            cmds.collect { case _: AgentCommand.Stop => true }.isEmpty,
            s"no Stop while a card is pending, got $cmds"
          )
          assertEquals(tasks.find(_.taskId == sid).map(_.status), Some("running"))
          assert(framesOfType(ws, "taskStuck", sid).isEmpty, s"no action broadcast expected, got ${ws.map(_.noSpaces)}")
          assert(autoEvs1.isEmpty && autoEvs2.isEmpty, "no auto restart / freeze event when a card is pending")
          assert(det.exists(_.hcursor.get[String]("sessionId").toOption.contains(sid)), "the suspect stays auditable")
      }
    }
  }

  test("a kill-gate card that was actually raised keeps waiting across dedup ticks (never auto-restarted)") {
    val cardFace = new KillGate.CardFace:
      def escalate(
        s: KillGate.Suspect,
        l: List[KillPermit.Action],
        reason: String,
        onApprove: (String, String) => IO[Unit]
      ): IO[String] = IO.pure("card-stuck-1")
    runCase(Some(escalateFace), Some(cardFace)) {
      withRig { (_, res, tmp) =>
        for
          now <- IO(System.currentTimeMillis())
          sid = uid("card")
          parentSid = s"parent-$sid"
          _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
          _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "card raised task", now))
          childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
          childRef <- res.actorSystem.spawn(mkRecordingActor(childCmds), s"$sid-child")
          supRef <- res.actorSystem.spawn(mkRecordingEvt(Ref.unsafe(List.empty[AgentEvent])), s"$sid-sup")
          parentRef <- res.actorSystem.spawn(mkRecordingActor(Ref.unsafe(List.empty[AgentCommand])), s"$sid-parent")
          rec = delegateRec(
            sid,
            parentSid,
            childRef,
            supRef,
            parentRef,
            now,
            toolName = Some("Bash"),
            toolStartedAt = now - threshold - 1000L,
            lastProgressSignalAt = 0L
          )
          _ <- res.agentRegistry.set(Map(sid -> rec))
          (hub, frames) <- newHub
          budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](Map.empty)
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(150.millis)
          cmds <- childCmds.get
          tasks <- res.subAgentTaskStore.loadTasks(parentSid)
          ws <- frames.get
          autoEvs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
          frozenEvs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoFrozenType)
        yield
          assert(
            cmds.collect { case _: AgentCommand.Stop => true }.isEmpty,
            s"a raised card must keep waiting, got $cmds"
          )
          assertEquals(tasks.find(_.taskId == sid).map(_.status), Some("running"))
          assert(framesOfType(ws, "taskStuck", sid).isEmpty, s"no action broadcast expected, got ${ws.map(_.noSpaces)}")
          assert(autoEvs.isEmpty && frozenEvs.isEmpty, "no auto restart / freeze while the human card stands")
      }
    }
  }

  // ── 3) 有进展的长任务 → 不动（误杀防护）──────────────────────────────────

  test("long-running task with fresh progress is never restarted or frozen, even when the budget is exhausted") {
    runCase(Some(escalateFace), None) {
      withRig { (_, res, tmp) =>
        for
          now <- IO(System.currentTimeMillis())
          sid = uid("longrun")
          parentSid = s"parent-$sid"
          _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
          _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "slow sbt build", now))
          childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
          childRef <- res.actorSystem.spawn(mkRecordingActor(childCmds), s"$sid-child")
          supRef <- res.actorSystem.spawn(mkRecordingEvt(Ref.unsafe(List.empty[AgentEvent])), s"$sid-sup")
          parentRef <- res.actorSystem.spawn(mkRecordingActor(Ref.unsafe(List.empty[AgentCommand])), s"$sid-parent")
          // 工具相位已超 10min，但正信号 5s 前刚刷新 = 仍在推进（合法长任务）。
          rec = delegateRec(
            sid,
            parentSid,
            childRef,
            supRef,
            parentRef,
            now,
            toolName = Some("Bash"),
            toolStartedAt = now - threshold - 1000L,
            lastProgressSignalAt = now - 5_000L
          )
          _ <- res.agentRegistry.set(Map(sid -> rec))
          (hub, frames) <- newHub
          // 预算已满（窗内 2 次）——有进展仍不得冻结。
          budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](
            Map(sid -> StuckAutoRestart.State(restartAtMs = List(now - 60_000L, now - 30_000L)))
          )
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(150.millis)
          cmds <- childCmds.get
          tasks <- res.subAgentTaskStore.loadTasks(parentSid)
          reg <- res.agentRegistry.get
          ws <- frames.get
          autoEvs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
          frozenEvs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoFrozenType)
        yield
          assert(
            cmds.collect { case _: AgentCommand.Stop => true }.isEmpty,
            s"a progressing task must not be stopped, got $cmds"
          )
          assertEquals(tasks.find(_.taskId == sid).map(_.status), Some("running"))
          assertEquals(reg.get(sid).map(_.status), Some(AgentStatus.Processing), "not frozen")
          assert(framesOfType(ws, "stuckAutoNotice", sid).isEmpty, "no freeze notice for a progressing task")
          assert(autoEvs.isEmpty && frozenEvs.isEmpty, "no auto restart / freeze event for a progressing task")
      }
    }
  }

  // ── 3b) 持续有输出的合法长任务（sbt 构建 / 下载）→ 多拍都不动；输出停滞后才动 ──

  test(
    "a continuously outputting Bash command (sbt build / download) is never restarted across ticks; once output stalls it is"
  ) {
    runCase(Some(escalateFace), None) {
      withRig { (_, res, tmp) =>
        for
          now <- IO(System.currentTimeMillis())
          sid = uid("output")
          parentSid = s"parent-$sid"
          _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
          _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "sbt test build", now))
          childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
          childRef <- res.actorSystem.spawn(mkRecordingActor(childCmds), s"$sid-child")
          supRef <- res.actorSystem.spawn(mkRecordingEvt(Ref.unsafe(List.empty[AgentEvent])), s"$sid-sup")
          parentRef <- res.actorSystem.spawn(mkRecordingActor(Ref.unsafe(List.empty[AgentCommand])), s"$sid-parent")
          baseRec = delegateRec(
            sid,
            parentSid,
            childRef,
            supRef,
            parentRef,
            now,
            toolName = Some("Bash"),
            toolStartedAt = now - threshold - 1000L,
            lastProgressSignalAt = now
          )
          _ <- res.agentRegistry.set(Map(sid -> baseRec))
          (hub, frames) <- newHub
          budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](Map.empty)
          // 三拍：活动桥采样持续刷新正信号（= 命令持续有输出 / CPU 活跃）。
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(120.millis)
          _ <- res.agentRegistry.update(m =>
            m.updated(sid, baseRec.copy(lastProgressSignalAt = System.currentTimeMillis()))
          )
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(120.millis)
          _ <- res.agentRegistry.update(m =>
            m.updated(sid, baseRec.copy(lastProgressSignalAt = System.currentTimeMillis()))
          )
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(150.millis)
          cmdsWhile <- childCmds.get
          regWhile <- res.agentRegistry.get
          wsWhile <- frames.get
          autoWhile <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
          frozenWhile <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoFrozenType)
          // 输出停滞：桥不再刷新正信号（旧信号已出有效窗）⇒ 才允许自动重启。
          _ <- res.agentRegistry.update(m =>
            m.updated(sid, baseRec.copy(lastProgressSignalAt = System.currentTimeMillis() - 5 * 60 * 1000L))
          )
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(150.millis)
          cmdsStalled <- childCmds.get
          autoStalled <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
        yield
          assert(
            cmdsWhile.collect { case _: AgentCommand.Stop => true }.isEmpty,
            s"a continuously outputting long task must never be stopped, got $cmdsWhile"
          )
          assertEquals(regWhile.get(sid).map(_.status), Some(AgentStatus.Processing), "not frozen while progressing")
          assert(framesOfType(wsWhile, "stuckAutoNotice", sid).isEmpty, "no auto notice while progressing")
          assert(autoWhile.isEmpty && frozenWhile.isEmpty, "no auto restart / freeze event while progressing")
          assertEquals(
            cmdsStalled.collect { case _: AgentCommand.Stop => true }.size,
            1,
            s"once output stalls the stuck task is auto-restarted, got $cmdsStalled"
          )
          assertEquals(autoStalled.size, 1)
          assertEquals(autoStalled.head.hcursor.get[String]("evidence").toOption, Some("no-progress"))
      }
    }
  }

  // ── 4) 预算内第 2 次 → 重启；超预算 → 冻结 + 单次通知 ──────────────────────

  test("second restart within budget is allowed; the third tick freezes (not failed) and notifies exactly once") {
    runCase(Some(escalateFace), None) {
      withRig { (_, res, tmp) =>
        for
          now <- IO(System.currentTimeMillis())
          sid = uid("budget")
          parentSid = s"parent-$sid"
          _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
          _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "build the widget", now))
          _ <- IO(DelegateRegistry.put(mkDelegateRecord(sid, parentSid, tmp.toString, now)))
          childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
          childRef <- res.actorSystem.spawn(mkRecordingActor(childCmds), s"$sid-child")
          supRef <- res.actorSystem.spawn(mkRecordingEvt(Ref.unsafe(List.empty[AgentEvent])), s"$sid-sup")
          parentRef <- res.actorSystem.spawn(mkRecordingActor(Ref.unsafe(List.empty[AgentCommand])), s"$sid-parent")
          rec = delegateRec(
            sid,
            parentSid,
            childRef,
            supRef,
            parentRef,
            now,
            toolName = Some("Bash"),
            toolStartedAt = now - threshold - 1000L,
            lastProgressSignalAt = 0L
          )
          _ <- res.agentRegistry.set(Map(sid -> rec))
          (hub, frames) <- newHub
          budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](Map.empty)
          // tick 1 + tick 2：预算内自动重启两次。
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(120.millis)
          stopsAfter1 <- childCmds.get.map(_.collect { case s: AgentCommand.Stop => s }.size)
          evsAfter1 <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(120.millis)
          stopsAfter2 <- childCmds.get.map(_.collect { case s: AgentCommand.Stop => s }.size)
          evsAfter2 <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
          // tick 3：超预算 → 冻结（同 registry 记录仍 Processing、无进展）。
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(200.millis)
          stopsAfter3 <- childCmds.get.map(_.collect { case s: AgentCommand.Stop => s }.size)
          tasks <- res.subAgentTaskStore.loadTasks(parentSid)
          record <- IO(DelegateRegistry.find(sid))
          reg <- res.agentRegistry.get
          ws <- frames.get
          frozenEvs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoFrozenType)
          autoEvs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
          mail1 <- mailboxEvents(parentSid)
          // tick 4：再扫描（不重复通知）。
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(150.millis)
          ws2 <- frames.get
          mail2 <- mailboxEvents(parentSid)
          frozenEvs2 <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoFrozenType)
        yield
          assertEquals(stopsAfter1, 1, "first stuck tick restarts once")
          assertEquals(evsAfter1.size, 1)
          assertEquals(evsAfter1.head.hcursor.get[Int]("attempt").toOption, Some(1))
          assertEquals(stopsAfter2, 2, "second stuck tick within the 5min budget restarts again")
          assertEquals(evsAfter2.size, 2)
          assertEquals(evsAfter2.last.hcursor.get[Int]("attempt").toOption, Some(2))
          assertEquals(stopsAfter3, 2, "over budget: no third Stop — freeze instead")
          // 冻结（不是 failed）
          val row = tasks.find(_.taskId == sid)
          assertEquals(row.map(_.status), Some(DelegateFreeze.TaskStatus), s"task row must be frozen, got $row")
          assertEquals(reg.get(sid).map(_.status), Some(AgentStatus.Frozen))
          assertEquals(
            reg.get(sid).flatMap(_.frozenReason),
            Some(DelegateFreeze.wireValue(DelegateFreeze.Reason.ToolFailure))
          )
          assert(record.flatMap(_.frozenSince).isDefined, "DelegateRegistry frozenSince persisted")
          assertEquals(
            record.flatMap(_.frozenTrigger),
            Some(StuckAutoRestart.Trigger),
            "structured trigger identifies the stuck auto-restart exhaustion"
          )
          // 单次通知：邮箱回执 1 条 + stuckAutoNotice 帧 1 条 + taskStuck(frozen) 1 条。
          val receptive = mail1.filter(e =>
            e.eventType == "frozen" &&
              io.circe.Json.fromJsonObject(e.metadata).hcursor.get[String]("frozenDelegateId").toOption.contains(sid)
          )
          assertEquals(receptive.size, 1, s"exactly one parent receipt expected, got ${mail1.map(_.eventType)}")
          assert(
            receptive.head.payload.contains(DelegateFreeze.TaskStatus) || receptive.head.payload.contains("FROZEN")
          )
          assert(receptive.head.payload.contains("Bash"), "notification states which tool call is stuck")
          assert(receptive.head.payload.contains("wake delegate:"), "notification states what the human should do")
          val notices = framesOfType(ws, "stuckAutoNotice", sid)
          assertEquals(notices.size, 1, s"one stuckAutoNotice frame expected, got ${ws.map(_.noSpaces)}")
          val notice = notices.head
          assertEquals(notice.hcursor.get[String]("kind").toOption, Some("frozen"))
          assertEquals(notice.hcursor.get[String]("toolName").toOption, Some("Bash"))
          assertEquals(notice.hcursor.get[String]("task").toOption, Some("build the widget"))
          assertEquals(notice.hcursor.get[Int]("autoRestarts").toOption, Some(2))
          assert(
            notice.hcursor.get[String]("detail").toOption.exists(_.contains("Action:")),
            "notification carries the human action"
          )
          assertEquals(framesOfType(ws, "delegateFrozen", sid).size, 1)
          assertEquals(
            framesOfType(ws, "taskStuck", sid).map(_.hcursor.get[String]("action").toOption),
            List(Some("restart"), Some("restart"), Some("frozen"))
          )
          assertEquals(frozenEvs.size, 1, "one structured stuck-auto-frozen event")
          val fev = frozenEvs.head
          assertEquals(fev.hcursor.get[String]("outcome").toOption, Some("frozen"))
          assertEquals(fev.hcursor.get[String]("toolName").toOption, Some("Bash"))
          assertEquals(fev.hcursor.get[Int]("restartsInWindow").toOption, Some(2))
          assertEquals(autoEvs.size, 2, "two structured restart events before the freeze")
          // 再扫描：不重复通知。
          assertEquals(mail2.size, mail1.size, "re-scan must not send a second receipt")
          assertEquals(framesOfType(ws2, "stuckAutoNotice", sid).size, 1, "re-scan must not send a second notice")
          assertEquals(frozenEvs2.size, 1, "re-scan must not write a second frozen event")
      }
    }
  }

  // ── 5) 无进度传感器的工具（Grep）→ 拿不准只通知一次，不重启 ──────────────────

  test("stuck Grep (no progress sensor) is inconclusive: notify exactly once, never auto-restart or freeze") {
    runCase(Some(escalateFace), None) {
      withRig { (_, res, tmp) =>
        for
          now <- IO(System.currentTimeMillis())
          sid = uid("grep")
          parentSid = s"parent-$sid"
          _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
          _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "grep the repo", now))
          childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
          childRef <- res.actorSystem.spawn(mkRecordingActor(childCmds), s"$sid-child")
          supRef <- res.actorSystem.spawn(mkRecordingEvt(Ref.unsafe(List.empty[AgentEvent])), s"$sid-sup")
          parentRef <- res.actorSystem.spawn(mkRecordingActor(Ref.unsafe(List.empty[AgentCommand])), s"$sid-parent")
          rec = delegateRec(
            sid,
            parentSid,
            childRef,
            supRef,
            parentRef,
            now,
            toolName = Some("Grep"),
            toolStartedAt = now - threshold - 1000L,
            lastProgressSignalAt = 0L
          )
          _ <- res.agentRegistry.set(Map(sid -> rec))
          (hub, frames) <- newHub
          budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](Map.empty)
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(150.millis)
          ws1 <- frames.get
          evs1 <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoInconclusiveType)
          // 第二拍同段去重：仍无卡，不重复通知。
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(150.millis)
          ws2 <- frames.get
          evs2 <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoInconclusiveType)
          cmds <- childCmds.get
          tasks <- res.subAgentTaskStore.loadTasks(parentSid)
          reg <- res.agentRegistry.get
          frozenEvs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoFrozenType)
          autoEvs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
        yield
          assert(
            cmds.collect { case _: AgentCommand.Stop => true }.isEmpty,
            s"inconclusive must not restart, got $cmds"
          )
          assertEquals(tasks.find(_.taskId == sid).map(_.status), Some("running"), "not frozen / not failed")
          assertEquals(reg.get(sid).map(_.status), Some(AgentStatus.Processing))
          val notices1 = framesOfType(ws1, "stuckAutoNotice", sid)
          assertEquals(notices1.size, 1, s"one inconclusive notice expected, got ${ws1.map(_.noSpaces)}")
          val n = notices1.head
          assertEquals(n.hcursor.get[String]("kind").toOption, Some("inconclusive"))
          assertEquals(n.hcursor.get[String]("toolName").toOption, Some("Grep"))
          assertEquals(n.hcursor.get[String]("task").toOption, Some("grep the repo"))
          assert(n.hcursor.get[String]("detail").toOption.exists(_.contains("human review required")))
          assertEquals(
            framesOfType(ws1, "taskStuck", sid).map(_.hcursor.get[String]("action").toOption),
            List(Some("inconclusive"))
          )
          assertEquals(evs1.size, 1, "one structured stuck-auto-inconclusive event")
          assertEquals(evs1.head.hcursor.get[String]("evidence").toOption, Some("inconclusive"))
          assertEquals(evs1.head.hcursor.get[String]("outcome").toOption, Some("inconclusive"))
          // 第二拍：不重复通知。
          assertEquals(framesOfType(ws2, "stuckAutoNotice", sid).size, 1, "no duplicate notice on the next tick")
          assertEquals(evs2.size, 1, "no duplicate inconclusive event on the next tick")
          assert(frozenEvs.isEmpty && autoEvs.isEmpty)
      }
    }
  }

  // ── 6) 无在飞工具 + 事件流停滞（无在飞 LLM）→ 无进展，自动重启 ────────────

  test("delegate Processing with no tool in flight and a stalled event stream is auto-restarted (NoProgress)") {
    runCase(Some(escalateFace), None) {
      withRig { (_, res, tmp) =>
        for
          now <- IO(System.currentTimeMillis())
          sid = uid("idle-tool")
          parentSid = s"parent-$sid"
          _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
          _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "event-stream stalled", now))
          childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
          childRef <- res.actorSystem.spawn(mkRecordingActor(childCmds), s"$sid-child")
          supRef <- res.actorSystem.spawn(mkRecordingEvt(Ref.unsafe(List.empty[AgentEvent])), s"$sid-sup")
          parentRef <- res.actorSystem.spawn(mkRecordingActor(Ref.unsafe(List.empty[AgentCommand])), s"$sid-parent")
          rec = delegateRec(
            sid,
            parentSid,
            childRef,
            supRef,
            parentRef,
            now,
            toolName = None,
            toolStartedAt = 0L,
            lastProgressSignalAt = 0L
          )
          _ <- res.agentRegistry.set(Map(sid -> rec))
          (hub, frames) <- newHub
          budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](Map.empty)
          _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
          _ <- IO.sleep(200.millis)
          cmds <- childCmds.get
          tasks <- res.subAgentTaskStore.loadTasks(parentSid)
          evs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
        yield
          assertEquals(cmds.collect { case _: AgentCommand.Stop => true }.size, 1, s"one Stop expected, got $cmds")
          assertEquals(tasks.find(_.taskId == sid).map(_.status), Some("restarting"))
          assertEquals(evs.size, 1)
          assertEquals(evs.head.hcursor.get[String]("evidence").toOption, Some("no-progress"))
          assertEquals(evs.head.hcursor.get[String]("outcome").toOption, Some("restart"))
      }
    }
  }

end StuckAutoRestartSpec
