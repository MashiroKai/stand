package nebflow.social

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.parser.parse
import io.circe.syntax.*
import nebflow.core.BotRecord
import nebflow.neblink.core.{MessageSummary, SenderBotIdentity}
import nebflow.neblink.social.SocialHistoryStore
import nebflow.shared.NebflowLogger
import nebflow.social.outbound.AskPromptCodec

import scala.util.Try

/**
 * 群聊 Bot 批4 项2（定案 2，GBP-SCN-020 / GBP-SCN-022）：群内问题卡的**引擎侧**通道。
 *
 * 通道模型（design §6 + GBP-REQ-008）：
 *   - **出卡**：Bot 会话发起 AskUser ⇒ hub 广播 `askUser` 帧（sessionId = Bot 根会话）⇒
 *     [[GroupBotReplyBridge]] 路由到绑定的 Bot ⇒ 本桥把 `items` 压成 `ask` 卡体
 *     `{requestId, questions:[{id,question,options,multiple}]}` 并以 `senderBot` 身份
 *     发到群（`FriendService.sendGroupAskCard` → `kind='ask'`）。
 *     🔴 任一题为 `secret` ⇒ **整卡不进群**（GBP-SCN-021「或整卡退回所有者会话」），
 *     所有者在 Bot 会话作答。不可达题（dependsOn 链）按 `AskPromptCodec.flatten` 丢弃，
 *     答案槽仍按原始槽位展开（`originalSize`）。
 *   - **收答**：群成员在前端作答 ⇒ 群消息 `kind='ask_answer'`，body
 *     `{requestId,questionId,answer}` ⇒ 拉取落库后经 `onGroupMessages` 进入本桥；
 *     同题**先答先得**（按 `(createdAt, messageId)` 取最早，与服务端裁决同向）。
 *   - **送回**：全题答完 ⇒ 自动 `forwardInteractionAnswer`（reason=`answered`）；保留
 *     **提前送回**（`earlySend`，WS 帧 `groupAskEarlySend`；至少 1 题已答才允许）；
 *     turn 中断（`interrupted`）或 hub 关卡（`askUserClosed`）或执行超时 ⇒ 撤销待答
 *     并广播 `groupAskClosed`（卡片失效态）。
 *   - **回灌 payload**：`{answers: [定长槽位，已答题文本逐题带「（答者：名字）」],
 *     answeredBy: [{idx,questionId,userId,name}], source:"group"}` —— `answers` 是
 *     hub/agent 消费的唯一槽位面（逐题带答者满足 GBP-SCN-022「答案文本逐题带答者」），
 *     `answeredBy` 为「每题携带 answeredBy」的结构化面。
 */
/**
 * 群聊 Bot 批2（台账 #5768，2026-12-22）：单选项的群卡视图。批4 的卡体只带
 * `label` 串——群成员看不到原会话选项卡的说明与预览；本批起卡体选项升级为对象
 * `{label, description?, preview?}`（缺省键即无键，与 `message_new_payload` 条件键
 * 同纪律），前端消费方（群问题卡 `chat/groupAskCard.js`）据此还原 askuser 的选项/预览
 * 体验。`preview` 是**原始 JSON 逐字透传**（swatch/image/video/
 * media 四形态，判据在前端 `askMediaPreview.js`），引擎不解释、不裁剪。
 */
final case class GroupAskOption(
  label: String,
  description: Option[String] = None,
  preview: Option[Json] = None
)

final case class GroupAskQuestion(
  qid: String,
  slot: Int,
  question: String,
  options: List[GroupAskOption],
  multiple: Boolean
)

final case class GroupAskAnswer(
  questionId: String,
  answer: String,
  senderId: String,
  senderName: String,
  createdAtMs: Long,
  messageId: Long
)

final case class PendingGroupAsk(
  requestId: String,
  conversationId: String,
  botId: String,
  rootSessionId: String,
  questions: List[GroupAskQuestion],
  originalSize: Int,
  answers: Map[String, GroupAskAnswer] = Map.empty,
  createdAtMs: Long = 0L
)

