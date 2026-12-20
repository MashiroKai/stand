package nebflow.core.compact

import munit.FunSuite
import nebflow.shared.CompactThreshold

class CompactThresholdSpec extends FunSuite:

  // 公式（作者令 2026-12-16 00:19）：threshold(cw) = min(256000, floor(cw × 0.9))

  test("1M window → capped at 256000") {
    assertEquals(CompactThreshold.threshold(1000000), 256000)
  }

  test("500k window → capped at 256000") {
    assertEquals(CompactThreshold.threshold(500000), 256000)
  }

  test("320k window → 90% = 288000 capped at 256000") {
    assertEquals(CompactThreshold.threshold(320000), 256000)
  }

  test("boundary: 284444 → 90% floor = 255999 (below cap)") {
    assertEquals(CompactThreshold.threshold(284444), 255999)
  }

  test("boundary: 284445 → 90% floor = 256000 (exactly cap)") {
    assertEquals(CompactThreshold.threshold(284445), 256000)
  }

  test("boundary: 284446 → 90% floor > cap → 256000") {
    assertEquals(CompactThreshold.threshold(284446), 256000)
  }

  test("200k window → 90% = 180000") {
    assertEquals(CompactThreshold.threshold(200000), 180000)
  }

  test("128k window → 90% = 115200") {
    assertEquals(CompactThreshold.threshold(128000), 115200)
  }

  test("100k window → 90% = 90000") {
    assertEquals(CompactThreshold.threshold(100000), 90000)
  }

  test("32k window → 90% = 28800") {
    assertEquals(CompactThreshold.threshold(32000), 28800)
  }

  test("small window uses integer floor (e.g. 10001 × 0.9 = 9000.9 → 9000)") {
    assertEquals(CompactThreshold.threshold(10001), 9000)
  }

  test("non-positive window → 0 (no negative threshold)") {
    assertEquals(CompactThreshold.threshold(0), 0)
    assertEquals(CompactThreshold.threshold(-100), 0)
  }

  test("thresholdRatio is consistent with threshold") {
    assertEquals(CompactThreshold.thresholdRatio(128000), 0.9)
    assertEquals(CompactThreshold.thresholdRatio(1000000), 0.256)
    assertEquals(CompactThreshold.thresholdRatio(0), 0.0)
  }
end CompactThresholdSpec
