package nebflow.core.project

/**
 * 门禁自动分档（台账 #5608，作者裁定 2026-12-20 11:01「全部按推荐做」）：
 *
 *  - 目标线定死可选档集合：平时（autoLand 候选）在「预算 ∧ 引擎硬上限」内已实测档取最严；
 *    发布（保护目标 / 出包列车）走作者确认卡，引擎不自行猜测发布意图（本批不产生发布线决策）。
 *  - 预算缺省 15 分钟、可配置（branch-policy.json `gateBudgetMs`，0 = 不限）；因
 *    `GateTimeoutMs` 硬上限被截断时，决策理由必须标注截断事实（面板原文展示）。
 *  - 确定性规则，不引入模型；耗时数据全部来自本仓真实门检写回（`gateDurationMs`，
 *    耗时记录点 = DeliveryQueueDriver 门检计时），缺档如实 null，绝不写死参照值。
 *
 * 纯函数（无 IO），决策矩阵在 [[GateTieringSpec]] 全覆盖。
 */
object GateTiering:

  /** 门禁档位：严格度递增（快速 < 标准 < 全量）。 */
  sealed abstract class Tier(val id: String, val label: String, val strictness: Int):
    override def toString: String = label

  object Tier:
    case object Fast extends Tier("fast", "快速门", 1)
    case object Standard extends Tier("standard", "标准门", 2)
    case object Full extends Tier("full", "全量门", 3)

    val All: List[Tier] = List(Fast, Standard, Full)

    def fromId(raw: String): Option[Tier] =
      val t = Option(raw).map(_.trim.toLowerCase).getOrElse("")
      All.find(_.id == t)

    /** 执行链可消费的生效档位值域（`auto` = 不固定，由分档决策选）。 */
    val EffectiveIds: Set[String] = All.map(_.id).toSet

  /** 一次分档决策（审计行 `gate-tier-decided` 的字段来源）。 */
  final case class Decision(
    targetLine: String,
    chosenTier: Tier,
    reason: String,
    budgetMs: Long,
    hardCapMs: Long,
    tierDurations: Map[String, Option[Long]]
  )

  /** 实际生效上限：预算（0 = 不限）与引擎硬上限取小。 */
  def capOf(budgetMs: Long, hardCapMs: Long): Long =
    if budgetMs <= 0 then hardCapMs else math.min(budgetMs, hardCapMs)

  /** policy.gateDurationMs → 全档视图（缺档 None，供审计行与面板展示）。 */
  def durationView(gateDurations: Option[Map[String, Long]]): Map[String, Option[Long]] =
    val m = gateDurations.getOrElse(Map.empty)
    Tier.All.map(t => t.id -> m.get(t.id).filter(_ > 0L)).toMap

  /** 人读耗时（理由行 / 面板用）。 */
  def fmtMs(ms: Long): String =
    if ms <= 0 then "不限"
    else if ms % 60000L == 0 then s"${ms / 60000L} 分钟"
    else if ms % 1000L == 0 then s"${ms / 1000L} 秒"
    else f"${ms / 1000.0}%.1f 秒"

  /**
   * 平时线选档：在「预算 ∧ 硬上限」内已实测的档里取最严。
   *  - 无任何已实测档 ⇒ 按登记档执行（首跑写回耗时），理由如实说明；
   *  - 有已实测档但全部超限 ⇒ 取最松的已实测档，理由逐档列出超限事实（降档不静默）；
   *  - 预算超出硬上限（30 分钟 / 不限）⇒ 理由标注「按硬上限执行」的截断事实。
   */
  def decideRoutine(
    budgetMs: Long,
    hardCapMs: Long,
    gateDurations: Option[Map[String, Long]],
    registeredTierId: String
  ): Decision =
    val durations = durationView(gateDurations)
    val cap = capOf(budgetMs, hardCapMs)
    val known = Tier.All.filter(t => durations(t.id).isDefined)
    val eligible = known.filter(t => durations(t.id).exists(_ <= cap))
    val (chosen, baseReason) =
      if eligible.nonEmpty then
        val pick = eligible.maxBy(_.strictness)
        (pick, s"上限 ${fmtMs(cap)}内已实测档取最严")
      else if known.nonEmpty then
        val loosest = known.minBy(_.strictness)
        val facts = known
          .map(t => (t, durations(t.id).getOrElse(0L)))
          .filter((_, ms) => ms > cap)
          .map((t, ms) => s"${t.label} ${fmtMs(ms)} > 上限 ${fmtMs(cap)}")
          .mkString("；")
        (loosest, s"$facts，降${loosest.label}")
      else
        val fallback = Tier.fromId(registeredTierId).getOrElse(Tier.Fast)
        (fallback, s"各档暂无实测耗时，按登记档${fallback.label}执行；首跑后写回耗时")
    val truncNote =
      if budgetMs > hardCapMs then s"；预算 ${fmtMs(budgetMs)} 超出引擎门检硬上限 ${fmtMs(hardCapMs)}，按硬上限执行"
      else if budgetMs <= 0 then s"；预算不限，按引擎硬上限 ${fmtMs(hardCapMs)} 执行"
      else ""
    Decision(
      targetLine = "平时",
      chosenTier = chosen,
      reason = baseReason + truncNote,
      budgetMs = budgetMs,
      hardCapMs = hardCapMs,
      tierDurations = durations
    )
end GateTiering
