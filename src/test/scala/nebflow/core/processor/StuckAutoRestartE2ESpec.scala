package nebflow.core.processor

import cats.effect.std.Dispatcher
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import fs2.Stream
import munit.CatsEffectSuite
import nebflow.actor.*
import nebflow.agent.{AgentLibrary, BackoffSupervisor, SharedResources, SubAgentTaskStore}
import nebflow.core.compact.HistoryArchiver
import nebflow.core.delegate.{DelegateFreeze, DelegateRegistry}
import nebflow.core.mail.SessionMailbox
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.{BgTaskRegistry, FileLockManager, ShellSession}
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.gateway.WsHub
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*
import nebflow.shared.killgate.KillPermit

import scala.concurrent.duration.*

/**
 * #5247 端到端（真实 OS 挂死子进程 + 真实 BackoffSupervisor 检查点续跑 + 冻结通知单发）：
 *
 *   A. 自动重启链路：stuck delegate（Bash 工具相位无进展、无裁决卡）⇒ watcher 自动重启
 *      走与手动 restart 同一入口（AgentControlTool.restartByWatchdog → Stop）⇒ 真实挂死
 *      子进程（`sleep 300`，经 ShellSession 注册）在时限内被进程树回收 ⇒ BackoffSupervisor
 *      收 Terminated 后从 SessionStore 持久化检查点续跑（recovered messages + continue
 *      指令）⇒ 自动重启通知只发一次（taskStuck action=restart 1 帧 + 结构化事件 1 条）。
 *   B. 超预算冻结链路：同一挂死子进程形态，预算已耗尽（窗内 2 次）⇒ 冻结（不是 failed），
 *      挂死进程树被回收，父会话冻结回执 1 条 + stuckAutoNotice 1 帧，再扫描不重复通知。
 *
 * 说明：「挂死的工具子进程」用测试桩启动（真实 `sleep 300` 子进程经 ShellSession 登记），
 * 子会话 actor 用测试桩行为处理 `AgentCommand.Stop` 并调用生产同一收殓原语
 * `BgTaskRegistry.reclaimSession`（= AgentActor.Stop handler 的 `killSessionShellProcesses`
 * 调用）；检查点续跑走真实 `BackoffSupervisor` + `SubAgentTaskStore` + `SessionStore`。
 */