object GroupAskBridge:

  /** 出卡计划（纯函数产物，供测试直钉）。 */
  final case class AskPlan(
    requestId: String,
    originalSize: Int,
    questions: List[GroupAskQuestion],
    cardBody: Json
  )

  /**
   * `askUser` 帧的 `items` → 群卡计划（纯函数）。`None` = 不出群卡：
   * 无有效题 / 任题为 `secret`（整卡退回所有者会话，GBP-SCN-021）/ 全部题不可达。
   *
   * 批2（台账 #5768）：选项带 `description` / `preview` 出卡（原会话 askuser 体验
   * 还原）。细节取自**原始 item 的 options 数组**（与 `AskPromptCodec.viewsFromItemsJson`
   * 同一「label 空白跳过」过滤 ⇒ 按 index 1:1 对齐；`preview` 为原始 JSON 逐字透传）。
   * 对不上（长度/label 不一致 = 理论不可达的防御腿）⇒ 该题回退纯 label，不阻断出卡。
   */
  def planFromItems(requestId: String, items: List[Json]): Option[AskPlan] =
    val views = AskPromptCodec.viewsFromItemsJson(items)
    if views.isEmpty || views.exists(_.secret) then None
    else
      val flat = AskPromptCodec.flatten(views)
      if flat.views.isEmpty then None
      else
        val used = scala.collection.mutable.Set.empty[String]
        val qs = flat.views.zip(flat.originalIndices).map { case (v, slot) =>
          val base = v.id.getOrElse(s"q${slot + 1}")
          var qid = base
          var n = 2
          while used.contains(qid) do
            qid = s"$base-$n"
            n += 1
          used += qid
          val details: List[GroupAskOption] =
            items
              .lift(slot)
              .map(optionDetailsOf)
              .getOrElse(Nil)
          val opts: List[GroupAskOption] =
            if details.length == v.options.length && details.map(_.label) == v.options.map(_.label) then details
            else v.options.map(o => GroupAskOption(o.label))
          GroupAskQuestion(
            qid = qid,
            slot = slot,
            question = v.question,
            options = opts,
            multiple = v.multiple
          )
        }
        val cardBody = Json.obj(
          "requestId" -> requestId.asJson,
          "questions" -> Json.fromValues(qs.map { q =>
            Json.obj(
              "id" -> q.qid.asJson,
              "question" -> q.question.asJson,
              // 批2：选项 = 对象（label 必带；description/preview 有值才带键）。
              "options" -> Json.fromValues(q.options.map { o =>
                val fields = scala.collection.mutable.ListBuffer.empty[(String, Json)]
                fields += ("label" -> o.label.asJson)
                o.description.foreach(d => fields += ("description" -> d.asJson))
                o.preview.foreach(pv => fields += ("preview" -> pv))
                Json.obj(fields.toList*)
              }),
              "multiple" -> q.multiple.asJson
            )
          })
        )
        Some(AskPlan(requestId, flat.originalSize, qs, cardBody))
      end if
  end planFromItems

  /**
   * 原始 item 的 options 数组 → 群卡选项（批2）。过滤与 [[AskPromptCodec.viewsFromItemsJson]]
   * 逐字同款：`label` 空白跳过；`description` 空白归 `None`；`preview` 非空 JSON 逐字透传
   * （引擎不解释形态，判据单点在前端 `askMediaPreview.js`）。secret 题在本计划外层已整卡退回，
   * 不会走到这（GBP-SCN-021）。
   */
  private def optionDetailsOf(item: Json): List[GroupAskOption] =
    item.hcursor.downField("options").as[List[Json]].toOption.getOrElse(Nil).flatMap { o =>
      o.hcursor.downField("label").as[String].toOption.map(_.trim).filter(_.nonEmpty).map { label =>
        GroupAskOption(
          label = label,
          description = o.hcursor.downField("description").as[String].toOption.map(_.trim).filter(_.nonEmpty),
          preview = o.hcursor.downField("preview").focus.filter(j => !j.isNull)
        )
      }
    }

  /** `kind='ask_answer'` 行 body 解析（容忍数字型 id；畸形 ⇒ None）。 */
  def parseAnswerBody(body: String): Option[(String, String, String)] =
    parse(body).toOption.flatMap(_.asObject).flatMap { o =>
      def idOf(k: String): Option[String] =
        o(k).flatMap(j => j.asString.orElse(j.asNumber.flatMap(_.toInt).map(_.toString))).map(_.trim).filter(_.nonEmpty)
      val answer = o("answer").flatMap(j => j.asString.orElse(j.asNumber.map(_.toString)))
      for
        rid <- idOf("requestId")
        qid <- idOf("questionId")
        ans <- answer
      yield (rid, qid, ans)
    }

  /** 多选题答案串（JSON 数组串）→ 可读文本（`、` 连接）；非数组原样。 */
  private def renderAnswer(raw: String): String =
    Try(parse(raw).toOption.flatMap(_.asArray)).toOption.flatten
      .map(arr => arr.flatMap(_.asString).mkString("、"))
      .filter(_.nonEmpty)
      .getOrElse(raw)

  /** 回灌 payload（定长槽位 + 逐题 answeredBy；已答题文本带答者）。 */
  def answerPayload(entry: PendingGroupAsk): Json =
    val slots = Array.fill(entry.originalSize)("")
    val answeredBy = List.newBuilder[Json]
    entry.questions.foreach { q =>
      entry.answers.get(q.qid).foreach { a =>
        val text =
          if a.senderName.nonEmpty then s"${renderAnswer(a.answer)}（答者：${a.senderName}）"
          else renderAnswer(a.answer)
        if q.slot >= 0 && q.slot < slots.length then slots(q.slot) = text
        answeredBy += Json.obj(
          "idx" -> q.slot.asJson,
          "questionId" -> q.qid.asJson,
          "userId" -> a.senderId.asJson,
          "name" -> a.senderName.asJson
        )
      }
    }
    Json.obj(
      "answers" -> slots.toList.asJson,
      "answeredBy" -> Json.fromValues(answeredBy.result()),
      "source" -> "group".asJson
    )
  end answerPayload

  def closedFrame(conversationId: String, requestId: String, reason: String): Json =
    Json.obj(
      "type" -> "groupAskClosed".asJson,
      "conversationId" -> conversationId.asJson,
      "requestId" -> requestId.asJson,
      "reason" -> reason.asJson
    )

  def earlySendResultFrame(
    conversationId: String,
    requestId: String,
    ok: Boolean,
    reason: Option[String]
  ): Json =
    Json.obj(
      "type" -> "groupAskEarlySendResult".asJson,
      "conversationId" -> conversationId.asJson,
      "requestId" -> requestId.asJson,
      "ok" -> ok.asJson,
      "reason" -> reason.map(_.asJson).getOrElse(Json.Null)
    )

  def earlySendFrame(conversationId: String, requestId: String): Json =
    Json.obj(
      "type" -> "groupAskEarlySend".asJson,
      "conversationId" -> conversationId.asJson,
      "requestId" -> requestId.asJson
    )

