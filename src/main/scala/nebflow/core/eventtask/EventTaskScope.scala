package nebflow.core.eventtask

import cats.effect.IO
import nebflow.core.tools.ToolContext
import nebflow.core.{BotRecord, BotStore, BotTaskIsolation}

/**
 * Bot scope resolution shared by the agent tools (Schedule / EventTask).
 *
 * Isolation contract (#5168): an agent may only list/read/edit/cancel/pause/resume event
 * tasks owned by the bot it is acting for. Ownership is derived from the engine-side
 * `ToolContext.botId` first, then from the session record (`SessionMeta.botId` / Bot roster
 * session id / `bot-sess-` prefix). Root, legacy and unattributed sessions belong to the
 * platform default bot (`bot-default`) — exactly one bot scope per session, never "all".
 */
object EventTaskScope:

  /** Bot roster read; failures degrade to an empty roster (all sessions/tasks fall to the default bot). */
  def loadBots: IO[List[BotRecord]] = BotStore.default.list.handleError(_ => Nil)

  def requesterBotIdForTool(ctx: ToolContext): IO[String] =
    BotTaskIsolation.normalizeBotId(ctx.botId) match
      case Some(b) => IO.pure(b)
      case None =>
        loadBots.flatMap { bots =>
          ctx.sessionId.map(_.trim).filter(_.nonEmpty) match
            case None => IO.pure(BotTaskIsolation.DefaultBotId)
            case Some(sid) =>
              val metaIO: IO[Option[String]] = ctx.sharedResources match
                case None => IO.pure(None)
                case Some(sr) =>
                  // IO.defer keeps a missing/unwired sessionStore (test harness `???`) a recoverable error.
                  IO.defer(sr.sessionStore.getSessionMeta(sid))
                    .handleError(_ => None)
                    .map(_.flatMap(_.botId))
              metaIO.map(metaBotId => BotTaskIsolation.sessionOwnerBotId(sid, metaBotId, bots))
        }

  def ownerOf(task: EventTask, bots: List[BotRecord]): String =
    BotTaskIsolation.taskOwnerBotId(task, bots)

  def isOwnedBy(task: EventTask, requesterBotId: String, bots: List[BotRecord]): Boolean =
    BotTaskIsolation.isOwnedBy(task, requesterBotId, bots)
