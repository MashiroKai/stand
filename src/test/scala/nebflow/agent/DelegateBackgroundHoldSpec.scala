package nebflow.agent

import cats.effect.std.Dispatcher
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import fs2.Stream
import io.circe.JsonObject
import munit.CatsEffectSuite
import nebflow.actor.{ActorSystem, AgentCommand, AgentEvent, AgentKind, AgentRecord, Behavior, Behaviors}
import nebflow.core.compact.HistoryArchiver
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.{BgTaskOutputStore, BgTaskRegistry, FileLockManager, ShellSession}
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.{
  FallbackAttempt,
  LlmHandle,
  LlmRequest,
  LlmResponse,
  Message,
  MessageRole,
  PathUtil,
  StreamChunk,
  SubAgentTask,
  ThinkingConfig
}

import scala.concurrent.duration.*

/**
 * delegate 终判门 spec（Finish 即清场 · 作者令 2026-12-19 10:53）。
 *
 * 旧语义（等待屏障）：delegate 结束回合时有未结等待型后台作业 ⇒ hold，等完成
 * 通知唤醒复检（2h 墙钟 / 15min 空闲 cap 兜底）。新语义：等待型后台任务**不再**
 * hold 终判——终态产出侧（Finish(done) / 纯文本提醒用尽）已自动结束本会话自有
 * 等待型任务，门下兜底再幂等清场一次；persistent 服务型任务不参与终判也不被清场。
 *
 * 判定机在测试环境缺席（DelegateJudgePort 未注册 face ⇒ None ⇒ fail-open
 * unjudged-completed），release 腿的判词行 = unjudged 注记形态——断言只钉
 * eventType/payload 关键词，不钉判词来源。
 */
class DelegateBackgroundHoldSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 60.seconds

  /**
   * 断言面迁移（清理批 2026-11-04 · 断言面债一）：delegate 轨终态交付面自
   * P2 邮箱化（`6efd3f08c`）起 = **父会话持久邮箱**
   * （`PathUtil.dataRoot/sessions/<sid>/mailbox/pending/<seq>-<identity>.json`，kind=`delegate-terminal`），
   * 不再是 `parentRef ! ExternalEvent`。本 spec 的 A-1/A-2/A-4 走 `source="delegate"`
   * ⇒ 断言只能读邮箱；A-3 走 `source="subtask"`（旧 push 链保留）⇒ 仍读 actor 事件。
   *
   * 数据根指到 target/ 下的临时目录 —— 邮箱落盘不得写进真 `.stand`。
   */
  private val tempRoot: os.Path = os.pwd / "target" / "test-bg-wait-hold"
  private val originalRoot: os.Path = PathUtil.dataRoot

  private def resetRoot(): Unit =
    if os.exists(tempRoot) then
      try os.remove.all(tempRoot)
      catch case _: Throwable => ()
    os.makeDir.all(tempRoot)
    PathUtil.setDataRoot(tempRoot)

  resetRoot()

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  private val fakeLlm = new LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("fake llm not expected here"))
    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.raiseError[IO](new RuntimeException("fake llm not expected here"))

  private def mkStopOnStopProbe(record: Ref[IO, List[AgentCommand]]): Behavior[AgentCommand] =
    def loop: Behavior[AgentCommand] =
      Behaviors.receiveMessage:
        case stop: AgentCommand.Stop =>
          record.update(_ :+ stop).as(Behaviors.stopped)
        case other =>
          record.update(_ :+ other).as(loop)
    loop

  private def mkRecordingCmd(record: Ref[IO, List[AgentCommand]]): Behavior[AgentCommand] =
    def loop: Behavior[AgentCommand] =
      Behaviors.receiveMessage(cmd => record.update(_ :+ cmd).as(loop))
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
      subAgentTaskStore = new SubAgentTaskStore(tmp / "subagent-tasks"),
      voiceMutedRef = voiceMuted
    )

  private def mkTask(parentSid: String, childSid: String): SubAgentTask =
    SubAgentTask(
      taskId = childSid,
      parentSessionId = parentSid,
      agentName = "Worker",
      prompt = "bg-wait test",
      description = "bg-wait test task",
      status = "running",
      retryCount = 0,
      spawnedAt = System.currentTimeMillis(),
      completedAt = None,
      lastError = None,
      source = "delegate"
    )

  private def assistantMsg(text: String): Message =
    Message(MessageRole.Assistant, Left(text))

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

  /**
   * 747cd36a 形态的在册等待任务（描述还原现场：sbt 全量回归）。
   * P2 death-watch 批：fixture 升级为**真进程**（真实 ShellSession + 后台
   * sleep）——活性探针（BgTaskLiveness）读内核进程事实，合成行（无会话无
   * 进程）会被判 owner-lost 收割，hold 语义无从钉住；真进程 ⇒ Alive ⇒ hold，
   * 与生产世界同构。
   */
  private def registerWaitingTask(sessionId: String, jobId: String): IO[Unit] =
    for
      shell <- ShellSession.forSession(sessionId)
      _ <- shell.executeBackground("sleep 3600", jobIdOverride = Some(jobId))
      _ <- BgTaskRegistry.register(jobId, sessionId, "Full test suite (sbt -batch test)", kind = "local")
      // 与生产同构：BashTool 发起后台任务时 open 输出缓冲（finalizeTask 才能翻 cancelled）
      buf <- BgTaskOutputStore.open(jobId)
      _ <- IO(buf.append("running full test suite..."))
    yield ()

  /** fixture 收尾：杀后台进程 + 毁会话 + 出册（幂等，进程绝不泄漏到测试外）。 */
  private def cleanupWaitingTask(sessionId: String, jobId: String): IO[Unit] =
    ShellSession
      .peekSession(sessionId)
      .flatMap(_.fold(IO.unit)(s => s.cancelBackgroundJob(jobId).attempt.void)) *>
      ShellSession.destroySession(sessionId).attempt.void *>
      BgTaskRegistry.unregisterSession(Some(sessionId)).attempt.void

  test("A-1 Finish 即清场：有等待型后台任务在飞 ⇒ 不再 hold，立即交付且自有等待型任务被自动结束") {
    val system = ActorSystem("bgwait-1")
    val tmp = os.temp.dir()
    val parentSid = "bgwait-parent-1"
    val childSid = "delegate-bgwait-1"
    val jobId = "job-bgwait-1"
    for
      resources <- mkResources(system, tmp)
      // 父会话必须是**真会话**：邮箱生产者按父会话在场判定投递
      // （MailboxProducer：会话已删 ⇒ parent-session-gone 跳过写箱）。
      parent <- resources.sessionStore.createSession("Nebula-root", agentName = Some("Nebula"))
      parentSid = parent.id
      _ <- resources.subAgentTaskStore.recordTask(mkTask(parentSid, childSid))
      _ <- registerWaitingTask(childSid, jobId)
      parentEvents <- Ref.of[IO, List[AgentCommand]](Nil)
      parentRef <- system.spawn(mkRecordingCmd(parentEvents), "parent-rec-1")
      childEvents <- Ref.of[IO, List[AgentCommand]](Nil)
      childRef <- system.spawn(mkStopOnStopProbe(childEvents), "bgwait-child-1")
      supervisor <- system.spawn(
        BackoffSupervisor(
          childRef = childRef,
          childSpawnFn = (_, _) => IO.raiseError(new RuntimeException("respawn must not happen in this spec")),
          childName = childSid,
          parentRef = Some(parentRef),
          description = "bg-wait test task",
          agentName = "Worker",
          subagentId = childSid,
          parentSessionId = parentSid,
          resources = resources,
          initialPrompt = "run tests and report",
          source = "delegate"
        ),
        "supervisor-bgwait-1"
      )
      // 回合结束：终稿已写、sbt 回归还在后台跑 ⇒ 不 hold：立即交付 + 门下幂等清场
      _ <- supervisor ! AgentEvent.Completed(
        childSid,
        List(assistantMsg("full suite green — final report: all 55 tests passed"))
      )
      _ <- waitUntil(10.seconds)(
        resources.subAgentTaskStore
          .loadTasks(parentSid)
          .map(_.exists(t => t.taskId == childSid && t.status == "completed"))
      )
      _ <- waitUntil(10.seconds)(terminalMail(parentSid).map(_.nonEmpty))
      _ <- waitUntil(10.seconds)(childEvents.get.map(_.exists(_.isInstanceOf[AgentCommand.Stop])))
      // 自有等待型任务被自动结束（registry 出册 + 留存区 cancelled）
      _ <- waitUntil(10.seconds)(BgTaskRegistry.find(jobId).map(_.isEmpty))
      _ <- waitUntil(10.seconds)(BgTaskOutputStore.read(jobId, 0L).map(_.exists(_.status == "cancelled")))
      stored <- BgTaskOutputStore.read(jobId, 0L)
      mails <- terminalMail(parentSid)
      childCmds <- childEvents.get
      tasks <- resources.subAgentTaskStore.loadTasks(parentSid)
      waiting <- BgTaskRegistry.waitingFor(childSid)
      _ <- cleanupWaitingTask(childSid, jobId)
      _ <- system.stopAll
    yield
      // 交付面：immediate（未等任务完成）；恰一条 delegate-terminal 邮件 + child Stop
      assertEquals(mails.size, 1, s"exactly one terminal mail, got: ${mails.map(_.kind)}")
      assertEquals(mails.head.kind, "delegate-terminal", "the delegate terminal rides the parent's persistent mailbox")
      assertEquals(mails.head.identity, childSid, "mail identity = child session id (one entry per terminal)")
      assertEquals(mails.head.event.eventType, "completed")
      assert(
        mails.head.event.payload.contains("55 tests passed"),
        s"payload must carry the final report: ${mails.head.event.payload}"
      )
      assert(childCmds.exists(_.isInstanceOf[AgentCommand.Stop]), "child must be stopped at terminal")
      assertEquals(tasks.find(_.taskId == childSid).map(_.status), Some("completed"))
      // 清场面：等待型任务被自动取消，等待集清空（不再 hold）
      assertEquals(waiting, Nil, "the session's waiting-type job is cleared at finish")
      assert(
        stored.forall(_.status == "cancelled"),
        s"output store must be finalized cancelled: ${stored.map(_.status)}"
      )
    end for
  }

  test("A-2 回归：无未结后台作业 ⇒ Completed 立即终判（既有行为零漂移）") {
    val system = ActorSystem("bgwait-2")
    val tmp = os.temp.dir()
    val childSid = "delegate-bgwait-2"
    for
      resources <- mkResources(system, tmp)
      parent <- resources.sessionStore.createSession("Nebula-root", agentName = Some("Nebula"))
      parentSid = parent.id
      _ <- resources.subAgentTaskStore.recordTask(mkTask(parentSid, childSid))
      parentEvents <- Ref.of[IO, List[AgentCommand]](Nil)
      parentRef <- system.spawn(mkRecordingCmd(parentEvents), "parent-rec-2")
      childEvents <- Ref.of[IO, List[AgentCommand]](Nil)
      childRef <- system.spawn(mkStopOnStopProbe(childEvents), "bgwait-child-2")
      supervisor <- system.spawn(
        BackoffSupervisor(
          childRef = childRef,
          childSpawnFn = (_, _) => IO.raiseError(new RuntimeException("respawn must not happen in this spec")),
          childName = childSid,
          parentRef = Some(parentRef),
          description = "bg-wait test task",
          agentName = "Worker",
          subagentId = childSid,
          parentSessionId = parentSid,
          resources = resources,
          initialPrompt = "quick task",
          source = "delegate"
        ),
        "supervisor-bgwait-2"
      )
      _ <- supervisor ! AgentEvent.Completed(childSid, List(assistantMsg("pure read done")))
      _ <- waitUntil(10.seconds)(terminalMail(parentSid).map(_.nonEmpty))
      mails <- terminalMail(parentSid)
      _ <- system.stopAll
    yield
      assertEquals(mails.size, 1, s"exactly one terminal mail, got: ${mails.map(_.kind)}")
      assertEquals(mails.head.kind, "delegate-terminal")
      assertEquals(
        mails.head.event.eventType,
        "completed",
        "no wait set ⇒ immediate completion (unchanged legacy behavior)"
      )
    end for
  }

  test("A-4 persistent 保留：服务型任务不参与终判也不被清场——立即交付且任务仍在册且进程存活") {
    val system = ActorSystem("bgwait-4")
    val tmp = os.temp.dir()
    val childSid = "delegate-bgwait-4"
    val jobId = "job-bgwait-4"
    for
      resources <- mkResources(system, tmp)
      parent <- resources.sessionStore.createSession("Nebula-root", agentName = Some("Nebula"))
      parentSid = parent.id
      _ <- resources.subAgentTaskStore.recordTask(mkTask(parentSid, childSid))
      // persistent 服务型任务（长驻 dev server 形态）
      shell <- ShellSession.forSession(childSid)
      _ <- shell.executeBackground("sleep 3600", jobIdOverride = Some(jobId))
      _ <- BgTaskRegistry.register(jobId, childSid, "dev server (persistent)", kind = "local", persistent = true)
      parentEvents <- Ref.of[IO, List[AgentCommand]](Nil)
      parentRef <- system.spawn(mkRecordingCmd(parentEvents), "parent-rec-4")
      childEvents <- Ref.of[IO, List[AgentCommand]](Nil)
      childRef <- system.spawn(mkStopOnStopProbe(childEvents), "bgwait-child-4")
      supervisor <- system.spawn(
        BackoffSupervisor(
          childRef = childRef,
          childSpawnFn = (_, _) => IO.raiseError(new RuntimeException("respawn must not happen in this spec")),
          childName = childSid,
          parentRef = Some(parentRef),
          description = "bg-wait persistent test",
          agentName = "Worker",
          subagentId = childSid,
          parentSessionId = parentSid,
          resources = resources,
          initialPrompt = "task with a persistent service job",
          source = "delegate"
        ),
        "supervisor-bgwait-4"
      )
      _ <- supervisor ! AgentEvent.Completed(childSid, List(assistantMsg("turn done; dev server stays up")))
      _ <- waitUntil(10.seconds)(terminalMail(parentSid).map(_.nonEmpty))
      _ <- waitUntil(10.seconds)(
        resources.subAgentTaskStore
          .loadTasks(parentSid)
          .map(_.exists(t => t.taskId == childSid && t.status == "completed"))
      )
      mails <- terminalMail(parentSid)
      childCmds <- childEvents.get
      tasks <- resources.subAgentTaskStore.loadTasks(parentSid)
      stillRegistered <- BgTaskRegistry.find(jobId)
      health <- shell.getBackgroundJobHealth(jobId)
      _ <- cleanupWaitingTask(childSid, jobId)
      _ <- system.stopAll
    yield
      assertEquals(mails.size, 1, s"exactly one terminal mail, got: ${mails.map(_.kind)}")
      assertEquals(mails.head.kind, "delegate-terminal")
      assertEquals(mails.head.event.eventType, "completed")
      assert(
        mails.head.event.payload.contains("dev server stays up"),
        s"deliverable must ride the terminal delivery: ${mails.head.event.payload}"
      )
      assert(childCmds.exists(_.isInstanceOf[AgentCommand.Stop]), "child stopped at terminal")
      assertEquals(tasks.find(_.taskId == childSid).map(_.status), Some("completed"))
      assert(stillRegistered.exists(_.persistent), s"persistent job must remain registered: $stillRegistered")
      assert(health.exists(_.isAlive), "persistent job process must stay alive (finish does not clear services)")
    end for
  }

  private def parentEventsNow(events: List[AgentCommand]): List[AgentCommand.ExternalEvent] =
    events.collect { case e: AgentCommand.ExternalEvent => e }

  /** delegate 轨终态交付面 = 父会话**持久邮箱**（P2 邮箱化：不再 actor 直投）。 */
  private def terminalMail(parentSid: String): IO[List[nebflow.core.mail.SessionMailbox.Entry]] =
    nebflow.core.mail.SessionMailbox
      .scanPending(parentSid)
      .map(_.filter(_.kind == "delegate-terminal"))
      .handleErrorWith(_ => IO.pure(Nil))

end DelegateBackgroundHoldSpec
