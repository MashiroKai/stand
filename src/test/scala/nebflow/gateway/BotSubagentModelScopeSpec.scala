package nebflow.gateway

import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{ActorRef, AgentCommand, AgentKind, AgentRecord, AgentStatus}
import nebflow.agent.SharedResources
import nebflow.core.{BotRecord, BotStore, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderRegistry}
import nebflow.shared.*
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization
import sttp.capabilities.fs2.Fs2Streams
import sttp.client4.StreamBackend

import scala.concurrent.duration.*

/**
 * 「仅新派发」验收（作者令 2026-12-14 第二阶段，task#4833）。
 *
 * 语义：在 Bot 资料页把子智能体默认模型从 A 换到 B 时，选「仅新派发」意味着该 Bot 名下
 * **正在跑（Processing ∪ Frozen）**的子智能体会话必须继续用 A；选「同时切换在跑任务」
 * 则不钉，下一请求自然读到 B（今天已有的行为：Bot 记录每次请求现读）。
 *
 * 实现口径（为何不是 slotModelPin）：`AgentSessionExecution.resolveEffectiveAgentModel`
 * 把 `ownerBot.subagentModelRef` 覆盖在 composed（rule pin / slot run pin / slot 链 /
 * spawn pin）**之后**——钉槽位压不住它；只有会话级 `sessionModelOverrides` 在所有选择
 * 路径之上（llm/interface.scala 每次调用整表替换候选）。故本 spec 钉四件：
 *   ① 'new-only' 把在跑会话钉在**旧** ref 上（Frozen 也算），Idle / 别的 Bot / 已有
 *      会话级 override 的一律不动；
 *   ② 'with-running' 不钉任何会话（零 override 新增），Bot 记录照常更新；
 *   ③ 非法 scope 400、字段缺席（旧客户端）沿用既有语义；
 *   ④ `runningSlotCount` 与 repin 动作同一枚举（含 Frozen）。
 */
