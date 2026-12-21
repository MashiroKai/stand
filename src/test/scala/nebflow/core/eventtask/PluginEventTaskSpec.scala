package nebflow.core.eventtask

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.AgentCommand
import nebflow.core.{BotRecord, SessionStorePort}
import nebflow.core.mcp.*
import nebflow.core.plugin.{PluginMcpManager, PluginRegistry}
import nebflow.shared.{McpServerConfig, NebflowLogger, PathUtil, SessionMeta, UiMessage}

import scala.collection.mutable.ListBuffer
import scala.concurrent.duration.*

/**
 * E5b–E5d 来信提醒引擎侧回归：插件 `events` 声明解析、探针分发、模板预置幂等/不重建、
 * 水位首建基线 / uidvalidity 重置 / 重启不丢、无新信不投递、同 tick 不重复、
 * 失败退避与一行告警、24 小时自动暂停、检测不碰 shell、交互性工具永不被调、
 * 待用户动作卡按失败丢弃。真实插件契约用最小 stdio MCP 假服务端夹具验证。
 */
class PluginEventTaskSpec extends CatsEffectSuite:

  override val munitIOTimeout: FiniteDuration = 120.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-plugin-event-task"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot / "plugins")
  os.write.over(tempRoot / nebflow.shared.Branding.configFileName, "{}")

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)

  private lazy val pythonCmd: String =
    List("python3", "python", "py")
      .find { c =>
        try
          new ProcessBuilder(c, "--version").start().waitFor(5, java.util.concurrent.TimeUnit.SECONDS)
          true
        catch case _: Throwable => false
      }
      .getOrElse("python3")

  private val mailContent = "有新邮件到了，用 list_emails / read_email 看具体内容并回复作者。"

  private def writeManifest(dir: os.Path, name: String, events: Json, extraExt: Json = Json.obj()): Unit =
    os.makeDir.all(dir)
    val botExt = Json
      .obj(
        "prompt" -> "You handle email for the bot.".asJson,
        "capabilities" -> List("email").asJson,
        "events" -> events
      )
      .deepMerge(extraExt)
    val manifest = Json.obj(
      "$schema" -> PluginRegistry.CanonicalSchema.asJson,
      "name" -> name.asJson,
      "version" -> "1.0.0".asJson,
      "description" -> s"$name fixture plugin".asJson,
      "type" -> "bot".asJson,
      "extensions" -> Json.obj("org.nebflow/bot" -> botExt)
    )
    os.write.over(dir / "plugin.json", manifest.spaces2)

  private def mailEvent(id: String, tool: String = "check_new_emails", minIntervalSec: Option[Int] = None): Json =
    val base = Json.obj(
      "id" -> id.asJson,
      "detector" -> Json.obj(
        "tool" -> tool.asJson,
        "args" -> Json.obj("since_uid" -> "${watermark}".asJson)
      ),
      "result" -> Json.obj("list" -> "uids".asJson, "max" -> "max_uid".asJson, "resetKey" -> "uidvalidity".asJson),
      "taskTemplate" -> Json.obj(
        "title" -> "邮件来信提醒".asJson,
        "content" -> mailContent.asJson,
        "quietHours" -> Json.Null
      )
    )
    minIntervalSec.fold(base)(sec => base.deepMerge(Json.obj("minIntervalSec" -> sec.asJson)))

  private def botA(plugins: List[String] = List("email")): BotRecord =
    BotRecord(
      id = "bot-a",
      name = "Bot A",
      sessionId = "sess-a",
      createdAt = 1L,
      updatedAt = 1L,
      plugins = plugins
    )

  private def fakeSessionStore(
    metas: Map[String, SessionMeta],
    activeId: String,
    rows: ListBuffer[UiMessage]
  ): SessionStorePort =
    new SessionStorePort:
      def getSessionMeta(id: String): IO[Option[SessionMeta]] = IO.pure(metas.get(id))
      def getActiveId: IO[String] = IO.pure(activeId)
      def appendUiMessages(sessionId: String, msgs: List[UiMessage]): IO[Unit] = IO.delay { rows ++= msgs }
      def getFolderName(folderId: String): Option[String] = None
      def flushPendingUiWrites: IO[Unit] = IO.unit
      def flushPendingMessages: IO[Unit] = IO.unit
      def getUiMessages(sessionId: String, offset: Int, limit: Int): IO[(List[UiMessage], Int)] =
        IO.pure((Nil, 0))

  private val testMetas: Map[String, SessionMeta] = Map(
    "sess-a" -> SessionMeta("sess-a", "Bot A", 0L, 0L, false, botId = Some("bot-a")),
    "sess-b" -> SessionMeta("sess-b", "Bot B", 0L, 0L, false, botId = Some("bot-b"))
  )

  private def pluginEventTask(
    id: String,
    now: Long,
    nextCheckAt: Long,
    intervalMs: Long = 60_000L,
    conditionState: Option[String] = None,
    pluginParam: String = "plugin-event:email:mail-arrival",
    createdAtOverride: Option[Long] = None
  ): EventTask =
    val createdAt = createdAtOverride.getOrElse(now - 1000L)
    EventTask.create(
      title = "邮件来信提醒",
      content = mailContent,
      targetSessionId = "sess-a",
      kind = EventTaskKind.Conditional,
      triggerSpec = EventTriggerSpec.Conditional(
        probeKind = ConditionalProbeKind.PluginEvent,
        probeParam = pluginParam,
        intervalMs = intervalMs,
        nextCheckAt = nextCheckAt,
        conditionState = conditionState
      ),
      source = EventTaskSource.System,
      name = Some(PluginEventTaskPreset.taskName("email", "mail-arrival")),
      now = createdAt,
      id = id,
      botId = Some("bot-a")
    )

  private val stubTransport: McpTransport = new McpTransport:
    def send(request: JsonRpcRequest): IO[JsonRpcResponse] =
      IO.pure(JsonRpcResponse(id = request.id, result = None, error = None))
    def sendNotification(notification: JsonRpcNotification): IO[Unit] = IO.unit
    def onNotification(handler: JsonRpcNotification => IO[Unit]): IO[Unit] = IO.unit
    def close(): IO[Unit] = IO.unit

  private val stubClient: McpClient = new McpClient("stub-plugin-event", stubTransport)

  private def eventDecl(
    id: String = "mail-arrival",
    tool: String = "check_new_emails",
    minIntervalSec: Long = 60L
  ): PluginRegistry.BotEventDecl =
    PluginRegistry.BotEventDecl(
      id = id,
      detectorTool = tool,
      detectorArgs = io.circe.JsonObject("since_uid" -> Json.fromString("${watermark}")),
      resultListField = "uids",
      resultMaxField = "max_uid",
      resultResetKeyField = "uidvalidity",
      minIntervalSec = minIntervalSec,
      taskTitle = "邮件来信提醒",
      taskContent = mailContent
    )

  private def pluginDef(
    name: String = "email",
    events: List[PluginRegistry.BotEventDecl] = List(eventDecl())
  ): PluginRegistry.PluginDef =
    PluginRegistry.PluginDef(
      name = name,
      version = "1.0.0",
      description = "email fixture",
      author = "spec",
      skills = Nil,
      mcpServers = Map("mail" -> McpServerConfig(command = Some(pythonCmd))),
      toolsExtension = Nil,
      digest = s"digest-$name",
      fileCount = 2,
      warnings = Nil,
      trust = PluginRegistry.TrustStatus.Trusted(0L, s"digest-$name"),
      dir = tempRoot.toString,
      botEvents = events,
      pluginType = PluginRegistry.PluginType.Bot
    )

  private def detectionJson(uids: List[Long], maxUid: Long, uidvalidity: Long = 0L): String =
    Json
      .obj("uids" -> uids.asJson, "max_uid" -> maxUid.asJson, "uidvalidity" -> uidvalidity.asJson)
      .noSpaces

  private def normalOutcome(text: String): McpCardProtocol.McpCallOutcome =
    McpCardProtocol.McpCallOutcome.Normal(text, isError = false)

  // ── E5b declaration / dispatch ───────────────────────────────────────────

  test("E5b declaration: events parse with defaults, minIntervalSec clamps to 60, dispatch routes plugin-event"):
    val pluginDir = tempRoot / "plugins" / "decl-fixture"
    val events = Json.arr(
      mailEvent("mail-arrival", minIntervalSec = Some(30)),
      Json.obj(
        "id" -> "second-event".asJson,
        "detector" -> Json.obj("tool" -> "check_other".asJson)
      )
    )
    writeManifest(pluginDir, "decl-fixture", events)
    for
      loaded <- PluginRegistry.scan().map(_.find(_.name == "decl-fixture"))
      p = loaded.getOrElse(fail("decl-fixture not loaded"))
      _ = assertEquals(p.botEvents.size, 2)
      first = p.botEvents.head
      second = p.botEvents(1)
    yield
      assertEquals(first.id, "mail-arrival")
      assertEquals(first.detectorTool, "check_new_emails")
      assertEquals(first.resultListField, "uids")
      assertEquals(first.resultMaxField, "max_uid")
      assertEquals(first.resultResetKeyField, "uidvalidity")
      assertEquals(first.minIntervalSec, 60L, "minIntervalSec 30 clamps to the 60s floor")
      assertEquals(first.taskTitle, "邮件来信提醒")
      assertEquals(first.taskContent, mailContent)
      assertEquals(second.id, "second-event")
      assertEquals(second.minIntervalSec, 60L, "missing minIntervalSec defaults to 60")
      assertEquals(second.resultListField, "uids")
      assertEquals(second.taskTitle, "second-event")
      assertEquals(ConditionalProbeKind.fromWire("plugin-event"), Right(ConditionalProbeKind.PluginEvent))
      assertEquals(
        ConditionalProbeKind.detectFromCondition("plugin-event:email:mail-arrival"),
        (ConditionalProbeKind.PluginEvent, "plugin-event:email:mail-arrival")
      )
      assertEquals(
        ConditionalProbeKind.parsePluginEventParam("plugin-event:email:mail-arrival"),
        Some(("email", "mail-arrival"))
      )
      assert(TaskConditionEvaluator.dispatch("plugin-event:email:mail-arrival") eq PluginEventEvaluator)
      assertEquals(
        TaskConditionEvaluator.dispatch("plugin-event:email:mail-arrival"),
        PluginEventEvaluator,
        "dispatch must route plugin-event prefix away from the shell fallback"
      )
      val task = pluginEventTask("decl-task", 1_000L, 2_000L)
      val roundTrip = io.circe.parser.decode[EventTask](task.asJson.noSpaces)
      assertEquals(roundTrip.map(_.triggerSpec), Right(task.triggerSpec))

  // ── E5c preset idempotent / no rebuild ──────────────────────────────────

  test(
    "E5c preset: idempotent per (name, kind, bot), preserves watermark/pause, never rebuilds unless plugin list changes again"
  ):
    val pluginDir = tempRoot / "plugins" / "preset-fixture"
    writeManifest(pluginDir, "preset-fixture", Json.arr(mailEvent("mail-arrival", minIntervalSec = Some(45))))
    val now = 1_765_000_000_000L
    val bot = botA(List("preset-fixture"))
    val bot2 = BotRecord(
      id = "bot-b",
      name = "Bot B",
      sessionId = "sess-b",
      createdAt = 2L,
      updatedAt = 2L,
      plugins = List("preset-fixture")
    )
    val storeDir = tempRoot / "preset-store"
    val store = new EventTaskStore(storeDir)
    val state = PluginEventRuntime.encodeWatermarkState(PluginEventRuntime.WatermarkState(7L, "v9"))
    for
      first <- PluginEventTaskPreset.syncForBot(bot, store, bots = List(bot), now = now)
      _ = assertEquals(first.size, 1)
      t1 = first.head
      _ = assertEquals(t1.title, "邮件来信提醒")
      _ = assertEquals(t1.content, mailContent)
      _ = assertEquals(t1.kind, EventTaskKind.Conditional)
      _ = assertEquals(t1.source, EventTaskSource.System)
      _ = assertEquals(t1.botId, Some("bot-a"))
      _ = assertEquals(t1.targetSessionId, "sess-a")
      _ = assertEquals(t1.name, Some("plugin-event:preset-fixture:mail-arrival"))
      t1Spec = t1.triggerSpec.asInstanceOf[EventTriggerSpec.Conditional]
      _ = assertEquals(t1Spec.probeKind, ConditionalProbeKind.PluginEvent)
      _ = assertEquals(t1Spec.probeParam, "plugin-event:preset-fixture:mail-arrival")
      _ = assertEquals(t1Spec.intervalMs, 60_000L, "minIntervalSec 45 clamps to 60")
      _ <- store.updateById(t1.id)(cur =>
        cur.copy(triggerSpec = t1Spec.copy(conditionState = Some(state)), status = EventTaskStatus.Paused)
      )
      second <- PluginEventTaskPreset.syncForBot(bot, store, bots = List(bot), now = now + 5000L)
      all <- store.listAll()
      _ = assertEquals(second.size, 1)
      _ = assertEquals(all.size, 1, "repeated preset is idempotent")
      kept = all.head
      _ = assertEquals(kept.id, t1.id, "id stays stable across re-preset")
      _ = assertEquals(kept.status, EventTaskStatus.Paused, "author pause is preserved on re-preset")
      keptSpec = kept.triggerSpec.asInstanceOf[EventTriggerSpec.Conditional]
      _ = assertEquals(keptSpec.conditionState, Some(state), "watermark survives re-preset")
      // Author deletes the task: no automatic recreation on scheduler ticks
      _ <- store.delete(t1.id)
      empty <- store.listAll()
      _ = assertEquals(empty.size, 0)
      svc = new EventTaskService(
        dispatcher = null,
        store = store,
        routeToAgent = (_, _) => IO.unit,
        broadcast = _ => IO.unit,
        sessionStore = fakeSessionStore(testMetas, "sess-a", ListBuffer.empty),
        clock = () => now,
        bootAtMs = now,
        bots = IO.pure(List(bot, bot2)),
        pluginEventRuntime = PluginEventRuntime.unwired
      )
      _ <- svc.fireDueTasks()
      stillEmpty <- store.listAll()
      _ = assertEquals(stillEmpty.size, 0, "scheduler never auto-recreates a deleted preset task")
      // Only a later plugin-list change re-presets (with a fresh baseline, since the old row is gone)
      recreated <- PluginEventTaskPreset.syncForBot(bot, store, bots = List(bot), now = now + 60_000L)
      _ = assertEquals(recreated.size, 1)
      recSpec = recreated.head.triggerSpec.asInstanceOf[EventTriggerSpec.Conditional]
      _ = assertEquals(recSpec.conditionState, None)
      // Another bot gets its own scoped task with the same (name, kind)
      _ <- PluginEventTaskPreset.syncForBot(bot2, store, bots = List(bot, bot2), now = now + 61_000L)
      both <- store.listAll()
      _ = assertEquals(both.size, 2, "bot scopes never overwrite each other")
      _ = assertEquals(both.map(_.id).distinct.size, 2)
    yield ()

  // ── E5b watermark state machine at runtime unit level ────────────────────

  test(
    "E5b runtime: first-run baseline, empty result advances watermark, new uid fires hit, uidvalidity reset skips round"
  ):
    val now = 1_765_000_000_000L
    val plugin = pluginDef()
    val bot = botA()
    var nextOutcome: McpCardProtocol.McpCallOutcome = normalOutcome(detectionJson(List(1L, 2L, 3L), 3L, 101L))
    val calls = ListBuffer.empty[(String, io.circe.JsonObject)]
    val runtime = new DefaultPluginEventRuntime(
      resolvePlugin = _ => IO.pure(Right(plugin)),
      ensureMounted = (_, _) => IO.pure(Right(())),
      lookupClient = (_, _) => Some(stubClient),
      callTool = (_, tool, args) => IO.delay { calls += ((tool, args)); nextOutcome }
    )
    def taskFor(state: Option[String]): EventTask =
      pluginEventTask("wm-task", now, now, conditionState = state)
    def specOf(task: EventTask): EventTriggerSpec.Conditional =
      task.triggerSpec.asInstanceOf[EventTriggerSpec.Conditional]
    for
      _ <- IO.unit
      // 1) first run (no watermark): baseline only, historical uids never fire
      t0 = taskFor(None)
      o0 <- runtime.evaluate(t0, Some(bot), specOf(t0), now)
      _ = assertEquals(o0.verdict, ConditionVerdict.Unmet)
      _ = assertEquals(o0.pluginEventHit, None)
      s0 = PluginEventRuntime.decodeWatermarkState(o0.nextState)
      _ = assertEquals(s0, Right(Some(PluginEventRuntime.WatermarkState(3L, "101"))))
      _ = assertEquals(calls.head._1, "check_new_emails")
      _ = assertEquals(calls.head._2("since_uid"), Some(Json.fromLong(0L)), "first call passes since_uid=0")
      // 2) no new uids: only advance watermark, no fire
      _ = nextOutcome = normalOutcome(detectionJson(List(1L, 2L, 3L), 3L, 101L))
      o1 <- runtime.evaluate(t0, Some(bot), specOf(t0).copy(conditionState = o0.nextState), now)
      _ = assertEquals(o1.verdict, ConditionVerdict.Unmet)
      _ = assertEquals(calls(1)._2("since_uid"), Some(Json.fromLong(3L)))
      _ = assertEquals(
        PluginEventRuntime.decodeWatermarkState(o1.nextState),
        Right(Some(PluginEventRuntime.WatermarkState(3L, "101")))
      )
      // 3) new uids [4,5]: fire with count and max uid, watermark advances to 5
      _ = nextOutcome = normalOutcome(detectionJson(List(1L, 2L, 3L, 4L, 5L), 5L, 101L))
      o2 <- runtime.evaluate(t0, Some(bot), specOf(t0).copy(conditionState = o1.nextState), now)
      _ = assertEquals(o2.verdict, ConditionVerdict.Met)
      _ = assertEquals(o2.pluginEventHit, Some(PluginEventHit(2, 5L)))
      _ = assertEquals(
        PluginEventRuntime.decodeWatermarkState(o2.nextState),
        Right(Some(PluginEventRuntime.WatermarkState(5L, "101")))
      )
      // 4) uidvalidity changed: reset baseline and skip this round even with uids
      _ = nextOutcome = normalOutcome(detectionJson(List(1L), 1L, 102L))
      o3 <- runtime.evaluate(t0, Some(bot), specOf(t0).copy(conditionState = o2.nextState), now)
      _ = assertEquals(o3.verdict, ConditionVerdict.Unmet, "uidvalidity change resets baseline and skips this round")
      _ = assertEquals(o3.pluginEventHit, None)
      _ = assertEquals(
        PluginEventRuntime.decodeWatermarkState(o3.nextState),
        Right(Some(PluginEventRuntime.WatermarkState(1L, "102")))
      )
      // 5) next round on the new uidvalidity fires only uids above the reset baseline
      _ = nextOutcome = normalOutcome(detectionJson(List(1L, 2L), 2L, 102L))
      o4 <- runtime.evaluate(t0, Some(bot), specOf(t0).copy(conditionState = o3.nextState), now)
      _ = assertEquals(o4.verdict, ConditionVerdict.Met)
      _ = assertEquals(o4.pluginEventHit, Some(PluginEventHit(1, 2L)))
      // 6) malformed detector result fails the probe (does not advance state)
      _ = nextOutcome = normalOutcome("not-json")
      o5 <- runtime.evaluate(t0, Some(bot), specOf(t0).copy(conditionState = o4.nextState), now)
      _ = assert(o5.verdict.isInstanceOf[ConditionVerdict.Failed])
      _ = assertEquals(o5.nextState, None)
    yield ()

  test(
    "E5b runtime: interactive tool send_email is refused before any call; pending card and error results fail and are discarded"
  ):
    val now = 1_765_000_000_000L
    val bot = botA()
    var callCount = 0
    var nextOutcome: McpCardProtocol.McpCallOutcome = normalOutcome(detectionJson(Nil, 0L, 101L))
    def mkRuntime(plugin: PluginRegistry.PluginDef): DefaultPluginEventRuntime =
      new DefaultPluginEventRuntime(
        resolvePlugin = _ => IO.pure(Right(plugin)),
        ensureMounted = (_, _) => IO.pure(Right(())),
        lookupClient = (_, _) => Some(stubClient),
        callTool = (_, _, _) => IO.delay { callCount += 1; nextOutcome }
      )
    val interactivePlugin = pluginDef(events = List(eventDecl(tool = "send_email")))
    val normalPlugin = pluginDef()
    val t = pluginEventTask("interactive-task", now, now)
    val spec = t.triggerSpec.asInstanceOf[EventTriggerSpec.Conditional]
    val card = McpCardProtocol.McpCardPayload(
      cardId = "card-1",
      title = "Confirm send",
      fields = List(McpCardProtocol.McpCardField("to", "To", "text", value = Json.fromString("a@example.com")))
    )
    for
      refused <- mkRuntime(interactivePlugin).evaluate(t, Some(bot), spec, now)
      _ = assert(refused.verdict.isInstanceOf[ConditionVerdict.Failed])
      _ = assert(refused.verdict.asInstanceOf[ConditionVerdict.Failed].reason.contains("interactive tool"))
      _ = assertEquals(callCount, 0, "send_email must never be invoked by event detection")
      _ = nextOutcome = McpCardProtocol.McpCallOutcome.PendingCard(card, Json.obj())
      pending <- mkRuntime(normalPlugin).evaluate(t, Some(bot), spec, now)
      _ = assert(pending.verdict.asInstanceOf[ConditionVerdict.Failed].reason.contains("pending user-action card"))
      _ = assertEquals(pending.nextState, None)
      _ = assertEquals(pending.pluginEventHit, None)
      _ = assertEquals(callCount, 1)
      _ = nextOutcome = McpCardProtocol.McpCallOutcome.Normal("network down", isError = true)
      err <- mkRuntime(normalPlugin).evaluate(t, Some(bot), spec, now)
      _ = assert(err.verdict.asInstanceOf[ConditionVerdict.Failed].reason.contains("returned error"))
      _ = assertEquals(callCount, 2)
    yield ()

  // ── E5b scheduler: fixed text, no duplicate, backoff, one-line warning, 24h pause ─

  test(
    "E5b scheduler: new mail injects the fixed single line once per watermark, same tick never duplicates, task stays running"
  ):
    var nowMs = 1_765_000_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val rows = ListBuffer.empty[UiMessage]
    val storeDir = tempRoot / "scheduler-fixed"
    val store = new EventTaskStore(storeDir)
    val state = PluginEventRuntime.encodeWatermarkState(PluginEventRuntime.WatermarkState(10L, "v1"))
    var current: ConditionOutcome =
      ConditionOutcome(ConditionVerdict.Met, Some(state), pluginEventHit = Some(PluginEventHit(2, 10L)))
    val runtime = new PluginEventRuntime:
      override def evaluate(
        task: EventTask,
        bot: Option[BotRecord],
        spec: EventTriggerSpec.Conditional,
        now: Long
      ): IO[ConditionOutcome] = IO.delay(current)
    val svc = new EventTaskService(
      dispatcher = null,
      store = store,
      routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
      broadcast = _ => IO.unit,
      sessionStore = fakeSessionStore(testMetas, "sess-a", rows),
      clock = () => nowMs,
      bootAtMs = nowMs,
      bots = IO.pure(List(botA())),
      pluginEventRuntime = runtime
    )
    val task = pluginEventTask("fixed-task", nowMs, nowMs - 1L)
    for
      _ <- store.create(task)
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1)
      (sid, ev) = routed.head
      _ = assertEquals(sid, "sess-a")
      _ = assertEquals(
        ev.payload,
        "[邮件来信提醒] 新邮件 2 封（最大编号 10），用 list_emails / read_email 查看并按需回复作者。"
      )
      _ = assertEquals(ev.correlationId, Some("event-task:fixed-task:10"))
      _ = assertEquals(ev.metadata("newMailCount"), Some(Json.fromLong(2L)))
      _ = assertEquals(ev.metadata("maxUid"), Some(Json.fromLong(10L)))
      _ = assert(!ev.payload.contains("\n"), "injection text must be one fixed line")
      // same tick again -> no duplicate
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1, "same tick must not fire twice")
      fired <- store.findById("fixed-task").map(_.get)
      _ = assertEquals(fired.status, EventTaskStatus.Running, "plugin-event reminder never completes after firing")
      _ = assert(fired.nextTriggerAt.exists(_ > nowMs))
      // next due tick without new mail -> no delivery
      _ = current = ConditionOutcome(
        ConditionVerdict.Unmet,
        Some(PluginEventRuntime.encodeWatermarkState(PluginEventRuntime.WatermarkState(10L, "v1")))
      )
      _ = nowMs = fired.nextTriggerAt.get
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1, "no new mail must not deliver")
    yield ()

  test("E5b scheduler: failure backoff min(intervalMs × 2^(n-1), 30min), one-line warning at 3rd failure only once"):
    var nowMs = 1_765_000_000_000L
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val rows = ListBuffer.empty[UiMessage]
    val store = new EventTaskStore(tempRoot / "scheduler-backoff")
    val runtime = new PluginEventRuntime:
      override def evaluate(
        task: EventTask,
        bot: Option[BotRecord],
        spec: EventTriggerSpec.Conditional,
        now: Long
      ): IO[ConditionOutcome] = IO.pure(ConditionOutcome(ConditionVerdict.Failed("network down"), None))
    val svc = new EventTaskService(
      dispatcher = null,
      store = store,
      routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
      broadcast = _ => IO.unit,
      sessionStore = fakeSessionStore(testMetas, "sess-a", rows),
      clock = () => nowMs,
      bootAtMs = nowMs,
      bots = IO.pure(List(botA())),
      pluginEventRuntime = runtime
    )
    val task = pluginEventTask("backoff-task", nowMs, nowMs - 1L, intervalMs = 60_000L)
    def tick(): IO[(EventTask, Long)] =
      val tickedAt = nowMs
      for
        _ <- svc.fireDueTasks()
        t <- store.findById("backoff-task").map(_.get)
      yield (t, Option(t.nextTriggerAt.get - tickedAt).getOrElse(0L))
    for
      _ <- store.create(task)
      r1 <- tick()
      _ = assertEquals(r1._2, 60_000L)
      _ = assertEquals(r1._1.probeFailureStreak, 1)
      _ = nowMs = r1._1.nextTriggerAt.get
      r2 <- tick()
      _ = assertEquals(r2._2, 120_000L)
      _ = assertEquals(r2._1.probeFailureStreak, 2)
      _ = assertEquals(routed.size, 0)
      _ = nowMs = r2._1.nextTriggerAt.get
      r3 <- tick()
      _ = assertEquals(r3._2, 240_000L)
      _ = assertEquals(r3._1.probeFailureStreak, 3)
      _ = assertEquals(routed.size, 1, "3rd consecutive failure injects exactly one warning")
      warnEv = routed.head._2
      _ = assertEquals(warnEv.eventType, "probe-failed")
      _ = assert(warnEv.payload.contains("探针运行失败"))
      _ = assert(warnEv.payload.contains("network down"))
      _ = assert(!warnEv.payload.contains("\n"), "plugin-event warning must be a single line")
      _ = nowMs = r3._1.nextTriggerAt.get
      r4 <- tick()
      _ = assertEquals(r4._2, 480_000L)
      _ = assertEquals(routed.size, 1, "warning fires only once per failure streak")
      _ = nowMs = r4._1.nextTriggerAt.get
      r5 <- tick()
      _ = assertEquals(r5._2, 960_000L)
      _ = nowMs = r5._1.nextTriggerAt.get
      r6 <- tick()
      _ = assertEquals(r6._2, 1_800_000L, "backoff caps at 30 minutes")
      _ = nowMs = r6._1.nextTriggerAt.get
      r7 <- tick()
      _ = assertEquals(r7._2, 1_800_000L, "cap stays at 30 minutes")
    yield ()

  test(
    "E5b scheduler: 24h unrecovered failure auto-pauses and notifies once; healthy unmet watcher keeps running past 24h"
  ):
    val base = 1_765_000_000_000L
    var nowMs = base
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val rows = ListBuffer.empty[UiMessage]
    val store = new EventTaskStore(tempRoot / "scheduler-24h")
    val runtime = new PluginEventRuntime:
      override def evaluate(
        task: EventTask,
        bot: Option[BotRecord],
        spec: EventTriggerSpec.Conditional,
        now: Long
      ): IO[ConditionOutcome] =
        IO.pure(
          if task.id == "pause-task" then ConditionOutcome(ConditionVerdict.Failed("auth expired"), None)
          else ConditionOutcome(ConditionVerdict.Unmet, Some("{\"watermark\":3,\"uidvalidity\":\"101\"}"))
        )
    val svc = new EventTaskService(
      dispatcher = null,
      store = store,
      routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
      broadcast = _ => IO.unit,
      sessionStore = fakeSessionStore(testMetas, "sess-a", rows),
      clock = () => nowMs,
      bootAtMs = base,
      bots = IO.pure(List(botA())),
      pluginEventRuntime = runtime
    )
    val failing = pluginEventTask("pause-task", base, base - 1L)
    val healthy = pluginEventTask("healthy-task", base, base - 1L).copy(id = "healthy-task")
    for
      _ <- store.create(failing)
      _ <- store.create(healthy)
      // First failure starts the 24h clock
      _ <- svc.fireDueTasks()
      afterFirst <- store.findById("pause-task").map(_.get)
      _ = assertEquals(afterFirst.probeFailureSince, Some(base))
      _ = assertEquals(routed.size, 0)
      // Advance 24h+ past the first failure: failure re-check auto-pauses and notifies once
      _ = nowMs = base + 24 * 3_600_000L + 5_000L
      _ <- svc.fireDueTasks()
      paused <- store.findById("pause-task").map(_.get)
      _ = assertEquals(paused.status, EventTaskStatus.Paused)
      _ = assert(paused.lastResultSummary.exists(_.contains("连续 24 小时探针运行失败")))
      pauseEvents = routed.filter(_._2.eventType == "auto-paused")
      _ = assertEquals(pauseEvents.size, 1, "auto-pause notifies once")
      _ = assert(pauseEvents.head._2.payload.contains("已自动暂停"))
      _ = assert(pauseEvents.head._2.payload.contains("auth expired"))
      _ = assert(!pauseEvents.head._2.payload.contains("\n"))
      // Further ticks never re-notify a paused task
      _ = nowMs = nowMs + 3_600_000L
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.count(_._2.eventType == "auto-paused"), 1)
      // Healthy unmet path must NOT pause after 24h (mail reminder stays active with no new mail)
      _ <- store.delete("pause-task")
      _ = nowMs = base + 30 * 3_600_000L
      _ <- svc.fireDueTasks()
      healthyAfter <- store.findById("healthy-task").map(_.get)
      _ = assertEquals(healthyAfter.status, EventTaskStatus.Running)
    yield ()

  // ── E5b/E5d real stdio MCP fixture end-to-end ────────────────────────────

  test(
    "E5b/E5d real stdio MCP fixture: ensure acquire + check_new_emails contract, watermark persisted across restart, no shell, send_email never called, pending card discarded"
  ):
    val pluginName = "email-e2e"
    val pluginDir = tempRoot / "plugins" / pluginName
    val serverScript =
      """#!/usr/bin/env python3
        |import sys, json, os
        |def send(obj):
        |    sys.stdout.write(json.dumps(obj) + "\n")
        |    sys.stdout.flush()
        |data_dir = os.environ.get("PLUGIN_DATA", ".")
        |log_path = os.path.join(data_dir, "mcp-calls.jsonl")
        |resp_path = os.path.join(data_dir, "response.json")
        |def log_call(tool, args):
        |    with open(log_path, "a", encoding="utf-8") as f:
        |        f.write(json.dumps({"tool": tool, "args": args}) + "\n")
        |for line in sys.stdin:
        |    line = line.strip()
        |    if not line:
        |        continue
        |    try:
        |        msg = json.loads(line)
        |    except Exception:
        |        continue
        |    if "id" not in msg or msg.get("id") is None:
        |        continue
        |    mid = msg["id"]
        |    method = msg.get("method", "")
        |    if method == "initialize":
        |        send({"id": mid, "result": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "fake-mail", "version": "1.0.0"}}})
        |    elif method == "tools/list":
        |        send({"id": mid, "result": {"tools": [
        |            {"name": "check_new_emails", "description": "check new mail uids", "inputSchema": {"type": "object", "properties": {"since_uid": {"type": "integer"}}}},
        |            {"name": "send_email", "description": "send mail", "inputSchema": {"type": "object"}}
        |        ]}})
        |    elif method == "tools/call":
        |        params = msg.get("params", {})
        |        tool = params.get("name", "")
        |        args = params.get("arguments", {})
        |        log_call(tool, args)
        |        try:
        |            with open(resp_path, "r", encoding="utf-8") as f:
        |                cfg = json.load(f)
        |        except Exception:
        |            cfg = {}
        |        if cfg.get("pending_card"):
        |            card = {"status": "pending_user_action", "cardId": "c1", "cardType": "structured_confirm", "title": "Confirm mail",
        |                    "fields": [{"key": "to", "label": "To", "type": "text", "editable": True, "required": True, "value": "a@example.com"}]}
        |            send({"id": mid, "result": {"content": [{"type": "text", "text": json.dumps(card)}], "structuredContent": card}})
        |        elif cfg.get("is_error"):
        |            send({"id": mid, "result": {"content": [{"type": "text", "text": "fixture failure"}], "isError": True}})
        |        else:
        |            payload = cfg.get("result", {"uids": [], "max_uid": 0, "uidvalidity": "v1"})
        |            send({"id": mid, "result": {"content": [{"type": "text", "text": json.dumps(payload)}]}})
        |    else:
        |        send({"id": mid, "result": {}})
        |""".stripMargin
    os.makeDir.all(pluginDir)
    os.write.over(pluginDir / "fake_mail_mcp.py", serverScript)
    writeManifest(pluginDir, pluginName, Json.arr(mailEvent("mail-arrival")))
    os.write.over(
      pluginDir / "mcp.json",
      Json
        .obj(
          "$schema" -> PluginRegistry.CanonicalMcpSchema.asJson,
          "mcpServers" -> Json.obj(
            "mail" -> Json.obj(
              "type" -> "stdio".asJson,
              "command" -> pythonCmd.asJson,
              "args" -> List("${PLUGIN_ROOT}/fake_mail_mcp.py").asJson
            )
          )
        )
        .spaces2
    )
    val pluginDataDir = tempRoot / "plugin-data" / pluginName
    os.makeDir.all(pluginDataDir)
    def setResponse(json: Json): IO[Unit] =
      IO.blocking(os.write.over(pluginDataDir / "response.json", json.noSpaces))
    def readCalls(): IO[List[Json]] =
      IO.blocking {
        val f = pluginDataDir / "mcp-calls.jsonl"
        if !os.exists(f) then Nil
        else os.read.lines(f).toList.flatMap(line => io.circe.parser.parse(line).toOption)
      }
    val bot = BotRecord(
      id = "bot-a",
      name = "Bot A",
      sessionId = "sess-a",
      createdAt = 1L,
      updatedAt = 1L,
      plugins = List(pluginName)
    )
    val base = 1_765_000_000_000L
    var nowMs = base
    val storeDir = tempRoot / "e2e-store"
    val routed = ListBuffer.empty[(String, AgentCommand.ExternalEvent)]
    val rows = ListBuffer.empty[UiMessage]
    val offendingShell = new TaskConditionEvaluator:
      def handles(condition: String): Boolean = true
      def evaluate(taskId: String, conditionState: Option[String], condition: String): IO[ConditionOutcome] =
        IO.raiseError(new RuntimeException("shell probe must never be invoked for plugin events"))
    for
      plugin <- PluginRegistry.resolve(pluginName).map(_.getOrElse(fail(s"$pluginName not resolved")))
      _ = assert(plugin.botEvents.exists(_.id == "mail-arrival"))
      store = new EventTaskStore(storeDir)
      _ <- PluginEventTaskPreset.syncForBot(bot, store, bots = List(bot), now = base)
      created <- store.listAll()
      task = created.head
      _ = assertEquals(task.name, Some(s"plugin-event:$pluginName:mail-arrival"))
      _ = assertEquals(
        task.triggerSpec.asInstanceOf[EventTriggerSpec.Conditional].probeParam,
        s"plugin-event:$pluginName:mail-arrival"
      )
      pluginMcp <- PluginMcpManager.create
      runtime = PluginEventRuntime.production(Some(pluginMcp))
      svc = new EventTaskService(
        dispatcher = null,
        store = store,
        routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
        broadcast = _ => IO.unit,
        sessionStore = fakeSessionStore(testMetas, "sess-a", rows),
        clock = () => nowMs,
        bootAtMs = base,
        conditionEvaluator = _ => offendingShell,
        bots = IO.pure(List(bot)),
        pluginEventRuntime = runtime
      )
      // Tick 1: historical uids -> baseline only, no reminder
      _ = nowMs = task.nextTriggerAt.get
      _ <- setResponse(
        Json.obj("result" -> io.circe.parser.parse(detectionJson(List(1L, 2L, 3L), 3L, 101L)).toOption.get)
      )
      _ <- svc.fireDueTasks()
      baseline <- store.findById(task.id).map(_.get)
      _ = assertEquals(routed.size, 0, "first run only builds baseline (no reminder for historical mail)")
      baselineState = PluginEventRuntime.decodeWatermarkState(
        baseline.triggerSpec.asInstanceOf[EventTriggerSpec.Conditional].conditionState
      )
      _ = assertEquals(baselineState, Right(Some(PluginEventRuntime.WatermarkState(3L, "101"))))
      // Tick 2: two new uids -> fixed one-line reminder injected; same tick dedups
      _ = nowMs = baseline.nextTriggerAt.get
      _ <- setResponse(Json.obj("result" -> io.circe.parser.parse(detectionJson(List(4L, 5L), 5L, 101L)).toOption.get))
      _ <- svc.fireDueTasks()
      _ <- svc.fireDueTasks()
      _ = assertEquals(routed.size, 1, "same tick must deliver once")
      _ = assertEquals(
        routed.head._2.payload,
        "[邮件来信提醒] 新邮件 2 封（最大编号 5），用 list_emails / read_email 查看并按需回复作者。"
      )
      _ = assertEquals(routed.head._2.correlationId, Some(s"event-task:${task.id}:5"))
      _ = assert(!routed.head._2.payload.contains("sender") && !routed.head._2.payload.contains("subject"))
      fired <- store.findById(task.id).map(_.get)
      _ = assertEquals(fired.status, EventTaskStatus.Running)
      // Simulated engine restart: fresh store + service instance, same event-tasks.json
      _ = routed.clear()
      store2 = new EventTaskStore(storeDir)
      svc2 = new EventTaskService(
        dispatcher = null,
        store = store2,
        routeToAgent = (sid, ev) => IO.delay { routed += ((sid, ev)) }.void,
        broadcast = _ => IO.unit,
        sessionStore = fakeSessionStore(testMetas, "sess-a", rows),
        clock = () => nowMs,
        bootAtMs = base,
        conditionEvaluator = _ => offendingShell,
        bots = IO.pure(List(bot)),
        pluginEventRuntime = PluginEventRuntime.production(Some(pluginMcp))
      )
      _ = nowMs = fired.nextTriggerAt.get
      _ <- svc2.fireDueTasks()
      _ = assertEquals(routed.size, 0, "restart keeps watermark; same uids are never re-reminded")
      afterRestartTick <- store2.findById(task.id).map(_.get)
      // Next new mail after restart fires with the persisted watermark passed as since_uid
      _ = nowMs = afterRestartTick.nextTriggerAt.get
      _ <- setResponse(Json.obj("result" -> io.circe.parser.parse(detectionJson(List(6L), 6L, 101L)).toOption.get))
      _ <- svc2.fireDueTasks()
      _ = assertEquals(routed.size, 1)
      _ = assertEquals(
        routed.last._2.payload,
        "[邮件来信提醒] 新邮件 1 封（最大编号 6），用 list_emails / read_email 查看并按需回复作者。"
      )
      afterSix <- store2.findById(task.id).map(_.get)
      calls <- readCalls()
      tools = calls.flatMap(_.hcursor.downField("tool").as[String].toOption)
      _ = assert(tools.nonEmpty, "detector tool must have been called over stdio MCP")
      _ = assert(tools.forall(_ == "check_new_emails"), s"only declared detector tool may be called, got $tools")
      _ = assert(!tools.contains("send_email"), "send_email must never participate in event detection")
      sinceArgs = calls.flatMap(c => c.hcursor.downField("args").downField("since_uid").as[Long].toOption)
      _ = assert(sinceArgs.contains(0L), s"first call must pass since_uid=0, got $sinceArgs")
      _ = assert(
        sinceArgs.contains(3L) && sinceArgs.contains(5L),
        s"watermark must be passed as since_uid, got $sinceArgs"
      )
      // Pending user-action card -> treated as probe failure and discarded (no injection, no card)
      _ = routed.clear()
      _ = nowMs = afterSix.nextTriggerAt.get
      _ <- setResponse(Json.obj("pending_card" -> true.asJson))
      _ <- svc2.fireDueTasks()
      _ = assertEquals(routed.size, 0, "pending card result is discarded and never injected")
      afterCard <- store2.findById(task.id).map(_.get)
      _ = assert(afterCard.lastError.exists(_.contains("pending user-action card")))
      _ = assertEquals(afterCard.probeFailureStreak, 1)
      _ <- pluginMcp.release("sess-a")
    yield ()

end PluginEventTaskSpec
