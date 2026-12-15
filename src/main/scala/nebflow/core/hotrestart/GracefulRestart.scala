package nebflow.core.hotrestart

import cats.effect.{Deferred, IO, Ref}
import cats.syntax.all.*
import nebflow.shared.NebflowLogger

import java.util.concurrent.atomic.{AtomicLong, AtomicReference}

import scala.concurrent.duration.*

/**
 * 重启**意图**（graceful-restart-resume 实现批 B1；设计 `openspec/changes/graceful-restart-resume/
 * design.md` §8 的冻结形状）。
 *
 * 重启策略（编排模式 / park 窗口 / bg 处置 / 安装相位）**只从意图派生**——调用方不再自带
 * 等待时长（GRR-REQ-001）。六个调用方（应用内更新 / P2P 远端更新 / 中继隧道更新 / 更新
 * 编排器默认 / 界面重启命令与 `stand restart --hot` / 模板热换）全部经
 * [[GracefulRestart.request]] 进同一道门。
 */
enum Intent:
  /**
   * 人工重启（界面重启命令 / CLI `stand restart --hot`）。
   *
   * `waitIdle = true` = **显式** opt-in 的空闲等待：这是全仓**唯一**可达
   * `RestartMode.WaitIdle` 的入口（作者裁定 2026-12-14 23:53 第 ② 项）。缺省 false =
   * 直接重启，不等任何在飞工作——在飞会话由既有恢复面（RootSessionRevival /
   * DelegateRevival / ProjectCrashRecovery）在 boot 后接回。
   */
  case Manual(waitIdle: Boolean)

  /** 版本更新链路（设置页 / 设备列表 / P2P / 中继 / 心跳补推）。安装相位只登记，不影响编排。 */
  case Update(runId: String, targetVersion: Option[String], installPhase: InstallPhase)

  /** 模板 / 插件热换（同一道门、无版本闸）。 */
  case Template(name: String)

/** 更新意图的安装相位（B1 只登记，不参与编排；冻结形状见设计 §8）。 */
enum InstallPhase(val wire: String):
  /** 包先落盘，重启即起新版本（更新链路的常态）。 */
  case AfterHandover extends InstallPhase("after-handover")

  /** 无安装动作（纯重启 / 模板热换）。 */
  case NoInstall extends InstallPhase("no-install")

/**
 * 重启相位（设计 §4 的 8 态里属于**回执**的四态）。
 *
 * B1 受理即 `Switching`（无 park 相位）。B2 起经 [[Yielding]]：受理那一刻会话还在
 * 让出期（广播已发、窗口在跑、准入仍开），回执里就写 `Yielding`；窗口结束、切换链
 * 真正启动那一刻才写 `Switching`。之后 `HandedOver` / `Aborted` 语义不变。
 */
enum RestartPhase(val wire: String):
  /** 边界让出期（park 信号已广播、窗口在跑；准入仍未关）。 */
  case Yielding extends RestartPhase("yielding")

  /** 已受理，切换链在跑（B1 的受理相位）。 */
  case Switching extends RestartPhase("switching")

  /** 优雅让渡已触发（旧实例即将退出；后继自己走开机链）。 */
  case HandedOver extends RestartPhase("handed-over")

  /** 中止（旧实例继续服务，准入已恢复）。 */
  case Aborted extends RestartPhase("aborted")

/** 单个后台任务在重启瞬间的处置（设计 §8 冻结字段；B1 恒为空，B4 填）。 */
final case class BgDisposition(jobId: String, kind: String, device: Option[String], verdict: String)

/**
 * 重启回执（设计 §8 冻结形状）——**同步返回**、秒级：受理方立刻能回答用户「已受理」，
 * 不再用「正在等待任务结束」占位。
 *
 * B2 起 `parked` / `unparked` 填实（门等 park 窗口结束后才返回回执），`parkWindowMs`
 * 取**实际生效**值；`phase` 经 `Yielding` → `Switching`（返回那一刻是什么相位就写
 * 什么，不提前写）。`bgDisposition` 仍恒为空（B4 落地）。
 */
final case class RestartReceipt(
  /** 幂等合并时**同一** id（GRR-SCN-002）。 */
  restartId: String,
  acceptedAtMs: Long,
  intent: Intent,
  /** 实际生效的 park 窗口（prop `stand.restart.parkWindowMs`，默认 3000，硬上限 10000）。 */
  parkWindowMs: Long,
  /** 已到工具边界的会话 id（窗口内让出成功）。 */
  parked: List[String],
  /** 窗口到期未到边界的会话 id（照走不中止；启动后按 recovered-after-crash 收尾）。 */
  unparked: List[String],
  bgDisposition: List[BgDisposition],
  phase: RestartPhase
)

