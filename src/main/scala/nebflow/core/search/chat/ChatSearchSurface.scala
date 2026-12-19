package nebflow.core.search.chat

import io.circe.Json
import io.circe.syntax.*
import nebflow.core.search.SearchIndexService

import java.time.{Instant, LocalDate, LocalDateTime, ZoneId}
import java.time.format.DateTimeFormatter

/**
 * ChatSearchSurface —— 对话检索面的**唯一查询构造与结果形状**（聊天检索统一批2，
 * 2026-12-13；scope #4630 批2「统一检索面」）。
 *
 * == 为什么要这个文件 ==
 * 批2 之前，「一次对话检索」的入口各自造参数、各自投影命中：
 *   · `ChatSearchRoutes`（`GET /api/search/chat`）自己解析 q/kinds/sid/since/until/
 *     limit/offset/cursor、自己 `hitJson` 投影、自己拼 nextCursor；
 *   · `ChatHistorySearchCore`（agent 的历史检索工具核心）另有一套时间界解析
 *     （[[parseTimeBound]]）与自己的命中投影（`UnifiedHit`）。
 * 同源代码必然漂移（批1 的 `wrapItem` 白名单漏字段就是同型事故），所以批2
 * 把「查询怎么构造」（[[Params]] / [[fromParamMap]] / [[parseTimeBound]]）与
 * 「命中长什么样」（[[hitJson]] / [[payloadJson]]）各自收成**一个**出口。
 *
 * 浏览器半边的孪生文件是 `web/js/searchQuery.js`：参数词汇表（q/kinds/sid/since/
 * until/limit/cursor）与命中字段面（sid/ord/kind/ts/snippet/stableId +
 * extra{role,mid,full,fullCapped,origin,replayable}）两侧逐字对齐，改一侧必须改另一侧。
 *
 * == 边界（刻意不做的事）==
 * 本文件只管参数与形状：不执行查询（那是 `RecallEngine.queryChatSearch`）、
 * 不决定降级（那是路由的 503 语义）、不碰渲染。
 */
