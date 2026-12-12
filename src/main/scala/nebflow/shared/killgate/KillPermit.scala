package nebflow.shared.killgate

import java.util.concurrent.atomic.AtomicBoolean

/**
 * KillPermit —— 破坏性动作的**许可证**词表（kill-gate 变更 P1，2026-12-12；design §2.1/§2.2、
 * 作者裁定 O-2「直接做到编译器级」）。
 *
 * == 这个文件为什么在 `shared` 而不是 `core`（与 design 文字的唯一偏差，如实登记）==
 * design §2.2 L-1 写「`KillGate.Permit` 构造函数 `private[core]`」。实测层序
 * （`scripts/check-scala-layers.mjs` 的 `LAYER_ORDER`）是 `shared` < `actor` < `core`，
 * 而**破坏性原语的第一号调用点就是 `AgentCommand.Stop`（`nebflow.actor` 层）**——
 * `actor` 不能向上 import `core`，`private[core]` 也无法引用非嵌套的包（Scala 语义：
 * 限定符必须是定义的外层包）。因此许可证词表（动作枚举 + 票据 + 生命周期 cause）落在
 * `shared.killgate`，`core`/`agent`/`actor` 都可见；**签发面仍只有一个**：
 *
 *  - 构造器 `private[killgate]`：包外 `new`/`KillPermit.JudgePermit(...)` 编译不过（负控）；
 *  - 三个公开工厂 `judge` / `human` / `lifecycle` 是**仅有**的取票口；
 *  - `judge` 的调用点只准出现在 `core/processor/KillGate.scala`（由
 *    `scripts/check-kill-gate.mjs` 断言，补上 `private[core]` 挡不住的那一面）。
 *
 * == 票据语义（运行期，L-4）==
 * 单次使用、绑定 `suspectId + action`、签发后 `ttlMs`（缺省 60s）失效。三项都由
 * [[KillPermit.consume]] 在**执行前**校验；校验失败的处置（dev 抛错 / prod ERROR + 跳过
 * 动作）在 `core.processor.KillGate.execute`——编译器原理上无法校验绑定面，这是它的补充。
 *
 * == `lifecycle.cause` 是封闭枚举（作者 2026-12-12 裁定，写死）==
 * 仅三个成员，传字符串编译不过；「用户点取消」归 `human` 不归 `lifecycle`（人点有授权人，
 * `lifecycle` 只留给无授权人也无需授权的收尾腿）。
 */
