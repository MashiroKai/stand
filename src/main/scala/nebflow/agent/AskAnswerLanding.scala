package nebflow.agent

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.bridge.AskAnswerReceipt
import nebflow.core.tools.ToolContext
import nebflow.shared.{AskItem, NebflowLogger}

/**
 * AskUser 社交腿答案的**着陆面**（#5195 节点引擎退役后裁剪为失败出口）。
 *
 * 原三臂着陆（臂1 项目链引擎重入 / 臂2 委托作用域注入 / 臂3 失败出口）中，
 * 臂1 与臂2 依赖节点引擎 / 委托作用域宿主，随 #5195 一并退役。现在发起会话
 * 消亡（`sessionAlive=false`）时只剩显式失败出口：
 *   WARN + 桌面 toast（`interactionAnswerRejected` 既有帧族）+ 渠道失败回执
 *   （「问题已作废 + 原因」经 [[AskAnswerReceipt]] 反向通道）。任何出口不静默。
 *
 * 归因快照与审计锚点（原 `answer-retry` / `answer-retry-failed`）随节点概念
 * 退役不再产出：无节点/链可重入。
 */
private[agent] object AskAnswerLanding:

  private val logger = NebflowLogger.forName("stand.agent.askuser")

  /** 失败出口审计事件类型（保留常量供读侧/测试引用；本面不再落盘）。 */
  val AuditFailedType: String = "answer-retry-failed"

  /** 渠道失败回执行（任务令缺陷①的「问题已作废+原因」显式回执）。 */
  def failureReceiptLine(reason: String): String =
    s"问题已作废：答案未送达——$reason。该问题不会再等待作答（如需继续请在桌面面板重新发起）。"

  /**
   * 着陆执行面（bridge `sessionAlive=false` 分支的唯一入口）。
   *
   * @param requestId  提问 id（回执通道键）
   * @param items      问题集（判据面保留）
   * @param answerText 已格式化的答复文本
   * @param ctx        桥构造时的 ToolContext（注册表 + wsSend）
   */
  def land(requestId: String, items: List[AskItem], answerText: String, ctx: ToolContext): IO[Unit] =
    fail(
      requestId,
      "发起会话已结束，且节点引擎已退役（#5195）：答案无法重入",
      ctx
    )

  end land

  /** 失败出口——WARN + 桌面 toast + 渠道回执。绝不静默。 */
  private def fail(requestId: String, reason: String, ctx: ToolContext): IO[Unit] =
    val warn = logger.warn(
      s"askUser answer bridge: requestId=$requestId — answer NOT delivered, landing FAILED: $reason"
    )
    val toast = desktopToast(requestId, reason, ctx)
    val receipt = AskAnswerReceipt.sendLine(requestId, failureReceiptLine(reason))
    warn *> toast *> receipt.void

  end fail

  /**
   * 桌面 toast（`interactionAnswerRejected` 既有帧族——前端 `main.js` 既有消费点
   * 零改动，`reason` 无专属文案键时落 `rejectGeneric` 兜底）。best-effort：发送
   * 失败只 WARN，绝不影响回执。
   */
  private def desktopToast(requestId: String, reason: String, ctx: ToolContext): IO[Unit] =
    ctx.wsSend match
      case None => IO.unit
      case Some(ws) =>
        ws(
          Json.obj(
            "type" -> "interactionAnswerRejected".asJson,
            "requestId" -> requestId.asJson,
            "reason" -> "answer-undeliverable".asJson,
            "detail" -> reason.asJson
          )
        ).handleErrorWith(e => logger.warn(s"ask-answer landing: toast send failed: ${e.getMessage}"))

end AskAnswerLanding
