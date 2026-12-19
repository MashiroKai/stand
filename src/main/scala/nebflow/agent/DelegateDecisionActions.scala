package nebflow.agent

import cats.effect.IO
import cats.syntax.either.*
import nebflow.core.processor.HumanDecision
import nebflow.shared.NebflowLogger

/**
 * DelegateDecisionActions —— **冻结 delegate 生死裁决卡的答复消费器**（裁决卡可答批
 * 2026-12-14；装配进 [[HumanDecisionCardFace]] 的 `onAnswer` 钩子）。
 *
 * 缺陷背景（作者 2026-12-14 18:09 报障）：`BackoffSupervisor.emptyBurn` 卡的答复值
 * 从不被消费（调用处 `.void`），而 delegate 轨此刻已就地冻结——真正的「继续」是唤醒
 * （同 id 复活），「放弃」是取消。卡上的「允许/拒绝」对这张卡没有任何效果，纯属误导。
 *
 * 修后语义（只对 `kind = delegate-life` 的卡生效；`notify` 档逐字节维持「仅留痕」）：
 *   - `approved = true`（卡上「继续」）⇒ [[nebflow.agent.DelegateWakeLeg.wake]] ——与面板
 *     「唤醒」按钮同一入口（`via = "decision-card"`）；不新建会话，同 id 复活。
 *   - `approved = false`（卡上「放弃」）⇒ 既有取消链（`AgentControlTool.doCancel` /
 *     孤儿兜底 `cancelOrphanTask`）——与面板「终止」同一链路（`by = "decision-card"`）。
 *
 * 两腿都**不发明新接口**：接的就是面板已在用的既有唤醒/取消实现。结果只落审计行
 * （成功/失败都如实记；失败绝不抛回卡片答复 fiber——见 Face 侧 `consumeAnswer` 折叠）。
 */
final class DelegateDecisionActions(
  resources: nebflow.core.AgentRuntimePort,
  /** 唤醒腿（缺省 = 面板同款实现；测试可注入桩）。 */
  wakeLegOpt: Option[String => IO[nebflow.agent.DelegateWakeLeg.Result]] = None,
  /** 取消腿（缺省 = 面板同款实现；测试可注入桩）。 */
  cancelLegOpt: Option[String => IO[Either[String, String]]] = None
):

  private val logger = NebflowLogger.forName("nebflow.killgate.decision.card.actions")

  private val wakeLeg: String => IO[nebflow.agent.DelegateWakeLeg.Result] =
    wakeLegOpt.getOrElse(id =>
      DelegateWakeLeg.wake(resources, None, id, instruction = "", via = DelegateDecisionActions.Via)
    )

  private val cancelLeg: String => IO[Either[String, String]] =
    cancelLegOpt.getOrElse(id => DelegateDecisionActions.cancelFrozen(resources, id))

  /** 装配进 HumanDecisionCardFace.onAnswer 的入口。 */
  def apply(req: HumanDecision.Request, requestId: String, approved: Boolean): IO[Unit] =
    if req.kind != HumanDecision.Kind.DelegateLife then IO.unit // notify 档：仅留痕（Face 侧已记）
    else
      val target = req.sessionId
      val leg = (if approved then wakeLeg(target) else cancelLeg(target))
        .handleErrorWith(e =>
          IO.pure(
            Left(s"${e.getClass.getSimpleName}: ${Option(e.getMessage).getOrElse("")}")
          )
        )
      leg.flatMap {
        case Right(msg) =>
          logger.info(
            s"decision card $requestId → ${if approved then "WAKE" else "CANCEL"} $target ok: $msg"
          )
        case Left(why) =>
          logger.warn(
            s"decision card $requestId → ${if approved then "WAKE" else "CANCEL"} $target refused: $why " +
              "(the panel path stays available; the card answer is consumed either way)"
          )
      }

end DelegateDecisionActions

object DelegateDecisionActions:

  /** 唤醒/取消的发起者标记（审计行 / 台账可 grep）。 */
  val Via: String = "decision-card"

  /**
   * 取消冻结 delegate ——面板 `cancelAgent` handler 的服务端同款链路（减去 wsSend
   * 面板帧）：registry 有活行走 `AgentControlTool.doCancel`；无行（监督者已自停）
   * 走孤儿兜底 `cancelOrphanTask`；只读 kind 如实拒绝。
   */
  def cancelFrozen(
    resources: nebflow.core.AgentRuntimePort,
    sessionId: String
  ): IO[Either[String, String]] =
    resources.agentRegistry.get.flatMap { registry =>
      registry.get(sessionId) match
        case Some(rec) if !nebflow.core.tools.AgentControlTool.cancelable(rec) =>
          IO.pure(
            Left(
              s"kind ${rec.kind} is read-only (cancelable: Delegate / SubTask / Project node-dispatcher sessions)"
            )
          )
        case Some(rec) =>
          nebflow.core.tools.AgentControlTool
            .doCancel(resources, rec, "abandoned from the decision card", by = Via, notifyWs = None)
            .map(_.leftMap(_.message))
        case None =>
          nebflow.core.tools.AgentControlTool
            .cancelOrphanTask(resources, sessionId, "abandoned from the decision card", by = Via, notifyWs = None)
            .map(_.leftMap(_.message))
    }

end DelegateDecisionActions