object ChatSearchSurface:

  /** 单次请求的命中上限（与前端 `searchQuery.js#CHAT_SEARCH_MAX_LIMIT` 同档）。 */
  val MaxLimit: Int = 200

  /** 缺省页大小（与前端 `CHAT_SEARCH_DEFAULT_LIMIT` 同档）。 */
  val DefaultLimit: Int = 25

  /**
   * 查询构造的产物：一次对话检索要什么。
   *
   * `cursor` 是「下一样本」而非偏移——服务端分页语义（`ts`+`stableId`+代次）在
   * [[SearchIndexService.Cursor]] 里，本 case class 只负责把它带来带去。
   */
  final case class Params(
    q: String,
    kinds: List[String] = Nil,
    sid: Option[String] = None,
    since: Option[Long] = None,
    until: Option[Long] = None,
    limit: Int = DefaultLimit,
    cursor: Option[SearchIndexService.Cursor] = None
  )

  /** 参数面被拒的原因（路由据此 400；消息即对外口径）。 */
  final case class Invalid(message: String)

  /** 类型片词表（`tool` 已退役——作者令① 2026-10-30：调用方传入也一律剥除）。 */
  private val RetiredKinds: Set[String] = Set("tool")

  private def clampLimit(raw: Option[String]): Int =
    val n = raw.flatMap(v => scala.util.Try(v.toInt).toOption).getOrElse(DefaultLimit)
    math.max(1, math.min(MaxLimit, n))

  /**
   * 游标编码（**唯一**编码点）：`{ts, stableId, indexGeneration, rowId?}` → base64url。
   * 无 padding，与 `ChatSearchRoutes` 的历史口径逐字一致（已发出的游标必须继续可用）。
   */
  def encodeCursor(c: SearchIndexService.Cursor): String =
    val base = List(
      Some("ts" -> c.ts.asJson),
      Some("stableId" -> c.stableId.asJson),
      Some("indexGeneration" -> c.generation.asJson),
      c.rowId.map(rid => "rowId" -> rid.asJson)
    ).flatten
    val json = Json.obj(base*).noSpaces
    java.util.Base64.getUrlEncoder.withoutPadding().encodeToString(json.getBytes("UTF-8"))

  /**
   * 游标解码（**唯一**解码点）。形状不合法 ⇒ None（路由 400「invalid cursor」）；
   * 这里的把关是「不可能被伪造成功」而非「宽容」：`stableId` 必须是 64 位 hex、
   * 代次必须非空——否则一个手改的游标会把翻页带进无意义的游标空间。
   */
  def decodeCursor(raw: String): Option[SearchIndexService.Cursor] =
    scala.util
      .Try(new String(java.util.Base64.getUrlDecoder.decode(raw), "UTF-8"))
      .toOption
      .flatMap(io.circe.parser.parse(_).toOption)
      .flatMap { j =>
        val c = j.hcursor
        for
          ts <- c.get[Long]("ts").toOption
          id <- c.get[String]("stableId").toOption
          gen <- c.get[String]("indexGeneration").toOption
          rowId = c.get[Option[Long]]("rowId").toOption.flatten
          if id.matches("[0-9a-f]{64}") && gen.nonEmpty
        yield SearchIndexService.Cursor(ts, id, gen, rowId)
      }

  /**
   * HTTP 参数面 → [[Params]]（`GET /api/search/chat` 的**唯一**解析点）。
   *
   * 保留既有对外契约的每一条拒绝语义（改口径 = 破坏已发布的调用方）：
   *   · `offset` 显式且非 0 ⇒ 「offset pagination is unsupported; upgrade to
   *     cursor pagination」（真分页只认游标）；
   *   · 带 `cursor` 但解不出来 ⇒ 「invalid cursor」。
   * `q` 原样 trim（空串 = 无关键词，谓词纪律交给服务端：kinds/sid/since/until
   * 至少一个，都没有则调用方按 503 降级）。
   */
  def fromParamMap(params: Map[String, String]): Either[Invalid, Params] =
    val q = params.get("q").map(_.trim).getOrElse("")
    // 作者令①：tool 片退役——剥除调用方传入的 "tool"（其余片原样透传）。
    val kinds = params
      .get("kinds")
      .map(_.split(',').map(_.trim).filter(_.nonEmpty).toList)
      .getOrElse(Nil)
      .filterNot(RetiredKinds.contains)
    val sid = params.get("sid").filter(_.nonEmpty)
    val since = params.get("since").flatMap(v => scala.util.Try(v.toLong).toOption)
    val until = params.get("until").flatMap(v => scala.util.Try(v.toLong).toOption)
    val limit = clampLimit(params.get("limit"))
    val cursor = params.get("cursor").flatMap(decodeCursor)
    if params.get("offset").exists(v => v != "0") then
      Left(Invalid("offset pagination is unsupported; upgrade to cursor pagination"))
    else if params.contains("cursor") && cursor.isEmpty then Left(Invalid("invalid cursor"))
    else Right(Params(q, kinds, sid, since, until, limit, cursor))

  /**
   * 时间界构造（**唯一**解析点，自 `ChatHistorySearchCore` 上抽而来）。
   *
   * 接受 epoch 毫秒 / ISO-8601 / `YYYY-MM-DD HH:MM` / `YYYY-MM-DD`；日期形态按
   * `isEnd` 展开到当天首/末日毫秒（与 agent 工具的既有口径逐字一致，工具侧已改为
   * 委托本方法——同一份词汇表，不允许第二个实现）。
   */
  def parseTimeBound(raw: String, isEnd: Boolean): Either[String, Long] =
    val s = raw.trim
    if s.isEmpty then Left("empty time bound")
    else if s.forall(_.isDigit) then scala.util.Try(s.toLong).toEither.left.map(_ => s"invalid epoch timestamp: $raw")
    else
      scala.util
        .Try(Instant.parse(s).toEpochMilli)
        .orElse(
          scala.util.Try {
            val ldt = LocalDateTime.parse(s, DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"))
            ldt.atZone(ZoneId.systemDefault()).toInstant.toEpochMilli
          }
        )
        .orElse(
          scala.util.Try {
            val ld = LocalDate.parse(s, DateTimeFormatter.ISO_LOCAL_DATE)
            val ldt = if isEnd then ld.atTime(23, 59, 59, 999_000_000) else ld.atStartOfDay()
            ldt.atZone(ZoneId.systemDefault()).toInstant.toEpochMilli
          }
        )
        .toEither
        .left
        .map(_ => s"invalid time format '$raw' (use ISO-8601, 'YYYY-MM-DD', or 'YYYY-MM-DD HH:MM')")

  /**
   * 一条命中的投影（**唯一**形状点）。
   *
   * 字段面 = 前端 `searchQuery.js#normalizeChatHit` 的读面：`sid`/`ord`/`kind`/
   * `ts`/`snippet`/`stableId`/`occurrenceCount` + `extra`（`role`/`mid`/`full`/
   * `fullCapped`/`origin`/`replayable`）。`extra` 原样嵌入（非法/空 ⇒ 空对象，
   * 宽松读法——旧索引体的 extra 可能是任意历史形状，投影层不做校验）。
   */
  def hitJson(h: SearchIndexService.Hit): Json =
    Json.obj(
      "sid" -> h.sid.asJson,
      "ord" -> h.ord.asJson,
      "kind" -> h.kind.asJson,
      "ts" -> h.ts.asJson,
      "snippet" -> h.snippet.asJson,
      "stableId" -> h.stableId.asJson,
      "occurrenceCount" -> h.occurrenceCount.asJson,
      "extra" -> parseExtra(h.extra)
    )

  /**
   * 一次检索的完整应答体（**唯一**形状点）。
   *
   * 旧库残留兜底：改动前入库的 `kind="tool"` 行在会话下次变更重建前可能仍在库，
   * 出结果前一律再过滤（hits 剔除 + total 按页内剔除数减扣）——「不入结果」对
   * 任何查询形状都成立，残留随会话重建自然收敛为零。
   */
  def payloadJson(result: SearchIndexService.QueryResult): Json =
    val staleTools = result.hits.count(_.kind == "tool")
    val hits = result.hits.filter(_.kind != "tool")
    val total = math.max(0, result.total - staleTools)
    Json.obj(
      "hits" -> hits.map(hitJson).asJson,
      "total" -> total.asJson,
      "degraded" -> result.degraded.asJson,
      "indexGeneration" -> result.indexGeneration.asJson,
      "generationChanged" -> result.generationChanged.asJson,
      "nextCursor" -> result.nextCursor.map(encodeCursor).asJson
    )

  /** extra 投影字段：合法 JSON 原样嵌入，非法/空 ⇒ 空对象（宽松读法）。 */
  private def parseExtra(raw: String): Json =
    if raw == null || raw.isEmpty then Json.obj()
    else io.circe.parser.parse(raw).getOrElse(Json.obj())

end ChatSearchSurface
