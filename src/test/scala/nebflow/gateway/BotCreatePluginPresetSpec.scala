package nebflow.gateway

import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.eventtask.{EventTaskKind, EventTaskStore}
import nebflow.core.plugin.{PluginRegistry, SessionPluginMounts}
import nebflow.core.{BotStore, SessionStore}
import nebflow.llm.ModelCandidate
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization

/**
 * 三修批①（canary 观察① 2026-12-21）：POST /api/bots **创建即带** bot 插件 ⇒ 立即走
 * 与 PUT「插件列表变化」等同的「挂载 + 预置事件任务」腿（共用
 * `BotRoutes.syncBotPluginsAndPresetEvents`）——不再要求二次保存才出现任务/挂载。
 *
 * 钉住的判据：
 *   1. 创建即带 bot 型插件 ⇒ BotRecord.plugins 持久化（既有）＋ 账本立即记账
 *      （`syncBotPluginsRuntime`：retain ＋ 缺失补挂，PUT 同款）；
 *   2. 插件声明的 `events` 立即预置为 Bot 作用域事件任务（E5c 判据：任务名
 *      `plugin-event:<plugin>:<eventId>`、Conditional、botId 归属），创建回执时点
 *      `event-tasks` 已落盘（canary 实测旧行为两次检查均为空）；
 *   3. 不带插件创建 ⇒ 零挂载零预置（幂等腿不空转）；
 *   4. 类型不符（project 型）创建照旧 400（`validateBotPlugins` 判据不变）。
 *
 * 隔离口径：数据根逐用例 temp；BotStore.default 是进程内单例（与捕获根无关地自洽，
 * 同 [[BotSessionPluginLoadSpec]]）；afterEach 清理账本与 bot。
 */
