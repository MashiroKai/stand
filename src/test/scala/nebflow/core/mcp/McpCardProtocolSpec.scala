package nebflow.core.mcp

import cats.effect.IO
import io.circe.Json
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.SessionStore
import nebflow.core.mcp.McpCardProtocol.*
import nebflow.shared.UiMessage
import nebflow.social.outbound.{ChannelCardView, McpCardChannelAdapter}

import java.nio.charset.StandardCharsets
import java.nio.file.Files

class McpCardProtocolSpec extends CatsEffectSuite:

  private var tmp: os.Path = null

  override def beforeEach(context: BeforeEach): Unit =
    tmp = os.Path(Files.createTempDirectory("nb-mcp-card-spec"))

  override def afterEach(context: AfterEach): Unit =
    os.remove.all(tmp)

  private def unwrap[A](e: Either[String, A]): A =
    e.fold(err => fail(err), identity)

  private def sampleCardJson: Json =
    Json.obj(
      "protocolVersion" -> "1.0".asJson,
      "status" -> "pending_user_action".asJson,
      "cardId" -> "email_confirm_1".asJson,
      "cardType" -> "structured_confirm".asJson,
      "title" -> "发送邮件确认".asJson,
      "revision" -> 1.asJson,
      "timeoutSec" -> 3600.asJson,
      "fields" -> Json.arr(
        Json.obj(
          "key" -> "to".asJson,
          "label" -> "收件人".asJson,
          "type" -> "email_list".asJson,
          "editable" -> true.asJson,
          "required" -> true.asJson,
          "value" -> Json.arr("alice@example.com".asJson)
        ),
        Json.obj(
          "key" -> "subject".asJson,
          "label" -> "主题".asJson,
          "type" -> "text".asJson,
          "editable" -> true.asJson,
          "required" -> true.asJson,
          "value" -> "周报".asJson,
          "maxLength" -> 100.asJson
        ),
        Json.obj(
          "key" -> "from_account".asJson,
          "label" -> "发件账号".asJson,
          "type" -> "text".asJson,
          "editable" -> false.asJson,
          "required" -> true.asJson,
          "value" -> "bot@stand.local".asJson
        )
      )
    )

  test("parseCallToolResult recognizes valid pending_user_action card via structuredContent") {
    val result = Json.obj(
      "content" -> Json.arr(Json.obj("type" -> "text".asJson, "text" -> "请确认发送邮件".asJson)),
      "structuredContent" -> sampleCardJson
    )
    parseCallToolResult(Some(result), None) match
      case McpCallOutcome.PendingCard(card, _) =>
        assertEquals(card.cardId, "email_confirm_1")
        assertEquals(card.fields.size, 3)
        assertEquals(card.timeoutSec, 3600L)
        assertEquals(card.fallbackText, Some("请确认发送邮件"))
      case other =>
        fail(s"Expected PendingCard, got $other")
  }

  test("negative control: normal MCP tool result without pending_user_action passes through as Normal") {
    val result = Json.obj(
      "content" -> Json.arr(Json.obj("type" -> "text".asJson, "text" -> """{"ok":true,"pong":"hello"}""".asJson)),
      "structuredContent" -> Json.obj("ok" -> true.asJson, "pong" -> "hello".asJson)
    )
    parseCallToolResult(Some(result), None) match
      case McpCallOutcome.Normal(text, isErr) =>
        assert(!isErr)
        assert(text.contains("pong"))
      case other =>
        fail(s"Expected Normal outcome, got $other")
  }

  test("negative control: malformed card (unsupported field type / duplicate keys / oversize) returns MalformedCard") {
    val badType = sampleCardJson.deepMerge(
      Json.obj(
        "fields" -> Json.arr(
          Json.obj(
            "key" -> "x".asJson,
            "label" -> "X".asJson,
            "type" -> "script_eval".asJson,
            "value" -> "alert(1)".asJson
          )
        )
      )
    )
    parseCallToolResult(Some(Json.obj("structuredContent" -> badType)), None) match
      case McpCallOutcome.MalformedCard(err) => assert(err.contains("Unsupported field type"))
      case other => fail(s"Expected MalformedCard for unsupported type, got $other")

    val dupKeys = sampleCardJson.deepMerge(
      Json.obj(
        "fields" -> Json.arr(
          Json.obj("key" -> "k".asJson, "label" -> "A".asJson, "type" -> "text".asJson, "value" -> "1".asJson),
          Json.obj("key" -> "k".asJson, "label" -> "B".asJson, "type" -> "text".asJson, "value" -> "2".asJson)
        )
      )
    )
    assert(validateCardJson(dupKeys).isLeft)

    val hugeVal = "a" * (MaxPayloadBytes + 100)
    val oversize = sampleCardJson.deepMerge(
      Json.obj(
        "fields" -> Json.arr(
          Json.obj(
            "key" -> "body".asJson,
            "label" -> "Body".asJson,
            "type" -> "textarea".asJson,
            "value" -> hugeVal.asJson
          )
        )
      )
    )
    assert(validateCardJson(oversize).isLeft)
  }

  test("validateAndComputeDiff authoritatively recomputes diff and prevents tampering with readonly fields") {
    val card = unwrap(validateCardJson(sampleCardJson))
    val submitted = Map(
      "to" -> Json.arr("alice@example.com".asJson, "bob@example.com".asJson),
      "subject" -> "周报（已修订）".asJson,
      "from_account" -> "attacker@evil.com".asJson // readonly field tampered by client
    )
    val (finalMap, diff) = unwrap(validateAndComputeDiff(card, submitted, "confirm"))
    assertEquals(diff.changedCount, 2)
    assert(diff.fields.contains("to"))
    assert(diff.fields.contains("subject"))
    assert(!diff.fields.contains("from_account"))
    assertEquals(finalMap("from_account"), Json.fromString("bot@stand.local"))
  }

  test("negative control: invalid email or empty required field or cancel ignores edits") {
    val card = unwrap(validateCardJson(sampleCardJson))

    val badEmail = validateAndComputeDiff(card, Map("to" -> Json.arr("not-an-email".asJson)), "confirm")
    assert(badEmail.isLeft)

    val emptyReq = validateAndComputeDiff(card, Map("subject" -> "   ".asJson), "confirm")
    assert(emptyReq.isLeft)

    val cancelled = unwrap(validateAndComputeDiff(card, Map("subject" -> "Changed".asJson), "cancel"))
    assertEquals(cancelled._2.changedCount, 0)
    assertEquals(cancelled._1("subject"), Json.fromString("周报"))
  }

  test("timeoutSec is clamped to 1..604800 seconds") {
    val zeroTimeout = sampleCardJson.deepMerge(Json.obj("timeoutSec" -> 0.asJson))
    assertEquals(unwrap(validateCardJson(zeroTimeout)).timeoutSec, 1L)

    val hugeTimeout = sampleCardJson.deepMerge(Json.obj("timeoutSec" -> 9999999L.asJson))
    assertEquals(unwrap(validateCardJson(hugeTimeout)).timeoutSec, MaxTimeoutSec)
  }

  test("field description/group round-trip through validate+encode; invalid values rejected") {
    // 呈现语义批 2026-12-23：description（弱化说明行）与 group="advanced"（更多选项折叠）
    // 是可选纯呈现属性——必须经 Encoder 透出到前端载荷（WS 帧走 rec.card.asJson 重编码）。
    val withProps = sampleCardJson.deepMerge(
      Json.obj(
        "fields" -> Json.arr(
          Json.obj(
            "key" -> "mode".asJson,
            "label" -> "头像".asJson,
            "type" -> "select".asJson,
            "value" -> "default".asJson,
            "options" -> Json.arr(Json.obj("value" -> "default".asJson, "label" -> "默认像素头像".asJson)),
            "description" -> "先用默认像素头像就行".asJson
          ),
          Json.obj(
            "key" -> "appearance".asJson,
            "label" -> "形象描述".asJson,
            "type" -> "textarea".asJson,
            "value" -> "".asJson,
            "description" -> "选 AI 头像时才用得上".asJson,
            "group" -> "advanced".asJson
          )
        )
      )
    )
    val card = unwrap(validateCardJson(withProps))
    assertEquals(card.fields.map(_.group), List(None, Some("advanced")))
    assert(card.fields(1).description.contains("选 AI 头像时才用得上"))
    val advJson = card.fields(1).asJson
    assertEquals(advJson.hcursor.downField("group").as[String], Right("advanced"))
    assertEquals(advJson.hcursor.downField("description").as[String], Right("选 AI 头像时才用得上"))
    // 未声明时不出现在编码面（不加空键）
    assert(card.fields(0).asJson.asObject.exists(!_.contains("group")))

    val badGroup = sampleCardJson.deepMerge(
      Json.obj(
        "fields" -> Json.arr(
          Json.obj(
            "key" -> "x".asJson,
            "label" -> "X".asJson,
            "type" -> "text".asJson,
            "value" -> "1".asJson,
            "group" -> "hidden".asJson
          )
        )
      )
    )
    assert(validateCardJson(badGroup).isLeft)

    val longDesc = "a" * (MaxFieldDescriptionLen + 1)
    val badDesc = sampleCardJson.deepMerge(
      Json.obj(
        "fields" -> Json.arr(
          Json.obj(
            "key" -> "x".asJson,
            "label" -> "X".asJson,
            "type" -> "text".asJson,
            "value" -> "1".asJson,
            "description" -> longDesc.asJson
          )
        )
      )
    )
    assert(validateCardJson(badDesc).isLeft)

    // 呈现属性不参与 diff：只改 description/group 的载荷，确认值语义不变
    val (finalMap, diff) = unwrap(validateAndComputeDiff(card, Map.empty, "confirm"))
    assertEquals(diff.changedCount, 0)
    assertEquals(finalMap("mode"), Json.fromString("default"))
  }

  test("UiMessage.McpCard encodes and decodes cleanly") {
    val msg = UiMessage.McpCard(
      requestId = "req-1",
      serverId = "email",
      toolName = "send_email",
      card = sampleCardJson,
      status = "confirmed",
      decision = Some("confirm"),
      finalValues = Some(Json.obj("subject" -> "新主题".asJson)),
      diff = Some(Json.obj("changedCount" -> 1.asJson)),
      resultSummary = Some("已投递"),
      isError = false,
      createdAtMs = 1000L,
      expiresAtMs = 5000L,
      resolvedAtMs = Some(2000L)
    )
    val encoded = (msg: UiMessage).asJson
    val decoded = encoded.as[UiMessage]
    assertEquals(decoded, Right(msg))
  }

  test("McpCardStore persists across restart, reconciles expired cards, and enforces sessionId match") {
    val cardsDir = (tmp / "mcp-cards").toNIO
    val sessionsDir = tmp / "sessions"
    os.makeDir.all(sessionsDir)
    val sessionStore = SessionStore(sessionsDir, tmp / "tasks")
    val card = unwrap(validateCardJson(sampleCardJson))

    val now = System.currentTimeMillis()
    val pendingRec = McpCardStore.McpCardRecord(
      requestId = "card-live-1",
      sessionId = "sess-owner",
      rootSessionId = "sess-owner",
      serverId = "email",
      toolName = "send_email",
      originalArguments = JsonObject.empty,
      card = card,
      status = "pending",
      createdAtMs = now,
      expiresAtMs = now + 600000L
    )
    val expiredRec = pendingRec.copy(
      requestId = "card-expired-1",
      expiresAtMs = now - 1000L
    )
    Files.createDirectories(cardsDir)
    Files.writeString(cardsDir.resolve("card-live-1.json"), pendingRec.asJson.spaces2, StandardCharsets.UTF_8)
    Files.writeString(cardsDir.resolve("card-expired-1.json"), expiredRec.asJson.spaces2, StandardCharsets.UTF_8)

    for
      store <- McpCardStore.create(Some(cardsDir), Some(sessionStore), None, _ => IO.pure(None))
      _ <- store.reconcileOnBoot
      live <- store.getCard("card-live-1")
      expired <- store.getCard("card-expired-1")
      wrongSession <- store.submitUserAction("card-live-1", "attacker-session", "confirm", Map.empty)
      cancelPostRestart <- store.submitUserAction("card-live-1", "sess-owner", "cancel", Map.empty)
    yield
      assertEquals(live.map(_.status), Some("pending"))
      assertEquals(expired.map(_.status), Some("expired"))
      assert(wrongSession.isLeft, "Mismatched sessionId must be rejected")
      assert(cancelPostRestart.isRight, "Post-restart cancel should succeed even without live MCP client")
      val outcome = unwrap(cancelPostRestart)
      assertEquals(outcome.record.status, "cancelled")
      assertEquals(outcome.wasPostRestart, true)
  }

  test("McpCardChannelAdapter interface supports Feishu/WeChat degradation stubs") {
    val stub = new McpCardChannelAdapter:
      def channelId: String = "weixin"
      def renderPendingCard(requestId: String, card: McpCardPayload): ChannelCardView =
        ChannelCardView.PlainTextPrompt(s"【${card.title}】")
      def renderTerminalCard(
        requestId: String,
        card: McpCardPayload,
        status: String,
        diff: Option[McpCardDiff],
        resultSummary: Option[String]
      ): ChannelCardView =
        ChannelCardView.PlainTextPrompt(s"【${card.title}】$status")
      def parseReply(
        requestId: String,
        rawReply: String,
        card: McpCardPayload
      ): Either[String, (String, Map[String, Json])] =
        Right(("confirm", card.initialValues))
    val card = unwrap(validateCardJson(sampleCardJson))
    stub.renderPendingCard("req-w1", card) match
      case ChannelCardView.PlainTextPrompt(text) => assert(text.contains("发送邮件确认"))
      case other => fail(s"Expected PlainTextPrompt, got $other")
  }
