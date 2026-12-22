package nebflow.gateway

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{AgentCommand, AgentKind, AgentRecord, ActorRef}
import nebflow.agent.{BotIdentityResolver, SharedResources}
import nebflow.core.{BotStore, SessionStore}
import nebflow.core.plugin.{PluginRegistry, SessionPluginMounts}
import nebflow.llm.ModelCandidate
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization

/**
 * 斜杠命令 bot 会话加载腿（slash-plugin-load 批 2026-12-21）判据——作者令：
 * 「`/` 给 bot 加载 bot 插件、temp 加载非 bot 插件（除去 canvas 型插件）」。
 *
 * bot 会话的插件加载 = **Bot 插件配置编辑**（`BotRecord.plugins` 追加，判据与
 * `BotRoutes.validateBotPlugins` 同文：已安装、受信、仅收 bot 型）＋ 运行时同步
 * `syncBotPluginsRuntime`（retain ＋ 缺失补挂：acquire MCP ＋ 账本记账）——不走
 * 确认卡（用户在 UI 显式点名的配置动作，非 agent 自选挂载；无需 interaction hub）。
 *
 * 本 spec 钉的判据：
 *   1. available 查询每条带 `type`/`kind`（前端按会话种类过滤的数据面）且 bot 会话
 *      未 spawn 也算 sessionKnown（fresh bot 聊天的 mounted 标记如实）；
 *   2. bot 会话挂载 bot 型插件 ⇒ BotRecord.plugins 追加 ＋ 账本记账 ＋
 *      authorizedPlugins 交集腿可消费（buildBotAllowedToolSet / tailContextFor）；
 *   3. 幂等：重复点名 = already-loaded，BotStore 零重复；
 *   4. 类型不符（project 型）/ 未安装 ⇒ 400 可读原因，BotRecord 与账本零写入；
 *   5. bot meta 无 BotRecord（legacy）⇒ 落回第二层账本挂载（未 spawn ⇒ unknown session）；
 *   6. B5 扩段（B6 遗留③补钉）：forDelegate 段 tools 越界（builtin 未授予 /
 *      引擎动词不属本包）⇒ 斜杠腿同闸 400（与 validateBotPlugins 同判据单点
 *      forDelegateBindingErrors），BotRecord 与账本零写入；合法 forDelegate 照常挂载。
 *
 * 隔离口径：数据根逐用例 temp；BotStore.default 是进程内单例（val 捕获首次触达时的
 * dataRoot）——本 spec 全程经 BotStore.default 读写同一实例，与其捕获根无关地自洽；
 * afterEach `delete` 清理由本 spec 创建的 bot，会话侧走 closeSession 归零。
 */
