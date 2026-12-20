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
 * 任务：判定腿（写闸灰区 / Bash 灰区 / `LoopJudgeLeg`）拿不准或判官不可用
 * 时，把「引擎的判断」摊到人面前：一张带**具体事实**的卡（哪条命令、哪次循环、判官为什么
 * 没答、引擎本拍做了什么）。人点「继续」= 认可本拍不打断；点「终止本轮」= 交回既有打断链。
 *
 * == 与 `KillGateCardFace` 的分工（不合并） ==
 * - 杀不杀（破坏性动作要不要落地）是 `KillGate` 的事，卡面绑 `Suspect` + 阶梯 + 人点即执行；
 * - 判定腿拿不准要不要**打断**，是「告知 + 裁决入口」，本卡**不自己执行任何动作**：判定
 *   腿自己的失败语义（fail-open 放行 / fail-closed 拒绝）已经落地，卡只把事实送到人面前。
 * 两者共用同一渲染通道（`InteractionKind.Permission`）与同一答复路由，因此前端零改动。
 *
 * == 答复消费（delegate-life 裁决卡，2026-12-14）==
 * `notify` 档（缺省）答复只留痕；`delegate-life` 档（冻结 delegate 的生死裁决）答复由
 * 装配层钩子 [[onAnswer]] 消费——`true` = 唤醒（同 id 复活），`false` = 取消该 delegate。
 * 钩子在**后台收答复 fiber** 里跑，失败只记 WARN，绝不影响卡片/判定腿。
 * 🔴 超时 ≠ 拒答（本批评注）：TTL 到点的 `None` 只收槽、**不触发钩子**——「没人答」依然
 * 什么都不做（引擎绝不把沉默当成「放弃」）；只有人点了「放弃」的显式 `false` 才取消。
 *
 * == 不等答 ==
 * 本卡是**告知**卡：挂出后立即返回卡号（不阻塞判定腿，也不改判定腿本拍的结果）。答复由
 * 后台 fiber 收取：`true` = 人认可（留痕；delegate-life 档再触发钩子）；超时（缺省 30 min）
 * 后由 `CloseRequest` 精确收走自己的槽位，避免留一张永远点不完的卡。**绝不**把「没人答」
 * 变成放行或拒绝——那个决定判定腿已经做过了。
 */
