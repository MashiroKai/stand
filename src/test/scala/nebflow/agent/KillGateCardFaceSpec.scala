package nebflow.agent

import io.circe.Json
import io.circe.JsonObject
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.processor.KillGate
import nebflow.shared.killgate.KillPermit
import nebflow.shared.killgate.KillPermit.Action

/**
 * #5819（作者 2026-12-22 11:32 报障「这个信息太少，完全不知道是什么东西」）：kill-gate
 * 转人工卡改走**标准权限卡通道**（`toolName`/`summary`/`dangerLevel`/`permDetail`/`items`），
 * 前端 `renderPermissionPrompt` 的既有事实面直接点亮。钉死的不变式：
 *  - 标准键齐全：`toolName` = 建议动作人话名（⇒ 卡问句「允许 X？」）、`dangerLevel` 2
 *    （⇒ 危险横幅）、`summary` 一句话要点（⇒ 待办镜像/旧客户端回落）；
 *  - `permDetail.command` 一段正文写全四要素：要做什么 / 为什么（检出读数 + 判官说）/
 *    来自谁（会话 + 父会话 + 来源角标键）/ 批准后果（建议动作 + 候选阶梯 + 没人答会怎样
 *    + 按钮语义）；`rootSessionId` 单列「父会话」行后不再混进读数行（同一事实一处）；
 *  - 改前那些**零消费者**的自定义键（`title`/`blocks`/`question`/`options`/`killGate`）
 *    不再下发（Step-2 删除：前端只认标准键，它们从未被渲染过）；
 *  - `causeKind`/`causeLabel` 保留（[[nebflow.core.processor.KillGateR4Spec]] 既有契约），
 *    「为什么出卡」进正文；判官转人工的 detailText 就是判词 ⇒ 不重复印两遍；
 *  - ModelFailure / JudgeAbsent 腿的 `reason` 是系统注记 ⇒ 不出「判官说」行（不伪装成
 *    判官发言）；九个动作都有人话名（问句永远可读）。
 */
