package nebflow.gateway.ws

import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import fs2.Stream
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.actor.*
import nebflow.agent.*
import nebflow.core.compact.HistoryArchiver
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.{FileLockManager, MailTool, ToolContext}
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.gateway.*
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*

import scala.concurrent.duration.*

/**
 * #5175 — Mail 唤醒 temp 会话的 root 归属与 InteractionHub 注册回归。
 *
 * 隐患（#5149 遗留）：`MailTool.activateAgent` 唤醒 temp 会话时
 *   (1) rootSessionId 取发送方的 `ctx.rootSessionId`（来自另一会话）；
 *   (2) 从不向 hub `RegisterRoot` ⇒ 被唤醒 temp 会话的 AskUser 卡没有合法的
 *       root wsSend（boot rehang 时 `no reachable root wsSend ... slot retained`）。
 *
 * 修法：主会话（temp / bot / root / standalone）的唤醒走规范入口
 * `AgentRuntimePort.mainSessionEnsurer`（生产 = `WebSocketRoutes.ensureSessionActor`
 * ⇒ 单一 depth-0 spawn 点 `doSpawnRootAgent`）——自根（rootSessionId = sessionId）、
 * 录制 wsSend 落本会话 `.ui.json`、并向 hub `RegisterRoot`。
 *
 * 本 spec 用真实 `WebSocketRoutes`（含真实 `WsHub`）+ 真实 `InteractionHub` +
 * `PendingAskLedger` 走完整链路：Mail 投递 → 自根 + hub 注册 → AskUser 卡片可投递 →
 * 取消销槽 / 销账 / 关卡广播 / `__cancelled__` 落盘到本会话。
 */