/**
 * 优雅重启的**统一门**（实现批 B1）：受理 / 在途幂等合并 / 冷却窗（沿用
 * `HotRestart` 的既有冷却锚点，不造第二个）。
 *
 * 为什么不新造编排：门只是既有 [[HotRestart]] 机器的窄入口——`requestRestartInternal`
 * 承担总开关、冷却窗、在途占位、五域判定与八步切换；本件承担**策略来源统一**
 * （`Intent` → `RestartMode`）与**回执**（`restartId` + 相位 + 同一 outcome 信号）。
 *
 * 为什么门持编排器引用而不是进程内全局单例：`HotRestart` 的全局面（draining / in-progress
 * / 冷却）已由伴随对象承担，再挂一张「当前实例」全局表只会让隔离实例与定向 spec 争同一
 * 格；门因此显式收编排器引用（设计 §8 形状 + 一个依赖参数）。
 */
object GracefulRestart:

  private val logger = NebflowLogger.forName("nebflow.hotrestart")

  /** park 窗口缺省 3 秒（设计 §13-1 已自决）。 */
  val DefaultParkWindowMs: Long = 3000L

  /** park 窗口硬上限 10 秒（设计 §13-1）。 */
  val MaxParkWindowMs: Long = 10000L

  /** 覆盖窗口的 system prop（设计 §4 状态 2）。 */
  val ParkWindowProp: String = "stand.restart.parkWindowMs"

  /**
   * **实际生效**的 park 窗口：prop `stand.restart.parkWindowMs`（缺省 3000）夹在
   * `(0, MaxParkWindowMs]`——非数字/非正数回落缺省，超过硬上限按上限收口。回执里的
   * `parkWindowMs` 与编排器实际等待的时长都取本值（单点，禁两处各算一次）。
   */
  def parkWindowMs: Long =
    sys.props
      .get(ParkWindowProp)
      .flatMap(_.trim.toLongOption)
      .filter(_ > 0L)
      .map(ms => math.min(ms, MaxParkWindowMs))
      .getOrElse(DefaultParkWindowMs)

  /**
   * `Intent.Manual` 显式 opt-in 的空闲等待上限（**门内部常量**，调用方不得自带数值）。
   * 取界面重启命令的历史缺省 600 秒，仅作运维「等干净再重启」的出口——缺省永不使用。
   */
  val ManualWaitCapMs: Long = 600_000L

  private val seq = new AtomicLong(0L)

  /** 在途重启（门的唯一状态）：同一时刻至多一条。 */
  private val inFlightRef: Ref[IO, Option[InFlight]] = Ref.unsafe[IO, Option[InFlight]](None)

  private final case class InFlight(
    restartId: String,
    acceptedAtMs: Long,
    intent: Intent,
    /**
     * 相位存 AtomicReference（既有 `ActiveUpdate` 的 AtomicReference 先例）：占位判定要在
     * `Ref.modify` 的**纯函数**里同步读「这条在途是不是已经死了」，不能靠再取一层 IO Ref
     * ——否则「中止后立刻重试」会并进刚刚死掉的那一次。
     */
    phase: AtomicReference[RestartPhase],
    outcome: HotRestart.HandoverSignal,
    /**
     * park 窗口读数（B2）：窗口结束后由编排器写入，回执与合并请求都读它——同一格
     * 载体（AtomicReference）与相位同款理由：合并发生在任意时刻，读它必须是同步的。
     * 窗口结束前是 `Nil/Nil`（仍然为真：还没人到边界），窗口结束后是实读数。
     */
    park: AtomicReference[ParkOutcome]
  ):

    def isTerminal: Boolean =
      phase.get() match
        case RestartPhase.HandedOver | RestartPhase.Aborted => true
        case _ => false

  // ===== 意图 → 策略（唯一来源）=====

  /**
   * 从意图派生编排模式。**全仓唯一的模式来源**：调用方不得自己选模式、更不得自带
   * `WaitIdle` 时长（GRR-REQ-001 / GRR-SCN-001）。
   */
  def modeFor(intent: Intent): RestartMode = intent match
    case Intent.Manual(true) => RestartMode.WaitIdle(ManualWaitCapMs)
    case _ => RestartMode.RestartNow

  /** 意图的稳定 token（日志可读；不参与语义判断）。 */
  def intentToken(intent: Intent): String = intent match
    case Intent.Manual(waitIdle) => s"manual(waitIdle=$waitIdle)"
    case Intent.Update(runId, version, phase) =>
      val id = if runId.isEmpty then "?" else runId
      s"update($id/${version.getOrElse("?")}/${phase.wire})"
    case Intent.Template(name) => s"template(${if name.isEmpty then "?" else name})"

  /** 编排器日志的 triggerSource（`HotRestartIntent.triggerSource` / 日志前缀用）。 */
  def sourceOf(intent: Intent): String = intent match
    case Intent.Manual(_) => "manual"
    case Intent.Update(runId, _, _) => if runId.isEmpty then "update" else s"update:$runId"
    case Intent.Template(name) => if name.isEmpty then "template" else s"template:$name"

  private def modeToken(mode: RestartMode): String = mode match
    case RestartMode.RejectIfBusy => "reject-if-busy"
    case RestartMode.WaitIdle(ms) => s"wait-idle(${ms / 1000}s)"
    case RestartMode.RestartNow => "restart-now"

  // ===== 门 =====

  /**
   * 请求一次优雅重启，**同步**拿回执。
   *
   * 返回：`Right(receipt)` = 已受理（含幂等合并）／`Left(HandoverFailure)` = 未受理
   * （总开关关闭 / 冷却窗 / F5 忙拒绝 / 在途合并无从观察）。
   *
   * `outcome` = 需要观测交接结果的调用方传入的信号：合并时它被接到**在途那一次**的
   * 信号上（同一 restartId、同一结果），绝不把「合并」当「已完成」（GRR-SCN-002）。
   */
  def request(
    orchestrator: HotRestart,
    intent: Intent,
    outcome: Option[HotRestart.HandoverSignal] = None
  ): IO[Either[HotRestart.HandoverFailure, RestartReceipt]] =
    inFlightRef.get.flatMap {
      case Some(cur) if !cur.isTerminal => merge(cur, outcome)
      case _ => start(orchestrator, intent, outcome)
    }

  /**
   * 幂等合并：本请求**不新起编排**、不回 `Right(())` 冒充完成——回同一 `restartId` 与
   * 当前相位；要观测的调用方等到的是在途那一次的结果。
   */
  private def merge(
    cur: InFlight,
    outcome: Option[HotRestart.HandoverSignal]
  ): IO[Either[HotRestart.HandoverFailure, RestartReceipt]] =
    val relay = outcome.traverse_(mine => cur.outcome.get.flatMap(mine.complete(_).void).start.void)
    relay *>
      IO.pure(Right(receiptOf(cur, cur.phase.get()): RestartReceipt)) <*
      logger.info(s"[graceful-restart] merged into in-flight restartId=${cur.restartId} (no second orchestration)")

  private def start(
    orchestrator: HotRestart,
    intent: Intent,
    outcome: Option[HotRestart.HandoverSignal]
  ): IO[Either[HotRestart.HandoverFailure, RestartReceipt]] =
    for
      now <- IO(System.currentTimeMillis())
      restartId = s"rst-$now-${seq.incrementAndGet()}"
      // B2：受理那一刻的真实相位 = 让出期（park 信号已发、窗口在跑、准入仍开）。
      phase = new AtomicReference[RestartPhase](RestartPhase.Yielding)
      signal <- Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
      park = new AtomicReference[ParkOutcome](ParkOutcome(Nil, Nil, parkWindowMs))
      inflight = InFlight(restartId, now, intent, phase, signal, park)
      // 占位先于委托：两个并发首请只可能有一个走到编排，另一个走合并；已中止的那一次不合并
      claimed <- inFlightRef.modify {
        case None => (Some(inflight), true)
        case Some(cur) if cur.isTerminal => (Some(inflight), true)
        case Some(cur) => (Some(cur), false)
      }
      result <-
        if claimed then delegate(orchestrator, inflight, outcome)
        else
          inFlightRef.get.flatMap {
            case Some(cur) => merge(cur, outcome)
            case None =>
              IO.pure(
                Left(
                  HotRestart.HandoverFailure(
                    HotRestart.FailureKind.Aborted,
                    "restart entry claim lost without an in-flight restart to merge into"
                  )
                )
              )
          }
    yield result

  /**
   * 委托既有编排机器（`requestRestartInternal`：总开关 / 冷却窗 / 在途占位 / 五域判定 /
   * 八步切换全在它里面），并把门的信号登记为该次请求的交接结果信号。
   *
   * B2：受理后编排器先跑 park 窗口，窗口结束才起切换链；门**等这一格读数**再回执
   * （`parked` / `unparked` 必须是真的），收到读数的同一刻把相位从 `Yielding` 翻成
   * `Switching`（切换链此刻才启动）——返回的回执就是那一刻的真实相位。
   */
  private def delegate(
    orchestrator: HotRestart,
    inflight: InFlight,
    outcome: Option[HotRestart.HandoverSignal]
  ): IO[Either[HotRestart.HandoverFailure, RestartReceipt]] =
    val mode = modeFor(inflight.intent)
    // park 窗口只挂在 RestartNow（显式 WaitIdle 的让出由既有排空环承担：那时五域已空）。
    val windowOpt: Option[Long] = Option.when(mode == RestartMode.RestartNow)(parkWindowMs)
    for
      parkD <- Deferred[IO, ParkOutcome]
      accepted <- orchestrator.requestRestartInternal(
        sourceOf(inflight.intent),
        mode,
        Some(inflight.outcome),
        parkWindowMs = windowOpt,
        parkOutcome = windowOpt.map(_ => parkD)
      )
      result <- accepted match
        case Left(err) =>
          // 未受理：让门的信号如实收敛（不留悬空观察者）+ 释放占位（可重试）
          inflight.outcome.complete(Left(err)).attempt.void *>
            release(inflight) *>
            logger.warn(
              s"[graceful-restart] refused intent=${intentToken(inflight.intent)} [${err.kind.wire}]: ${err.reason}"
            ) *>
            IO.pure(Left(err))
        case Right(()) =>
          observe(inflight) *>
            outcome.traverse_(mine => inflight.outcome.get.flatMap(mine.complete(_).void).start.void) *>
            (windowOpt match
              case None => IO.pure(inflight.park.get())
              case Some(window) =>
                // 兜底：窗口 + 切换链的受理段（写 intent / spawn 异常路径已由编排器自己
                // 收敛）；读数迟到就不编造——空读数 + WARN，相位仍按切换链如实推进。
                parkD.get
                  .timeout((window + 5000L).millis)
                  .handleErrorWith(e =>
                    logger
                      .warn(
                        s"[graceful-restart] park outcome not published within ${window}ms + slack, " +
                          s"reporting an empty reading (${e.getClass.getSimpleName})"
                      )
                      .as(ParkOutcome(Nil, Nil, window))
                  )
            ).flatMap { po =>
              for
                _ <- parkOutcomeSync(inflight, po)
                _ <- logger.info(
                  s"[graceful-restart] accepted restartId=${inflight.restartId} " +
                    s"intent=${intentToken(inflight.intent)} mode=${modeToken(mode)} " +
                    s"parkWindow=${po.windowMs}ms parked=${po.parked.size} unparked=${po.unparked.size} " +
                    "(bg disposition lands in B4)"
                )
                // 回执在**执行序**里读相位与 park 读数（`IO(...)`，不是构造期的急求值——
                // 急求值会读到 parkOutcomeSync 之前的空读数与 Yielding）。
                built <- IO(receiptOf(inflight, inflight.phase.get()))
              yield Right(built): Either[HotRestart.HandoverFailure, RestartReceipt]
            }
    yield result

  /**
   * 记下 park 读数并把相位从 `Yielding` 推到 `Switching`（**只**从 Yielding 推：
   * 切换链可能已经收敛到终态，`compareAndSet` 保证绝不把终态写回中间相位）。
   */
  private def parkOutcomeSync(inflight: InFlight, po: ParkOutcome): IO[Unit] =
    IO {
      inflight.park.set(po)
      inflight.phase.compareAndSet(RestartPhase.Yielding, RestartPhase.Switching)
      ()
    }

  /**
   * 观测腿：交接收敛即翻相位。中止 ⇒ 相位 `aborted` + 释放占位（下一次请求可重新受理）；
   * 让渡成功 ⇒ 相位 `handed-over` 且占位**保留**（旧实例即将退出，与既有
   * `HotRestart.inProgressRef` 的成功路径同口径）。
   */
  /**
   * 观测腿：交接收敛即翻相位并**释放占位**——两种终态都不再接受合并：中止后重试要新起一次，
   * 让渡成功后这个门已完成它那一次（新请求若进来，由 `HotRestart.inProgressRef` 如实作答）。
   * 先翻相位再释放：占位判定读相位，顺序反了会让重试并进已死的那一次。
   */
  private def observe(inflight: InFlight): IO[Unit] =
    inflight.outcome.get
      .flatMap {
        case Right(()) =>
          IO(inflight.phase.set(RestartPhase.HandedOver)) *> release(inflight)
        case Left(_) =>
          IO(inflight.phase.set(RestartPhase.Aborted)) *> release(inflight)
      }
      .start
      .void

  private def release(inflight: InFlight): IO[Unit] =
    inFlightRef.update(o => if o.exists(_.restartId == inflight.restartId) then None else o)

  private def receiptOf(inflight: InFlight, phase: RestartPhase): RestartReceipt =
    val po = inflight.park.get()
    RestartReceipt(
      restartId = inflight.restartId,
      acceptedAtMs = inflight.acceptedAtMs,
      intent = inflight.intent,
      parkWindowMs = if po.windowMs > 0L then po.windowMs else parkWindowMs,
      parked = po.parked,
      unparked = po.unparked,
      bgDisposition = Nil,
      phase = phase
    )

  /** 测试/QA 复位门的在途占位（进程内 Ref——spec 直接复位，替代重启进程）。 */
  private[hotrestart] def resetForTest: IO[Unit] = inFlightRef.set(None)

end GracefulRestart
