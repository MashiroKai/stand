package nebflow.core.eventtask

import cats.effect.IO
import cats.syntax.all.*
import nebflow.core.{BotRecord, BotTaskIsolation}
import nebflow.core.plugin.{PluginRegistry}
import nebflow.shared.NebflowLogger

/**
 * E5c 事件任务模板预置：Bot 绑定的插件列表变化时，读取每个插件的 `events` 声明，
 * 按 `(name, kind)` 幂等写入一条 Bot 作用域的事件触发任务。
 *
 * 口径：
 * - 任务名（幂等键）= `plugin-event:<plugin>:<eventId>`；标题/内容取 `taskTemplate`。
 * - 同一 Bot 作用域内再次预置时保留原任务 id / 水位 / 暂停态（只刷新模板文案与间隔）。
 * - 作者删除任务后不自动重建——本函数只在插件列表真的变化时被调用。
 */
object PluginEventTaskPreset:

  private val logger = NebflowLogger.forName("stand.eventtask.plugin-event.preset")

  def taskName(pluginName: String, eventId: String): String =
    s"plugin-event:${pluginName.trim}:${eventId.trim}"

  def taskFromDecl(
    bot: BotRecord,
    pluginName: String,
    decl: PluginRegistry.BotEventDecl,
    now: Long
  ): EventTask =
    val sessionId = BotTaskIsolation.effectiveSessionId(bot)
    val intervalMs = math.max(PluginRegistry.PluginEventDefaultMinIntervalSec, decl.minIntervalSec) * 1000L
    EventTask.create(
      title = decl.taskTitle,
      content = decl.taskContent,
      targetSessionId = sessionId,
      kind = EventTaskKind.Conditional,
      triggerSpec = EventTriggerSpec.Conditional(
        probeKind = ConditionalProbeKind.PluginEvent,
        probeParam = ConditionalProbeKind.pluginEventParam(pluginName, decl.id),
        intervalMs = intervalMs,
        nextCheckAt = now + intervalMs,
        repeat = None,
        conditionState = None
      ),
      source = EventTaskSource.System,
      name = Some(taskName(pluginName, decl.id)),
      now = now,
      botId = Some(bot.id)
    )

  /**
   * Preset all `events` declared by the bot's currently assigned plugins.
   * Idempotent per `(name, kind, owner bot)`; an existing row keeps its watermark / status.
   */
  def syncForBot(
    bot: BotRecord,
    store: EventTaskStore,
    bots: List[BotRecord] = Nil,
    now: Long = System.currentTimeMillis()
  ): IO[List[EventTask]] =
    val scopeBots = if bots.exists(_.id == bot.id) then bots else bot :: bots
    val pluginNames = bot.plugins.map(_.trim).filter(_.nonEmpty).distinct
    pluginNames
      .traverse { pluginName =>
        PluginRegistry.resolve(pluginName).map {
          case Left(err) =>
            logger.warnSync(s"plugin event preset skipped plugin '$pluginName' for bot '${bot.id}': $err")
            None
          case Right(p) if !p.trust.trusted =>
            logger.warnSync(s"plugin event preset skipped blocked plugin '$pluginName' for bot '${bot.id}'")
            None
          case Right(p) => Some(p)
        }
      }
      .map(_.flatten)
      .flatMap { plugins =>
        plugins.flatMap(p => p.botEvents.map(ev => p.name -> ev)).traverse { case (pluginName, decl) =>
          val name = taskName(pluginName, decl.id)
          val template = taskFromDecl(bot, pluginName, decl, now)
          store.listAll().flatMap { all =>
            val existing = all.find { t =>
              t.name.exists(_.trim == name) && t.kind == EventTaskKind.Conditional &&
              t.status != EventTaskStatus.Completed &&
              BotTaskIsolation.taskOwnerBotId(t, scopeBots) == bot.id
            }
            val candidate = existing match
              case None => template
              case Some(old) =>
                val oldSpec = old.triggerSpec match
                  case cc: EventTriggerSpec.Conditional => cc
                  case _ =>
                    EventTriggerSpec.Conditional(
                      ConditionalProbeKind.PluginEvent,
                      ConditionalProbeKind.pluginEventParam(pluginName, decl.id),
                      templateIntervalMs(template),
                      now + templateIntervalMs(template)
                    )
                val intervalMs = templateIntervalMs(template)
                val nextCheckAt =
                  if oldSpec.probeKind == ConditionalProbeKind.PluginEvent then oldSpec.nextCheckAt
                  else now + intervalMs
                old.copy(
                  title = template.title,
                  content = template.content,
                  targetSessionId = BotTaskIsolation.effectiveSessionId(bot),
                  kind = EventTaskKind.Conditional,
                  triggerSpec = oldSpec.copy(
                    probeKind = ConditionalProbeKind.PluginEvent,
                    probeParam = ConditionalProbeKind.pluginEventParam(pluginName, decl.id),
                    intervalMs = intervalMs,
                    nextCheckAt = nextCheckAt,
                    repeat = None
                  ),
                  source = EventTaskSource.System,
                  botId = Some(bot.id),
                  updatedAt = now
                )
            store.upsertByName(candidate, scopeBots).map(_._1)
          }
        }
      }
  end syncForBot

  private def templateIntervalMs(template: EventTask): Long =
    template.triggerSpec match
      case c: EventTriggerSpec.Conditional => c.intervalMs
      case _ => math.max(PluginRegistry.PluginEventDefaultMinIntervalSec, 60L) * 1000L

end PluginEventTaskPreset
