package nebflow.agent

import munit.FunSuite

/**
 * P0-d 验收 spec（kill-gate 变更 2026-12-12，design §10.1 / tasks P0-d）。
 *
 * 缺口：旧熔断判据是「`withinTimeRange` 时间窗内重启次数 ≥ maxRestarts」，而一次
 * 「被掐 → 落盘 → 重派 → 又被掐」的真实周期约 10.5 分钟，长于 5 分钟窗 ⇒ 每次重启前
 * 窗里只剩 1 条旧记录 ⇒ **熔断器结构不可达**（12-11 那晚 13 次重启无人拦）。
 *
 * 本 spec 钉新口径：按**连续同形且无新进展**计数；形态变化或出现新进展 ⇒ 清零；
 * 触顶 ⇒ `Trip`（调用方转人工）。时间窗从此只作日志描述，不参与计数。
 */
class RestartBreakerSpec extends FunSuite:

  private val cap = 2 // = 既有 maxRestarts 缺省（行为保持：允许 2 次自动重启，第 3 次触顶）

  test("consecutive same-shape restarts without progress reach the cap and trip") {
    val fp = RestartBreaker.fingerprint("crashed", Some("Subagent"))
    var st = RestartBreaker.State()
    // 第 1 次：新形态 ⇒ 放行
    val (d1, s1) = RestartBreaker.decide(st, fp, progressNow = 100L, cap = cap)
    assertEquals(d1, RestartBreaker.Decision.Allow)
    st = s1
    // 第 2 次：同形且**无新进展**（progress 未推进）⇒ 放行（第 2 次重启）
    val (d2, s2) = RestartBreaker.decide(st, fp, progressNow = 100L, cap = cap)
    assertEquals(d2, RestartBreaker.Decision.Allow)
    st = s2
    // 第 3 次：同形且仍无进展 ⇒ 触顶（转人工）
    val (d3, _) = RestartBreaker.decide(st, fp, progressNow = 100L, cap = cap)
    assertEquals(d3, RestartBreaker.Decision.Trip, "连续同形且无新进展达到上限 ⇒ 转人工")
  }

  test("new progress resets the count (negative control: does not trip on a healthy loop)") {
    val fp = RestartBreaker.fingerprint("crashed", Some("Bash"))
    val (_, s1) = RestartBreaker.decide(RestartBreaker.State(), fp, progressNow = 100L, cap = cap)
    val (_, s2) = RestartBreaker.decide(s1, fp, progressNow = 100L, cap = cap)
    // 出现新进展（正信号推进）⇒ 上一次重启是有效的，欠账清零
    val (d3, s3) = RestartBreaker.decide(s2, fp, progressNow = 5_000L, cap = cap)
    assertEquals(d3, RestartBreaker.Decision.Allow)
    assertEquals(s3.consecutive, 1, "有新进展 ⇒ 计数回到 1")
    // 再次连续同形两次仍然放行（说明没有沿用旧欠账）
    val (d4, s4) = RestartBreaker.decide(s3, fp, progressNow = 5_000L, cap = cap)
    assertEquals(d4, RestartBreaker.Decision.Allow)
    assertEquals(s4.consecutive, 2)
  }

  test("a different shape starts a fresh count") {
    val crashedSubagent = RestartBreaker.fingerprint("crashed", Some("Subagent"))
    val emptyBurn = RestartBreaker.fingerprint("empty-completion", None)
    assertNotEquals(crashedSubagent, emptyBurn, "不同触发/不同在飞工具 = 不同形态")
    var st = RestartBreaker.State()
    var d: RestartBreaker.Decision = RestartBreaker.Decision.Allow
    for _ <- 1 to 5 do
      val (dd, ss) = RestartBreaker.decide(st, crashedSubagent, progressNow = 0L, cap = cap)
      d = dd
      st = ss
    assertEquals(d, RestartBreaker.Decision.Trip, "同一形态确实能触顶（前置条件）")
    val (switched, next) = RestartBreaker.decide(st, emptyBurn, progressNow = 0L, cap = cap)
    assertEquals(switched, RestartBreaker.Decision.Allow, "换形态 ⇒ 放行（不得用旧形态的欠账拦新形态）")
    assertEquals(next.fp, emptyBurn)
    assertEquals(next.consecutive, 1)
  }

  test("a changed in-flight tool is a different shape") {
    val a = RestartBreaker.fingerprint("crashed", Some("Subagent"))
    val b = RestartBreaker.fingerprint("crashed", Some("Bash"))
    assertNotEquals(a, b, "在飞工具名是形态分量之一")
    assertEquals(RestartBreaker.fingerprint("crashed", None), "crashed|-", "无在飞工具记 `-`")
  }

  test("the time window no longer participates: many restarts far apart still trip") {
    // 旧口径：把 3 次重启摊到 1 小时之外就不会触顶（每次窗内只 1 条）。
    // 新口径：时间不进判据 ⇒ 只要同形且无进展，就必须触顶。
    val fp = RestartBreaker.fingerprint("crashed", Some("Subagent"))
    var st = RestartBreaker.State()
    var tripped = false
    for _ <- 1 to 10 do
      val (d, s) = RestartBreaker.decide(st, fp, progressNow = 0L, cap = cap)
      if d == RestartBreaker.Decision.Trip then tripped = true
      st = s
    assert(tripped, "时间跨度不影响计数（design §10.1「时间窗只作日志描述」）")
  }

  test("cap 0 never restarts automatically, even with a fresh shape (legacy maxRestarts=0 preserved)") {
    val fp = RestartBreaker.fingerprint("crashed", Some("Subagent"))
    val (d, s) = RestartBreaker.decide(RestartBreaker.State(), fp, progressNow = 9_999L, cap = 0)
    assertEquals(d, RestartBreaker.Decision.Trip, "maxRestarts=0 的既有语义：任何一次事件都直接走耗尽出口")
    assertEquals(s.consecutive, 1)
  }

  test("cap 1 allows exactly one automatic restart") {
    val fp = RestartBreaker.fingerprint("crashed", None)
    val (d1, s1) = RestartBreaker.decide(RestartBreaker.State(), fp, progressNow = 0L, cap = 1)
    assertEquals(d1, RestartBreaker.Decision.Allow)
    val (d2, _) = RestartBreaker.decide(s1, fp, progressNow = 0L, cap = 1)
    assertEquals(d2, RestartBreaker.Decision.Trip, "第二次同形且无进展 ⇒ 触顶（与旧窗 1 次重启口径一致）")
  }

  test("cleared state starts over (a human click on 'restart it')") {
    val fp = RestartBreaker.fingerprint("crashed", Some("Subagent"))
    var st = RestartBreaker.State()
    for _ <- 1 to 3 do st = RestartBreaker.decide(st, fp, progressNow = 0L, cap = cap)._2
    assertEquals(
      RestartBreaker.decide(st, fp, progressNow = 0L, cap = cap)._1,
      RestartBreaker.Decision.Trip,
      "触顶后进行中"
    )
    val (afterClear, fresh) = RestartBreaker.decide(RestartBreaker.cleared, fp, progressNow = 0L, cap = cap)
    assertEquals(afterClear, RestartBreaker.Decision.Allow, "人显式清零 ⇒ 重新放行")
    assertEquals(fresh.consecutive, 1)
  }
