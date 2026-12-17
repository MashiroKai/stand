package nebflow.core.eventtask

import cats.effect.IO
import munit.CatsEffectSuite
import nebflow.actor.AgentCommand
import nebflow.core.SessionStorePort
import nebflow.shared.{SessionMeta, UiMessage}

import scala.collection.mutable.ListBuffer

/**
 * #5168 自动任务按 Bot 隔离 —— 定时触发归属回归。
 * 触发注入必须落在任务归属 Bot 的会话里；目标会话属别家 Bot / 已删除时不得回落全局活动会话串到别家。
 */
class EventTaskServiceBotRoutingSpec extends CatsEffectSuite:

  private val root: os.Path = os.pwd / "target" / "test-event-task-bot-routing"

  private def clean(name: String): IO[os.Path] =
    val dir = root / name
    IO.blocking {
      os.remove.all(dir)
      os.makeDir.all(dir)
    }.as(dir)

  private def fakeSessionStore(activeId: String): SessionStorePort =
    val metas = Map(
      "sess-default" -> SessionMeta("sess-default", "Stand", 0L, 0L, false, botId = Some("bot-default")),
      "sess-a" -> SessionMeta("sess-a", "Bot A", 0L, 0L, false, botId = Some("bot-a")),
      "sess-b" -> SessionMeta("sess-b", "Bot B", 0L, 0L, false, botId = Some("bot-b")),
      "root-sess" -> SessionMeta("root-sess", "Root", 0L, 0L, false)
    )
    new SessionStorePort:
      def getSessionMeta(id: String): IO[Option[SessionMeta]] = IO.pure(metas.get(id))
      def getActiveId: IO[String] = IO.pure(activeId)
      def appendUiMessages(sessionId: String, msgs: List[UiMessage]): IO[Unit] = IO.unit
      def getFolderName(folderId: String): Option[String] = None
      def flushPendingUiWrites: IO[Unit] = IO.unit
      def flushPendingMessages: IO[Unit] = IO.unit
      def getUiMessages(sessionId: String, offset: Int, limit: Int): IO[(List[UiMessage], Int)] =
        IO.pure((Nil, 0))

  private def mkService(
    dir: os.Path,
    store: EventTaskStore,
    routed: ListBuffer[(String, AgentCommand.ExternalEvent)],
    now: Long,
    activeId: String = "sess-a"
  ): EventTaskService =
    new EventTaskService(
      dispatcher = null,
      store = store,
      routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
      broadcast = _ => IO.unit,
      sessionStore = fakeSessionStore(activeId),
      clock = () => now,
      bootAtMs = now,
      bots = IO.pure(EventTaskTestSupport.testBots)
    )

  test("trigger: wrong-bot targetSessionId is rerouted to the task owner bot's own session (never cross-bot)"):
    val now = 1_765_400_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    for
      dir <- clean("wrong-target")
      store = new EventTaskStore(dir)
      svc = mkService(dir, store, routed, now)
      // Malformed/legacy row: owned by bot-b but targetSessionId points at bot-a's session.
      task = EventTask.create(
        title = "B 的任务",
        content = "只能注入 Bot B 会话",
        targetSessionId = "sess-a",
        kind = EventTaskKind.Scheduled,
        triggerSpec = EventTriggerSpec.Scheduled(now - 1000L),
        now = now - 5000L,
        id = "ev-wrong-bot",
        botId = Some("bot-b")
      )
      _ <- store.create(task)
      _ <- svc.fireDueTasks()
    yield
      assertEquals(routed.size, 1)
      assertEquals(routed.head._1, "sess-b", "must route to owner bot-b's session, not the wrong target/active session")
      assert(routed.head._2.payload.contains("B 的任务"))
      assert(!routed.exists(_._1 == "sess-a"), "bot-a session must never receive bot-b's task")

  test("trigger: deleted target session falls back to owner bot's session, not another bot's active session"):
    val now = 1_765_400_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    for
      dir <- clean("deleted-target")
      store = new EventTaskStore(dir)
      svc = mkService(dir, store, routed, now, activeId = "sess-a")
      task = EventTask.create(
        title = "B 任务已删会话",
        content = "目标会话已删",
        targetSessionId = "deleted-sess",
        kind = EventTaskKind.Scheduled,
        triggerSpec = EventTriggerSpec.Scheduled(now - 1000L),
        now = now - 5000L,
        id = "ev-deleted-target",
        botId = Some("bot-b")
      )
      _ <- store.create(task)
      _ <- svc.fireDueTasks()
    yield
      assertEquals(routed.size, 1)
      assertEquals(routed.head._1, "sess-b", "must use bot-b's own session instead of active sess-a")

  test("trigger: no safe session inside owner scope -> skip injection, never leak to active session"):
    val now = 1_765_400_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    for
      dir <- clean("no-safe-session")
      store = new EventTaskStore(dir)
      svc = mkService(dir, store, routed, now, activeId = "sess-a")
      task = EventTask.create(
        title = "幽灵 Bot 任务",
        content = "Bot 已删除",
        targetSessionId = "deleted-sess",
        kind = EventTaskKind.Scheduled,
        triggerSpec = EventTriggerSpec.Scheduled(now - 1000L, repeat = Some("hourly")),
        now = now - 5000L,
        id = "ev-ghost",
        botId = Some("bot-ghost")
      )
      _ <- store.create(task)
      _ <- svc.fireDueTasks()
      fired <- svc.fireNow("ev-ghost")
    yield
      assertEquals(routed.size, 0, "must not fall back to active session of another bot")
      assert(fired.exists(_.lastResultSummary.exists(_.contains("未注入"))), fired.toString)
      assert(!routed.exists(_._1 == "sess-a"))

  test("legacy unattributed tasks: bot-session target derives owner bot; root target stays default-root"):
    val now = 1_765_400_000_000L
    for
      // Legacy task without botId targeting a bot session -> that bot's session, owner derived via roster
      d1 <- clean("legacy-bot-session")
      r1 = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      s1 = new EventTaskStore(d1)
      svc1 = mkService(d1, s1, r1, now, activeId = "sess-a")
      legacyBot = EventTask.create(
        title = "legacy bot task",
        content = "legacy bot session target",
        targetSessionId = "sess-b",
        kind = EventTaskKind.Scheduled,
        triggerSpec = EventTriggerSpec.Scheduled(now - 1000L),
        now = now - 5000L,
        id = "ev-legacy-bot"
      )
      _ <- s1.create(legacyBot)
      _ <- svc1.fireDueTasks()
      // Legacy/default task targeting the root session -> stays on the root session (its own owner scope)
      d2 <- clean("legacy-root")
      r2 = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
      s2 = new EventTaskStore(d2)
      svc2 = mkService(d2, s2, r2, now, activeId = "sess-a")
      legacyRoot = EventTask.create(
        title = "legacy root task",
        content = "root session target",
        targetSessionId = "root-sess",
        kind = EventTaskKind.Scheduled,
        triggerSpec = EventTriggerSpec.Scheduled(now - 1000L),
        now = now - 5000L,
        id = "ev-legacy-root"
      )
      _ <- s2.create(legacyRoot)
      _ <- svc2.fireDueTasks()
    yield
      assertEquals(r1.size, 1)
      assertEquals(r1.head._1, "sess-b")
      assertEquals(r2.size, 1)
      assertEquals(r2.head._1, "root-sess")
      assert(!r2.exists(_._1 == "sess-a"), "root task must not be redirected into bot-a active session")
