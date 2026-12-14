package nebflow.core.hotrestart

import cats.effect.{Deferred, IO, Ref}
import cats.syntax.all.*
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.{AgentLibrary, RestartRecoveryNotice, SharedResources, SubAgentTaskStore}
import nebflow.core.tools.BgTaskRegistry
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
