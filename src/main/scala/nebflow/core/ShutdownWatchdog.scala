package nebflow.core

import cats.effect.{Deferred, IO}
import nebflow.shared.NebflowLogger

import java.util.concurrent.atomic.AtomicBoolean

import scala.concurrent.duration.*

/**
 * 有界关机 + 强制退出兜底（事故修复 P0-2，2026-12-16）。
 *
 * 事故背景：2026-12-16 11:12 引擎自停进入 [[GatewayMain]] 关机链后主程序约 30 秒完成，
 * 但飞书 SDK ws 客户端泄漏的非守护线程池让 JVM 又滞留 2.5 小时（见
 * [[nebflow.net.LarkFaces.closeWsClient]] 与 [[nebflow.social.FeishuChannel]] 的修复）。
 * 另外关机链本身有若干无界等待（zoneB 取消、各收尾步、执行权威 close 的 permit 等待），
 * 任何一步卡死都会让端口无法释放或进程无法退出。
 *
 * 本对象提供两层保护：
 *   1. [[arm]]：关机一开始就起一个**守护**线程，睡眠 [[TotalDeadline]] 后仍未见进程
 *      自然退出就记录滞留的非守护线程数并 [[Runtime.halt]]。正常快速关机 （毫秒级）
 *      主程序结束、JVM 自然退出，守护线程随进程消亡、不会触发；只有主程序完成但
 *      JVM 因残留非守护线程滞留时才会到点强制结束。
 *   2. [[bounded]]：给关机链的每一段收尾加上限——超时只放弃**等待**（底层 fiber
 *      留在后台继续跑，直到 JVM 退出），绝不让一个卡住步骤把后续收尾/端口释放饿死。
 *
 * 时限取值（总 60s）：
 *   - Ember HTTP 服务释放（连接排空）预算 = `ConnGuardConfig.ShutdownTimeout` 30s；
 *   - zoneB 取消上限 5s；
 *   - `.guarantee` 收尾链上限合计 4+2+2+2+6+4 = 20s（daemon 停、LLM 中止、ts logout、
 *     MCP 停、bridge 停、LLM backend 释放）；
 *   - 合计 55s，留 5s 余量覆盖调度/日志开销；超时即 [[Runtime.halt]] 兜底。
 */
object ShutdownWatchdog:
  private val log = NebflowLogger.forName("nebflow.shutdown")
  private val armed = new AtomicBoolean(false)

  /** 关机总时限：到点仍未自然退出则强制 halt。 */
  val TotalDeadline: FiniteDuration = 60.seconds

  /** zoneB fiber 取消（资源 finalizer 链）的等待上限。 */
  val ZoneBCancelBound: FiniteDuration = 5.seconds

  /** daemonService.stopAll（子进程树结束）上限。 */
  val DaemonStopBound: FiniteDuration = 4.seconds

  /** LlmInterface.cancelAllInflight 上限。 */
  val LlmAbortBound: FiniteDuration = 2.seconds

  /** NeblinkDiscovery 当前客户端 logout 上限。 */
  val TsLogoutBound: FiniteDuration = 2.seconds

  /** McpManager.stopAll 上限。 */
  val McpStopBound: FiniteDuration = 2.seconds

  /** BridgeManager.stopAll（停止全部社交桥：飞书 ws、微信 ilink 等）上限。 */
  val BridgeStopBound: FiniteDuration = 6.seconds

  /** releaseBackend（HTTP client 释放等）上限。 */
  val ReleaseBackendBound: FiniteDuration = 4.seconds

  /** 强制退出码：关机路径已进入，进程按正常停止语义退出（0），避免被监督者当崩溃重启。 */
  val ForceExitCode: Int = 0

  /**
   * 武装关机看门狗（幂等：只有第一次调用生效并返回 true）。
   *
   * 看门狗线程为 **daemon**：主程序结束且无非守护线程阻塞时 JVM 自然退出，看门狗
   * 随之消亡；若 JVM 因残留非守护线程滞留，[[deadline]] 到点后调用 `onForceExit`
   * （默认 `Runtime.halt(forceExitCode)`；不跑 shutdown hooks，正是要绕过卡死的收尾）。
   */
  def arm(
    deadline: FiniteDuration = TotalDeadline,
    forceExitCode: Int = ForceExitCode,
    onForceExit: Int => Unit = code => Runtime.getRuntime.halt(code)
  ): Boolean =
    if armed.compareAndSet(false, true) then
      val watchdog = new Thread(
        () => forceExitWhenDue(deadline, forceExitCode, onForceExit),
        "stand-shutdown-watchdog"
      )
      watchdog.setDaemon(true)
      watchdog.start()
      true
    else false

  private def forceExitWhenDue(deadline: FiniteDuration, forceExitCode: Int, onForceExit: Int => Unit): Unit =
    try
      Thread.sleep(deadline.toMillis)
      val lingering = lingeringNonDaemonThreads
      log.errorSync(
        s"shutdown watchdog: shutdown did not finish within ${deadline.toMillis}ms — forcing exit " +
          s"(Runtime.halt($forceExitCode)); non-daemon threads=$lingering"
      )
      try onForceExit(forceExitCode)
      catch case e: Throwable => log.errorSync("shutdown watchdog: force-exit hook threw", e)
    catch case _: InterruptedException => ()

  private def lingeringNonDaemonThreads: Int =
    try
      Thread
        .getAllStackTraces()
        .keySet()
        .toArray
        .count {
          case t: Thread => !t.isDaemon && t.isAlive
          case _ => false
        }
    catch case _: Throwable => -1

  /**
   * 给一个关机收尾步骤加等待上限。
   *
   * 步骤在独立 fiber 中启动；[[limit]] 内完成则按结果继续（失败只记日志、不吞掉后续
   * 收尾），超时则记日志并继续——底层 fiber 不被等待也不被阻塞（即便它进入
   * uncancelable 区），若它最终卡死，由 [[arm]] 的总时限 halt 兜底。
   */
  def bounded(name: String, limit: FiniteDuration)(step: IO[Unit]): IO[Unit] =
    Deferred[IO, Either[Throwable, Unit]].flatMap { done =>
      step.attempt.flatMap(done.complete).void.start *>
        done.get
          .timeout(limit)
          .redeemWith(
            _ =>
              log.warn(
                s"shutdown: step '$name' exceeded ${limit.toMillis}ms — continuing; the detached step may still be running"
              ),
            {
              case Right(_) => IO.unit
              case Left(e) =>
                log.warn(
                  s"shutdown: step '$name' failed: ${e.getClass.getSimpleName}: ${String.valueOf(e.getMessage)}"
                )
            }
          )
    }

  /** Test seam: reset the one-shot arm flag between specs. */
  private[core] def resetForTest(): Unit = armed.set(false)

end ShutdownWatchdog
