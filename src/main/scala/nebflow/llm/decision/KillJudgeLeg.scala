package nebflow.llm.decision

import cats.effect.IO
import cats.syntax.all.*
import nebflow.core.processor.{KillGate, KillGateJudge}
import nebflow.llm.ProviderRegistry
import nebflow.llm.kernel.{KernelCallSites, LlmKernel}
import nebflow.shared.killgate.KillPermit
import nebflow.shared.{Defaults, Message, MessageRole, NebflowLogger}

import scala.concurrent.duration.*

/**
 * KillJudgeLeg —— 强杀门禁的判官腿**生产装配**（kill-gate P2，2026-12-12；design §3.2/§3.4，作者
 * 裁定 O-13 单槽）。
 *
 * 只做两件事：把证据包变成一次 `small-llm` 单槽调用，把模型原文回交给
 * [[KillGateJudge.parseVerdict]]（解析/越级降级在那边，纯函数、可单测）。**本对象不判定**：
 * 失败（超时 / 链耗尽 / 异常 / 回文坏）一律把话说清楚然后交给门禁转人工——「不自动换 provider」
 * 是 O-13 的硬要求，这里也不做任何 failover。
 *
 * 超时：门禁给的 `timeoutMs`（看门狗类 10s）；「等判官」不得比「直接杀」更久。
 */
final class KillJudgeLeg private[decision] (
  kernelCall: LlmKernel.KernelCall => IO[Option[LlmKernel.KernelReply]]
) extends KillGateJudge.Face:

  private val logger = NebflowLogger.forName("stand.llm.kill-judge")

  /** 判令模板（常量段整体入 system；证据包留 user）。 */
  private val SystemTemplate: String =
    """You are the kill-gate judge for an autonomous agent session. The engine suspects the
      |session is stuck and may perform ONE destructive action from a fixed ladder.
      |Judge only whether acting is justified now. Prefer pass when the session is legitimately
      |waiting on a subprocess, a child session, a background job, or a human answer.
      |You may only pick an action from the ladder you are given — never invent a new one.
      |If you cannot decide, answer escalate_human instead of guessing.
      |
      |Answer with ONLY one line of JSON as instructed in the user message.""".stripMargin

  def verdict(
    suspect: KillGate.Suspect,
    ladder: List[KillPermit.Action],
    timeoutMs: Long
  ): IO[String] =
    val prompt = KillGateJudge.prompt(suspect, ladder)
    val session = s"kill-gate:${suspect.sessionId}"
    val call = LlmKernel.KernelCall(
      site = KernelCallSites.KillJudge,
      systemPrefix = LlmKernel.SystemPrefix.Stable(SystemTemplate),
      messages = List(Message(MessageRole.User, Left(prompt))),
      source = LlmKernel.CandidateSource.SmallLlmModel,
      sessionId = Some(session),
      agentId = Some(session),
      maxTokensOverride = Some(Defaults.ProbeMaxTokens),
      retrySameCandidateOnTransportError = false,
      timeout = Some(timeoutMs.millis)
    )
    val started = System.currentTimeMillis()
    val elapsed = () => System.currentTimeMillis() - started
    kernelCall(call)
      .timeoutTo(timeoutMs.millis, IO.pure(None))
      .attempt
      .flatMap {
        case Right(Some(reply)) => IO.pure(reply.reply)
        case Right(None) =>
          val info = DecisionLegCallFailure(
            summary = s"判定模型无回文（候选链耗尽或超时，耗时 ${elapsed()}ms）",
            elapsedMs = elapsed(),
            modelRef = "small-llm",
            failureClass = "llm-timeout"
          )
          IO(
            logger.warnSync(
              "kill-judge: no verdict (candidate chain exhausted / timed out) — the gate escalates to a human"
            )
          ) *> IO.raiseError(info)
        case Left(e) =>
          val base = DecisionLegInfo.infoOf(e, elapsed())
          val failure = DecisionLegCallFailure(base.summary, base.elapsedMs, base.modelRef, base.failureClass)
          IO(logger.warnSync(s"kill-judge: call failed (${LlmKernel.describe(e)}) — the gate escalates to a human")) *>
            IO.raiseError(failure)
      }

end KillJudgeLeg

object KillJudgeLeg:

  /** 生产装配（registry null ⇒ None ⇒ 门禁回到 `Triggered` 零动作态）。 */
  def fromRegistry(registry: ProviderRegistry): Option[KillJudgeLeg] =
    if registry == null then None
    else Some(new KillJudgeLeg(call => LlmKernel.run(registry, call)))

  /** 测试用装配：注入自定义 kernelCall 桩（保留真实超时与失败语义）。 */
  private[nebflow] def withKernelCall(
    kernelCall: LlmKernel.KernelCall => IO[Option[LlmKernel.KernelReply]]
  ): KillJudgeLeg =
    new KillJudgeLeg(kernelCall)
