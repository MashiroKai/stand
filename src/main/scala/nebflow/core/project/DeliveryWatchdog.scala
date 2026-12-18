// scalafix:off DisableSyntax.return
package nebflow.core.project

import cats.effect.IO
import cats.syntax.all.*
import nebflow.core.project.DeliveryQueueDriver.{GateRunner, MergeCardSink}
import nebflow.shared.NebflowLogger

import java.nio.file.{Path, Paths}

import scala.concurrent.duration.*

/**
 * 队列驱动看门狗（#5336-M2，P4 启动对账 + 每 60 秒周期触发）：
 *  - 启动对账（[[bootReconcileAll]]）：对本机项目工作区逐个跑驱动周期；驱动周期开头
 *    先 M1 收口桩 + reconcilePendingIntents，再取 round（P4）。
 *  - 周期兜底（[[launch]]）：60 秒一拍（design.md:136-140）。
 *  - 事件触发（[[kick]]）：委托完成入队后立即驱动一轮（fire-and-forget 调用点）。
 */
object DeliveryWatchdog:

  private val logger = NebflowLogger.forName("stand.delivery.watchdog")

  val DefaultInterval: FiniteDuration = 60.seconds

  private val watchdogsStarted = new java.util.concurrent.atomic.AtomicBoolean(false)

  /** 本机项目工作区（与 startupMount 同口径：deviceOrigin 为空 = 本机仓）。 */
  def localWorkspaces: IO[List[Path]] =
    ProjectStore.list().map { projects =>
      projects
        .filter(pd => ProjectStore.deviceOrigin(pd).isEmpty)
        .map(pd => Paths.get(ProjectStore.brainWorkspace(pd)).toAbsolutePath.normalize)
        .distinct
    }

  /** 单工作区一个驱动周期（启动对账 / 周期看门狗 / 事件 kick 共用）。 */
  def tick(
    workspace: Path,
    cardSink: MergeCardSink = MergeCardSink.none,
    nowMs: Long = System.currentTimeMillis(),
    gateRunner: GateRunner = GateRunner.Shell
  ): DeliveryQueueDriver.DriverNotes =
    DeliveryQueueDriver.runOnce(workspace, cardSink, nowMs, gateRunner = gateRunner)

  /** 启动对账（P4）：本机全部项目工作区各跑一个周期。逐项目 fail-soft。 */
  def bootReconcileAll(cardSink: MergeCardSink = MergeCardSink.none): IO[Unit] =
    localWorkspaces.flatMap { workspaces =>
      workspaces.traverse_ { ws =>
        IO.blocking(tick(ws, cardSink)).handleErrorWith(e =>
          logger.warn(s"[delivery-watchdog] boot tick failed for $ws: ${Option(e.getMessage).getOrElse(e.toString)}")
        )
      }
    }

  /** 周期看门狗（60 秒一拍，兜底触发）。调用方 `.start.void`。 */
  def launch(interval: FiniteDuration = DefaultInterval, cardSink: MergeCardSink = MergeCardSink.none): IO[Unit] =
    def loop: IO[Unit] =
      IO.sleep(interval) *>
        bootReconcileAll(cardSink).handleErrorWith(e =>
          logger.warn(s"[delivery-watchdog] periodic tick failed: ${Option(e.getMessage).getOrElse(e.toString)}")
        ) *>
        IO.defer(loop)
    loop

  /** 事件触发：入队后立即 kick 一轮（同步阻塞，调用点用 IO.blocking 包住）。 */
  def kick(workspace: Path, cardSink: MergeCardSink = MergeCardSink.none): Unit =
    val notes = tick(workspace, cardSink)
    notes.notes.foreach(n => logger.info(s"[delivery-watchdog] kick $n"))

  /** GatewayMain 单实例护栏：重复调用只启动一次周期看门狗。 */
  def launchOnce(interval: FiniteDuration = DefaultInterval, cardSink: MergeCardSink = MergeCardSink.none): IO[Unit] =
    IO(watchdogsStarted.compareAndSet(false, true)).ifM(launch(interval, cardSink).start.void, IO.unit)

end DeliveryWatchdog
