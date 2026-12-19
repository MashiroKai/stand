package nebflow.agent

import cats.effect.IO
import scala.concurrent.duration.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.actor.{InteractionHubCommand, InteractionKind, InteractionReply, InteractionRequest}
import nebflow.core.processor.{KillGate, KillGateJudge}
import nebflow.shared.NebflowLogger
import nebflow.shared.killgate.KillPermit

/**
 * KillGateCardFace —— 强杀门禁的**转人工卡**（kill-gate P2，design §7/§8；验收意见 C2）。
 *
 * 任务：判官说 `escalate_human` / 判官不可用 / 越级无处降时，出一张**答得了的**卡，卡面写全九块
 * 内容，并把人的点击变成 `(cardId, clickedBy)` 交给门禁去签 human 票执行。
 *
 * == 为什么卡走 InteractionHub 而不是自己发帧 ==
 * 卡的生命周期（挂起 / 重连重放 / 答复路由 / 已答台账）已经是 hub 的职责；本对象只负责
 * **卡面内容**与「人点了之后做什么」。走 `InteractionKind.Permission` 的 reply 面
 * （`PermissionReply(Deferred[IO, Boolean])`）：`true` = 动手（按阶梯第一级），`false` = 继续等。
 * 卡号 = `InteractionRequest.requestId`，hub 落 `Answered` 时记进 `KillCardLedger`——门禁的
 * 「带 cardId 的 human 票必须确为已答卡」因此有真值可查（C2 第 3 条）。
 *
 * == 等卡期间 ==
 * **零动作**：没人点就一直等（等卡不是权限等待，不套 10 分钟 deny 定时器；design §8.2.1）。
 * 本卡**不**冻结会话、**不**暂停子代理（那是 O-12 的 P2 后半，`KillGateWait` 负责）。
 */
