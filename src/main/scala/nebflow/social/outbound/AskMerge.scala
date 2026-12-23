package nebflow.social.outbound

/**
 * feishu-askuser-multi-question 批（2026-12-23）：多问作答的**逐问累计**纯数学面。
 *
 * 根因（2026-12-23 16:55 现场，两问卡 requestId=asknb-7161dc7de2b54c10）：飞书桥
 * 每击一次卡按钮就用 `List(action)` 求 `AskPromptCodec.answers` —— 只有被点题有
 * 值、其余槽全 `""` —— 并立即 forward；hub `handleAnswered` 一条 Answered 即把
 * 整卡消费掉 ⇒ 未答题落 "(skipped)"（AskUserQuestionTool.formatAnswer 的既有
 * 空槽文案），卡面其余按钮再点时 rid 已不在册，回「这个问题已失效」。
 *
 * 本对象把「记录哪些题、槽值何时算有效、何时算答完」收成纯函数：卡点击臂与
 * 文本编号臂共用同一套判据，hub 仍是 open-ask 的唯一权威（每次点击/回复都先过
 * `listPendingAsks` 快照，累计缓存永不独立裁决）。
 *
 * 全部 TOTAL FUNCTION：纯值入、纯值出，无网络、无 IO、无渠道词汇（T-11）。
 */
object AskMerge:

  /**
   * 一个 rid 的累计态：题位（flat 视图 idx，0-based）→ 该题首个有效动作。
   * 先答为准：同一题位后到的动作被忽略（卡面由 alreadyAnswered 拒绝、文本臂
   * 回「已答过」），绝不覆盖。
   */
  type Recorded = Map[Int, PromptAction]

  /** The question index an action addresses. */
  private def qiOf(action: PromptAction): Int = action match
    case PromptAction.Pick(q, _) => q
    case PromptAction.Other(q, _) => q

  /**
   * Merge the incoming actions into the recorded set. Rules:
   *   · an already-recorded question index keeps its FIRST action (never overwritten);
   *   · an action whose slot value is EMPTY is dropped (on the static 1.0 card the
   *     「其他…」button never carries an input_value, so an empty-text Other is not
   *     an answer — recording it would flip the question to 「已选」 while its slot
   *     stays "", which would hang the set forever);
   *   · everything else is recorded.
   * Pure: the caller owns the accumulate-or-forward decision from the diff.
   */
  def record(flat: AskPromptCodec.FlatSet, recorded: Recorded, incoming: List[PromptAction]): Recorded =
    incoming.foldLeft(recorded) { (acc, action) =>
      val qi = qiOf(action)
      if acc.contains(qi) then acc
      else
        // flat.views renumbers idx == list position, so the slot for qi is position qi.
        val slot = AskPromptCodec.answers(flat.views, List(action)).lift(qi).getOrElse("")
        if slot.isEmpty then acc else acc.updated(qi, action)
    }

  /**
   * The questions a remote card face can actually answer: not `secret`（渠道
   * fail-closed，桌面面板作答）and not option-less（旧协议卡面没有自由输入框，
   * 无选项题在渠道上无可按的按钮——改前它们也恒落 ""，见 record 的空槽丢弃）。
   * Only these participate in the completion judge; every other slot stays ""
   * exactly as the pre-batch wire shape.
   */
  def answerable(flat: AskPromptCodec.FlatSet): List[PromptView] =
    flat.views.filterNot(v => v.secret || v.options.isEmpty)

  /**
   * The completion judge over a kept-slot list (`AskPromptCodec.answers` output,
   * position-aligned with `flat.views`): every answerable question's slot is
   * non-empty. This is the "最后一问再整体提交" moment — the click that answers
   * the last open answerable question turns the accumulated set into ONE forward.
   */
  def isComplete(flat: AskPromptCodec.FlatSet, kept: List[String]): Boolean =
    answerable(flat).forall(v => kept.lift(v.idx).exists(_.nonEmpty))

  /**
   * The display string of one recorded action (the A4 「已选：X」 line body):
   * a Pick shows the chosen option label, an Other the typed text. `None` = the
   * action has no display on this set (out-of-range — not reachable through
   * [[record]], which drops empty slots; a defensive caller turns None into a
   * refusal, never into a guessed label).
   */
  def displayOf(flat: AskPromptCodec.FlatSet, action: PromptAction): Option[String] =
    action match
      case PromptAction.Pick(qi, oi) =>
        flat.views.find(_.idx == qi).flatMap(_.options.lift(oi)).map(_.label)
      case PromptAction.Other(_, text) =>
        val t = text.trim
        Option.when(t.nonEmpty)(t)

end AskMerge
