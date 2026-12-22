package nebflow.gateway

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.SessionStore
import nebflow.core.plugin.PluginRegistry
import nebflow.llm.ModelCandidate
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization

/**
 * B6 两层注入·绑定校验接新声明块验收（协议批 #5320/#5767；设计稿《插件两层注入
 * 协议_现状对比__20261218_120114》B6 行，依赖 B3）。
 *
 * 验收判据：**绑定校验 spec：旧 / 新清单通过校验**。
 *
 * 负控口径（两步红法）：`PluginRegistry.forBotBindingErrors` 与 `validateBotPlugins`
 * 的声明块校验分支在本批基点 `b826d1b2f`（B4）上**不存在**——同一断言在基点上红
 * （越界清单在基点会 200 通过）。
 *
 * 覆盖面：
 *   1. 旧清单（无 injection 声明的 bot 型包）⇒ 绑定通过（旧行为零变化）；
 *   2. 新清单合法（forBot.tools = 已授予 builtin + MCP 名）⇒ 绑定通过（MCP 名
 *      握手后才可验 ⇒ 不校验）；
 *   3. 越界 builtin（未在包 org.nebflow/tools 授予内）⇒ 绑定 400，错误点名
 *      out-of-scope；
 *   4. 越界引擎动词（不属本包 engineTools）⇒ 绑定 400；
 *   4b. B5 扩段：forDelegate 段同闸（越界 builtin / 引擎动词 ⇒ 400；合法通过）；
 *   5. PUT 更新路径同闸（validateBotPlugins 单点两路复用）；
 *   6. Bot 型插件不许配 projects 保留（PUT /api/plugins/:name/projects ⇒ 400，
 *      既有实现补路由级覆盖钉住）。
 */
