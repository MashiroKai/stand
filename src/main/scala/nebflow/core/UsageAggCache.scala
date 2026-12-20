package nebflow.core

import io.circe.generic.semiauto.{deriveDecoder, deriveEncoder}
import io.circe.{Decoder, Encoder}

import java.time.{LocalDateTime, ZoneId}

/**
 * Additive token counters — the merge unit of the incremental aggregate cache.
 *
 * Every field is a plain sum over records, so two disjoint byte ranges of the
 * append-only source merge by component-wise addition (`+`).
 *
 * `costEquivalent` is deliberately NOT a stored field here. Its formula
 * `(input - cacheRead) + (cacheRead * 0.1).toLong` truncates, so
 * `Σ cost(cell) != cost(Σ cell)` — summing per-cell costs accumulates one
 * truncation error per cell. It is exposed as [[costEquivalent]], a method
 * recomputed on merged totals exactly once at the read face — the SINGLE
 * formula implementation (task-4755): [[UsageAggCache.build]] and
 * [[UsageRecordStore.aggregateFull]] both derive top-level and per-bucket
 * cost from it, and the dashboard reads the emitted bucket field.
 */
final case class UsageCounters(
  count: Long,
  input: Long,
  output: Long,
  cacheRead: Long,
  /**
   * 口径（作者裁定 2026-12-19）：`cacheWrite` / `reasoning` 是"供应商上报才记账"的
   * 字段，未上报 = None（面板显示「未上报」而不是 0）。加法合并：None+None=None，
   * 任一侧有值则相加（缺的一侧按 0）。
   */
  cacheWrite: Option[Long] = None,
  reasoning: Option[Long] = None,
  /** 其中 `usageSource=estimated` 的成功调用（计入 total，面板单列）。 */
  estimatedCount: Long = 0L,
  estimatedInput: Long = 0L,
  estimatedOutput: Long = 0L,
  /** `status=failed` 的失败尝试（估算；默认不计入 total，面板单列）。 */
  failedCount: Long = 0L,
  failedInput: Long = 0L,
  failedOutput: Long = 0L
):
  import UsageCounters.sumOpt

  def +(other: UsageCounters): UsageCounters =
    UsageCounters(
      count + other.count,
      input + other.input,
      output + other.output,
      cacheRead + other.cacheRead,
      cacheWrite = sumOpt(cacheWrite, other.cacheWrite),
      reasoning = sumOpt(reasoning, other.reasoning),
      estimatedCount = estimatedCount + other.estimatedCount,
      estimatedInput = estimatedInput + other.estimatedInput,
      estimatedOutput = estimatedOutput + other.estimatedOutput,
      failedCount = failedCount + other.failedCount,
      failedInput = failedInput + other.failedInput,
      failedOutput = failedOutput + other.failedOutput
    )

  /** Billed-token equivalent of the INPUT side: cacheRead bills once at 0.1x. */
  def costEquivalent: Long = (input - cacheRead) + (cacheRead * 0.1).toLong

object UsageCounters:
  val zero: UsageCounters = UsageCounters(0L, 0L, 0L, 0L)
  given Encoder[UsageCounters] = deriveEncoder
  given Decoder[UsageCounters] = deriveDecoder

  private def sumOpt(a: Option[Long], b: Option[Long]): Option[Long] =
    (a, b) match
      case (None, None) => None
      case (Some(x), None) => Some(x)
      case (None, Some(y)) => Some(y)
      case (Some(x), Some(y)) => Some(x + y)

/**
 * One cell of the aggregate cache: a (provider, model, agent, category) tuple inside one
 * local-time hour (the hour key format is the store's `hourKey`).
 *
 * `agent` 是**归属键**（`bot:<id>` / `bot:bot-default` / `subagent` / `small-llm` 站点 id /
 * `temp`），`category` 是第二维（`default` / `subagent` / `small-llm` / `temp` /
 * `system`）——面板按 Bot 拆行、行内展开类别明细就是这两个维度的组合读面。
 *
 * The hour is the time granularity because it is the finest key any query shape
 * needs: `dim=hour` groups by it, `dim=day` groups by its date part, and every
 * other dim only needs it to decide whether a window edge cuts the bucket. A
 * window whose bounds are not hour-aligned is answered by (a) the cells of the
 * hours fully inside the window plus (b) an exact re-read of the (at most two)
 * hours an edge cuts — see `UsageRecordStore.edgeCells`.
 */