end GroupAskBridge

/**
 * 群内问题卡状态机（待答表 + 收答聚合 + 自动/提前送回 + 失效撤销）。
 * 无持久化：进程重启后未完成的问题卡不再自动送回（群卡仍可作答但不再回灌），
 * 与 hub 槽位同生命周期（hub 槽位本身不落盘）。
 */
final class GroupAskBridge(
  historyStore: SocialHistoryStore,
  sendGroupCard: (String, String, Option[SenderBotIdentity]) => IO[Either[String, Unit]],
  forwardAnswer: (String, String, Json) => IO[Unit],
  broadcast: Json => IO[Unit],
  nowMs: () => Long = () => System.currentTimeMillis()
):
  private val logger = NebflowLogger.forName("stand.group-bot")

  private val pendingRef: Ref[IO, Map[String, PendingGroupAsk]] =
    Ref.unsafe[IO, Map[String, PendingGroupAsk]](Map.empty)

  /** 只读探针（测试/排障）。 */
  def pending(requestId: String): IO[Option[PendingGroupAsk]] =
    pendingRef.get.map(_.get(requestId))

  /** 待答条数（测试/排障）。 */
  def pendingCount: IO[Int] = pendingRef.get.map(_.size)

  /**
   * `askUser` 帧（Bot 根会话发起）⇒ 发群卡（`kind='ask'`）。secret 题整卡不进群。
   * `rootSessionId` = 帧的 sessionId（答案回灌的 target）。
   */
  def onAskUser(bot: BotRecord, rootSessionId: String, event: Json): IO[Unit] =
    bot.group match
      case None => IO.unit
      case Some(group) =>
        val c = event.hcursor
        val rid = c.downField("requestId").as[String].toOption.map(_.trim).filter(_.nonEmpty)
        val items = c.downField("items").as[List[Json]].toOption.getOrElse(Nil)
        rid match
          case None => IO.unit
          case Some(requestId) =>
            GroupAskBridge.planFromItems(requestId, items) match
              case None =>
                logger.info(
                  s"group_ask_card_skipped requestId=$requestId conv=${group.conversationId} reason=secret_or_empty"
                )
              case Some(plan) =>
                val entry = PendingGroupAsk(
                  requestId = requestId,
                  conversationId = group.conversationId,
                  botId = bot.id,
                  rootSessionId = rootSessionId,
                  questions = plan.questions,
                  originalSize = plan.originalSize,
                  answers = Map.empty,
                  createdAtMs = nowMs()
                )
                pendingRef.update(_ + (requestId -> entry)) *>
                  sendGroupCard(
                    group.conversationId,
                    plan.cardBody.noSpaces,
                    Some(SenderBotIdentity(bot.id, Some(bot.name)))
                  ).flatMap {
                    case Right(()) =>
                      logger.info(
                        s"group_ask_card_sent requestId=$requestId conv=${group.conversationId} questions=${plan.questions.size}"
                      )
                    case Left(reason) =>
                      pendingRef.update(_ - requestId) *>
                        logger.warn(
                          s"group_ask_card_send_failed requestId=$requestId conv=${group.conversationId} reason=$reason"
                        )
                  }

  /** 拉取落库后的 `ask_answer` 行入口（先答先得；全题答完自动送回）。 */
  def onGroupMessages(conversationId: String, msgs: List[MessageSummary]): IO[Unit] =
    val parsed = msgs
      .filter(m => m.kind == "ask_answer" && m.senderBot.isEmpty)
      .flatMap(m =>
        GroupAskBridge.parseAnswerBody(Option(m.body).getOrElse("")).map { case (rid, qid, ans) =>
          (rid, qid, ans, m)
        }
      )
      .sortBy { case (_, _, _, m) => (m.createdAt, m.id) }
    if parsed.isEmpty then IO.unit
    else
      historyStore.personNames(parsed.map(_._4.senderId).distinct).flatMap { names =>
        parsed.traverse_ { case (requestId, questionId, answer, m) =>
          val senderName = names.get(m.senderId).map(_.trim).filter(_.nonEmpty).getOrElse(m.senderId)
          pendingRef
            .modify { pendings =>
              pendings.get(requestId) match
                case Some(p) if p.conversationId == conversationId && p.questions.exists(_.qid == questionId) =>
                  val prev = p.answers.get(questionId)
                  val incoming =
                    GroupAskAnswer(questionId, answer, m.senderId, senderName, m.createdAt, m.id)
                  val earlier =
                    prev.forall(old => (incoming.createdAtMs, incoming.messageId) < (old.createdAtMs, old.messageId))
                  val updated =
                    if earlier then p.copy(answers = p.answers + (questionId -> incoming)) else p
                  val completed = updated.questions.forall(q => updated.answers.contains(q.qid))
                  if completed then (pendings - requestId, Some((updated, true)))
                  else if earlier then (pendings + (requestId -> updated), Some((updated, false)))
                  else (pendings, None)
                case _ => (pendings, None)
            }
            .flatMap {
              case None => IO.unit
              case Some((entry, true)) =>
                logger.info(
                  s"group_ask_answers_complete requestId=$requestId conv=$conversationId questions=${entry.questions.size}"
                ) *> forwardAndAnnounce(entry, "answered")
              case Some((entry, false)) =>
                logger.info(
                  s"group_ask_answer_recorded requestId=$requestId questionId=$questionId conv=$conversationId by=$senderName"
                )
            }
        }
      }

  /**
   * 手动重试/通知：前端帧 `groupAskEarlySend {conversationId, requestId}` 的引擎入口。
   * 无待答卡 ⇒ `no_pending`；一题未答 ⇒ `no_answers`；否则移除待答并回灌已答子集
   * （reason=`early`），广播结果帧与 `groupAskClosed`。
   */
  def earlySend(conversationId: String, requestId: String): IO[Unit] =
    pendingRef
      .modify { pendings =>
        pendings.get(requestId).filter(_.conversationId == conversationId) match
          case None => (pendings, Left("no_pending"))
          case Some(p) if p.answers.isEmpty => (pendings, Left("no_answers"))
          case Some(p) => (pendings - requestId, Right(p))
      }
      .flatMap {
        case Left(reason) =>
          logger.info(
            s"group_ask_early_send_rejected requestId=$requestId conv=$conversationId reason=$reason"
          ) *> broadcast(
            GroupAskBridge.earlySendResultFrame(conversationId, requestId, ok = false, Some(reason))
          )
        case Right(entry) =>
          broadcast(GroupAskBridge.earlySendResultFrame(conversationId, requestId, ok = true, None)) *>
            forwardAndAnnounce(entry, "early")
      }

  /** hub 关卡帧（`askUserClosed`：作答完成/所有者取消/清理等）⇒ 撤销待答并广播群卡失效。 */
  def onAskUserClosed(sessionId: String, event: Json): IO[Unit] =
    val c = event.hcursor
    val rid = c.downField("requestId").as[String].toOption.map(_.trim).filter(_.nonEmpty)
    val reason = c.downField("reason").as[String].toOption.map(_.trim).filter(_.nonEmpty).getOrElse("closed")
    rid match
      case None => IO.unit
      case Some(requestId) =>
        pendingRef
          .modify { pendings =>
            pendings.get(requestId) match
              case Some(p) if sessionId.isEmpty || p.rootSessionId == sessionId =>
                (pendings - requestId, Some(p))
              case _ => (pendings, None)
          }
          .flatMap {
            case None => IO.unit
            case Some(p) =>
              logger.info(
                s"group_ask_closed requestId=$requestId conv=${p.conversationId} reason=$reason"
              ) *>
                broadcast(GroupAskBridge.closedFrame(p.conversationId, requestId, reason))
          }

  /** turn 中断（`interrupted` 事件）⇒ 该会话的全部待答群卡置失效。 */
  def onTurnInterrupted(sessionId: String): IO[Unit] =
    pendingRef
      .modify { pendings =>
        val (hit, rest) = pendings.partition { case (_, p) => p.rootSessionId == sessionId }
        (rest, hit.values.toList)
      }
      .flatMap { entries =>
        entries.traverse_(p =>
          logger.info(
            s"group_ask_closed requestId=${p.requestId} conv=${p.conversationId} reason=interrupted"
          ) *>
            broadcast(GroupAskBridge.closedFrame(p.conversationId, p.requestId, "interrupted"))
        )
      }

  private def forwardAndAnnounce(entry: PendingGroupAsk, reason: String): IO[Unit] =
    forwardAnswer(entry.requestId, entry.rootSessionId, GroupAskBridge.answerPayload(entry))
      .handleErrorWith(e => logger.warn(s"group_ask_forward_failed requestId=${entry.requestId}: ${e.getMessage}")) *>
      logger.info(
        s"group_ask_forwarded requestId=${entry.requestId} conv=${entry.conversationId} reason=$reason answered=${entry.answers.size}/${entry.questions.size}"
      ) *>
      broadcast(GroupAskBridge.closedFrame(entry.conversationId, entry.requestId, reason))

end GroupAskBridge
