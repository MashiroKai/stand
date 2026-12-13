/* provider-quota-chip 批（2026-12-13）——供应商套餐额度探测（用户令：「拿 cc-switch 的
 * 实现只做额度探测这一块……让每个 provider 能够显示额度」）。
 *
 * 解析逻辑移植自 cc-switch（farion1231/cc-switch，MIT License，Copyright (c) 2025
 * Jason Young）`src-tauri/src/services/coding_plan.rs` 的智谱 / Kimi / MiniMax 三家
 * （unit 显式分桶、老套餐降级、used_ratio 补桶等边界全部同源）；判决语义同
 * `usage_http.rs`（401/403 = 鉴权拒绝；2xx 之外的其它状态或非法 JSON = 确定性失败）。
 * LiteLLM 腿为本仓自研：`GET {origin}/key/info` 是 LiteLLM Proxy 的标准端点
 * （docs.litellm.ai），对虚拟 key 开放的部署可直接读出 spend / max_budget /
 * budget_duration（2026-12-13 对 api.llm.ustc.edu.cn 实测通过）。
 *
 * 形态照 [[ProviderModelProbe]] 同族：JDK HttpClient（`HttpFaces.outboundSystemProxy10s`
 * ——出站必经 nebflow.net，AGENTS.md 出站网络层纪律）、15s 有界诊断超时、错误面
 * 全量脱敏（key 材料的任何出现抹成 ***，Authorization 头永不进日志/错误面）。
 *
 * 探测端点**永远挂在 baseUrl 同源**（key 已经在往这个 host 发，额度查询不多送一个域）：
 *   - 智谱    {origin}/api/monitor/usage/quota/limit                    Authorization: 裸 key（2026-12-13 双端实测，无 Bearer）
 *   - Kimi    {coding根归一到 /v1}/usages                               Authorization: Bearer
 *   - MiniMax {origin}/backend/account/token_plan/remains_percent       Authorization: Bearer
 *   - LiteLLM {origin}/key/info                                         Authorization: Bearer（兜底猜测腿：未识别面 404 ⇒ Unsupported）
 */
package nebflow.gateway

import io.circe.Json
import io.circe.syntax.*

