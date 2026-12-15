package nebflow.core.tools

import munit.FunSuite
import nebflow.core.project.NodeEngine
import nebflow.shared.{Defaults, PathUtil}

/**
 * 执行面启动注入 spec（原 sleep-poll 禁令批 C 段，retire-report-block PR A 批重写）。
 *
 * 2026-12-14 起三个执行面（delegate brief / 节点脚注 / subagent 首条消息）注入的
 * **等待纪律**换成执行面专用的一份：后台活在飞时**不准结束回合**，回合内用
 * `background_job_id` + `timeout`（bgwait）有界等待，收口靠显式 `Finish` 工具
 * （作者裁定 2026-12-14 21:24 ②③）。`<report>` 块纪律行
 * （[[Defaults.OutputBlockRule]]）从这三面**整体撤除**——收口不再靠包裹标签。
 *
 * 单源纪律：[[Defaults.FinishRule]] / [[Defaults.ExecutorWaitingRule]] /
 * [[Defaults.PluginDiscoveryLine]] 三段文本只在 `PromptCatalog` 里有一份，
 * 三个面逐字引用（`scripts/check-prompt-single-source.mjs` 是机器判据）。
 *
 * 反向钉（防复活）：任何执行面**不得**再出现 `<report>` 块纪律行，也不得再出现
 * 「结束回合等唤醒」的旧铁律——那是 root / temp 的说法（作者裁定 ③ 只约束执行面）。
 */