final case class UsageAggCell(
  hourKey: String,
  provider: String,
  model: String,
  agent: String,
  category: String,
  counters: UsageCounters
)

object UsageAggCell:
  given Encoder[UsageAggCell] = deriveEncoder
  given Decoder[UsageAggCell] = deriveDecoder

/** Byte range in the source jsonl that covers every **consumed** line of one local hour. */
final case class HourSpan(start: Long, end: Long)

object HourSpan:
  given Encoder[HourSpan] = deriveEncoder
  given Decoder[HourSpan] = deriveDecoder

/**
 * How far the cache has consumed the append-only source.
 *
 * `byteOffset` (end of the last complete line consumed) is the primary watermark.
 * Timestamps cannot serve as one: the live corpus has 43 rows below a
 * already-seen maximum (max backstep 1511 ms), so "ts <= W is final" is false.
 * `headDigest`/`tailDigest` are 64 KiB digests of `[0, min(64Ki, W))` and
 * `[max(0, W - 64Ki), W)` — the V4 in-place-rewrite probe.
 */
final case class UsageAggWatermark(
  byteOffset: Long,
  lineCount: Long,
  droppedLines: Long,
  maxTimestamp: Long,
  headDigest: String,
  tailDigest: String
)

object UsageAggWatermark:
  given Encoder[UsageAggWatermark] = deriveEncoder
  given Decoder[UsageAggWatermark] = deriveDecoder

/**
 * On-disk form of the persisted aggregate (`<baseDir>/usage-agg-v1.json`), the
 * durable half of the token-panel incremental fix.
 *
 * Invariants: `cells` is sorted by (hourKey, provider, model, agent); every cell
 * hour key has an entry in `hourSpans`; `hourSpans` bounds are byte offsets inside
 * `[0, watermark.byteOffset]`. Violations are treated as corruption (V6) and the
 * cache is rebuilt from the source.
 */
final case class UsageAggCacheFile(
  schemaVersion: Int,
  timezoneId: String,
  watermark: UsageAggWatermark,
  cells: List[UsageAggCell],
  hourSpans: Map[String, HourSpan]
)

object UsageAggCacheFile:
  given Encoder[UsageAggCacheFile] = deriveEncoder
  given Decoder[UsageAggCacheFile] = deriveDecoder

/**
 * Pure half of the incremental aggregate cache: key derivation, cell/span merge,
 * window classification and the aggregate builder. No IO — every function here is
 * directly unit-testable (and is what the equivalence spec drives).
 */
