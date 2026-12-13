package nebflow.core.tools

import io.circe.Json
import io.circe.JsonObject
import io.circe.syntax.*
import nebflow.core.{SocialMentionHit, SocialMentionRef}
import nebflow.shared.SocialMessageLocator

/**
 * SocialRead JSON 投影单点（group-bot 批 0，2026-12-14）：`SocialReadTool` 与
 * `stand messages` 新只读子命令（`convs`/`read`/`search`/`mentions`）共用的**唯一**
 * JSON 构造点 —— 同一 DTO、同一字段名、同一键序。`GBP-SCN-023` 的「`--json` 输出与
 * `SocialRead` 同形」由本单点机制性保证（禁第二套拼装，design.md §10/D9）；两处
 * 调用方只做「取值 → 传参」映射，不得自带 `Json.obj` 拼装同名面。
 */
object SocialReadRender:
  val MaxPreviewChars = 160

  /** 预览正文清洗（原 `SocialReadTool.previewBody` 逐字迁入）：压平空白 + 160 字截断。 */
  def previewBody(body: String): String =
    val s = body.trim.replaceAll("\\s+", " ")
    if s.length <= MaxPreviewChars then s else s.take(MaxPreviewChars - 3) + "..."

  /** scope → 会话 kind 归一（原 `SocialReadTool` 内联分支迁入）：非法值回落 `friend`。 */
  def scopeKind(scope: String): String =
    if SocialMessageLocator.ValidKinds.contains(scope) then scope else "friend"

  /** `nfmsg://` 行定位器（与既有各调用点同一构造规则，收拢为单点）。 */
  def locatorUri(kind: String, conversationId: String, messageId: String): String =
    SocialMessageLocator.formatUri(kind, conversationId, messageId)

  /** 单条消息行（read_messages 的 `messages[]` 元素；社交与设备两分支同字段同序）。 */
  def messageJson(
    kind: String,
    conversationId: String,
    messageId: String,
    senderId: String,
    displayName: String,
    createdAt: Long,
    msgKind: String,
    body: String
  ): Json =
    Json.obj(
      "messageId" -> messageId.asJson,
      "conversationId" -> conversationId.asJson,
      "kind" -> kind.asJson,
      "senderId" -> senderId.asJson,
      "displayName" -> displayName.asJson,
      "createdAt" -> createdAt.asJson,
      "msgKind" -> msgKind.asJson,
      "body" -> body.asJson,
      "locator" -> locatorUri(kind, conversationId, messageId).asJson
    )

  /** read_messages 信封（字段与键序 = 既有 `SocialReadTool` 逐字）。 */
  def readMessagesJson(
    conversationId: String,
    kind: String,
    displayName: String,
    messages: List[Json],
    hasBefore: Boolean,
    hasAfter: Boolean,
    oldestMessageId: Option[String],
    newestMessageId: Option[String]
  ): Json =
    Json.obj(
      "action" -> "read_messages".asJson,
      "conversationId" -> conversationId.asJson,
      "kind" -> kind.asJson,
      "displayName" -> displayName.asJson,
      "hasBefore" -> hasBefore.asJson,
      "hasAfter" -> hasAfter.asJson,
      "oldestMessageId" -> oldestMessageId.asJson,
      "newestMessageId" -> newestMessageId.asJson,
      "total" -> messages.size.asJson,
      "messages" -> messages.asJson
    )

  /**
   * list_conversations 的会话行（社交与设备两分支同字段同序）。`lastMessageId`
   * 统一为 `Option[String]`：社交侧 `Long.toString`、设备侧原 `msgId` 字符串。
   */
  def conversationJson(
    conversationId: String,
    kind: String,
    displayName: String,
    remark: Option[String],
    peerId: String,
    unreadCount: Int,
    lastMessageAt: Long,
    lastMessageId: Option[String],
    lastMessagePreview: Option[String]
  ): Json =
    Json.obj(
      "conversationId" -> conversationId.asJson,
      "kind" -> kind.asJson,
      "displayName" -> displayName.asJson,
      "remark" -> remark.filter(_.nonEmpty).asJson,
      "peerId" -> Option(peerId).filter(_.nonEmpty).asJson,
      "unreadCount" -> unreadCount.asJson,
      "lastMessageAt" -> lastMessageAt.asJson,
      "lastMessageId" -> lastMessageId.asJson,
      "lastMessagePreview" -> lastMessagePreview.map(previewBody).asJson,
      "lastMessageLocator" -> lastMessageId.map(mid => locatorUri(kind, conversationId, mid)).asJson
    )

  /** list_conversations 信封（notes 由调用方按需追加，字段与键序不变）。 */
  def conversationsJson(kind: String, conversations: List[Json]): Json =
    Json.obj(
      "action" -> "list_conversations".asJson,
      "kind" -> kind.asJson,
      "total" -> conversations.size.asJson,
      "conversations" -> conversations.asJson
    )

  /** search_messages / mentions 的命中行（locator 由 kind+conversationId+messageId 内算）。 */
  def searchHitJson(
    kind: String,
    conversationId: String,
    displayName: String,
    senderId: String,
    messageId: String,
    createdAt: Long,
    snippet: String
  ): Json =
    Json.obj(
      "kind" -> kind.asJson,
      "conversationId" -> conversationId.asJson,
      "displayName" -> displayName.asJson,
      "senderId" -> senderId.asJson,
      "messageId" -> messageId.asJson,
      "createdAt" -> createdAt.asJson,
      "snippet" -> snippet.asJson,
      "locator" -> locatorUri(kind, conversationId, messageId).asJson
    )

  /** search_messages 信封（total = results.size，与既有口径一致）。 */
  def searchMessagesJson(query: String, scope: String, truncated: Boolean, results: List[Json]): Json =
    Json.obj(
      "action" -> "search_messages".asJson,
      "query" -> query.asJson,
      "scope" -> scope.asJson,
      "total" -> results.size.asJson,
      "truncated" -> truncated.asJson,
      "results" -> results.asJson
    )

  /** mentions 查询的命中行 = search 命中行 + 尾部加性键 `mentions`/`botState`。 */
  def mentionHitJson(
    kind: String,
    conversationId: String,
    displayName: String,
    senderId: String,
    messageId: String,
    createdAt: Long,
    snippet: String,
    mentions: List[SocialMentionRef],
    botState: Option[String]
  ): Json =
    Json.fromJsonObject(
      searchHitJson(kind, conversationId, displayName, senderId, messageId, createdAt, snippet).asObject
        .getOrElse(JsonObject.empty)
        .add("mentions", mentions.map(ref => mentionRefJson(ref)).asJson)
        .add("botState", botState.asJson)
    )

  /** 单个提及目标的 wire 形态（与服务端 `MentionRef` 同键：`{ownerUserId, botId}`）。 */
  def mentionRefJson(ref: SocialMentionRef): Json =
    Json.obj(
      "ownerUserId" -> ref.ownerUserId.asJson,
      "botId" -> ref.botId.asJson
    )

  /** mentions 查询信封（批0 CLI 面；批2 SocialRead 工具扩面时复用同一构造点）。 */
  def mentionsJson(bot: Option[String], state: Option[String], results: List[Json]): Json =
    Json.obj(
      "action" -> "mentions".asJson,
      "bot" -> bot.asJson,
      "state" -> state.asJson,
      "total" -> results.size.asJson,
      "results" -> results.asJson
    )

  /** `SocialMentionHit` → JSON 行（scope→kind、displayName 回落链与 search 同一规则）。 */
  def mentionHitJson(mh: SocialMentionHit): Json =
    mentionHitJson(
      kind = scopeKind(mh.hit.scope),
      conversationId = mh.hit.conversationId,
      displayName = if mh.hit.sourceName.nonEmpty then mh.hit.sourceName else mh.hit.conversationId,
      senderId = mh.hit.senderId,
      messageId = mh.hit.messageId.toString,
      createdAt = mh.hit.createdAt,
      snippet = mh.hit.body,
      mentions = mh.mentions,
      botState = mh.botState
    )
end SocialReadRender