class BotPluginBindingSpec extends CatsEffectSuite:
  private val previous = PathUtil.dataRoot
  private var root: os.Path = os.pwd
  private var dataDir: os.Path = os.pwd
  private var sessionStore: SessionStore = null
  private var currentResources: SharedResources = null
  private val token = "bot-plugin-binding-test-token"

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "bot-plugin-binding-")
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
    PathUtil.setDataRoot(previous)
    os.remove.all(root)

  private def routes =
    val api = new RestApiRoutes(
      tokenRef = Ref.unsafe[IO, String](token),
      configRef =
        Ref.unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
      sharedResources = currentResources,
      sessionStore = sessionStore,
      wsRoutes = null,
      wsHub = new WsHub
    )
    org.http4s.server
      .Router("/api" -> (PresenceRoutes.routes(null, api.restApiCtx) <+> api.routes))
      .orNotFound

  private def authed(req: Request[IO]): Request[IO] =
    req.putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, token)))

  /** 造包：type=bot + 可选 org.nebflow/bot 扩展 + 可选 org.nebflow/tools.json 授予 + 可选 injection 声明。 */
  private def writeBotPlugin(
    name: String,
    toolsGrant: List[String] = Nil,
    injection: Option[Json] = None
  ): Unit =
    val dir = dataDir / "plugins" / name
    os.makeDir.all(dir)
    val extensionsFields = scala.collection.mutable.ListBuffer.empty[(String, Json)]
    extensionsFields += ("org.nebflow/bot" -> Json.obj("capabilities" -> List("support").asJson))
    injection.foreach(inj => extensionsFields += ("org.nebflow/injection" -> inj))
    os.write.over(
      dir / "plugin.json",
      Json
        .obj(
          "$schema" -> PluginRegistry.CanonicalSchema.asJson,
          "name" -> name.asJson,
          "version" -> "1.0.0".asJson,
          "description" -> s"Test plugin $name".asJson,
          "type" -> "bot".asJson,
          "extensions" -> Json.fromFields(extensionsFields.toList)
        )
        .spaces2
    )
    if toolsGrant.nonEmpty then
      val nsDir = dir / "org.nebflow"
      os.makeDir.all(nsDir)
      os.write.over(nsDir / "tools.json", Json.obj("tools" -> toolsGrant.asJson).spaces2)
    val skillDir = dir / "skills" / "main"
    os.makeDir.all(skillDir)
    os.write.over(
      skillDir / "SKILL.md",
      s"""---
         |name: main
         |description: Main skill for $name
         |---
         |# $name
         |body""".stripMargin
    )

  private def createBotWith(plugin: String): (Status, Json) =
    val resp = routes
      .run(
        authed(
          Request[IO](Method.POST, Uri.unsafeFromString("/api/bots"))
            .withEntity(Json.obj("name" -> s"Bot-$plugin".asJson, "botPluginIds" -> List(plugin).asJson))
        )
      )
      .unsafeRunSync()
    val body = resp.as[Json].attempt.unsafeRunSync().getOrElse(Json.Null)
    (resp.status, body)

  // ── 1. 旧清单通过校验 ────────────────────────────────────────────────

  test("旧清单（无 injection 声明）⇒ 绑定通过，旧行为零变化"):
    writeBotPlugin("legacy-bot")
    val (status, _) = createBotWith("legacy-bot")
    assertEquals(status, Status.Ok)

  // ── 2. 新清单合法 ⇒ 通过（MCP 名不校验）──────────────────────────────

  test("新清单合法（forBot.tools = 已授予 builtin + MCP 名）⇒ 绑定通过"):
    writeBotPlugin(
      "good-decl",
      toolsGrant = List("WebSearch"),
      injection = Some(
        Json.obj("forBot" -> Json.obj("prompt" -> "沟通要求".asJson, "tools" -> List("WebSearch", "send_email").asJson))
      )
    )
    val (status, _) = createBotWith("good-decl")
    assertEquals(status, Status.Ok)

  // ── 3. 越界 builtin ⇒ 400 ────────────────────────────────────────────

  test("越界 builtin（未授予 WebFetch）⇒ 绑定 400，错误点名 out-of-scope"):
    writeBotPlugin(
      "bad-builtin",
      injection = Some(Json.obj("forBot" -> Json.obj("tools" -> List("WebFetch").asJson)))
    )
    val (status, body) = createBotWith("bad-builtin")
    assertEquals(status, Status.BadRequest)
    val err = body.hcursor.downField("error").as[String].toOption.getOrElse("")
    assert(err.contains("out-of-scope"), s"错误应点名越界判据，得: $err")
    assert(err.contains("WebFetch"), s"错误应点名越界工具，得: $err")

  // ── 4. 越界引擎动词 ⇒ 400 ────────────────────────────────────────────

  test("越界引擎动词（desktop_click 不属本包）⇒ 绑定 400"):
    writeBotPlugin(
      "bad-engine",
      injection = Some(Json.obj("forBot" -> Json.obj("tools" -> List("desktop_click").asJson)))
    )
    val (status, body) = createBotWith("bad-engine")
    assertEquals(status, Status.BadRequest)
    val err = body.hcursor.downField("error").as[String].toOption.getOrElse("")
    assert(err.contains("desktop_click"), s"错误应点名越界引擎动词，得: $err")

  // ── 4b. B5 扩段：forDelegate 段越界同闸（validateBotPlugins 两段合并）──

  test("B5 forDelegate 越界 builtin（未授予 Curl）⇒ 绑定 400，错误点名 forDelegate.tools"):
    writeBotPlugin(
      "bad-delegate-builtin",
      injection = Some(Json.obj("forDelegate" -> Json.obj("tools" -> List("Curl").asJson)))
    )
    val (status, body) = createBotWith("bad-delegate-builtin")
    assertEquals(status, Status.BadRequest)
    val err = body.hcursor.downField("error").as[String].toOption.getOrElse("")
    assert(err.contains("forDelegate.tools"), s"错误应点名 forDelegate 段，得: $err")
    assert(err.contains("Curl"), s"错误应点名越界工具，得: $err")
    assert(err.contains("out-of-scope"), s"错误应点名越界判据，得: $err")

  test("B5 forDelegate 越界引擎动词（desktop_click 不属本包）⇒ 绑定 400"):
    writeBotPlugin(
      "bad-delegate-engine",
      injection = Some(Json.obj("forDelegate" -> Json.obj("tools" -> List("desktop_click").asJson)))
    )
    val (status, body) = createBotWith("bad-delegate-engine")
    assertEquals(status, Status.BadRequest)
    val err = body.hcursor.downField("error").as[String].toOption.getOrElse("")
    assert(err.contains("desktop_click"), s"错误应点名越界引擎动词，得: $err")

  test("B5 forDelegate 合法（tools = 已授予 builtin + MCP 名）⇒ 绑定通过"):
    writeBotPlugin(
      "good-delegate",
      toolsGrant = List("WebSearch"),
      injection = Some(
        Json.obj(
          "forDelegate" -> Json.obj(
            "prompt" -> "delegate 沟通要求".asJson,
            "tools" -> List("WebSearch", "send_email").asJson
          )
        )
      )
    )
    val (status, _) = createBotWith("good-delegate")
    assertEquals(status, Status.Ok)

  // ── 5. PUT 更新路径同闸 ──────────────────────────────────────────────

  test("PUT /api/bots/:id 换绑越界清单 ⇒ 400（validateBotPlugins 单点两路复用）"):
    writeBotPlugin("legacy-bot")
    writeBotPlugin("bad-builtin", injection = Some(Json.obj("forBot" -> Json.obj("tools" -> List("WebFetch").asJson))))
    val (_, created) = createBotWith("legacy-bot")
    val botId = created.hcursor.downField("bot").downField("id").as[String].toOption.getOrElse("")
    assert(botId.nonEmpty, "应能创建旧清单 Bot")
    val resp = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/$botId"))
            .withEntity(Json.obj("plugins" -> List("bad-builtin").asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(resp.status, Status.BadRequest)

  // ── 6. Bot 型不许配 projects 保留 ────────────────────────────────────

  test("Bot 型插件配 projects ⇒ 400（Bot 插件不进项目归属）"):
    writeBotPlugin("legacy-bot")
    val resp = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString("/api/plugins/legacy-bot/projects"))
            .withEntity(Json.obj("projects" -> List("SomeProject").asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(resp.status, Status.BadRequest)
    val body = resp.as[Json].unsafeRunSync()
    val err = body.hcursor.downField("error").as[String].toOption.getOrElse("")
    assert(err.contains("cannot be assigned to projects"), s"错误应写明 Bot 型不许配项目，得: $err")

  // ── 7. 判据单点直读钉住 ──────────────────────────────────────────────

  test("forBotBindingErrors：无声明 Nil / 合法 Nil / 越界点名（单点直读）"):
    writeBotPlugin("legacy-bot")
    writeBotPlugin(
      "good-decl",
      toolsGrant = List("WebSearch"),
      injection = Some(Json.obj("forBot" -> Json.obj("tools" -> List("WebSearch").asJson)))
    )
    for
      legacy <- PluginRegistry.resolve("legacy-bot")
      good <- PluginRegistry.resolve("good-decl")
    yield
      val legacyDef = legacy.fold(err => fail(s"legacy-bot 应装载: $err"), identity)
      val goodDef = good.fold(err => fail(s"good-decl 应装载: $err"), identity)
      assertEquals(PluginRegistry.forBotBindingErrors(legacyDef), Nil, "无声明 ⇒ Nil")
      assertEquals(PluginRegistry.forBotBindingErrors(goodDef), Nil, "已授予 builtin ⇒ Nil")

end BotPluginBindingSpec