final class HumanDecisionCardFace(
  hub: () => Option[nebflow.actor.ActorRef[InteractionHubCommand]],
  /** 卡在 hub 里的存活期（超时后 `CloseRequest` 精确收槽；≤0 = 不收）。 */
  cardTtlMs: Long = HumanDecisionCardFace.DefaultCardTtlMs,
  /** 答复消费钩子（装配层装入；`notify` 档恒不触发）。缺省零动作（纯留痕，既有语义）。 */
  onAnswer: (HumanDecision.Request, String, Boolean) => IO[Unit] = (_, _, _) => IO.unit
) extends HumanDecision.Face:

  private val logger = NebflowLogger.forName("stand.killgate.decision.card")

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
              payload = HumanDecisionCardFace.payloadOf(req, requestId),
              reply = InteractionReply.PermissionReply(deferred),
              rootSessionId = if req.rootSessionId.nonEmpty then req.rootSessionId else req.sessionId,
              // 卡面「来自」小字（作者 2026-12-14 19:51 裁定「改用户口吻」）：delegate-life
              // 卡显示任务名，gate 名对用户无意义；notify 卡保持 gate 原样（未裁定范围）。
              sourceAgent =
                if req.kind == HumanDecision.Kind.DelegateLife && req.taskName.nonEmpty then req.taskName
                else req.gate,
              sourceSession = req.sessionId
            )
          )
          // 收答复的 fiber：留痕 + delegate-life 档消费答复 + 到点收槽（不阻塞判断）。
          _ <- awaitAndCollect(ref, requestId, deferred, req).start
        yield requestId

  /**
   * 后台收答复：`Some(true)` = 人认可；`Some(false)` = 人显式放弃（delegate-life 档取消）；
   * `None` = 超时（收走槽位 `CloseRequest`，幂等，**不触发钩子**——沉默不是裁决）。
   */
  private def awaitAndCollect(
    ref: nebflow.actor.ActorRef[InteractionHubCommand],
    requestId: String,
    deferred: cats.effect.Deferred[IO, Boolean],
    req: HumanDecision.Request
  ): IO[Unit] =
    val ttl = if cardTtlMs > 0 then cardTtlMs else 30L * 60L * 1000L
    deferred.get
      .map(b => Some(b): Option[Boolean])
      .timeoutTo(ttl.millis, IO.pure(None: Option[Boolean]))
      .attempt
      .flatMap {
        case Right(Some(true)) =>
          logger
            .info(s"decision card $requestId acknowledged by the user (gate=${req.gate}, kind=${req.kind})")
            *> consumeAnswer(req, requestId, approved = true)
        case Right(Some(false)) =>
          logger
            .info(s"decision card $requestId explicitly declined by the user (gate=${req.gate}, kind=${req.kind})")
            *> consumeAnswer(req, requestId, approved = false)
        case Right(None) =>
          logger
            .info(s"decision card $requestId closed after ${ttl}ms with no answer (gate=${req.gate})")
            .flatMap(_ => (ref ! InteractionHubCommand.CloseRequest(requestId)).attempt.void)
        case Left(e) =>
          logger.warn(s"decision card $requestId collection failed: ${e.getClass.getSimpleName}")
      }

  /** 钩子执行（折叠一切故障——卡片答复消费失败绝不影响判定腿与本 fiber 的收尾）。 */
  private def consumeAnswer(req: HumanDecision.Request, requestId: String, approved: Boolean): IO[Unit] =
    onAnswer(req, requestId, approved).handleErrorWith(e =>
      logger.warn(
        s"decision card $requestId answer-consume FAILED (gate=${req.gate}, kind=${req.kind}, " +
          s"approved=$approved): ${e.getClass.getSimpleName}"
      )
    )

end HumanDecisionCardFace

object HumanDecisionCardFace:

  /** 卡在 hub 里的缺省存活期（30 min；超时精确收槽，不留永远点不完的卡）。 */
  val DefaultCardTtlMs: Long = 30L * 60L * 1000L

  /**
   * 卡面（纯函数，测试直读）：① 哪条腿 ② 什么会话 ③ 具体事实（人读的问句）
   * ④ 判据/失败原因 ⑤ 引擎本拍已经怎么做了 ⑥ 按钮语义。payload 带
   * `decisionEscalation: true` 供前端与 kill-gate 卡区分（旧前端忽略未知键，按通用
   * 权限卡渲染）；`decisionKind`（2026-12-14）= 动作语义档（[[nebflow.core.processor.HumanDecision.Kind]]），
   * 前端据此渲染「继续/放弃」生死按钮（notify 档旧前端照旧）。
   */
  def payloadOf(req: HumanDecision.Request, requestId: String): Json =
    Json.obj(
      "decisionEscalation" -> true.asJson,
      "decisionKind" -> req.kind.asJson,
      "requestId" -> requestId.asJson,
      "title" -> req.title.asJson,
      "question" -> req.question.asJson,
      "detail" -> req.detail.take(1200).asJson,
      // 卡面白话的插值源（前端 locale 模板 `chat.decisionStuck` 用 n；taskName 供
      // 非 Web 消费方与来源显示核对）。纯加法，旧卡无这两个键前端自然回落。
      "taskName" -> req.taskName.asJson,
      "retryCount" -> req.retryCount.asJson,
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
      "questionExcerpt" -> s"[${req.gate}] ${req.question.take(300)}".asJson,
      "options" -> Json.fromValues(req.options.map(_.asJson))
    )

end HumanDecisionCardFace
