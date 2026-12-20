package nebflow.core.compact

import munit.FunSuite
import nebflow.shared.{Message, MessageRole}

/**
 * CompactionProfile.fromDepth routing (depth + sessionId prefix).
 *
 * 2026-12-17 A 类第一批清理：旧团队 Manager 档（isLead / isTeamLeadForCompaction）
 * 删除——团队面退役后唯一置位点恒 false ⇒ 永不选中；depth-1 无前缀会话一律 Worker。
 */
class CompactionProfileSpec extends FunSuite:

  test("depth 0 is always Root"):
    assertEquals(CompactionProfile.fromDepth(0), CompactionProfile.Root)

  test("depth 1 without a known prefix gets Worker"):
    assertEquals(CompactionProfile.fromDepth(1), CompactionProfile.Worker)

  test("depth 2+ is always Worker"):
    assertEquals(CompactionProfile.fromDepth(2), CompactionProfile.Worker)
    assertEquals(CompactionProfile.fromDepth(3), CompactionProfile.Worker)

  private def text(m: Message): String = m.content.swap.getOrElse("")

  test("buildCompactReminder depth 1 uses the sub-session prompt"):
    val workerMsg = text(CompactService.buildCompactReminder(1))
    assert(workerMsg.contains("task sub-session"), s"sub-session prompt expected: ${workerMsg.take(80)}")
    assert(!workerMsg.contains("FLOW WORKER"), "old FLOW WORKER copy must be gone")

  test("single-stage: worker compact reminder demands full unfinished-task state"):
    // 2026-08-31 redesign — the save turn is gone; the compact summary is the
    // worker's ONLY recovery carrier, so it must explicitly forbid deferring
    // state to a memory file.
    val workerMsg = text(CompactService.buildCompactReminder(1))
    assert(workerMsg.contains("NO persistent memory fallback"), s"worker prompt expected: ${workerMsg.take(80)}")

  // ── 2026-09-03 per-level compaction prompts (spec §4.1) ──

  test("depth 0 is Root regardless of sessionId"):
    assertEquals(CompactionProfile.fromDepth(0, sessionId = Some("dispatcher-ab12cd34")), CompactionProfile.Root)
    assertEquals(CompactionProfile.fromDepth(0, sessionId = Some("node-ab12cd34")), CompactionProfile.Root)
    assertEquals(CompactionProfile.fromDepth(0, sessionId = None), CompactionProfile.Root)

  test("depth 1 + dispatcher- prefix → Dispatcher"):
    assertEquals(
      CompactionProfile.fromDepth(1, sessionId = Some("dispatcher-ab12cd34")),
      CompactionProfile.Dispatcher
    )

  test("depth 1 + node- prefix → ProjectNode"):
    assertEquals(CompactionProfile.fromDepth(1, sessionId = Some("node-ab12cd34")), CompactionProfile.ProjectNode)

  test("legacy prefixes keep old routing"):
    assertEquals(CompactionProfile.fromDepth(1, sessionId = Some("dag-flow1-n2-123456")), CompactionProfile.Worker)
    assertEquals(CompactionProfile.fromDepth(1, sessionId = Some("delegate-x")), CompactionProfile.Worker)
    assertEquals(CompactionProfile.fromDepth(1, sessionId = Some("subtask-y")), CompactionProfile.Worker)
    assertEquals(CompactionProfile.fromDepth(1, sessionId = None), CompactionProfile.Worker)

  test("depth 2+ is always Worker regardless of sessionId prefix"):
    assertEquals(CompactionProfile.fromDepth(2, sessionId = Some("dispatcher-ab12cd34")), CompactionProfile.Worker)
    assertEquals(CompactionProfile.fromDepth(2, sessionId = Some("node-ab12cd34")), CompactionProfile.Worker)
    assertEquals(CompactionProfile.fromDepth(3, sessionId = None), CompactionProfile.Worker)

  test("buildCompactReminder routes by sessionId"):
    assert(text(CompactService.buildCompactReminder(0, sessionId = Some("s1"))).contains("You are the main Stand bot."))
    // Batch 1 retired Dispatcher/ProjectNode compaction prompts — they route to MainBotCompactReminder
    assert(
      text(CompactService.buildCompactReminder(1, sessionId = Some("dispatcher-x")))
        .contains("You are the main Stand bot.")
    )
    assert(
      text(CompactService.buildCompactReminder(1, sessionId = Some("node-x")))
        .contains("You are the main Stand bot.")
    )
    assert(text(CompactService.buildCompactReminder(1)).contains("task sub-session"))
    assert(!text(CompactService.buildCompactReminder(1)).contains("FLOW WORKER"))

  test("Nebula prompt sections"):
    val msg = text(CompactService.buildCompactReminder(0))
    for section <- Seq(
        "Global Mission Board",
        "In-Flight Dispatches",
        "Facts, Decisions and Rulings",
        "Pending / Blocked Items and their Gates"
      )
    do assert(msg.contains(section), s"nebula prompt missing section: $section")

  test("Dispatcher and Node sessionIds fall back to Root prompt sections"):
    val dispMsg = text(CompactService.buildCompactReminder(1, sessionId = Some("dispatcher-x")))
    assert(dispMsg.contains("Global Mission Board"), s"dispatcher fallback missing Root section")
    val nodeMsg = text(CompactService.buildCompactReminder(1, sessionId = Some("node-x")))
    assert(nodeMsg.contains("Global Mission Board"), s"node fallback missing Root section")

  test("all active prompts keep no-memory-fallback declaration"):
    val workerMsg = text(CompactService.buildCompactReminder(1))
    assert(
      workerMsg.contains("NO memory fallback") || workerMsg.contains("NO persistent memory"),
      s"worker prompt expected: ${workerMsg.take(80)}"
    )
end CompactionProfileSpec
