package nebflow.core.eventtask

import cats.effect.IO
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.actor.AgentCommand
import nebflow.core.SessionStorePort
import nebflow.core.tools.{EventTaskTool, ScheduleTool, ToolContext}
import nebflow.shared.{SessionMeta, UiMessage}

import scala.collection.mutable.ListBuffer

class EventTaskServiceSpec extends CatsEffectSuite:

  private val tempRoot: os.Path = os.pwd / "target" / "test-event-task-service"

  private def resetRoot(): IO[Unit] = IO.blocking {
    if os.exists(tempRoot) then os.remove.all(tempRoot)
    os.makeDir.all(tempRoot / "event-tasks")
    os.makeDir.all(tempRoot / "human-todos")
  }

  private def fakeSessionStore(routed: ListBuffer[(String, AgentCommand.ExternalEvent)]): SessionStorePort =
    new SessionStorePort:
      def getSessionMeta(id: String): IO[Option[SessionMeta]] =
        IO.pure(Some(SessionMeta(id, id, 0L, 0L, false)))
      def getActiveId: IO[String] = IO.pure("s1")
      def appendUiMessages(sessionId: String, msgs: List[UiMessage]): IO[Unit] = IO.unit
      def getFolderName(folderId: String): Option[String] = None
      def flushPendingUiWrites: IO[Unit] = IO.unit
      def flushPendingMessages: IO[Unit] = IO.unit
      def getUiMessages(sessionId: String, offset: Int, limit: Int): IO[(List[UiMessage], Int)] =
        IO.pure((Nil, 0))

  test("scheduled, conditional, and heartbeat tasks fire once on due, respect pause, and stop on cancel"):
    var nowMs = 1_764_672_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val store = new EventTaskStore(tempRoot / "event-tasks")
    val svc = new EventTaskService(
      dispatcher = null,
      store = store,
      routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
      broadcast = _ => IO.unit,
      sessionStore = fakeSessionStore(routed),
      clock = () => nowMs,
      bootAtMs = nowMs
    )

    val tSched = EventTask.create(
      title = "定时任务",
      content = "执行定时检查",
      targetSessionId = "s1",
      kind = EventTaskKind.Scheduled,
      triggerSpec = EventTriggerSpec.Scheduled(nowMs - 1000L, repeat = None),
      now = nowMs - 5000L,
      id = "ev-sched"
    )
    val tCond = EventTask.create(
      title = "条件任务",
      content = "探针满足触发",
      targetSessionId = "s1",
      kind = EventTaskKind.Conditional,
      triggerSpec = EventTriggerSpec.Conditional(ConditionalProbeKind.ShellProbe, "exit 0", 60_000L, nowMs - 1000L),
      now = nowMs - 5000L,
      id = "ev-cond"
    )
    val tHeart = EventTask.create(
      title = "心跳任务",
      content = "周期唤醒",
      targetSessionId = "s1",
      kind = EventTaskKind.Heartbeat,
      triggerSpec = EventTriggerSpec.Heartbeat(60_000L, nowMs - 1000L),
      now = nowMs - 5000L,
      id = "ev-heart"
    )

    for
      _ <- resetRoot()
      _ <- store.create(tSched)
      _ <- store.create(tCond)
      _ <- store.create(tHeart)
      // Tick 1: all 3 fire once (coalesced into 1 batch for s1)
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1)
      _ = assertEquals(routed.head._2.eventType, "trigger-batch")
      // Tick 2 at same virtual time: dedup prevents duplicate fire
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1)
      // Advance virtual time by 60s -> heartbeat fires once; pause it -> stops firing
      _ =
        nowMs += 60_000L; routed.clear()
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1)
      _ <- store.pause("ev-heart", nowMs)
      _ =
        nowMs += 60_000L; routed.clear()
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 0)
      // Resume then cancel -> never fires again
      _ <- store.resume("ev-heart", nowMs)
      _ <- store.cancel("ev-heart", nowMs)
      _ =
        nowMs += 120_000L; routed.clear()
      _ <- svc.fireDueTasks()
      finalHeart <- store.findById("ev-heart")
    yield
      assertEquals(routed.size, 0)
      assertEquals(finalHeart.map(_.status), Some(EventTaskStatus.Completed))

  test("virtual-time timerHook supports early-wake testing without wall-clock sleep"):
    var nowMs = 1_764_672_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val store = new EventTaskStore(tempRoot / "event-tasks")
    var hookTicks = 0
    val svc = new EventTaskService(
      dispatcher = null,
      store = store,
      routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
      broadcast = _ => IO.unit,
      sessionStore = fakeSessionStore(routed),
      clock = () => nowMs,
      bootAtMs = nowMs,
      timerHook = Some(_ => IO.delay { hookTicks += 1; nowMs += 10_000L })
    )
    val t = EventTask.create(
      title = "提前醒测试",
      content = "虚拟时间触发",
      targetSessionId = "s1",
      kind = EventTaskKind.Scheduled,
      triggerSpec = EventTriggerSpec.Scheduled(nowMs + 5_000L, repeat = None),
      now = nowMs,
      id = "ev-wake"
    )
    for
      _ <- resetRoot()
      _ <- store.create(t)
      _ <- svc.fireDueTasks() // not due yet
      _ = assertEquals(routed.size, 0)
      _ = nowMs += 10_000L // virtual time advances via hook semantics
      _ <- svc.fireDueTasks()
    yield assertEquals(routed.size, 1)

  test("ScheduleTool rejects kind=todo"):
    for
      _ <- resetRoot()
      res <- ScheduleTool.call(
        io.circe.JsonObject(
          "action" -> Json.fromString("create"),
          "kind" -> Json.fromString("todo"),
          "content" -> Json.fromString("x")
        ),
        ToolContext(projectRoot = tempRoot.toString, sessionId = Some("s1"))
      )
    yield assert(res.isLeft)

  test("EventTaskStore.resume 以 triggerSpec 为准：暂停期间编辑过 triggerAt 后恢复不沿用旧 nextTriggerAt"):
    val now = 1_764_672_000_000L
    val t1 = now + 3_600_000L
    val t2 = now + 7_200_000L
    val store = new EventTaskStore(tempRoot / "event-tasks")
    val pausedStale = EventTask
      .create(
        title = "暂停旧时间残留",
        content = "旧 nextTriggerAt 不得生效",
        targetSessionId = "s1",
        kind = EventTaskKind.Scheduled,
        triggerSpec = EventTriggerSpec.Scheduled(t2),
        now = now - 1000L,
        id = "ev-paused-stale"
      )
      .copy(
        status = EventTaskStatus.Paused,
        triggerSpec = EventTriggerSpec.Scheduled(t2),
        nextTriggerAt = Some(t1)
      )
    for
      _ <- resetRoot()
      _ <- store.create(pausedStale)
      resumed <- store.resume("ev-paused-stale", now)
      unedited = EventTask
        .create(
          title = "暂停未编辑",
          content = "保持现状",
          targetSessionId = "s1",
          kind = EventTaskKind.Scheduled,
          triggerSpec = EventTriggerSpec.Scheduled(t1),
          now = now - 1000L,
          id = "ev-paused-unedited"
        )
        .copy(status = EventTaskStatus.Paused, nextTriggerAt = Some(t1))
      _ <- store.create(unedited)
      uneditedResumed <- store.resume("ev-paused-unedited", now)
    yield
      assertEquals(resumed.flatMap(_.nextTriggerAt), Some(t2), "resume 必须以 spec.triggerAt 为准，旧 nextTriggerAt t1 不得生效")
      assertEquals(uneditedResumed.flatMap(_.nextTriggerAt), Some(t1), "未编辑的暂停任务 resume 保持现状（沿用 t1）")

  test(
    "EventTaskService.fireNow records summary (plus negative control)"
  ):
    val nowMs = 1_764_672_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val store = new EventTaskStore(tempRoot / "event-tasks")
    val svc = new EventTaskService(
      dispatcher = null,
      store = store,
      routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
      broadcast = _ => IO.unit,
      sessionStore = fakeSessionStore(routed),
      clock = () => nowMs,
      bootAtMs = nowMs
    )
    val ev = EventTask.create(
      title = "每日汇报",
      content = "汇报进度",
      targetSessionId = "s1",
      kind = EventTaskKind.Scheduled,
      triggerSpec = EventTriggerSpec.Scheduled(nowMs + 60_000L, repeat = Some("daily")),
      now = nowMs,
      id = "ev-now"
    )
    for
      _ <- resetRoot()
      _ <- store.create(ev)
      firedOpt <- svc.fireNow("ev-now")
      missingFire <- svc.fireNow("non-existent")
      _ = assertEquals(missingFire, None)
      _ = assertEquals(firedOpt.flatMap(_.lastResultSummary), Some("已立即转发至 Bot 会话"))
      _ = assertEquals(routed.size, 1)
    yield ()

  test(
    "conditional probe failure is visible, skips firing, and notifies owning session once after 3 consecutive failures"
  ):
    var nowMs = 1_764_672_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val store = new EventTaskStore(tempRoot / "event-tasks")
    var probeOutcome: ConditionOutcome =
      ConditionOutcome(ConditionVerdict.Failed("Git Bash not found"), None)
    val evaluator = new TaskConditionEvaluator:
      def handles(condition: String): Boolean = true
      def evaluate(taskId: String, conditionState: Option[String], condition: String): IO[ConditionOutcome] =
        IO.pure(probeOutcome)
    val svc = new EventTaskService(
      dispatcher = null,
      store = store,
      routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
      broadcast = _ => IO.unit,
      sessionStore = fakeSessionStore(routed),
      clock = () => nowMs,
      bootAtMs = nowMs,
      conditionEvaluator = _ => evaluator
    )
    val tCond = EventTask.create(
      title = "探针失败任务",
      content = "条件探针失败可见",
      targetSessionId = "s1",
      kind = EventTaskKind.Conditional,
      triggerSpec = EventTriggerSpec.Conditional(
        ConditionalProbeKind.ShellProbe,
        "sh -c \"exit 0\"",
        intervalMs = 10_000L,
        nextCheckAt = nowMs - 1000L,
        repeat = Some("hourly")
      ),
      now = nowMs - 5000L,
      id = "ev-probe-fail"
    )
    def tick(): IO[EventTask] =
      for
        _ <- svc.fireDueTasks()
        t <- store.findById("ev-probe-fail").map(_.get)
        _ = nowMs += 3_700_000L
      yield t
    for
      _ <- resetRoot()
      _ <- store.create(tCond)
      after1 <- tick()
      _ = assertEquals(routed.size, 0)
      _ = assertEquals(after1.status, EventTaskStatus.Running)
      _ = assertEquals(after1.lastError, Some("Git Bash not found"))
      _ = assert(after1.lastResultSummary.exists(_.contains("探针运行失败")))
      _ = assertEquals(after1.probeFailureStreak, 1)
      _ = assert(after1.nextTriggerAt.exists(_ > nowMs - 3_700_000L))
      after2 <- tick()
      _ = assertEquals(routed.size, 0)
      _ = assertEquals(after2.probeFailureStreak, 2)
      after3 <- tick()
      _ = assertEquals(routed.size, 1)
      _ = assertEquals(routed.head._1, "s1")
      _ = assertEquals(routed.head._2.eventType, "probe-failed")
      _ = assert(routed.head._2.payload.contains("探针运行失败"))
      _ = assert(routed.head._2.payload.contains("Git Bash not found"))
      _ = assertEquals(after3.probeFailureStreak, 3)
      _ = assertEquals(after3.probeFailureNotified, true)
      after4 <- tick()
      _ = assertEquals(routed.size, 1) // still the same streak: notify once only
      _ = assertEquals(after4.probeFailureStreak, 4)
      // Probe resumes successfully -> failure state resets and condition fires normally.
      _ = nowMs = after4.nextTriggerAt.get
      _ = probeOutcome = ConditionOutcome(ConditionVerdict.Met, None, Some("ok"))
      _ <- svc.fireDueTasks()
      resetTask <- store.findById("ev-probe-fail").map(_.get)
      _ = assertEquals(routed.size, 2)
      _ = assertEquals(routed.last._2.eventType, "trigger")
      _ = assertEquals(resetTask.lastError, None)
      _ = assertEquals(resetTask.probeFailureStreak, 0)
      _ = assertEquals(resetTask.probeFailureNotified, false)
    yield ()