private[gateway] object ProviderQuotaProbe:

  /** 有界诊断超时（诊断操作显式有界，同 ProviderModelProbe 纪律；15s：额度面普遍快于补全面）。 */
  val TimeoutMs: Long = 15_000

  sealed trait Verdict extends Product with Serializable

  object Verdict:
    /** 探测成功；snapshot = 归一化额度读数（family / plan / windows[]）。 */
    final case class Ok(snapshot: Json) extends Verdict

    /** 该面无已知额度端点（兜底腿 404 / 非 http(s) 面）——显示侧安静跳过。 */
    case object Unsupported extends Verdict

    /** 确定性失败（非 2xx / 非法 JSON / 传输失败）；`authDenied` = 401/403（key 面问题）。 */
    final case class Failed(detail: String, authDenied: Boolean) extends Verdict

  sealed trait Family extends Product with Serializable

  object Family:
    /** 智谱 coding plan（国内 open.bigmodel.cn / 国际 api.z.ai 同构）。 */
    case object Zhipu extends Family

    /** Kimi Code 套餐（api.kimi.com | api.kimi.ai 且路径以 /coding 开头）。 */
    case object KimiCoding extends Family

    /** MiniMax M/Token Plan（api.minimaxi.com | api.minimax.cn | api.minimax.io）。 */
    case object MiniMax extends Family

    /** LiteLLM Proxy 兜底猜测腿（未识别面尝试 /key/info；404 ⇒ Unsupported）。 */
    case object LiteLlm extends Family

  /** 窗口种类单源（前端 locale 按这些词面取标签）。 */
  private object WindowKinds:
    val FiveHour = "five_hour"
    val Weekly = "weekly"
    val MonthlyTools = "monthly_tools"
    val MonthlyTotal = "monthly_total"
    val MonthlyCode = "monthly_code"
    val Budget = "budget"

  // ── 地址识别（纯函数面）──────────────────────────────────────────────

  /** base URL 的 host（小写、去尾点）。非法/无 host = None。 */
  private def hostLabel(baseUrl: String): Option[String] =
    try Option(java.net.URI.create(baseUrl.trim).getHost).map(_.trim.toLowerCase.stripSuffix("."))
    catch case _: Exception => None

  /**
   * host 标签边界匹配（host == p 或 host 以 ".p" 结尾；cc-switch 同源，防子串伪造域：
   * api.bigmodel.cn.evil.com 不匹配 bigmodel.cn）。
   */
  private def hostIs(host: Option[String], patterns: String*): Boolean =
    host.exists(h => patterns.exists(p => h == p || h.endsWith(s".$p")))

  /** base URL 的 path（小写；无 scheme 也可取；剥查询串与片段）。 */
  private def pathOf(baseUrl: String): String =
    val lower = baseUrl.trim.toLowerCase
    val afterScheme = lower.indexOf("://") match
      case -1 => lower
      case i => lower.substring(i + 3)
    afterScheme.dropWhile(_ != '/').takeWhile(c => c != '?' && c != '#')

  /** scheme://host[:port]（非常规端口保留；探测端点全挂同源）。 */
  private def originOf(baseUrl: String): Option[String] =
    try
      val uri = java.net.URI.create(baseUrl.trim)
      for
        scheme <- Option(uri.getScheme) if scheme == "https" || scheme == "http"
        host <- Option(uri.getHost)
      yield
        val default = if scheme == "https" then 443 else 80
        val port = Option(uri.getPort).filter(p => p > 0 && p != default)
        s"$scheme://$host${port.map(p => s":$p").getOrElse("")}"
    catch case _: Exception => None

  /**
   * 家族识别（零出网）。识别不中的面一律落 LiteLlm 兜底猜测腿——同源 /key/info
   * 404 即 Unsupported，不猜出同源之外。
   */
  def detectFamily(baseUrl: String): Family =
    val host = hostLabel(baseUrl)
    val path = pathOf(baseUrl)
    if hostIs(host, "bigmodel.cn", "z.ai") then Family.Zhipu
    else if hostIs(host, "api.kimi.com", "api.kimi.ai") && path.startsWith("/coding") then Family.KimiCoding
    else if hostIs(host, "api.minimaxi.com", "api.minimax.cn", "api.minimax.io") then Family.MiniMax
    else Family.LiteLlm

  /**
   * 探测端点拼装（同源）。Kimi coding 根统一归一到带 /v1（cc-switch 同源：
   * ANTHROPIC_BASE_URL 不带 /v1 的写法直接拼 /usages 会 404）。
   */
  def endpointFor(family: Family, baseUrl: String): Option[String] =
    originOf(baseUrl).map { origin =>
      family match
        case Family.Zhipu => s"$origin/api/monitor/usage/quota/limit"
        case Family.MiniMax => s"$origin/backend/account/token_plan/remains_percent"
        case Family.LiteLlm => s"$origin/key/info"
        case Family.KimiCoding =>
          val path = pathOf(baseUrl).replaceAll("/+$", "")
          val root = if path.endsWith("/v1") then s"$origin$path" else s"$origin$path/v1"
          s"$root/usages"
    }

  /** 鉴权头（智谱额度接口吃裸 key，无 Bearer 前缀——2026-12-13 双端实测；其余 Bearer）。 */
  def authHeaders(family: Family, apiKey: String): List[(String, String)] =
    family match
      case Family.Zhipu => List("Authorization" -> apiKey)
      case _ => List("Authorization" -> s"Bearer $apiKey")

  // ── 归一化解析（纯函数面；各家的「坑」全部收在这里）─────────────────

  private def clampPercent(p: Double): Double = math.max(0.0, math.min(100.0, p))

  private def windowJson(kind: String, percent: Option[Double], resetAtMs: Option[Long]): Json =
    Json.obj(
      "kind" -> kind.asJson,
      "usedPercent" -> percent.map(clampPercent).asJson,
      "resetAt" -> resetAtMs.asJson
    )

  /**
   * 智谱 TOKENS_LIMIT/CREDIT_LIMIT 的 unit 显式分桶（cc-switch 同源）：unit 3 = 5 小时窗，
   * unit 6 = 周窗。不能按 resetTime 排序代替——周期末尾周窗会比 5h 窗更早重置，
   * 时间排序必然把两桶标反。
   */
  private def zhipuWindowKind(unit: Option[Long]): Option[String] = unit match
    case Some(3) => Some(WindowKinds.FiveHour)
    case Some(6) => Some(WindowKinds.Weekly)
    case _ => None

  /** ISO-8601 → epoch ms（LiteLLM budget_reset_at 是带偏移的 ISO 串；智谱/Kimi/MiniMax 是毫秒数）。 */
  private def isoToMs(iso: String): Option[Long] =
    try Some(java.time.Instant.parse(iso.trim).toEpochMilli)
    catch
      case _: Exception =>
        try Some(java.time.OffsetDateTime.parse(iso.trim).toInstant.toEpochMilli)
        catch case _: Exception => None

  /**
   * 智谱额度响应 → 归一化快照。
   *  - TOKENS_LIMIT/CREDIT_LIMIT（百分比窗）：unit 显式分桶优先；兜底启发式（unit 缺失/
   *    不识别）= 无重置时间者优先归 5h 桶（5h 桶在 0% 等状态可能没有 reset），其余按
   *    重置升序填空位。老套餐（2026-02-12 前订阅）只回 1 条，自然降级为仅 five_hour。
   *  - TIME_LIMIT（月度工具调用：search-prime/web-reader/zread 等）：带绝对计数
   *    （usage=总额、currentValue=已用），percentage 缺席时自 used/limit 补算。
   */
  def parseZhipu(body: Json): Option[Json] =
    val c = body.hcursor
    for limits <- c.downField("data").downField("limits").as[List[Json]].toOption
    yield
      val plan = c.downField("data").downField("level").as[String].toOption

      var fiveHour: Option[(Option[Long], Double)] = None
      var weekly: Option[(Option[Long], Double)] = None
      val unclassified = scala.collection.mutable.ListBuffer[(Option[Long], Double)]()
      limits.foreach { l =>
        val cur = l.hcursor
        val tpe = cur.downField("type").as[String].toOption.getOrElse("")
        val isTokenish = tpe.equalsIgnoreCase("TOKENS_LIMIT") || tpe.equalsIgnoreCase("CREDIT_LIMIT")
        if isTokenish then
          val entry = (
            cur.downField("nextResetTime").as[Long].toOption,
            cur.downField("percentage").as[Double].toOption.getOrElse(0.0)
          )
          zhipuWindowKind(cur.downField("unit").as[Long].toOption) match
            case Some(WindowKinds.FiveHour) if fiveHour.isEmpty => fiveHour = Some(entry)
            case Some(WindowKinds.Weekly) if weekly.isEmpty => weekly = Some(entry)
            case _ => unclassified += entry
      }
      unclassified.toList
        .sortBy(e => (e._1.isDefined, e._1.getOrElse(Long.MaxValue)))
        .foreach { e =>
          if fiveHour.isEmpty then fiveHour = Some(e)
          else if weekly.isEmpty then weekly = Some(e)
        }

      val windows = scala.collection.mutable.ListBuffer[Json]()
      fiveHour.foreach(e => windows += windowJson(WindowKinds.FiveHour, Some(e._2), e._1))
      weekly.foreach(e => windows += windowJson(WindowKinds.Weekly, Some(e._2), e._1))
      limits
        .find(l => l.hcursor.downField("type").as[String].toOption.getOrElse("").equalsIgnoreCase("TIME_LIMIT"))
        .foreach { l =>
          val cur = l.hcursor
          val used = cur.downField("currentValue").as[Double].toOption
          val total = cur.downField("usage").as[Double].toOption
          val pct = cur.downField("percentage").as[Double].toOption
          val reset = cur.downField("nextResetTime").as[Long].toOption
          (used, total) match
            case (Some(u), Some(t)) if t > 0 =>
              windows += Json.obj(
                "kind" -> WindowKinds.MonthlyTools.asJson,
                "usedPercent" -> clampPercent(pct.getOrElse(u / t * 100.0)).asJson,
                "resetAt" -> reset.asJson,
                "used" -> u.asJson,
                "limit" -> t.asJson
              )
            case _ => () // 结构不齐就不出这条窗口（不编造）
        }

      Json.obj(
        "family" -> "zhipu".asJson,
        "plan" -> plan.asJson,
        "windows" -> windows.toList.asJson
      )

  /**
   * Kimi Code 套餐响应 → 归一化快照。三个形状并存（cc-switch 同源）：
   *  - limits[].detail.limit/remaining = 5 小时窗（老+新套餐都有）；
   *  - usage.limit/remaining = 周窗；
   *  - 新套餐 usages.used_ratio 比例字段（limit_5h / limit_7d / limit_month_total /
   *    limit_month_code）只补上面两腿缺失的档位（老计数字段的 ratio 曾回 0，优先信绝对计数）。
   */
  def parseKimi(body: Json): Option[Json] =
    val c = body.hcursor
    val windows = scala.collection.mutable.LinkedHashMap[String, (Option[Double], Option[Long])]()
    c.downField("limits").as[List[Json]].toOption.foreach { limits =>
      limits.foreach { l =>
        l.hcursor.downField("detail").as[Json].toOption.foreach { detail =>
          for
            limit <- detail.hcursor.downField("limit").as[Double].toOption if limit > 0
            remain <- detail.hcursor.downField("remaining").as[Double].toOption
          do
            val pct = (limit - remain).max(0.0) / limit * 100.0
            if !windows.contains(WindowKinds.FiveHour) then
              windows(WindowKinds.FiveHour) = (Some(pct), detail.hcursor.downField("resetTime").as[Long].toOption)
        }
      }
    }
    c.downField("usage").as[Json].toOption.foreach { usage =>
      (for
        limit <- usage.hcursor.downField("limit").as[Double].toOption if limit > 0
        remain <- usage.hcursor.downField("remaining").as[Double].toOption
      yield
        val pct = (limit - remain).max(0.0) / limit * 100.0
        (pct, usage.hcursor.downField("resetTime").as[Long].toOption)
      ).foreach { case (pct, reset) => windows(WindowKinds.Weekly) = (Some(pct), reset) }
    }
    val ratioFields = List(
      WindowKinds.FiveHour -> "limit_5h",
      WindowKinds.Weekly -> "limit_7d",
      WindowKinds.MonthlyTotal -> "limit_month_total",
      WindowKinds.MonthlyCode -> "limit_month_code"
    )
    c.downField("usages").as[Json].toOption.foreach { us =>
      ratioFields.foreach { case (kind, field) =>
        if !windows.contains(kind) then
          us.hcursor.downField(field).as[Json].toOption.foreach { entry =>
            for ratio <- entry.hcursor.downField("used_ratio").as[Double].toOption if ratio >= 0 && ratio.isFinite
            do windows(kind) = (Some(ratio * 100.0), entry.hcursor.downField("reset_time").as[Long].toOption)
          }
      }
    }
    Some(
      Json.obj(
        "family" -> "kimi".asJson,
        "plan" -> Option.empty[String].asJson,
        "windows" -> windows.map { case (kind, (pct, reset)) => windowJson(kind, pct, reset) }.toList.asJson
      )
    )

  /**
   * MiniMax M/Token Plan 响应 → 归一化快照。百分比是 `"8%"` 字符串；窗口状态
   * 1 正常 / 2 已用尽 / 3 无此限制（3 = 不出这条窗口）。
   */
  def parseMiniMax(body: Json): Option[Json] =
    val c = body.hcursor
    if !c.downField("base_resp").downField("status_code").as[Int].toOption.contains(0) then None
    else
      for
        remains <- c.downField("model_remains").as[List[Json]].toOption
        m <- remains.headOption
      yield
        val windows = scala.collection.mutable.ListBuffer[Json]()
        def pctString(raw: Option[String]): Option[Double] =
          raw.flatMap(s => scala.util.Try(s.stripSuffix("%").trim.toDouble).toOption)
        def addWindow(status: Option[Int], pct: Option[Double], reset: Option[Long], kind: String): Unit =
          status match
            case Some(1) => windows += windowJson(kind, Some(pct.getOrElse(0.0)), reset)
            case Some(2) => windows += windowJson(kind, Some(100.0), reset)
            case _ => () // 3 或缺失 = 无此限制面（不编造）
        addWindow(
          m.hcursor.downField("current_interval_status").as[Int].toOption,
          pctString(m.hcursor.downField("current_interval_used_percent").as[String].toOption),
          m.hcursor.downField("end_time").as[Long].toOption,
          WindowKinds.FiveHour
        )
        addWindow(
          m.hcursor.downField("current_weekly_status").as[Int].toOption,
          pctString(m.hcursor.downField("current_weekly_used_percent").as[String].toOption),
          m.hcursor.downField("weekly_end_time").as[Long].toOption,
          WindowKinds.Weekly
        )
        Json.obj(
          "family" -> "minimax".asJson,
          "plan" -> Option.empty[String].asJson,
          "windows" -> windows.toList.asJson
        )

  /**
   * LiteLLM /key/info 响应 → 归一化快照。spend = 本预算周期已用；max_budget +
   * budget_duration（如 "24h"）在场即预算窗；budget_reset_at 是 ISO 串。
   * 平台多层预算窗（budget_limits[] × budget_limits_usage.<duration>.current_spend，
   * 2026-12-14 UTSC 实测：3h/$30 + 12h/$70 两层叠在 key 预算 24h/$100 之上）各自
   * 成窗，窗口带 duration 字段（前端预算窗直接以 "3h"/"12h"/"24h" 为标签）。
   * 排序 = duration 升序（短窗最紧、最该显眼）；无 duration 读数的窗垫后。
   */
  def parseLitellm(body: Json): Option[Json] =
    val c = body.hcursor
    for info <- c.downField("info").as[Json].toOption
    yield
      val windows = scala.collection.mutable.ListBuffer[Json]()
      val spend = info.hcursor.downField("spend").as[Double].toOption
      val budget = info.hcursor.downField("max_budget").as[Double].toOption
      val duration = info.hcursor.downField("budget_duration").as[String].toOption
      val resetMs = info.hcursor.downField("budget_reset_at").as[String].toOption.flatMap(isoToMs)
      (spend, budget) match
        case (Some(s), Some(b)) if b > 0 =>
          windows += Json.obj(
            "kind" -> WindowKinds.Budget.asJson,
            "duration" -> duration.asJson,
            "usedPercent" -> clampPercent(s / b * 100.0).asJson,
            "resetAt" -> resetMs.asJson,
            "used" -> s.asJson,
            "limit" -> b.asJson
          )
        case (Some(s), _) =>
          windows += Json.obj(
            "kind" -> WindowKinds.Budget.asJson,
            "duration" -> duration.asJson,
            "usedPercent" -> Json.Null,
            "resetAt" -> resetMs.asJson,
            "used" -> s.asJson
          )
        case _ => () // 无 spend 读数 = 无额度面（不编造）
      // 平台多层预算窗（UTSC 3h/12h 腿）：limits 给 duration/限额/重置，usage 给已用。
      val limits = info.hcursor.downField("budget_limits").as[List[Json]].toOption.getOrElse(Nil)
      val usage = info.hcursor.downField("budget_limits_usage").as[Json].toOption
      limits.foreach { lim =>
        val dur = lim.hcursor.downField("budget_duration").as[String].toOption
        val max = lim.hcursor.downField("max_budget").as[Double].toOption
        val reset = lim.hcursor.downField("reset_at").as[String].toOption.flatMap(isoToMs)
        val used =
          for
            u <- usage
            d <- dur
            slot <- u.hcursor.downField(d).as[Json].toOption
            sp <- slot.hcursor.downField("current_spend").as[Double].toOption
          yield sp
        (used, max) match
          case (Some(u), Some(m)) if m > 0 =>
            windows += Json.obj(
              "kind" -> WindowKinds.Budget.asJson,
              "duration" -> dur.asJson,
              "usedPercent" -> clampPercent(u / m * 100.0).asJson,
              "resetAt" -> reset.asJson,
              "used" -> u.asJson,
              "limit" -> m.asJson
            )
          case (Some(u), _) =>
            windows += Json.obj(
              "kind" -> WindowKinds.Budget.asJson,
              "duration" -> dur.asJson,
              "usedPercent" -> Json.Null,
              "resetAt" -> reset.asJson,
              "used" -> u.asJson
            )
          case _ => () // 无已用读数 = 不编造窗
      }
      // duration 升序（"3h" < "12h" < "24h" 按小时数；None 垫后，稳定保序）。
      val durHours = (s: Option[String]) => s.flatMap(d => """(\d+)h""".r.findFirstMatchIn(d).map(_.group(1).toInt))
      val ordered = windows.toList
        .sortBy(w => durHours(w.hcursor.downField("duration").as[String].toOption))(using Ordering.Option[Int])
      Json.obj(
        "family" -> "litellm".asJson,
        "plan" -> Option.empty[String].asJson,
        "windows" -> ordered.asJson,
        "totalSpend" -> info.hcursor.downField("total_spend").as[Double].toOption.asJson,
        "budgetDuration" -> duration.asJson
      )

  // ── 出站探测（有界一击）──────────────────────────────────────────────

  /** 生产入口（15s 有界等待预算）。 */
  def call(baseUrl: String, apiKey: String): Verdict = call(baseUrl, apiKey, TimeoutMs)

  /** 显式等待上限形态（spec 缝；生产恒走上方入口）。 */
  def call(baseUrl: String, apiKey: String, timeoutMs: Long): Verdict =
    if baseUrl.trim.isEmpty then Verdict.Unsupported
    else if apiKey.trim.isEmpty then Verdict.Failed("未配置 API Key，无法查询额度", authDenied = false)
    else
      val family = detectFamily(baseUrl)
      endpointFor(family, baseUrl) match
        case None => Verdict.Unsupported
        case Some(url) =>
          try
            val builder = java.net.http.HttpRequest
              .newBuilder()
              .uri(java.net.URI.create(url))
              .timeout(java.time.Duration.ofMillis(timeoutMs))
              .header("Accept", "application/json")
              .GET()
            authHeaders(family, apiKey).foreach { case (k, v) => builder.header(k, v) }
            val client = nebflow.net.HttpFaces.httpClient(nebflow.net.HttpFaces.outboundSystemProxy10s)
            val response = client.send(builder.build(), java.net.http.HttpResponse.BodyHandlers.ofString())
            val status = response.statusCode()
            val body = Option(response.body()).getOrElse("")
            if status == 401 || status == 403 then
              Verdict.Failed(
                ProviderModelProbe.sanitize(s"Authentication failed (HTTP $status)", apiKey),
                authDenied = true
              )
            else if status == 404 && family == Family.LiteLlm then
              // 兜底腿 404 = 该网关没有 /key/info 面 ⇒ 本仓不支持该面的额度显示。
              Verdict.Unsupported
            else if status < 200 || status >= 300 then
              Verdict.Failed(
                ProviderModelProbe.sanitize(s"API error (HTTP $status): ${body.take(200)}", apiKey),
                authDenied = false
              )
            else
              io.circe.parser.parse(body) match
                case Left(err) =>
                  Verdict.Failed(
                    ProviderModelProbe.sanitize(s"Failed to parse response: ${err.message}", apiKey),
                    authDenied = false
                  )
                case Right(json) =>
                  val parsed = family match
                    case Family.Zhipu => parseZhipu(json)
                    case Family.KimiCoding => parseKimi(json)
                    case Family.MiniMax => parseMiniMax(json)
                    case Family.LiteLlm => parseLitellm(json)
                  parsed match
                    case Some(snapshot) => Verdict.Ok(snapshot)
                    case None =>
                      Verdict.Failed("响应结构不符合预期（该面无额度读数）", authDenied = false)
          catch
            case e: java.net.http.HttpTimeoutException =>
              Verdict.Failed(nebflow.shared.DiagnosisWait.detail(timeoutMs), authDenied = false)
            case e: InterruptedException =>
              Thread.currentThread().interrupt()
              Verdict.Failed("interrupted", authDenied = false)
            case e: Exception =>
              Verdict.Failed(
                ProviderModelProbe.sanitize(ProviderModelProbe.transportDetail(e), apiKey),
                authDenied = false
              )

end ProviderQuotaProbe