object UsageAggCache:

  /**
   * 缓存 schema。**6**（token 用量记账完整性批 2026-12-19）：`UsageCounters` 增加
   * `cacheWrite`/`reasoning`（Option：未上报 = null）、`estimated*`（usageSource=estimated
   * 的成功调用）与 `failed*`（status=failed 的失败尝试，默认不计入 total）分列；
   * 旧缓存（≤5）在 schema 闸处判为过期 ⇒ 整份重建（重建前旧缓存文件原样保留为
   * `usage-agg-v1.json.v<old>.bak` 备份，不删）。
   *
   * 5（D1 归位批 2026-12-17）：canvas 文档会话（`ask-*`）归 temp 第三类——归属键口径
   * 从 `bot:bot-default` 改为 `temp`（category=temp），旧缓存里已落的 ask- 桶仍按旧口径。
   *
   * 4（按 Bot 拆分 + 类别第二维批）：`UsageAggCell` 增加 `category` 列、归属键口径
   * 改为 `bot:<id>`。
   */
  val SchemaVersion: Int = 6

  /**
   * provider 别名表（集中维护；**读时归一、不改写 jsonl**——历史行保持原字节）。
   * 键按小写匹配；历史键 `Zai` 与 `z.ai` 是同一供应商 zhipu 的分裂键（12-15～12-18），
   * 归一后 `dim=provider` 不再拆行、provider 过滤不漏行。
   */
  val ProviderAliases: Map[String, String] = Map(
    "zai" -> "zhipu",
    "z.ai" -> "zhipu"
  )

  /** 读时归一的 provider 名（未登记的保持去空白后的原样，不猜来源）。 */
  def canonicalProvider(raw: String): String =
    val p = Option(raw).map(_.trim).filter(_.nonEmpty).getOrElse(UnknownProvider)
    ProviderAliases.getOrElse(p.toLowerCase, p)

  /** The dimensions `aggregate` accepts (anything else falls back to totals only). */
  val Dims: Set[String] = Set("provider", "model", "provider_model", "agent", "category", "hour", "day")

  /** 缺 provider 的历史行/桶键占位（解码容错口径，不猜来源）。 */
  val UnknownProvider: String = "unknown"

  /**
   * `dim=provider_model` 的桶键：`provider/model`（缺 provider ⇒ `unknown/model`）。
   * 增量路径（cell → build）与全量路径（record → aggregateFull）共用这一条拼法，
   * 保证两条路径逐字一致；`dim=model` 的裸模型名旧语义保持不变。
   *
   * 假设：provider 名不含 `/`（模型名可含 `/`）。若遇到含 `/` 的 provider，
   * 键仍按首个 `/` 切分（= 第一个片段/余下片段），前端同口径拆回；不猜来源。
   */
  def providerModelKey(provider: String, model: String): String =
    val p = Option(provider).map(_.trim).filter(_.nonEmpty).getOrElse(UnknownProvider)
    s"$p/$model"

  /** 用量类别（第二维）词汇。 */
  val CategoryDefault = "default"
  val CategorySubagent = "subagent"
  val CategorySmallLlm = "small-llm"
  val CategoryTemp = "temp"
  val CategorySystem = "system"

  /** 根会话的归属 Bot（`bot-default` = 平台默认 Bot；历史行里记成 `Nebula`）。 */
  val RootSessionBotId: String = nebflow.core.BotTaskIsolation.DefaultBotId

  /** 根会话归属键。 */
  val RootSessionKey: String = s"bot:$RootSessionBotId"

  /** 临时会话归属键（单独成行，不混进任何 Bot）。 */
  val TempSessionKey: String = CategoryTemp

  private val UuidPattern = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$".r

  private val AuxiliarySiteIds: Set[String] =
    nebflow.llm.kernel.KernelCallSites.all
      .filter(_ != nebflow.llm.kernel.KernelCallSites.MainAgent)
      .map(_.id.toLowerCase)
      .toSet

  private val SubagentLegacyAgents: Set[String] = Set(
    "stand",
    "nebflow",
    "kernel",
    "node",
    "project-dispatcher",
    "dispatcher",
    "general",
    "subagent",
    "executor"
  )

  private def classifyAuxiliarySite(raw: String): Option[String] =
    val s = raw.trim
    if s.isEmpty then None
    else
      val lower = s.toLowerCase
      if AuxiliarySiteIds.contains(lower) then Some(lower)
      else if lower.startsWith("delegate-card:") then Some(nebflow.llm.kernel.KernelCallSites.DelegateCardDigest.id)
      else None

  private def classifyAgentOrSessionToken(raw: String): Option[String] =
    val s = raw.trim
    if s.isEmpty then None
    else
      val lower = s.toLowerCase
      if lower.startsWith("delegate-") ||
        lower.startsWith("subagent-") ||
        lower.startsWith("dispatcher-") ||
        lower.startsWith("dag-") ||
        lower.startsWith("node-") ||
        lower.startsWith("kernel-") ||
        SubagentLegacyAgents.contains(lower)
      then Some(ModelRoles.SubagentWire)
      else if lower.startsWith("bot-sess-") then Some(s"bot:${s.drop("bot-sess-".length)}")
      else if lower.startsWith("bot:") then Some(s"bot:${s.drop("bot:".length)}")
      else if lower.startsWith("temp-") then Some(TempSessionKey)
      else if lower.startsWith("ask-") then Some(TempSessionKey) // D1：canvas 文档会话 = temp 第三类
      else if lower == "nebula" ||
        lower == "main" ||
        lower == ModelRoles.BotDefaultSlot ||
        UuidPattern.matches(lower)
      then Some(RootSessionKey)
      else None

  /** 归属 Bot ID 的规范拼写（去空白；空 = None）。 */
  private def normalizeBotId(raw: Option[String]): Option[String] =
    raw.map(_.trim).filter(_.nonEmpty).map { id =>
      if id.toLowerCase.startsWith("bot:") then id.drop("bot:".length) else id
    }

  /**
   * Canonicalize a usage record into (归属键, 类别) —— 按 Bot 拆分的两个正交维。
   *
   * 归属键（`agent` 维）：
   *   - 辅助 kernel 调用点（`delegate-card-digest` / `session-auto-title` / `cold-pre-compact` …）
   *     → 该站点 id（面板就此展开明细）；
   *   - 子智能体 → `subagent`；临时会话（`temp-*` 与 canvas 文档会话 `ask-*`，temp
   *     三类：普通 / 绑定 / 文档）→ `temp`（单独成行，不混进任何 Bot）；
   *   - 有 `botId` 的行 → `bot:<id>`；根会话（历史记成 `Nebula` / `main` /
   *     UUID 会话）→ `bot:bot-default`；`bot-sess-<id>` → `bot:<id>`。
   *
   * 类别（第二维）按 `usageClass` 归一：旧值 `main` / `bot` ⇒ `default`；追不到归属
   * ⇒ `system`（面板把 `system` 归到「未归属」）。
   */
  def canonicalize(
    agent: String,
    sessionId: Option[String],
    usageClass: Option[String],
    siteId: Option[String],
    botId: Option[String]
  ): (String, String) =
    val normalizedSite = siteId.map(_.trim).filter(_.nonEmpty)
    val normalizedClass = usageClass.map(_.trim.toLowerCase).filter(_.nonEmpty)
    val providedBotId = normalizeBotId(botId)
    val auxSiteKey = normalizedSite
      .flatMap(classifyAuxiliarySite)
      .orElse(classifyAuxiliarySite(agent))
      .orElse(sessionId.flatMap(classifyAuxiliarySite))
    normalizedClass match
      case Some(ModelRoles.SmallLlmWire) =>
        (
          normalizedSite
            .flatMap(classifyAuxiliarySite)
            .orElse(normalizedSite)
            .orElse(auxSiteKey)
            .getOrElse(ModelRoles.SmallLlmWire),
          CategorySmallLlm
        )
      case Some(ModelRoles.SubagentWire) => (ModelRoles.SubagentWire, CategorySubagent)
      case Some("temp") => (TempSessionKey, CategoryTemp)
      case Some("system") => (agent.trim, CategorySystem)
      case Some("default") | Some("bot") | Some("main") =>
        (defaultKey(agent, sessionId, providedBotId), CategoryDefault)
      case _ =>
        auxSiteKey match
          case Some(site) => (site, CategorySmallLlm)
          case None =>
            val token = sessionId.flatMap(classifyAgentOrSessionToken).orElse(classifyAgentOrSessionToken(agent))
            token match
              case Some(ModelRoles.SubagentWire) => (ModelRoles.SubagentWire, CategorySubagent)
              case Some(TempSessionKey) => (TempSessionKey, CategoryTemp)
              case Some(_) => (defaultKey(agent, sessionId, providedBotId), CategoryDefault)
              case None =>
                if agent.trim.isEmpty then ("", CategorySystem)
                else (agent.trim, CategorySystem)
  end canonicalize

  def canonicalize(r: LlmUsageRecord): (String, String) =
    canonicalize(r.agent, r.sessionId, r.usageClass, r.siteId, r.botId)

  /** 类别（第二维）。 */
  def canonicalCategory(r: LlmUsageRecord): String = canonicalize(r)._2

  /**
   * 归属键。历史行（无 `botId`）按 agent/session 推断：`Nebula` / `main` / 主会话
   * UUID → `bot:bot-default`；`temp-*` 与 canvas 文档会话 `ask-*` → `temp`；
   * `bot-sess-<id>` / `bot:<id>` → `bot:<id>`；`delegate-*` → `subagent`（未归属子智能体）。
   */
  def canonicalAgent(r: LlmUsageRecord): String = canonicalize(r)._1

  def canonicalAgent(agent: String, sessionId: Option[String]): String =
    canonicalize(agent, sessionId, None, None, None)._1

  def canonicalAgent(
    agent: String,
    sessionId: Option[String],
    usageClass: Option[String],
    siteId: Option[String]
  ): String =
    canonicalize(agent, sessionId, usageClass, siteId, None)._1

  /** `default` 类别的归属键：显式 `botId` 优先，其次会话/agent 推断，根会话归默认 Bot。 */
  private def defaultKey(agent: String, sessionId: Option[String], providedBotId: Option[String]): String =
    providedBotId
      .map(id => s"bot:$id")
      .orElse {
        sessionId
          .flatMap(classifyAgentOrSessionToken)
          .filter(_ != TempSessionKey)
          .orElse(classifyAgentOrSessionToken(agent).filter(_ != TempSessionKey))
      }
      .getOrElse(RootSessionKey)

  private val HourKeyPattern = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}$".r

  /**
   * Local-time hour key — byte-for-byte the format the full-recompute path uses
   * (`UsageRecordStore.hourKey`); the equivalence spec pins the two together.
   */
  def hourKey(ts: Long, zone: ZoneId): String =
    val z = java.time.ZonedDateTime.ofInstant(java.time.Instant.ofEpochMilli(ts), zone)
    f"${z.getYear}%04d-${z.getMonthValue}%02d-${z.getDayOfMonth}%02dT${z.getHour}%02d"

  /** Day key of a cell: the date part of its hour key (same local calendar). */
  def dayKey(hourKey: String): String = hourKey.take(10)

  def isHourKey(s: String): Boolean = HourKeyPattern.matches(s)

  /** Local epoch-millis bounds `[start, end)` of an hour key. */
  def hourBounds(hourKey: String, zone: ZoneId): (Long, Long) =
    val y = hourKey.substring(0, 4).toInt
    val mo = hourKey.substring(5, 7).toInt
    val d = hourKey.substring(8, 10).toInt
    val h = hourKey.substring(11, 13).toInt
    val start = LocalDateTime.of(y, mo, d, h, 0, 0).atZone(zone)
    (start.toInstant.toEpochMilli, start.plusHours(1).toInstant.toEpochMilli)

  def countersOf(r: LlmUsageRecord): UsageCounters =
    if r.status == LlmUsageRecord.StatusFailed then
      // 失败尝试：估算记录，单列且默认不计入 total（作者裁定 4）。
      UsageCounters(
        count = 0L,
        input = 0L,
        output = 0L,
        cacheRead = 0L,
        failedCount = 1L,
        failedInput = math.max(0L, r.inputTokens.toLong),
        failedOutput = math.max(0L, r.outputTokens.toLong)
      )
    else
      val estimated = r.usageSource == LlmUsageRecord.UsageSourceEstimated
      val in = math.max(0L, r.inputTokens.toLong)
      val out = math.max(0L, r.outputTokens.toLong)
      UsageCounters(
        count = 1L,
        input = in,
        output = out,
        cacheRead = math.max(0L, r.cacheReadTokens.toLong),
        cacheWrite = r.cacheWriteTokens,
        reasoning = r.reasoningTokens,
        estimatedCount = if estimated then 1L else 0L,
        estimatedInput = if estimated then in else 0L,
        estimatedOutput = if estimated then out else 0L
      )

  def cellOf(r: LlmUsageRecord, hourKey: String): UsageAggCell =
    val (key, category) = canonicalize(r)
    // 读时归一 provider（别名表），历史 jsonl 不改写
    UsageAggCell(hourKey, canonicalProvider(r.provider), r.model, key, category, countersOf(r))

  /** Merge two disjoint cell tables (prefix + delta); output order is the on-disk invariant. */
  def mergeCells(base: List[UsageAggCell], delta: List[UsageAggCell]): List[UsageAggCell] =
    val acc = scala.collection.mutable.LinkedHashMap.empty[(String, String, String, String, String), UsageCounters]
    def add(c: UsageAggCell): Unit =
      val k = (c.hourKey, c.provider, c.model, c.agent, c.category)
      acc.update(k, acc.getOrElse(k, UsageCounters.zero) + c.counters)
    base.foreach(add)
    delta.foreach(add)
    acc.toList
      .sortBy { case ((h, p, m, a, cat), _) => (h, p, m, a, cat) }
      .map { case ((h, p, m, a, cat), c) => UsageAggCell(h, p, m, a, cat, c) }

  /** Merge two span tables: the union of the byte ranges carrying each hour key. */
  def mergeSpans(base: Map[String, HourSpan], delta: Map[String, HourSpan]): Map[String, HourSpan] =
    val acc = scala.collection.mutable.LinkedHashMap.empty[String, HourSpan]
    def add(k: String, s: HourSpan): Unit =
      acc.update(
        k,
        acc.get(k) match
          case Some(o) => HourSpan(math.min(o.start, s.start), math.max(o.end, s.end))
          case None => s
      )
    base.foreach { case (k, s) => add(k, s) }
    delta.foreach { case (k, s) => add(k, s) }
    acc.toMap

  private def fullyInside(hourKey: String, from: Option[Long], to: Option[Long], zone: ZoneId): Boolean =
    val (hs, he) = hourBounds(hourKey, zone)
    from.forall(hs >= _) && to.forall(he <= _)

  private def intersects(hourKey: String, from: Option[Long], to: Option[Long], zone: ZoneId): Boolean =
    val (hs, he) = hourBounds(hourKey, zone)
    from.forall(he > _) && to.forall(hs < _)

  /**
   * Cells that answer the window on their own: their hour lies fully inside
   * `[from, to)`, so every record in them satisfies the time predicate.
   */
  def interiorCells(
    cache: UsageAggCacheFile,
    from: Option[Long],
    to: Option[Long],
    zone: ZoneId
  ): List[UsageAggCell] =
    if from.isEmpty && to.isEmpty then cache.cells
    else cache.cells.filter(c => fullyInside(c.hourKey, from, to, zone))

  /**
   * Hour keys a window edge cuts: they have consumed lines, they intersect the
   * window, and they are not fully inside it. Their cells must be replaced (not
   * supplemented) by an exact re-read, otherwise the partial hour would be
   * counted with records outside the window.
   */
  def edgeHours(
    hours: Iterable[String],
    from: Option[Long],
    to: Option[Long],
    zone: ZoneId
  ): List[String] =
    if from.isEmpty && to.isEmpty then Nil
    else
      hours.iterator
        .filter(h => intersects(h, from, to, zone) && !fullyInside(h, from, to, zone))
        .toList
        .sorted

  /**
   * Build the aggregate from ready-to-sum cells. Mirrors the full-recompute path
   * exactly: filter (equality on provider/model/agent) → group by dim → sort by key
   * → totals → cost recomputed on the merged totals.
   *
   * `dim=category` 是**第二维**读面：面板展开某个 Bot 行时带 `agent=<归属键>` 过滤
   * 再加 `dim=category`，得到该 Bot 的类别明细（default / subagent / small-llm …）。
   */
  def build(
    cells: Iterable[UsageAggCell],
    dim: Option[String],
    provider: Option[String],
    model: Option[String],
    agent: Option[String]
  ): UsageAggregate =
    val providerFilter = provider.map(canonicalProvider)
    val filtered = cells.filter { c =>
      providerFilter.forall(_ == canonicalProvider(c.provider)) &&
      model.forall(_ == c.model) && agent.forall(_ == c.agent)
    }
    val dimKey: UsageAggCell => String = dim.map(_.toLowerCase) match
      case Some("provider") => c => canonicalProvider(c.provider)
      case Some("model") => c => c.model
      case Some("provider_model") => c => providerModelKey(canonicalProvider(c.provider), c.model)
      case Some("agent") => c => c.agent
      case Some("category") => c => c.category
      case Some("hour") => c => c.hourKey
      case Some("day") => c => dayKey(c.hourKey)
      case _ => _ => "" // totals only
    val buckets: List[UsageBucket] = dim match
      case Some(d) if Dims.contains(d.toLowerCase) =>
        filtered
          .groupBy(dimKey)
          .toList
          .sortBy(_._1)
          .map { case (key, cs) =>
            val t = cs.foldLeft(UsageCounters.zero)(_ + _.counters)
            UsageBucket.fromCounters(key, t)
          }
      case _ => Nil
    val total = filtered.foldLeft(UsageCounters.zero)(_ + _.counters)
    val costEquivalent = total.costEquivalent
    UsageAggregate.fromCounters(total, costEquivalent, buckets)
  end build