class SleepPollStartupRuleSpec extends FunSuite:

  private val finishRule = Defaults.FinishRule
  private val waitRule = Defaults.ExecutorWaitingRule
  private val sleepRule = Defaults.NoSleepPollRule

  private def renderedBrief: String =
    DelegateTool.assembleBrief("[workspace] /tmp/ws", None, "Do the thing.", "")

  // ── A15：两条新常量的文本本体 ────────────────────────────────────────

  test("A15 FinishRule 文本：终态调用 + 调用即交付 + waiting 只对外部等待") {
    assert(finishRule.contains("── Finish (your terminal call) ──"), s"header: $finishRule")
    assert(finishRule.contains("End the task by calling `Finish`"), s"the terminal call is named: $finishRule")
    assert(
      finishRule.contains("status / summary / artifacts / verification"),
      s"the five fields are named: $finishRule"
    )
    assert(
      finishRule.contains("the deliverable") && finishRule.contains("ends your turn"),
      s"call = deliverable: $finishRule"
    )
    assert(finishRule.contains("nothing written after it is read"), s"text after the call is not read: $finishRule")
    assert(
      finishRule.contains("only for external waits") && finishRule.contains("Mail") && finishRule.contains("approval"),
      s"waiting boundary: $finishRule"
    )
    assert(finishRule.length < 600, s"compact single paragraph: ${finishRule.length} chars")
  }

  test("A15 ExecutorWaitingRule 文本：run_in_background → 回合内 bgwait → 不准带活结束回合") {
    assert(waitRule.contains("── Waiting (executor) ──"), s"header: $waitRule")
    assert(waitRule.contains("run_in_background: true"), s"start pattern: $waitRule")
    assert(waitRule.contains("background_job_id") && waitRule.contains("timeout"), s"bgwait primitives: $waitRule")
    assert(waitRule.contains("Never end the turn while a job is still running"), s"the ban: $waitRule")
    assert(waitRule.contains("never `sleep` or poll"), s"sleep-poll ban kept: $waitRule")
    assert(waitRule.length < 600, s"compact: ${waitRule.length} chars")
  }

  test("A15 NoSleepPollRule 保留为 root / temp 的说法（本次不注入执行面，文本不动）") {
    assert(sleepRule.contains("NEVER wait with `sleep` or polling loops"), sleepRule)
    assert(sleepRule.contains("END YOUR TURN"), "root / temp keep end-your-turn")
    assert(
      !sleepRule.contains("── Waiting (executor) ──"),
      "the executor rule is a DIFFERENT constant — no wording drift between the two faces"
    )
  }

  // ── A11 / A15：delegate brief 装配 ───────────────────────────────────

  test("A11 delegate brief：FinishRule + ExecutorWaitingRule 在正文之前，report 块纪律行与旧铁律零出现") {
    val brief = renderedBrief
    assert(brief.contains(finishRule), s"brief must carry the Finish rule: $brief")
    assert(brief.contains(waitRule), s"brief must carry the executor waiting rule: $brief")
    assert(!brief.contains(Defaults.OutputBlockRule), "the <report> discipline line is retired on this face")
    assert(!brief.contains(sleepRule), "the end-your-turn iron rule belongs to root / temp, not the executor")
    val wsAt = brief.indexOf("[workspace]")
    val finishLineAt = brief.indexOf("[finish] For implementation tasks")
    val finishRuleAt = brief.indexOf(finishRule)
    val waitRuleAt = brief.indexOf(waitRule)
    val taskAt = brief.indexOf("Do the thing.")
    assert(
      wsAt >= 0 && finishLineAt > wsAt && finishRuleAt > finishLineAt && waitRuleAt > finishRuleAt && taskAt > waitRuleAt,
      s"section order (workspace → [finish] line → FinishRule → ExecutorWaitingRule → task): $brief"
    )
  }

  test("A11 delegate brief：link-worktree manifest 纪律仍在（交付前必跑，缺失即不交付）") {
    val brief = renderedBrief
    val required =
      "Before delivery, you MUST run the manifest check in the linked worktree; if MANIFEST.md is missing, do NOT deliver. A primary checkout explicitly reports SKIP."
    assert(brief.contains(required), brief)
  }

  test("A11 delegate brief：插件能力查询行仍在（执行面纪律之后、任务正文之前）；注入块恒最后") {
    val brief = renderedBrief
    val line = Defaults.PluginDiscoveryLine
    assert(
      line.contains("[plugin discovery]") && line.contains("mounting authority stays with the dispatch side"),
      line
    )
    val waitAt = brief.indexOf(waitRule)
    val plugAt = brief.indexOf("[plugin discovery]")
    val taskAt = brief.indexOf("Do the thing.")
    assert(waitAt >= 0 && plugAt > waitAt && plugAt < taskAt, s"discovery line after the executor rules: $brief")
    val withBlock = DelegateTool.assembleBrief("[workspace] /w", None, "TASK", "<injected-plugins>x</injected-plugins>")
    assert(withBlock.indexOf("TASK") < withBlock.indexOf("<injected-plugins>"), s"plugin block stays last: $withBlock")
  }

  test("A11 delegate brief：[finish] 行点名 artifacts / issues 两个可选字段的落点") {
    val line = DelegateTool.BriefReportLine
    assert(line.startsWith("[finish]"), line)
    assert(line.contains("`Finish(summary)`"), line)
    assert(line.contains("artifacts"), line)
    assert(line.contains("issues"), line)
    assert(!line.contains("<report>"), "no report block wording may survive on the brief face")
  }

  // ── A11 / A15：节点脚注 ─────────────────────────────────────────────

  test("A11 节点脚注（protocolFootnoteFor）：两条执行面规则 + 查询行；report 块纪律行零出现") {
    val plain = NodeEngine.protocolFootnoteFor(None)
    assert(plain.contains(finishRule), "node footnote must carry the Finish rule")
    assert(plain.contains(waitRule), "node footnote must carry the executor waiting rule")
    assert(!plain.contains(Defaults.OutputBlockRule), "the report discipline line is retired on the node face")
    assert(!plain.contains(sleepRule), "no end-your-turn wording on an executor face")
    assert(plain.indexOf(Defaults.PluginDiscoveryLine) > plain.indexOf(waitRule), "discovery line after the rules")
    assert(plain.endsWith(NodeEngine.ProtocolFootnote), "identity pin intact (NodeChainAttributionSpec anchor)")
    val verifier = NodeEngine.protocolFootnoteFor(Some("verifier"))
    assert(verifier.contains(finishRule) && verifier.contains(waitRule), "verifier footnote carries them too")
    assert(
      verifier.endsWith(NodeEngine.ProtocolFootnote + "\n" + NodeEngine.VerifierVerdictFootnote),
      "verifier appendix unchanged"
    )
    assertEquals(
      NodeEngine.ProtocolFootnote.linesIterator.toList.last,
      "TaskBoard work order ⇒ close = done, blocked = stuck."
    )
  }

  // ── A11：subagent 包装 ──────────────────────────────────────────────

  test("A11 subagent/workflow 步包装（promptWithRule）：FinishRule 前缀 + 原文保全 + 无 report 纪律行") {
    val wrapped = BlockingSubagent.promptWithRule("Find all callers of X.")
    assert(wrapped.startsWith(finishRule), s"the Finish rule is the prefix: $wrapped".take(400))
    assert(wrapped.endsWith("Find all callers of X."), "original prompt intact")
    assert(!wrapped.contains(Defaults.OutputBlockRule), "report discipline line retired on the subagent face")
    assert(!wrapped.contains(sleepRule), "no end-your-turn wording on a blocking subagent")
    assert(BlockingSubagent.promptWithRule("").startsWith(finishRule), "empty prompt still gets the rule")
  }

  test("A11 worker 变体（promptWithWorkerRule）：FinishRule → ResetHazardLine → 原文") {
    val worker = BlockingSubagent.promptWithWorkerRule("Do work.")
    assert(worker.startsWith(finishRule), "Finish rule first")
    assert(worker.indexOf(DelegateTool.ResetHazardLine) > worker.indexOf(finishRule), "reset hazard line follows")
    assert(worker.endsWith("Do work."))
    assert(!worker.contains(Defaults.OutputBlockRule), "report discipline line retired on the worker face too")
  }

  // ── 闸态零回退面 ────────────────────────────────────────────────────

  test("A11 退役闸键压不住任何执行面：配置里写 outputBlock.enabled 也不改变三条规则的存在") {
    val prev = PathUtil.dataRoot
    val home = os.temp.dir(prefix = "nb-retired-gate-")
    PathUtil.setDataRoot(home)
    try
      val cfg = PathUtil.configJsonReadPath(home)
      os.write(cfg, """{"outputBlock":{"enabled":false}}""", createFolders = true)
      val brief = DelegateTool.assembleBrief("[workspace] /tmp/ws", None, "Do the thing.", "")
      assert(brief.contains(finishRule) && brief.contains(waitRule), s"executor rules are unconditional: $brief")
      assert(!brief.contains(Defaults.OutputBlockRule), "the retired rule stays out regardless of config")
    finally
      PathUtil.setDataRoot(prev)
      os.remove.all(home)
  }

  // ── PR-B 范围（本文档只钉「还没动」）───────────────────────────────

  test("PR-B 范围未动：root Nebula 提示词正文仍带 report 块纪律（PR A 不碰用户面）") {
    val prompt = nebflow.core.entity.BuiltinAgents.entry("Nebula").map(_.systemPrompt).getOrElse("")
    assert(
      prompt.contains("<report>") && prompt.contains("</report>"),
      "root prompt keeps the paired-tag rule until PR B"
    )
    assert(prompt.contains("## Voice"), "Voice section stays")
  }
end SleepPollStartupRuleSpec
