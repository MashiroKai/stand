package nebflow.core.search.chat

import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.search.SearchIndexService

/**
 * 对话检索面**同一查询构造 + 同一结果形状**的服务端验收（聊天检索统一批2，
 * 2026-12-13；scope #4630「统一检索面」）。
 *
 * 本文件钉的是 [[ChatSearchSurface]] 的对外契约，不是某个调用方的实现细节：
 *
 *   ① 参数面（[[ChatSearchSurface.fromParamMap]]）——`GET /api/search/chat` 的路由
 *      与 agent 的历史检索时间界都过这一份。拒绝语义是**已发布的对外契约**
 *     （真分页只认 cursor），改了就是破坏调用方；
 *   ② 游标编解码（[[ChatSearchSurface.encodeCursor]] / `decodeCursor`）——编码只有
 *      一处，已发出的游标必须继续可用；不可伪造（64 hex + 非空代次）；
 *   ③ 结果形状（[[ChatSearchSurface.payloadJson]]）——字段面与前端
 *      `web/js/searchQuery.js#normalizeChatHit` 的读面逐字对齐。
 *
 * 反证：批2 之前这些逻辑分别写在 `ChatSearchRoutes`（内联解析 + 私有 `hitJson`）与
 * `ChatHistorySearchCore`（私有时界解析）里，删掉本对象即回到「同一件事实有好几份
 * 手写副本」的形态——`ChatHistorySearchCore.parseTimeBound` 现在只是委托本对象。
 */
