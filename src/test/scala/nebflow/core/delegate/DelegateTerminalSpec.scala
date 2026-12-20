package nebflow.core.delegate

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.actor.{ActorSystem, AgentCommand, AgentEvent, Behavior, Behaviors}
import nebflow.agent.{BackoffSupervisor, SharedResources, SpecResources, SubAgentTaskStore}
import nebflow.core.mail.SessionMailbox
import nebflow.shared.{
  FinishArtifact,
  FinishPayload,
  LlmHandle,
  LlmRequest,
  LlmResponse,
  Message,
  MessageRole,
  PathUtil,
  StreamChunk,
  SubAgentTask
}

import scala.concurrent.duration.*

class DelegateTerminalSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-delegate-terminal"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  nebflow.ForceRemove.removeAll(tempRoot)
  os.makeDir.all(tempRoot)

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  override def beforeEach(context: munit.BeforeEach): Unit =
    nebflow.ForceRemove.removeAll(tempRoot / "chains")
    nebflow.ForceRemove.removeAll(tempRoot / "delegates")
    nebflow.ForceRemove.removeAll(tempRoot / "subagent-tasks")

  private def mkResources(system: ActorSystem): IO[SharedResources] =
    SpecResources.mkResources(system, tempRoot, new SilentLlm)

  private class SilentLlm extends LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("send not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
    ): fs2.Stream[IO, StreamChunk] =
      fs2.Stream(StreamChunk.TextDelta("ok"), StreamChunk.Done(None, None))

  private def seedRecord(id: String, parent: String = "nebula-root"): Unit =
    DelegateRegistry.put(
      DelegateRegistry.Record(
        id = id,
        executor = "nebflow",
        cwd = tempRoot.toString,
        project = None,
        taskId = Some("71"),
        parentSessionId = parent,
        title = "seeded",
        createdAt = 1L,
        branch = Some(s"delegate/$id"),
        baseBranch = Some("main"),
        projectWorkspace = Some(tempRoot.toString)
      )
    )

  test("terminal cleanup writes failed verdicts and never double-writes the completed leg") {
    val system = ActorSystem(s"dt-cleanup-${scala.util.Random.nextInt(100000)}")
    for
      res <- mkResources(system)
      _ = seedRecord("delegate-nebflow-fail")
      _ <- DelegateTerminal.onTerminalCleanup(res, "delegate-nebflow-fail", "nebula-root", "failed", "failed")
      before = ChainStore
        .listSync()
        .flatMap(_.entries)
        .count(e => e.kind == "terminal-verdict" && e.payload.hcursor.get[String]("source").toOption.contains("engine"))
      _ <- DelegateTerminal.onTerminalCleanup(res, "delegate-nebflow-fail", "nebula-root", "completed", "completed")
      after = ChainStore
        .listSync()
        .flatMap(_.entries)
        .count(e => e.kind == "terminal-verdict" && e.payload.hcursor.get[String]("source").toOption.contains("engine"))
      _ <- system.stopAll.handleErrorWith(_ => IO.unit)
    yield
      assertEquals(before, 1)
      assertEquals(after, before)
      assert(
        ChainStore
          .listSync()
          .flatMap(_.entries)
          .filter(e =>
            e.kind == "terminal-verdict" && e.payload.hcursor.get[String]("source").toOption.contains("engine")
          )
          .forall(_.payload.hcursor.get[String]("verdict").toOption.contains("failed"))
      )
  }

  // ── A6：Finish 载荷的终态分流（活路径 = BackoffSupervisor 的 Completed 分流）─────
  // 来龙去脉：#5555（e53c9ce93）删了 DelegateTerminal.onCompleted 死路径时把本组两条
  // 命名测试连根删了；作者令 2026-12-20「恢复覆盖，不动 trace」。现行活路径：done 腿
  // 走 completeNormally → notifyParentAndStop("completed", 父载荷 = textPayload)；
  // waiting 腿走 BackoffSupervisor:Completed(isWaiting) → parkStandby + 待命回执，
  // 任务行留 running、父会话不收完成回执、completed 腿之外的终态才有判词行。
  // （spec 资源照 SpecResources 建，但 actorSystem/subAgentTaskStore 需实值，故 copy。）

  private def mkSupResources(system: ActorSystem): IO[SharedResources] =
    SpecResources
      .mkResources(system, tempRoot, new SilentLlm)
      .map(
        _.copy(actorSystem = system, subAgentTaskStore = new SubAgentTaskStore(tempRoot / "subagent-tasks"))
      )

  private def mkRecordingChild(record: Ref[IO, List[AgentCommand]]): Behavior[AgentCommand] =
    def loop: Behavior[AgentCommand] = Behaviors.receiveMessage(cmd => record.update(_ :+ cmd).as(loop))
    loop

  private def mkParentRecorder(record: Ref[IO, List[AgentCommand]]): Behavior[AgentCommand] =
    def loop: Behavior[AgentCommand] = Behaviors.receiveMessage(cmd => record.update(_ :+ cmd).as(loop))
    loop

  private def mkTask(parentSid: String, childSid: String): SubAgentTask =
    SubAgentTask(
      taskId = childSid,
      parentSessionId = parentSid,
      agentName = "Worker",
      prompt = "gate fix brief",
      description = "gate fix",
      status = "running",
      retryCount = 0,
      spawnedAt = System.currentTimeMillis(),
      completedAt = None,
      lastError = None,
      source = "delegate"
    )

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

  private def verdictCount: Int =
    ChainStore.listSync().flatMap(_.entries).count(_.kind == "terminal-verdict")

  test("A6 Finish(done) ⇒ Release，父载荷含 summary / artifacts / verification / issues 四块") {
    val system = ActorSystem(s"dt-a6-done-${scala.util.Random.nextInt(100000)}")
    // 每测试独立父会话：SessionMailbox 持久化且 beforeEach 不清 sessions，防跨用例串扰
    val parentSid = "nebula-root-a6-done"
    val childId = "delegate-a6-done"
    for
      res <- mkSupResources(system)
      cmds <- Ref.of[IO, List[AgentCommand]](Nil)
      child <- system.spawn(mkRecordingChild(cmds), "dt-a6-done-child")
      parentCmds <- Ref.of[IO, List[AgentCommand]](Nil)
      parentRef <- system.spawn(mkParentRecorder(parentCmds), "dt-a6-done-parent")
      _ = seedRecord(childId, parentSid)
      _ <- res.sessionStore.getOrCreateSession(parentSid, "root")
      _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, childId))
      supervisor <- system.spawn(
        BackoffSupervisor(
          childRef = child,
          childSpawnFn = (_, _) => system.spawn(mkRecordingChild(cmds), "dt-a6-done-child-respawn"),
          childName = childId,
          parentRef = Some(parentRef),
          description = "gate fix",
          agentName = "Worker",
          subagentId = childId,
          parentSessionId = parentSid,
          resources = res,
          initialPrompt = "brief",
          source = "delegate"
        ),
        "dt-a6-done-supervisor"
      )
      payload = FinishPayload(
        status = FinishPayload.Done,
        summary = "Shipped the gate fix.",
        artifacts = List(FinishArtifact("/abs/report.md", Some("report"), Some("the PR report"))),
        verification = Some("sbt compile EXIT=0"),
        issues = List("PR-B pending")
      )
      _ <- supervisor ! AgentEvent.Completed(
        childId,
        List(Message(MessageRole.Assistant, Left("ignored loose text"))),
        finish = Some(payload)
      )
      _ <- waitUntil(15.seconds)(
        SessionMailbox.scanPending(parentSid).map(_.exists(_.event.eventType == "completed"))
      )
      mailed <- SessionMailbox.scanPending(parentSid)
      tasks <- res.subAgentTaskStore.loadTasks(parentSid)
      _ <- system.stopAll.handleErrorWith(_ => IO.unit)
    yield
      val completed = mailed.filter(_.event.eventType == "completed")
      assertEquals(completed.size, 1, s"exactly one completion receipt, got: ${mailed.map(_.event.eventType)}")
      val body = completed.head.event.payload
      assert(body.contains("Shipped the gate fix."), s"summary block missing: $body")
      assert(body.contains("- /abs/report.md (report) — the PR report"), s"artifacts block missing: $body")
      assert(body.contains("Verification: sbt compile EXIT=0"), s"verification block missing: $body")
      assert(body.contains("Issues:") && body.contains("- PR-B pending"), s"issues block missing: $body")
      assert(!body.contains("ignored loose text"), "structured finish payload wins over the loose tail text")
      assertEquals(tasks.find(_.taskId == childId).map(_.status), Some("completed"), "done releases the task row")
      assert(!mailed.exists(_.event.eventType == "standby"), "done is not a standby")
      assertEquals(verdictCount, 0, "the completed leg writes no engine terminal verdict")
  }

  test("A6 Finish(waiting) ⇒ Standby(declared = true)，不释放、不写终判词（外部等待不是完成）") {
    val system = ActorSystem(s"dt-a6-wait-${scala.util.Random.nextInt(100000)}")
    val parentSid = "nebula-root-a6-wait"
    val childId = "delegate-a6-wait"
    for
      res <- mkSupResources(system)
      cmds <- Ref.of[IO, List[AgentCommand]](Nil)
      child <- system.spawn(mkRecordingChild(cmds), "dt-a6-wait-child")
      parentCmds <- Ref.of[IO, List[AgentCommand]](Nil)
      parentRef <- system.spawn(mkParentRecorder(parentCmds), "dt-a6-wait-parent")
      _ = seedRecord(childId, parentSid)
      _ <- res.sessionStore.getOrCreateSession(parentSid, "root")
      _ <- res.subAgentTaskStore.recordTask(mkTask(parentSid, childId))
      supervisor <- system.spawn(
        BackoffSupervisor(
          childRef = child,
          childSpawnFn = (_, _) => system.spawn(mkRecordingChild(cmds), "dt-a6-wait-child-respawn"),
          childName = childId,
          parentRef = Some(parentRef),
          description = "approval",
          agentName = "Worker",
          subagentId = childId,
          parentSessionId = parentSid,
          resources = res,
          initialPrompt = "wait for approval",
          source = "delegate"
        ),
        "dt-a6-wait-supervisor"
      )
      payload = FinishPayload(
        status = FinishPayload.Waiting,
        summary = "Waiting for the author's approval.",
        waitFor = Some("root approval"),
        waitUntil = Some(1_700_000_000_000L)
      )
      _ <- supervisor ! AgentEvent.Completed(
        childId,
        List(Message(MessageRole.Assistant, Left("text"))),
        finish = Some(payload)
      )
      _ <- waitUntil(15.seconds)(IO(DelegateRegistry.find(childId).flatMap(_.standbySince).isDefined))
      mailed <- SessionMailbox.scanPending(parentSid)
      tasks <- res.subAgentTaskStore.loadTasks(parentSid)
      parked = DelegateRegistry.find(childId)
      _ <- system.stopAll.handleErrorWith(_ => IO.unit)
    yield
      // 显式申报待命（declared = true 的现行形态）：结构化等待字段落台账 + 停靠
      assertEquals(parked.flatMap(_.waitFor), Some("root approval"))
      assertEquals(parked.flatMap(_.waitUntil), Some(1_700_000_000_000L))
      assert(parked.flatMap(_.standbySince).isDefined, "must be parked on standby")
      assertEquals(parked.flatMap(_.reportStatus), Some(DelegateRegistry.StandbyValue))
      // 不释放：任务行保持 running；父会话收不到完成回执
      assertEquals(tasks.find(_.taskId == childId).map(_.status), Some("running"), "waiting is not a release")
      assert(!mailed.exists(_.event.eventType == "completed"), "waiting must not deliver a completion receipt")
      // 非 delegate 父收到一次性待命回执，且回执明说「这不是完成回执」
      val standbyReceipts = mailed.filter(_.event.eventType == "standby")
      assertEquals(standbyReceipts.size, 1, s"exactly one standby receipt, got: ${mailed.map(_.event.eventType)}")
      assert(standbyReceipts.head.event.payload.contains("NOT a completion receipt"))
      // 不写终判词（外部等待不是完成）
      assertEquals(verdictCount, 0, "waiting writes no terminal verdict")
  }

end DelegateTerminalSpec
