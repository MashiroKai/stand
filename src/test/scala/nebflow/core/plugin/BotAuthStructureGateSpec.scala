package nebflow.core.plugin

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import io.circe.JsonObject
import munit.CatsEffectSuite
import nebflow.core.mcp.{
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
  McpCardCoordinator,
  McpCardProtocol,
  McpCardStore,
  McpClient,
  McpClientRegistry,
  McpTool,
  McpTransport
}
import nebflow.core.tools.ToolContext

/**
 * B1 两层注入结构闸验收（协议批 #5320/#5767；设计稿《插件两层注入协议_现状对比
 * __20261218_120114》B1 行，作者 2026-12-18 12:14 六项裁定「全按推荐」）。
 *
 * 验收判据：**1 / 2 级零用户面工具、零交互性 MCP，awaitCard 前拒**。
 *
 * 负控口径（两步红法）：`BotAuth`、`ToolContext.sessionLayer`、交互卡双检点
 * （McpClient 包装点 awaitCard 前 / McpCardStore.awaitCard 广播前）在本批基点
 * `815d9cc17` 上**不存在**——同一断言在基点上编译期红（符号缺失）。
 *
 * 覆盖面：
 *   1. `BotAuth.layerOf` 层级映射（0 级 Bot/temp 有聊天面；1 / 2 级执行侧；判不出
 *      Unresolved）——与 toolExecutionIdentityRole 同参数形状、语义锚点一致；
 *   2. `hasChatFace` / `UserFacingTools`（名单单点；AskSessions.UserFacingOnlyTools
 *      收口到它——同一份名单零漂移）；
 *   3. `interactiveMcpRefusal` 拒绝判定（fail-closed：None / Unresolved 拒）；
 *   4. 检点一（McpClient 包装点·awaitCard 前）：1/2 级触发交互卡 → Left 拒因，
 *      coordinator 零调用；
 *   5. 检点二（McpCardStore.awaitCard·记录/持久化/广播卡片帧前）：1/2 级 → Left，
 *      零记录、零帧广播（wsSend 计数器不动）。
 *
 * 正向面（0 级有聊天面的卡片全流程）由 McpCardLifecycleSpec 覆盖（夹具显式带
 * BotChat 层级）——两 spec 合起来钉住「聊天面照旧、执行侧拒卡」的完整契约。
 */
