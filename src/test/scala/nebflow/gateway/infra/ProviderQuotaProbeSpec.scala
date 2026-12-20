package nebflow.gateway.infra

import io.circe.parser.parse
import nebflow.gateway.*

/**
 * provider-quota-chip 批（2026-12-13）spec——供应商套餐额度探测的纯函数面 +
 * 真实 HTTP 一击（本地 stub，127.0.0.1 随机端口）。fixtures 全部取自真实形状：
 *  - 智谱国内 max 套餐 = 2026-12-13 对 open.bigmodel.cn 实测响应（max 套餐、新
 *    套餐双 TOKENS_LIMIT + TIME_LIMIT）；
 *  - Kimi / 老套餐智谱 / MiniMax / LiteLLM = cc-switch coding_plan.rs 解析语义 +
 *    MiniMax 官方文档 + api.llm.ustc.edu.cn（LiteLLM）实测形状；
 * 钉死的面：unit 显式分桶（不可按 resetTime 排序代替）、老套餐降级、host 边界
 * 匹配（子串伪造域不命中）、智谱裸 key 鉴权头、兜底腿 404 ⇒ Unsupported、错误面脱敏。
 */
class ProviderQuotaProbeSpec extends munit.FunSuite:

  private def json(s: String): io.circe.Json = parse(s).fold(err => fail(s"bad fixture json: ${err.message}"), identity)

  // ── 1. 地址识别 ──────────────────────────────────────────────

  test("detectFamily: 四族命中") {
    assertEquals(
      ProviderQuotaProbe.detectFamily("https://open.bigmodel.cn/api/anthropic/"),
      ProviderQuotaProbe.Family.Zhipu
    )
    assertEquals(ProviderQuotaProbe.detectFamily("https://api.z.ai/api/anthropic/"), ProviderQuotaProbe.Family.Zhipu)
    assertEquals(
      ProviderQuotaProbe.detectFamily("https://api.kimi.com/coding/v1"),
      ProviderQuotaProbe.Family.KimiCoding
    )
    assertEquals(ProviderQuotaProbe.detectFamily("https://api.kimi.ai/coding/"), ProviderQuotaProbe.Family.KimiCoding)
    assertEquals(ProviderQuotaProbe.detectFamily("https://api.minimax.cn/v1/"), ProviderQuotaProbe.Family.MiniMax)
    assertEquals(ProviderQuotaProbe.detectFamily("https://api.minimax.io/v1/"), ProviderQuotaProbe.Family.MiniMax)
    assertEquals(ProviderQuotaProbe.detectFamily("https://api.minimaxi.com/v1/"), ProviderQuotaProbe.Family.MiniMax)
    // 未识别面（LiteLLM 部署、未知中转）= 兜底猜测腿
    assertEquals(ProviderQuotaProbe.detectFamily("https://api.llm.ustc.edu.cn/v1/"), ProviderQuotaProbe.Family.LiteLlm)
  }

  test("detectFamily: host 标签边界——子串伪造域不命中") {
    assertEquals(
      ProviderQuotaProbe.detectFamily("https://api.bigmodel.cn.evil.com/api/anthropic/"),
      ProviderQuotaProbe.Family.LiteLlm
    )
    assertEquals(ProviderQuotaProbe.detectFamily("https://evil.com/?x=bigmodel.cn"), ProviderQuotaProbe.Family.LiteLlm)
    assertEquals(
      ProviderQuotaProbe.detectFamily("https://bigmodel.cn.evil.com/api/anthropic/"),
      ProviderQuotaProbe.Family.LiteLlm
    )
  }

  test("detectFamily: Kimi 开放平台端点（非 /coding 面）不认套餐腿") {
    assertEquals(ProviderQuotaProbe.detectFamily("https://api.moonshot.cn/v1/"), ProviderQuotaProbe.Family.LiteLlm)
    assertEquals(ProviderQuotaProbe.detectFamily("https://api.kimi.com/v1/"), ProviderQuotaProbe.Family.LiteLlm)
  }

  // ── 2. 端点拼装与鉴权头 ──────────────────────────────────────

  test("endpointFor: 全族同源拼装，Kimi coding 根归一到 /v1") {
    assertEquals(
      ProviderQuotaProbe.endpointFor(ProviderQuotaProbe.Family.Zhipu, "https://open.bigmodel.cn/api/anthropic/"),
      Some("https://open.bigmodel.cn/api/monitor/usage/quota/limit")
    )
    assertEquals(
      ProviderQuotaProbe.endpointFor(ProviderQuotaProbe.Family.KimiCoding, "https://api.kimi.com/coding/"),
      Some("https://api.kimi.com/coding/v1/usages")
    )
    assertEquals(
      ProviderQuotaProbe.endpointFor(ProviderQuotaProbe.Family.KimiCoding, "https://api.kimi.ai/coding/v1/"),
      Some("https://api.kimi.ai/coding/v1/usages")
    )
    assertEquals(
      ProviderQuotaProbe.endpointFor(ProviderQuotaProbe.Family.MiniMax, "https://api.minimax.cn/v1/"),
      Some("https://api.minimax.cn/backend/account/token_plan/remains_percent")
    )
    assertEquals(
      ProviderQuotaProbe.endpointFor(ProviderQuotaProbe.Family.LiteLlm, "https://api.llm.ustc.edu.cn/v1/"),
      Some("https://api.llm.ustc.edu.cn/key/info")
    )
    assertEquals(ProviderQuotaProbe.endpointFor(ProviderQuotaProbe.Family.Zhipu, "ftp://x"), None)
  }

  test("authHeaders: 智谱=裸 key（实测无 Bearer），其余 Bearer") {
    assertEquals(
      ProviderQuotaProbe.authHeaders(ProviderQuotaProbe.Family.Zhipu, "k1"),
      List("Authorization" -> "k1")
    )
    assertEquals(
      ProviderQuotaProbe.authHeaders(ProviderQuotaProbe.Family.KimiCoding, "k2"),
      List("Authorization" -> "Bearer k2")
    )
    assertEquals(
      ProviderQuotaProbe.authHeaders(ProviderQuotaProbe.Family.LiteLlm, "k3"),
      List("Authorization" -> "Bearer k3")
    )
  }

  // ── 3. 解析面（真实 fixtures）────────────────────────────────

  test("parseZhipu: 新套餐 max（2026-12-13 实测形状）——unit 分桶 + 月度工具绝对计数") {
    val body = json("""{"code":200,"msg":"操作成功","data":{"limits":[
        {"type":"TIME_LIMIT","unit":5,"number":1,"usage":4000,"currentValue":512,"remaining":3488,"percentage":12,"nextResetTime":1797649038983,
         "usageDetails":[{"modelCode":"search-prime","usage":265},{"modelCode":"web-reader","usage":247}]},
        {"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":4,"nextResetTime":1797186268728},
        {"type":"TOKENS_LIMIT","unit":6,"number":1,"percentage":22,"nextResetTime":1797357479984}],
        "level":"max"},"success":true}""")
    val snapshot = ProviderQuotaProbe.parseZhipu(body).getOrElse(fail("should parse"))
    val c = snapshot.hcursor
    assertEquals(c.downField("family").as[String], Right("zhipu"))
    assertEquals(c.downField("plan").as[Option[String]], Right(Some("max")))
    val windows = c.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    val kinds = windows.map(_.hcursor.downField("kind").as[String].getOrElse(""))
    assertEquals(kinds, List("five_hour", "weekly", "monthly_tools"))
    def pctOf(i: Int): Double = windows(i).hcursor.downField("usedPercent").as[Double].getOrElse(-1)
    assertEquals(pctOf(0), 4.0)
    assertEquals(pctOf(1), 22.0)
    assertEquals(windows(0).hcursor.downField("resetAt").as[Long], Right(1797186268728L))
    assertEquals(windows(2).hcursor.downField("used").as[Double], Right(512.0))
    assertEquals(windows(2).hcursor.downField("limit").as[Double], Right(4000.0))
  }

  test("parseZhipu: 老套餐单 TOKENS_LIMIT 降级为仅 five_hour") {
    val body = json("""{"code":200,"msg":"操作成功","data":{"limits":[
        {"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":2,"nextResetTime":1774967594803},
        {"type":"TIME_LIMIT","unit":5,"number":1,"usage":1000,"currentValue":0,"remaining":1000,"percentage":0,"nextResetTime":1776664808974}],
        "level":"pro"},"success":true}""")
    val snapshot = ProviderQuotaProbe.parseZhipu(body).getOrElse(fail("should parse"))
    val windows = snapshot.hcursor.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    assertEquals(windows.map(_.hcursor.downField("kind").as[String].getOrElse("")), List("five_hour", "monthly_tools"))
  }

  test("parseZhipu: unit 缺失时兜底启发式（无重置时间者归 5h 桶，其余按重置升序）") {
    val body = json("""{"code":200,"msg":"操作成功","data":{"limits":[
        {"type":"TOKENS_LIMIT","percentage":10,"nextResetTime":2000},
        {"type":"TOKENS_LIMIT","percentage":5}],"level":"lite"},"success":true}""")
    val snapshot = ProviderQuotaProbe.parseZhipu(body).getOrElse(fail("should parse"))
    val windows = snapshot.hcursor.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    assertEquals(windows.map(_.hcursor.downField("kind").as[String].getOrElse("")), List("five_hour", "weekly"))
    assertEquals(windows(0).hcursor.downField("usedPercent").as[Double], Right(5.0))
    assertEquals(windows(1).hcursor.downField("usedPercent").as[Double], Right(10.0))
  }

  test("parseKimi: 绝对计数腿 + usages.used_ratio 补桶（月总/月编码）") {
    val body = json("""{"limits":[{"detail":{"limit":100,"remaining":80,"resetTime":1797186268728}}],
        "usage":{"limit":200,"remaining":150,"resetTime":1797357479984},
        "usages":{"limit_month_total":{"used_ratio":0.5,"reset_time":1797649038983},
                  "limit_month_code":{"used_ratio":0.25,"reset_time":1797649038983}}}""")
    val snapshot = ProviderQuotaProbe.parseKimi(body).getOrElse(fail("should parse"))
    val windows = snapshot.hcursor.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    val kinds = windows.map(_.hcursor.downField("kind").as[String].getOrElse(""))
    assertEquals(kinds, List("five_hour", "weekly", "monthly_total", "monthly_code"))
    assertEquals(windows(0).hcursor.downField("usedPercent").as[Double], Right(20.0))
    assertEquals(windows(1).hcursor.downField("usedPercent").as[Double], Right(25.0))
    assertEquals(windows(2).hcursor.downField("usedPercent").as[Double], Right(50.0))
    assertEquals(windows(3).hcursor.downField("usedPercent").as[Double], Right(25.0))
  }

  test("parseMiniMax: 百分比字符串 + 窗口状态（1 正常 / 3 无限制面跳过）") {
    val body = json("""{"model_remains":[{"model_name":"general",
        "current_interval_used_percent":"8%","current_interval_total_percent":"100%","current_interval_status":1,
        "end_time":1796731215319,"remains_time":1553506,
        "current_weekly_used_percent":"19%","current_weekly_status":1,
        "weekly_end_time":1797274352477,"weekly_remains_time":544690664}],
        "base_resp":{"status_code":0,"status_msg":"success"}}""")
    val snapshot = ProviderQuotaProbe.parseMiniMax(body).getOrElse(fail("should parse"))
    val windows = snapshot.hcursor.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    assertEquals(windows.map(_.hcursor.downField("kind").as[String].getOrElse("")), List("five_hour", "weekly"))
    assertEquals(windows(0).hcursor.downField("usedPercent").as[Double], Right(8.0))
    assertEquals(windows(1).hcursor.downField("usedPercent").as[Double], Right(19.0))
  }

  test("parseMiniMax: 窗口状态 2 = 100%，3 = 窗口缺席；非 0 status_code = None") {
    val body2 = json("""{"model_remains":[{"current_interval_used_percent":"100%","current_interval_status":2,
        "end_time":1796731215319}],"base_resp":{"status_code":0}}""")
    val snapshot2 = ProviderQuotaProbe.parseMiniMax(body2).getOrElse(fail("should parse"))
    val windows2 = snapshot2.hcursor.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    assertEquals(windows2.map(_.hcursor.downField("usedPercent").as[Double].getOrElse(-1)), List(100.0))
    val body3 = json("""{"model_remains":[{}],"base_resp":{"status_code":0}}""")
    val windows3 = ProviderQuotaProbe
      .parseMiniMax(body3)
      .getOrElse(fail("should parse"))
      .hcursor
      .downField("windows")
      .as[List[io.circe.Json]]
      .getOrElse(Nil)
    assertEquals(windows3, Nil)
    assert(ProviderQuotaProbe.parseMiniMax(json("""{"base_resp":{"status_code":1016}}""")).isEmpty)
  }

  test("parseLitellm: spend/max_budget → budget 窗（ISO resetAt 转 ms；2026-12-13 UTSC 实测形状）") {
    val body = json("""{"key":"sk-JL8e-***","info":{"key_name":"sk-...","key_alias":"BA25007106_94838649770",
        "spend":63.34,"total_spend":660.76,"max_budget":100.0,"budget_duration":"24h",
        "budget_reset_at":"2026-12-13T16:00:00+00:00","expires":"2053-11-04T05:47:14.132000+00:00"}}""")
    val snapshot = ProviderQuotaProbe.parseLitellm(body).getOrElse(fail("should parse"))
    val c = snapshot.hcursor
    assertEquals(c.downField("family").as[String], Right("litellm"))
    val windows = c.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    assertEquals(windows.map(_.hcursor.downField("kind").as[String].getOrElse("")), List("budget"))
    assertEquals(
      windows(0).hcursor.downField("usedPercent").as[Double].map(v => math.round(v * 10) / 10.0),
      Right(63.3)
    )
    assertEquals(windows(0).hcursor.downField("used").as[Double], Right(63.34))
    assertEquals(windows(0).hcursor.downField("limit").as[Double], Right(100.0))
    assertEquals(windows(0).hcursor.downField("resetAt").as[Long], Right(1797177600000L))
    assertEquals(c.downField("totalSpend").as[Option[Double]], Right(Some(660.76)))
    assertEquals(c.downField("budgetDuration").as[Option[String]], Right(Some("24h")))
  }

  test("parseLitellm: 无预算字段（spend-only）= budget 窗无百分比；无 spend = 零窗口") {
    val body1 = json("""{"info":{"spend":12.5,"total_spend":30.0}}""")
    val s1 = ProviderQuotaProbe.parseLitellm(body1).getOrElse(fail("should parse"))
    val w1 = s1.hcursor.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    assertEquals(w1.map(_.hcursor.downField("usedPercent").as[Option[Double]].getOrElse(None)), List(None))
    assertEquals(w1(0).hcursor.downField("used").as[Double], Right(12.5))
    val s2 = ProviderQuotaProbe.parseLitellm(json("""{"info":{"max_budget":100.0}}""")).getOrElse(fail("should parse"))
    assertEquals(s2.hcursor.downField("windows").as[List[io.circe.Json]].getOrElse(Nil), Nil)
  }

  test("parseLitellm: 平台多层预算窗（budget_limits 3h/12h + key 预算 24h）→ 三窗 duration 升序；2026-12-14 UTSC 实测形状") {
    val body = json("""{"info":{"spend":35.56,"total_spend":705.71,"max_budget":100.0,"budget_duration":"24h",
        "budget_reset_at":"2026-12-14T16:00:00+00:00",
        "budget_limits":[
          {"reset_at":"2026-12-14T03:00:00+08:00","max_budget":30.0,"budget_duration":"3h"},
          {"reset_at":"2026-12-14T12:00:00+08:00","max_budget":70.0,"budget_duration":"12h"}],
        "budget_limits_usage":{"3h":{"current_spend":30.0002},"12h":{"current_spend":30.0002}}}}""")
    val snapshot = ProviderQuotaProbe.parseLitellm(body).getOrElse(fail("should parse"))
    val windows = snapshot.hcursor.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    // 三窗齐：duration 升序（3h 最紧最显眼 → 12h → 24h）
    assertEquals(
      windows.map(_.hcursor.downField("duration").as[Option[String]].toOption.getOrElse(None)),
      List(Some("3h"), Some("12h"), Some("24h"))
    )
    assertEquals(windows.map(_.hcursor.downField("kind").as[String].getOrElse("")), List("budget", "budget", "budget"))
    // 3h 窗：30.0002/30 → clamp 100；12h 窗 43%；24h 窗 35.56%
    assertEquals(
      windows(0).hcursor.downField("usedPercent").as[Double].map(v => math.round(v * 10) / 10.0),
      Right(100.0)
    )
    assertEquals(windows(0).hcursor.downField("limit").as[Double], Right(30.0))
    assertEquals(
      windows(1).hcursor.downField("usedPercent").as[Double].map(v => math.round(v * 10) / 10.0),
      Right(42.9)
    )
    assertEquals(windows(1).hcursor.downField("limit").as[Double], Right(70.0))
    assertEquals(
      windows(2).hcursor.downField("usedPercent").as[Double].map(v => math.round(v * 10) / 10.0),
      Right(35.6)
    )
    // resetAt ISO（带 +08:00 偏移）→ ms；3h 窗 reset = 2026-12-14T03:00:00+08:00
    assert(windows(0).hcursor.downField("resetAt").as[Option[Long]].toOption.flatten.isDefined)
    // 兼容腿：无 budget_limits 字段 = 仅 key 预算窗（旧行为不回归）
    val legacy = ProviderQuotaProbe
      .parseLitellm(json("""{"info":{"spend":1.0,"max_budget":10.0,"budget_duration":"24h"}}"""))
      .getOrElse(fail("should parse"))
    val lw = legacy.hcursor.downField("windows").as[List[io.circe.Json]].getOrElse(Nil)
    assertEquals(lw.length, 1)
    assertEquals(lw(0).hcursor.downField("duration").as[Option[String]], Right(Some("24h")))
  }

  // ── 4. 真实 HTTP 一击（本地 stub）────────────────────────────

  private def withStub[A](handler: com.sun.net.httpserver.HttpExchange => Unit)(f: String => A): A =
    val server = com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0)
    server.createContext(
      "/",
      (exchange) =>
        handler(exchange); exchange.close()
    )
    server.start()
    try f(s"http://127.0.0.1:${server.getAddress.getPort}")
    finally server.stop(0)

  test("call: 未知面 + /key/info 404 = Unsupported（兜底腿零噪声）") {
    withStub({ ex => ex.sendResponseHeaders(404, -1) }) { base =>
      ProviderQuotaProbe.call(base, "sk-live-1") match
        case ProviderQuotaProbe.Verdict.Unsupported => ()
        case other => fail(s"expected Unsupported, got $other")
    }
  }

  test("call: LiteLLM 腿 2xx = Ok 快照（Bearer 头在位）") {
    withStub({ ex =>
      val got = Option(ex.getRequestHeaders.getFirst("Authorization")).getOrElse("")
      assert(got.startsWith("Bearer "), s"litellm 腿必须 Bearer，got=$got")
      val b = """{"info":{"spend":1.0,"max_budget":10.0}}""".getBytes
      ex.getResponseHeaders.add("Content-Type", "application/json")
      ex.sendResponseHeaders(200, b.length)
      ex.getResponseBody.write(b)
    }) { base =>
      ProviderQuotaProbe.call(base, "sk-live-2") match
        case ProviderQuotaProbe.Verdict.Ok(snapshot) =>
          assertEquals(snapshot.hcursor.downField("family").as[String], Right("litellm"))
        case other => fail(s"expected Ok, got $other")
    }
  }

  test("call: 401 = Failed 且 authDenied（错误面脱敏）") {
    withStub({ ex =>
      val b = "denied".getBytes
      ex.sendResponseHeaders(401, b.length)
      ex.getResponseBody.write(b)
    }) { base =>
      ProviderQuotaProbe.call(base, "sk-secret-77") match
        case ProviderQuotaProbe.Verdict.Failed(detail, true) =>
          assertEquals(detail, "Authentication failed (HTTP 401)")
        case other => fail(s"expected Failed(auth), got $other")
    }
  }

  test("call: 5xx 回显 key 材料 = 脱敏后确定性失败") {
    withStub({ ex =>
      val b = "boom sk-secret-88 boom".getBytes
      ex.sendResponseHeaders(500, b.length)
      ex.getResponseBody.write(b)
    }) { base =>
      ProviderQuotaProbe.call(base, "sk-secret-88") match
        case ProviderQuotaProbe.Verdict.Failed(detail, false) =>
          assert(!detail.contains("sk-secret-88"), "key 材料不得出现在错误面")
          assert(detail.contains("***"))
        case other => fail(s"expected Failed, got $other")
    }
  }

  test("call: 空 key = 确定性失败（零出网）") {
    ProviderQuotaProbe.call("https://open.bigmodel.cn/api/anthropic/", "  ") match
      case ProviderQuotaProbe.Verdict.Failed(_, false) => ()
      case other => fail(s"expected Failed, got $other")
  }

  test("call: 非 http(s) 面 = Unsupported（零出网）") {
    ProviderQuotaProbe.call("ftp://example.com", "k") match
      case ProviderQuotaProbe.Verdict.Unsupported => ()
      case other => fail(s"expected Unsupported, got $other")
  }
end ProviderQuotaProbeSpec