object KillPermit:

  /**
   * 破坏性动作封闭枚举（design §2.1 的 9 个动作，与 `openspec/kill-gate-primitives.json`
   * 的 `actions` 逐字相等——由静态门禁双向断言）。
   */
  enum Action:
    case StopChild // 停止一个子会话（含子代理 raw stop）
    case CancelInflight // 取消在飞 LLM 调用
    case TransportAbort // 中断传输层连接
    case ReclaimProcesses // 回收进程树
    case SuspendAndResume // 挂起 / 硬恢复
    case FreezeSession // 冻结会话（等唤醒）
    case TerminateTurn // 终止本轮（续跑保留已完成工作）
    case TerminalizeNode // 节点终态化（失败终态）
    case CancelSession // 取消整个会话

  /**
   * `lifecycle` 收尾腿的 cause：**封闭枚举，只此三个**。别处不许新增、不许写字符串
   * （静态门禁 ②：本枚举成员集合必须与 `kill-gate-primitives.json` 的 `lifecycleCauses`
   * 逐字相等；门禁 ①：`lifecycle(...)` 的 cause 实参必须是 `Cause.<成员>` 形态）。
   */
  enum Cause:
    case SessionDeleted // 会话被删除
    case ParentSessionDeleted // 父会话被删除（级联拆除）
    case DispatcherTurnFinished // 分发器收工（本 turn 正常结束后的收尾）

  /**
   * 授权来源（审计面，落 `kill-gate-permit` 行）。
   *
   * `Detector` 是 **P1 过渡态**：P1 先把「动手必须持票」做成编译期硬约束，而判官腿要到 P2
   * 才装配（`KillGate.request` 在 P1 一律零动作）。因此检测器（看门狗 / LoopGuard / 子代理
   * 原语 / 节点帽 / 预算器）在 P1 用自己的决定签票，来源如实记为 `detector`——P2 把这四处
   * 「改为持票执行」时，票的**签发点**从 detector 换成 `judge`，调用点不动。
   */
  enum Source:
    case Judge, Human, Lifecycle, Detector

  /** 票据校验拒绝理由（`KillGate.execute` 据此决定 dev 抛错 / prod 跳过）。 */
  enum Rejection:
    case ActionMismatch, SuspectMismatch, Expired, AlreadyUsed

  /** 缺省时效（60s，design §2.1）。 */
  val DefaultTtlMs: Long = 60_000L

  /** 票据正文：不可转让、不可复用（单次使用由 `used` 原子位守）。 */
  sealed abstract class Permit:
    def id: String
    def suspectId: String
    def action: Action
    def source: Source
    def reason: String
    def issuedAtMs: Long
    def expiresAtMs: Long

    private[killgate] val used: AtomicBoolean = new AtomicBoolean(false)

    /** 是否已被消费过（只读；校验口径走 [[consume]]）。 */
    def alreadyUsed: Boolean = used.get()

    /**
     * 消费这张票：**先校验后置位**（校验失败不消耗）。
     *
     * 三项逐字校验：动作一致、嫌疑 id 一致、未过期；第四项：未被消费过。
     */
    final def consume(actualAction: Action, actualSuspectId: String, nowMs: Long): Either[Rejection, Unit] =
      if actualAction != action then Left(Rejection.ActionMismatch)
      else if actualSuspectId != suspectId then Left(Rejection.SuspectMismatch)
      else if nowMs > expiresAtMs then Left(Rejection.Expired)
      else if !used.compareAndSet(false, true) then Left(Rejection.AlreadyUsed)
      else Right(())

    /** 审计行字段（`kill-gate-permit` 日志单源）。 */
    def auditFields: List[(String, String)] =
      List(
        "permitId" -> id,
        "source" -> source.toString.toLowerCase,
        "action" -> action.toString,
        "suspectId" -> suspectId,
        "reason" -> reason
      )

  private final case class JudgePermitImpl(
      id: String,
      suspectId: String,
      action: Action,
      verdictId: String,
      model: String,
      reason: String,
      issuedAtMs: Long,
      expiresAtMs: Long
  ) extends Permit:
    val source: Source = Source.Judge

  private final case class HumanPermitImpl(
      id: String,
      suspectId: String,
      action: Action,
      cardId: String,
      clickedBy: String,
      reason: String,
      issuedAtMs: Long,
      expiresAtMs: Long
  ) extends Permit:
    val source: Source = Source.Human

  private final case class LifecyclePermitImpl(
      id: String,
      suspectId: String,
      action: Action,
      cause: Cause,
      reason: String,
      issuedAtMs: Long,
      expiresAtMs: Long
  ) extends Permit:
    val source: Source = Source.Lifecycle

  private final case class DetectorPermitImpl(
      id: String,
      suspectId: String,
      action: Action,
      reason: String,
      issuedAtMs: Long,
      expiresAtMs: Long
  ) extends Permit:
    val source: Source = Source.Detector

  /**
   * 检测器签票（**P1 过渡态**，P2 起由判官票取代）：见 [[Source]] 的说明。
   *
   * `suspectId` 必须是这次动作的被作用对象（会话 id / 节点 id），并在
   * `KillGate.execute` 处被逐字校验——写错就抛（严格模式）。
   */
  def detector(
      suspectId: String,
      action: Action,
      reason: String,
      nowMs: Long,
      ttlMs: Long = DefaultTtlMs
  ): Permit =
    DetectorPermitImpl(
      s"detector-${action.toString}-$suspectId-$nowMs",
      suspectId,
      action,
      reason,
      nowMs,
      nowMs + ttlMs
    )

  // ── 调用点便捷口（都是上面四个工厂的具名别名，不新增语义、不新增来源）─────────
  // 存在理由：这三类收尾腿在 main 侧有十几处，逐处手写 `lifecycle(Action.StopChild,
  // Cause.Xxx, sid, now)` 会把「谁授权」淹没在样板里；别名只把 cause 与动作**钉死**到
  // 它真正的形态（会话退休 / 父会话拆除 / 分发器收工），写错 cause 也写不出来。

  /** 会话退休（tombstone：登记表摘除 + 停 actor，无授权人、也无需授权）。 */
  def retiredTeardown(suspectId: String, nowMs: Long = System.currentTimeMillis()): Permit =
    lifecycle(Action.StopChild, Cause.SessionDeleted, suspectId, nowMs)

  /** 父会话拆除导致的级联停止。 */
  def parentDeleted(suspectId: String, nowMs: Long = System.currentTimeMillis()): Permit =
    lifecycle(Action.StopChild, Cause.ParentSessionDeleted, suspectId, nowMs)

  /** 分发器收工（本 turn 正常结束后的收尾）。 */
  def dispatcherFinished(suspectId: String, nowMs: Long = System.currentTimeMillis()): Permit =
    lifecycle(Action.StopChild, Cause.DispatcherTurnFinished, suspectId, nowMs)

  /** 检测器动手（P1 过渡态；P2 换成判官票，调用点不动）。 */
  def detectorKill(
      suspectId: String,
      action: Action,
      reason: String,
      nowMs: Long = System.currentTimeMillis()
  ): Permit =
    detector(suspectId, action, reason, nowMs)

  /** 判官授权（唯一合法调用点是 `core.processor.KillGate`，静态门禁断言）。 */
  def judge(
      verdictId: String,
      suspectId: String,
      action: Action,
      model: String,
      reason: String,
      nowMs: Long,
      ttlMs: Long = DefaultTtlMs
  ): Permit =
    JudgePermitImpl(s"judge-$verdictId", suspectId, action, verdictId, model, reason, nowMs, nowMs + ttlMs)

  /** 人点击授权（`cardId`/`clickedBy` 必留：把「谁授权的」这一栏保住）。 */
  def human(
      cardId: String,
      clickedBy: String,
      suspectId: String,
      action: Action,
      nowMs: Long,
      ttlMs: Long = DefaultTtlMs
  ): Permit =
    HumanPermitImpl(
      s"human-$cardId-${action.toString}",
      suspectId,
      action,
      cardId,
      clickedBy,
      s"human clicked '$action' on card $cardId",
      nowMs,
      nowMs + ttlMs
    )

  /**
   * 生命周期收尾授权：**只给没有授权人也无需授权的收尾腿**（会话删除 / 父会话删除 /
   * 分发器收工）。cause 是封闭枚举；人点取消**不**走这里。
   */
  def lifecycle(
      action: Action,
      cause: Cause,
      suspectId: String,
      nowMs: Long,
      ttlMs: Long = DefaultTtlMs
  ): Permit =
    LifecyclePermitImpl(
      s"lifecycle-$cause-${action.toString}-$suspectId",
      suspectId,
      action,
      cause,
      s"lifecycle teardown ($cause) — no authorization needed",
      nowMs,
      nowMs + ttlMs
    )
