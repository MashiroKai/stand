package nebflow.agent

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.actor.{ActorRef, AgentCommand, AskUserAnswerSource, InteractionAnswered}
import nebflow.core.delegate.{DelegateLiveness, DelegateRegistry, SessionResumption}
import nebflow.core.executor.ExecutorRegistry
import nebflow.core.mail.SessionMailbox
import nebflow.core.tools.AskUserQuestionTool
import nebflow.shared.{AskItem, AskUserAnswerAttachments, ContentBlock, NebflowLogger}

/**
 * 跨服务端重启的 AskUserQuestion 迟到答复投递（2026-12-08）。
 *
 * 当 AskUser 卡片在服务端重启后由 PendingAskLedger 重装进 InteractionHub 时，
 * 原内存中的 AskUserAnswerBridge 一次性引用已随旧进程消亡（replyTo = None）。
 * 用户作答后，InteractionHub.complete 走本通道把格式化后的答案（含秘密槽指针回执、
 * 附件清单与图片块）作为 AgentCommand.ImmediateInput(fromUser = true) 投递给原提问会话：
 *   1. 原会话已在 agentRegistry 且存活 ⇒ 直接投递 ImmediateInput；
 *   2. 原会话尚未激活（Nebula root / 自定义 Bot / temp / ask 会话）⇒ 经
 *      ensureSessionActorRef（WebSocketRoutes.ensureSessionActor，只激活已持久化会话、
 *      绝不创建幽灵会话）唤醒后投递 ImmediateInput；
 *   3. 原会话为 delegate-* 且非手工恢复 ⇒ SessionResumption.resumeInPlace 原位唤醒并注入；
 *   4. 需手工恢复的 delegate 或其它解析/唤醒不了的会话 ⇒ **一律落 SessionMailbox
 *      持久邮箱**（数据根 sessions/<sid>/mailbox/pending，会话唤醒即排水——作者
 *      2026-12-21 裁定：答案不因来源暂时不可达而静默丢）；落箱失败 ⇒ ERROR +
 *      审计行 event=late-answer-undeliverable（记录保留可归因，仍不静默）。
 */
