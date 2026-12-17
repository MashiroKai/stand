package nebflow.testsupport

import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock

/**
 * 测试用有界等待原语：以锁条件 `awaitNanos`（带 deadline）替代忙等/固定 `Thread.sleep`，
 * 供只能观测外部进程、文件或网络状态的等待使用；可中断、不占 CPU。
 */
object TestWait:
  private val pauseLock = new ReentrantLock()
  private val pauseCond = pauseLock.newCondition()

  /** 带 deadline 的阻塞暂停（一次有界条件等待，可被中断）。 */
  def pause(millis: Long): Unit =
    if millis > 0L then
      pauseLock.lock()
      try pauseCond.awaitNanos(TimeUnit.MILLISECONDS.toNanos(millis))
      finally pauseLock.unlock()
      ()

  /** 有界轮询：条件成立即返回 true；到 deadline 仍不成立返回 false。 */
  def until(timeoutMs: Long, stepMs: Long = 25L)(cond: => Boolean): Boolean =
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    var ok = cond
    while !ok && System.nanoTime() < deadline do
      pause(stepMs)
      ok = cond
    ok