class BotSubagentModelScopeSpec extends CatsEffectSuite:

  override val munitIOTimeout = 60.seconds

  private val NullBackend = null.asInstanceOf[StreamBackend[IO, Fs2Streams[IO]]]
  private val token = "scope-test-token"
  private val OldRef = "anthropic/claude-sonnet-4"
  private val NewRef = "anthropic/claude-haiku-4"

  private val previousRoot = PathUtil.dataRoot
  private var root: os.Path = os.pwd
  private var overridesRef: Ref[IO, Map[String, ModelCandidate]] = null
  private var agentRegistryRef: Ref[IO, Map[String, AgentRecord]] = null
  private var sessionStore: SessionStore = null
  private var resources: SharedResources = null
  private var configRef: Ref[IO, NebflowServiceConfig] = null

  private def provider(models: String*): ProviderConfig =
    ProviderConfig(
      baseUrl = "http://127.0.0.1:1/",
      apiKey = "<redacted>",
      protocol = LlmProtocol.OpenAI,
      models = models.toList.map(m => ModelConfig(m, contextWindow = 1000))
    )

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "bot-subagent-scope-")
    val dataDir = root / "data"
    PathUtil.setDataRoot(dataDir)
    sessionStore = new SessionStore(dataDir / "sessions", dataDir / "tasks")
    sessionStore.load.unsafeRunSync()
    configRef = Ref.unsafe[IO, NebflowServiceConfig](
      NebflowServiceConfig(
        llm = ServiceLlmConfig(
          providers = Map("anthropic" -> provider("claude-sonnet-4", "claude-haiku-4"))
        )
      )
    )
    overridesRef = Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty)
    agentRegistryRef = Ref.unsafe[IO, Map[String, AgentRecord]](Map.empty)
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
      sessionModelOverrides = overridesRef,
      providerRegistry = new ProviderRegistry(configRef, NullBackend),
      healthMonitor = null,
      actorSystem = null,
      agentRegistry = agentRegistryRef,
      voiceMutedRef = Ref.unsafe[IO, Boolean](false)
    )

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(previousRoot)
    os.remove.all(root)

  private def routes = org.http4s.server
    .Router(
      "/api" -> new RestApiRoutes(
        tokenRef = Ref.of[IO, String](token).unsafeRunSync(),
        configRef = configRef,
        sharedResources = resources,
        sessionStore = sessionStore,
        wsRoutes = null,
        wsHub = new WsHub
      ).routes
    )
    .orNotFound

  private def authed(req: Request[IO]): Request[IO] =
    req.putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, token)))

  /** 无需真 actor：本批钉值只写 overrides / 会话持久态 / WS 广播，不给 actor 发消息。 */
  private val stubRef = null.asInstanceOf[ActorRef[AgentCommand]]

  private def record(
    sid: String,
    botId: Option[String],
    status: AgentStatus,
    slot: Option[String] = Some("subagent")
  ): AgentRecord =
    AgentRecord(
      sid,
      stubRef,
      AgentKind.Delegate,
      rootSessionId = sid,
      modelSlot = slot,
      status = status,
      ownerBotId = botId
    )

  private def botWithOldRef(name: String): IO[BotRecord] =
    for {
      store <- IO.pure(BotStore.default)
      bot <- store.create(name = name).map(_.toOption.get)
      updated <- store.update(bot.id, subagentModelRef = Some(Some(OldRef))).map(_.toOption.get)
    } yield updated

  private def putBot(botId: String, body: Json): IO[Response[IO]] =
    routes.run(
      authed(
        Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/$botId"))
          .withEntity(body)
      )
    )

  test("仅新派发：在跑（Processing ∪ Frozen）子智能体会话钉在旧模型上，Idle / 他 Bot / 已有 override 不动") {
    val store = BotStore.default
    for {
      bot <- botWithOldRef("ScopeBot")
      other <- botWithOldRef("OtherBot")
      priorOverride <- new ProviderRegistry(configRef, NullBackend).getCandidateForRef(NewRef).map(_.get)
      _ <- overridesRef.update(_ + ("subagent-overridden" -> priorOverride))
      _ <- agentRegistryRef.update(
        _ ++ Map(
          "subagent-run-1" -> record("subagent-run-1", Some(bot.id), AgentStatus.Processing),
          "subagent-frozen-1" -> record("subagent-frozen-1", Some(bot.id), AgentStatus.Frozen),
          "subagent-idle-1" -> record("subagent-idle-1", Some(bot.id), AgentStatus.Idle),
          "subagent-otherbot" -> record("subagent-otherbot", Some(other.id), AgentStatus.Processing),
          "subagent-overridden" -> record("subagent-overridden", Some(bot.id), AgentStatus.Processing),
          "temp-run-1" -> record("temp-run-1", Some(bot.id), AgentStatus.Processing, Some("temp"))
        )
      )
      resp <- putBot(
        bot.id,
        Json.obj("subagentModelRef" -> NewRef.asJson, "subagentModelScope" -> "new-only".asJson)
      )
      body <- resp.as[Json]
      overrides <- overridesRef.get
      refreshed <- store.get(bot.id)
      // ④ 幂等：同一批会话再选一次「仅新派发」不会重复钉（已有 override 的跳过）。
      resp2 <- putBot(
        bot.id,
        Json.obj("subagentModelRef" -> NewRef.asJson, "subagentModelScope" -> "new-only".asJson)
      )
      body2 <- resp2.as[Json]
      overrides2 <- overridesRef.get
      // ⑤ 数量口径 = Processing ∪ Frozen（Idle / 他 Bot / temp 槽不计）。
      slotCount <- resources.runningSlotCount("subagent")
    } yield {
      assertEquals(resp.status, Status.Ok)
      assertEquals(body.hcursor.downField("bot").downField("subagentModelRef").as[String], Right(NewRef))
      assertEquals(refreshed.flatMap(_.subagentModelRef), Some(NewRef))
      // ① 只有 Processing + Frozen 两个在跑子智能体会话被钉（temp- 不归 subagent 槽）。
      assertEquals(body.hcursor.downField("pinnedRunningCount").as[Int], Right(2), s"pinnedRunningCount：$body")
      assertEquals(overrides.keySet, Set("subagent-run-1", "subagent-frozen-1", "subagent-overridden"))
      // ② 钉的是**旧**值（方向与 repinRunningSlot 相反）。
      assertEquals(overrides.get("subagent-run-1").map(c => s"${c.providerId}/${c.model}"), Some(OldRef))
      assertEquals(overrides.get("subagent-frozen-1").map(c => s"${c.providerId}/${c.model}"), Some(OldRef))
      // ③ 已有会话级 override 不被改写（用户对单会话的显式路由优先）。
      assertEquals(
        overrides.get("subagent-overridden").map(c => s"${c.providerId}/${c.model}"),
        Some(NewRef)
      )
      assertEquals(body2.hcursor.downField("pinnedRunningCount").as[Int], Right(0), s"第二次重钉：$body2")
      assertEquals(overrides2.get("subagent-run-1").map(c => s"${c.providerId}/${c.model}"), Some(OldRef))
      // ⑤ 数量口径 = Processing ∪ Frozen（跨 Bot 计数，Idle / temp 槽不计）：run-1 +
      //    frozen-1 + otherbot + overridden = 4。
      assertEquals(slotCount, 4, "subagent 槽在跑数应含 Frozen，且排除 Idle / temp 槽")
    }
  }

  test("同时切换在跑任务：零钉值，Bot 记录照常更新（下一请求自然读到新值）") {
    val store = BotStore.default
    for {
      bot <- botWithOldRef("ScopeBot")
      _ <- agentRegistryRef.update(
        _ + ("subagent-run-1" -> record("subagent-run-1", Some(bot.id), AgentStatus.Processing))
      )
      resp <- putBot(
        bot.id,
        Json.obj("subagentModelRef" -> NewRef.asJson, "subagentModelScope" -> "with-running".asJson)
      )
      body <- resp.as[Json]
      overrides <- overridesRef.get
      refreshed <- store.get(bot.id)
    } yield {
      assertEquals(resp.status, Status.Ok)
      assertEquals(body.hcursor.downField("pinnedRunningCount").as[Int], Right(0))
      assertEquals(overrides, Map.empty[String, ModelCandidate])
      assertEquals(refreshed.flatMap(_.subagentModelRef), Some(NewRef))
    }
  }

  test("非法 subagentModelScope ⇒ 400，Bot 记录不变") {
    val store = BotStore.default
    for {
      bot <- botWithOldRef("ScopeBot")
      resp <- putBot(
        bot.id,
        Json.obj("subagentModelRef" -> NewRef.asJson, "subagentModelScope" -> "bogus".asJson)
      )
      refreshed <- store.get(bot.id)
    } yield {
      assertEquals(resp.status, Status.BadRequest)
      assertEquals(refreshed.flatMap(_.subagentModelRef), Some(OldRef))
    }
  }

  test("字段缺席（旧客户端）⇒ 零钉值，沿用既有语义") {
    val store = BotStore.default
    for {
      bot <- botWithOldRef("ScopeBot")
      _ <- agentRegistryRef.update(
        _ + ("subagent-run-1" -> record("subagent-run-1", Some(bot.id), AgentStatus.Processing))
      )
      resp <- putBot(bot.id, Json.obj("subagentModelRef" -> NewRef.asJson))
      body <- resp.as[Json]
      overrides <- overridesRef.get
    } yield {
      assertEquals(resp.status, Status.Ok)
      assertEquals(body.hcursor.downField("pinnedRunningCount").as[Int], Right(0))
      assertEquals(overrides, Map.empty[String, ModelCandidate])
    }
  }