class KillGateCardFaceSpec extends FunSuite:

  private val face = new KillGateCardFace(() => None)
  private val ladder = List(Action.CancelInflight, Action.TransportAbort, Action.StopChild)

  private def suspect(evidence: (String, Json)*): KillGate.Suspect =
    KillGate.Suspect(
      suspectId = "delegate-stand-2c18418b",
      sessionId = "delegate-stand-2c18418b",
      kind = "Delegate",
      suspicion = KillGate.Suspicion.Stuck,
      requestedLadder = ladder,
      evidence = JsonObject.fromIterable(evidence)
    )

  /** 看门狗腿的真实证据包形状（TaskStuckWatcher.suspectGateResult 同款字段）。 */
  private val taskStuckEvidence = List(
    "toolName" -> "Bash".asJson,
    "children" -> "delegate-stand-abc".asJson,
    "toolStartedAt" -> "1797911000000".asJson,
    "turnStartedAt" -> "1797911000000".asJson,
    "idleSecs" -> "612".asJson,
    "branch" -> "L2".asJson,
    "reason" -> "no activity for 612s while Processing".asJson,
    "status" -> "Processing".asJson,
    "class" -> "stuck-processing".asJson,
    "rootSessionId" -> "root-chat-1".asJson
  )

  private def commandOf(p: Json): String =
    p.hcursor.downField("permDetail").downField("command").as[String].toOption.getOrElse("")

  test("payload rides the standard permission-card channel: action toolName, danger banner level, one-line summary") {
    val p = face.payloadOf(
      suspect(taskStuckEvidence*),
      ladder,
      "长时间无活动且在飞调用不退出",
      "req-1",
      KillGate.EscalationCause.JudgeEscalate("长时间无活动且在飞调用不退出")
    )
    assertEquals(p.hcursor.downField("toolName").as[String].toOption, Some("取消在飞 LLM 调用"))
    assertEquals(p.hcursor.downField("dangerLevel").as[Int].toOption, Some(2))
    val summary = p.hcursor.downField("summary").as[String].toOption.getOrElse("")
    assert(summary.contains("delegate-stand-2c18418b") && summary.contains("Stuck"), summary)
    // 判官转人工：detailText == reason ⇒ 「为什么出卡」不带重复细节，判词由「判官说」承载。
    assertEquals(
      p.hcursor.downField("causeKind").as[String].toOption,
      Some("judge_escalation"),
      "causeKind is an existing KillGateR4Spec contract"
    )
  }

  test("fact body answers all four questions: what / why / from whom / what approval does") {
    val p = face.payloadOf(
      suspect(taskStuckEvidence*),
      ladder,
      "长时间无活动且在飞调用不退出",
      "req-1",
      KillGate.EscalationCause.JudgeEscalate("长时间无活动且在飞调用不退出")
    )
    val cmd = commandOf(p)
    assert(cmd.contains("会话：delegate-stand-2c18418b（Delegate / Stuck）"), cmd)
    assert(cmd.contains("父会话：root-chat-1"), cmd)
    assert(cmd.contains("等卡期间挂起的子会话：delegate-stand-abc"), cmd)
    assert(cmd.contains("检出读数：") && cmd.contains("idleSecs=612"), cmd)
    assert(!cmd.contains("rootSessionId="), "父会话已单列成行，读数行不再重复同一事实")
    assert(cmd.contains("为什么出卡：判官要求转人工"), cmd)
    assert(cmd.contains("判官说：长时间无活动且在飞调用不退出"), cmd)
    assert(cmd.contains("批准后会做什么：按建议动作「取消在飞 LLM 调用」动手一次"), cmd)
    assert(cmd.contains("候选阶梯：取消在飞 LLM 调用 → 中断传输层连接 → 停止子会话"), cmd)
    assert(cmd.contains("没人答会怎样：继续等"), cmd)
    assert(cmd.contains("按钮：允许 = 动手；拒绝 / 其他 = 继续等"), cmd)
  }

  test("dead custom keys (title/blocks/question/options/killGate) are gone — the web renderer never read them") {
    val p = face.payloadOf(
      suspect(taskStuckEvidence*),
      ladder,
      "r",
      "req-1",
      KillGate.EscalationCause.JudgeEscalate("r")
    )
    for k <- List("title", "blocks", "question", "options", "killGate") do
      assertEquals(p.hcursor.downField(k).focus, None, s"dead key $k must not be emitted")
  }

  test("items[0].question mirrors the summary — the pending-ask inbox excerpt stops being \"-\"") {
    val p = face.payloadOf(
      suspect(taskStuckEvidence*),
      ladder,
      "r",
      "req-1",
      KillGate.EscalationCause.JudgeEscalate("r")
    )
    val summary = p.hcursor.downField("summary").as[String].toOption.getOrElse("")
    assertEquals(
      p.hcursor.downField("items").downArray.downField("question").as[String].toOption,
      Some(summary)
    )
  }

  test("model-failure leg: why-line carries the failure, no fake judge quote") {
    val p = face.payloadOf(
      suspect(taskStuckEvidence*),
      ladder,
      "judge unavailable: LlmTimeout (empty reply)",
      "req-2",
      KillGate.EscalationCause.ModelFailure("空回文（empty reply）", 10000L, "small-llm", "llm-timeout")
    )
    assertEquals(p.hcursor.downField("causeKind").as[String].toOption, Some("model_failure"))
    val cmd = commandOf(p)
    assert(cmd.contains("为什么出卡：模型调用失败：空回文（empty reply）"), cmd)
    assert(!cmd.contains("判官说："), "系统注记不伪装成判官发言")
  }

  test("judge-absent leg: why-line carries the cause, minimal suspect has no parent/children/readings noise") {
    val p = face.payloadOf(
      suspect(),
      List(Action.TransportAbort),
      "judge leg not assembled (O-13)",
      "req-3",
      KillGate.EscalationCause.JudgeAbsent("judge leg not assembled (O-13)")
    )
    val cmd = commandOf(p)
    assert(cmd.contains("为什么出卡：判官不可用"), cmd)
    assert(!cmd.contains("父会话："), "root 回落到会话自身时父会话行不出现")
    assert(!cmd.contains("等卡期间挂起的子会话："), cmd)
    assert(cmd.contains("检出读数：（无）"), cmd)
    assertEquals(p.hcursor.downField("toolName").as[String].toOption, Some("中断传输层连接"))
  }

  test("every ladder action has a human label — the card question is always readable") {
    for a <- KillPermit.Action.values do
      val p = face.payloadOf(suspect(), List(a), "r", "req", KillGate.EscalationCause.JudgeEscalate("r"))
      val tn = p.hcursor.downField("toolName").as[String].toOption.getOrElse("")
      assert(tn.nonEmpty && tn != "（无）", s"$a must have a human label, got: $tn")
  }

end KillGateCardFaceSpec
