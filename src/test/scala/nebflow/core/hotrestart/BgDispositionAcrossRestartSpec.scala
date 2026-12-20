package nebflow.core.hotrestart

import cats.effect.{Deferred, IO, Ref}
import cats.syntax.all.*
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.{AgentLibrary, RestartRecoveryNotice, SharedResources, SubAgentTaskStore}
import nebflow.core.tools.{BgTaskLiveness, BgTaskOutputStore, BgTaskReaper, BgTaskRegistry}
import nebflow.neblink.misc.BgStatusAction
import nebflow.core.{RateLimiter, RestartNotice, SessionStore}
import nebflow.llm.ModelCandidate
import nebflow.shared.{ContentBlock, LlmHandle, Message, MessageRole, PathUtil, SubAgentTask, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * graceful-restart-resume 实现批 B4 的验收 spec（后台 / 远程处置 + 通报）。
 *
 * 用例（与 `openspec/changes/graceful-restart-resume/trace.json` 的 GRR-SCN-009/010/012
 * 同字面量）：
 *  - **GRR-11**：等待型 bg 任务在跑时重启被受理（F5 硬拦已删，作者裁定 ①），且任务
 *    写入 `bg-tasks-inflight.json`（含 B4 补全字段）；让渡终态同时写停机标记（B4 缺口③
 *    跨进程载体）。
 *  - **GRR-12**：remote bg 任务按 `jobId + deviceName` 重挂输出腿（重新登记进
 *    `BgTaskRegistry`，`/bg-tasks/:jobId/remote-output` 恢复可用）；对端已结束 ⇒ 标 `broken`；
 *    只读 `BgStatus` 动作不取消/不动对端登记表。
 *  - **GRR-14**：重启后每 owner 根会话恰一条通报，含原因、时间、接回数、截断数
 *    （+ 留人工 bot 会话数）；同 owner 多条待恢复项/后台任务不重复发。
 */
class BgDispositionAcrossRestartSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 60.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-bg-disposition-restart"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot / "sessions")

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)

  override def beforeEach(context: munit.BeforeEach): Unit =
    HotRestart.resetForTest.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
    BgTaskRegistry.disableSnapshotPersistenceForTest()
    List(BgTaskRegistry.resetInterruptedRowsForTest, clearTasks).foreach(
      _.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
    )
    os.remove.all(tempRoot / "restart")
    os.remove.all(tempRoot / "shutdown-marker.json")
    os.remove.all(tempRoot / "bg-tasks-inflight.json")
    os.remove.all(tempRoot / "subagent-tasks")

  override def afterEach(context: munit.AfterEach): Unit =
    HotRestart.resetForTest.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
    BgTaskRegistry.disableSnapshotPersistenceForTest()
    List(BgTaskRegistry.resetInterruptedRowsForTest, clearTasks).foreach(
      _.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
    )

  private def clearTasks: IO[Unit] =
    BgTaskRegistry.allActiveTasks.flatMap(ts => ts.traverse_(t => BgTaskRegistry.unregister(t.jobId)))

  // ── 基建（HotRestartSpec.mkResources 同款最小形态）─────────────────────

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
    c2DeadlineMs = 3000,
    observeWindowMs = 100,
    drainDeadlineMs = 5000,
    waitIdlePollMs = 50,
    drainPollMs = 20,
    cooldownMs = 5000,
    healthT1SuccessorAliveHoldMs = 50,
    healthT2DoorReceiptMs = 300,
    healthT3PortServingMs = 200,
    healthT4VersionMatchMs = 100,
    healthPollMs = 10
  )

  private def waitUntil(desc: String, timeoutMs: Long = 8000)(cond: IO[Boolean]): IO[Unit] =
    def loop: IO[Unit] = cond.flatMap(if _ then IO.unit else IO.sleep(40.millis) *> loop)
    loop
      .timeout(timeoutMs.millis)
      .handleErrorWith(_ => IO.raiseError(new AssertionError(s"timeout waiting for: $desc")))

  private class FakeProcess(aliveAfterGrace: Boolean, destroyed: Ref[IO, Int]) extends HotRestart.SpawnedProcess:
    def pid: Long = 424242L
    def isAlive: IO[Boolean] = IO.pure(aliveAfterGrace)
    def destroy: IO[Unit] = destroyed.update(_ + 1)

  private def mkFakeSpawn(
    aliveAfterGrace: Boolean
  ): IO[HotRestartIntent => IO[Either[String, HotRestart.SpawnedProcess]]] =
    Ref.of[IO, Int](0).map { destroyed => (intent: HotRestartIntent) =>
      IO.pure(Right(new FakeProcess(aliveAfterGrace, destroyed): HotRestart.SpawnedProcess))
    }

  private def mkBroadcastCapture: IO[(io.circe.Json => IO[Unit], Ref[IO, List[String]])] =
    Ref.of[IO, List[String]](Nil).map { frames =>
      val send: io.circe.Json => IO[Unit] =
        j => frames.update(_ :+ j.hcursor.downField("phase").as[String].getOrElse("?")).void
      (send, frames)
    }

  private def intentFile: os.Path = SuccessorGate.intentPath(tempRoot)

  private def readIntentPhase: IO[Option[String]] =
    SuccessorGate.readIntent(intentFile).map(_.map(_.phase))

  private def snapshotEntry(
    jobId: String,
    sessionId: String,
    rootSessionId: String,
    description: String,
    kind: String,
    startedAtMs: Long,
    persistent: Boolean = false,
    deviceName: String = "",
    outputPath: String = ""
  ): RestartNotice.BgTaskSnapshotEntry =
    RestartNotice.BgTaskSnapshotEntry(
      jobId = jobId,
      sessionId = sessionId,
      rootSessionId = rootSessionId,
      description = description,
      kind = kind,
      startedAtMs = startedAtMs,
      persistent = persistent,
      originLabel = if kind == "remote" then deviceName else "",
      deviceName = deviceName,
      outputPath = outputPath,
      origin = if kind == "remote" then "device" else "nebula"
    )

  // ── GRR-11 ─────────────────────────────────────────────────────────────

  test(
    "GRR-11 waiting bg task in flight: restart-now accepted (F5 removed) and tasks written to bg-tasks-inflight.json"
  ) {
    val run: IO[Unit] =
      for
        shutdownD <- Deferred[IO, Unit]
        res <- mkResources(shutdownD)
        (broadcast, frames) <- mkBroadcastCapture
        spawnFn <- mkFakeSpawn(aliveAfterGrace = true)
        hr = new HotRestart(
          res,
          res,
          res.sessionStore,
          res.gatewayShutdown,
          8080,
          "0.0.0.0",
          broadcast,
          tinyTiming,
          spawnFn
        )
        startedAt = System.currentTimeMillis() - 1000L
        _ <- BgTaskRegistry.register(
          "job-grr11-wait",
          "sess-root-1",
          "long build",
          "local",
          rootSessionId = "sess-root-1",
          startedAtMs = startedAt
        )
        _ <- BgTaskRegistry.register(
          "job-grr11-svc",
          "sess-root-1",
          "dev server",
          "local",
          rootSessionId = "sess-root-1",
          persistent = true,
          startedAtMs = startedAt
        )
        _ <- BgTaskRegistry.register(
          "job-grr11-remote",
          "sess-root-1",
          "[dev-A] tail log",
          "remote",
          rootSessionId = "sess-root-1",
          origin = "device",
          originLabel = "dev-A",
          deviceName = "dev-A",
          outputPath = "/tmp/run.log",
          startedAtMs = startedAt
        )
        // 等待型任务在跑：B4（裁定 ①）重启必须被受理（旧 F5 硬拦已删）
        accepted <- hr.requestRestart("web-ui", RestartMode.RestartNow)
        _ = assertEquals(
          accepted,
          Right(()),
          "RestartNow must be accepted while bg tasks are running (F5 hard block removed)"
        )
        _ <- waitUntil("intent written") { readIntentPhase.map(_.isDefined) }
        // 切换前快照：bg-tasks-inflight.json 已写入（含 B4 补全字段）
        snap <- RestartNotice.peekBgTasksInFlight(tempRoot, Long.MaxValue)
        _ = assertEquals(
          snap.map(_.jobId).toSet,
          Set("job-grr11-wait", "job-grr11-svc", "job-grr11-remote"),
          s"every in-flight bg task must be accounted in bg-tasks-inflight.json: $snap"
        )
        remoteEntry = snap.find(_.jobId == "job-grr11-remote")
        _ = assertEquals(remoteEntry.map(_.deviceName), Some("dev-A"), "remote entry carries deviceName")
        _ = assertEquals(remoteEntry.map(_.outputPath), Some("/tmp/run.log"), "remote entry carries outputPath")
        _ = assertEquals(remoteEntry.map(_.origin), Some("device"), "remote entry carries origin")
        _ = assertEquals(
          snap.find(_.jobId == "job-grr11-svc").map(_.persistent),
          Some(true),
          "persistent flag preserved"
        )
        // 让渡照常完成 + 停机标记（晚到 boot 的 parked/unparked 名单跨进程载体）落盘
        _ <- SuccessorGate.markPhase(intentFile, "readyToBind")
        _ <- shutdownD.get.timeout(15.seconds)
        marker <- RestartNotice.peekShutdownMarker(tempRoot)
        _ = assert(marker.exists(_.cause == "hot-restart"), s"hot-restart shutdown marker written at handover: $marker")
      yield ()
    run.guarantee(
      List("job-grr11-wait", "job-grr11-svc", "job-grr11-remote").traverse_(BgTaskRegistry.unregister)
    )
  }

  // ── GRR-12 ─────────────────────────────────────────────────────────────

  test(
    "GRR-12 remote bg task reattaches output leg by jobId+deviceName; peer-ended task marked broken; local rows interrupted-by-restart"
  ) {
    val entries = List(
      snapshotEntry(
        "job-r-alive",
        "s1",
        "root-1",
        "[dev-A] tail log",
        "remote",
        1000L,
        deviceName = "dev-A",
        outputPath = "/tmp/a.log"
      ),
      snapshotEntry(
        "job-r-ended",
        "s1",
        "root-1",
        "[dev-B] old job",
        "remote",
        2000L,
        deviceName = "dev-B",
        outputPath = "/tmp/b.log"
      ),
      snapshotEntry("job-l-local", "s1", "root-1", "local build", "local", 3000L)
    )
    val probed = Ref.unsafe[IO, List[(String, String)]](Nil)
    fromIO(
      for
        _ <- BgTaskRegistry.restoreFromSnapshot(
          entries,
          probeRemote = e =>
            probed.update(_ :+ (e.deviceName -> e.jobId)).as {
              if e.jobId == "job-r-alive" then Some(true) else Some(false)
            },
          nowMs = 9000L
        )
        calls <- probed.get
        _ = assertEquals(
          calls.toSet,
          Set(("dev-A", "job-r-alive"), ("dev-B", "job-r-ended")),
          "remote probes are keyed by deviceName + jobId"
        )
        // alive ⇒ 按原 jobId/deviceName/outputPath 重挂（输出腿路由 find(jobId) 恢复可用）
        aliveRow <- BgTaskRegistry.find("job-r-alive")
        _ = assertEquals(aliveRow.map(_.kind), Some("remote"), "reattached row is remote")
        _ = assertEquals(aliveRow.map(_.deviceName), Some("dev-A"), "deviceName preserved for remote-output route")
        _ = assertEquals(aliveRow.map(_.outputPath), Some("/tmp/a.log"), "outputPath preserved for remote-output route")
        _ = assertEquals(aliveRow.map(_.sessionId), Some("s1"), "session ownership preserved")
        _ = assertEquals(aliveRow.map(t => t.rootSessionId), Some("root-1"))
        endedRow <- BgTaskRegistry.find("job-r-ended")
        _ = assertEquals(endedRow, None, "peer-ended remote task is NOT re-registered as active")
        rows <- BgTaskRegistry.interruptedRows
        byId = rows.map(r => r.jobId -> r.status).toMap
        _ = assertEquals(byId.get("job-r-ended"), Some(BgTaskRegistry.StatusBroken), "peer ended ⇒ broken")
        _ = assertEquals(
          byId.get("job-l-local"),
          Some(BgTaskRegistry.StatusInterruptedByRestart),
          "local in-flight task ⇒ interrupted-by-restart panel state"
        )
        _ = assert(!byId.contains("job-r-alive"), "reattached remote task is active, not a terminal row")
        // 面板快照（activeBgTasks）合并活动行 + 终态行；终态行带 status/finishedAt/broken
        json <- BgTaskRegistry.activeTasksJson
        rootBucket = json.hcursor.downField("root-1").as[List[io.circe.Json]].getOrElse(Nil)
        statusById = rootBucket.map { j =>
          j.hcursor.get[String]("taskId").getOrElse("") -> (j.hcursor.get[String]("status").getOrElse(""), j)
        }.toMap
        _ = assertEquals(statusById.get("job-r-alive").map(_._1), Some("running"), "reattached row is live in snapshot")
        _ = assertEquals(
          statusById.get("job-r-ended").map(_._1),
          Some("broken"),
          "broken row visible in panel snapshot"
        )
        _ = assertEquals(
          statusById.get("job-l-local").map(_._1),
          Some("interrupted-by-restart"),
          "interrupted row visible in panel snapshot"
        )
        _ = assertEquals(
          statusById.get("job-r-ended").flatMap(_._2.hcursor.get[Boolean]("broken").toOption),
          Some(true),
          "broken badge flag present"
        )
        _ = assertEquals(
          statusById.get("job-r-ended").flatMap(_._2.hcursor.get[Long]("finishedAt").toOption),
          Some(9000L),
          "terminal row carries finishedAt"
        )
      yield ()
    )
  }

  test(
    "GRR-12b BgStatus action is read-only: reports alive=false for unknown job, never cancels, rejects empty jobId"
  ) {
    fromIO(
      for
        empty <- BgStatusAction.handle(JsonObject.empty)
        _ = assert(empty.isLeft, "empty jobId rejected")
        res <- BgStatusAction.handle(JsonObject("jobId" -> "job-not-registered".asJson))
        _ = assert(res.isRight, s"unknown job is a valid answer, not an error: $res")
        alive = res.toOption.flatMap(_.hcursor.get[Boolean]("alive").toOption)
        _ = assertEquals(alive, Some(false), "unknown job reports alive=false")
      yield ()
    )
  }

  // ── B4 收尾：远端重挂等待腿（作者裁定⑤「远端重挂进 B4」）──────────────────

  /** 最小 NeblinkServicePort 桩：无网络、空名册（重挂测试注桩 probe/fetchOutput 驱动）。 */
  private final class StubNeblink extends nebflow.core.NeblinkServicePort:

    def identity: IO[nebflow.core.DeviceIdentityView] = IO.pure(new nebflow.core.DeviceIdentityView:
      def deviceId: String = "self-device-id"
      def deviceName: String = "self-box"
      def userDescription: String = ""
      def platform: String = "test"
      def capabilities: Map[String, String] = Map.empty)
    def peers: IO[List[nebflow.shared.PeerInfo]] = IO.pure(Nil)
    def scanNow: IO[List[nebflow.shared.PeerInfo]] = IO.pure(Nil)
    def addDataHandler(handler: io.circe.Json => IO[Unit]): IO[Unit] = IO.unit
    def sendData(deviceId: String, channel: String, payload: io.circe.Json): IO[Boolean] = IO.pure(false)
    def relayClientOpt: Option[nebflow.core.NeblinkClientPort] = None
    private[nebflow] def httpBackend: sttp.client4.SyncBackend = sttp.client4.httpclient.HttpClientSyncBackend()
    def relayTunnelOpt: Option[nebflow.core.RelayTunnelPort] = None
    def presenceServiceOpt: Option[nebflow.core.PresenceServicePort] = None
    def syncIntervalSec: IO[Int] = IO.pure(45)

  private def recordingRef(
    sink: java.util.concurrent.ConcurrentLinkedQueue[nebflow.actor.AgentCommand]
  ): nebflow.actor.ActorRef[nebflow.actor.AgentCommand] =
    new nebflow.actor.ActorRef[nebflow.actor.AgentCommand]:
      val path: nebflow.actor.ActorPath = nebflow.actor.ActorPath("user", List("test-reattach"))
      def !(msg: nebflow.actor.AgentCommand): IO[Unit] = IO { sink.add(msg); () }
      def ?[R](
        makeMsg: nebflow.actor.ActorRef[R] => nebflow.actor.AgentCommand,
        t: Option[FiniteDuration]
      ): IO[R] = IO.raiseError(new UnsupportedOperationException("ask not used in test"))

  private def reattachCtx(
    events: java.util.concurrent.ConcurrentLinkedQueue[nebflow.actor.AgentCommand],
    wsFrames: java.util.concurrent.ConcurrentLinkedQueue[io.circe.Json]
  ): nebflow.core.tools.ToolContext =
    nebflow.core.tools.ToolContext(
      projectRoot = tempRoot.toString,
      sessionId = Some("sess-reattach-1"),
      rootSessionId = Some("root-reattach-1"),
      agentActorRef = Some(recordingRef(events)),
      wsSend = Some(j => IO { wsFrames.add(j); () })
    )

  private def waitExternalEvent(
    events: java.util.concurrent.ConcurrentLinkedQueue[nebflow.actor.AgentCommand],
    jobId: String,
    timeoutMs: Long = 8000L
  ): IO[nebflow.actor.AgentCommand.ExternalEvent] =
    def loop: IO[nebflow.actor.AgentCommand.ExternalEvent] =
      IO {
        events.toArray.toList.collectFirst {
          case e: nebflow.actor.AgentCommand.ExternalEvent
              if e.metadata("jobId").flatMap(_.asString).contains(jobId) ||
                e.metadata("taskId").flatMap(_.asString).contains(jobId) =>
            e
        }
      }.flatMap {
        case Some(ev) => IO.pure(ev)
        case None => IO.sleep(40.millis) *> loop
      }
    loop.timeout(timeoutMs.millis)

  private def withRemoteExecutor[A](body: IO[A]): IO[A] =
    cats.effect.std.Dispatcher.parallel[IO].allocated.flatMap { case (dispatcher, release) =>
      IO(nebflow.core.tools.RemoteExecutor.initialize(new StubNeblink, dispatcher, None)) *>
        body.guarantee(release.void.guarantee(IO(nebflow.core.tools.RemoteExecutor.resetForTests())))
    }

  test(
    "GRR-12c remote reattach keeps polling while peer is alive, then collects full output and settles completed"
  ) {
    val jobId = "job-reattach-follow"
    val entry = snapshotEntry(
      jobId,
      "sess-reattach-1",
      "root-reattach-1",
      "[dev-A] long build",
      "remote",
      1000L,
      deviceName = "dev-A",
      outputPath = "/tmp/follow.log"
    )
    val events = new java.util.concurrent.ConcurrentLinkedQueue[nebflow.actor.AgentCommand]()
    val wsFrames = new java.util.concurrent.ConcurrentLinkedQueue[io.circe.Json]()
    val fullOutput = "compiling...\nlink...\nBUILD OK\n(exit 0)"
    val program = withRemoteExecutor {
      for
        _ <- BgTaskRegistry.resetInterruptedRowsForTest
        polls <- Ref.of[IO, Int](0)
        _ <- BgTaskRegistry.restoreFromSnapshot(
          List(entry),
          probeRemote = _ => IO.pure(Some(true)),
          nowMs = 9000L,
          reattach = e =>
            nebflow.core.tools.RemoteExecutor.reattachRemoteBackground(
              e,
              reattachCtx(events, wsFrames),
              probe = Some(() => polls.modify(n => (n + 1, n + 1)).map(n => Right(n <= 3): Either[String, Boolean])),
              fetchOutput = Some(() => IO.pure(Right(fullOutput): Either[String, String])),
              pollInterval = 40.millis,
              waitTimeout = Some(5.seconds)
            )
        )
        _ <- waitUntil("reattached row registered") { BgTaskRegistry.find(jobId).map(_.isDefined) }
        _ <- waitUntil("reattached task settles after peer ends") { BgTaskRegistry.find(jobId).map(_.isEmpty) }
        pollCount <- polls.get
        _ = assert(pollCount >= 4, s"wait leg must poll until peer reports ended (polls=$pollCount)")
        out <- BgTaskOutputStore.read(jobId, 0L)
        _ = assert(out.isDefined, "terminal output must be retained in BgTaskOutputStore")
        o = out.get
        _ = assertEquals(o.status, "completed", s"terminal status must be completed: ${o.status} / ${o.errorHint}")
        _ = assert(o.output.contains("compiling..."), s"full output tail must be collected: ${o.output}")
        _ = assert(o.output.contains("BUILD OK"), s"full output must include the last lines: ${o.output}")
        _ = assertEquals(o.exitCode, Some(0), "exit marker parsed from collected output")
        ev <- waitExternalEvent(events, jobId)
        _ = assertEquals(ev.eventType, "completed")
        _ = assert(ev.payload.contains("BUILD OK"), s"agent notification carries the collected output: ${ev.payload}")
        statuses = wsFrames.toArray.toList.map(
          _.asInstanceOf[io.circe.Json].hcursor.get[String]("status").getOrElse("")
        )
        _ = assert(statuses.contains("completed"), s"WS terminal frame emitted: $statuses")
      yield ()
    }
    fromIO(program.guarantee(BgTaskRegistry.unregister(jobId) *> BgTaskRegistry.resetInterruptedRowsForTest))
  }

  test("GRR-12d remote reattach when the peer ends mid-way still settles terminal with output") {
    val jobId = "job-reattach-midway"
    val entry = snapshotEntry(
      jobId,
      "sess-reattach-1",
      "root-reattach-1",
      "[dev-A] short job",
      "remote",
      1000L,
      deviceName = "dev-A",
      outputPath = "/tmp/midway.log"
    )
    val events = new java.util.concurrent.ConcurrentLinkedQueue[nebflow.actor.AgentCommand]()
    val wsFrames = new java.util.concurrent.ConcurrentLinkedQueue[io.circe.Json]()
    val tailOutput = "step 1\nstep 2\npartial done\n(exit 1)"
    val program = withRemoteExecutor {
      for
        polls <- Ref.of[IO, Int](0)
        _ <- BgTaskRegistry.restoreFromSnapshot(
          List(entry),
          probeRemote = _ => IO.pure(Some(true)),
          nowMs = 9000L,
          reattach = e =>
            nebflow.core.tools.RemoteExecutor.reattachRemoteBackground(
              e,
              reattachCtx(events, wsFrames),
              probe = Some(() => polls.modify(n => (n + 1, n + 1)).map(n => Right(n == 1))),
              fetchOutput = Some(() => IO.pure(Right(tailOutput): Either[String, String])),
              pollInterval = 40.millis,
              waitTimeout = Some(5.seconds)
            )
        )
        _ <- waitUntil("reattached row settles when peer ends mid-way") {
          BgTaskRegistry.find(jobId).map(_.isEmpty)
        }
        out <- BgTaskOutputStore.read(jobId, 0L)
        _ = assert(out.isDefined, "terminal output retained")
        o = out.get
        _ = assertEquals(o.status, "completed", s"peer-ended task settles completed: ${o.status} / ${o.errorHint}")
        _ = assert(o.output.contains("partial done"), s"output collected: ${o.output}")
        _ = assertEquals(o.exitCode, Some(1), "non-zero exit marker parsed")
        ev <- waitExternalEvent(events, jobId)
        _ = assertEquals(ev.eventType, "completed")
      yield ()
    }
    fromIO(program.guarantee(BgTaskRegistry.unregister(jobId) *> BgTaskRegistry.resetInterruptedRowsForTest))
  }

  test("GRR-12e reattached remote row is NOT reaped by Liveness/Reaper before its first probe completes") {
    val jobId = "job-reattach-probe-window"
    val entry = snapshotEntry(
      jobId,
      "sess-reattach-1",
      "root-reattach-1",
      "[dev-A] probe-window job",
      "remote",
      1000L,
      deviceName = "dev-A",
      outputPath = "/tmp/window.log"
    )
    val events = new java.util.concurrent.ConcurrentLinkedQueue[nebflow.actor.AgentCommand]()
    val wsFrames = new java.util.concurrent.ConcurrentLinkedQueue[io.circe.Json]()
    val program = withRemoteExecutor {
      for
        probeEntered <- Deferred[IO, Unit]
        releaseProbe <- Deferred[IO, Unit]
        _ <- BgTaskRegistry.restoreFromSnapshot(
          List(entry),
          probeRemote = _ => IO.pure(Some(true)),
          nowMs = 9000L,
          reattach = e =>
            nebflow.core.tools.RemoteExecutor.reattachRemoteBackground(
              e,
              reattachCtx(events, wsFrames),
              probe = Some(() =>
                probeEntered.complete(()).void *> releaseProbe.get.as(Right(false): Either[String, Boolean])
              ),
              fetchOutput = Some(() => IO.pure(Right("ok\n"): Either[String, String])),
              pollInterval = 40.millis,
              waitTimeout = Some(5.seconds)
            )
        )
        row <- BgTaskRegistry.find(jobId)
        _ = assert(row.isDefined, "reattached row is registered")
        // ① 首次探活尚未完成（甚至未进入）也必须是 Alive——pending 保护
        verdictBeforeProbe <- BgTaskLiveness.probe(row.get)
        _ = assertEquals(
          verdictBeforeProbe,
          BgTaskLiveness.Alive,
          "pending reattach row probes Alive before first probe"
        )
        _ <- probeEntered.get.timeout(5.seconds)
        // ② 首次探活进行中（阻塞未回）：Liveness = Alive，Reaper 不回收
        verdictDuringProbe <- BgTaskLiveness.probe(row.get)
        _ = assertEquals(verdictDuringProbe, BgTaskLiveness.Alive, "row Alive while the first probe is in flight")
        report <- BgTaskReaper.reapDead(None, None, nowMs = row.get.startedAtMs + 60_000L)
        _ = assert(
          !report.reapedJobIds.contains(jobId),
          s"reaper must not reap the reattach row during the probe window: ${report.reaped}"
        )
        stillThere <- BgTaskRegistry.find(jobId)
        _ = assert(stillThere.isDefined, "row must still be registered after reaper scan")
        // ③ 放行探活（对端结束）→ 正常落终态并注销
        _ <- releaseProbe.complete(()).void
        _ <- waitUntil("row settles after probe released") { BgTaskRegistry.find(jobId).map(_.isEmpty) }
        out <- BgTaskOutputStore.read(jobId, 0L)
        _ = assertEquals(out.map(_.status), Some("completed"), s"released peer end settles: ${out.map(_.errorHint)}")
      yield ()
    }
    fromIO(program.guarantee(BgTaskRegistry.unregister(jobId) *> BgTaskRegistry.resetInterruptedRowsForTest))
  }

  test(
    "GRR-12f boot wiring runs bg disposition after RemoteExecutor.initialize and before root resume / restart notice"
  ) {
    val source = os.read(os.pwd / "src/main/scala/nebflow/gateway/GatewayMain.scala")
    val flat = source.replaceAll("\\s+", " ")
    val earlyDisposition = flat.indexOf("bgCrashAccounting *> bgRestartDisposition")
    val executor = flat.indexOf("RemoteExecutor.initialize(neblinkService, dispatcher, neblinkClient)")
    // 群机器人批 4（4a76fb3a5）把 wireGroupAskForward 插进链首：现行活链 =
    // wireGroupBotInject *> wireGroupAskForward *> bgRestartDisposition *> wireRootResume
    // （GatewayMain.scala:3631-3632；不变量本身未破——bgRestartDisposition 仍远在
    // RemoteExecutor.initialize（:2492）之后、RestartRecoveryNotice（:3696/3710）之前）。
    val liveDisposition =
      flat.indexOf("wireGroupBotInject *> wireGroupAskForward *> bgRestartDisposition *> wireRootResume")
    val notice = flat.indexOf("RestartRecoveryNotice .notifyOnStartup")
    assertEquals(
      earlyDisposition,
      -1,
      "bgRestartDisposition must NOT run in the early boot chain (before neblink wiring)"
    )
    assert(executor >= 0, "RemoteExecutor.initialize must be present")
    assert(liveDisposition > executor, "bgRestartDisposition must run after RemoteExecutor.initialize")
    assert(notice > liveDisposition, "bgRestartDisposition must run before RestartRecoveryNotice.notifyOnStartup")
    assert(
      flat.contains("RemoteExecutor .reattachRemoteBackground") || flat.contains("reattachRemoteBackground"),
      "boot disposition must wire the remote reattach leg"
    )
  }

  // ── GRR-14 ─────────────────────────────────────────────────────────────

  private def mkTask(
    id: String,
    parent: String,
    status: String,
    rootSid: Option[String] = None
  ): SubAgentTask =
    SubAgentTask(
      taskId = id,
      parentSessionId = parent,
      agentName = "nebflow",
      prompt = "do work",
      description = s"task-$id",
      status = status,
      retryCount = 0,
      spawnedAt = 1_700_000_000_000L,
      completedAt = None,
      lastError = None,
      source = "delegate",
      rootSessionId = rootSid
    )

  test("GRR-14 one notice per owner root session, carrying cause, time, resumed count and truncated count") {
    val tmp = os.temp.dir(prefix = "bg-disposition-notice")
    try
      val dataRoot = tmp / "data"
      os.makeDir.all(dataRoot)
      val store = SessionStore(tmp / "sessions", tmp / "tasks")
      val taskStore = new SubAgentTaskStore(tmp / "subagent-tasks")
      val rootA = "root-A"
      val rootB = "root-B"
      val nowMs = 1_700_000_120_000L
      val program = for
        // 两个 owner 根会话各有一条待恢复项；root-A 另有两条被截断的 bg 任务（仍只发一条）
        _ <- taskStore.recordTask(mkTask("delegate-a1", rootA, "pending-recovery", Some(rootA)))
        _ <- taskStore.recordTask(mkTask("delegate-b1", rootB, "pending-recovery", Some(rootB)))
        _ <- store.saveMessagesForSession(rootA, List(Message(MessageRole.User, Left("go"))))
        _ <- store.saveMessagesForSession(rootB, List(Message(MessageRole.User, Left("go"))))
        _ <- IO(
          RestartNotice.writeBgTasksInFlight(
            dataRoot,
            List(
              snapshotEntry("job-a-1", rootA, rootA, "build a1", "local", 1000L),
              snapshotEntry("job-a-2", rootA, rootA, "build a2", "local", 2000L),
              snapshotEntry("job-b-1", rootB, rootB, "build b1", "local", 3000L)
            )
          )
        )
        delivered <- Ref.of[IO, List[(String, String)]](Nil)
        summary <- RestartRecoveryNotice.notifyOnStartup(
          dataRoot = dataRoot,
          store = taskStore,
          sessionStore = store,
          defaultRootSessionId = rootA,
          bootId = "new-boot",
          currentStartedAtMs = nowMs,
          actualNewPid = 2002L,
          hotRestartActive = true,
          osBootTimeMsIo = IO.pure(None),
          registryLookup = _ => None,
          resumeReadout =
            RestartRecoveryNotice.ResumeReadout(resumed = 3, truncatedToolCalls = 2, manualBotSessions = 1)
        )((sid, msg) => delivered.update(_ :+ (sid, msg)))
        msgs <- delivered.get
      yield (summary, msgs)

      val (summary, msgs) = program.unsafeRunSync()
      assertEquals(summary.notifiedRoots.toSet, Set(rootA, rootB), "both owner roots notified")
      assertEquals(msgs.size, 2, "exactly ONE notice per owner root session (no per-task spam)")
      assertEquals(msgs.map(_._1).toSet, Set(rootA, rootB))
      val byRoot = msgs.toMap
      Map(rootA -> "build a1", rootB -> "build b1").foreach { case (root, bgTitle) =>
        val body = byRoot(root)
        assert(body.contains("升级／热重启"), s"$root: notice carries the restart cause:\n$body")
        assert(body.contains(RestartNotice.formatTs(nowMs)), s"$root: notice carries the restart time:\n$body")
        assert(body.contains("接回数：3 个会话"), s"$root: notice carries the resumed count:\n$body")
        assert(body.contains("截断数：2 次工具调用"), s"$root: notice carries the truncated count:\n$body")
        assert(body.contains("留人工：1 个 bot 会话"), s"$root: notice carries the manual bot session count:\n$body")
        assert(body.contains(bgTitle), s"$root: notice lists its own killed bg task:\n$body")
      }
      assert(byRoot(rootA).contains("job-a-1") && byRoot(rootA).contains("job-a-2"), byRoot(rootA))
      assert(byRoot(rootA).contains("build a1"), "A-only bg task not leaked")
      assert(!byRoot(rootB).contains("job-a-1"), "root-B notice does not list root-A bg tasks")
    finally os.remove.all(tmp)
  }

  private def fromIO[A](prog: IO[A]): Unit =
    prog.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
