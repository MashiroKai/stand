package nebflow.llm

import munit.FunSuite
import nebflow.llm.decision.DecisionLegInfo

/**
 * F 项（作者 2026-12-19 16:02 裁定）：判定腿 LLM 调用失败复用 delegate 同款
 * `llmFailure` 帧出人工卡——同一张卡面、同轮同腿合并一张、清卡回 recovered 帧。
 */
class DecisionLegFailureCardSpec extends FunSuite:

  private def clearAll(): Unit =
    for (sid, leg) <- LlmFailureCard.activeDecisionLegs do LlmFailureCard.clearDecisionLegFailure(sid, leg)

  override def beforeEach(context: munit.BeforeEach): Unit = clearAll()
  override def afterEach(context: munit.AfterEach): Unit = clearAll()

  private def record(
    sid: String = "root-1",
    leg: String = DecisionLegInfo.LegKillGate,
    label: String = DecisionLegInfo.LegLabelKillGate,
    roundKey: String = "s-1|tool|Bash|1",
    summary: String = "空回文（empty reply）",
    reason: String = DecisionLegInfo.CauseModelFailure,
    occurrencesRound: String = ""
  ) =
    LlmFailureCard.recordDecisionLegFailure(
      sessionId = sid,
      leg = leg,
      legLabel = label,
      roundKey = roundKey,
      modelRef = "UTSC/deepseek-flash",
      summary = summary,
      failureClass = "llm-timeout",
      elapsedMs = 10004L,
      reasonKind = reason,
      contextKey = "ctx-1"
    )

  test("decision-leg failure frame carries leg / model / summary / elapsed / reason fields") {
    val frame = record()
    val hc = frame.hcursor
    assertEquals(hc.downField("type").as[String].toOption, Some("llmFailure"))
    assertEquals(hc.downField("layer").as[String].toOption, Some("decision"))
    assertEquals(hc.downField("decisionLeg").as[String].toOption, Some(DecisionLegInfo.LegKillGate))
    assertEquals(hc.downField("decisionLegLabel").as[String].toOption, Some(DecisionLegInfo.LegLabelKillGate))
    assertEquals(hc.downField("modelRef").as[String].toOption, Some("UTSC/deepseek-flash"))
    assertEquals(hc.downField("summary").as[String].toOption, Some("空回文（empty reply）"))
    assertEquals(hc.downField("failureClass").as[String].toOption, Some("llm-timeout"))
    assertEquals(hc.downField("elapsedMs").as[Long].toOption, Some(10004L))
    assertEquals(hc.downField("reasonKind").as[String].toOption, Some("model_failure"))
    assertEquals(hc.downField("reasonLabel").as[String].toOption, Some("模型调用失败"))
    assertEquals(hc.downField("occurrences").as[Int].toOption, Some(1))
    assertEquals(hc.downField("roundKey").as[String].toOption, Some("s-1|tool|Bash|1"))
    assertEquals(hc.downField("contextKey").as[String].toOption, Some("ctx-1"))
    assertEquals(hc.downField("retryable").as[Boolean].toOption, Some(true))
    assertEquals(hc.downField("ackable").as[Boolean].toOption, Some(true))
    assertEquals(hc.downField("agents").as[List[String]].toOption, Some(List(DecisionLegInfo.LegLabelKillGate)))
  }

  test("repeated failures in the same round merge into one card (occurrences increments, no new card)") {
    val f1 = record(summary = "第一次")
    val f2 = record(summary = "第二次")
    assertEquals(LlmFailureCard.activeDecisionLegs, Set(("root-1", DecisionLegInfo.LegKillGate)))
    assertEquals(f1.hcursor.downField("occurrences").as[Int].toOption, Some(1))
    assertEquals(f2.hcursor.downField("occurrences").as[Int].toOption, Some(2))
    assertEquals(f2.hcursor.downField("summary").as[String].toOption, Some("第二次"), "latest summary wins")
  }

  test("a new round resets the occurrence counter but keeps a single card per leg") {
    record(roundKey = "round-A")
    val f2 = record(roundKey = "round-B")
    assertEquals(f2.hcursor.downField("occurrences").as[Int].toOption, Some(1))
  }

  test("different legs / sessions are separate cards") {
    record(sid = "root-1", leg = DecisionLegInfo.LegKillGate, label = DecisionLegInfo.LegLabelKillGate)
    record(sid = "root-1", leg = DecisionLegInfo.LegLoopJudge, label = DecisionLegInfo.LegLabelLoopJudge)
    record(sid = "root-2", leg = DecisionLegInfo.LegKillGate, label = DecisionLegInfo.LegLabelKillGate)
    assertEquals(
      LlmFailureCard.activeDecisionLegs,
      Set(
        ("root-1", DecisionLegInfo.LegKillGate),
        ("root-1", DecisionLegInfo.LegLoopJudge),
        ("root-2", DecisionLegInfo.LegKillGate)
      )
    )
  }

  test("clearDecisionLegFailure emits a recovered frame carrying the decision leg and is idempotent") {
    record()
    val recovered = LlmFailureCard.clearDecisionLegFailure("root-1", DecisionLegInfo.LegKillGate)
    assert(recovered.isDefined, "clear must return the recovered frame")
    val hc = recovered.get.hcursor
    assertEquals(hc.downField("type").as[String].toOption, Some("llmFailureRecovered"))
    assertEquals(hc.downField("layer").as[String].toOption, Some("decision"))
    assertEquals(hc.downField("decisionLeg").as[String].toOption, Some(DecisionLegInfo.LegKillGate))
    assertEquals(hc.downField("sessionId").as[String].toOption, Some("root-1"))
    assertEquals(LlmFailureCard.clearDecisionLegFailure("root-1", DecisionLegInfo.LegKillGate), None, "idempotent")
    assert(LlmFailureCard.activeDecisionLegs.isEmpty)
  }

  test("judge_escalation is a distinct reasonKind with its own label while sharing the same card type") {
    val f = record(
      leg = DecisionLegInfo.LegKillGate,
      reason = DecisionLegInfo.CauseJudgeEscalation,
      summary = "judge says escalate_human"
    )
    val hc = f.hcursor
    assertEquals(hc.downField("type").as[String].toOption, Some("llmFailure"))
    assertEquals(hc.downField("reasonKind").as[String].toOption, Some("judge_escalation"))
    assertEquals(hc.downField("reasonLabel").as[String].toOption, Some("判定要求转人工"))
  }

end DecisionLegFailureCardSpec
