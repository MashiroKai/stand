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
   * `lifecycle` 收尾腿的 cause：**封闭枚举**（作者 2026-12-13 裁定扩两员：排程关窗与
   * 子代理终态收割——两处「系统自己按确定性规则收尾、无授权人、无嫌疑判断」）。别处不许新增、不许写字符串
   * （静态门禁 ②：本枚举成员集合必须与 `kill-gate-primitives.json` 的 `lifecycleCauses`
   * 逐字相等；门禁 ①：`lifecycle(...)` 的 cause 实参必须是 `Cause.<成员>` 形态）。
   */
  enum Cause:
    case SessionDeleted // 会话被删除
    case ParentSessionDeleted // 父会话被删除（级联拆除）
    case DispatcherTurnFinished // 分发器收工（本 turn 正常结束后的收尾）
    case ScheduleWindowClosed // 排程窗口关闭（schedule window closed：系统按排程表收工）
    case ChildTerminalReap // 子代理终态收割（subagent reaped at terminal：父终局后的确定性随动）
    // 死体收殓 / 硬事实终态化（作者 2026-12-13 裁定 ②「同意新增 Cause.DeadBodySettled 归入
    // lifecycle（推荐）」）：对象已死或确定性硬事实已成立时的收尾动作——错误族冻结的
    // FreezeSession、看门狗阶梯对已无争议会话的结构动作、L3 挂起信号的 SuspendAndResume。
    // 与其余四员的界线：这里**没有任何嫌疑人可问**（会话已死 / 阈值已硬命中），
    // 因此既不是 detector 的独断，也不是人的点击。
    case DeadBodySettled

  /**
   * 授权来源（审计面，落 `kill-gate-permit` 行）。
   *
   * `Detector` 是 **P1/P2 过渡态**：检测器（看门狗 / LoopGuard / 子代理原语 / 节点帽 /
   * 预算器）在判官腿接管前用自己的决定签票，来源如实记为 `detector`——P2/P3/P4 把这四处
   * 「改为持票执行」时，票的**签发点**从 detector 换成 `judge`，调用点不动。最终归零。
   *
   * `Agent` 是作者 2026-12-12 新裁定（R2）：另一个会话的模型经 `agent_control` 工具发起的
   * 取消/重启**不再记成 `human`**——模型不是人。票上带发起会话 id（`initiator`），
   * 让「谁让它死的」在审计面可查；现有「管理范围」权限检查照旧，不另加卡。调用方是用户
   * 面板时仍记 `human`（操作者取真实用户身份）。
   */
  enum Source:
    case Judge, Human, Lifecycle, Detector, Agent

  /** 票据校验拒绝理由（`KillGate.execute` 据此决定 dev 抛错 / prod 跳过）。 */
  enum Rejection:
    case ActionMismatch, SuspectMismatch, Expired, AlreadyUsed, UnknownCard, UnknownVerdict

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

    /**
     * 这张票所依据的**已答卡**（C2 第 3 条）：`Some(cardId)` ⇒ 执行前必须能在
     * [[KillCardLedger]] 里查到「确为已答卡」，查不到即拒绝执行；`None` = 非卡驱动的
     * 用户直接命令（WS 删除/取消/重启），没有卡可验。
     */
    def cardId: Option[String] = None

    /**
     * 这张票所依据的**判官判词**（C3 第 2 条）：`Some(verdictId)` ⇒ 执行前必须能在
     * [[JudgeVerdictLedger]] 里查到这条判词，且 `suspectId`/`action`/判什么 三项都对得上，
     * 否则拒绝执行（判官台账是唯一真值，票只是它的一张凭据）。
     */
    def verdictId: Option[String] = None

    /**
     * 由**同一授权**派生的另一张单次票（`derived`）。
     *
     * 用途：一次授权（判官判词 / 人点的卡）可能要在真实执行点被**一个**原语消费——而门禁
     * 自己也可能先为「授权落账」消费一张。派生票与母票**同源同目标同动作**（来源、cardId、
     * verdictId 都继承），各自单次使用：一票一动作的约束不松，只是「一次授权驱动一条阶梯」
     * 时每一级动作各有一张自己的票。派生票不改变授权面（台账/已答卡校验照旧）。
     */
    def derived(nowMs: Long = System.currentTimeMillis(), ttlMs: Long = DefaultTtlMs): Permit =
      this match
        case p: JudgePermitImpl =>
          p.copy(id = s"${p.id}#d$nowMs", issuedAtMs = nowMs, expiresAtMs = nowMs + ttlMs)
        case p: HumanPermitImpl =>
          p.copy(id = s"${p.id}#d$nowMs", issuedAtMs = nowMs, expiresAtMs = nowMs + ttlMs)
        case p: LifecyclePermitImpl =>
          p.copy(id = s"${p.id}#d$nowMs", issuedAtMs = nowMs, expiresAtMs = nowMs + ttlMs)
        case p: DetectorPermitImpl =>
          p.copy(id = s"${p.id}#d$nowMs", issuedAtMs = nowMs, expiresAtMs = nowMs + ttlMs)
        case p: AgentPermitImpl =>
          p.copy(id = s"${p.id}#d$nowMs", issuedAtMs = nowMs, expiresAtMs = nowMs + ttlMs)

  private final case class JudgePermitImpl(
    id: String,
    suspectId: String,
    action: Action,
    judgeVerdictId: String,
    model: String,
    reason: String,
    issuedAtMs: Long,
    expiresAtMs: Long
  ) extends Permit:
    val source: Source = Source.Judge

    override def verdictId: Option[String] = Some(judgeVerdictId)

    override def auditFields: List[(String, String)] =
      super.auditFields ++ List("verdictId" -> judgeVerdictId, "model" -> model)

  private final case class HumanPermitImpl(
    id: String,
    suspectId: String,
    action: Action,
    answeredCardId: String,
    clickedBy: String,
    reason: String,
    issuedAtMs: Long,
    expiresAtMs: Long
  ) extends Permit:
    val source: Source = Source.Human

    override def cardId: Option[String] = Some(answeredCardId).filter(_.nonEmpty)

    override def auditFields: List[(String, String)] =
      super.auditFields ++ List("cardId" -> answeredCardId, "clickedBy" -> clickedBy)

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

  /** 代理来源票（作者 2026-12-12 裁定 R2）：发起者 = 另一个会话里的模型。 */
  private final case class AgentPermitImpl(
    id: String,
    suspectId: String,
    action: Action,
    initiatorSessionId: String,
    reason: String,
    issuedAtMs: Long,
    expiresAtMs: Long
  ) extends Permit:
    val source: Source = Source.Agent

    override def auditFields: List[(String, String)] =
      super.auditFields :+ ("initiator" -> initiatorSessionId)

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

  /**
   * **死体收殓 / 硬事实终态化**（作者 2026-12-13 裁定）：无授权人、无嫌疑可问的确定性收尾
   * （对象已死、或阈值/硬事实已经成立）。`reason` 必留——它替代了判官的判词。
   */
  def deadBodySettled(
    suspectId: String,
    action: Action,
    reason: String,
    nowMs: Long = System.currentTimeMillis()
  ): Permit =
    lifecycle(action, Cause.DeadBodySettled, suspectId, nowMs, reason = reason)

  /** 分发器收工（本 turn 正常结束后的收尾）。 */
  def dispatcherFinished(suspectId: String, nowMs: Long = System.currentTimeMillis()): Permit =
    lifecycle(Action.StopChild, Cause.DispatcherTurnFinished, suspectId, nowMs)

  /** 检测器动手（P1/P2 过渡态；判官腿接管后调用点不动、签发点换掉）。 */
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
   * **用户直接命令**（非卡驱动：WS 上点「删除会话 / 取消 Flow / 重启父会话」）。
   *
   * 这三种动作**没有卡**可验——用户是在面板/连接上直接下的命令。因此 `cardId` 为空
   * （执行处的「必须确为已答卡」校验对它们不适用），但**操作者仍取真实来源**：
   * `actor` 必须是真实用户身份/连接标识，不许写死动作名。
   */
  def humanCommand(
    actor: String,
    suspectId: String,
    action: Action,
    reason: String,
    nowMs: Long = System.currentTimeMillis(),
    ttlMs: Long = DefaultTtlMs
  ): Permit =
    HumanPermitImpl(
      s"human-command-$actor-${action.toString}-$suspectId",
      suspectId,
      action,
      "",
      actor,
      reason,
      nowMs,
      nowMs + ttlMs
    )

  /**
   * **代理授权**（作者 2026-12-12 裁定 R2）：另一个会话里的模型经 `agent_control` 工具发起
   * 的取消/重启。与 `human` 的区别只在来源与「谁发起的」：票上带 `initiatorSessionId`，
   * 审计行多一个 `initiator=` 字段（模型不是人，不能记成 `human`；也不能算无授权人的
   * `lifecycle`）。现有「管理范围」权限检查照旧，不因此多出一张卡。
   */
  def agent(
    initiatorSessionId: String,
    suspectId: String,
    action: Action,
    reason: String,
    nowMs: Long = System.currentTimeMillis(),
    ttlMs: Long = DefaultTtlMs
  ): Permit =
    AgentPermitImpl(
      s"agent-$initiatorSessionId-${action.toString}-$suspectId",
      suspectId,
      action,
      initiatorSessionId,
      reason,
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
    ttlMs: Long = DefaultTtlMs,
    /** 收尾原因（可空）。给了就进审计行——`DeadBodySettled` 用它替代「判官的判词」。 */
    reason: String = ""
  ): Permit =
    LifecyclePermitImpl(
      s"lifecycle-$cause-${action.toString}-$suspectId",
      suspectId,
      action,
      cause,
      if reason.isEmpty then s"lifecycle teardown ($cause) — no authorization needed"
      else s"$reason (lifecycle cause=$cause)",
      nowMs,
      nowMs + ttlMs
    )
