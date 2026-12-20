package nebflow.core.project

import nebflow.core.LlmRuntimePort
import nebflow.shared.{Defaults, NebflowLogger}

import java.util.concurrent.atomic.AtomicBoolean

/**
 * 优雅关机「排水中」标志（中断恢复语义批 2026-09-13）。
 *
 * 置位后 = 进程正在优雅关机这一瞬态事实的进程内单点；唯一置位点 = [[GracefulInterruptHook]]
 * （关机钩子线程），且必须先于在飞 LLM abort。回滚开关
 * `Defaults.ShutdownInterruptEnabled=false` ⇒ 钩子不置位 ⇒ 标志恒 false。
 *
 * #5195：节点引擎退役后，原「遍历项目图 Running 节点 CAS 翻 Interrupted + WS 事件 +
 * flow-map-events 审计」腿已删除；本对象保留 draining 标志（消费方 / 关机钩子）与
 * 停机留痕写点。
 */
object ShutdownState:

  private val drainingFlag = new AtomicBoolean(false)

  /** 排水中？——守卫只读本值。 */
  def draining: Boolean = drainingFlag.get()

  /** 置位（幂等）：首次置位返回 true。 */
  def beginDraining(): Boolean = drainingFlag.compareAndSet(false, true)

  /** 测试复位（生产无调用点——进程生命周期内只置不清）。 */
  private[project] def resetForTest(): Unit = drainingFlag.set(false)

/**
 * 优雅关机单钩子（spec §2.3-2）：两处注册点合并为一个（`Main.bootGateway` /
 * `Main.succeedGateway`）。
 *
 * 线程内严格有序：① `ShutdownState.beginDraining()` → ② 写停机留痕（fail-soft）→
 * ③ `LlmRuntimePort.cancelAllInflightSync()`（2026-08-19 P0 token 燃烧防线，顺序在后）。
 * 原第 2 步「节点 Running → Interrupted 翻态」已随 #5195 节点引擎退役删除。
 *
 * 回滚（`Defaults.ShutdownInterruptEnabled=false`）：只执行 cancelAllInflightSync——
 * 与本批前逐字节一致。
 */
object GracefulInterruptHook:

  private val logger = NebflowLogger.forName("stand.project.shutdown")

  def run(timeoutMs: Long = Defaults.ShutdownInterruptTimeoutMs): Unit =
    if !Defaults.ShutdownInterruptEnabled then
      LlmRuntimePort.cancelAllInflightSync()
    else
      try
        ShutdownState.beginDraining()
        writeShutdownMarker()
      catch
        case e: Throwable =>
          logger.warn(s"graceful shutdown: marker write failed: ${Option(e.getMessage).getOrElse(e.toString)}")
      finally
        // token 燃烧防线（2026-08-19 P0）：原样保留，顺序恒在翻态之后。
        LlmRuntimePort.cancelAllInflightSync()

  /** 停机留痕（hostresume 批 2026-09-22，C2 双向 fail-soft 之写半边）。 */
  private def writeShutdownMarker(): Unit =
    nebflow.core.RestartNotice.writeShutdownMarker(
      dataRoot = nebflow.shared.PathUtil.dataRoot,
      bootId = BootDispatcherWake.instanceId,
      cause = "SIGINT/SIGTERM",
      overwriteIfRecent = false
    )

end GracefulInterruptHook
