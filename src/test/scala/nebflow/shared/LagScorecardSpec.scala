package nebflow.shared

import munit.FunSuite

/**
 * 卡顿防回归 A 面（记分卡 + 阈值告警）钉子：
 *  - 五类事件在 5 分钟窗口越阈 ⇒ `reasons` 非空 / `degraded=true`；
 *  - 窗口滑出后恢复不降级（累计 total 保留）；
 *  - 历史分页 p50/p95 与响应字节阈值；
 *  - `emitSweep` 固定前缀 INFO `lag-scorecard:` 恒出、越阈 WARN `lag-alert:` 走
 *    LogRateLimiter 限频（被吞欠账 `suppressed=N` 落在下一行）；
 *  - `healthJson` 键面自洽。
 */
class LagScorecardSpec extends FunSuite:

  private final class Clock(var t: Long):
    def now: Long = t
    def advance(ms: Long): Unit = t += ms

  private def mk(thresholds: LagThresholds = LagThresholds()): (LagScorecard, Clock) =
    val clock = new Clock(1_000_000L)
    (new LagScorecard(thresholds = thresholds, windowMs = 300_000L, nowMs = () => clock.now), clock)

  test("基线：无事件 = 未降级，summary 前缀固定且含全部读数"):
    val (sc, _) = mk()
    assert(!sc.degraded)
    assertEquals(sc.reasons, Nil)
    val line = sc.summaryLine
    assert(line.startsWith("lag-scorecard: degraded=false"), clue(line))
    assert(line.contains("uplinkQueueDepth=0/64"), clue(line))
    assert(line.contains("inboxFull5m=0(total=0)"), clue(line))
    assert(line.contains("reasons=[]"), clue(line))

  test("inboxFull（读数 = 受影响帧数，每帧首次遇满记一次）越阈 + 5 分钟窗口滑出恢复（total 保留）"):
    assertEquals(LagThresholds().inboxFullPer5Min, 20, "阈值 20 沿用（#5379 方案 1：口径对齐为帧后不调阈值）")
    val (sc, clock) = mk()
    (1 to 20).foreach(_ => sc.recordInboxFull())
    assert(!sc.degraded, "==20 恰好不越阈（阈值 20，> 才开始告警）")
    sc.recordInboxFull()
    assert(sc.degraded)
    assertEquals(sc.reasons, List("inboxFull5m=21>20"))
    assertEquals(sc.inboxFullTotal, 21L)
    clock.advance(300_001L)
    assertEquals(sc.inboxFullRecent, 0L, "窗口滑出后近 5 分钟计数归零")
    assertEquals(sc.inboxFullTotal, 21L, "累计 total 不归零")
    assert(!sc.degraded)

  test("NebLink 建连超时 / relay 重连 / 设备掉线各自越阈"):
    val (sc1, _) = mk()
    (1 to 6).foreach(_ => sc1.recordOutboundConnectTimeout())
    assertEquals(sc1.reasons, List("outboundConnectTimeouts5m=6>5"))

    val (sc2, _) = mk()
    (1 to 4).foreach(_ => sc2.recordRelayReconnect())
    assertEquals(sc2.reasons, List("relayReconnects5m=4>3"))

    val (sc3, _) = mk()
    (1 to 6).foreach(_ => sc3.recordDeviceOffline())
    assertEquals(sc3.reasons, List("deviceOffline5m=6>5"))

  test("上行队列深度 ≥ 90% 容量越阈；周期摘除后恢复"):
    val (sc, _) = mk()
    sc.updateUplinkDepth("req-a", 57, 64)
    assert(!sc.degraded, "57/64 = 0.89 < 0.9")
    sc.updateUplinkDepth("req-b", 58, 64)
    assertEquals(sc.uplinkQueueDepth, 58)
    assertEquals(sc.reasons, List("uplinkQueueDepth=58/64"))
    sc.removeUplinkCycle("req-b")
    assertEquals(sc.uplinkQueueDepth, 57)
    assert(!sc.degraded)

  test("上行深度按 lastActivity 衰减：超新鲜窗未刷新的陈旧满队列不再压住读数（#5848 批 5）"):
    val (sc, clock) = mk()
    sc.updateUplinkDepth("stale", 64, 64)
    assertEquals(sc.uplinkQueueDepth, 64)
    clock.advance(LagScorecard.DepthFreshMs + 1L)
    assertEquals(
      sc.uplinkQueueDepth,
      0,
      "陈旧满队列不得永久压住水位（修前全表取 max，一个曾经打满的周期让 /api/neblink/status 永远显示 64/64）"
    )
    sc.updateUplinkDepth("fresh", 10, 64)
    assertEquals(sc.uplinkQueueDepth, 10, "活跃周期照常计入")

  test("历史分页：p50/p95 与最大字节越阈；阈值内不降级"):
    val (sc, _) = mk()
    // 阈值内：[10,20,30,40,50] ms，字节 ≤ 2.5 MiB
    List(10L, 20L, 30L, 40L, 50L).foreach(ms => sc.recordHistoryPage(ms, 1024L))
    val ok = sc.historyStats
    assertEquals(ok.count, 5)
    assertEquals(ok.p50Ms, 30L)
    assertEquals(ok.p95Ms, 50L)
    assertEquals(ok.lastBytes, 1024L)
    assertEquals(ok.maxBytes, 1024L)
    assert(!sc.degraded)

    // p95 超 2000ms ⇒ 降级
    val (slow, _) = mk()
    List(10L, 20L, 30L, 40L, 5000L).foreach(ms => slow.recordHistoryPage(ms, 1024L))
    assertEquals(slow.reasons, List("historyP95Ms=5000>2000"))

    // 响应字节超 160 KiB 回归线（#5848：服务端 128 KiB 页上限 + 封装余量）⇒ 降级
    val (big, _) = mk()
    big.recordHistoryPage(5L, 3L * 1024L * 1024L)
    assertEquals(big.reasons, List("historyMaxBytes=3145728>163840"))

  test("emitSweep：INFO 恒出；越阈 WARN 固定前缀并走 LogRateLimiter 限频（欠账 suppressed）"):
    val (sc, clock) = mk()
    val infos = scala.collection.mutable.ListBuffer.empty[String]
    val warns = scala.collection.mutable.ListBuffer.empty[String]
    val info: String => Unit = s =>
      infos += s; ()
    val warn: String => Unit = s =>
      warns += s; ()

    sc.emitSweep(info, warn)
    assertEquals(infos.toList.size, 1)
    assertEquals(warns.toList, Nil, "未降级不告警")

    (1 to 21).foreach(_ => sc.recordInboxFull())
    sc.emitSweep(info, warn)
    val firstWarn = warns.toList
    assertEquals(firstWarn.size, 1)
    assert(firstWarn.head.startsWith("lag-alert: reasons=inboxFull5m=21>20 suppressed=0"), clue(firstWarn.head))

    // 同一 60s 窗内再扫两次：WARN 被限频吞掉（INFO 摘要照出）
    sc.emitSweep(info, warn)
    sc.emitSweep(info, warn)
    assertEquals(warns.toList.size, 1, "同窗只放行一条 WARN（防告警刷屏）")

    // 下一窗：放行并把被吞计数带出（suppressed=2）
    clock.advance(60_001L)
    sc.emitSweep(info, warn)
    val after = warns.toList
    assertEquals(after.size, 2)
    assert(after.last.contains("suppressed=2"), clue(after.last))
    // 窗口内事件仍在新 5 分钟窗口（仍降级）→ 仍有 reasons
    assert(after.last.contains("inboxFull5m=21>20"), clue(after.last))

  test("healthJson：degraded/reasons/读数/阈值键面自洽"):
    val (sc, _) = mk()
    sc.updateUplinkDepth("r1", 64, 64)
    sc.recordUplinkCoalesced()
    val degradedJson = sc.healthJson
    val c = degradedJson.hcursor
    assertEquals(c.downField("degraded").as[Boolean].toOption, Some(true))
    assertEquals(c.downField("reasons").as[List[String]].toOption, Some(List("uplinkQueueDepth=64/64")))
    assertEquals(c.downField("uplinkQueueDepth").as[Int].toOption, Some(64))
    assertEquals(c.downField("uplinkQueueCapacity").as[Int].toOption, Some(64))
    assertEquals(c.downField("uplinkCoalescedTotal").as[Long].toOption, Some(1L))
    assert(c.downField("thresholds").downField("historyP95Ms").as[Long].toOption.contains(2000L))
    assert(c.downField("history").downField("p95Ms").succeeded)
    assert(c.downField("inboxFull").downField("recent5m").succeeded)
    assert(c.downField("outboundConnectTimeouts").downField("recent5m").succeeded)
    assert(c.downField("relayReconnects").downField("recent5m").succeeded)
    assert(c.downField("deviceOffline").downField("recent5m").succeeded)

    val clean = new LagScorecard(nowMs = () => 1_000_000L).healthJson
    assertEquals(clean.hcursor.downField("degraded").as[Boolean].toOption, Some(false))
    assertEquals(clean.hcursor.downField("reasons").as[List[String]].toOption, Some(Nil))

  test("P1-5 健康面：downlinkQueueDepth/degradedReasons/writeStalls/lastWriteStallAt/portalProtocol/lastPongAgeMs"):
    val (sc, _) = mk()
    sc.updateDownlinkDepth("r1", 12, 64)
    sc.recordWriteStall(1_234_567L)
    assert(sc.writeStallCount == 1L)
    assertEquals(sc.lastWriteStallAt, 1_234_567L)
    sc.setPortalProtocol("v2")
    sc.setLastPongAgeMs(4321L)
    sc.setDegradedFlag("v2-off", true)
    sc.setDegradedFlag("compression-poisoned", true)
    sc.recordDegradedEvent("reasm-timeout")
    val j = sc.healthJson
    val c = j.hcursor
    assertEquals(c.downField("downlinkQueueDepth").as[Int].toOption, Some(12))
    assertEquals(c.downField("downlinkQueueCapacity").as[Int].toOption, Some(64))
    assertEquals(c.downField("writeStalls").as[Long].toOption, Some(1L))
    assertEquals(c.downField("lastWriteStallAt").as[Long].toOption, Some(1_234_567L))
    assertEquals(c.downField("portalProtocol").as[String].toOption, Some("v2"))
    assertEquals(c.downField("lastPongAgeMs").as[Long].toOption, Some(4321L))
    val dr = c.downField("degradedReasons").as[List[String]].toOption.getOrElse(Nil)
    assert(dr.contains("write-stall"), clue(dr))
    assert(dr.contains("v2-off"), clue(dr))
    assert(dr.contains("compression-poisoned"), clue(dr))
    assert(dr.contains("reasm-timeout"), clue(dr))
    sc.setDegradedFlag("v2-off", false)
    assert(!sc.degradedReasons.contains("v2-off"))

end LagScorecardSpec
