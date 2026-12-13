package nebflow.agent

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.actor.{InteractionHubCommand, InteractionKind, InteractionReply, InteractionRequest}
import nebflow.core.processor.HumanDecision
import nebflow.shared.NebflowLogger

import scala.concurrent.duration.*

/**
 * HumanDecisionCardFace —— **判定腿的转人工卡**（kill-gate 变更 P3；`HumanDecision.Face` 的
 * 生产实现，装配点 = `GatewayMain`）。
 *
 * 任务：判定腿（写闸灰区 / Bash 灰区 / `AskBashGuard` / `LoopJudgeLeg`）拿不准或判官不可用
 * 时，把「引擎的判断」摊到人面前：一张带**具体事实**的卡（哪条命令、哪次循环、判官为什么
 * 没答、引擎本拍做了什么）。人点「继续」= 认可本拍不打断；点「终止本轮」= 交回既有打断链。
 *
 * == 与 `KillGateCardFace` 的分工（不合并） ==
 * - 杀不杀（破坏性动作要不要落地）是 `KillGate` 的事，卡面绑 `Suspect` + 阶梯 + 人点即执行；
 * - 判定腿拿不准要不要**打断**，是「告知 + 裁决入口」，本卡**不自己执行任何动作**：判定
 *   腿自己的失败语义（fail-open 放行 / fail-closed 拒绝）已经落地，卡只把事实送到人面前。
 * 两者共用同一渲染通道（`InteractionKind.Permission`）与同一答复路由，因此前端零改动。
 *
 * == 不等答 ==
 * 本卡是**告知**卡：挂出后立即返回卡号（不阻塞判定腿，也不改判定腿本拍的结果）。答复由
 * 后台 fiber 收取：`true` = 人认可（留痕）；超时（缺省 30 min）后由 `CloseRequest` 精确收走
 * 自己的槽位，避免留一张永远点不完的卡。**绝不**把「没人答」变成放行或拒绝——那个决定
 * 判定腿已经做过了。
 */
final class HumanDecisionCardFace(
  hub: () => Option[nebflow.actor.ActorRef[InteractionHubCommand]],
  /** 卡在 hub 里的存活期（超时后 `CloseRequest` 精确收槽；≤0 = 不收）。 */
  cardTtlMs: Long = HumanDecisionCardFace.DefaultCardTtlMs
) extends HumanDecision.Face:

  private val logger = NebflowLogger.forName("nebflow.killgate.decision.card")

  def raise(req: HumanDecision.Request): IO[String] =
    hub() match
      case None =>
        logger
          .warn(s"decision card: hub not assembled — gate=${req.gate} session=${req.sessionId}")
          .as("")
      case Some(ref) =>
        for
          requestId <- IO(java.util.UUID.randomUUID().toString)
          deferred <- cats.effect.Deferred[IO, Boolean]
          _ <- ref ! InteractionHubCommand.Request(
            InteractionRequest(
              requestId = requestId,
              kind = InteractionKind.Permission,
              payload = payloadOf(req, requestId),
              reply = InteractionReply.PermissionReply(deferred),
              rootSessionId = if req.rootSessionId.nonEmpty then req.rootSessionId else req.sessionId,
              sourceAgent = req.gate,
              sourceSession = req.sessionId
            )
          )
          // 收答复的 fiber：只为留痕 + 到点收槽（不阻塞判断，不影响本拍结论）。
          _ <- awaitAndCollect(ref, requestId, deferred, req).start
        yield requestId

  /** 后台收答复：`true` = 人认可本拍；超时 = 收走槽位（`CloseRequest`，幂等）。 */
  private def awaitAndCollect(
    ref: nebflow.actor.ActorRef[InteractionHubCommand],
    requestId: String,
    deferred: cats.effect.Deferred[IO, Boolean],
    req: HumanDecision.Request
  ): IO[Unit] =
    val ttl = if cardTtlMs > 0 then cardTtlMs else 30L * 60L * 1000L
    deferred.get
      .timeoutTo(
        ttl.millis,
        IO.pure(false).flatTap(_ => (ref ! InteractionHubCommand.CloseRequest(requestId)).attempt.void)
      )
      .attempt
      .flatMap {
        case Right(true) =>
          logger.info(s"decision card $requestId acknowledged by the user (gate=${req.gate})")
        case Right(false) =>
          logger.info(s"decision card $requestId closed after ${ttl}ms with no answer (gate=${req.gate})")
        case Left(e) =>
          logger.warn(s"decision card $requestId collection failed: ${e.getClass.getSimpleName}")
      }

  /**
   * 卡面：① 哪条腿 ② 什么会话 ③ 具体事实（人读的问句） ④ 判据/失败原因 ⑤ 引擎本拍已经怎么做了
   * ⑥ 按钮语义。payload 带 `decisionEscalation: true` 供前端与 kill-gate 卡区分（旧前端忽略
   * 未知键，按通用权限卡渲染）。
   */
  private def payloadOf(req: HumanDecision.Request, requestId: String): Json =
    Json.obj(
      "decisionEscalation" -> true.asJson,
      "requestId" -> requestId.asJson,
      "title" -> req.title.asJson,
      "blocks" -> Json.arr(
        Json.obj("k" -> "判定腿".asJson, "v" -> req.gate.asJson),
        Json.obj("k" -> "会话".asJson, "v" -> req.sessionId.asJson),
        Json.obj("k" -> "具体事实".asJson, "v" -> req.question.take(600).asJson),
        Json.obj("k" -> "为什么问你".asJson, "v" -> req.detail.take(600).asJson),
        Json.obj(
          "k" -> "引擎本拍已经怎么做".asJson,
          "v" -> "按该判定腿自己的失败口径处理（放行或保守拒绝），**没有**自动杀会话；"
            .concat("这张卡只让你知情/改判，不会自动改变本拍结论。")
            .asJson
        ),
        Json.obj("k" -> "按钮".asJson, "v" -> "继续 = 认可本拍（默认）；不打勾也不影响本拍".asJson)
      ),
      "question" -> s"[${req.gate}] ${req.question.take(300)}".asJson,
      "options" -> Json.fromValues(req.options.map(_.asJson))
    )

end HumanDecisionCardFace

object HumanDecisionCardFace:

  /** 卡在 hub 里的缺省存活期（30 min；超时精确收槽，不留永远点不完的卡）。 */
  val DefaultCardTtlMs: Long = 30L * 60L * 1000L
