package nebflow.core

/**
 * Pure bot-scoped task filtering and attribution helpers for scheduled/event tasks.
 * Legacy tasks without an explicit `botId` and without a matching custom bot session
 * default to `bot-default`.
 */
object BotTaskIsolation:

  val DefaultBotId: String = "bot-default"

  def effectiveSessionId(bot: BotRecord): String =
    val trimmed = bot.sessionId.trim
    if trimmed.nonEmpty then trimmed else s"bot-sess-${bot.id}"

  def normalizeBotId(botId: Option[String]): Option[String] =
    botId.map(_.trim).filter(_.nonEmpty)

  /** Bot id encoded in the conventional bot session prefixes (`bot-sess-<id>` / `bot:<id>`). */
  def botIdFromSessionPrefix(sessionId: String): Option[String] =
    val clean = sessionId.trim
    if clean.startsWith("bot-sess-") then Some(clean.stripPrefix("bot-sess-")).filter(_.nonEmpty)
    else if clean.startsWith("bot:") then Some(clean.stripPrefix("bot:")).filter(_.nonEmpty)
    else None

  /** Bot that owns a session id, derived from the Bot roster (effective session id). */
  def sessionBotId(sessionId: String, bots: List[BotRecord]): Option[String] =
    val cleanSid = sessionId.trim
    if cleanSid.isEmpty then None
    else
      bots
        .find(b => effectiveSessionId(b) == cleanSid)
        .map(_.id)
        .orElse(botIdFromSessionPrefix(cleanSid))

  def resolveBotId(
    explicitBotId: Option[String],
    sessionId: String,
    bots: List[BotRecord]
  ): Option[String] =
    normalizeBotId(explicitBotId).orElse(sessionBotId(sessionId, bots))

  /**
   * Owner bot of a session (single attribution rule for task scope):
   * explicit SessionMeta.botId > Bot roster session id > `bot-sess-` / `bot:` prefix >
   * platform default bot `bot-default` (root / legacy / unattributed sessions).
   * Never returns None so every session belongs to exactly one bot scope.
   */
  def sessionOwnerBotId(
    sessionId: String,
    sessionMetaBotId: Option[String],
    bots: List[BotRecord]
  ): String =
    normalizeBotId(sessionMetaBotId)
      .orElse(sessionBotId(sessionId, bots))
      .getOrElse(DefaultBotId)

  /**
   * Owner bot of an event/scheduled task:
   * explicit task.botId > Bot roster session id of targetSessionId > session prefix >
   * platform default bot `bot-default` (legacy tasks without botId stay with the default bot).
   */
  def taskOwnerBotId(
    taskBotId: Option[String],
    taskSessionId: String,
    bots: List[BotRecord]
  ): String =
    normalizeBotId(taskBotId)
      .orElse(sessionBotId(taskSessionId, bots))
      .getOrElse(DefaultBotId)

  def taskOwnerBotId(task: nebflow.core.eventtask.EventTask, bots: List[BotRecord]): String =
    taskOwnerBotId(task.botId, task.targetSessionId, bots)

  /**
   * Owner bot of a unified-ledger TaskEntry (due-reminder routing):
   * explicit task.ownerBotId > unique bot whose projectIds contains task.project >
   * platform default bot `bot-default`.
   */
  def taskLedgerOwnerBotId(
    ownerBotId: Option[String],
    project: Option[String],
    bots: List[BotRecord]
  ): String =
    normalizeBotId(ownerBotId)
      .orElse {
        project.map(_.trim).filter(_.nonEmpty).flatMap { tag =>
          val matches = bots.filter(_.projectIds.exists(_.trim == tag))
          if matches.size == 1 then Some(matches.head.id) else None
        }
      }
      .getOrElse(DefaultBotId)

  /** Effective session id of a bot in the roster (None when unknown / blank). */
  def botSessionId(botId: String, bots: List[BotRecord]): Option[String] =
    bots.find(_.id == botId).map(effectiveSessionId).map(_.trim).filter(_.nonEmpty)

  /** Scope gate shared by tools and WS handlers: task belongs to requester's bot scope. */
  def isOwnedBy(
    task: nebflow.core.eventtask.EventTask,
    requesterBotId: String,
    bots: List[BotRecord]
  ): Boolean =
    taskOwnerBotId(task, bots) == normalizeBotId(Some(requesterBotId)).getOrElse(DefaultBotId)

  def matchesScope(
    taskBotId: Option[String],
    taskSessionId: String,
    filterBotId: Option[String],
    filterSessionId: Option[String],
    bots: List[BotRecord]
  ): Boolean =
    val cleanFilterBot = filterBotId.map(_.trim).filter(_.nonEmpty)
    val cleanFilterSid = filterSessionId.map(_.trim).filter(_.nonEmpty)
    if cleanFilterBot.isEmpty && cleanFilterSid.isEmpty then true
    else
      val targetBotId = cleanFilterBot.orElse {
        cleanFilterSid.flatMap(sid => bots.find(b => effectiveSessionId(b) == sid).map(_.id))
      }
      val taskCleanSid = taskSessionId.trim
      val effectiveTaskBotId = taskBotId.map(_.trim).filter(_.nonEmpty).orElse {
        if taskCleanSid.isEmpty then None
        else bots.find(b => effectiveSessionId(b) == taskCleanSid).map(_.id)
      }
      targetBotId match
        case Some(reqBid) =>
          effectiveTaskBotId match
            case Some(taskBid) => taskBid == reqBid
            case None =>
              reqBid == DefaultBotId || cleanFilterSid.contains(taskCleanSid)
        case None =>
          cleanFilterSid.contains(taskCleanSid)