class StuckAutoRestartE2ESpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 90.seconds

  private val threshold = 10 * 60 * 1000L
  private val watchdogLogTmp = os.temp.dir(prefix = "stuck-auto-e2e-watchdog")
  private val originalRoot = PathUtil.dataRoot

  override def beforeAll(): Unit =
    WatchdogEventLog.setLogDirForTest(watchdogLogTmp.toNIO)

  override def afterAll(): Unit =
    WatchdogEventLog.resetLogDirForTest()

  private val fakeLlm = new LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("fake llm not expected here"))
    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.raiseError[IO](new RuntimeException("fake llm not expected here"))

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

  private def mkRecordingActor(record: Ref[IO, List[AgentCommand]]): Behavior[AgentCommand] =
    def loop: Behavior[AgentCommand] =
      Behaviors.receiveMessage[AgentCommand](cmd => record.update(_ :+ cmd).as(loop))
    loop

  private def mkRecordingEvt(record: Ref[IO, List[AgentEvent]]): Behavior[AgentEvent] =
    def loop: Behavior[AgentEvent] =
      Behaviors.receiveMessage[AgentEvent](evt => record.update(_ :+ evt).as(loop))
    loop

  private def waitUntil(timeout: FiniteDuration, every: FiniteDuration = 50.millis)(
    cond: IO[Boolean]
  ): IO[Unit] =
    def go(deadline: Long): IO[Unit] =
      cond.flatMap {
        case true => IO.unit
        case false =>
          if System.currentTimeMillis() >= deadline then
            IO.raiseError(new AssertionError("waitUntil: condition not met in time"))
          else IO.sleep(every) >> go(deadline)
      }
    go(System.currentTimeMillis() + timeout.toMillis)

  private def isAlivePid(pid: Long): IO[Boolean] =
    IO {
      val opt = java.lang.ProcessHandle.of(pid)
      opt.isPresent && opt.get().isAlive
    }

  /** Windows 盘符路径 → Git Bash 可用的 `/c/...` 形式；POSIX 原样。 */
  private def bashPath(p: os.Path): String =
    val s = p.toString.replace('\\', '/')
    if s.length >= 2 && s(1) == ':' then "/" + s.head.toLower + s.substring(2) else s

  /**
   * 在会话名下启动一个真实挂死子进程（bash 把自身 PID 写入 pid 文件后 `sleep 300`），
   * 经 ShellSession 登记到该 session 的 activeProcesses（= Bash 工具前台子进程的同款登记面）。
   */
  private def startHungProcess(sid: String, tmp: os.Path): IO[Long] =
    val pidFile = tmp / "hung-child.pid"
    // Windows：MSYS bash 的 `$$` 是 MSYS pid，Java `ProcessHandle.of` 需要 WinPID（`/proc/$$/winpid`）。
    val cmd =
      "p=$(cat /proc/$$/winpid 2>/dev/null || echo $$); echo \"$p\" > '" + bashPath(pidFile) + "'; sleep 300"
    for
      shell <- ShellSession.forSession(sid, Some(tmp.toString))
      _ <- shell.execute(cmd, 300.seconds, isBackground = false).start.void
      _ <- waitUntil(10.seconds)(
        IO.blocking(os.exists(pidFile)).flatMap {
          case false => IO.pure(false)
          case true =>
            IO.blocking(os.read(pidFile).trim).map(s => s.nonEmpty && s.forall(_.isDigit)).handleError(_ => false)
        }
      )
      pid <- IO.blocking(os.read(pidFile).trim.toLong)
      alive <- isAlivePid(pid)
      _ <- IO(assert(alive, s"hung child pid=$pid must be alive before the test action"))
    yield pid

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
      title = s"stuck auto e2e $sid",
      createdAt = now - 1000L
    )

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

  private def withIsolated[A](tmp: os.Path)(program: IO[A]): IO[A] =
    IO(PathUtil.setDataRoot(tmp / "data")) *> program.guarantee(IO(PathUtil.setDataRoot(originalRoot)))

  private def runGated(program: IO[Unit]): Unit =
    KillGate.clearJudge()
    KillGate.clearCard()
    KillGate.SegmentLedger.clear()
    KillGatePauses.clear()
    nebflow.shared.killgate.JudgeVerdictLedger.clear()
    KillGate.setJudge(escalateFace)
    try program.unsafeRunSync()
    finally
      KillGate.clearJudge()
      KillGate.clearCard()
      KillGate.SegmentLedger.clear()
      KillGatePauses.clear()
      nebflow.shared.killgate.JudgeVerdictLedger.clear()

  // ── A) 自动重启：进程树回收 + 检查点续跑 + 通知单发 ──────────────────────────

  test(
    "stuck tool subprocess is reclaimed within the limit, the turn resumes from the persisted checkpoint, and the restart notice is sent once"
  ) {
    val system = ActorSystem(s"stuck-auto-e2e-a-${scala.util.Random.nextInt(100000)}")
    val tmp = os.temp.dir(prefix = "nb-stuck-auto-e2e-a-")
    val sid = s"delegate-auto-e2e-a-${System.nanoTime() % 100000000L}"
    val parentSid = s"parent-$sid"
    try
      runGated {
        withIsolated(tmp) {
          (for
            res <- mkResources(system, tmp)
            now <- IO(System.currentTimeMillis())
            _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
            _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "hung tool task", now))
            _ <- IO(DelegateRegistry.put(mkDelegateRecord(sid, parentSid, tmp.toString, now)))
            // 持久化检查点（续跑载体）
            _ <- res.sessionStore.saveMessagesForSession(
              sid,
              List(
                Message(MessageRole.User, Left("original task prompt")),
                Message(MessageRole.Assistant, Left("checkpoint: half done"))
              )
            )
            // 真实挂死子进程（经 ShellSession 登记到 sid 的 activeProcesses）
            pid <- startHungProcess(sid, tmp)
            childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
            // 子会话 actor 桩：Stop → 生产同款收殓原语（reclaimSession = killSessionProcesses）
            // → actor 停止 → BackoffSupervisor 收 Terminated。
            child1 <- system.spawn(
              {
                def child1Loop: Behavior[AgentCommand] =
                  Behaviors.receiveMessage[AgentCommand] {
                    case stop: AgentCommand.Stop =>
                      childCmds.update(_ :+ stop) *>
                        BgTaskRegistry.reclaimSession(Some(sid), _ => IO.unit, parentSid, stop.permit) *>
                        IO.pure(Behaviors.stopped[AgentCommand])
                    case other => childCmds.update(_ :+ other).as(child1Loop)
                  }
                child1Loop
              },
              s"$sid-child1"
            )
            spawnReceived <- Ref.of[IO, List[List[Message]]](Nil)
            inputReceived <- Ref.of[IO, List[String]](Nil)
            spawnSeq <- Ref.of[IO, Int](0)
            supervisor <- system.spawn(
              BackoffSupervisor(
                childRef = child1,
                childSpawnFn = (_, recovered) =>
                  spawnReceived.update(_ :+ recovered) *>
                    spawnSeq.updateAndGet(_ + 1).flatMap { n =>
                      def child2Loop: Behavior[AgentCommand] =
                        Behaviors.receiveMessage[AgentCommand] {
                          case AgentCommand.UserInput(text, _, _, _, _, _, _, _, _, _, _, _, _, _, _) =>
                            inputReceived.update(_ :+ text).as(child2Loop)
                          case AgentCommand.ResumeFromBoundary(_) =>
                            inputReceived.update(_ :+ "ResumeFromBoundary").as(child2Loop)
                          case _ => IO.pure(child2Loop)
                        }
                      system.spawn(child2Loop, s"$sid-child2-$n")
                    },
                childName = sid,
                parentRef = None,
                description = "hung tool task",
                agentName = "Worker",
                subagentId = sid,
                parentSessionId = parentSid,
                resources = res,
                initialPrompt = "original task prompt",
                source = "delegate",
                minBackoff = 50.millis,
                maxBackoff = 200.millis,
                maxRestarts = 2
              ),
              s"$sid-adapter"
            )
            parentRef <- system.spawn(mkRecordingActor(Ref.unsafe(List.empty[AgentCommand])), s"$sid-parent")
            rec = AgentRecord(
              sessionId = sid,
              ref = child1,
              kind = AgentKind.Delegate,
              rootSessionId = parentSid,
              parentRef = Some(parentRef),
              parentSessionId = parentSid,
              supervisorRef = Some(supervisor),
              startedAt = now - 30 * 60 * 1000L,
              status = AgentStatus.Processing,
              lastActivityMs = now - threshold - 1000L,
              turnStartedAt = now - threshold - 1000L,
              currentToolName = Some("Bash"),
              currentToolStartedAt = now - threshold - 1000L,
              lastProgressSignalAt = 0L
            )
            _ <- res.agentRegistry.set(Map(sid -> rec))
            hub <- IO(new WsHub())
            frames <- Ref.of[IO, List[io.circe.Json]](Nil)
            _ <- hub.registerListener(json => frames.update(_ :+ json))
            budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](Map.empty)
            _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
            // ① 挂死工具子进程在时限内被回收
            _ <- waitUntil(10.seconds)(isAlivePid(pid).map(!_))
            // ② 回合从检查点续跑（supervisor 恢复持久化消息并注入 continue 指令）
            _ <- waitUntil(20.seconds)(inputReceived.get.map(_.nonEmpty))
            spawnMsgs <- spawnReceived.get
            inputs <- inputReceived.get
            cmds <- childCmds.get
            ws <- frames.get
            evs <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoRestartType)
            tasks <- res.subAgentTaskStore.loadTasks(parentSid)
          yield
            val stops = cmds.collect { case s: AgentCommand.Stop => s }
            assertEquals(stops.size, 1, s"one Stop must have been delivered, got $cmds")
            assertEquals(stops.head.permit.action, KillPermit.Action.TerminateTurn)
            assert(spawnMsgs.size == 1, s"supervisor should respawn exactly once, got ${spawnMsgs.size}")
            assert(
              spawnMsgs.head.exists(_.textContent.contains("checkpoint: half done")),
              s"the respawn must recover the persisted checkpoint messages, got ${spawnMsgs.head}"
            )
            assert(
              inputs.exists(t => t.toLowerCase.contains("continue") || t == "ResumeFromBoundary"),
              s"resume instruction expected (continue nudge or ResumeFromBoundary), got $inputs"
            )
            assertEquals(
              framesOfType(ws, "taskStuck", sid).map(_.hcursor.get[String]("action").toOption),
              List(Some("restart")),
              "exactly one restart notification"
            )
            assertEquals(
              framesOfType(ws, "stuckAutoNotice", sid).size,
              0,
              "restart is not a freeze/inconclusive notice"
            )
            assertEquals(evs.size, 1, "exactly one structured stuck-auto-restart event")
            assertEquals(evs.head.hcursor.get[String]("outcome").toOption, Some("restart"))
            assertEquals(evs.head.hcursor.get[String]("toolName").toOption, Some("Bash"))
            assert(
              tasks.find(_.taskId == sid).exists(t => t.status != "failed"),
              s"restart must not fail the task row: $tasks"
            )
          ).attempt
            .flatMap {
              case Right(_) => IO.unit
              case Left(e) => IO.raiseError(e)
            }
            .guarantee(ShellSession.killSessionProcesses(Some(sid)).attempt.void)
        }
      }
    finally
      system.stopAll.attempt.void.unsafeRunSync()
      try os.remove.all(tmp)
      catch case _: Throwable => ()
  }

  // ── B) 超预算冻结：进程树回收 + 非 failed 冻结 + 单次通知 ────────────────────

  test(
    "budget exhaustion freezes (not fails) the stuck delegate, reclaims the hung subprocess, and notifies exactly once"
  ) {
    val system = ActorSystem(s"stuck-auto-e2e-b-${scala.util.Random.nextInt(100000)}")
    val tmp = os.temp.dir(prefix = "nb-stuck-auto-e2e-b-")
    val sid = s"delegate-auto-e2e-b-${System.nanoTime() % 100000000L}"
    val parentSid = s"parent-$sid"
    try
      runGated {
        withIsolated(tmp) {
          (for
            res <- mkResources(system, tmp)
            now <- IO(System.currentTimeMillis())
            _ <- res.sessionStore.getOrCreateSession(parentSid, "parent", agentName = Some("Nebula"))
            _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, sid, "budget exhausted task", now))
            _ <- IO(DelegateRegistry.put(mkDelegateRecord(sid, parentSid, tmp.toString, now)))
            pid <- startHungProcess(sid, tmp)
            childCmds <- Ref.of[IO, List[AgentCommand]](Nil)
            childRef <- system.spawn(mkRecordingActor(childCmds), s"$sid-child")
            supRef <- system.spawn(mkRecordingEvt(Ref.unsafe(List.empty[AgentEvent])), s"$sid-sup")
            parentRef <- system.spawn(mkRecordingActor(Ref.unsafe(List.empty[AgentCommand])), s"$sid-parent")
            rec = AgentRecord(
              sessionId = sid,
              ref = childRef,
              kind = AgentKind.Delegate,
              rootSessionId = parentSid,
              parentRef = Some(parentRef),
              parentSessionId = parentSid,
              supervisorRef = Some(supRef),
              startedAt = now - 30 * 60 * 1000L,
              status = AgentStatus.Processing,
              lastActivityMs = now - threshold - 1000L,
              turnStartedAt = now - threshold - 1000L,
              currentToolName = Some("Bash"),
              currentToolStartedAt = now - threshold - 1000L,
              lastProgressSignalAt = 0L
            )
            _ <- res.agentRegistry.set(Map(sid -> rec))
            hub <- IO(new WsHub())
            frames <- Ref.of[IO, List[io.circe.Json]](Nil)
            _ <- hub.registerListener(json => frames.update(_ :+ json))
            // 预算已耗尽：窗内已有 2 次自动重启。
            budget <- Ref.of[IO, Map[String, StuckAutoRestart.State]](
              Map(sid -> StuckAutoRestart.State(restartAtMs = List(now - 60_000L, now - 30_000L)))
            )
            _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
            // 挂死进程树在冻结时也被回收（预算耗尽不等于留下泄漏进程）。
            _ <- waitUntil(10.seconds)(isAlivePid(pid).map(!_))
            _ <- waitUntil(10.seconds)(
              res.subAgentTaskStore.findByTaskId(sid).map(_.exists(_.status == DelegateFreeze.TaskStatus))
            )
            ws1 <- frames.get
            tasks1 <- res.subAgentTaskStore.loadTasks(parentSid)
            record <- IO(DelegateRegistry.find(sid))
            reg1 <- res.agentRegistry.get
            mail1 <- mailboxEvents(parentSid)
            frozenEvs1 <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoFrozenType)
            // 再扫描：不重复通知。
            _ <- TaskStuckWatcher.scan(res, hub, threshold, autoBudget = budget)
            _ <- IO.sleep(150.millis)
            ws2 <- frames.get
            mail2 <- mailboxEvents(parentSid)
            frozenEvs2 <- watchdogEvents(sid, TaskStuckWatcher.StuckAutoFrozenType)
            cmds <- childCmds.get
          yield
            val row = tasks1.find(_.taskId == sid)
            assertEquals(
              row.map(_.status),
              Some(DelegateFreeze.TaskStatus),
              s"row must be frozen (not failed), got $row"
            )
            assertEquals(reg1.get(sid).map(_.status), Some(AgentStatus.Frozen))
            assertEquals(
              reg1.get(sid).flatMap(_.frozenReason),
              Some(DelegateFreeze.wireValue(DelegateFreeze.Reason.ToolFailure))
            )
            assert(record.flatMap(_.frozenSince).isDefined, "frozen slot persisted in DelegateRegistry")
            assertEquals(record.flatMap(_.frozenTrigger), Some(StuckAutoRestart.Trigger))
            val notices = framesOfType(ws1, "stuckAutoNotice", sid)
            assertEquals(notices.size, 1, s"one freeze notice expected, got ${ws1.map(_.noSpaces)}")
            assertEquals(notices.head.hcursor.get[String]("kind").toOption, Some("frozen"))
            assertEquals(notices.head.hcursor.get[String]("toolName").toOption, Some("Bash"))
            assertEquals(notices.head.hcursor.get[Int]("autoRestarts").toOption, Some(2))
            assertEquals(framesOfType(ws1, "delegateFrozen", sid).size, 1)
            val receipts = mail1.filter(e =>
              e.eventType == "frozen" &&
                io.circe.Json.fromJsonObject(e.metadata).hcursor.get[String]("frozenDelegateId").toOption.contains(sid)
            )
            assertEquals(receipts.size, 1, s"one parent receipt expected, got ${mail1.map(_.eventType)}")
            assertEquals(frozenEvs1.size, 1, "one structured stuck-auto-frozen event")
            // 单发：再扫描不重复
            assertEquals(mail2.size, mail1.size, "no duplicate receipt on re-scan")
            assertEquals(framesOfType(ws2, "stuckAutoNotice", sid).size, 1, "no duplicate notice on re-scan")
            assertEquals(frozenEvs2.size, 1, "no duplicate frozen event on re-scan")
            assert(cmds.isEmpty, s"freeze must not send a Stop (no third restart attempt): $cmds")
          ).attempt
            .flatMap {
              case Right(_) => IO.unit
              case Left(e) => IO.raiseError(e)
            }
            .guarantee(ShellSession.killSessionProcesses(Some(sid)).attempt.void)
        }
      }
    finally
      system.stopAll.attempt.void.unsafeRunSync()
      try os.remove.all(tmp)
      catch case _: Throwable => ()
  }

end StuckAutoRestartE2ESpec