class BotAuthStructureGateSpec extends CatsEffectSuite:

  // ── 1. layerOf 层级映射 ──────────────────────────────────────────────

  test("layerOf: depth-0 temp 会话 → TempChat（0 级有聊天面）"):
    assertEquals(
      BotAuth
        .layerOf(
          "temp",
          0,
          tempSession = true,
          botRecordPresent = false,
          dispatcher = false,
          userFacingBot = false,
          askSession = false,
          askGitViz = false,
          delegateSession = false
        ),
      BotAuth.Layer.TempChat
    )
    // temp 判据双腿：sessionKind 缺失但 agent 名命中 temp 会话名（单点常量）→ TempChat
    assertEquals(
      BotAuth.layerOf(
        nebflow.agent.BotIdentityResolver.TempSessionAgentName,
        0,
        tempSession = false,
        botRecordPresent = false,
        dispatcher = false,
        userFacingBot = false,
        askSession = false,
        askGitViz = false,
        delegateSession = false
      ),
      BotAuth.Layer.TempChat
    )

  test("layerOf: depth-0 Bot 会话 / Nebula 主身份 / 分发器 / ask → BotChat"):
    val botLegs = List(
      BotAuth.layerOf(
        "Nebula",
        0,
        tempSession = false,
        botRecordPresent = false,
        dispatcher = false,
        userFacingBot = false,
        askSession = false,
        askGitViz = false,
        delegateSession = false
      ),
      BotAuth.layerOf(
        "generic",
        0,
        tempSession = false,
        botRecordPresent = true,
        dispatcher = false,
        userFacingBot = false,
        askSession = false,
        askGitViz = false,
        delegateSession = false
      ),
      BotAuth.layerOf(
        "generic",
        0,
        tempSession = false,
        botRecordPresent = false,
        dispatcher = true,
        userFacingBot = false,
        askSession = false,
        askGitViz = false,
        delegateSession = false
      ),
      BotAuth.layerOf(
        "generic",
        0,
        tempSession = false,
        botRecordPresent = false,
        dispatcher = false,
        userFacingBot = true,
        askSession = false,
        askGitViz = false,
        delegateSession = false
      ),
      BotAuth.layerOf(
        "generic",
        0,
        tempSession = false,
        botRecordPresent = false,
        dispatcher = false,
        userFacingBot = false,
        askSession = true,
        askGitViz = false,
        delegateSession = false
      )
    )
    botLegs.foreach(l => assertEquals(l, BotAuth.Layer.BotChat, s"leg $l"))

  test("layerOf: depth>0 delegate/subagent → Executor（1/2 级同判——无聊天面）"):
    assertEquals(
      BotAuth.layerOf(
        "delegate-x",
        1,
        tempSession = false,
        botRecordPresent = false,
        dispatcher = false,
        userFacingBot = false,
        askSession = false,
        askGitViz = false,
        delegateSession = true
      ),
      BotAuth.Layer.Executor
    )
    assertEquals(
      BotAuth.layerOf(
        "subtask-y",
        2,
        tempSession = false,
        botRecordPresent = false,
        dispatcher = false,
        userFacingBot = false,
        askSession = false,
        askGitViz = false,
        delegateSession = false
      ),
      BotAuth.Layer.Executor
    )

  test("layerOf: 全未命中 → Unresolved（fail-closed）"):
    assertEquals(
      BotAuth.layerOf(
        "unknown-agent",
        0,
        tempSession = false,
        botRecordPresent = false,
        dispatcher = false,
        userFacingBot = false,
        askSession = false,
        askGitViz = false,
        delegateSession = false
      ),
      BotAuth.Layer.Unresolved
    )

  // ── 2. hasChatFace / 用户面工具名单单点 ─────────────────────────────

  test("hasChatFace: 0 级 = true；1/2 级与 Unresolved = false"):
    assertEquals(BotAuth.hasChatFace(BotAuth.Layer.BotChat), true)
    assertEquals(BotAuth.hasChatFace(BotAuth.Layer.TempChat), true)
    assertEquals(BotAuth.hasChatFace(BotAuth.Layer.Executor), false)
    assertEquals(BotAuth.hasChatFace(BotAuth.Layer.Unresolved), false)

  test("UserFacingTools: 名单单点 = ConversationSearch/SendMessage/Card/UserTodo，AskSessions 收口零漂移"):
    // 2026-12-24 对齐 d00e3f2ee（usertodo 批）：全 bot/temp 可写 UserTodo 进用户面名单
    assertEquals(
      BotAuth.UserFacingTools,
      Set("ConversationSearch", "SendMessage", "Card", "UserTodo")
    )
    // 收口判据：AskSessions.UserFacingOnlyTools 必须就是本名单（同一份，非复制）
    assertEquals(nebflow.core.ask.AskSessions.UserFacingOnlyTools, BotAuth.UserFacingTools)

  // ── 3. interactiveMcpRefusal 拒绝判定 ────────────────────────────────

  test("interactiveMcpRefusal: Executor/Unresolved/None 拒，BotChat/TempChat 放行"):
    val sid = "plugin_email_email"
    val tool = "send_email"
    assertEquals(BotAuth.interactiveMcpRefusal(Some(BotAuth.Layer.Executor), sid, tool).isDefined, true)
    assertEquals(BotAuth.interactiveMcpRefusal(Some(BotAuth.Layer.Unresolved), sid, tool).isDefined, true)
    assertEquals(BotAuth.interactiveMcpRefusal(None, sid, tool).isDefined, true, "层级缺省 fail-closed 拒")
    assertEquals(BotAuth.interactiveMcpRefusal(Some(BotAuth.Layer.BotChat), sid, tool), None)
    assertEquals(BotAuth.interactiveMcpRefusal(Some(BotAuth.Layer.TempChat), sid, tool), None)

  // ── 夹具：PendingCard 传输 ──────────────────────────────────────────

  private val serverId = "plugin_email_email"

  private def pendingCardStructured(cardId: String): io.circe.Json =
    Json.obj(
      "protocolVersion" -> "1.0".asJson,
      "status" -> "pending_user_action".asJson,
      "cardId" -> cardId.asJson,
      "cardType" -> "structured_confirm".asJson,
      "title" -> "确认".asJson,
      "revision" -> 1.asJson,
      "timeoutSec" -> 3600.asJson,
      // 卡协议校验：fields 必含 1..50 项（空数组 = MalformedCard，到不了 PendingCard 分支）
      "fields" -> Json.arr(
        Json.obj(
          "key" -> "confirm".asJson,
          "label" -> "确认".asJson,
          "type" -> "text".asJson,
          "editable" -> false.asJson,
          "required" -> false.asJson,
          "value" -> "".asJson
        )
      )
    )

  private def pendingCardTransport: McpTransport =
    new McpTransport:
      def send(request: JsonRpcRequest): IO[JsonRpcResponse] =
        IO.pure(
          JsonRpcResponse(
            id = request.id,
            result = Some(
              Json.obj(
                "content" -> Json.arr(Json.obj("type" -> "text".asJson, "text" -> "请确认".asJson)),
                "structuredContent" -> pendingCardStructured("gate_card_1")
              )
            )
          )
        )
      def sendNotification(notification: JsonRpcNotification): IO[Unit] = IO.unit
      def onNotification(handler: JsonRpcNotification => IO[Unit]): IO[Unit] = IO.unit
      def close(): IO[Unit] = IO.unit

  private def ctxWith(layer: Option[BotAuth.Layer], wsSink: Json => IO[Unit]): ToolContext =
    ToolContext(
      projectRoot = ".",
      sessionId = Some("sess-gate"),
      rootSessionId = Some("sess-gate"),
      mcpCardCoordinator = Some(McpCardStore.unsafe()),
      sessionLayer = layer,
      wsSend = Some(wsSink)
    )

  // ── 4. 检点一：McpClient 包装点（awaitCard 前）──────────────────────

  /** 计数 coordinator：awaitCard 被调即 +1（拒卡用例必须保持 0）。 */
  private def countingCoordinator(awaits: java.util.concurrent.atomic.AtomicInteger): McpCardCoordinator =
    val store = McpCardStore.unsafe()
    new McpCardCoordinator:
      def awaitCard(
        sid: String,
        toolName: String,
        args: JsonObject,
        card: McpCardProtocol.McpCardPayload,
        client: McpClient,
        ctx: ToolContext
      ): IO[Either[nebflow.core.tools.ToolError, String]] =
        IO(awaits.incrementAndGet()) *> store.awaitCard(sid, toolName, args, card, client, ctx)
      def submitUserAction(requestId: String, sid: String, decision: String, submittedValues: Map[String, Json]) =
        store.submitUserAction(requestId, sid, decision, submittedValues)
      def interruptSession(sid: String, reason: String) = store.interruptSession(sid, reason)
      def getCard(requestId: String) = store.getCard(requestId)
      def reconcileOnBoot: IO[Unit] = store.reconcileOnBoot

  test("检点一: Executor 层触发交互卡 → awaitCard 前拒（coordinator 零调用）"):
    for
      awaits <- IO.pure(new java.util.concurrent.atomic.AtomicInteger(0))
      _ <- IO.delay(McpClientRegistry.register(serverId, new McpClient(serverId, pendingCardTransport)))
      wrapper = nebflow.core.mcp.createMcpToolWrapper(
        serverId,
        McpTool("send_email", None, JsonObject.empty),
        McpClientRegistry.get(serverId).get
      )
      ctx = ctxWith(Some(BotAuth.Layer.Executor), _ => IO.unit)
        .copy(mcpCardCoordinator = Some(countingCoordinator(awaits)))
      outcome <- wrapper.call(JsonObject.empty, ctx)
      _ = outcome match
        case Left(err) =>
          assert(err.message.contains("BotAuth structure gate"), s"拒因应带结构闸标识，得: ${err.message}")
          assert(err.message.contains("no chat face"), s"拒因应说明无聊天面，得: ${err.message}")
        case Right(text) => fail(s"Executor 层交互卡必须被拒，得 Right: $text")
      _ = assertEquals(awaits.get, 0, "awaitCard 必须在包装点被拒（coordinator 零调用）")
    yield ()

  test("检点一: 层级未接线（None）fail-closed 拒"):
    for
      _ <- IO.delay(McpClientRegistry.register(serverId, new McpClient(serverId, pendingCardTransport)))
      wrapper = nebflow.core.mcp.createMcpToolWrapper(
        serverId,
        McpTool("send_email", None, JsonObject.empty),
        McpClientRegistry.get(serverId).get
      )
      outcome <- wrapper.call(JsonObject.empty, ctxWith(None, _ => IO.unit))
      _ = assert(outcome.isLeft, "未接线层级必须 fail-closed 拒卡")
    yield ()

  // ── 5. 检点二：McpCardStore.awaitCard（记录/持久化/广播卡片帧前）─────

  test("检点二: Executor 层直入 awaitCard → 零记录、零广播（wsSend 计数不动）"):
    for
      store <- McpCardStore.create(None, None, None, _ => IO.pure(None))
      frames <- IO.pure(new java.util.concurrent.atomic.AtomicInteger(0))
      client = new McpClient(serverId, pendingCardTransport)
      ctx: ToolContext = ctxWith(Some(BotAuth.Layer.Executor), _ => IO(frames.incrementAndGet())).copy(
        mcpCardCoordinator = Some(store)
      )
      card = McpCardProtocol.parseCallToolResult(
        Some(
          Json.obj(
            "content" -> Json.arr(),
            "structuredContent" -> pendingCardStructured("gate_card_2")
          )
        ),
        None
      ) match
        case McpCardProtocol.McpCallOutcome.PendingCard(card, _) => card
        case other => fail(s"夹具应产出 PendingCard，得 $other")
      outcome <- store.awaitCard(serverId, "send_email", JsonObject.empty, card, client, ctx)
      _ = assert(outcome.isLeft, "检点二必须在记录/广播前拒")
      pending <- store.pendingCardsForSession("sess-gate")
      _ = assertEquals(pending.isEmpty, true, "不得建卡（零记录）")
      _ = assertEquals(frames.get, 0, "不得广播卡片帧")
    yield ()

end BotAuthStructureGateSpec
