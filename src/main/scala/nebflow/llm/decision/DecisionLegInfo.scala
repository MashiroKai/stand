package nebflow.llm.decision

/**
 * 判定腿（小模型辅助裁决）的**失败事实包**。
 *
 * 变更依据：作者 2026-12-19 16:02 裁定（F 项）——
 * 「不加兜底候选；判定腿的 LLM 调用失败（空回文 / 超时 / HTTP 错误）要出卡，
 *  交人工处理（换模型 / 重试 / 人工处理后继续）」。
 *
 * 此前三条判定腿把失败折叠成 `Unavailable` 或裸异常，卡面拿不到「哪条腿 / 什么模型 /
 * 错误原文 / 耗时」。本文件是那份事实的**单一形状**（纯数据，无 IO）：
 *   - `LegFailureInfo`：卡面四要素——错误摘要、耗时、模型、失败分类；
 *   - `LegLabels`：腿 id ↔ 中文标签（卡面「哪条判定腿」）；
 *   - `DecisionLegCallFailure`：KillJudgeLeg 向 KillGate 抛出的结构化失败异常。
 */
final case class LegFailureInfo(
  summary: String,
  elapsedMs: Long,
  modelRef: String,
  failureClass: String
)

object DecisionLegInfo:

  val LegKillGate = "kill_gate"
  val LegLabelKillGate = "卡死判定"
  val LegLoopJudge = "loop_judge"
  val LegLabelLoopJudge = "循环判定"
  val LegRuleJudge = "rule_judge"
  val LegLabelRuleJudge = "规则判定"
  val LegAgentsWrite = "agents_write_gate"
  val LegLabelAgentsWrite = "AGENTS.md 写入判定"

  /** 原因二分（与 B 项「卡死判定转人工」同卡面写清）：模型调用失败 / 判官要求转人工。 */
  val CauseModelFailure = "model_failure"
  val CauseJudgeEscalation = "judge_escalation"

  def labelOf(leg: String): String = leg match
    case LegKillGate => LegLabelKillGate
    case LegLoopJudge => LegLabelLoopJudge
    case LegRuleJudge => LegLabelRuleJudge
    case LegAgentsWrite => LegLabelAgentsWrite
    case other => other

  /** 失败分类（前端 FAILURE_CLASS 同键优先；无键原样透传）。 */
  def failureClassOf(e: Throwable): String =
    val name = Option(e).map(_.getClass.getSimpleName).getOrElse("")
    val msg = Option(e).flatMap(t => Option(t.getMessage)).getOrElse("").toLowerCase(java.util.Locale.ROOT)
    if msg.contains("timeout") || msg.contains("timed out") || name.toLowerCase.contains("timeout") then "llm-timeout"
    else if msg.contains("429") || msg.contains("rate") then "llm-ratelimit"
    else if msg.contains("401") || msg.contains("403") || msg.contains("auth") then "llm-auth"
    else if msg.contains("502") || msg.contains("503") || msg.contains("overload") then "llm-overloaded"
    else if msg.contains("http") || msg.contains("network") || msg.contains("connect") then "llm-transient"
    else "llm-transient"

  /** 模型引用：链账本里真的有尝试就报真实模型；否则如实写虚拟槽 `small-llm`。 */
  def modelRefOf(e: Throwable): String =
    val fromLedger =
      try nebflow.llm.LlmFailureCard.modelRefOf(e, None)
      catch case _: Throwable => ""
    if fromLedger.nonEmpty then fromLedger else "small-llm"

  def summaryOf(e: Throwable): String =
    val raw =
      try nebflow.llm.LlmFailureCard.summaryOf(e)
      catch case _: Throwable => Option(e).flatMap(t => Option(t.getMessage)).getOrElse(e.getClass.getSimpleName)
    val sanitized = raw.replaceAll("\\s+", " ").trim
    if sanitized.isEmpty then e.getClass.getSimpleName else sanitized.take(300)

  def infoOf(e: Throwable, elapsedMs: Long): LegFailureInfo = e match
    case f: DecisionLegCallFailure =>
      LegFailureInfo(f.summary, if f.elapsedMs > 0L then f.elapsedMs else elapsedMs, f.modelRef, f.failureClass)
    case other =>
      LegFailureInfo(summaryOf(other), elapsedMs, modelRefOf(other), failureClassOf(other))

  /** 合成一次「空回文 / 回文不可解析」型的模型失败（KernelCall 正常返回但内容不可用）。 */
  def unusableReplyInfo(detail: String, elapsedMs: Long, modelRef: String): LegFailureInfo =
    LegFailureInfo(
      summary = s"模型回文不可用：${detail.replaceAll("\\s+", " ").trim.take(240)}",
      elapsedMs = elapsedMs,
      modelRef = if modelRef.nonEmpty then modelRef else "small-llm",
      failureClass = "llm-transient"
    )

/**
 * 判定腿失败的结构化异常：`KillJudgeLeg` 抛它（cause 保留），`KillGate` 从中取
 * 卡面四要素（模型/错误原文/耗时/分类）与「模型失败」原因。
 */
final case class DecisionLegCallFailure(
  summary: String,
  elapsedMs: Long,
  modelRef: String,
  failureClass: String
) extends RuntimeException(summary)
