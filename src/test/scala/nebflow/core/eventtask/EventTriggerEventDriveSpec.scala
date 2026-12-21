package nebflow.core.eventtask

import cats.effect.IO
import com.sun.net.httpserver.{HttpExchange, HttpHandler, HttpServer}
import io.circe.Json
import io.circe.parser.parse
import munit.CatsEffectSuite
import nebflow.actor.AgentCommand
import nebflow.core.SessionStore
import nebflow.core.SessionStorePort
import nebflow.core.project.{TaskLedgerChange, TaskLedgerStore}
import nebflow.core.tools.{EventTaskTool, ScheduleTool, ToolContext}
import nebflow.shared.{PathUtil, SessionMeta, UiMessage}

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import scala.collection.mutable.ListBuffer

/**
 * Event-driven trigger upgrades (ledger #5527): built-in event sources, probe templates,
 * edge-trigger, evidence snapshot, audit JSONL, boot reconciliation and TTL rules.
 */
class EventTriggerEventDriveSpec extends CatsEffectSuite:

  private val originalRoot: os.Path = PathUtil.dataRoot
  private val root: os.Path = os.pwd / "target" / "test-event-drive"

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)
    TaskLedgerStore.setChangeListener(None)
    DevicePresenceProbe.setProvider(None)

  private def forceDeleteAll(dir: os.Path): Unit =
    if os.exists(dir) then
      scala.util.Try {
        java.nio.file.Files.walk(dir.toNIO).forEach { p =>
          scala.util.Try(java.nio.file.Files.setAttribute(p, "dos:readonly", false))
        }
      }
      os.remove.all(dir)

  private def newRoot(name: String): IO[os.Path] =
    IO.blocking {
      val dir = root / name
      forceDeleteAll(dir)
      os.makeDir.all(dir / "data")
      PathUtil.setDataRoot(dir / "data")
      dir
    }

  private def cleanupDir(dir: os.Path): IO[Unit] = IO.blocking {
    TaskLedgerStore.setChangeListener(None)
    DevicePresenceProbe.setProvider(None)
    PathUtil.setDataRoot(originalRoot)
    ()
  }

  private def fakeSessionStore(activeId: String = "s1", known: Set[String] = Set("s1", "s2")): SessionStorePort =
    new SessionStorePort:
      def getSessionMeta(id: String): IO[Option[SessionMeta]] =
        if known.contains(id) then IO.pure(Some(SessionMeta(id, id, 0L, 0L, false)))
        else IO.pure(None)
      def getActiveId: IO[String] = IO.pure(activeId)
      def appendUiMessages(sessionId: String, msgs: List[UiMessage]): IO[Unit] = IO.unit
      def getFolderName(folderId: String): Option[String] = None
      def flushPendingUiWrites: IO[Unit] = IO.unit
      def flushPendingMessages: IO[Unit] = IO.unit
      def getUiMessages(sessionId: String, offset: Int, limit: Int): IO[(List[UiMessage], Int)] =
        IO.pure((Nil, 0))

  private def mkService(
    storeDir: os.Path,
    routed: ListBuffer[(String, AgentCommand.ExternalEvent)],
    clockRef: () => Long,
    bootAtMs: Long,
    evaluator: String => TaskConditionEvaluator = TaskConditionEvaluator.dispatch
  ): EventTaskService =
    val store = new EventTaskStore(storeDir)
    new EventTaskService(
      dispatcher = null,
      store = store,
      routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
      broadcast = _ => IO.unit,
      sessionStore = fakeSessionStore(),
      clock = clockRef,
      bootAtMs = bootAtMs,
      conditionEvaluator = evaluator
    )

  private def readAudit(path: os.Path): List[Json] =
    if !os.exists(path) then Nil
    else os.read.lines(path).toList.map(parse(_).toOption.getOrElse(Json.Null))

  private def writeLedger(open: Boolean, status: String, phase: String): IO[Unit] = IO.blocking {
    val entry = Json.obj(
      "id" -> Json.fromString("1"),
      "title" -> Json.fromString("台账演示"),
      "status" -> Json.fromString(status),
      "phase" -> Json.fromString(phase)
    )
    val data = Json.obj("version" -> Json.fromInt(1), "tasks" -> Json.arr(entry), "nextId" -> Json.fromInt(1))
    val file = PathUtil.dataRoot / TaskLedgerStore.FileName
    os.makeDir.all(file / os.up)
    os.write.over(file, data.noSpaces)
  }

  test("A task-ledger event source: listener hook + immediate push + edge-once + evidence + audit"):
    var nowMs = 1_765_500_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val changesBuf = ListBuffer.empty[TaskLedgerChange]
    for
      dir <- newRoot("ledger-push")
      _ <- writeLedger(open = true, status = "open", phase = "build")
      store = new EventTaskStore(dir / "event-tasks")
      svc = mkService(dir / "event-tasks", routed, () => nowMs, bootAtMs = nowMs)
      _ <- IO.delay(TaskLedgerStore.setChangeListener(Some(cs => changesBuf ++= cs)))
      task = EventTask.create(
        title = "台账完成提醒",
        content = "任务 1 完成了，继续收尾",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.TaskLedger,
          "task-ledger:1:status=completed",
          intervalMs = 60_000L,
          nextCheckAt = nowMs - 1000L,
          repeat = Some("hourly"),
          edge = Some(true)
        ),
        now = nowMs - 5000L,
        id = "ev-ledger"
      )
      _ <- store.create(task)
      // 1) baseline tick: records snapshot, does NOT fire
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 0)
      afterBase <- store.findById("ev-ledger")
      _ = assertEquals(afterBase.map(_.checksSinceTrigger), Some(1))
      // 2) ledger write fires the listener with the status transition
      res <- IO.blocking(TaskLedgerStore.instance.completeSync("1"))
      _ = assert(res.isRight, s"completeSync failed: $res")
      _ = assert(
        changesBuf.exists(c => c.taskId == "1" && c.oldStatus == Some("open") && c.newStatus == Some("completed")),
        s"listener changes=$changesBuf"
      )
      // 3) engine event push fires immediately even though nextCheckAt is 60s in the future
      _ = nowMs += 5_000L
      _ <- svc.onEngineEvent(EngineEvent.LedgerChanged("1"))
      _ = assertEquals(routed.size, 1)
      payload = routed.head._2.payload
      _ = assert(payload.contains("── 触发证据 ──"), payload)
      _ = assert(payload.contains("规则：ev-ledger · 台账完成提醒 · 条件：task-ledger:1:status=completed"), payload)
      _ = assert(payload.contains("事件来源：内置事件 · 任务台账变化"), payload)
      _ = assert(payload.contains("变化：status=open → status=completed"), payload)
      _ = assert(payload.contains("原因："), payload)
      _ = assert(payload.contains("status open -> completed"), payload)
      _ = assert(payload.contains("自上次触发以来检查：2 次"), payload)
      _ = assert(payload.contains("任务 1 完成了，继续收尾"), payload)
      _ = assertEquals(routed.head._2.eventType, "trigger")
      // 4) checksSinceTrigger reset after fire
      afterFire <- store.findById("ev-ledger")
      _ = assertEquals(afterFire.map(_.checksSinceTrigger), Some(0))
      // 5) cursor advanced: same event again evaluates but does NOT fire
      _ <- svc.onEngineEvent(EngineEvent.LedgerChanged("1"))
      _ = assertEquals(routed.size, 1)
      // 6) audit JSONL: unmet baseline + met/fired row + unmet re-check
      rows = readAudit(store.auditLogPath)
      _ = assertEquals(rows.size, 3, rows.mkString("\n"))
      _ = assertEquals(rows.head.hcursor.get[String]("result").toOption, Some("unmet"))
      second = rows(1).hcursor
      _ = assertEquals(second.get[String]("result").toOption, Some("met"))
      _ = assertEquals(second.get[Boolean]("fired").toOption, Some(true))
      _ = assertEquals(second.get[String]("origin").toOption, Some("event"))
      _ = assertEquals(second.get[Int]("checksSinceTrigger").toOption, Some(2))
      _ = assertEquals(rows(2).hcursor.get[String]("result").toOption, Some("unmet"))
      _ = assertEquals(rows(2).hcursor.get[Boolean]("fired").toOption, Some(false))
      // 7) listener exceptions are swallowed by the ledger store
      _ <- IO.delay(TaskLedgerStore.setChangeListener(Some(_ => throw new RuntimeException("boom"))))
      res2 <- IO.blocking(TaskLedgerStore.instance.createSyncReturningId("第二条"))
      _ = assert(res2.isRight, s"listener exception must not fail ledger write: $res2")
      _ <- cleanupDir(dir)
    yield ()

  test("B probe template edge trigger: fires on false→true only; evidence carries template source/reason/output"):
    var nowMs = 1_765_500_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    for
      dir <- newRoot("probe-edge")
      marker = dir / "done.flag"
      markerPath = marker.toString.replace("\\", "/")
      store = new EventTaskStore(dir / "event-tasks")
      svc = mkService(dir / "event-tasks", routed, () => nowMs, bootAtMs = nowMs)
      task = EventTask.create(
        title = "文件出现提醒",
        content = "done.flag 出现了",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.Probe,
          s"probe:file-present $markerPath",
          intervalMs = 60_000L,
          nextCheckAt = nowMs - 1000L,
          repeat = Some("hourly"),
          edge = Some(true)
        ),
        now = nowMs,
        id = "ev-probe-edge"
      )
      _ <- store.create(task)
      // tick 1: absent -> unmet
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 0)
      // tick 2: appears -> fires once
      _ <- IO.blocking(os.write(marker, "1"))
      _ = nowMs += 3_600_001L
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1)
      p1 = routed.head._2.payload
      _ = assert(p1.contains("事件来源：探针 · 模板 file-present"), p1)
      _ = assert(p1.contains("变化：不成立 → 成立"), p1)
      _ = assert(p1.contains("原因：file present"), p1)
      _ = assert(p1.contains("自上次触发以来检查：2 次"), p1)
      _ = assert(p1.contains("探针输出："), p1)
      _ = assert(p1.contains("file present"), p1)
      // tick 3: still present (met → met) -> NO fire
      _ = nowMs += 3_600_001L
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1)
      // tick 4: removed -> unmet, no fire; tick 5: recreated -> fires again
      _ <- IO.blocking(os.remove(marker))
      _ = nowMs += 3_600_001L
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1)
      _ <- IO.blocking(os.write(marker, "2"))
      _ = nowMs += 3_600_001L
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 2)
      rows = readAudit(store.auditLogPath)
      _ = assertEquals(rows.size, 5)
      _ = assertEquals(rows.count(r => r.hcursor.get[Boolean]("fired").toOption.contains(true)), 2)
      _ <- cleanupDir(dir)
    yield ()

  test("C lifecycle: one-shot event rule not auto-paused; probe rule 24h TTL; configurable interval (no 30m cap)"):
    val nowMs = 1_765_500_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    for
      dir <- newRoot("lifecycle")
      _ <- writeLedger(open = true, status = "open", phase = "build")
      missing = (dir / "absent.flag").toString.replace("\\", "/")
      store = new EventTaskStore(dir / "event-tasks")
      svc = mkService(dir / "event-tasks", routed, () => nowMs, bootAtMs = nowMs)
      tEvent = EventTask.create(
        title = "事件型不自动暂停",
        content = "x",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.TaskLedger,
          "task-ledger:1:status=closed",
          intervalMs = 120_000L,
          nextCheckAt = nowMs - 1000L,
          edge = Some(true)
        ),
        now = nowMs - 25 * 3_600_000L,
        id = "ev-no-ttl"
      )
      tProbeTtl = EventTask.create(
        title = "探针型 24h 暂停",
        content = "x",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.Probe,
          s"probe:file-present $missing",
          intervalMs = 60_000L,
          nextCheckAt = nowMs - 1000L,
          edge = Some(true)
        ),
        now = nowMs - 25 * 3_600_000L,
        id = "ev-probe-ttl"
      )
      tProbeInterval = EventTask.create(
        title = "探针间隔可配",
        content = "x",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.Probe,
          s"probe:file-present $missing",
          intervalMs = 40 * 60_000L,
          nextCheckAt = nowMs - 1000L,
          edge = Some(true)
        ),
        now = nowMs,
        id = "ev-probe-interval"
      )
      _ <- store.create(tEvent)
      _ <- store.create(tProbeTtl)
      _ <- store.create(tProbeInterval)
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 0)
      aEvent <- store.findById("ev-no-ttl")
      aTtl <- store.findById("ev-probe-ttl")
      aInterval <- store.findById("ev-probe-interval")
      _ <- cleanupDir(dir)
    yield
      assertEquals(aEvent.map(_.status), Some(EventTaskStatus.Running))
      assertEquals(aEvent.flatMap(_.nextTriggerAt), Some(nowMs + 120_000L))
      assertEquals(aTtl.map(_.status), Some(EventTaskStatus.Paused))
      assert(aTtl.flatMap(_.lastResultSummary).exists(_.contains("连续 24 小时")), aTtl.map(_.lastResultSummary))
      assertEquals(aInterval.map(_.status), Some(EventTaskStatus.Running))
      assertEquals(aInterval.flatMap(_.nextTriggerAt), Some(nowMs + 40 * 60_000L))

  test("D probe failures: timeout and exit 2 → not met, audit rows, consecutive-failure notice + evidence"):
    var nowMs = 1_765_500_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val failing = new java.util.concurrent.atomic.AtomicBoolean(true)
    val flaky = new TaskConditionEvaluator:
      override def handles(condition: String): Boolean = true
      override def evaluate(taskId: String, conditionState: Option[String], condition: String): IO[ConditionOutcome] =
        if failing.get() then IO.pure(ConditionOutcome(ConditionVerdict.Failed("probe timed out after 60s"), None))
        else
          IO.pure(
            ConditionOutcome(
              ConditionVerdict.Met,
              Some("met"),
              oldValue = Some("不成立"),
              newValue = Some("成立"),
              reason = Some("recovered")
            )
          )
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    server.createContext(
      "/slow",
      new HttpHandler:
        def handle(ex: HttpExchange): Unit =
          try Thread.sleep(3000L)
          catch case _: InterruptedException => ()
          val body = "slow".getBytes(StandardCharsets.UTF_8)
          try
            ex.sendResponseHeaders(200, body.length)
            ex.getResponseBody.write(body)
            ex.close()
          catch case _: Exception => ()
    )
    server.setExecutor(null)
    server.start()
    val port = server.getAddress.getPort
    for
      dir <- newRoot("probe-failures")
      store = new EventTaskStore(dir / "event-tasks")
      svc = mkService(dir / "event-tasks", routed, () => nowMs, bootAtMs = nowMs)
      tTimeout = EventTask.create(
        title = "超时探针",
        content = "x",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.Probe,
          s"probe:http-health http://127.0.0.1:$port/slow --timeout 1",
          intervalMs = 60_000L,
          nextCheckAt = nowMs - 1000L,
          edge = Some(true)
        ),
        now = nowMs,
        id = "ev-timeout"
      )
      tBadArgs = EventTask.create(
        title = "参数错误探针",
        content = "x",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.Probe,
          "probe:branch-contains",
          intervalMs = 60_000L,
          nextCheckAt = nowMs - 1000L,
          edge = Some(true)
        ),
        now = nowMs,
        id = "ev-badargs"
      )
      _ <- store.create(tTimeout)
      _ <- store.create(tBadArgs)
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 0, "probe errors/timeouts must never trigger")
      aTimeout <- store.findById("ev-timeout")
      aBad <- store.findById("ev-badargs")
      rows = readAudit(store.auditLogPath)
      timeoutRows = rows.filter(r => r.hcursor.get[String]("taskId").toOption.contains("ev-timeout"))
      badRows = rows.filter(r => r.hcursor.get[String]("taskId").toOption.contains("ev-badargs"))
      _ = assertEquals(timeoutRows.lastOption.flatMap(_.hcursor.get[String]("result").toOption), Some("timeout"))
      _ = assertEquals(badRows.lastOption.flatMap(_.hcursor.get[String]("result").toOption), Some("failed"))
      // consecutive failures (custom evaluator): 3rd failure notifies probe-failed,
      // and the next successful trigger carries the prior-failure line in evidence
      svcFlaky = mkService(dir / "event-tasks", routed, () => nowMs, bootAtMs = nowMs, evaluator = _ => flaky)
      tFlaky = EventTask.create(
        title = "连续失败后恢复",
        content = "恢复了",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.Probe,
          "probe:file-present /tmp/whatever",
          intervalMs = 60_000L,
          nextCheckAt = nowMs - 1000L,
          repeat = Some("hourly"),
          edge = Some(true)
        ),
        now = nowMs,
        id = "ev-flaky"
      )
      _ <- store.create(tFlaky)
      _ <- svcFlaky.fireDueTasks() // failure 1
      _ = nowMs += 3_600_001L
      _ <- svcFlaky.fireDueTasks() // failure 2
      _ = nowMs += 3_600_001L
      _ <- svcFlaky.fireDueTasks() // failure 3 -> probe-failed notification
      _ = assert(routed.exists(_._2.eventType == "probe-failed"), routed.map(_._2.eventType).mkString(","))
      _ = routed.clear()
      _ = failing.set(false)
      _ = nowMs += 3_600_001L
      _ <- svcFlaky.fireDueTasks()
      _ = assertEquals(routed.size, 1)
      p = routed.head._2.payload
      _ = assert(p.contains("最近探针失败：连续 3 次失败"), p)
      _ = assert(p.contains("事件来源：探针 · 模板 file-present"), p)
      // direct ProbeTemplates sanity: exit 1 + reason line + materialized script
      probeRes <- ProbeTemplates.run(
        "file-present",
        List((dir / "nope.flag").toString.replace("\\", "/")),
        timeoutSecs = 10L,
        scriptsDir = dir / "data" / "event-tasks" / "probe-scripts",
        env = ProbeTemplates.defaultEnv(dir / "data")
      )
      _ = assert(probeRes.isRight, s"$probeRes")
      pr = probeRes.toOption.get
      _ = assertEquals(pr.exitCode, 1)
      _ = assert(pr.lastStdoutLine.startsWith("file not found:"), pr.lastStdoutLine)
      parsedArgs = ProbeTemplates.parseRunArgs(List("--timeout", "15", "a b", "--timeout=30"))
      _ = assertEquals(parsedArgs, Right((30L, List("a b"))))
      _ = assert(ProbeTemplates.parseRunArgs(List("--timeout", "0")).isLeft)
      _ = assertEquals(ProbeTemplates.catalog.size, 8)
      _ <- cleanupDir(dir)
    yield server.stop(0)

  test("E device presence event source: baseline → online push fires with old→new; no repeat while online"):
    var nowMs = 1_765_500_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    var devices: List[DevicePresence] = List(DevicePresence("dev-a", "Laptop A", online = false))
    for
      dir <- newRoot("device")
      _ <- IO.delay(DevicePresenceProbe.setProvider(Some(() => IO.pure(devices))))
      store = new EventTaskStore(dir / "event-tasks")
      svc = mkService(dir / "event-tasks", routed, () => nowMs, bootAtMs = nowMs)
      task = EventTask.create(
        title = "设备上线提醒",
        content = "Laptop A 上线了",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.DeviceOnline,
          "device-online:dev-a",
          intervalMs = 60_000L,
          nextCheckAt = nowMs - 1000L,
          repeat = Some("hourly"),
          edge = Some(true)
        ),
        now = nowMs - 5000L,
        id = "ev-device"
      )
      _ <- store.create(task)
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 0)
      base <- store.findById("ev-device")
      _ = assertEquals(
        base.map(_.triggerSpec).collect { case c: EventTriggerSpec.Conditional => c.conditionState }.flatten,
        Some("offline")
      )
      _ = devices = List(DevicePresence("dev-a", "Laptop A", online = true))
      _ = nowMs += 5000L
      _ <- svc.onEngineEvent(EngineEvent.DevicePresenceChanged)
      _ = assertEquals(routed.size, 1)
      p = routed.head._2.payload
      _ = assert(p.contains("事件来源：内置事件 · 设备上下线"), p)
      _ = assert(p.contains("变化：offline → online"), p)
      _ = assert(p.contains("原因：device Laptop A(dev-a) offline -> online"), p)
      _ <- svc.onEngineEvent(EngineEvent.DevicePresenceChanged)
      _ = assertEquals(routed.size, 1)
      // offline evaluator: went absent from roster after online ⇒ met
      offlineOutcome <- DeviceOnlineEvaluator.evaluate("ev-x", Some("online"), "device-offline:dev-gone")
      _ = assertEquals(offlineOutcome.verdict, ConditionVerdict.Met)
      _ = assertEquals(offlineOutcome.oldValue, Some("online"))
      _ = assertEquals(offlineOutcome.newValue, Some("offline"))
      _ <- cleanupDir(dir)
    yield ()

  test("F git-tip event push + land spool: baseline → new commit → spool scan fires and deletes poke"):
    var nowMs = 1_765_500_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    def git(cwd: os.Path, args: String*): String =
      val pb = new ProcessBuilder((List("git", "-C", cwd.toString) ++ args)*)
      pb.redirectErrorStream(true)
      val p = pb.start()
      val out = new String(p.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
      p.waitFor()
      out
    for
      dir <- newRoot("git-tip")
      repo <- IO.blocking {
        val r = dir / "repo"
        os.makeDir.all(r)
        git(r, "init", "-q", ".")
        git(r, "config", "user.email", "drive@example.com")
        git(r, "config", "user.name", "drive")
        os.write(r / "README.md", "v1\n")
        git(r, "add", ".")
        git(r, "commit", "-q", "-m", "init")
        r
      }
      branch <- IO.blocking(git(repo, "rev-parse", "--abbrev-ref", "HEAD"))
      sha1 <- IO.blocking(git(repo, "rev-parse", "HEAD"))
      store = new EventTaskStore(dir / "event-tasks")
      svc = mkService(dir / "event-tasks", routed, () => nowMs, bootAtMs = nowMs)
      task = EventTask.create(
        title = "分支新提交",
        content = "有新提交了",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.GitTip,
          s"git-tip:${repo.toString.replace("\\", "/")}#$branch",
          intervalMs = 60_000L,
          nextCheckAt = nowMs - 1000L,
          repeat = Some("hourly"),
          edge = Some(true)
        ),
        now = nowMs - 5000L,
        id = "ev-gittip"
      )
      _ <- store.create(task)
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 0)
      base <- store.findById("ev-gittip")
      _ = assertEquals(
        base.map(_.triggerSpec).collect { case c: EventTriggerSpec.Conditional => c.conditionState }.flatten,
        Some(sha1)
      )
      sha2 <- IO.blocking {
        os.write.over(repo / "README.md", "v2\n")
        git(repo, "add", ".")
        git(repo, "commit", "-q", "-m", "second")
        git(repo, "rev-parse", "HEAD")
      }
      _ = assert(sha1 != sha2)
      poke = store.eventSpoolDir / "git-tip-test.json"
      _ <- IO.blocking {
        os.makeDir.all(store.eventSpoolDir)
        val json = Json.obj(
          "type" -> Json.fromString("git-tip"),
          "repo" -> Json.fromString(repo.toString),
          "branch" -> Json.fromString(branch),
          "tip" -> Json.fromString(sha2)
        )
        os.write.over(poke, json.noSpaces)
      }
      _ <- svc.scanSpool()
      _ = assertEquals(routed.size, 1)
      p = routed.head._2.payload
      _ = assert(p.contains("事件来源：内置事件 · 分支 tip 变化"), p)
      _ = assert(p.contains(s"变化：${sha1.take(12)} ($branch) → ${sha2.take(12)} ($branch)"), p)
      _ = assert(p.contains("原因："), p)
      _ = assert(!os.exists(poke), "spool poke must be consumed")
      _ <- cleanupDir(dir)
    yield ()

  test("G boot reconciliation: missed transition fires exactly once marked 停机期间发生"):
    var nowMs = 1_765_500_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    for
      dir <- newRoot("boot-reconcile")
      _ <- writeLedger(open = true, status = "open", phase = "build")
      store = new EventTaskStore(dir / "event-tasks")
      svc1 = mkService(dir / "event-tasks", routed, () => nowMs, bootAtMs = nowMs)
      task = EventTask.create(
        title = "停机期间完成",
        content = "任务完成了",
        targetSessionId = "s1",
        kind = EventTaskKind.Conditional,
        triggerSpec = EventTriggerSpec.Conditional(
          ConditionalProbeKind.TaskLedger,
          "task-ledger:1:status=completed",
          intervalMs = 60_000L,
          nextCheckAt = nowMs - 1000L,
          repeat = Some("hourly"),
          edge = Some(true)
        ),
        now = nowMs - 5000L,
        id = "ev-boot"
      )
      _ <- store.create(task)
      // engine online: baseline recorded
      _ <- svc1.fireDueTasks()
      _ = assertEquals(routed.size, 0)
      // engine "down": ledger changes while no service runs
      _ <- writeLedger(open = false, status = "completed", phase = "build")
      _ = nowMs += 60_000L
      svc2 = mkService(dir / "event-tasks", routed, () => nowMs, bootAtMs = nowMs)
      _ <- svc2.reconcileOnBoot()
      _ = assertEquals(routed.size, 1)
      p = routed.head._2.payload
      _ = assert(p.contains("停机期间发生"), p)
      _ = assert(p.contains("补触发标记：停机期间发生：引擎启动对账补触发一次"), p)
      _ = assert(p.contains("变化：status=open → status=completed"), p)
      // reconcile again: cursor already advanced -> zero duplicate
      _ <- svc2.reconcileOnBoot()
      _ = assertEquals(routed.size, 1)
      rows = readAudit(store.auditLogPath)
      _ = assert(rows.exists(r => r.hcursor.get[String]("origin").toOption.contains("boot")), rows.mkString("\n"))
      _ <- cleanupDir(dir)
    yield ()

  test(
    "H EventTaskTool: new condition prefixes detected, edge=true, interval clamp min 60s; Schedule description current"
  ):
    var nowMs = System.currentTimeMillis()
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    for
      dir <- newRoot("tool-create")
      _ <- EventTaskTestSupport.writeBots(dir / "data")
      sessions = SessionStore(dir / "sessions", dir / "tasks")
      _ <- EventTaskTestSupport.createBotSessions(sessions)
      store = new EventTaskStore(dir / "event-tasks")
      sr = EventTaskTestSupport.stubRuntime(store, sessions)
      ctx = ToolContext(
        projectRoot = dir.toString,
        sessionId = Some("sess-default"),
        botId = Some("bot-default"),
        sharedResources = Some(sr)
      )
      res1 <- EventTaskTool.call(
        io.circe.JsonObject(
          "action" -> Json.fromString("create"),
          "kind" -> Json.fromString("conditional"),
          "name" -> Json.fromString("ledger-watch"),
          "content" -> Json.fromString("台账变了"),
          "condition" -> Json.fromString("task-ledger:1:status=completed"),
          "intervalSeconds" -> Json.fromLong(5)
        ),
        ctx
      )
      res2 <- EventTaskTool.call(
        io.circe.JsonObject(
          "action" -> Json.fromString("create"),
          "kind" -> Json.fromString("conditional"),
          "name" -> Json.fromString("probe-watch"),
          "content" -> Json.fromString("文件出现了"),
          "condition" -> Json.fromString("probe:file-present /tmp/x"),
          "intervalSeconds" -> Json.fromLong(300)
        ),
        ctx
      )
      _ = assert(res1.isRight, s"$res1")
      _ = assert(res2.isRight, s"$res2")
      all <- store.listAll()
      t1 = all.find(_.name.contains("ledger-watch")).getOrElse(fail("ledger-watch missing"))
      t2 = all.find(_.name.contains("probe-watch")).getOrElse(fail("probe-watch missing"))
      c1 = t1.triggerSpec.asInstanceOf[EventTriggerSpec.Conditional]
      c2 = t2.triggerSpec.asInstanceOf[EventTriggerSpec.Conditional]
      _ <- cleanupDir(dir)
    yield
      assertEquals(c1.probeKind, ConditionalProbeKind.TaskLedger)
      assertEquals(c1.edge, Some(true))
      assertEquals(c1.intervalMs, 60_000L, "min interval 60s enforced")
      assertEquals(c2.probeKind, ConditionalProbeKind.Probe)
      assertEquals(c2.edge, Some(true))
      assertEquals(c2.intervalMs, 300_000L)
      assert(ScheduleTool.description.contains("task-ledger:<taskId>:status=<open|completed|closed>"))
      assert(ScheduleTool.description.contains("probe:<template> [args...] [--timeout <sec>]"))
      assert(ScheduleTool.description.contains("edge-triggered"))
      assert(ScheduleTool.description.contains("device-online:<deviceId|name>"))
      assert(ScheduleTool.description.contains("stand probe list"))