class BotSessionPluginLoadSpec extends CatsEffectSuite:
  private val previous = PathUtil.dataRoot
  private var root: os.Path = os.pwd
  private var dataDir: os.Path = os.pwd
  private var sessionStore: SessionStore = null
  private var currentResources: SharedResources = null
  private val token = "bot-session-plugin-load-test-token"
  private val trackedSessions = scala.collection.mutable.ListBuffer.empty[String]
  private val trackedBots = scala.collection.mutable.ListBuffer.empty[String]

  /** 无需真 actor：stub 记录只为过 layer2 的 sessionLive 判据（结构闸拒绝腿不发 actor 通知）。 */
  private val stubRef = null.asInstanceOf[ActorRef[AgentCommand]]

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "bot-plugin-load-")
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

  /** bot 会话 + BotRecord（BotStore.default 读写同一实例，与捕获根无关地自洽）。 */
  private def createBotSession(): (String, nebflow.core.BotRecord) =
    val meta = sessionStore.createSession("Spec Bot", sessionKind = Some("bot")).unsafeRunSync()
    trackedSessions += meta.id
    val bot = BotStore.default.create(name = "Spec Bot", sessionId = Some(meta.id)).unsafeRunSync() match
      case Right(b) => b
      case Left(err) => fail(s"bot create failed: $err")
    trackedBots += bot.id
    sessionStore.promoteToBotSession(meta.id, bot.id, Some(bot.name)).unsafeRunSync()
    (meta.id, bot)

  private def writePlugin(
    name: String,
    pluginType: Option[String] = None,
    kind: List[String] = Nil,
    tools: List[String] = Nil,
    withSkill: Boolean = true,
    withViewer: Boolean = false,
    botExt: Option[Json] = None,
    injection: Option[Json] = None
  ): os.Path =
    val dir = dataDir / "plugins" / name
    os.makeDir.all(dir)
    val exts = scala.collection.mutable.ListBuffer.empty[(String, Json)]
    if withViewer then exts += ("org.nebflow/viewers" -> "viewers.json".asJson)
    botExt.foreach(b => exts += ("org.nebflow/bot" -> b))
    injection.foreach(i => exts += ("org.nebflow/injection" -> i))

    val base = scala.collection.mutable.ListBuffer[(String, Json)](
      "$schema" -> PluginRegistry.CanonicalSchema.asJson,
      "name" -> name.asJson,
      "version" -> "1.0.0".asJson,
      "description" -> s"Test plugin $name".asJson,
      "useWhen" -> s"When testing $name".asJson
    )
    pluginType.foreach(t => base += ("type" -> t.asJson))
    if kind.nonEmpty then base += ("kind" -> kind.asJson)
    if exts.nonEmpty then base += ("extensions" -> Json.fromFields(exts))
    os.write.over(dir / "plugin.json", Json.fromFields(base).spaces2)

    if tools.nonEmpty then
      val extDir = dir / "org.nebflow"
      os.makeDir.all(extDir)
      os.write.over(extDir / "tools.json", Json.obj("tools" -> tools.asJson).spaces2)

    if withSkill then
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

    if withViewer then
      val vDir = dir / "viewers"
      os.makeDir.all(vDir)
      os.write.over(vDir / "main.html", "<html><body>viewer</body></html>")
      os.write.over(
        dir / "viewers.json",
        Json
          .obj(
            "schema" -> 1.asJson,
            "viewers" -> List(
              Json.obj(
                "id" -> "main".asJson,
                "name" -> "main".asJson,
                "extensions" -> List(".xyz").asJson,
                "entry" -> "viewers/main.html".asJson
              )
            ).asJson
          )
          .spaces2
      )
    dir

  private def mountReq(sid: String, plugin: String): Request[IO] =
    authed(
      Request[IO](Method.POST, Uri.unsafeFromString("/api/plugins/mount"))
        .withEntity(Json.obj("session" -> sid.asJson, "plugin" -> plugin.asJson))
    )

  test("available: 每条带 type/kind；bot 会话未 spawn 也 sessionKnown=true（fresh bot 聊天的 mounted 如实）"):
    val (sid, _) = createBotSession()
    writePlugin(
      "spec-bot-pack",
      pluginType = Some("bot"),
      tools = List("WebSearch"),
      botExt = Some(Json.obj("prompt" -> "bot prompt".asJson, "capabilities" -> List("triage").asJson))
    )
    writePlugin("spec-viewer-pack", kind = List("canvas"), withSkill = false, withViewer = true)
    writePlugin("spec-plain-pack", tools = List("Curl"))

    val resp = routes
      .run(authed(Request[IO](Method.GET, Uri.unsafeFromString(s"/api/plugins/available?session=$sid"))))
      .unsafeRunSync()
    assertEquals(resp.status, Status.Ok)
    val json = resp.as[Json].unsafeRunSync()
    assertEquals(json.hcursor.downField("sessionKnown").as[Boolean], Right(true), "bot 会话未 spawn 也算已知")
    val entries = json.hcursor.downField("available").as[List[Json]].toOption.get
    val botPack = entries.find(_.hcursor.downField("name").as[String] == Right("spec-bot-pack")).get
    assertEquals(botPack.hcursor.downField("type").as[String], Right("bot"))
    assertEquals(botPack.hcursor.downField("kind").as[List[String]], Right(List("agent")))
    assertEquals(botPack.hcursor.downField("mountable").as[Boolean], Right(true))
    val viewer = entries.find(_.hcursor.downField("name").as[String] == Right("spec-viewer-pack")).get
    assertEquals(viewer.hcursor.downField("kind").as[List[String]], Right(List("canvas")), "canvas 型如实下发（过滤在前端）")

  test("bot 会话挂载 bot 型插件 ⇒ BotRecord.plugins 追加 + 账本记账 + authorizedPlugins 交集腿可消费（无卡、无 hub）"):
    val (sid, bot) = createBotSession()
    writePlugin(
      "spec-bot-pack",
      pluginType = Some("bot"),
      tools = List("WebSearch"),
      botExt = Some(Json.obj("prompt" -> "bot prompt".asJson, "capabilities" -> List("triage").asJson))
    )

    // 故意不设 interaction hub：bot 腿是配置动作，不需要确认卡。
    val resp = routes.run(mountReq(sid, "spec-bot-pack")).unsafeRunSync()
    assertEquals(resp.status, Status.Ok)
    val body = resp.as[Json].unsafeRunSync()
    assertEquals(body.hcursor.downField("status").as[String], Right("mounted"))
    assertEquals(body.hcursor.downField("scope").as[String], Right("bot"))
    assertEquals(body.hcursor.downField("botId").as[String], Right(bot.id))

    // BotRecord.plugins 已追加（Bot 插件配置编辑落点）
    val after = BotStore.default.get(bot.id).unsafeRunSync().get
    assertEquals(after.plugins, List("spec-bot-pack"))
    // 账本已记账（运行时同步腿：syncBotPluginsRuntime ⇒ ensureBotPluginsMounted）
    assertEquals(SessionPluginMounts.mounted(sid).map(_.pluginName), List("spec-bot-pack"))

    // authorizedPlugins 交集腿可消费：bot 工具面与尾部上下文都吃这份账本
    val allowed = BotIdentityResolver.buildBotAllowedToolSet(Some(sid), after.plugins.toSet)
    assert(allowed.contains("WebSearch"), "bot 型插件的工具经 authorizedPlugins 交集进 bot 工具面")
    val tail = SessionPluginMounts.tailContextFor(Some(sid), Some(after.plugins.toSet))
    val tailText = tail.flatMap(_.content.left.toOption).mkString("\n")
    assert(tailText.contains("spec-bot-pack/main"), "技能入口经 authorizedPlugins 交集进尾部上下文")

  test("幂等：重复点名 = already-loaded，BotStore 零重复、账本零重复"):
    val (sid, bot) = createBotSession()
    writePlugin("spec-bot-pack", pluginType = Some("bot"), tools = List("WebSearch"))

    val r1 = routes.run(mountReq(sid, "spec-bot-pack")).unsafeRunSync()
    assertEquals(r1.status, Status.Ok)
    assertEquals(r1.as[Json].unsafeRunSync().hcursor.downField("status").as[String], Right("mounted"))
    val r2 = routes.run(mountReq(sid, "spec-bot-pack")).unsafeRunSync()
    assertEquals(r2.status, Status.Ok)
    val b2 = r2.as[Json].unsafeRunSync()
    assertEquals(b2.hcursor.downField("status").as[String], Right("already-loaded"))
    assertEquals(b2.hcursor.downField("scope").as[String], Right("bot"))
    assertEquals(BotStore.default.get(bot.id).unsafeRunSync().get.plugins, List("spec-bot-pack"), "零重复")
    assertEquals(SessionPluginMounts.mounted(sid).map(_.pluginName), List("spec-bot-pack"), "账本零重复")

  test("类型不符（project 型）/ 未安装 ⇒ 400 可读原因，BotRecord 与账本零写入"):
    val (sid, bot) = createBotSession()
    writePlugin("spec-plain-pack", tools = List("Curl"))

    val rPlain = routes.run(mountReq(sid, "spec-plain-pack")).unsafeRunSync()
    assertEquals(rPlain.status, Status.BadRequest)
    val errPlain = rPlain.as[Json].unsafeRunSync().hcursor.downField("error").as[String].getOrElse("")
    assert(errPlain.contains("only 'bot' type plugins"), s"类型不符给可读原因：$errPlain")
    assert(errPlain.contains("spec-plain-pack"), s"原因点名插件：$errPlain")

    val rUnknown = routes.run(mountReq(sid, "does-not-exist")).unsafeRunSync()
    assertEquals(rUnknown.status, Status.BadRequest)
    val errUnknown = rUnknown.as[Json].unsafeRunSync().hcursor.downField("error").as[String].getOrElse("")
    assert(errUnknown.contains("Unknown or invalid bot plugin"), s"未安装给可读原因：$errUnknown")

    assertEquals(BotStore.default.get(bot.id).unsafeRunSync().get.plugins, Nil, "BotRecord 零写入")
    assertEquals(SessionPluginMounts.mounted(sid), Nil, "账本零写入")

  test("bot meta 无 BotRecord（legacy）⇒ 落回第二层账本挂载（未 spawn ⇒ unknown session）"):
    val meta = sessionStore.createSession("Legacy Bot", sessionKind = Some("bot")).unsafeRunSync()
    trackedSessions += meta.id
    writePlugin("spec-bot-pack", pluginType = Some("bot"), tools = List("WebSearch"))

    val resp = routes.run(mountReq(meta.id, "spec-bot-pack")).unsafeRunSync()
    assertEquals(resp.status, Status.BadRequest, "fallthrough 后 layer2 的 sessionLive 闸接管")
    val err = resp.as[Json].unsafeRunSync().hcursor.downField("error").as[String].getOrElse("")
    assert(err.contains("unknown session"), s"fallthrough 进 layer2（非 bot 腿报错文）：$err")
    assertEquals(SessionPluginMounts.mounted(meta.id), Nil, "账本零写入")

  // ── B1 两层注入结构闸（三修批② 2026-12-21）：类型 × 层级判据落进后端 guard ──

  test("B1 结构闸：非 bot 会话 + bot 型插件 ⇒ 400（agent 自选挂载面永不注入 bot 型交互插件，不再只靠前端过滤）"):
    // 标准会话（meta 无 kind）+ 注册 stub AgentRecord（过 sessionLive 判据，直抵 guard）
    val meta = sessionStore.createSession("Std Session").unsafeRunSync()
    trackedSessions += meta.id
    writePlugin("spec-bot-pack", pluginType = Some("bot"), tools = List("WebSearch"))
    currentResources.agentRegistry
      .update(_ + (meta.id -> AgentRecord(meta.id, stubRef, AgentKind.Root, rootSessionId = meta.id)))
      .unsafeRunSync()

    val resp = routes.run(mountReq(meta.id, "spec-bot-pack")).unsafeRunSync()
    assertEquals(resp.status, Status.BadRequest)
    val err = resp.as[Json].unsafeRunSync().hcursor.downField("error").as[String].getOrElse("")
    assert(err.contains("bot-type plugin"), s"拒绝原因点名 bot 型：$err")
    assert(err.contains("configuration"), s"拒绝原因指向 Bot 配置腿（挂载腿专属）：$err")
    assertEquals(SessionPluginMounts.mounted(meta.id), Nil, "账本零写入")
    val botCheck = BotStore.default.findBySessionId(meta.id).unsafeRunSync()
    assertEquals(botCheck, None, "非 bot 会话不产生 Bot 配置写入")

  test("B1 结构闸：bot 会话 legacy 兜底腿（meta=bot、无 BotRecord、已 spawn）——bot 型与非 bot 型都拒、错误可读"):
    val meta = sessionStore.createSession("Legacy Spawned Bot", sessionKind = Some("bot")).unsafeRunSync()
    trackedSessions += meta.id
    writePlugin("spec-bot-pack", pluginType = Some("bot"), tools = List("WebSearch"))
    writePlugin("spec-plain-pack", tools = List("Curl"))
    currentResources.agentRegistry
      .update(_ + (meta.id -> AgentRecord(meta.id, stubRef, AgentKind.Root, rootSessionId = meta.id)))
      .unsafeRunSync()

    // 非 bot 型 × Bot 会话 ⇒ 结构闸拒（原本会经 legacy 兜底静默挂上——现在显式拒绝）
    val rPlain = routes.run(mountReq(meta.id, "spec-plain-pack")).unsafeRunSync()
    assertEquals(rPlain.status, Status.BadRequest)
    val errPlain = rPlain.as[Json].unsafeRunSync().hcursor.downField("error").as[String].getOrElse("")
    assert(
      errPlain.contains("non-bot plugins cannot be mounted on a Bot session"),
      s"拒绝原因点名 Bot 会话：$errPlain"
    )
    // bot 型 × layer2 面同样拒（挂载腿 = Bot 配置专属，不因 legacy 兜底放行）
    val rBot = routes.run(mountReq(meta.id, "spec-bot-pack")).unsafeRunSync()
    assertEquals(rBot.status, Status.BadRequest)
    val errBot = rBot.as[Json].unsafeRunSync().hcursor.downField("error").as[String].getOrElse("")
    assert(errBot.contains("bot-type plugin"), s"拒绝原因点名 bot 型（配置腿专属）：$errBot")

    assertEquals(SessionPluginMounts.mounted(meta.id), Nil, "两笔拒绝都账本零写入")

  // ── B5 两层注入·forDelegate 段越界绑定校验（B6 遗留③补钉：斜杠腿同闸）──

  test("B5 forDelegate 越界：斜杠腿加载 forDelegate.tools 越界的 bot 型插件 ⇒ 400（BotRecord 与账本零写入）"):
    val (sid, bot) = createBotSession()
    writePlugin(
      "spec-bot-pack",
      pluginType = Some("bot"),
      tools = List("WebSearch"),
      injection = Some(
        Json.obj("forDelegate" -> Json.obj("prompt" -> "delegate 段".asJson, "tools" -> List("Curl").asJson))
      )
    )

    val resp = routes.run(mountReq(sid, "spec-bot-pack")).unsafeRunSync()
    assertEquals(resp.status, Status.BadRequest)
    val err = resp.as[Json].unsafeRunSync().hcursor.downField("error").as[String].getOrElse("")
    assert(err.contains("forDelegate.tools"), s"错误点名 forDelegate 段：$err")
    assert(err.contains("Curl"), s"错误点名越界工具：$err")
    assert(err.contains("out-of-scope"), s"错误点名越界判据：$err")
    assertEquals(BotStore.default.get(bot.id).unsafeRunSync().get.plugins, Nil, "BotRecord 零写入")
    assertEquals(SessionPluginMounts.mounted(sid), Nil, "账本零写入")

  test("B5 forDelegate 越界：越界引擎动词（desktop_click 不属本包）⇒ 斜杠腿 400"):
    val (sid, bot) = createBotSession()
    writePlugin(
      "spec-bot-pack",
      pluginType = Some("bot"),
      tools = List("WebSearch"),
      injection = Some(Json.obj("forDelegate" -> Json.obj("tools" -> List("desktop_click").asJson)))
    )

    val resp = routes.run(mountReq(sid, "spec-bot-pack")).unsafeRunSync()
    assertEquals(resp.status, Status.BadRequest)
    val err = resp.as[Json].unsafeRunSync().hcursor.downField("error").as[String].getOrElse("")
    assert(err.contains("desktop_click"), s"错误点名越界引擎动词：$err")
    assertEquals(BotStore.default.get(bot.id).unsafeRunSync().get.plugins, Nil, "BotRecord 零写入")
    assertEquals(SessionPluginMounts.mounted(sid), Nil, "账本零写入")

  test("B5 forDelegate 合法：forDelegate.tools = 已授予 builtin ⇒ 斜杠腿照常挂载"):
    val (sid, bot) = createBotSession()
    writePlugin(
      "spec-bot-pack",
      pluginType = Some("bot"),
      tools = List("WebSearch"),
      injection = Some(
        Json.obj(
          "forDelegate" -> Json.obj("prompt" -> "delegate 沟通要求".asJson, "tools" -> List("WebSearch").asJson)
        )
      )
    )

    val resp = routes.run(mountReq(sid, "spec-bot-pack")).unsafeRunSync()
    assertEquals(resp.status, Status.Ok)
    assertEquals(BotStore.default.get(bot.id).unsafeRunSync().get.plugins, List("spec-bot-pack"), "BotRecord 已追加")
