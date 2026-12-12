package nebflow.agent

/**
 * RestartBreaker —— 重启熔断器的**形态计数**判据（kill-gate 变更 P0-d 止血，2026-12-12）。
 *
 * == 为什么换轴（现状核实的结论）==
 * 旧判据是「`withinTimeRange` 时间窗内重启次数 ≥ `maxRestarts`」（`BackoffSupervisor`
 * 的两条腿：崩溃重启与空烧续推）。它与真实事故周期**对不上**：一次「被掐 → 落盘 →
 * 重派 → 又被掐」的完整周期实测约 10.5 分钟，明显长于 5 分钟窗（`Defaults` 侧窗值），
 * 于是每次重启前窗里只剩 1 次旧记录 ⇒ `recent.length < maxRestarts` 永远成立 ⇒
 * **熔断器结构不可达**，12-11 那晚 13 次重启无人拦。
 *
 * 新口径（design §10.1）：按**形态**计数，不按时间窗。
 *   - 形态指纹 `fingerprint` = 被掐原因（`trigger`）+ 在飞工具名；
 *   - 计数在「连续同形 **且** 重启后没有新进展信号（`lastProgressSignalAt` 未推进）」
 *     时才累加；一旦形态变了或出现新进展 ⇒ 清零重计（人点「重启它」也走清零路径）；
 *   - 触顶 ⇒ 调用方**转人工**（不再静默继续重启）。`withinTimeRange` 从此只作日志
 *     描述（保留原值与原措辞，不再参与任何计数）。
 *
 * 纪律：本对象是纯函数（零 IO、零时钟），状态由调用方用 `Ref` 持有——
 * 可独立单测，且「第几次」的判定不依赖真实时间。P1 之后判词类别进指纹（design
 * §10.1 的「判词类别哈希」分量）时只改 `fingerprint` 的入参，不改判据。
 */
object RestartBreaker:

  /** 熔断形态指纹（被掐原因 + 在飞工具名；无在飞工具记 `-`）。 */
  def fingerprint(trigger: String, toolName: Option[String]): String =
    s"${trigger.trim}|${toolName.map(_.trim).filter(_.nonEmpty).getOrElse("-")}"

  /**
   * 熔断状态（内存态，跨重启保留；进程重启后从零开始——重启本身已是新 episode）。
   *
   * @param fp                    上一次计入的形态指纹（空 = 从未计数）
   * @param consecutive           连续同形且无新进展的重启次数
   * @param progressAtLastRestart 上一次重启时刻该会话的正信号读数（用于判「有没有新进展」）
   */
  final case class State(fp: String = "", consecutive: Int = 0, progressAtLastRestart: Long = -1L)

  /** 判词（闭集）：允许重启 / 清零后允许 / 触顶转人工。 */
  enum Decision:
    case Allow
    case AllowAfterReset
    case Trip
  end Decision

  /**
   * 计数判据（纯函数）。
   *
   * `cap <= 0` = **一次自动重启都不许**（`maxRestarts = 0` 的既有语义，逐字保持：旧代码
   * 的 `recent.length < maxRestarts` 在 0 时恒假 ⇒ 任何一次事件都直接走耗尽出口）。
   *
   * @param state       当前状态
   * @param fp          本次形态指纹
   * @param progressNow 本次重启时刻该会话的正信号读数（`AgentRecord.lastProgressSignalAt`）
   * @param cap         连续同形上限（= 既有 `maxRestarts`；达到即触顶，不再自动重启）
   */
  def decide(state: State, fp: String, progressNow: Long, cap: Int): (Decision, State) =
    if cap <= 0 then (Decision.Trip, State(fp, state.consecutive + 1, progressNow))
    // 形态变了 ⇒ 这是另一件事，计数清零后放行（不得用旧形态的欠账拦新形态）。
    else if state.fp != fp then (Decision.Allow, State(fp, 1, progressNow))
    // 出现新进展 ⇒ 上一次重启**有效**，欠账清零后放行（「有新进展 ⇒ 计数清零」负控）。
    else if progressNow > state.progressAtLastRestart then (Decision.Allow, State(fp, 1, progressNow))
    else
      val next = state.consecutive + 1
      // 触顶：第 cap 次同形且无进展 ⇒ 转人工（本次不再自动重启）。
      if state.consecutive >= cap then (Decision.Trip, State(fp, next, progressNow))
      else (Decision.Allow, State(fp, next, progressNow))

  /** 人显式清零（人点「重启它」/ 显式重派）：下一次从零开始计。 */
  def cleared: State = State()
end RestartBreaker
