package nebflow.shared

/**
 * 同因日志限频（作者 2026-12-14 20:15 令「要有采样或限速上限，不能刷爆日志」）——
 * 访问日志与 portal 请求配对日志共用的**唯一**限频件。
 *
 * 语义（固定窗口，纯计数）：
 *  - 一个 key（调用方给，典型 = `method path status` / `path`）在一个窗口内前
 *    [[maxPerWindow]] 条放行，其后一律吞掉只累计 `coalesced`；
 *  - [[admit]] 返回 `Some(n)` = **这条要打**，`n` = 自上次打这条以来被吞掉的条数
 *    （「保留首条 + 计数」的计数位，落进下一行日志）；
 *  - 窗口翻页（`now - windowStart >= windowMs`）时重置计数，并把上一窗的
 *    `coalesced` 作为**新窗首条**自己的读数交出去——静默窗口的欠账不会永久丢失。
 *
 * 纪律：
 *  - **无定时器、无后台线程**：窗口只在 [[admit]] 被调用时按需翻页（惰性），
 *    空闲 key 不耗任何资源；
 *  - **内存有界**：key 数超过 [[maxKeys]] 直接清表（重开所有窗口）——洪峰下宁可
 *    丢掉限频簿记，也不让日志簿记本身撑爆堆；
 *  - 墙钟只用于窗口边界（[[now]] 可注入 = spec 用假时钟，零 sleep）。
 */
final class LogRateLimiter(
  val maxPerWindow: Int,
  val windowMs: Long,
  val maxKeys: Int = 4096,
  now: () => Long = () => System.currentTimeMillis()
):

  private final class Window(var startMs: Long, var emitted: Int, var coalesced: Int)

  private val windows = new java.util.concurrent.ConcurrentHashMap[String, Window]()

  def admit(key: String): Option[Int] =
    val t = now()
    if windows.size > maxKeys then windows.clear() // 有界：洪峰下只重置簿记
    val w = windows.computeIfAbsent(key, _ => new Window(t, 0, 0))
    w.synchronized {
      if t - w.startMs >= windowMs then
        val carried = w.coalesced
        w.startMs = t
        w.emitted = 1
        w.coalesced = 0
        Some(carried)
      else if w.emitted < maxPerWindow then
        w.emitted += 1
        val carried = w.coalesced
        w.coalesced = 0
        Some(carried)
      else
        w.coalesced += 1
        None
    }
  end admit

  /** 清空全部窗口簿记（spec / 诊断用；运行路径绝不调用）。 */
  def clear(): Unit = windows.clear()

end LogRateLimiter
