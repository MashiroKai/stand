package nebflow.social.outbound

import munit.FunSuite

/**
 * Offline spec for the multi-question ask accumulation (feishu-askuser-multi-question
 * 批, 2026-12-23): the pure record / judge / display math that lets a Feishu card
 * (or the numbered text leg) answer one question per interaction WITHOUT closing
 * the hub ask until the last answerable question is answered.
 *
 * Root cause pinned here in its wire shape: feeding ONE action to
 * `AskPromptCodec.answers` yields a full-length array with every other slot ""
 * —
 * the hub consumes the whole ask on that single Answered and the unanswered
 * questions render "(skipped)". The accumulation turns N clicks into ONE
 * complete array.
 */
class AskMergeSpec extends FunSuite:

  private def view(
    idx: Int,
    q: String,
    opts: List[String],
    allowOther: Boolean = true,
    multiple: Boolean = false,
    secret: Boolean = false
  ): PromptView =
    PromptView(
      idx,
      q,
      opts.map(o => PromptOption(o)),
      allowOther = allowOther,
      multiple = multiple,
      secret = secret
    )

  /** A two-question flat set, no dependsOn — the incident shape (16:55 卡). */
  private def twoQuestionFlat: AskPromptCodec.FlatSet =
    AskPromptCodec.flatten(
      List(
        view(0, "要接自动告警吗？", List("要", "不要")),
        view(1, "要改成开机常驻吗？", List("要", "不要"))
      )
    )

  test("one action alone yields the half-empty array — the pinned root-cause shape") {
    val flat = twoQuestionFlat
    val kept = AskPromptCodec.answers(flat.views, List(PromptAction.Pick(1, 0)))
    // Q2 answered, Q1 slot "" — forwarded as-is pre-batch, the engine rendered "(skipped)".
    assertEquals(kept, List("", "要"))
    assertEquals(flat.expandAnswerSlots(kept), List("", "要"))
    assertEquals(AskMerge.isComplete(flat, kept), false)
  }

  test("record accumulates one slot per interaction until every answerable question is answered") {
    val flat = twoQuestionFlat
    val afterFirst = AskMerge.record(flat, Map.empty, List(PromptAction.Pick(0, 1)))
    assertEquals(afterFirst, Map(0 -> PromptAction.Pick(0, 1)))
    val kept1 = AskPromptCodec.answers(flat.views, afterFirst.values.toList)
    assertEquals(AskMerge.isComplete(flat, kept1), false)

    val afterSecond = AskMerge.record(flat, afterFirst, List(PromptAction.Pick(1, 0)))
    assertEquals(afterSecond.size, 2)
    val kept2 = AskPromptCodec.answers(flat.views, afterSecond.values.toList)
    assertEquals(AskMerge.isComplete(flat, kept2), true)
    // The merged forward is the complete array — never the half-empty one.
    assertEquals(flat.expandAnswerSlots(kept2), List("不要", "要"))
  }

  test("record keeps the FIRST action per question (never overwritten)") {
    val flat = twoQuestionFlat
    val recorded = AskMerge.record(flat, Map(0 -> PromptAction.Pick(0, 0)), List(PromptAction.Pick(0, 1)))
    assertEquals(recorded, Map(0 -> PromptAction.Pick(0, 0)))
  }

  test("record drops an empty-slot action — the card's 其他… button carries no input_value") {
    val flat = twoQuestionFlat
    val recorded = AskMerge.record(flat, Map.empty, List(PromptAction.Other(0, "")))
    assertEquals(recorded, Map.empty[Int, PromptAction])
    // a typed Other IS an answer
    val typed = AskMerge.record(flat, Map.empty, List(PromptAction.Other(0, "自定义方案")))
    assertEquals(typed, Map(0 -> PromptAction.Other(0, "自定义方案")))
  }

  test("secret questions are exempt from the judge (channel only answers non-secret questions)") {
    val flat = AskPromptCodec.flatten(
      List(view(0, "普通题", List("A", "B")), view(1, "密码题", List(), secret = true))
    )
    val recorded = AskMerge.record(flat, Map.empty, List(PromptAction.Pick(0, 0)))
    val kept = AskPromptCodec.answers(flat.views, recorded.values.toList)
    assertEquals(AskMerge.isComplete(flat, kept), true)
    // the secret slot stays "" on the wire — the engine's own receipt semantics
    assertEquals(flat.expandAnswerSlots(kept), List("A", ""))
  }

  test("option-less questions are exempt from the judge (no button exists on the static card face)") {
    val flat = AskPromptCodec.flatten(
      List(view(0, "有选项题", List("A", "B")), view(1, "纯自由文本题", List()))
    )
    val recorded = AskMerge.record(flat, Map.empty, List(PromptAction.Pick(0, 1)))
    val kept = AskPromptCodec.answers(flat.views, recorded.values.toList)
    assertEquals(AskMerge.isComplete(flat, kept), true)
  }

  test("displayOf maps a pick to its label and an other to its typed text") {
    val flat = twoQuestionFlat
    assertEquals(AskMerge.displayOf(flat, PromptAction.Pick(1, 0)), Some("要"))
    assertEquals(AskMerge.displayOf(flat, PromptAction.Other(0, "看情况")), Some("看情况"))
    // an empty Other has no display (and never gets recorded)
    assertEquals(AskMerge.displayOf(flat, PromptAction.Other(0, "  ")), None)
    // an out-of-range pick has no display (record never lets one in; defensive None)
    assertEquals(AskMerge.displayOf(flat, PromptAction.Pick(0, 9)), None)
  }

  test("flatten + accumulation keep the ORIGINAL slot alignment when a dependsOn question is dropped") {
    // q1 depends on q0; q2 depends on q1. If q0 is answered 要… nothing is dropped here —
    // but a self-ref question IS dropped by construction, shifting the kept set.
    val views = List(
      view(0, "q0", List("A", "B")),
      view(1, "q1-selfref", List("A")).copy(dependsOnRef = Some("q1-selfref"), id = Some("q1-selfref"))
    )
    val flat = AskPromptCodec.flatten(views)
    assertEquals(flat.views.map(_.question), List("q0")) // q1 unreachable — not sent
    val recorded = AskMerge.record(flat, Map.empty, List(PromptAction.Pick(0, 0)))
    val kept = AskPromptCodec.answers(flat.views, recorded.values.toList)
    assertEquals(AskMerge.isComplete(flat, kept), true)
    // expand restores FULL original size with the dropped slot ""
    assertEquals(flat.expandAnswerSlots(kept), List("A", ""))
  }
