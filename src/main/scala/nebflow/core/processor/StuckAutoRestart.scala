package nebflow.core.processor

import nebflow.actor.{AgentKind, AgentRecord}

/**
 * #5247 —— stuck 自动出口的纯判据件（无 IO、无时钟）：
 *
 * 背景（诊断 `agent-stall-20261217` B5–B7）：TaskStuckWatcher 判定 stuck 后走
 * `KillGate.request`；判官回 `escalate_human`、但卡面未挂出（`Escalated("")`）或
 * 卡面从未挂出过（同段去重）时，旧实现一律「零动作」，30s 一拍空转 8h+。
 *
 * 本对象承载三件可独立单测的判据（TaskStuckWatcher 只做 IO 编排：
 * 重启入口复用 `AgentControlTool.restartByWatchdog`；超限冻结复用
 * `DelegateFreeze`）：
 *
 *  1. **进展证据三态**（[[Evidence]] / [[judgeEvidence]]）——误杀防护核心：
 *     - `Progressing`：正信号新鲜（沿用 `lastProgressSignalAt` 与授权联动窗，
 *       见 `TaskStuckWatcher.hasProgressSignal` / `effectiveProgressWindowMs`）
 *       ⇒ 长跑但有进展 = 不动；
 *     - `NoProgress`：无在飞工具且事件流停滞（无在飞 LLM 已在类④ 分流）或
 *       **Bash 工具相位**沿用既有活动桥的 no-progress 信号（BashTool 30s 采样：
 *       stdout 行数增长 / CPU 增量 / sleep-like 才写正信号；无正信号 = 观察窗内
 *       输出字节与 CPU 时间都不增长）⇒ 可自动重启；
 *     - `Inconclusive`：工具相位但该工具**没有进度传感器**（如 Grep/Glob/Read）
 *       ⇒ 拿不准 ⇒ **只通知、不重启**（作者裁定：拿不准 → 只通知、不重启）。
 *     红线不变：不读 `processActivityMs`、不改工具层。
 *
 *  2. **重启预算**（[[WindowMs]] / [[MaxRestarts]] / [[decide]]）：沿用既有口径
 *     「5 分钟内最多 2 次」；超限 ⇒ 冻结（不是 failed），同一冻结只通知一次
 *     （[[State.frozenAt]] 落位后本 watcher 不再重复通知；registry 置 Frozen 后
 *     下一拍本就不再进候选集）。
 *
 *  3. **通知去重**（[[State.notifiedKeys]]）：拿不准 / 无法自动重启只通知一次
 *     （按段键去重；同段再判不重复刷屏）。
 */
