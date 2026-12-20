package nebflow.core.project

import munit.FunSuite

/** 自动分档决策矩阵（台账 #5608 2026-12-20）：预算 ∧ 硬上限内已实测档取最严；降档/截断如实标注。 */
class GateTieringSpec extends FunSuite:

  private val HardCap = 20L * 60L * 1000L // 20 分钟（引擎硬上限同数量级，读值在 Driver 侧）
  private val Stand = Map("fast" -> 331000L, "standard" -> 2802000L, "full" -> 3554000L)

  test("decideRoutine: 预算 15 分钟内取最严已实测档 ⇒ 快速门（stand 形态）"):
    val d = GateTiering.decideRoutine(15L * 60L * 1000L, HardCap, Some(Stand), "fast")
    assertEquals(d.chosenTier, GateTiering.Tier.Fast)
    assertEquals(d.targetLine, "平时")
    assert(d.reason.contains("最严"), d.reason)
    assert(!d.reason.contains("超出"), d.reason)

  test("decideRoutine: 全档都在预算内 ⇒ 取最严（全量门）"):
    val short = Map("fast" -> 60000L, "standard" -> 120000L, "full" -> 180000L)
    val d = GateTiering.decideRoutine(15L * 60L * 1000L, HardCap, Some(short), "fast")
    assertEquals(d.chosenTier, GateTiering.Tier.Full)

  test("decideRoutine: 预算 30 分钟被 20 分钟硬上限截断 ⇒ 仍快速门且理由标注截断事实"):
    val d = GateTiering.decideRoutine(30L * 60L * 1000L, HardCap, Some(Stand), "fast")
    assertEquals(d.chosenTier, GateTiering.Tier.Fast)
    assert(d.reason.contains("超出引擎门检硬上限"), d.reason)
    assert(d.reason.contains("按硬上限执行"), d.reason)

  test("decideRoutine: 预算不限（0）⇒ 按硬上限执行并标注"):
    val d = GateTiering.decideRoutine(0L, HardCap, Some(Stand), "fast")
    assertEquals(d.chosenTier, GateTiering.Tier.Fast)
    assert(d.reason.contains("预算不限"), d.reason)

  test("decideRoutine: 各档均超上限 ⇒ 取最松已实测档 + 逐档超限事实（降档不静默）"):
    val slow = Map("fast" -> 21L * 60L * 1000L, "standard" -> 46L * 60L * 1000L)
    val d = GateTiering.decideRoutine(15L * 60L * 1000L, HardCap, Some(slow), "fast")
    assertEquals(d.chosenTier, GateTiering.Tier.Fast)
    assert(d.reason.contains("快速门 21 分钟 > 上限"), d.reason)
    assert(d.reason.contains("标准门 46 分钟 > 上限"), d.reason)

  test("decideRoutine: 部分档有实测 ⇒ 只有已实测档参与（缺档不猜测）"):
    val onlyFull = Map("full" -> 3554000L)
    val d = GateTiering.decideRoutine(15L * 60L * 1000L, HardCap, Some(onlyFull), "standard")
    assertEquals(d.chosenTier, GateTiering.Tier.Full)
    assertEquals(d.tierDurations("fast"), None)
    assertEquals(d.tierDurations("standard"), None)

  test("decideRoutine: 无任何实测耗时 ⇒ 按登记档执行并如实说明"):
    val d = GateTiering.decideRoutine(15L * 60L * 1000L, HardCap, None, "standard")
    assertEquals(d.chosenTier, GateTiering.Tier.Standard)
    assert(d.reason.contains("暂无实测耗时"), d.reason)
    assert(d.reason.contains("首跑后写回"), d.reason)

  test("decideRoutine: 登记档非法 ⇒ 回落快速门"):
    val d = GateTiering.decideRoutine(15L * 60L * 1000L, HardCap, None, "two-tier-format-affected-tests")
    assertEquals(d.chosenTier, GateTiering.Tier.Fast)

  test("capOf: 预算与硬上限取小；0 = 不限"):
    assertEquals(GateTiering.capOf(15L * 60L * 1000L, HardCap), 15L * 60L * 1000L)
    assertEquals(GateTiering.capOf(30L * 60L * 1000L, HardCap), HardCap)
    assertEquals(GateTiering.capOf(0L, HardCap), HardCap)

  test("durationView: 缺档如实 None；非正值视为无实测"):
    val v = GateTiering.durationView(Some(Map("fast" -> 331000L, "standard" -> 0L)))
    assertEquals(v("fast"), Some(331000L))
    assertEquals(v("standard"), None)
    assertEquals(v("full"), None)

  test("Tier.fromId: 大小写宽容 + 未知档 None"):
    assertEquals(GateTiering.Tier.fromId("FAST"), Some(GateTiering.Tier.Fast))
    assertEquals(GateTiering.Tier.fromId("two-tier-format-affected-tests"), None)
    assertEquals(GateTiering.Tier.fromId(null), None)
end GateTieringSpec