class BotCreatePluginPresetSpec extends CatsEffectSuite:
  private val previous = PathUtil.dataRoot
  private var root: os.Path = os.pwd
  private var dataDir: os.Path = os.pwd
  private var sessionStore: SessionStore = null
  private var currentResources: SharedResources = null
  private val token = "bot-create-preset-test-token"
  private val trackedSessions = scala.collection.mutable.ListBuffer.empty[String]
  private val trackedBots = scala.collection.mutable.ListBuffer.empty[String]

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "bot-create-preset-")
    dataDir = root / "data"
    PathUtil.setDataRoot(dataDir)
    sessionStore = new SessionStore(dataDir / "sessions", dataDir / "tasks")
    sessionStore.load.unsafeRunSync()
    currentResources = SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = sessionStore,
      projectRoot = root,
      thinkingConfigRef = null,
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100000,
      agentLibrary = null,
      taskStore = null,
      historyArchiver = null,
      fileLockManager = null,
      sessionModelOverrides = Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = Ref.unsafe[IO, Boolean](false)
    )

  override def afterEach(context: AfterEach): Unit =
    trackedSessions.foreach { sid =>
      SessionPluginMounts.closeSession(sid)
      try currentResources.pluginMcp.release(sid).unsafeRunSync()
      catch case _: Throwable => ()
    }
    trackedSessions.clear()
    trackedBots.foreach { bid =>
      try BotStore.default.delete(bid).unsafeRunSync()
      catch case _: Throwable => ()
    }
    trackedBots.clear()
    PathUtil.setDataRoot(previous)
    os.remove.all(root)

  private def routes = org.http4s.server
    .Router(
      "/api" -> new RestApiRoutes(
        tokenRef = Ref.unsafe[IO, String](token),
        configRef =
          Ref.unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
        sharedResources = currentResources,
        sessionStore = sessionStore,
        wsRoutes = null,
        wsHub = new WsHub
      ).routes
    )
    .orNotFound

  private def authed(req: Request[IO]): Request[IO] =
    req.putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, token)))

  private def createBot(body: Json): Response[IO] =
    routes
      .run(
        authed(
          Request[IO](Method.POST, Uri.unsafeFromString("/api/bots")).withEntity(body)
        )
      )
      .unsafeRunSync()

  /** bot 型插件 + 一条 events 声明（无 mcp.json ⇒ acquire 零子进程，账本记账即可断言）。 */
  private def writeBotPluginWithEvent(name: String, eventId: String, detectorTool: String): Unit =
    val dir = dataDir / "plugins" / name
    os.makeDir.all(dir)
    val manifest = Json.obj(
      "$schema" -> PluginRegistry.CanonicalSchema.asJson,
      "name" -> name.asJson,
      "version" -> "1.0.0".asJson,
      "description" -> s"Test plugin $name".asJson,
      "useWhen" -> s"When testing $name".asJson,
      "type" -> "bot".asJson,
      "extensions" -> Json.obj(
        "org.nebflow/bot" -> Json.obj(
          "prompt" -> "bot prompt".asJson,
          "events" -> List(
            Json.obj(
              "id" -> eventId.asJson,
              "detector" -> Json.obj("tool" -> detectorTool.asJson),
              "minIntervalSec" -> 60.asJson,
              "taskTemplate" -> Json.obj("title" -> s"$name event".asJson, "content" -> "check mailbox".asJson)
            )
          ).asJson
        )
      )
    )
    os.write.over(dir / "plugin.json", manifest.spaces2)

  /** project 型插件（类型不符的负控；带 skills 保证能过装载闸进注册表）。 */
  private def writeProjectPlugin(name: String): Unit =
    val dir = dataDir / "plugins" / name
    os.makeDir.all(dir)
    os.write.over(
      dir / "plugin.json",
      Json
        .obj(
          "$schema" -> PluginRegistry.CanonicalSchema.asJson,
          "name" -> name.asJson,
          "version" -> "1.0.0".asJson,
          "description" -> s"Test plugin $name".asJson,
          "useWhen" -> s"When testing $name".asJson
        )
        .spaces2
    )
    val skillDir = dir / "skills" / "main"
    os.makeDir.all(skillDir)
    os.write.over(
      skillDir / "SKILL.md",
      s"""---
         |name: main
         |description: Main skill for $name
         |---
         |# $name
         |Skill instructions for $name.
         |""".stripMargin
    )

  test("创建即带插件 ⇒ 立即挂载（账本记账）＋ 立即预置事件任务（event-tasks 落盘，零二次保存）"):
    writeBotPluginWithEvent("spec-mail-bot", "mail-arrival", "check_new_emails")
    val resp = createBot(Json.obj("name" -> "PresetBot".asJson, "plugins" -> List("spec-mail-bot").asJson))
    assertEquals(resp.status, Status.Ok)
    val body = resp.as[Json].unsafeRunSync()
    val botId = body.hcursor.downField("bot").downField("id").as[String].toOption.get
    val sessionId = body.hcursor.downField("bot").downField("sessionId").as[String].toOption.get
    trackedBots += botId
    trackedSessions += sessionId

    // ① BotRecord.plugins 持久化（既有判据不回退）
    assertEquals(
      body.hcursor.downField("bot").downField("plugins").as[List[String]].toOption.get,
      List("spec-mail-bot")
    )
    // ② 挂载腿：账本立即记账（PUT 列表变化同款 syncBotPluginsRuntime）
    assertEquals(
      SessionPluginMounts.mounted(sessionId).map(_.pluginName),
      List("spec-mail-bot"),
      "创建即挂载（canary 旧行为：创建后挂载缺失）"
    )
    // ③ 预置腿：事件任务创建回执时点已落盘（E5c 任务名判据 + Bot 归属）
    val tasks = EventTaskStore().listAll().unsafeRunSync()
    val preset = tasks.find(_.name.contains(s"plugin-event:spec-mail-bot:mail-arrival"))
    assert(preset.isDefined, s"事件任务必须创建即预置，实际任务名：${tasks.map(_.name)}")
    assertEquals(preset.get.kind, EventTaskKind.Conditional)
    assertEquals(preset.get.botId, Some(botId), s"任务归属该 Bot")
    assertEquals(preset.get.targetSessionId, sessionId, "target = Bot 自己的会话")

  test("创建不带插件 ⇒ 零挂载零预置（共用腿不空转）；类型不符（project 型）照旧 400"):
    writeProjectPlugin("spec-plain-pack")
    writeBotPluginWithEvent("spec-mail-bot-2", "mail-arrival", "check_new_emails")

    // 不带插件：既无挂载也无预置
    val bare = createBot(Json.obj("name" -> "BareBot".asJson))
    assertEquals(bare.status, Status.Ok)
    val bareBot = bare.as[Json].unsafeRunSync()
    val bareId = bareBot.hcursor.downField("bot").downField("id").as[String].toOption.get
    val bareSid = bareBot.hcursor.downField("bot").downField("sessionId").as[String].toOption.get
    trackedBots += bareId
    trackedSessions += bareSid
    assertEquals(SessionPluginMounts.mounted(bareSid), Nil, "无插件 ⇒ 无挂载")
    val bareTasks = EventTaskStore().listAll().unsafeRunSync()
    assert(
      !bareTasks.exists(t => t.botId.contains(bareId)),
      "无插件 ⇒ 无预置任务"
    )

    // project 型插件：创建面照旧 400（validateBotPlugins 判据不变）
    val mismatch = createBot(Json.obj("name" -> "BadBot".asJson, "plugins" -> List("spec-plain-pack").asJson))
    assertEquals(mismatch.status, Status.BadRequest)
    val err = mismatch.as[Json].unsafeRunSync().hcursor.downField("error").as[String].getOrElse("")
    assert(err.contains("only 'bot' type plugins"), s"类型不符给可读原因：$err")

    // 同根下 bot 型插件照常可建（判据只是类型闸，不误伤）
    val ok = createBot(Json.obj("name" -> "GoodBot".asJson, "plugins" -> List("spec-mail-bot-2").asJson))
    assertEquals(ok.status, Status.Ok)
    val goodBot = ok.as[Json].unsafeRunSync()
    val goodId = goodBot.hcursor.downField("bot").downField("id").as[String].toOption.get
    val goodSid = goodBot.hcursor.downField("bot").downField("sessionId").as[String].toOption.get
    trackedBots += goodId
    trackedSessions += goodSid
    assertEquals(SessionPluginMounts.mounted(goodSid).map(_.pluginName), List("spec-mail-bot-2"))

end BotCreatePluginPresetSpec
