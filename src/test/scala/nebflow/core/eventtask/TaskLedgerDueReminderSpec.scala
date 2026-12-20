package nebflow.core.eventtask

import cats.effect.IO
import cats.effect.std.Dispatcher
import io.circe.Json
import io.circe.parser.decode
import munit.CatsEffectSuite
import nebflow.actor.AgentCommand
import nebflow.core.{BotRecord, SessionStorePort}
import nebflow.core.project.TaskLedgerStore.Status
import nebflow.core.project.TaskEntry
import nebflow.shared.{SessionMeta, UiMessage}

import java.time.Instant
import scala.collection.mutable.ListBuffer

class TaskLedgerDueReminderSpec extends CatsEffectSuite:

  override def beforeEach(context: munit.BeforeEach): Unit =
    nebflow.core.ExecutorRoleGate.resetForSpec()

  private val DayMs = 86_400_000L
  private val T0 = 1_800_000_000_000L

  private val defaultBot: BotRecord = BotRecord(
    id = "bot-default",
    name = "Stand",
    sessionId = "sess-default",
    createdAt = 1L,
    updatedAt = 1L,
    isDefault = true
  )

  private val pscubeBot: BotRecord = BotRecord(
    id = "bot-a604e137",
    name = "PsCube",
    sessionId = "bot-sess-bot-a604e137",
    createdAt = 2L,
    updatedAt = 2L,
    projectIds = List("PsCube")
  )

  private val tokenworksBot: BotRecord = BotRecord(
    id = "bot-06ab32b5",
    name = "Tokenworks",
    sessionId = "bot-sess-bot-06ab32b5",
    createdAt = 3L,
    updatedAt = 3L,
    projectIds = List("Tokenworks")
  )

  private val testBots: List[BotRecord] = List(defaultBot, pscubeBot, tokenworksBot)

  private def fakeSessionStore(
    activeId: String,
    appendedUi: ListBuffer[(String, List[UiMessage])],
    onActiveRead: () => Unit = () => ()
  ): SessionStorePort =
    new SessionStorePort:
      def getSessionMeta(id: String): IO[Option[SessionMeta]] =
        IO.pure(Some(SessionMeta(id, id, 0L, 0L, false)))
      def getActiveId: IO[String] = IO.delay {
        onActiveRead()
        activeId
      }
      def appendUiMessages(sessionId: String, msgs: List[UiMessage]): IO[Unit] =
        IO.delay { appendedUi += ((sessionId, msgs)) }.void
      def getFolderName(folderId: String): Option[String] = None
      def flushPendingUiWrites: IO[Unit] = IO.unit
      def flushPendingMessages: IO[Unit] = IO.unit
      def getUiMessages(sessionId: String, offset: Int, limit: Int): IO[(List[UiMessage], Int)] =
        IO.pure((Nil, 0))
      def getTotalUiMessageCount(sessionId: String): IO[Int] = IO.pure(0)

  private def entry(
    id: String,
    title: String = "Task",
    status: String = Status.Open,
    importance: Option[Int] = Some(3),
    dueTime: Option[Long] = None,
    nextCheckAt: Option[Long] = None,
    staleAfter: Option[Long] = None,
    // 缺省 = 新鲜证据（四刀·③ 兜底档位假定「已被追踪」；无证据场景显式传 None）
    lastEvidenceAt: Option[Long] = Some(T0),
    phase: Option[String] = Some("impl"),
    updatedAt: Long = T0 - 10_000L,
    project: Option[String] = None,
    ownerBotId: Option[String] = None
  ): TaskEntry =
    TaskEntry(
      id = id,
      title = title,
      status = status,
      createdAt = Some(Instant.ofEpochMilli(T0 - 100_000L).toString),
      updatedAt = Some(Instant.ofEpochMilli(updatedAt).toString),
      importance = importance,
      dueTime = dueTime,
      nextCheckAt = nextCheckAt,
      staleAfter = staleAfter,
      lastEvidenceAt = lastEvidenceAt,
      phase = phase,
      project = project,
      ownerBotId = ownerBotId
    )

  test("detectTier covers T-7d, T-3d, T-0, overdue, nextCheckAt, staleAfter"):
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("1", dueTime = Some(T0 + 6 * DayMs)), T0),
      Some(TaskLedgerDueReminder.DueTier.DueT7d)
    )
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("2", dueTime = Some(T0 + 2 * DayMs)), T0),
      Some(TaskLedgerDueReminder.DueTier.DueT3d)
    )
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("3", dueTime = Some(T0 + 12 * 3_600_000L)), T0),
      Some(TaskLedgerDueReminder.DueTier.DueT0)
    )
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("4", dueTime = Some(T0 - 1000L)), T0),
      Some(TaskLedgerDueReminder.DueTier.Overdue)
    )
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("5", nextCheckAt = Some(T0 - 100L)), T0),
      Some(TaskLedgerDueReminder.DueTier.NextCheck)
    )
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("6", staleAfter = Some(T0 - 100L)), T0),
      Some(TaskLedgerDueReminder.DueTier.Stale)
    )
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("7", status = Status.Completed, dueTime = Some(T0 - 100L)), T0),
      None
    )

  test("四刀·③ stale-evidence: open with missing or aged evidence derives the fallback tier"):
    // 缺证据 → 派生兜底档位
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("e1", lastEvidenceAt = None), T0),
      Some(TaskLedgerDueReminder.DueTier.StaleEvidence)
    )
    // 证据超龄（>30 天窗口）→ 派生兜底档位
    assertEquals(
      TaskLedgerDueReminder.detectTier(
        entry("e2", lastEvidenceAt = Some(T0 - TaskLedgerDueReminder.EvidenceStaleWindowMs - 1000L)),
        T0
      ),
      Some(TaskLedgerDueReminder.DueTier.StaleEvidence)
    )
    // 证据新鲜 → 不派生（其余档位不受影响）
    assertEquals(TaskLedgerDueReminder.detectTier(entry("e3", lastEvidenceAt = Some(T0 - 1000L)), T0), None)
    // 高优先档位（overdue）仍压过 stale-evidence
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("e4", dueTime = Some(T0 - 1000L), lastEvidenceAt = None), T0),
      Some(TaskLedgerDueReminder.DueTier.Overdue)
    )
    // 同优先级平手时保留先到的原档位（DueT7d 与 stale-evidence 同级，列表序在先者胜）
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("e6", dueTime = Some(T0 + 6 * DayMs), lastEvidenceAt = None), T0),
      Some(TaskLedgerDueReminder.DueTier.DueT7d)
    )
    // 终态不触发
    assertEquals(
      TaskLedgerDueReminder.detectTier(entry("e5", status = Status.Completed, lastEvidenceAt = None), T0),
      None
    )
    // 历史陈年积压（无 dueTime / 无 nextCheckAt / 无 staleAfter / 无活跃 delegate，且长期无活动记录）不触发 stale-evidence
    val ancientTs = Some(Instant.ofEpochMilli(T0 - TaskLedgerDueReminder.EvidenceStaleWindowMs - 5 * DayMs).toString)
    val ancientBacklog = entry("e7", lastEvidenceAt = None).copy(
      createdAt = ancientTs,
      updatedAt = ancientTs,
      delegateAddress = None
    )
    assertEquals(TaskLedgerDueReminder.detectTier(ancientBacklog, T0), None)
    val missingTsBacklog = entry("e8", lastEvidenceAt = None).copy(
      createdAt = None,
      updatedAt = None,
      delegateAddress = None
    )
    assertEquals(TaskLedgerDueReminder.detectTier(missingTsBacklog, T0), None)
    // 有活跃 delegate 的陈旧任务仍需跟进
    val activeDelegated = ancientBacklog.copy(id = "e9", delegateAddress = Some("delegate:nebflow-1234"))
    assertEquals(
      TaskLedgerDueReminder.detectTier(activeDelegated, T0),
      Some(TaskLedgerDueReminder.DueTier.StaleEvidence)
    )

  test("evaluate coalesces all due tasks into 1 summary, records all for backoff, and enforces global cooldown"):
    val tasks = List(
      entry("10", "Low imp overdue", importance = Some(1), dueTime = Some(T0 - 1000L)),
      entry("20", "High imp overdue", importance = Some(5), dueTime = Some(T0 - 1000L)),
      entry("30", "Med imp nextCheck", importance = Some(3), nextCheckAt = Some(T0 - 500L))
    )
    val (summary1, state1) =
      TaskLedgerDueReminder.evaluateSummary(tasks, TaskLedgerDueReminder.ReminderState(), T0, maxItems = 2)
    assertEquals(summary1.totalCount, 3)
    assertEquals(summary1.topAlerts.map(_.task.id), List("20", "30"))
    // 全部 3 条（含未展示的 #10）均写入退避记录，杜绝后续 tick 拆批连发
    assertEquals(state1.records.keySet, Set("10", "20", "30"))
    assertEquals(state1.lastDispatchedAt, Some(T0))

    // 10s later & 20s later: zero alerts (both per-task backoff and global cooldown)
    val (summary2, state2) = TaskLedgerDueReminder.evaluateSummary(tasks, state1, T0 + 10_000L, maxItems = 2)
    assert(summary2.isEmpty)
    val (summary3, state3) = TaskLedgerDueReminder.evaluateSummary(tasks, state2, T0 + 20_000L, maxItems = 2)
    assert(summary3.isEmpty)

    // Even a brand new due task arriving 15s later is held until globalCooldownMs elapses
    val tasksWithNew = tasks :+ entry("40", "Brand new overdue", importance = Some(5), dueTime = Some(T0 - 500L))
    val (summary4, state4) = TaskLedgerDueReminder.evaluateSummary(tasksWithNew, state3, T0 + 15_000L, maxItems = 2)
    assert(summary4.isEmpty)

    // Once globalCooldownMs (30m) elapses, only the new unalerted #40 fires
    val (summary5, _) =
      TaskLedgerDueReminder.evaluateSummary(
        tasksWithNew,
        state4,
        T0 + TaskLedgerDueReminder.DefaultGlobalCooldownMs,
        maxItems = 2
      )
    assertEquals(summary5.totalCount, 1)
    assertEquals(summary5.topAlerts.map(_.task.id), List("40"))

  test("auto-clearing without <report>: updating lastEvidenceAt/phase/nextCheckAt/status clears alert"):
    val t1 = entry("1", "Overdue task", dueTime = Some(T0 - 1000L))
    val (alerts1, state1) = TaskLedgerDueReminder.evaluate(List(t1), TaskLedgerDueReminder.ReminderState(), T0)
    assertEquals(alerts1.map(_.task.id), List("1"))

    // Agent updates lastEvidenceAt and pushes nextCheckAt to future (no <report> needed)
    val t1Updated = t1.copy(
      lastEvidenceAt = Some(T0 + 5_000L),
      nextCheckAt = Some(T0 + 3_600_000L),
      phase = Some("verifying"),
      updatedAt = Some(Instant.ofEpochMilli(T0 + 5_000L).toString)
    )
    val (alerts2, state2) = TaskLedgerDueReminder.evaluate(List(t1Updated), state1, T0 + 10_000L)
    assertEquals(alerts2, Nil)

    // When the new nextCheckAt arrives, it alerts again
    val (alerts3, state3) = TaskLedgerDueReminder.evaluate(List(t1Updated), state2, T0 + 3_600_000L)
    assertEquals(alerts3.map(_.task.id), List("1"))
    assertEquals(alerts3.head.tier, TaskLedgerDueReminder.DueTier.NextCheck)

    // Completing task permanently clears its record
    val t1Done =
      t1Updated.copy(status = Status.Completed, updatedAt = Some(Instant.ofEpochMilli(T0 + 3_601_000L).toString))
    val (alerts4, state4) = TaskLedgerDueReminder.evaluate(List(t1Done), state3, T0 + 3_602_000L)
    assertEquals(alerts4, Nil)
    assert(!state4.records.contains("1"))

  test(
    "EventTaskService.fireDueTasks injects ledger due alert through Schedule InjectionChannel (default bot fallback, never active session)"
  ):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-sched-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
      val broadcasts = ListBuffer.empty[Json]
      var activeReads = 0

      val sessionStore =
        fakeSessionStore(
          activeId = tokenworksBot.sessionId,
          appendedUi = appendedUi,
          onActiveRead = () => activeReads += 1
        )

      val now = System.currentTimeMillis()
      val dueEntry = entry("3988", "Verify phase3 schedule", importance = Some(5), dueTime = Some(now - 5_000L))
      val monitor = new TaskLedgerDueReminder(
        stateFile = tempRoot / "task-ledger-due-state.json",
        loadTasks = () => List(dueEntry)
      )

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = sessionStore,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.pure(testBots)
          )
          svc.fireDueTasks() *> svc.fireDueTasks()
        }
        .map { _ =>
          // Fired exactly once across two consecutive ticks, to bot-default's own session
          assertEquals(routed.size, 1)
          assertEquals(routed.head._1, defaultBot.sessionId)
          assert(routed.head._1 != tokenworksBot.sessionId)
          assertEquals(activeReads, 0)
          assert(routed.head._2.payload.contains("#3988"))
          assert(routed.head._2.payload.contains("自动消警"))
          assertEquals(appendedUi.size, 1)
          assertEquals(appendedUi.head._1, defaultBot.sessionId)
          val uiMsg = appendedUi.head._2.head.asInstanceOf[UiMessage.User]
          assertEquals(uiMsg.injected, true)
          assertEquals(uiMsg.source, Some("schedule"))
          assertEquals(uiMsg.eventType, Some("trigger"))
          val schedule = uiMsg.schedule.getOrElse(fail("schedule metadata missing"))
          assertEquals(schedule.hcursor.downField("kind").as[String].toOption, Some("task-ledger-due"))
          assertEquals(schedule.hcursor.downField("taskIds").as[List[String]].toOption, Some(List("3988")))
        }
    finally os.remove.all(tempRoot)

  test("regression: ownerBotId routes due summary to the owner bot session, never the active Tokenworks session"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-owner-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
      val broadcasts = ListBuffer.empty[Json]
      var activeReads = 0

      val sessionStore =
        fakeSessionStore(
          activeId = tokenworksBot.sessionId,
          appendedUi = appendedUi,
          onActiveRead = () => activeReads += 1
        )

      val dueEntry = entry(
        "5273",
        "PsCube due task",
        importance = Some(5),
        dueTime = Some(T0 - 5_000L),
        project = Some("PsCube"),
        ownerBotId = Some("bot-a604e137")
      )
      val monitor = new TaskLedgerDueReminder(
        stateFile = tempRoot / "task-ledger-due-state.json",
        loadTasks = () => List(dueEntry)
      )

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = sessionStore,
            clock = () => T0,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.pure(testBots)
          )
          svc.fireDueTasks()
        }
        .map { _ =>
          assertEquals(routed.size, 1)
          assertEquals(routed.head._1, pscubeBot.sessionId)
          assertEquals(routed.map(_._1).count(_ == tokenworksBot.sessionId), 0)
          assertEquals(appendedUi.map(_._1).distinct.toList, List(pscubeBot.sessionId))
          assertEquals(activeReads, 0)
          assert(routed.head._2.payload.contains("#5273"))
          val schedule = appendedUi.head._2.head.asInstanceOf[UiMessage.User].schedule.getOrElse(fail("missing"))
          assertEquals(schedule.hcursor.downField("taskIds").as[List[String]].toOption, Some(List("5273")))
        }
    finally os.remove.all(tempRoot)

  test("regression: legacy entry without ownerBotId routes by unique project->bot mapping, never the active session"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-project-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
      val broadcasts = ListBuffer.empty[Json]
      var activeReads = 0

      val sessionStore =
        fakeSessionStore(
          activeId = tokenworksBot.sessionId,
          appendedUi = appendedUi,
          onActiveRead = () => activeReads += 1
        )

      val dueEntry = entry(
        "5274",
        "PsCube legacy due task",
        importance = Some(4),
        dueTime = Some(T0 - 5_000L),
        project = Some("PsCube"),
        ownerBotId = None
      )
      val monitor = new TaskLedgerDueReminder(
        stateFile = tempRoot / "task-ledger-due-state.json",
        loadTasks = () => List(dueEntry)
      )

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = sessionStore,
            clock = () => T0,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.pure(testBots)
          )
          svc.fireDueTasks()
        }
        .map { _ =>
          assertEquals(routed.size, 1)
          assertEquals(routed.head._1, pscubeBot.sessionId)
          assertEquals(routed.map(_._1).count(_ == tokenworksBot.sessionId), 0)
          assertEquals(appendedUi.map(_._1).distinct.toList, List(pscubeBot.sessionId))
          assertEquals(activeReads, 0)
        }
    finally os.remove.all(tempRoot)

  test("grouping: tasks owned by two bots produce two summaries with per-group counts and taskIds"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-group-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
      val broadcasts = ListBuffer.empty[Json]

      val sessionStore = fakeSessionStore(
        activeId = tokenworksBot.sessionId,
        appendedUi = appendedUi
      )

      val dueEntries = List(
        entry(
          "p1",
          "PsCube task",
          importance = Some(5),
          dueTime = Some(T0 - 5_000L),
          project = Some("PsCube"),
          ownerBotId = Some("bot-a604e137")
        ),
        entry(
          "t1",
          "Tokenworks task",
          importance = Some(4),
          dueTime = Some(T0 - 4_000L),
          project = Some("Tokenworks"),
          ownerBotId = Some("bot-06ab32b5")
        )
      )
      val monitor = new TaskLedgerDueReminder(
        stateFile = tempRoot / "task-ledger-due-state.json",
        loadTasks = () => dueEntries
      )

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = sessionStore,
            clock = () => T0,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.pure(testBots)
          )
          svc.fireDueTasks()
        }
        .map { _ =>
          assertEquals(routed.size, 2)
          val bySession = routed.groupBy(_._1).view.mapValues(_.map(_._2).toList).toMap
          assertEquals(bySession.keySet, Set(pscubeBot.sessionId, tokenworksBot.sessionId))

          val pEvent = bySession(pscubeBot.sessionId).head
          assert(pEvent.payload.contains("共 1 条任务到达核验窗口"))
          assert(pEvent.payload.contains("#p1"))
          assert(!pEvent.payload.contains("#t1"))
          assertEquals(pEvent.metadata("taskIds").flatMap(_.as[List[String]].toOption), Some(List("p1")))

          val tEvent = bySession(tokenworksBot.sessionId).head
          assert(tEvent.payload.contains("共 1 条任务到达核验窗口"))
          assert(tEvent.payload.contains("#t1"))
          assert(!tEvent.payload.contains("#p1"))
          assertEquals(tEvent.metadata("taskIds").flatMap(_.as[List[String]].toOption), Some(List("t1")))

          val uiBySession = appendedUi.groupBy(_._1).view.mapValues(_.size).toMap
          assertEquals(uiBySession, Map(pscubeBot.sessionId -> 1, tokenworksBot.sessionId -> 1))
        }
    finally os.remove.all(tempRoot)

  test("missing target: skipped group is not recorded as reminded and does not block other bot groups"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-missing-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
      val broadcasts = ListBuffer.empty[Json]
      val sessionStore = fakeSessionStore(activeId = tokenworksBot.sessionId, appendedUi = appendedUi)

      val dueEntries = List(
        entry(
          "ghost1",
          "Ghost bot task",
          dueTime = Some(T0 - 5_000L),
          ownerBotId = Some("bot-missing")
        ),
        entry(
          "p2",
          "PsCube task",
          dueTime = Some(T0 - 4_000L),
          project = Some("PsCube"),
          ownerBotId = Some("bot-a604e137")
        )
      )
      val stateFile = tempRoot / "task-ledger-due-state.json"
      val monitor = new TaskLedgerDueReminder(
        stateFile = stateFile,
        loadTasks = () => dueEntries
      )

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = sessionStore,
            clock = () => T0,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.pure(testBots)
          )
          svc.fireDueTasks()
        }
        .map { _ =>
          assertEquals(routed.size, 1)
          assertEquals(routed.head._1, pscubeBot.sessionId)
          val state = decode[TaskLedgerDueReminder.ReminderState](os.read(stateFile)).toOption.get
          assert(state.records.contains("p2"), state.records)
          assert(!state.records.contains("ghost1"), s"skipped group must not be marked reminded: ${state.records}")
          assertEquals(state.retryAttempts.keySet, Set("bot-missing"))
          val stateJson = os.read(stateFile)
          assert(!stateJson.contains("ghost1"), stateJson)
        }
    finally os.remove.all(tempRoot)

  test("backward-compatible decode: old TaskEntry JSON without ownerBotId decodes to None"):
    val legacyJson = """
      {
        "id": "5273",
        "title": "Legacy ledger entry",
        "status": "open",
        "project": "PsCube",
        "importance": 3
      }
    """
    val decoded = decode[TaskEntry](legacyJson)
    assert(decoded.isRight, decoded)
    val entry = decoded.toOption.get
    assertEquals(entry.id, "5273")
    assertEquals(entry.project, Some("PsCube"))
    assertEquals(entry.ownerBotId, None)

  test("60+ overdue/stale tasks coalesce into exactly 1 summary notification and do not re-fire in cooldown"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-coalesce-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
      val broadcasts = ListBuffer.empty[Json]

      val sessionStore = fakeSessionStore(
        activeId = tokenworksBot.sessionId,
        appendedUi = appendedUi
      )

      var now = 1_800_000_000_000L
      val manyTasks = (1 to 60).toList.map { i =>
        if i <= 25 then
          entry(f"t-$i%03d", s"Overdue #$i", importance = Some(5), dueTime = Some(now - i * 1000L), updatedAt = now)
        else
          entry(
            f"t-$i%03d",
            s"Stale #$i",
            importance = Some(2),
            lastEvidenceAt = None,
            updatedAt = now - 1000L
          )
      }
      val monitor = new TaskLedgerDueReminder(
        stateFile = tempRoot / "task-ledger-due-state.json",
        loadTasks = () => manyTasks,
        maxItems = 10
      )

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = sessionStore,
            clock = () => now,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.pure(testBots)
          )
          for
            _ <- svc.fireDueTasks()
            _ <- IO { now += 15_000L }
            _ <- svc.fireDueTasks()
            _ <- IO { now += 30_000L }
            _ <- svc.fireDueTasks()
            _ <- IO { now += 10 * 60_000L }
            _ <- svc.fireDueTasks()
          yield ()
        }
        .map { _ =>
          assertEquals(routed.size, 1)
          assertEquals(routed.head._1, defaultBot.sessionId)
          assertEquals(appendedUi.size, 1)
          assertEquals(appendedUi.head._1, defaultBot.sessionId)
          val payload = routed.head._2.payload
          assert(payload.contains("共 60 条任务到达核验窗口"))
          assert(payload.contains("展示最需关注的前 10 条"))
          assert(payload.contains("按类别汇总："))
          assert(payload.contains("overdue=25"))
          assert(payload.contains("stale-evidence=35"))
          assert(payload.contains("按重要度汇总："))
          assert(payload.contains("其余 50 条已合并计入本次冷却周期"))
          val state =
            decode[TaskLedgerDueReminder.ReminderState](os.read(tempRoot / "task-ledger-due-state.json")).toOption.get
          assertEquals(
            state.records.size,
            60,
            "all coalesced alerts (including hidden ones) must be recorded after delivery"
          )
        }
    finally os.remove.all(tempRoot)

  test("no target session: does not record reminder, records attempt time and throttles retries"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-nosess-throttle-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
      val broadcasts = ListBuffer.empty[Json]
      val sessionStore = fakeSessionStore(activeId = tokenworksBot.sessionId, appendedUi = appendedUi)
      val stateFile = tempRoot / "task-ledger-due-state.json"
      val dueEntries = List(
        entry("ghost2", "Ghost bot task", dueTime = Some(T0 - 5_000L), ownerBotId = Some("bot-missing"))
      )
      val monitor = new TaskLedgerDueReminder(stateFile = stateFile, loadTasks = () => dueEntries)
      var now = T0

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = sessionStore,
            clock = () => now,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.pure(testBots)
          )
          for
            _ <- svc.fireDueTasks()
            afterFirst <- IO.blocking(decode[TaskLedgerDueReminder.ReminderState](os.read(stateFile)).toOption.get)
            _ <- IO {
              assertEquals(afterFirst.records, Map.empty[String, TaskLedgerDueReminder.AlertRecord])
              assertEquals(afterFirst.retryAttempts.get("bot-missing"), Some(T0))
            }
            // inside throttle window: attempt time is not touched again (no retry / no repeated warn)
            _ <- IO { now = T0 + 10_000L }
            _ <- svc.fireDueTasks()
            midThrottle <- IO.blocking(decode[TaskLedgerDueReminder.ReminderState](os.read(stateFile)).toOption.get)
            _ <- IO { assertEquals(midThrottle.retryAttempts.get("bot-missing"), Some(T0)) }
            // after throttle window: retried, attempt time advances, still not marked reminded
            _ <- IO { now = T0 + TaskLedgerDueReminder.DefaultRetryThrottleMs }
            _ <- svc.fireDueTasks()
            afterRetry <- IO.blocking(decode[TaskLedgerDueReminder.ReminderState](os.read(stateFile)).toOption.get)
          yield
            assertEquals(routed.size, 0)
            assertEquals(appendedUi.size, 0)
            assertEquals(afterRetry.records, Map.empty[String, TaskLedgerDueReminder.AlertRecord])
            assertEquals(afterRetry.retryAttempts.get("bot-missing"), Some(now))
        }
    finally os.remove.all(tempRoot)

  test("owner session appears later: reminder is delivered exactly once and only then recorded"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-session-later-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
      val broadcasts = ListBuffer.empty[Json]
      val sessionStore = fakeSessionStore(activeId = tokenworksBot.sessionId, appendedUi = appendedUi)
      val stateFile = tempRoot / "task-ledger-due-state.json"
      val dueEntries = List(
        entry(
          "late1",
          "PsCube later-session task",
          dueTime = Some(T0 - 5_000L),
          project = Some("PsCube"),
          ownerBotId = Some("bot-a604e137")
        )
      )
      val monitor = new TaskLedgerDueReminder(stateFile = stateFile, loadTasks = () => dueEntries)
      var now = T0
      var currentBots = List(defaultBot, tokenworksBot) // pscube bot session not present yet

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = sessionStore,
            clock = () => now,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.delay(currentBots)
          )
          for
            _ <- svc.fireDueTasks()
            beforeAppear <- IO.blocking(decode[TaskLedgerDueReminder.ReminderState](os.read(stateFile)).toOption.get)
            _ <- IO {
              assertEquals(routed.size, 0)
              assertEquals(beforeAppear.records, Map.empty[String, TaskLedgerDueReminder.AlertRecord])
              assertEquals(beforeAppear.retryAttempts.keySet, Set("bot-a604e137"))
              // session appears inside the throttle window — delivery must not wait for throttle
              currentBots = testBots
              now = T0 + 10_000L
            }
            _ <- svc.fireDueTasks()
            afterDeliver <- IO.blocking(decode[TaskLedgerDueReminder.ReminderState](os.read(stateFile)).toOption.get)
            _ <- IO { now += 10_000L }
            _ <- svc.fireDueTasks()
            _ <- svc.fireDueTasks()
            afterExtra <- IO.blocking(decode[TaskLedgerDueReminder.ReminderState](os.read(stateFile)).toOption.get)
          yield
            assertEquals(routed.size, 1)
            assertEquals(routed.head._1, pscubeBot.sessionId)
            assertEquals(appendedUi.size, 1)
            assertEquals(appendedUi.head._1, pscubeBot.sessionId)
            assert(afterDeliver.records.contains("late1"), afterDeliver.records)
            assert(afterDeliver.retryAttempts.isEmpty, afterDeliver.retryAttempts)
            assert(afterExtra.records.contains("late1"), afterExtra.records)
        }
    finally os.remove.all(tempRoot)

  test("delivery exception (persist failure) does not record reminder"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-append-fail-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      val broadcasts = ListBuffer.empty[Json]
      val stateFile = tempRoot / "task-ledger-due-state.json"
      val failingSessionStore = new SessionStorePort:
        def getSessionMeta(id: String): IO[Option[SessionMeta]] =
          IO.pure(Some(SessionMeta(id, id, 0L, 0L, false)))
        def getActiveId: IO[String] = IO.pure(defaultBot.sessionId)
        def appendUiMessages(sessionId: String, msgs: List[UiMessage]): IO[Unit] =
          IO.raiseError(new RuntimeException("append boom"))
        def getFolderName(folderId: String): Option[String] = None
        def flushPendingUiWrites: IO[Unit] = IO.unit
        def flushPendingMessages: IO[Unit] = IO.unit
        def getUiMessages(sessionId: String, offset: Int, limit: Int): IO[(List[UiMessage], Int)] =
          IO.pure((Nil, 0))
        def getTotalUiMessageCount(sessionId: String): IO[Int] = IO.pure(0)

      val dueEntries = List(entry("boom1", "Boomy task", dueTime = Some(T0 - 5_000L)))
      val monitor = new TaskLedgerDueReminder(stateFile = stateFile, loadTasks = () => dueEntries)

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = failingSessionStore,
            clock = () => T0,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.pure(testBots)
          )
          svc.fireDueTasks()
        }
        .map { _ =>
          val state = decode[TaskLedgerDueReminder.ReminderState](os.read(stateFile)).toOption.get
          assert(!state.records.contains("boom1"), s"failed delivery must not be recorded: ${state.records}")
          assertEquals(state.retryAttempts.keySet, Set(defaultBot.id))
          assertEquals(routed.size, 0, "injection failure must not route the external event")
          assert(!os.read(stateFile).contains("boom1"))
        }
    finally os.remove.all(tempRoot)

  test("delivery exception (route failure) does not record reminder"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-route-fail-"))
    try
      val taskStore = new EventTaskStore(tempRoot / "event-tasks")
      val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
      val broadcasts = ListBuffer.empty[Json]
      val stateFile = tempRoot / "task-ledger-due-state.json"
      val sessionStore = fakeSessionStore(activeId = defaultBot.sessionId, appendedUi = appendedUi)
      val dueEntries = List(entry("boom2", "Route boom task", dueTime = Some(T0 - 5_000L)))
      val monitor = new TaskLedgerDueReminder(stateFile = stateFile, loadTasks = () => dueEntries)

      Dispatcher
        .parallel[IO]
        .use { dispatcher =>
          val svc = new EventTaskService(
            dispatcher = dispatcher,
            store = taskStore,
            routeToAgent = (_, _) => IO.raiseError(new RuntimeException("route boom")),
            broadcast = j => IO.delay { broadcasts += j }.void,
            sessionStore = sessionStore,
            clock = () => T0,
            taskLedgerDueReminder = Some(monitor),
            bots = IO.pure(testBots)
          )
          svc.fireDueTasks()
        }
        .map { _ =>
          val state = decode[TaskLedgerDueReminder.ReminderState](os.read(stateFile)).toOption.get
          assert(!state.records.contains("boom2"), s"failed routing must not be recorded: ${state.records}")
          assertEquals(state.retryAttempts.keySet, Set(defaultBot.id))
          assert(!os.read(stateFile).contains("boom2"))
        }
    finally os.remove.all(tempRoot)

  test("idempotency: state write failure after delivery does not cause duplicate delivery on next tick"):
    val tempRoot = os.Path(java.nio.file.Files.createTempDirectory("ledger-due-write-fail-"))
    val taskStore = new EventTaskStore(tempRoot / "event-tasks")
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val appendedUi = ListBuffer.empty[(String, List[UiMessage])]
    val broadcasts = ListBuffer.empty[Json]
    val sessionStore = fakeSessionStore(activeId = defaultBot.sessionId, appendedUi = appendedUi)
    // Parent path is a regular file, so creating the state file deterministically fails on both platforms.
    val blocker = tempRoot / "blocker"
    val stateFile = blocker / "task-ledger-due-state.json"
    val dueEntries = List(entry("idem1", "Idempotent task", dueTime = Some(T0 - 5_000L)))
    val monitor = new TaskLedgerDueReminder(stateFile = stateFile, loadTasks = () => dueEntries)
    var now = T0

    val program = for
      _ <- IO.blocking {
        os.remove.all(tempRoot)
        os.makeDir.all(tempRoot)
        os.write(blocker, "not a directory")
      }
      _ <- Dispatcher.parallel[IO].use { dispatcher =>
        val svc = new EventTaskService(
          dispatcher = dispatcher,
          store = taskStore,
          routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
          broadcast = j => IO.delay { broadcasts += j }.void,
          sessionStore = sessionStore,
          clock = () => now,
          taskLedgerDueReminder = Some(monitor),
          bots = IO.pure(testBots)
        )
        for
          _ <- svc.fireDueTasks()
          _ <- IO { now = T0 + 10_000L }
          _ <- svc.fireDueTasks()
          _ <- IO { now = T0 + 20_000L }
          _ <- svc.fireDueTasks()
        yield ()
      }
      exists <- IO.blocking(os.exists(stateFile))
    yield
      assertEquals(routed.size, 1, "delivered reminder must not be re-delivered when state write failed")
      assertEquals(appendedUi.size, 1)
      assert(os.isFile(blocker), "blocker must remain a file")
      assert(!exists, "state write really failed: state file was never created")

    program.guarantee(IO.blocking(os.remove.all(tempRoot)))

  test("backward-compatible decode: old ReminderState JSON without retryAttempts decodes with empty attempts"):
    val legacyJson = """{"records":{},"lastDispatchedAt":123}"""
    val decoded = decode[TaskLedgerDueReminder.ReminderState](legacyJson)
    assert(decoded.isRight, decoded)
    assertEquals(decoded.toOption.get.retryAttempts, Map.empty[String, Long])
    assertEquals(decoded.toOption.get.lastDispatchedAt, Some(123L))

end TaskLedgerDueReminderSpec