end UsageAggCache

/** Diagnostics of the persisted cache — the deterministic performance readings (J-P1/J-P2). */
final case class UsageCacheDiagnostics(
  cachePath: String,
  cacheFileExists: Boolean,
  schemaVersion: Int,
  timezoneId: String,
  byteOffset: Long,
  lineCount: Long,
  droppedLines: Long,
  maxTimestamp: Long,
  cellCount: Int,
  hourCount: Int,
  sourceSize: Long,
  /**
   * Source bytes consumed by the most recent source-advancing `ensureCache` (a full
   * rebuild or an R2 delta merge). A cache hit consumes nothing but does not clear this
   * value, so the reading describes the last actual advance; use [[totalSourceBytes]]
   * (which must not grow across warm requests) to judge J-P2.
   */
  lastDeltaBytes: Long,
  /** Source bytes consumed by this store instance in total (the lock/single-flight reading). */
  totalSourceBytes: Long,
  /** Times the cache layer threw and the request was served by the full recompute. */
  fallbacks: Long,
  /** `loadAll` calls (whole-ledger reads) — 0 growth over warm requests is the anti-fake judge. */
  fullPathCalls: Long,
  /** Bytes read by whole-ledger reads. */
  fullPathBytes: Long,
  /** Full rebuilds performed by this store instance (V1–V7 exceptions only). */
  rebuilds: Long,
  /** Incremental merges performed by this store instance. */
  increments: Long,
  /** `ensureCache` calls answered without touching the source content. */
  hits: Long
)