object StuckAutoRestart:

  /** 自动重启预算窗（与既有重启预算口径一致：5 分钟）。 */
  val WindowMs: Long = 5 * 60 * 1000L

  /** 同一任务在窗内最多自动重启次数；再次判定无进展 ⇒ 转冻结。 */
  val MaxRestarts: Int = 2

  /** 冻结触发源线值（落 `DelegateRegistry.Record.frozenTrigger`）。 */
  val Trigger: String = "stuck-auto-restart-exhausted"

  /**
   * 每会话的自动出口账本（跨扫描拍累积；内存态，与 stopCounts/ledger 同族）。
   *
   * @param restartAtMs   已执行的自动重启时刻（只保留预算窗内用于计数）
   * @param frozenAt      已转冻结的时刻（Some = 已冻结/已通知；同一冻结不再通知）
   * @param notifiedKeys  已发过「仅通知」的段键集合（拿不准 / 无法自动重启去重）
   */
  final case class State(
    restartAtMs: List[Long] = Nil,
    frozenAt: Option[Long] = None,
    notifiedKeys: Set[String] = Set.empty
  ):
    def isFrozen: Boolean = frozenAt.isDefined
    def recent(now: Long): List[Long] = restartAtMs.filter(t => now - t <= WindowMs)

  /** 进展证据三态（见对象头注 1）。 */
  enum Evidence:
    case Progressing
    case NoProgress
    case Inconclusive

  /** 预算判词（纯函数）。 */
  enum BudgetDecision:
    case AlreadyFrozen
    case Restart(attempt: Int)
    case Freeze(restartsInWindow: Int)

  /** 自动重启只对受监督的子代理（有父引用的 Delegate）开放；根/Flow 维持既有腿。 */
  def isAutoRestartEligible(rec: AgentRecord): Boolean =
    rec.kind == AgentKind.Delegate && rec.parentRef.isDefined

  /**
   * 进展证据判据（唯一实现单点；不读任何进程 CPU / processActivityMs）：
   *
   *   1. 工具相位（`currentToolStartedAt > 0`）：
   *      - 正信号在有效窗内新鲜 ⇒ Progressing（长任务不被误杀）；
   *      - 无正信号 ∧ 工具是 Bash（唯一有活动桥进度传感器的工具）⇒ NoProgress；
   *      - 无正信号 ∧ 其它工具（Grep 等无传感器）⇒ Inconclusive（拿不准 ⇒ 只通知）。
   *   2. 无工具相位：
   *      - 正信号新鲜 ⇒ Progressing；
   *      - 否则（事件流停滞、无在飞工具、无在飞 LLM）⇒ NoProgress。
   */
  def judgeEvidence(
    rec: AgentRecord,
    now: Long,
    progressWindowMs: Long = nebflow.shared.Defaults.StuckProgressSignalWindowMs
  ): Evidence =
    val window = TaskStuckWatcher.effectiveProgressWindowMs(rec.currentToolDeadlineMs, progressWindowMs)
    val advancing = TaskStuckWatcher.hasProgressSignal(rec, now, window)
    if rec.currentToolStartedAt > 0 then
      if advancing then Evidence.Progressing
      else if rec.currentToolName.exists(_.contains("Bash")) then Evidence.NoProgress
      else Evidence.Inconclusive
    else if advancing then Evidence.Progressing
    else Evidence.NoProgress

  /** 进展证据摘要（进结构化日志/通知；只含信号年龄与传感器有无，不含 CPU/输出快照）。 */
  def evidenceSummary(rec: AgentRecord, now: Long, evidence: Evidence): String =
    val signalAge = if rec.lastProgressSignalAt > 0 then (now - rec.lastProgressSignalAt) / 1000L else -1L
    val signalNote =
      if signalAge < 0 then "no progress signal ever seen"
      else s"last progress signal ${signalAge}s ago"
    evidence match
      case Evidence.Progressing => s"fresh progress signal ($signalNote)"
      case Evidence.NoProgress =>
        if rec.currentToolStartedAt > 0 then
          s"Bash no-progress: activity bridge reported no fresh progress signal while the tool is in flight ($signalNote)"
        else s"no tool in flight, event stream stalled, no in-flight LLM ($signalNote)"
      case Evidence.Inconclusive =>
        s"tool '${rec.currentToolName.getOrElse("?")}' has no progress sensor; cannot distinguish a long run from a hang ($signalNote)"

  /** 预算判词（纯函数）：已冻结 ⇒ AlreadyFrozen；窗内已满 MaxRestarts ⇒ Freeze；否则 Restart。 */
  def decide(state: State, now: Long): BudgetDecision =
    if state.isFrozen then BudgetDecision.AlreadyFrozen
    else
      val recent = state.recent(now)
      if recent.size >= MaxRestarts then BudgetDecision.Freeze(recent.size)
      else BudgetDecision.Restart(recent.size + 1)

  /** 记一次已执行的自动重启（推进预算窗内计数）。 */
  def recordRestart(state: State, now: Long): State =
    state.copy(restartAtMs = state.recent(now) :+ now)

  /** 记一次冻结（去重锚：同一冻结只通知一次）。 */
  def recordFrozen(state: State, now: Long): State =
    state.copy(frozenAt = Some(now))

  /** 长任务有进展时不消耗/不误杀：用于测试与文档的判词文本。 */
  def evidenceWire(e: Evidence): String = e match
    case Evidence.Progressing => "progressing"
    case Evidence.NoProgress => "no-progress"
    case Evidence.Inconclusive => "inconclusive"
