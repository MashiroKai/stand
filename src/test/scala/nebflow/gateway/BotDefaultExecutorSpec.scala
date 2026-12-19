package nebflow.gateway

import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.{BotRecord, BotStore, SessionStore}
import nebflow.core.tools.{DelegateTool, ToolContext}
import nebflow.llm.ProviderRegistry
import nebflow.shared.*
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization
import sttp.capabilities.fs2.Fs2Streams
import sttp.client4.StreamBackend

import scala.concurrent.duration.*

/**
 * #5146：Bot 默认执行器配置（Bot.defaultExecutor）。
 *
 * 钉死四件：
 *   ① POST / PUT / PUT profile 三个写入面接受可用执行器（内置 stand，历史别名 nebflow 归一）；
 *   ② 未知 / 不可用（adapter-pending = hermes）⇒ 400 且 Bot 记录不变；
 *   ③ 字段缺席 = 不动存量；null = 清空（跟随全局默认 executor.default）；
 *   ④ DelegateTool 的 Bot 默认执行器解析：按会话（含子智能体回落 rootSessionId）取 Bot 记录。
 */
class BotDefaultExecutorSpec extends CatsEffectSuite:

  override val munitIOTimeout = 60.seconds

  private val NullBackend = null.asInstanceOf[StreamBackend[IO, Fs2Streams[IO]]]
  private val authTok = "bot-executor-test-token"

  private val previousRoot = PathUtil.dataRoot
  private var root: os.Path = os.pwd
  private var sessionStore: SessionStore = null
  private var resources: SharedResources = null
  private var configRef: Ref[IO, NebflowServiceConfig] = null

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "bot-default-executor-")
    val dataDir = root / "data"
    PathUtil.setDataRoot(dataDir)
    sessionStore = new SessionStore(dataDir / "sessions", dataDir / "tasks")
    sessionStore.load.unsafeRunSync()
    configRef =
      Ref.unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty)))
    resources = SharedResources(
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
      sessionModelOverrides = Ref.unsafe[IO, Map[String, nebflow.llm.ModelCandidate]](Map.empty),
      providerRegistry = new ProviderRegistry(configRef, NullBackend),
      healthMonitor = null,
      actorSystem = null,
      agentRegistry = Ref.unsafe[IO, Map[String, nebflow.actor.AgentRecord]](Map.empty),
      voiceMutedRef = Ref.unsafe[IO, Boolean](false)
    )

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(previousRoot)
    os.remove.all(root)

  private def routes = org.http4s.server
    .Router(
      "/api" -> new RestApiRoutes(
        tokenRef = Ref.of[IO, String](authTok).unsafeRunSync(),
        configRef = configRef,
        sharedResources = resources,
        sessionStore = sessionStore,
        wsRoutes = null,
        wsHub = new WsHub
      ).routes
    )
    .orNotFound

  private def authed(req: Request[IO]): Request[IO] =
    req.putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, authTok)))

  private def postBot(body: Json): IO[Response[IO]] =
    routes.run(authed(Request[IO](Method.POST, Uri.unsafeFromString("/api/bots")).withEntity(body)))

  private def putBot(botId: String, body: Json): IO[Response[IO]] =
    routes.run(authed(Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/$botId")).withEntity(body)))

  private def putProfile(botId: String, body: Json): IO[Response[IO]] =
    routes.run(authed(Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/$botId/profile")).withEntity(body)))

  private def newBot(name: String): IO[BotRecord] =
    BotStore.default.create(name = name).map(_.toOption.get)

  test(
    "PUT /api/bots/:id defaultExecutor: valid accepted (canonicalized), unknown/unavailable rejected, absent keeps, null clears"
  ) {
    val store = BotStore.default
    for
      bot <- newBot("ExecBot")
      valid <- putBot(bot.id, Json.obj("defaultExecutor" -> "stand".asJson))
      validBody <- valid.as[Json]
      legacyAlias <- putBot(bot.id, Json.obj("defaultExecutor" -> "nebflow".asJson))
      legacyBody <- legacyAlias.as[Json]
      persistedAfterAlias <- store.get(bot.id)
      unknown <- putBot(bot.id, Json.obj("defaultExecutor" -> "no-such-executor".asJson))
      unknownBody <- unknown.as[Json]
      pending <- putBot(bot.id, Json.obj("defaultExecutor" -> "hermes".asJson))
      pendingBody <- pending.as[Json]
      afterReject <- store.get(bot.id)
      renamed <- putBot(bot.id, Json.obj("name" -> "ExecBotRenamed".asJson))
      afterRename <- store.get(bot.id)
      cleared <- putBot(bot.id, Json.obj("defaultExecutor" -> Json.Null))
      clearedBody <- cleared.as[Json]
      afterClear <- store.get(bot.id)
    yield
      assertEquals(valid.status, Status.Ok)
      assertEquals(validBody.hcursor.downField("bot").downField("defaultExecutor").as[String].toOption, Some("stand"))
      assertEquals(legacyAlias.status, Status.Ok)
      assertEquals(legacyBody.hcursor.downField("bot").downField("defaultExecutor").as[String].toOption, Some("stand"))
      assertEquals(persistedAfterAlias.flatMap(_.defaultExecutor), Some("stand"))

      assertEquals(unknown.status, Status.BadRequest)
      assert(unknownBody.hcursor.downField("error").as[String].toOption.exists(_.contains("Unknown executor")))
      assertEquals(pending.status, Status.BadRequest)
      assert(pendingBody.hcursor.downField("error").as[String].toOption.exists(_.contains("adapter pending")))
      assertEquals(
        afterReject.flatMap(_.defaultExecutor),
        Some("stand"),
        "rejected writes must not change the stored value"
      )

      assertEquals(renamed.status, Status.Ok)
      assertEquals(afterRename.map(_.name), Some("ExecBotRenamed"))
      assertEquals(afterRename.flatMap(_.defaultExecutor), Some("stand"), "absent field leaves stored value untouched")

      assertEquals(cleared.status, Status.Ok)
      assertEquals(clearedBody.hcursor.downField("bot").downField("defaultExecutor").as[String].toOption, None)
      assertEquals(afterClear.flatMap(_.defaultExecutor), None)
  }

  test("POST /api/bots validates defaultExecutor (invalid ⇒ 400, valid ⇒ persisted)") {
    val store = BotStore.default
    for
      bad <- postBot(Json.obj("name" -> "BadExecBot".asJson, "defaultExecutor" -> "no-such-executor".asJson))
      badBody <- bad.as[Json]
      afterBad <- store.list
      ok <- postBot(Json.obj("name" -> "GoodExecBot".asJson, "defaultExecutor" -> "stand".asJson))
      okBody <- ok.as[Json]
      createdId = okBody.hcursor.downField("bot").downField("id").as[String].toOption.getOrElse("")
      persisted <- store.get(createdId)
    yield
      assertEquals(bad.status, Status.BadRequest)
      assert(badBody.hcursor.downField("error").as[String].toOption.exists(_.contains("Unknown executor")))
      assertEquals(afterBad.map(_.name), Nil)
      assertEquals(ok.status, Status.Ok)
      assertEquals(okBody.hcursor.downField("bot").downField("defaultExecutor").as[String].toOption, Some("stand"))
      assertEquals(persisted.flatMap(_.defaultExecutor), Some("stand"))
  }

  test("PUT /api/bots/:id/profile validates and persists defaultExecutor") {
    val store = BotStore.default
    for
      bot <- newBot("ProfileExecBot")
      bad <- putProfile(bot.id, Json.obj("name" -> "ProfileExecBot".asJson, "defaultExecutor" -> "hermes".asJson))
      badBody <- bad.as[Json]
      afterBad <- store.get(bot.id)
      ok <- putProfile(bot.id, Json.obj("name" -> "ProfileExecBot".asJson, "defaultExecutor" -> "stand".asJson))
      okBody <- ok.as[Json]
      afterOk <- store.get(bot.id)
      cleared <- putProfile(bot.id, Json.obj("name" -> "ProfileExecBot".asJson, "defaultExecutor" -> Json.Null))
      afterClear <- store.get(bot.id)
    yield
      assertEquals(bad.status, Status.BadRequest)
      assert(badBody.hcursor.downField("error").as[String].toOption.exists(_.contains("adapter pending")))
      assertEquals(afterBad.flatMap(_.defaultExecutor), None)
      assertEquals(ok.status, Status.Ok)
      assertEquals(okBody.hcursor.downField("bot").downField("defaultExecutor").as[String].toOption, Some("stand"))
      assertEquals(afterOk.flatMap(_.defaultExecutor), Some("stand"))
      assertEquals(cleared.status, Status.Ok)
      assertEquals(afterClear.flatMap(_.defaultExecutor), None)
  }

  test(
    "DelegateTool.resolveBotDefaultExecutor: bot session default, subagent falls back to rootSessionId, unknown ⇒ None"
  ) {
    val store = BotStore.default
    for
      bot <- newBot("DispatchBot")
      updated <- store.update(bot.id, defaultExecutor = Some(Some("stand"))).map(_.toOption.get)
      bySession <- DelegateTool.resolveBotDefaultExecutor(
        ToolContext(projectRoot = root.toString, sessionId = Some(updated.sessionId))
      )
      byRoot <- DelegateTool.resolveBotDefaultExecutor(
        ToolContext(
          projectRoot = root.toString,
          sessionId = Some("subagent-leg"),
          rootSessionId = Some(updated.sessionId)
        )
      )
      unknown <- DelegateTool.resolveBotDefaultExecutor(
        ToolContext(projectRoot = root.toString, sessionId = Some("no-such-session"))
      )
      noDefault <- newBot("PlainBot").flatMap { plain =>
        DelegateTool.resolveBotDefaultExecutor(
          ToolContext(projectRoot = root.toString, sessionId = Some(plain.sessionId))
        )
      }
    yield
      assertEquals(bySession, Some("stand"))
      assertEquals(byRoot, Some("stand"))
      assertEquals(unknown, None)
      assertEquals(noDefault, None)
  }
