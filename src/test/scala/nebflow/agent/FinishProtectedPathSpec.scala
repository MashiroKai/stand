package nebflow.agent

import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.shared.{FinishArtifact, FinishPayload}

/**
 * A7 spec（design §2 mechanics 6）：**保护执行面**的终态载荷与信封。
 *
 * 保护执行面（`ProtectedAgentExecution`）的父载荷不能因为收口机制换代就变形：
 * 收据前缀（`[Execution Receipt: …]`）、诊断段、链损失注记三段**逐字保留**，
 * `Finish` 腿只换正文来源（结构化 `summary` 优先）；信封 `metadata` 原有字段不动，
 * `finish` 载荷与 `chainLoss` 注记各占一个键。
 */
class FinishProtectedPathSpec extends FunSuite:

  private val receipt = "[Execution Receipt: run-7f admitted 21:14]\n"
  private val diagnostic = "\n\n[diagnostic] no text output for 2 rounds"
  private val chainLoss = "\n\n[chain loss] 1 node dropped"

  test("A7 有 Finish 载荷：收据前缀 + summary + 诊断 + 链损失注记（四段都在，正文取 summary）") {
    val payload = AgentFinishTurn.protectedPayload(
      receiptPrefix = receipt,
      description = "gate fix",
      textForPayload = "All four gates EXIT=0.",
      hasText = true,
      diagnostic = diagnostic,
      chainLossNote = chainLoss
    )
    assert(payload.startsWith(receipt), payload)
    assert(payload.contains("\"gate fix\":\nAll four gates EXIT=0."), payload)
    assert(payload.contains(diagnostic), "diagnostic preserved")
    assert(payload.contains(chainLoss), "chain-loss note preserved")
    assertEquals(
      payload,
      receipt + "\"gate fix\":\nAll four gates EXIT=0." + diagnostic + chainLoss,
      "the three legacy segments keep their exact positions"
    )
  }

  test("A7 无正文 + Finish：仍写 summary（结构化载荷本身就是正文，不落 (no text output)）") {
    val payload = AgentFinishTurn.protectedPayload(receipt, "gate fix", "summary only", hasText = true, "", "")
    assert(!payload.contains("(no text output)"), payload)
    assert(payload.contains("\"gate fix\":\nsummary only"), payload)
  }

  test("A7 无 Finish 且空正文：旧形态逐字不变（(no text output) 兜底仍在）") {
    val payload = AgentFinishTurn.protectedPayload(receipt, "gate fix", "", hasText = false, diagnostic, chainLoss)
    assertEquals(payload, receipt + "\"gate fix\" (no text output)" + diagnostic + chainLoss)
  }

  test("A7 信封 metadata：既有字段不动，finish 载荷作为新键挂上去") {
    val base =
      Json.obj("description" -> "gate fix".asJson, "agentName" -> "stand".asJson, "taskRunId" -> "run-7f".asJson)
    val payload = FinishPayload("done", "Shipped it.", List(FinishArtifact("/abs/a.md")), Some("EXIT=0"), Nil)
    val meta = AgentFinishTurn.terminalMeta(base, Some(payload), None).asObject.get
    assertEquals(meta("description").flatMap(_.asString), Some("gate fix"))
    assertEquals(meta("taskRunId").flatMap(_.asString), Some("run-7f"))
    val finish = meta("finish").flatMap(_.asObject).getOrElse(fail("finish key missing"))
    assertEquals(finish("status").flatMap(_.asString), Some("done"))
    assertEquals(finish("summary").flatMap(_.asString), Some("Shipped it."))
    assertEquals(meta("chainLoss"), None, "no chain-loss key when there is none")
  }

  test("A7 信封 metadata：无 Finish 时零新增键（老路径信封逐字节不变）；链损失注记独立成键") {
    val base = Json.obj("description" -> "legacy".asJson)
    assertEquals(AgentFinishTurn.terminalMeta(base, None, None), base)
    val withLoss = AgentFinishTurn.terminalMeta(base, None, Some(nebflow.shared.ChainLossSummary(1, Nil))).asObject.get
    assertEquals(withLoss("description").flatMap(_.asString), Some("legacy"))
    assert(withLoss("chainLoss").isDefined, "chain-loss note rides its own key")
    assert(withLoss("finish").isEmpty, "no finish key on the legacy leg")
  }
end FinishProtectedPathSpec