class MailWakeTempAskUserSpec extends FunSuite:

  private val originalRoot = PathUtil.dataRoot

  override def munitTimeout: FiniteDuration = 120.seconds

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)
    nebflow.core.LlmLogWriter.setEnabled(true)

  // LlmLogWriter hardcodes user.home/.nebflow/logs/router and prunes the
  // REAL log tree from the test JVM — disable for the whole spec (known trap).
  nebflow.core.LlmLogWriter.setEnabled(false)

  private class RecordingLlm extends LlmHandle[IO]:
    val requests: Ref[IO, List[LlmRequest]] = Ref.unsafe(Nil)

    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("send not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.eval(requests.update(req :: _)) >>
        Stream(StreamChunk.TextDelta("ok"), StreamChunk.Done(None, None))

  private def mkResources(
    system: ActorSystem,
    tmp: os.Path,
    llm: LlmHandle[IO],
    sessionStore: SessionStore
  ): IO[SharedResources] =
    for
      dispatcher <- cats.effect.std.Dispatcher.parallel[IO].allocated.map(_._1)
      rateLimiter <- RateLimiter.create()
      tracker <- FileChangeTracker.create(os.pwd.toString)
      fileLocks <- FileLockManager.create
      thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
      modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
      voiceMuted <- Ref.of[IO, Boolean](false)
    yield SharedResources(
      llm = llm,
      dispatcher = dispatcher,
      sessionStore = sessionStore,
      projectRoot = os.pwd,
      thinkingConfigRef = thinkingRef,
      rateLimiter = rateLimiter,
      fileChangeTracker = tracker,
      contextWindow = 100_000,
      agentLibrary = new AgentLibrary(tmp / "agents"),
      taskStore = FileTaskStore,
      historyArchiver = HistoryArchiver.fileSystem(tmp / "archives"),
      fileLockManager = fileLocks,
      sessionModelOverrides = modelOverrides,
      providerRegistry = null,
      healthMonitor = ProviderHealthMonitor(null),
      actorSystem = system,
      subAgentTaskStore = new SubAgentTaskStore(tmp / "subagent-tasks"),
      voiceMutedRef = voiceMuted
    )

  private def waitUntil(timeout: FiniteDuration, every: FiniteDuration = 50.millis)(
    cond: IO[Boolean]
  ): IO[Unit] =
    def go(deadline: Long): IO[Unit] =
      cond.flatMap {
        case true => IO.unit
        case false =>
          if System.currentTimeMillis() >= deadline then
            IO.raiseError(new AssertionError("waitUntil: condition not met in time"))
          else IO.sleep(every) >> go(deadline)
      }
    go(System.currentTimeMillis() + timeout.toMillis)

  /** 真实 WebSocketRoutes 构造（wsb / services 等非本链字段取 null，与 ProcessRecorderSpec 同形）。 */
  private def mkRoutes(
    resources: SharedResources,
    sessionStore: SessionStore,
    wsHub: WsHub
  ): WebSocketRoutes =
    new WebSocketRoutes(
      wsb = null,
      sessionService = null,
      agentService = null,
      configService = nebflow.service.ConfigService,
      configRef = Ref.unsafe[IO, NebflowServiceConfig](
        NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
      ),
      rateLimiter = null,
      tokenRef = Ref.unsafe[IO, String]("test-token"),
      sessions = GatewaySessionStore.unsafeCreate(),
      fileChangeTracker = null,
      sessionStore = sessionStore,
      wsHub = wsHub,
      sharedResources = resources,
      mcpManager = null
    )

  private def askUserPayload(sessionId: String): Json =
    Json.obj(
      "type" -> "askUser".asJson,
      "sessionId" -> sessionId.asJson,
      "agentName" -> "temp".asJson,
      "items" -> Json.arr(
        Json.obj(
          "question" -> "条长扫描的\"甜点区\"结论以哪一族为主判据？".asJson,
          "options" -> Json.arr(
            Json.obj("label" -> "一族".asJson),
            Json.obj("label" -> "二族".asJson)
          )
        )
      )
    )

  private def readUiRows(tmp: os.Path, sid: String): IO[List[Json]] =
    IO.blocking {
      val f = tmp / "sessions" / s"$sid.ui.json"
      if !os.exists(f) then Nil
      else io.circe.parser.parse(os.read(f)).fold(_ => Nil, _.asArray.map(_.toList).getOrElse(Nil))
    }

  test("Mail 唤醒 temp 会话 → 自根注册 hub → AskUser 卡片可投递 → 取消销槽销账并落盘本会话") {
    val program = for
      system <- IO(ActorSystem(s"mw-temp-${java.util.UUID.randomUUID().toString.take(6)}"))
      tmp = os.temp.dir(prefix = "mail-wake-temp")
      _ <- IO(PathUtil.setDataRoot(tmp / "data"))
      llm = new RecordingLlm
      sessionStore <- IO.pure(SessionStore(tmp / "sessions", tmp / "tasks"))
      // 生产盘上形态：temp 会话 agentName=None，只带 sessionKind="temp"
      tempMeta <- sessionStore.createSession("研究思路演变", sessionKind = Some("temp"))
      resources <- mkResources(system, tmp, llm, sessionStore)
      ledger = new PendingAskLedger(tmp / "pending-asks.json")
      hub <- system.spawn(InteractionHub(ledger = Some(ledger)), s"hub-5175-${tempMeta.id.take(8)}")
      _ <- resources.interactionHubRef.set(Some(hub))
      wsHub = new WsHub()
      routes = mkRoutes(resources, sessionStore, wsHub)
      // 生产装配同款（GatewayMain:3420）：ensureSessionActorRef = routes.ensureSessionActor
      _ <- resources.ensureSessionActorRef.set(Some(routes.ensureSessionActor))
      framesRef <- Ref.of[IO, List[Json]](Nil)
      _ <- wsHub.registerListener(j => framesRef.update(_ :+ j))
      // 发送方是另一个 root 会话（生产里 Mail 裸会话 id 投递的合法发送面 = Root）
      senderSid = s"root-${java.util.UUID.randomUUID().toString.take(8)}"
      senderRootSid = senderSid
      res <- MailTool.call(
        io.circe.JsonObject(
          "address" -> Json.fromString(tempMeta.id),
          "message" -> Json.fromString("请接续研究思路")
        ),
        ToolContext(
          projectRoot = os.pwd.toString,
          sessionId = Some(senderSid),
          // 发送方自身的 root 会话 id：修前会被误当成被唤醒 temp 会话的 rootSessionId
          rootSessionId = Some(senderRootSid),
          agentDef = Some(AgentDef(name = nebflow.actor.MainBotIdentity.Name, description = "", tools = Nil)),
          depth = 0,
          sharedResources = Some(resources),
          actorSystem = Some(system)
        )
      )
      _ = assert(res.isRight, s"Mail 投递到 temp 会话失败：$res")

      // ① 归属语义：被唤醒 temp 会话自根（kind=Root, rootSessionId == 自身 id）
      reg <- resources.agentRegistry.get
      rec = reg.get(tempMeta.id)
      _ = assertEquals(rec.map(_.kind), Some(AgentKind.Root), "Mail 唤醒的 temp 会话应登记为 Root")
      _ = assertEquals(
        rec.map(_.rootSessionId),
        Some(tempMeta.id),
        "rootSessionId 必须是 temp 会话自身（不得取发送方 ctx.rootSessionId）"
      )
      _ = assert(
        !reg.values.exists(_.rootSessionId == senderRootSid),
        "不得把发送方根会话记为被唤醒 temp 会话的归属"
      )

      // ② hub 注册：RootReachable(temp) == true（doSpawnRootAgent ⇒ RegisterRoot 已落地）
      reachable <- waitUntil(20.seconds)(
        hub.?[Boolean](r => InteractionHubCommand.RootReachable(tempMeta.id, r))
      )

      // ③ AskUser 提问（AgentProcessing 的 Request 形态：rootSid = 本会话）→ 卡片投递
      rid = s"asknb-5175-${java.util.UUID.randomUUID().toString.take(8)}"
      _ <- hub ! InteractionHubCommand.Request(
        InteractionRequest(
          requestId = rid,
          kind = InteractionKind.AskUser,
          payload = askUserPayload(tempMeta.id),
          reply = InteractionReply.AskUserReply(None),
          rootSessionId = tempMeta.id,
          sourceAgent = "temp",
          sourceSession = tempMeta.id
        )
      )
      _ <- waitUntil(10.seconds)(
        framesRef.get.map(_.exists(f => isAskUser(f, rid)))
      )
      frames <- framesRef.get
      card = frames.find(f => isAskUser(f, rid))
      _ = assert(card.isDefined, s"AskUser 卡片帧未送达：$frames")
      _ = assertEquals(
        card.flatMap(_.hcursor.downField("sessionId").as[String].toOption),
        Some(tempMeta.id),
        "卡片帧 sessionId 必须是 temp 会话自身（可投递到的合法 root）"
      )
      _ = assertEquals(
        card.flatMap(_.hcursor.downField("sourceSession").as[String].toOption),
        Some(tempMeta.id)
      )
      _ = assert(
        !frames.exists(f =>
          f.hcursor.downField("type").as[String].toOption.contains("askUser") &&
            f.hcursor.downField("sessionId").as[String].toOption.contains(senderRootSid)
        ),
        "卡片不得投到发送方根会话窗口/落盘桶"
      )
      _ <- waitUntil(5.seconds)(ledger.load().map(_.exists(_.requestId == rid)))
      ledgerRows <- ledger.load()
      _ = assertEquals(ledgerRows.map(_.rootSessionId), List(tempMeta.id), "台账归属必须是 temp 会话自身")
      pendingBefore <- hub.?[List[Json]](r => InteractionHubCommand.ListAllPendingAsks(r))
      _ = assertEquals(pendingBefore.size, 1, "AskUser 槽位应在 hub 登记")

      // ④ 取消（#5149 相同权威入口）：销槽 + 销账 + 关卡广播 + `__cancelled__` 落盘本会话
      verdict <- AskUserCancelRoutes.cancelOnce(resources, sessionStore, rid, "", "web")
      _ = assertEquals(verdict.state, "cancelled")
      _ = assertEquals(verdict.sessionId, Some(tempMeta.id), "裁决归属必须是 temp 会话自身")
      remaining <- ledger.load()
      _ = assertEquals(remaining, Nil, "取消后 PendingAskLedger 必须销账")
      pendingAfter <- hub.?[List[Json]](r => InteractionHubCommand.ListAllPendingAsks(r))
      _ = assertEquals(pendingAfter, Nil, "取消后 hub 槽位必须清空")
      _ <- waitUntil(5.seconds)(
        framesRef.get.map(_.exists(f => isAskUserClosed(f, rid)))
      )
      framesAfter <- framesRef.get
      _ = assert(
        framesAfter.exists(f => isAskUserClosed(f, rid) && frameSessionId(f).contains(tempMeta.id)),
        "askUserClosed 关卡帧须经 temp 会话注册的 root wsSend 广播"
      )
      _ <- sessionStore.flushPendingUiWrites
      rows <- readUiRows(tmp, tempMeta.id)
      _ = assert(
        rows.exists(r =>
          r.hcursor.downField("type").as[String].toOption.contains("askUser") &&
            r.hcursor.downField("requestId").as[String].toOption.contains(rid)
        ),
        s"卡片行须落在 temp 会话自己的 .ui.json：$rows"
      )
      _ = assert(
        rows.exists(r =>
          r.hcursor.downField("type").as[String].toOption.contains("user") &&
            r.hcursor.downField("answerOf").as[String].toOption.contains(rid) &&
            r.hcursor.downField("text").as[String].toOption.contains("__cancelled__")
        ),
        s"取消落盘行须落在 temp 会话自己的 .ui.json：$rows"
      )
      _ <- system.stopAll
    yield ()
    program.unsafeRunSync()
  }

  test("未接线回落腿：Mail 冷激活仍以目标会话自身为 root（不取发送方 ctx.rootSessionId）") {
    val program = for
      system <- IO(ActorSystem(s"mw-legacy-${java.util.UUID.randomUUID().toString.take(6)}"))
      tmp = os.temp.dir(prefix = "mail-wake-temp-legacy")
      _ <- IO(PathUtil.setDataRoot(tmp / "data"))
      llm = new RecordingLlm
      sessionStore <- IO.pure(SessionStore(tmp / "sessions", tmp / "tasks"))
      tempMeta <- sessionStore.createSession("研究思路演变", sessionKind = Some("temp"))
      resources <- mkResources(system, tmp, llm, sessionStore)
      senderSid = s"root-${java.util.UUID.randomUUID().toString.take(8)}"
      senderRootSid = senderSid
      // 不接 ensureSessionActorRef：走 legacy spawn 腿（测试 / 早期 boot）
      res <- MailTool.call(
        io.circe.JsonObject(
          "address" -> Json.fromString(tempMeta.id),
          "message" -> Json.fromString("请接续研究思路")
        ),
        ToolContext(
          projectRoot = os.pwd.toString,
          sessionId = Some(senderSid),
          rootSessionId = Some(senderRootSid),
          agentDef = Some(AgentDef(name = nebflow.actor.MainBotIdentity.Name, description = "", tools = Nil)),
          depth = 0,
          sharedResources = Some(resources),
          actorSystem = Some(system)
        )
      )
      _ = assert(res.isRight, s"Mail 投递到 temp 会话失败：$res")
      reg <- resources.agentRegistry.get
      rec = reg.get(tempMeta.id)
      _ = assert(rec.isDefined, "legacy 激活应登记 AgentRecord")
      _ = assertEquals(
        rec.map(_.rootSessionId),
        Some(tempMeta.id),
        "legacy 冷激活的 rootSessionId 也必须是目标会话自身（不得取发送方 ctx.rootSessionId）"
      )
      _ <- system.stopAll
    yield ()
    program.unsafeRunSync()
  }

  private def isAskUser(frame: Json, rid: String): Boolean =
    frame.hcursor.downField("type").as[String].toOption.contains("askUser") &&
      frame.hcursor.downField("requestId").as[String].toOption.contains(rid)

  private def isAskUserClosed(frame: Json, rid: String): Boolean =
    frame.hcursor.downField("type").as[String].toOption.contains("askUserClosed") &&
      frame.hcursor.downField("requestId").as[String].toOption.contains(rid)

  private def frameSessionId(frame: Json): Option[String] =
    frame.hcursor.downField("sessionId").as[String].toOption

end MailWakeTempAskUserSpec
