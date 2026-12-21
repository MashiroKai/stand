package nebflow.core.tools

import cats.effect.IO
import io.circe.parser.parse
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.ask.{AskGatewayServices, AskSessions}
import nebflow.core.device.RemoteBotDeliver
import nebflow.core.{BotRecord, BotStore, HandoffToBotPort, SessionStorePort}
import nebflow.shared.{SessionScope, UiMessage}

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Phase 3: Unified Bot handoff implementation for Temp, Canvas Ask, and Bot sessions.
 * Model-visible entry = `SendMessage(to="bot:<id|name>")`; the old `HandoffToBot`
 * tool shell is retired and this object is internal (not a Tool, not registered).
 * Resolves a target Bot (explicit ID/name, or Canvas Ask 1-to-1 project binding),
 * delivers the task to the target Bot's session via HandoffToBotPort, and emits
 * a structured receipt payload (`___HANDOFF_RECEIPT_JSON___...`) for frontend rendering.
 */
object BotHandoff:
  val Name = "HandoffToBot"
  val ReceiptSentinel = "___HANDOFF_RECEIPT_JSON___"

  private[nebflow] def renderHandoffEnvelope(req: HandoffToBotPort.Request): (String, JsonObject) =
    val replyTo = req.replyTo.trim
    val refsLine =
      if req.contextRefs.isEmpty then ""
      else s"\n· 上下文引用：${req.contextRefs.map(_.noSpaces).mkString(", ")}"
    val replyLine =
      if replyTo.isEmpty then ""
      else s"""\n回报地址：Mail(address="$replyTo")"""
    val sourceBot = req.sourceBotName.trim
    val sourceDevice = req.sourceDeviceName.trim
    val sourceAddress = if sourceBot.isEmpty then "" else s"bot:$sourceBot@$sourceDevice"
    val sourceLine =
      if sourceAddress.isEmpty then ""
      else s"\n发件方地址：$sourceAddress"
    val rendered =
      s"来自会话转交（${req.sourceSessionId}）\n\n【任务】${req.taskTitle}\n· 详情：${req.taskDetail}$refsLine$replyLine$sourceLine"
    val metadata = JsonObject(
      "sourceSessionId" -> req.sourceSessionId.asJson,
      "replyTo" -> replyTo.asJson,
      "targetBotId" -> req.targetBotId.asJson,
      "targetBotName" -> req.targetBotName.asJson,
      "taskTitle" -> req.taskTitle.asJson,
      "taskDetail" -> req.taskDetail.asJson,
      "contextRefs" -> Json.fromValues(req.contextRefs).asJson,
      "sourceBotName" -> sourceBot.asJson,
      "sourceDeviceName" -> sourceDevice.asJson,
      "sourceAddress" -> sourceAddress.asJson
    )
    (rendered, metadata)

  /**
   * 发件会话所属 Bot 显示名（信封「发件方地址」行）：
   * session meta.botId → BotStore.findBySessionId → Canvas/Ask 绑定单 Bot → 默认 Bot
   * （仍取不到回落主 Bot 名 `Nebula`——第 3 条作者裁定：对端看到地址即可回投）。
   */
  private[nebflow] def resolveSenderBotName(ctx: ToolContext, botStore: BotStore): IO[String] =
    resolveSenderBotNameParts(ctx.sessionId, ctx.sessionStore, botStore)

  private def resolveSenderBotNameParts(
    sessionId: Option[String],
    sessionStore: Option[SessionStorePort],
    botStore: BotStore
  ): IO[String] =
    val sid = sessionId.map(_.trim).filter(_.nonEmpty)

    def fromMeta: IO[Option[BotRecord]] =
      (sid, sessionStore) match
        case (Some(s), Some(store)) =>
          store
            .getSessionMeta(s)
            .map(_.flatMap(_.botId).map(_.trim).filter(_.nonEmpty))
            .handleError(_ => None)
            .flatMap {
              case Some(bid) => botStore.get(bid).handleError(_ => None)
              case None => IO.pure(None)
            }
        case _ => IO.pure(None)

    def fromSession: IO[Option[BotRecord]] =
      sid match
        case Some(s) => botStore.findBySessionId(s).handleError(_ => None)
        case None => IO.pure(None)

    def fromAsk: IO[Option[BotRecord]] =
      sid match
        case Some(s) if AskSessions.isAskSession(s) => resolveAskBoundBot(s, botStore)
        case _ => IO.pure(None)

    def defaultName: IO[String] =
      botStore.defaultBot
        .handleError(_ => None)
        .map(_.map(_.name.trim).filter(_.nonEmpty).getOrElse(nebflow.actor.MainBotIdentity.Name))

    def pick(io: IO[Option[BotRecord]]): IO[Option[String]] =
      io.map(_.map(_.name.trim).filter(_.nonEmpty))

    pick(fromMeta)
      .flatMap {
        case Some(n) => IO.pure(n)
        case None =>
          pick(fromSession).flatMap {
            case Some(n) => IO.pure(n)
            case None =>
              pick(fromAsk).flatMap {
                case Some(n) => IO.pure(n)
                case None => defaultName
              }
          }
      }

  private def resolveAskBoundBot(sid: String, botStore: BotStore): IO[Option[BotRecord]] =
    AskGatewayServices.instance match
      case Some(svc) =>
        svc.registry
          .byId(sid)
          .flatMap {
            case Some(binding) =>
              AskSessions
                .resolveProjectBotsForFile(binding.file, botStore = botStore)
                .map(r => if r.boundBots.size == 1 then Some(r.boundBots.head) else None)
            case None => IO.pure(None)
          }
          .handleError(_ => None)
      case None => IO.pure(None)

  private[tools] def isAuthorizedSession(ctx: ToolContext): Boolean =
    ctx.isMainBot ||
      AskSessions.isAskSession(ctx.sessionId) ||
      ctx.sessionId.exists(SessionScope.isMainSession)

  private def encodeBotCandidate(b: BotRecord): Json =
    Json.obj(
      "id" -> b.id.asJson,
      "name" -> b.name.asJson,
      "sessionId" -> b.sessionId.asJson,
      "intro" -> b.intro.asJson,
      "avatar" -> b.avatar.asJson,
      "avatarUrl" -> b.avatarUrl.asJson,
      "isDefault" -> b.isDefault.asJson,
      "projectIds" -> b.projectIds.asJson
    )

  def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    if !isAuthorizedSession(ctx) then
      IO.pure(
        Left(
          ToolError(
            "HandoffToBot is only available in Bot, Temp, and Canvas Ask sessions. (HANDOFF_TO_BOT_FORBIDDEN)"
          )
        )
      )
    else
      val targetBotId = input("targetBotId").flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
      val targetBotName = input("targetBotName").flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
      val taskTitle = input("taskTitle").flatMap(_.asString).map(_.trim).getOrElse("")
      val taskDetail = input("taskDetail").flatMap(_.asString).map(_.trim).getOrElse("")
      val contextRefs = input("contextRefs").flatMap(_.asArray).getOrElse(Vector.empty).toList
      executeHandoff(targetBotId, targetBotName, taskTitle, taskDetail, contextRefs, ctx)

  private[tools] def executeHandoffByQuery(
    query: String,
    taskTitle: String,
    taskDetail: String,
    contextRefs: List[Json],
    ctx: ToolContext,
    botStoreOverride: Option[BotStore] = None
  ): IO[Either[ToolError, String]] =
    val clean = query.trim
    if clean.isEmpty then
      IO.pure(Left(ToolError("SendMessage: bot target after `bot:` must be non-empty. (TARGET_BOT_NOT_FOUND)")))
    else
      val botStore = botStoreOverride.getOrElse(BotStore.default)
      botStore.list.handleError(_ => Nil).flatMap { bots =>
        resolveTargetBotForQuery(clean, bots) match
          case Left(err) => IO.pure(Left(err))
          case Right(Right(bot)) =>
            executeHandoff(Some(bot.id), None, taskTitle, taskDetail, contextRefs, ctx, Some(botStore))
          case Right(Left(_)) =>
            // 多命中：沿用 selection_required 候选点选（executeHandoff 的既有分支）。
            executeHandoff(None, Some(clean), taskTitle, taskDetail, contextRefs, ctx, Some(botStore))
      }

  /**
   * 目标 Bot 查询串解析唯一实现点（本机 SendMessage 与跨设备对端收件共用）：
   * id/sessionId 精确 → 显示名精确（唯一）→ 显示名包含（唯一）；多命中回候选集。
   */
  private[nebflow] def resolveTargetBotForQuery(
    query: String,
    bots: List[BotRecord]
  ): Either[ToolError, Either[List[BotRecord], BotRecord]] =
    val clean = query.trim
    if clean.isEmpty then
      Left(ToolError("SendMessage: bot target after `bot:` must be non-empty. (TARGET_BOT_NOT_FOUND)"))
    else
      bots.find(b => b.id == clean || b.sessionId == clean) match
        case Some(bot) => Right(Right(bot))
        case None =>
          val lower = clean.toLowerCase
          val exact = bots.filter(_.name.toLowerCase == lower)
          if exact.size == 1 then Right(Right(exact.head))
          else if exact.size > 1 then Right(Left(exact))
          else
            val partial = bots.filter(_.name.toLowerCase.contains(lower))
            if partial.size == 1 then Right(Right(partial.head))
            else if partial.size > 1 then Right(Left(partial))
            else Left(ToolError(s"HandoffToBot: target Bot '$clean' not found. (TARGET_BOT_NOT_FOUND)"))

  private[tools] def executeHandoff(
    targetBotId: Option[String],
    targetBotName: Option[String],
    taskTitle: String,
    taskDetail: String,
    contextRefs: List[Json],
    ctx: ToolContext,
    botStoreOverride: Option[BotStore] = None,
    projectBotsOverride: Option[IO[AskSessions.ProjectBotResolution]] = None
  ): IO[Either[ToolError, String]] =
    if taskTitle.isEmpty then
      IO.pure(Left(ToolError("HandoffToBot: 'taskTitle' must be non-empty. (INVALID_TASK_TITLE)")))
    else if taskDetail.isEmpty then
      IO.pure(Left(ToolError("HandoffToBot: 'taskDetail' must be non-empty. (INVALID_TASK_DETAIL)")))
    else
      val botStore = botStoreOverride.getOrElse(BotStore.default)
      for
        bots <- botStore.list.handleError(_ => Nil)
        resolution <- resolveTargetBot(
          targetBotId,
          targetBotName,
          bots,
          ctx,
          botStore,
          projectBotsOverride
        )
        res <- resolution match
          case Left(err) => IO.pure(Left(err))
          case Right(Left(candidates)) =>
            val handoffId = s"handoff-${UUID.randomUUID().toString.replace("-", "").take(12)}"
            val payload = Json.obj(
              "status" -> "selection_required".asJson,
              "handoffId" -> handoffId.asJson,
              "message" -> "Multiple or zero Bots matched; please ask the user to select a target Bot.".asJson,
              "taskTitle" -> taskTitle.asJson,
              "taskDetail" -> taskDetail.asJson,
              "contextRefs" -> contextRefs.asJson,
              "availableBots" -> candidates.map(encodeBotCandidate).asJson
            )
            // 候选点选面同样走 `handoffReceipt` 帧（转交通道统一批 2026-12-12）：
            // 面板状态行据此渲染候选 Bot 点选（点选仍走既有 /handoff/select 幂等腿），
            // 不再是 ask 专属的第三条回执帧。
            val pushWs = ctx.wsSend match
              case Some(send) =>
                send(
                  Json.obj(
                    "type" -> "handoffReceipt".asJson,
                    "sessionId" -> ctx.sessionId.getOrElse("").asJson,
                    "receipt" -> payload
                  )
                ).handleError(_ => ())
              case None => IO.unit
            pushWs.as(Right(payload.spaces2))
          case Right(Right(bot)) =>
            val requestIo =
              for
                sourceBotName <- resolveSenderBotName(ctx, botStore).handleError(_ =>
                  nebflow.actor.MainBotIdentity.Name
                )
                sourceDeviceName <- RemoteBotDeliver.resolveLocalDeviceName(ctx.sharedResources)
              yield HandoffToBotPort.Request(
                sourceSessionId = ctx.sessionId.getOrElse(""),
                targetBotId = bot.id,
                targetBotName = bot.name,
                targetSessionId = bot.sessionId,
                taskTitle = taskTitle,
                taskDetail = taskDetail,
                contextRefs = contextRefs,
                sourceBotName = sourceBotName,
                sourceDeviceName = sourceDeviceName
              )
            requestIo.flatMap(req =>
              HandoffToBotPort.deliver(req).flatMap {
                case Left(err) => IO.pure(Left(err))
                case Right(_) =>
                  val now = System.currentTimeMillis()
                  val receiptObj = Json.obj(
                    "targetKind" -> "bot".asJson,
                    "targetId" -> bot.id.asJson,
                    "targetName" -> bot.name.asJson,
                    "targetSessionId" -> bot.sessionId.asJson,
                    "botId" -> bot.id.asJson,
                    "botName" -> bot.name.asJson,
                    "botSessionId" -> bot.sessionId.asJson,
                    "replyTo" -> ctx.sessionId.getOrElse("").asJson,
                    "avatar" -> bot.avatar.asJson,
                    "avatarUrl" -> bot.avatarUrl.asJson,
                    "taskTitle" -> taskTitle.asJson,
                    "taskDetail" -> taskDetail.asJson,
                    "contextRefs" -> contextRefs.asJson,
                    "deliveredAt" -> now.asJson
                  )
                  val pushWs = ctx.wsSend match
                    case Some(send) =>
                      send(
                        Json.obj(
                          "type" -> "handoffReceipt".asJson,
                          "sessionId" -> ctx.sessionId.getOrElse("").asJson,
                          "receipt" -> receiptObj
                        )
                      ).handleError(_ => ())
                    case None => IO.unit
                  val outPayload = Json.obj(
                    "status" -> "delivered".asJson,
                    "handoffReceipt" -> receiptObj
                  )
                  pushWs.as(Right(ReceiptSentinel + outPayload.noSpaces))
              }
            )
      yield res

  private def resolveTargetBot(
    targetBotId: Option[String],
    targetBotName: Option[String],
    bots: List[BotRecord],
    ctx: ToolContext,
    botStore: BotStore,
    projectBotsOverride: Option[IO[AskSessions.ProjectBotResolution]]
  ): IO[Either[ToolError, Either[List[BotRecord], BotRecord]]] =
    (targetBotId, targetBotName) match
      case (Some(tid), _) =>
        bots.find(b => b.id == tid || b.sessionId == tid) match
          case Some(bot) => IO.pure(Right(Right(bot)))
          case None =>
            IO.pure(Left(ToolError(s"HandoffToBot: target Bot '$tid' not found. (TARGET_BOT_NOT_FOUND)")))
      case (None, Some(tname)) =>
        val lower = tname.toLowerCase
        val exact = bots.filter(_.name.toLowerCase == lower)
        if exact.size == 1 then IO.pure(Right(Right(exact.head)))
        else if exact.size > 1 then IO.pure(Right(Left(exact)))
        else
          val partial = bots.filter(_.name.toLowerCase.contains(lower))
          if partial.size == 1 then IO.pure(Right(Right(partial.head)))
          else if partial.size > 1 then IO.pure(Right(Left(partial)))
          else IO.pure(Left(ToolError(s"HandoffToBot: target Bot '$tname' not found. (TARGET_BOT_NOT_FOUND)")))
      case (None, None) =>
        val askSid = ctx.sessionId.filter(AskSessions.isAskSession)
        val projectBotsIo: IO[List[BotRecord]] = projectBotsOverride match
          case Some(ov) => ov.map(_.boundBots)
          case None =>
            askSid match
              case Some(sid) =>
                AskGatewayServices.instance match
                  case Some(svc) =>
                    svc.registry.byId(sid).flatMap {
                      case Some(binding) =>
                        AskSessions.resolveProjectBotsForFile(binding.file, botStore = botStore).map(_.boundBots)
                      case None => IO.pure(Nil)
                    }
                  case None => IO.pure(Nil)
              case None => IO.pure(Nil)
        projectBotsIo.map { bound =>
          if bound.size == 1 then Right(Right(bound.head))
          else
            val candidates = if bound.nonEmpty then bound else bots
            Right(Left(candidates))
        }

  enum SelectionOutcome:

    case Delivered(
      handoffId: String,
      selectedBotId: String,
      selectedBotName: String,
      deliveredAt: Long,
      receipt: Json
    )

    case AlreadyConsumed(
      handoffId: String,
      selectedBotId: Option[String],
      selectedBotName: Option[String],
      deliveredAt: Option[Long]
    )
    case NotFound(message: String)
    case Failed(message: String)

  private enum SelectionState:
    case InFlight
    case Consumed(botId: String, botName: String, deliveredAt: Long)

  private val selectionStates = new ConcurrentHashMap[String, SelectionState]()

  private def selectionKey(sessionId: String, handoffId: String): String =
    s"$sessionId:${handoffId.trim}"

  private def isMatchingSelectionTool(t: UiMessage.Tool, handoffId: String): Boolean =
    if !t.content.contains("\"selection_required\"") then false
    else
      parse(t.content).toOption.exists { json =>
        val cur = json.hcursor
        val statusOk = cur.downField("status").as[String].toOption.contains("selection_required")
        if !statusOk then false
        else if handoffId.trim.nonEmpty then cur.downField("handoffId").as[String].toOption.contains(handoffId.trim)
        else !cur.downField("consumed").as[Boolean].getOrElse(false)
      }

  def confirmSelection(
    sessionId: String,
    handoffId: String,
    targetBotId: String,
    taskTitle: String,
    taskDetail: String,
    contextRefs: List[Json],
    sessionStore: SessionStorePort,
    botStore: BotStore = BotStore.default,
    deliverOverride: Option[HandoffToBotPort.Request => IO[Either[ToolError, String]]] = None
  ): IO[SelectionOutcome] =
    val cleanHandoffId = handoffId.trim
    val cleanSessionId = sessionId.trim
    val cleanBotId = targetBotId.trim
    if cleanSessionId.isEmpty || cleanBotId.isEmpty then
      IO.pure(SelectionOutcome.Failed("sessionId and targetBotId are required."))
    else
      val keyOpt = if cleanHandoffId.nonEmpty then Some(selectionKey(cleanSessionId, cleanHandoffId)) else None
      val lockConflict: Option[SelectionOutcome.AlreadyConsumed] = keyOpt.flatMap { k =>
        Option(selectionStates.putIfAbsent(k, SelectionState.InFlight)).map {
          case SelectionState.Consumed(bId, bName, at) =>
            SelectionOutcome.AlreadyConsumed(cleanHandoffId, Some(bId), Some(bName), Some(at))
          case SelectionState.InFlight =>
            SelectionOutcome.AlreadyConsumed(cleanHandoffId, None, None, None)
        }
      }
      lockConflict match
        case Some(already) => IO.pure(already)
        case None =>
          def releaseInFlight(): Unit =
            keyOpt.foreach(k => selectionStates.remove(k, SelectionState.InFlight))

          val run: IO[SelectionOutcome] =
            for
              msgs <- sessionStore.getUiMessages(cleanSessionId, 0, 0).map(_._1).handleError(_ => Nil)
              matchedJson = msgs.reverseIterator.collectFirst {
                case t: UiMessage.Tool if isMatchingSelectionTool(t, cleanHandoffId) =>
                  parse(t.content).toOption
              }.flatten
              alreadyPersisted = matchedJson.flatMap { json =>
                val cur = json.hcursor
                if cur.downField("consumed").as[Boolean].getOrElse(false) then
                  val bId = cur.downField("selectedBotId").as[String].toOption
                  val bName = cur.downField("selectedBotName").as[String].toOption
                  val at = cur.downField("deliveredAt").as[Long].toOption
                  keyOpt.foreach { k =>
                    selectionStates.put(
                      k,
                      SelectionState.Consumed(bId.getOrElse(""), bName.getOrElse(""), at.getOrElse(0L))
                    )
                  }
                  Some(SelectionOutcome.AlreadyConsumed(cleanHandoffId, bId, bName, at))
                else None
              }
              outcome <- alreadyPersisted match
                case Some(already) => IO.pure(already)
                case None =>
                  botStore.list.handleError(_ => Nil).flatMap { bots =>
                    bots.find(b => b.id == cleanBotId || b.sessionId == cleanBotId) match
                      case None =>
                        releaseInFlight()
                        IO.pure(SelectionOutcome.NotFound(s"Target Bot '$cleanBotId' not found."))
                      case Some(bot) =>
                        val storedTitle =
                          matchedJson.flatMap(_.hcursor.downField("taskTitle").as[String].toOption).filter(_.nonEmpty)
                        val storedDetail =
                          matchedJson.flatMap(_.hcursor.downField("taskDetail").as[String].toOption).filter(_.nonEmpty)
                        val storedRefs =
                          matchedJson.flatMap(_.hcursor.downField("contextRefs").as[List[Json]].toOption)
                        val rawTitle = storedTitle.getOrElse(taskTitle.trim)
                        val effTitle = if rawTitle.nonEmpty then rawTitle else "转交任务"
                        val effDetail =
                          storedDetail.getOrElse(if taskDetail.trim.nonEmpty then taskDetail.trim else effTitle)
                        val effRefs = storedRefs.getOrElse(contextRefs)
                        resolveSenderBotNameParts(Some(cleanSessionId), Some(sessionStore), botStore)
                          .handleError(_ => nebflow.actor.MainBotIdentity.Name)
                          .map(sourceBotName =>
                            HandoffToBotPort.Request(
                              sourceSessionId = cleanSessionId,
                              targetBotId = bot.id,
                              targetBotName = bot.name,
                              targetSessionId = bot.sessionId,
                              taskTitle = effTitle,
                              taskDetail = effDetail,
                              contextRefs = effRefs,
                              sourceBotName = sourceBotName,
                              sourceDeviceName = RemoteBotDeliver.localDeviceName
                            )
                          )
                          .flatMap { req =>
                            val deliverFn = deliverOverride.getOrElse(HandoffToBotPort.deliver)
                            deliverFn(req).flatMap {
                              case Left(err) =>
                                releaseInFlight()
                                IO.pure(SelectionOutcome.Failed(err.message))
                              case Right(_) =>
                                val now = System.currentTimeMillis()
                                val receiptObj = Json.obj(
                                  "targetKind" -> "bot".asJson,
                                  "targetId" -> bot.id.asJson,
                                  "targetName" -> bot.name.asJson,
                                  "targetSessionId" -> bot.sessionId.asJson,
                                  "botId" -> bot.id.asJson,
                                  "botName" -> bot.name.asJson,
                                  "botSessionId" -> bot.sessionId.asJson,
                                  "replyTo" -> cleanSessionId.asJson,
                                  "avatar" -> bot.avatar.asJson,
                                  "avatarUrl" -> bot.avatarUrl.asJson,
                                  "taskTitle" -> effTitle.asJson,
                                  "taskDetail" -> effDetail.asJson,
                                  "contextRefs" -> effRefs.asJson,
                                  "deliveredAt" -> now.asJson
                                )
                                keyOpt.foreach { k =>
                                  selectionStates.put(k, SelectionState.Consumed(bot.id, bot.name, now))
                                }
                                val markConsumed = sessionStore
                                  .updateToolUiMessage(
                                    cleanSessionId,
                                    t => isMatchingSelectionTool(t, cleanHandoffId),
                                    t =>
                                      val updatedContent = parse(t.content).toOption
                                        .map { json =>
                                          json
                                            .deepMerge(
                                              Json.obj(
                                                "consumed" -> true.asJson,
                                                "selectedBotId" -> bot.id.asJson,
                                                "selectedBotName" -> bot.name.asJson,
                                                "deliveredAt" -> now.asJson
                                              )
                                            )
                                            .spaces2
                                        }
                                        .getOrElse(t.content)
                                      t.copy(content = updatedContent)
                                  )
                                  .handleError(_ => false)
                                val receiptPayload = Json.obj(
                                  "status" -> "delivered".asJson,
                                  "handoffReceipt" -> receiptObj
                                )
                                val appendReceipt = sessionStore
                                  .appendUiMessages(
                                    cleanSessionId,
                                    List(
                                      UiMessage.Tool(
                                        label = s"HandoffToBot(${bot.name})",
                                        summary = s"已转交 ${bot.name}",
                                        content = ReceiptSentinel + receiptPayload.noSpaces
                                      )
                                    )
                                  )
                                  .handleError(_ => ())
                                (markConsumed *> appendReceipt).as(
                                  SelectionOutcome.Delivered(cleanHandoffId, bot.id, bot.name, now, receiptObj)
                                )
                            }
                          }
                  }
            yield outcome
          run.handleErrorWith { err =>
            releaseInFlight()
            IO.pure(SelectionOutcome.Failed(Option(err.getMessage).getOrElse("Handoff selection failed")))
          }
end BotHandoff