class ChatSearchSurfaceSpec extends FunSuite:

  private def params(pairs: (String, String)*): Map[String, String] = pairs.toMap

  // ── ① 参数面：拒绝语义 = 已发布契约 ────────────────────────────────────

  test("offset 显式非 0 ⇒ 拒绝，并保持既有措辞（真分页只认 cursor）") {
    val out = ChatSearchSurface.fromParamMap(params("q" -> "x", "kinds" -> "message", "offset" -> "25"))
    assertEquals(
      out,
      Left(ChatSearchSurface.Invalid("offset pagination is unsupported; upgrade to cursor pagination"))
    )
  }

  test("offset=0 视同未设（历史调用方常带它）") {
    val ok = ChatSearchSurface.fromParamMap(params("q" -> "x", "kinds" -> "message", "offset" -> "0"))
    assert(ok.isRight, s"expected Right, got $ok")
  }

  test("cursor 解不出来 ⇒ 拒绝（invalid cursor）") {
    val out = ChatSearchSurface.fromParamMap(params("q" -> "x", "kinds" -> "message", "cursor" -> "not-a-cursor"))
    assertEquals(out, Left(ChatSearchSurface.Invalid("invalid cursor")))
  }

  test("tool 片退役：调用方传入的 tool 一律剥除，其余片原样透传") {
    val Right(p) = ChatSearchSurface.fromParamMap(
      params("q" -> "x", "kinds" -> "message,tool,media")
    ): @unchecked
    assertEquals(p.kinds, List("message", "media"))
  }

  test("limit clamp 到 1..200（与前端 searchQuery.js 同口径）") {
    def limitOf(raw: String): Int =
      ChatSearchSurface.fromParamMap(params("q" -> "x", "kinds" -> "message", "limit" -> raw)).toOption.get.limit
    assertEquals(limitOf("0"), 1)
    assertEquals(limitOf("-9"), 1)
    assertEquals(limitOf("abc"), ChatSearchSurface.DefaultLimit)
    assertEquals(limitOf("9999"), ChatSearchSurface.MaxLimit)
    assertEquals(limitOf("50"), 50)
  }

  test("q 原样 trim；sid/since/until 空值视同缺席") {
    val Right(p) = ChatSearchSurface.fromParamMap(
      params("q" -> "  needle  ", "kinds" -> "message", "sid" -> "", "since" -> "", "until" -> "1764501500000")
    ): @unchecked
    assertEquals(p.q, "needle")
    assertEquals(p.sid, None)
    assertEquals(p.since, None)
    assertEquals(p.until, Some(1764501500000L))
  }

  // ── ② 游标：编码一处、可复现、不可伪造 ────────────────────────────────

  test("cursor 编解码往返逐字段相等（含 rowId）") {
    val c = SearchIndexService.Cursor(1764501500000L, "a" * 64, "gen-1", Some(42L))
    val back = ChatSearchSurface.decodeCursor(ChatSearchSurface.encodeCursor(c))
    assertEquals(back, Some(c))
  }

  test("cursor 不可伪造：stableId 非 64 hex / 代次为空 ⇒ None") {
    val bad64 =
      java.util.Base64.getUrlEncoder
        .withoutPadding()
        .encodeToString("""{"ts":1,"stableId":"zz","indexGeneration":"g"}""".getBytes("UTF-8"))
    assertEquals(ChatSearchSurface.decodeCursor(bad64), None)
    val noGen =
      java.util.Base64.getUrlEncoder
        .withoutPadding()
        .encodeToString(s"""{"ts":1,"stableId":"${"b" * 64}","indexGeneration":""}""".getBytes("UTF-8"))
    assertEquals(ChatSearchSurface.decodeCursor(noGen), None)
    assertEquals(ChatSearchSurface.decodeCursor("!!!not-base64!!!"), None)
  }

  test("带合法 cursor 的请求被接受，且游标原样进参数面") {
    val c = SearchIndexService.Cursor(3L, "c" * 64, "g2", None)
    val Right(p) = ChatSearchSurface.fromParamMap(
      params("q" -> "x", "kinds" -> "message", "cursor" -> ChatSearchSurface.encodeCursor(c))
    ): @unchecked
    assertEquals(p.cursor, Some(c))
  }

  // ── ③ 结果形状：与前端读面逐字对齐 ────────────────────────────────────

  private val hit = SearchIndexService.Hit(
    sid = "s1",
    ord = 7,
    kind = "message",
    ts = 1764501500000L,
    snippet = "命中片段",
    extra =
      """{"role":"assistant","mid":"1764501500000:assistant:deadbeefdeadbeef","full":"完整原文","origin":"archive","replayable":false}""",
    stableId = "d" * 64,
    occurrenceCount = 2
  )

  test("命中投影带齐前端要读的每个键（extra 原样嵌入）") {
    val j = ChatSearchSurface.hitJson(hit)
    val c = j.hcursor
    assertEquals(c.get[String]("sid").toOption, Some("s1"))
    assertEquals(c.get[Int]("ord").toOption, Some(7))
    assertEquals(c.get[String]("kind").toOption, Some("message"))
    assertEquals(c.get[Long]("ts").toOption, Some(1764501500000L))
    assertEquals(c.get[String]("snippet").toOption, Some("命中片段"))
    assertEquals(c.get[String]("stableId").toOption, Some("d" * 64))
    assertEquals(c.get[Int]("occurrenceCount").toOption, Some(2))
    val extra = c.downField("extra")
    assertEquals(extra.get[String]("role").toOption, Some("assistant"))
    assertEquals(extra.get[String]("mid").toOption, Some("1764501500000:assistant:deadbeefdeadbeef"))
    assertEquals(extra.get[String]("full").toOption, Some("完整原文"))
    assertEquals(extra.get[String]("origin").toOption, Some("archive"))
    assertEquals(extra.get[Boolean]("replayable").toOption, Some(false))
  }

  test("合法 JSON 以外的 extra ⇒ 空对象（宽松读法，不炸投影）") {
    val j = ChatSearchSurface.hitJson(hit.copy(extra = "not json"))
    assertEquals(j.hcursor.downField("extra").focus.map(_.isObject), Some(true))
    val empty = ChatSearchSurface.hitJson(hit.copy(extra = ""))
    assertEquals(empty.hcursor.downField("extra").keys.map(_.toList), Some(Nil))
  }

  test("应答体：旧库 tool 残留被剔除且 total 同步减扣（任何查询形状都不出 tool 行）") {
    val result = SearchIndexService.QueryResult(
      hits = List(hit, hit.copy(ord = 8, kind = "tool")),
      total = 2,
      etag = "e1",
      indexGeneration = "g1"
    )
    val payload = ChatSearchSurface.payloadJson(result)
    val hits = payload.hcursor.downField("hits").values.getOrElse(Nil).toList
    assertEquals(hits.length, 1)
    assertEquals(payload.hcursor.get[Int]("total").toOption, Some(1))
    assertEquals(payload.hcursor.get[String]("indexGeneration").toOption, Some("g1"))
    assertEquals(payload.hcursor.get[Boolean]("degraded").toOption, Some(false))
  }

  test("应答体：nextCursor 是 base64url（可被参数面原样吃回去）") {
    val c = SearchIndexService.Cursor(5L, "e" * 64, "g3", Some(1L))
    val payload = ChatSearchSurface.payloadJson(
      SearchIndexService.QueryResult(hits = Nil, total = 0, etag = "e", indexGeneration = "g3", nextCursor = Some(c))
    )
    val cursorStr = payload.hcursor.get[String]("nextCursor").toOption.get
    assertEquals(ChatSearchSurface.decodeCursor(cursorStr), Some(c))
  }

  // ── 时间界：唯一词汇表（agent 工具已委托到此）──────────────────────────

  test("时间界：epoch / ISO / 日期 / 空串 的行为逐条固定") {
    assertEquals(ChatSearchSurface.parseTimeBound("1764501500000", isEnd = false), Right(1764501500000L))
    assertEquals(ChatSearchSurface.parseTimeBound("", isEnd = false), Left("empty time bound"))
    assert(ChatSearchSurface.parseTimeBound("2026-12-13", isEnd = false).isRight)
    assert(ChatSearchSurface.parseTimeBound("2026-12-13 08:30", isEnd = true).isRight)
    assert(ChatSearchSurface.parseTimeBound("2026-12-13T08:30:00Z", isEnd = true).isRight)
    assert(ChatSearchSurface.parseTimeBound("not-a-time", isEnd = false).isLeft)
  }

  test("时间界：同一天的首/末毫秒不同（isEnd 语义没丢）") {
    val start = ChatSearchSurface.parseTimeBound("2026-12-13", isEnd = false).toOption.get
    val end = ChatSearchSurface.parseTimeBound("2026-12-13", isEnd = true).toOption.get
    assert(end - start == 86_399_999L, s"end-start=${end - start}")
  }

  test("参数面产出的 Params 直接就是 RecallEngine.queryChatSearch 的入参形状") {
    // 形状守卫：路由与工具不再各自把参数摊平——一旦 Params 字段被改名/改序，
    // 这条会先红（而不是等到两条调用链各自炸）。
    val Right(p) = ChatSearchSurface.fromParamMap(params("q" -> "x", "kinds" -> "message")): @unchecked
    val call
      : (String, List[String], Option[String], Option[Long], Option[Long], Int, Option[SearchIndexService.Cursor]) =
      (p.q, p.kinds, p.sid, p.since, p.until, p.limit, p.cursor)
    assertEquals(call._1, "x")
    assertEquals(call._2, List("message"))
    assertEquals(call._6, ChatSearchSurface.DefaultLimit)
    assertEquals(call._7, None)
  }
