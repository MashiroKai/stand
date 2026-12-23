package nebflow.agent

import munit.FunSuite

/**
 * A8 分支表 spec（design §4；作者裁定 2026-12-14 21:24/21:36 ③；Finish 即清场
 * 裁定 2026-12-19 10:53）：执行面**纯文本收尾**的四个分支，以及每个分支花掉几个模型轮。
 *
 * 判据单点在 [[FinishPolicy.textEnding]]（actor 里的 `handleExecutorTextEnding` 只是
 * 按这张表做动作），所以整条规则可以在无 actor 的情况下逐行钉住：
 *
 *   1. 有活在飞 + 提醒未用 ⇒ 提醒（点名数量 + bgwait），回合**不被接受**，+1 模型轮；
 *   2. 有活在飞 + 提醒用尽（3 次）⇒ 自动结束本会话非常驻等待型任务并按 done 交付，+0 轮；
 *   3. 没活 + 未调 Finish + 提醒未用 ⇒ 一条「call Finish」提醒，+1 轮；
 *   4. 没活 + 提醒用尽（1 次）⇒ 按 done 接受，载荷带 `[no-finish]`，+0 轮。
 *
 * 「root / bot / temp / ask 保持结束回合等唤醒」不在本表内：它们不进入
 * `handleExecutorTextEnding`（判据在 ladder 外层，见 [[FinishPolicySpec]]）。
 */
class FinishTurnBoundarySpec extends FunSuite:

  import FinishPolicy.{MaxFinishReminders, MaxInFlightReminders, TextEnding, llmRoundsFor, textEnding}

  test("A8 分支 1：有活在飞、提醒未用 ⇒ InFlightReminder，回合不被接受，花 1 个模型轮") {
    for reminder <- 0 until MaxInFlightReminders do
      val decision = textEnding(inFlight = 2, inFlightReminders = reminder, finishReminders = 0)
      assertEquals(decision, TextEnding.InFlightReminder(2, reminder + 1), s"reminder #$reminder")
      assertEquals(llmRoundsFor(decision), 1, "the reminder re-enters the loop exactly once")
  }

  test("A8 分支 1 的界：第 3 次提醒仍可发；计数逐次 +1、绝不越过上限") {
    val attempts = (0 until MaxInFlightReminders).map { r =>
      textEnding(inFlight = 1, inFlightReminders = r, finishReminders = 0) match
        case TextEnding.InFlightReminder(_, a) => a
        case other => fail(s"expected a reminder at $r, got $other")
    }
    assertEquals(attempts.toList, List(1, 2, 3))
  }

  test("A8 分支 2：有活在飞、3 次提醒用尽 ⇒ InFlightExhausted（自动清场并按 done 交付），0 模型轮") {
    val decision = textEnding(inFlight = 3, inFlightReminders = MaxInFlightReminders, finishReminders = 0)
    assertEquals(decision, TextEnding.InFlightExhausted(3))
    assertEquals(llmRoundsFor(decision), 0, "no further model round — finish clears the scene and delivers")
  }

  test("A8 分支 3：没活在飞、未调 Finish ⇒ 一条 FinishReminder（正文不被当结果），花 1 个模型轮") {
    val decision = textEnding(inFlight = 0, inFlightReminders = 0, finishReminders = 0)
    assertEquals(decision, TextEnding.FinishReminder(1))
    assertEquals(llmRoundsFor(decision), 1)
    assertEquals(MaxFinishReminders, 1, "exactly one reminder")
  }

  test("A8 分支 4：没活在飞、提醒用尽 ⇒ AcceptAsDone（按 done 接受 + [no-finish] 注记），0 模型轮") {
    val decision = textEnding(inFlight = 0, inFlightReminders = 0, finishReminders = MaxFinishReminders)
    assertEquals(decision, TextEnding.AcceptAsDone)
    assertEquals(llmRoundsFor(decision), 0)
  }

  test("A8 覆盖性：任意计数组合都落在四分支之一，且提醒分支的计数严格递增（有界、无环）") {
    for inFlight <- 0 to 3; inFlightRem <- 0 to MaxInFlightReminders; finishRem <- 0 to MaxFinishReminders do
      val decision = textEnding(inFlight, inFlightRem, finishRem)
      assert(decision.isInstanceOf[TextEnding], s"($inFlight,$inFlightRem,$finishRem) escaped the table")
      if inFlight > 0 && inFlightRem < MaxInFlightReminders then
        assert(llmRoundsFor(decision) == 1, s"in-flight reminder expected at ($inFlight,$inFlightRem,$finishRem)")
      if inFlight > 0 && inFlightRem >= MaxInFlightReminders then
        assertEquals(decision, TextEnding.InFlightExhausted(inFlight))
  }

  test("A8 分层不变式：只有提醒分支进入模型轮（'+1 轮' 从不发生在终态分支）") {
    val terminal = List(textEnding(2, MaxInFlightReminders, 0), textEnding(0, 0, MaxFinishReminders))
    terminal.foreach(d => assertEquals(llmRoundsFor(d), 0, s"$d must not cost a model round"))
  }
end FinishTurnBoundarySpec
