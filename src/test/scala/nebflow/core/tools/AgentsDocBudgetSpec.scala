package nebflow.core.tools

import cats.effect.unsafe.implicits.global
import io.circe.JsonObject
import io.circe.syntax.*
import munit.FunSuite
import nebflow.agent.ContextRefresher
import nebflow.shared.{MemoryBudget, ToolCall}

import java.nio.charset.StandardCharsets
import java.nio.file.Files

/**
 * M1b AGENTS.md 长度闸 spec（作者 2026-12-19 令）：
 *   - 预算目标 `agents_doc`：软线 2KB / 32 行、硬顶 4KB / 40 行；
 *   - 执行器 Write / Edit 直写：超硬顶拒绝（零写盘 + 审计），超软线放行 + WARN；
 *   - Bash 超硬顶：`verifyAgentsDocCap` 回滚 + 审计事件；超软线只 WARN；
 *   - ContextRefresher 超软线注入清理提醒；
 *   - 仓内 memory-consolidation seed 存在且覆盖「当前 Bot 的 Soul / Memory + 共享
 *     User + AGENTS.md 规则目录」。
 */
class AgentsDocBudgetSpec extends FunSuite:

  override def beforeEach(context: munit.BeforeEach): Unit =
    MemoryDirectWriteGuard.resetForTest()
    super.beforeEach(context)

  private val Epoch = 1_700_000_000_000L

  private def bashCall(command: String): ToolCall =
    ToolCall("call-b", "Bash", JsonObject("command" -> command.asJson))

  private def newWs(prefix: String): os.Path =
    val ws = os.temp.dir(prefix = s"agents-doc-$prefix") / "ws"
    os.makeDir.all(ws)
    ws

  // ── MemoryBudget thresholds ─────────────────────────────────

  test("agents_doc constants: soft 2KB / 32 lines, hard 4KB / 40 lines"):
    assertEquals(MemoryBudget.AgentsDocSoftBytes, 2048L)
    assertEquals(MemoryBudget.AgentsDocHardBytes, 4096L)
    assertEquals(MemoryBudget.AgentsDocSoftLines, 32)
    assertEquals(MemoryBudget.AgentsDocHardLines, 40)

  test("agentsDocContentVerdict: within / warn (soft byte or line) / exceeded (hard byte or line)"):
    val within = "a" * 100
    assert(MemoryBudget.agentsDocContentVerdict(within).isInstanceOf[MemoryBudget.Within.type])

    // Soft byte line (>2KB, <=4KB and <=40 lines)
    val softBytes = (1 to 30).map(_ => "a" * 80).mkString("\n") // 30 lines, ~2.4KB
    assert(MemoryBudget.utf8Bytes(softBytes) > 2048 && MemoryBudget.utf8Bytes(softBytes) <= 4096)
    assert(MemoryBudget.agentsDocContentVerdict(softBytes).isInstanceOf[MemoryBudget.Warn])

    // Soft line line (>32 lines, small bytes)
    val softLines = (1 to 33).map(_ => "x").mkString("\n")
    assert(MemoryBudget.agentsDocContentVerdict(softLines).isInstanceOf[MemoryBudget.Warn])

    // Hard byte line (>4KB)
    val hardBytes = "a" * 4097
    assert(MemoryBudget.agentsDocContentVerdict(hardBytes).isInstanceOf[MemoryBudget.Exceeded])

    // Hard line line (>40 lines)
    val hardLines = (1 to 41).map(_ => "x").mkString("\n")
    assert(MemoryBudget.agentsDocContentVerdict(hardLines).isInstanceOf[MemoryBudget.Exceeded])

  test("MemoryBudget.verdict supports the agents_doc target (bytes-only view)"):
    assert(MemoryBudget.verdict("agents_doc", 100).isInstanceOf[MemoryBudget.Within.type])
    assert(MemoryBudget.verdict("agents_doc", 2049).isInstanceOf[MemoryBudget.Warn])
    assert(MemoryBudget.verdict("agents_doc", 4097).isInstanceOf[MemoryBudget.Exceeded])

  // ── classify / preCheck / postWriteReminder ─────────────────

  test("classify recognizes AGENTS.md as agents_doc and preCheck refuses over-hard writes (zero write)"):
    val ws = newWs("precheck")
    val path = ws / "AGENTS.md"
    assertEquals(MemoryDirectWriteGuard.classify(path.toString), Some("agents_doc"))
    val overHard = (1 to 41).map(i => s"- rule $i").mkString("\n")
    val refused = MemoryDirectWriteGuard.preCheck(path.toString, overHard)
    assert(refused.isLeft, "over-hard AGENTS.md write must be refused")
    val msg = refused.swap.toOption.get.message
    assert(msg.contains("AGENTS_DOC_BUDGET"), msg)
    assert(msg.contains("hard cap"), msg)
    assert(msg.contains("split") || msg.contains("linked docs"), "tells the caller to split into docs")
    assert(!Files.exists(path.toNIO), "preCheck is read-only — target file is not created")

    // Soft-line write passes preCheck (reminder rides postWriteReminder).
    val soft = (1 to 33).map(i => s"- rule $i").mkString("\n")
    assert(MemoryDirectWriteGuard.preCheck(path.toString, soft).isRight)
    val within = "# AGENTS.md\n- one rule\n"
    assert(MemoryDirectWriteGuard.preCheck(path.toString, within).isRight)

  test("postWriteReminder: AGENTS.md over the soft line emits a cleanup reminder; within is empty"):
    val ws = newWs("remind")
    val path = ws / "AGENTS.md"
    os.write.over(path, (1 to 33).map(i => s"- rule $i").mkString("\n"))
    val r = MemoryDirectWriteGuard.postWriteReminder(path.toString, nowMs = Epoch + 1_000L)
    assert(r.startsWith("<system-reminder>"), r)
    assert(r.contains("AGENTS.md budget WARN"), r)
    assert(r.contains("short rule catalog, not memory"), r)
    assert(r.contains("hard cap"), r)

    os.write.over(path, "# AGENTS.md\n- one rule\n")
    assertEquals(MemoryDirectWriteGuard.postWriteReminder(path.toString, nowMs = Epoch + 2_000L), "")

  // ── Bash path: verifyAgentsDocCap ───────────────────────────

  test("Bash over-hard AGENTS.md write is rolled back to the pre-execution copy with an event"):
    val ws = newWs("bash-rollback")
    val path = ws / "AGENTS.md"
    val before = "# AGENTS.md\n- short rule\n"
    os.write.over(path, before)
    val call = bashCall("echo extra >> AGENTS.md")
    val pre = AuthoritativeFallbackGuard
      .captureAgentsDocPreState(call, AuthoritativeFilesConfig.default, Some(ws.toString), Some(ws.toString))
      .unsafeRunSync()
    assert(pre.exists(_.path.getFileName.toString.equalsIgnoreCase("AGENTS.md")), s"pre states: $pre")
    assert(pre.find(_.existed).exists(_.content.nonEmpty), "pre copy captured")

    // Simulate the approved Bash write exceeding the hard cap.
    os.write.over(path, (1 to 45).map(i => s"- rule $i with a long description").mkString("\n"))
    val events = AuthoritativeFallbackGuard.verifyAgentsDocCap(pre, "sid-1", "exec-agent").unsafeRunSync()
    assert(events.nonEmpty, "over-hard Bash write produces a rollback event")
    assert(events.exists(_.message.contains("AGENTS.md")), events.map(_.message))
    assertEquals(os.read(path), before, "file restored to the pre-execution content")

  test("Bash creating a new over-hard AGENTS.md is deleted and audited; soft-line write is kept"):
    val ws = newWs("bash-create")
    val path = ws / "AGENTS.md"
    val call = bashCall("cat > AGENTS.md")
    val pre = AuthoritativeFallbackGuard
      .captureAgentsDocPreState(call, AuthoritativeFilesConfig.default, Some(ws.toString), Some(ws.toString))
      .unsafeRunSync()
    assert(pre.exists(p => p.path == path.toNIO && !p.existed), s"absent file recorded: $pre")

    os.write.over(path, (1 to 41).map(i => s"- rule $i").mkString("\n"))
    val events = AuthoritativeFallbackGuard.verifyAgentsDocCap(pre, "sid-2", "exec-agent").unsafeRunSync()
    assert(events.nonEmpty, "new over-hard file triggers rollback")
    assert(!Files.exists(path.toNIO), "newly created over-hard file is removed")

    // Soft line: write is kept, no rollback event.
    val ws2 = newWs("bash-soft")
    val path2 = ws2 / "AGENTS.md"
    val call2 = bashCall("cat > AGENTS.md")
    val pre2 = AuthoritativeFallbackGuard
      .captureAgentsDocPreState(call2, AuthoritativeFilesConfig.default, Some(ws2.toString), Some(ws2.toString))
      .unsafeRunSync()
    val soft = (1 to 33).map(i => s"- rule $i").mkString("\n")
    os.write.over(path2, soft)
    val events2 = AuthoritativeFallbackGuard.verifyAgentsDocCap(pre2, "sid-3", "exec-agent").unsafeRunSync()
    assert(events2.isEmpty, s"soft-line write is not rolled back: $events2")
    assertEquals(os.read(path2), soft)

  test("preCheck path: any AGENTS.md body still over the hard cap is refused; back within budget is allowed"):
    // agents_doc is not a memory budget: no shrink exemption — still over the hard cap is refused.
    val ws = newWs("write-shrink")
    val path = ws / "AGENTS.md"
    os.write.over(path, (1 to 60).map(i => s"- legacy rule $i").mkString("\n"))
    val stillOver = (1 to 45).map(i => s"- rule $i").mkString("\n")
    assert(MemoryDirectWriteGuard.preCheck(path.toString, stillOver).isLeft, "still over hard cap is refused")
    val backWithin = "# AGENTS.md\n- one rule\n"
    assert(MemoryDirectWriteGuard.preCheck(path.toString, backWithin).isRight, "back within budget is allowed")

  // ── ContextRefresher hygiene notice ─────────────────────────

  test("ContextRefresher injects the AGENTS.md cleanup notice only above the soft line"):
    val within = "# AGENTS.md\n- short rule\n"
    assertEquals(ContextRefresher.agentsMdHygieneNotice(within), "")
    assertEquals(ContextRefresher.withAgentsMdHygieneNotice(within), within)

    val soft = (1 to 33).map(i => s"- rule $i").mkString("\n")
    val notice = ContextRefresher.agentsMdHygieneNotice(soft)
    assert(notice.contains("AGENTS.md hygiene"), notice)
    assert(notice.contains("short rule catalog, not memory"), notice)
    assert(ContextRefresher.withAgentsMdHygieneNotice(soft).contains(notice))

    val hard = "a" * 4097
    assert(ContextRefresher.agentsMdHygieneNotice(hard).contains("AGENTS.md hygiene"), "hard cap also reminds")

  // ── repo seed ───────────────────────────────────────────────

  test("repo carries the memory-consolidation seed covering bot Soul/Memory + shared User + AGENTS.md rule catalog"):
    val stream = getClass.getResourceAsStream("/seed/skills/memory-consolidation/SKILL.md")
    assert(stream != null, "seed/skills/memory-consolidation/SKILL.md resource must exist")
    val body = new String(stream.readAllBytes(), StandardCharsets.UTF_8)
    stream.close()
    assert(body.contains("name: memory-consolidation"), body.take(200))
    assert(body.contains("当前 Bot 的 Soul.md"))
    assert(body.contains("当前 Bot 的 Memory.md"))
    assert(body.contains("所有 Bot 共享的 User.md"))
    assert(body.contains("AGENTS.md"))
    assert(body.contains("规则目录"))
    assert(!body.contains("Spi" + "der"), "seed must not hardcode a person name")

end AgentsDocBudgetSpec