object LateAskUserReply:

  private val logger = NebflowLogger.forName("stand.agent.lateAskUser")
  private val audit = NebflowLogger.forName("stand.audit")

  def deliver(
    resources: SharedResources
  )(
    p: InteractionHub.PendingRequest,
    ans: InteractionAnswered,
    answersForDelivery: List[String],
    answerAttachments: List[Json]
  ): IO[Unit] =
    val targetSession =
      if p.sourceSession.nonEmpty then p.sourceSession else p.rootSessionId
    if targetSession.isEmpty then IO.unit
    else
      val rawItems = p.payload.hcursor.downField("items").as[List[Json]].getOrElse(Nil)
      val parsedItems = AskUserQuestionTool.parseItems(rawItems)
      val items =
        if parsedItems.nonEmpty then parsedItems
        else
          val q0 = rawItems.headOption
            .flatMap(_.hcursor.downField("question").as[String].toOption)
            .filter(_.nonEmpty)
            .getOrElse("Question")
          List(AskItem(q0, Nil))
      val (slots, attachments) =
        AskUserAnswerAttachments.take(answersForDelivery ++ AskUserAnswerAttachments.manifestSlot(answerAttachments))
      val text = AskUserQuestionTool.formatAnswer(items, slots)
      AskUserAnswerBridge.attachmentInjection(attachments, ans.requestId).flatMap {
        case (attachText, imageBlocks, uiLines) =>
          val injectText = if attachText.isEmpty then text else text + attachText
          val uiText = if uiLines.isEmpty then injectText else injectText + uiLines
          val blocksOpt =
            if attachText.isEmpty then None
            else Some(ContentBlock.Text(injectText) +: imageBlocks)
          val cmd = AgentCommand.ImmediateInput(
            text = uiText,
            blocks = blocksOpt,
            source = Some(AskUserAnswerSource.AnswerSource),
            eventType = Some(AskUserAnswerSource.AnswerSource),
            fromUser = true
          )
          routeToTarget(resources, targetSession, ans.requestId, slots.size, attachments.size, injectText, cmd)
      }

  private def routeToTarget(
    resources: SharedResources,
    targetSession: String,
    requestId: String,
    slotCount: Int,
    attachCount: Int,
    injectText: String,
    cmd: AgentCommand.ImmediateInput
  ): IO[Unit] =
    def isLive(ref: ActorRef[AgentCommand]): IO[Boolean] =
      Option(resources.actorSystem) match
        case Some(sys) => DelegateLiveness.isRefLive(sys, ref)
        case None => IO.pure(true)

    def sendLive(ref: ActorRef[AgentCommand], via: String): IO[Unit] =
      logger.info(
        s"late AskUser reply: requestId=$requestId → injected via $via into session=$targetSession " +
          s"($slotCount answer slot(s)" + (if attachCount == 0 then "" else s", $attachCount attachment(s)") + ")"
      ) *> (ref ! cmd)

    def tryEnsureOrDelegate: IO[Unit] =
      resources.ensureSessionActorRef.get.flatMap {
        case Some(ensurer) =>
          ensurer(targetSession).flatMap {
            case Some(ref) => sendLive(ref, "ensured-session")
            case None => tryDelegateFallback
          }
        case None => tryDelegateFallback
      }

    def tryDelegateFallback: IO[Unit] =
      IO.blocking(DelegateRegistry.find(targetSession)).flatMap {
        case Some(record) if ExecutorRegistry.isBuiltinId(record.executor) =>
          resources.subAgentTaskStore.findByTaskId(targetSession).flatMap { task =>
            if SessionResumption.requiresManual(Some(record), task, None) then
              enqueueMailbox(targetSession, requestId, injectText) *>
                logger.info(
                  s"late AskUser reply queued in mailbox (manual recovery gate) for $targetSession (requestId=$requestId)"
                )
            else
              SessionResumption
                .resumeInPlace(
                  SessionResumption.Deps(resources, resources.actorSystem, None),
                  record,
                  injectText
                )
                .flatMap {
                  case Right(_) =>
                    logger.info(
                      s"late AskUser reply resumed delegate $targetSession in place (requestId=$requestId)"
                    )
                  case Left(err) =>
                    enqueueMailbox(targetSession, requestId, injectText) *>
                      logger.warn(
                        s"late AskUser resumeInPlace declined for $targetSession ($err); queued in mailbox (requestId=$requestId)"
                      )
                }
          }
        case _ =>
          // 作者 2026-12-21 裁定：来源会话既不在注册表、经 ensure 唤醒失败，也不是可
          // 原位恢复的内置执行器 delegate ⇒ 答案落 SessionMailbox **持久邮箱**（数据根
          // sessions/<sid>/mailbox/pending，会话唤醒即排水）——绝不静默丢；落箱失败
          // ⇒ ERROR + 审计行（event=late-answer-undeliverable，记录保留可归因）。
          enqueueMailbox(targetSession, requestId, injectText).flatMap {
            case SessionMailbox.MailResult.Failed(cause) =>
              logger
                .error(
                  s"late AskUser reply UNDELIVERABLE: requestId=$requestId — target session $targetSession could " +
                    s"not be resolved/awakened and the durable mailbox enqueue FAILED ($cause); " +
                    "record kept via audit row (no silent loss)"
                )
                .handleErrorWith(_ => IO.unit) *>
                audit
                  .info(
                    s"event=late-answer-undeliverable requestId=$requestId targetSession=$targetSession " +
                      s"injectChars=${injectText.length} cause=$cause"
                  )
                  .handleErrorWith(_ => IO.unit)
            case other =>
              logger
                .info(
                  s"late AskUser reply: requestId=$requestId — target session $targetSession unresolvable now; " +
                    s"answer queued in the durable mailbox ($other), drained when the session wakes"
                )
                .void
          }
      }

    resources.agentRegistry.get.flatMap { registry =>
      registry.get(targetSession) match
        case Some(rec) =>
          isLive(rec.ref).flatMap {
            case true => sendLive(rec.ref, "live-registry")
            case false =>
              resources.agentRegistry.update(_ - targetSession) *> tryEnsureOrDelegate
          }
        case None => tryEnsureOrDelegate
    }

  /** 持久邮箱入队（幂等 identity=askuser-late-reply-<requestId>）；结果交调用方显式处置。 */
  private def enqueueMailbox(
    targetSession: String,
    requestId: String,
    injectText: String
  ): IO[SessionMailbox.MailResult] =
    val event = AgentCommand.ExternalEvent(
      "askUser",
      "late-reply",
      injectText,
      JsonObject("requestId" -> requestId.asJson, "lateReply" -> true.asJson),
      Some(requestId)
    )
    SessionMailbox
      .mailOnce(
        targetSession,
        event,
        "askuser-late-reply",
        s"askuser-late-reply-$requestId",
        coalesce = false,
        producer = "askuser-late-reply",
        deduplicateReceipts = true
      )

end LateAskUserReply