final class KillGateCardFace(hub: () => Option[nebflow.actor.ActorRef[InteractionHubCommand]])
    extends KillGate.CardFace:

  private val logger = NebflowLogger.forName("stand.killgate.card")

  def escalate(
    suspect: KillGate.Suspect,
    ladder: List[KillPermit.Action],
    reason: String,
    onApprove: (String, String) => IO[Unit]
  ): IO[String] =
    escalateWithCause(suspect, ladder, reason, onApprove, KillGate.EscalationCause.JudgeEscalate(reason))

  override def escalateWithCause(
    suspect: KillGate.Suspect,
    ladder: List[KillPermit.Action],
    reason: String,
    onApprove: (String, String) => IO[Unit],
    cause: KillGate.EscalationCause
  ): IO[String] =
    hub() match
      case None =>
        logger
          .error(
            s"kill-gate-card-missing suspect=${suspect.suspectId} root=${rootOf(suspect)} " +
              s"cause=${cause.kind} — hub not assembled: ${reason.take(120)}"
          )
          .as("")
      case Some(ref) =>
        for
          requestId <- IO(java.util.UUID.randomUUID().toString)
          deferred <- cats.effect.Deferred[IO, Boolean]
          ack <- cats.effect.Deferred[IO, Boolean]
          _ <- ref ! InteractionHubCommand.RequestAck(
            InteractionRequest(
              requestId = requestId,
              kind = InteractionKind.Permission,
              payload = payloadOf(suspect, ladder, reason, requestId, cause),
              reply = InteractionReply.PermissionReply(deferred),
              rootSessionId = rootOf(suspect),
              sourceAgent = "kill-gate",
              sourceSession = suspect.sessionId
            ),
            ack
          )
          // R4（作者 2026-12-19 裁定 B）：等 hub 的渲染回执（有界 3s；超时按「没挂出来」
          // 处理并落显式失败日志——escalate 之后要么有卡，要么有显式失败日志，绝不静默）。
          accepted <- ack.get
            .timeoutTo(3.seconds, IO.pure(false))
            .handleErrorWith(_ => IO.pure(false))
          out <-
            if !accepted then
              (ref ! InteractionHubCommand.CloseRequest(requestId)) *>
                logger
                  .error(
                    s"kill-gate-card-missing requestId=$requestId suspect=${suspect.suspectId} " +
                      s"root=${rootOf(suspect)} cause=${cause.kind} — hub could not render the card " +
                      "(no reachable root wsSend or render failed); slot closed"
                  )
                  .as("")
            else
              logger
                .info(
                  s"kill-gate-card-raised requestId=$requestId suspect=${suspect.suspectId} " +
                    s"root=${rootOf(suspect)} cause=${cause.kind}"
                ) *>
                // 等卡 = **独立等待类型**（design §8.2.1 / 审稿 A）：缺省无界（永不超时、永不自动放行），
                // 只有显式开关 `supervision.killGate.waitTimeoutMs > 0` 才设截止，且到期只提醒一次、
                // 继续等。**绝不套**权限等待的 600s deny 定时器。
                AgentCore
                  .awaitKillGateDecision(
                    deferred,
                    AgentCore.killGateWaitDeadline,
                    remind = logger.info(
                      s"kill-gate-wait-tick cardId=$requestId suspect=${suspect.suspectId} " +
                        s"waited=${AgentCore.killGateWaitTimeoutMs}ms — still waiting (reminder only, never auto-release)"
                    )
                  )
                  .flatMap {
                    case AgentCore.KillGateWaitOutcome.Decided(true) =>
                      onApprove(requestId, s"user:kill-gate-card")
                    case AgentCore.KillGateWaitOutcome.Decided(false) =>
                      // 校准集（design §13）：人点了「放行/继续等」= 判官说该杀而人说不该杀 ⇒ **误报样本**，
                      // 这是以后调提示词与阈值最值钱的一类。落盘 fail-soft，不参与任何控制流。
                      IO(
                        nebflow.shared.killgate.KillDecisionLog.record(
                          "release",
                          "cardId" -> requestId,
                          "clickedBy" -> "user:kill-gate-card",
                          "suspectId" -> suspect.suspectId,
                          "kind" -> suspect.kind,
                          "action" -> ladder.headOption.map(_.toString).getOrElse("-"),
                          "judgeReason" -> reason
                        )
                      ) *> logger.info(
                        s"kill-gate card $requestId answered 'keep waiting' — zero action (pause stays)"
                      )
                    case AgentCore.KillGateWaitOutcome.StillWaiting(ms) =>
                      // 提醒已落；继续无界等待（同一次 flatMap 链上再等一轮决策）。
                      logger.info(s"kill-gate-wait-tick cardId=$requestId continued after ${ms}ms") *>
                        AgentCore
                          .awaitKillGateDecision(deferred, None, IO.unit)
                          .flatMap {
                            case AgentCore.KillGateWaitOutcome.Decided(true) =>
                              onApprove(requestId, s"user:kill-gate-card")
                            case _ =>
                              IO(
                                nebflow.shared.killgate.KillDecisionLog.record(
                                  "release",
                                  "cardId" -> requestId,
                                  "clickedBy" -> "user:kill-gate-card",
                                  "suspectId" -> suspect.suspectId,
                                  "kind" -> suspect.kind,
                                  "action" -> ladder.headOption.map(_.toString).getOrElse("-"),
                                  "judgeReason" -> reason
                                )
                              ) *> logger.info(
                                s"kill-gate card $requestId answered 'keep waiting' — zero action (pause stays)"
                              )
                          }
                  }
                  .handleErrorWith(e =>
                    logger.error(s"kill-gate card $requestId approval handler failed: ${e.getClass.getSimpleName}")
                  )
                  .start
                  .as(requestId)
        yield out

  private def rootOf(suspect: KillGate.Suspect): String =
    suspect.evidence("rootSessionId").flatMap(_.asString).filter(_.nonEmpty).getOrElse(suspect.sessionId)

  /**
   * 卡面九块（design §7.2）：① 哪个会话 ② 什么类别 ③ 检出了什么（读数）④ 候选动作（按损失升序）
   * ⑤ 建议动作 ⑥ 没人答会怎样（不自动放行、不自动换 provider）⑦ 已经等多久 ⑧ 受保护会话说明
   * ⑨ 按钮语义；另加「为什么出卡」（模型调用失败 / 判官要求转人工，B+F 合并要求写清）。
   * payload 同时带 `killGate: true` 供前端区分。
   */
  private def payloadOf(
    suspect: KillGate.Suspect,
    ladder: List[KillPermit.Action],
    reason: String,
    requestId: String,
    cause: KillGate.EscalationCause
  ): Json =
    val evidence = suspect.evidence.toList.map((k, v) => s"$k=${v.noSpaces.take(120)}").mkString("; ")
    Json.obj(
      "killGate" -> true.asJson,
      "requestId" -> requestId.asJson,
      "causeKind" -> cause.kind.asJson,
      "causeLabel" -> cause.label.asJson,
      "title" -> "会话可能卡死 — 要动手吗？".asJson,
      "blocks" -> Json.arr(
        Json.obj("k" -> "会话".asJson, "v" -> suspect.sessionId.asJson),
        Json.obj("k" -> "类别".asJson, "v" -> s"${suspect.kind} / ${suspect.suspicion}".asJson),
        Json.obj(
          "k" -> "为什么出卡".asJson,
          "v" -> s"${cause.label}：${cause.detailText.take(180)}".asJson
        ),
        Json.obj("k" -> "检出读数".asJson, "v" -> (if evidence.isEmpty then "（无）" else evidence).asJson),
        Json.obj(
          "k" -> "候选动作（损失升序）".asJson,
          "v" -> ladder.map(_.toString).mkString(" → ").asJson
        ),
        Json.obj("k" -> "建议动作".asJson, "v" -> ladder.headOption.map(_.toString).getOrElse("（无）").asJson),
        Json.obj(
          "k" -> "没人答会怎样".asJson,
          "v" -> "继续等：不自动放行、不自动动手、不自动换判官 provider".asJson
        ),
        Json.obj("k" -> "判官说".asJson, "v" -> reason.take(200).asJson),
        Json.obj(
          "k" -> "受保护会话".asJson,
          "v" -> "bot / temp（含文档临时会话）在等卡期间照常跑（不冻结、不重启）；子会话卡期间挂住不杀".asJson
        ),
        Json.obj(
          "k" -> "按钮".asJson,
          "v" -> "允许 = 按建议动作动手；拒绝 = 继续等（都不自动改判官 provider）".asJson
        )
      ),
      // 权限卡面兼容字段：前端按 approved 回答，与既有 permissionAnswer 路由同形。
      "question" -> s"${suspect.sessionId}（${suspect.suspicion}）— ${reason.take(120)}".asJson,
      "options" -> Json.arr("允许动手".asJson, "继续等".asJson)
    )
