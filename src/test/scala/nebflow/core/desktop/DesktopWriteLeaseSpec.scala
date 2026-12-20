package nebflow.core.desktop

import munit.FunSuite

/*
 * cu-align-1（2026-12-14）· CU 单实例会话独占租约测试（注入时钟；纯内存，零 IO）。
 *
 * 钉死（设计稿 cu-zcode-align-singleton-watch__20261214_013300 §4）：
 *  1. 取锁：空闲 ⇒ blockedCode=None（取锁成功）；他会话活跃持有 ⇒ Some(CU-BUSY)。
 *  2. 续租：本会话已持有 ⇒ None 且刷新空闲钟。
 *  3. 空闲让位：超窗（IdleReleaseMillis）后他会话取锁成功、锁转持。
 *  4. touch：持锁会话刷新空闲钟；他会话 touch 无效果。
 *  5. release：仅持锁会话可释（他会话调用无效）；幂等；释放后可重新取锁。
 *  6. R4：CU-BUSY 文案不带持锁方标识（跨会话信息零暴露）。
 */
class DesktopWriteLeaseSpec extends FunSuite:

  private val now0 = 1_000_000L

  override def beforeEach(context: munit.BeforeEach): Unit =
    DesktopWriteLease.reset()
    DesktopWriteLease.clockMillis = () => now0

  test("空闲取锁；他会话活跃持有 ⇒ CU-BUSY（文案零持锁方标识）") {
    assertEquals(DesktopWriteLease.blockedCode("a"), None, "free lease acquires")
    assertEquals(DesktopWriteLease.holderSessionId, Some("a"))
    val busy = DesktopWriteLease.blockedCode("b")
    val (code, msg) = busy.getOrElse(fail("expected CU-BUSY"))
    assertEquals(code, DesktopWriteLease.CodeBusy)
    assert(!msg.contains("a"), "holder id must never leak (R4)")
    assert(msg.contains("另一会话"), msg)
  }

  test("本会话续租：blockedCode 再次调用返回 None 且刷新空闲钟") {
    var now = now0
    DesktopWriteLease.clockMillis = () => now
    assertEquals(DesktopWriteLease.blockedCode("a"), None)
    now += DesktopWriteLease.IdleReleaseMillis - 1_000L // 距始取临超窗前 1s——续租把钟刷到这里
    assertEquals(DesktopWriteLease.blockedCode("a"), None, "same session renews")
    now += 999L // 距上次**续租活动**不足窗 ⇒ 仍持有
    assertEquals(
      DesktopWriteLease.blockedCode("b").map(_._1),
      Some(DesktopWriteLease.CodeBusy),
      "renewal keeps the lease alive past the original window"
    )
  }

  test("空闲超窗让位：他会话取锁成功、锁转持；本会话回头反被拒") {
    var now = now0
    DesktopWriteLease.clockMillis = () => now
    assertEquals(DesktopWriteLease.blockedCode("a"), None)
    now += DesktopWriteLease.IdleReleaseMillis + 1L
    assertEquals(DesktopWriteLease.blockedCode("b"), None, "expired lease re-acquires for b")
    assertEquals(DesktopWriteLease.holderSessionId, Some("b"))
    assertEquals(
      DesktopWriteLease.blockedCode("a").map(_._1),
      Some(DesktopWriteLease.CodeBusy),
      "old holder is now denied"
    )
  }

  test("touch：持锁会话刷新空闲钟；他会话 touch 无效果") {
    var now = now0
    DesktopWriteLease.clockMillis = () => now
    assertEquals(DesktopWriteLease.blockedCode("a"), None)
    now += DesktopWriteLease.IdleReleaseMillis - 1_000L
    DesktopWriteLease.touch("a") // 窗刷新到 t-1000
    now += 1_000L
    assertEquals(
      DesktopWriteLease.blockedCode("b").map(_._1),
      Some(DesktopWriteLease.CodeBusy),
      "touch keeps the lease alive"
    )
    now += DesktopWriteLease.IdleReleaseMillis + 1L // touch("b") 不持锁 ⇒ 无效果
    DesktopWriteLease.touch("b")
    assertEquals(DesktopWriteLease.blockedCode("c"), None, "b's touch must not refresh a's expired lease")
  }

  test("release：仅持锁会话可释；幂等；他会话调用无效；释放后可重新取锁") {
    assertEquals(DesktopWriteLease.blockedCode("a"), None)
    assertEquals(DesktopWriteLease.release("b"), false, "non-holder release is a no-op")
    assertEquals(DesktopWriteLease.release("a"), true)
    assertEquals(DesktopWriteLease.release("a"), false, "idempotent")
    assertEquals(DesktopWriteLease.holderSessionId, None)
    assertEquals(DesktopWriteLease.blockedCode("c"), None, "freed lease re-acquires")
  }

end DesktopWriteLeaseSpec
