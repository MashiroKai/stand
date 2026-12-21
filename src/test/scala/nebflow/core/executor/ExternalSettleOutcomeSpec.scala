package nebflow.core.executor

import munit.FunSuite

import ExternalSessionRunner.{Outcome, Settlement, settlementOf}

/**
 * 状态三态批（2026-12-20 作者裁定①）判定纯面——**修前红修后绿的口径对照表**。
 *
 * 事故基线（取证批 2026-12-20）：`settleLocked` 旧口径把「收集期 diagnostic 非空
 * → incomplete → Failed」置于退出码/协议成功之上——活交付（协议 success + 完整
 * 文本）只因 Windows 瞬时文件锁（AccessDeniedException 只记了类名）就被标「失败」。
 *
 * 钉住的判据顺序（改顺序就是改语义）：
 *   1. 失败 = 无协议终局 ∨ 无交付文本 ∨ result is_error；
 *   2. 部分完成 = 有交付，但有被拒动作（deniedCount>0）∨ 退出码非 0；
 *   3. 已完成 = 协议终局 success ＋ 交付完整——diagnostic 只降为备注。
 */
class ExternalSettleOutcomeSpec extends FunSuite:

  private val fullDelivery = List(
    ExternalMessageCollector.CollectedMessage("run/b/block/0", "Report body.", Some("b"), 0)
  )

  private def settle(
    cancelled: Boolean = false,
    hasTerminal: Boolean = true,
    messages: List[ExternalMessageCollector.CollectedMessage] = fullDelivery,
    protocolFailed: Boolean = false,
    deniedTools: List[String] = Nil,
    exitCode: Option[Int] = Some(0),
    diagnostic: Option[String] = None
  ): Settlement =
    settlementOf(
      cancelled,
      hasTerminal,
      messages.exists(_.text.trim.nonEmpty),
      protocolFailed,
      deniedTools,
      exitCode,
      diagnostic
    )

  // ── 反例修红：success + diagnostic ≠ 失败（事故本体）──────────────────────

  test("protocol success with collection-time diagnostic reads Completed with notes (never Failed)"):
    val s = settle(diagnostic = Some("AccessDeniedException: 另一个程序正在使用此文件，进程无法访问。"))
    assertEquals(s.outcome, Outcome.Completed)
    assertEquals(s.reason, None) // 备注走任务行 diagnostic / 回执 metadata，不进 reason
    assertEquals(s.incomplete, false)

  test("empty-diagnostic clean success reads Completed"):
    val s = settle()
    assertEquals(s.outcome, Outcome.Completed)
    assertEquals(s.reason, None)

  // ── 部分完成 ─────────────────────────────────────────────────────────────

  test("denied actions with a full delivery read Partial with the denied bill as reason"):
    val s = settle(deniedTools = List("Bash", "Bash", "Bash"))
    assertEquals(s.outcome, Outcome.Partial("Delivered with 3 denied action(s) (Bash)"))
    assertEquals(s.reason, Some("Delivered with 3 denied action(s) (Bash)"))
    assertEquals(s.incomplete, false)

  test("non-zero exit with a full delivery reads Partial"):
    val s = settle(exitCode = Some(2))
    assertEquals(s.outcome, Outcome.Partial("Delivered with non-zero exit 2"))
    assertEquals(s.incomplete, false)

  // ── 失败（三类判据，顺序即语义）──────────────────────────────────────────

  test("missing protocol terminal reads Failed even when text was delivered"):
    val s = settle(hasTerminal = false)
    assertEquals(s.outcome, Outcome.Failed("Result collection incomplete"))
    assertEquals(s.incomplete, true)

  test("is_error result reads Failed even with delivered text"):
    val s = settle(protocolFailed = true, diagnostic = Some("Execution blew up"))
    assertEquals(s.outcome, Outcome.Failed("External CLI result reported an error: Execution blew up"))
    assertEquals(s.incomplete, false)

  test("no deliverable text reads Failed even with a success terminal"):
    val s = settle(messages = Nil)
    assertEquals(s.outcome, Outcome.Failed("No deliverable text was captured from the external CLI stream"))
    assertEquals(s.incomplete, true)

  test("denied actions do NOT rescue a no-delivery run from Failed (partial requires a delivery)"):
    val s = settle(messages = Nil, deniedTools = List("Bash"))
    assertEquals(s.outcome.isInstanceOf[Outcome.Failed], true)

  // ── 取消 ─────────────────────────────────────────────────────────────────

  test("cancelled reads Cancelled with its own reason"):
    val s = settle(cancelled = true, diagnostic = Some("unrelated note"))
    assertEquals(s.outcome, Outcome.Cancelled)
    assertEquals(s.reason, Some("Cancelled"))
end ExternalSettleOutcomeSpec
