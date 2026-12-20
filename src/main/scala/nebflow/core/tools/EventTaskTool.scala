package nebflow.core.tools

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.eventtask.*

import java.time.Instant

/**
 * Internal EventTask operations. `EventTask` is no longer a registered / granted
 * tool: the model-visible entry is `Schedule` (ScheduleTool forwards its
 * list/cancel/create legs here). Plain helper object, not a Tool implementation.
 */
object EventTaskTool:

  private def parseTriggerAt(input: JsonObject, now: Long): Either[String, Long] =
    input("delaySeconds").flatMap(_.asNumber).flatMap(_.toLong) match
      case Some(sec) if sec >= 0 => Right(now + sec * 1000L)
      case Some(_) => Left("delaySeconds must be non-negative")
      case None =>
        input("triggerAt").flatMap(_.asString).map(_.trim).filter(_.nonEmpty) match
          case Some(s) =>
            s.toLongOption match
              case Some(ms) => Right(ms)
              case None =>
                scala.util
                  .Try(Instant.parse(s).toEpochMilli)
                  .toEither
                  .left
                  .flatMap { _ =>
                    // Schedule 工具面把 kind=task 创建转发到这里（EventTask 迁移批），
                    // 而面上参数描述仍承诺自然语言 triggerAt（"in 30 minutes" / "21:30" /
                    // "明天下午3点"）⇒ 严格 epoch/ISO 解析失败后必须回落 ScheduleTool 的
                    // 单源解析器，不许让转发丢掉既有能力（ScheduleInitiativeSpec 回归钉）。
                    ScheduleTool.parseTriggerAt(
                      Some(io.circe.Json.fromString(s)),
                      now,
                      java.time.ZoneId.systemDefault()
                    )
                  }
          case None =>
            input("triggerAt").flatMap(_.asNumber).flatMap(_.toLong) match
              case Some(ms) => Right(ms)
              case None => Right(now)

  private def resolveScope(ctx: ToolContext): IO[(String, List[nebflow.core.BotRecord])] =
    EventTaskScope.loadBots.flatMap(bots =>
      EventTaskScope.requesterBotIdForTool(ctx).map(requester => (requester, bots))
    )

  /** Find a task only when it belongs to the requester bot; foreign tasks look nonexistent. */
  private def ownedTask(
    store: EventTaskStore,
    id: String,
    requester: String,
    bots: List[nebflow.core.BotRecord]
  ): IO[Option[EventTask]] =
    store.findById(id).map(_.filter(t => EventTaskScope.isOwnedBy(t, requester, bots)))

  def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    ctx.sharedResources match
      case None => IO.pure(Left(ToolError("SharedResources unavailable")))
      case Some(sr) =>
        val store = sr.eventTaskStore
        val service = sr.eventTaskService
        val action = input("action").flatMap(_.asString).map(_.trim.toLowerCase).getOrElse("")
        action match
          case "list" =>
            resolveScope(ctx).flatMap { case (requester, bots) =>
              store.listAll().map { all =>
                val tasks = all.filter(t => EventTaskScope.isOwnedBy(t, requester, bots))
                if tasks.isEmpty then Right("No event tasks.")
                else
                  val lines = tasks.map { t =>
                    val nextStr = t.nextTriggerAt.map(ms => Instant.ofEpochMilli(ms).toString).getOrElse("-")
                    s"- [${t.id}] (${t.kind.wire} / ${t.status.wire}) ${t.title} · next=$nextStr · target=${t.targetSessionId}"
                  }
                  Right(lines.mkString("\n"))
              }
            }

          case "pause" =>
            input("id").flatMap(_.asString).map(_.trim).filter(_.nonEmpty) match
              case None => IO.pure(Left(ToolError("pause requires id")))
              case Some(id) =>
                resolveScope(ctx).flatMap { case (requester, bots) =>
                  ownedTask(store, id, requester, bots).flatMap {
                    case None => IO.pure(Left(ToolError(s"EventTask not found: $id")))
                    case Some(owned) =>
                      store.pause(id).flatMap {
                        case None => IO.pure(Left(ToolError(s"EventTask not found: $id")))
                        case Some(t) =>
                          service.traverse_(_.notifyTaskChange()) *>
                            IO.pure(Right(s"Paused event task ${t.id} (${t.title})"))
                      }
                  }
                }

          case "resume" =>
            input("id").flatMap(_.asString).map(_.trim).filter(_.nonEmpty) match
              case None => IO.pure(Left(ToolError("resume requires id")))
              case Some(id) =>
                resolveScope(ctx).flatMap { case (requester, bots) =>
                  ownedTask(store, id, requester, bots).flatMap {
                    case None => IO.pure(Left(ToolError(s"EventTask not found: $id")))
                    case Some(_) =>
                      store.resume(id).flatMap {
                        case None => IO.pure(Left(ToolError(s"EventTask not found: $id")))
                        case Some(t) =>
                          service.traverse_(_.notifyTaskChange()) *>
                            IO.pure(Right(s"Resumed event task ${t.id} (${t.title})"))
                      }
                  }
                }

          case "cancel" =>
            input("id").flatMap(_.asString).map(_.trim).filter(_.nonEmpty) match
              case None => IO.pure(Left(ToolError("cancel requires id")))
              case Some(id) =>
                resolveScope(ctx).flatMap { case (requester, bots) =>
                  ownedTask(store, id, requester, bots).flatMap {
                    case None => IO.pure(Left(ToolError(s"EventTask not found: $id")))
                    case Some(_) =>
                      store.cancel(id).flatMap {
                        case None => IO.pure(Left(ToolError(s"EventTask not found: $id")))
                        case Some(t) =>
                          service.traverse_(_.notifyTaskChange()) *>
                            IO.pure(Right(s"Cancelled event task ${t.id} (${t.title})"))
                      }
                  }
                }

          case "create" =>
            val now = System.currentTimeMillis()
            val kindStr = input("kind").flatMap(_.asString).getOrElse("scheduled")
            val content = input("content").flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
            val title = input("title")
              .flatMap(_.asString)
              .map(_.trim)
              .filter(_.nonEmpty)
              .orElse(input("name").flatMap(_.asString).map(_.trim).filter(_.nonEmpty))
              .orElse(content.map(c => c.linesIterator.nextOption().getOrElse("").take(48)))
              .getOrElse("")
            if content.isEmpty then IO.pure(Left(ToolError("create requires non-empty content")))
            else
              EventTaskKind.fromWire(kindStr) match
                case Left(err) => IO.pure(Left(ToolError(err)))
                case Right(kind) =>
                  val refPath = input("referencePath").flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
                  val validRepeats = Set("hourly", "daily", "weekly")
                  val repeat = input("repeat").flatMap(_.asString).map(_.trim.toLowerCase).filter(validRepeats.contains)
                  val cronOpt = input("cron").flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
                  val detail = input("detail").flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
                  val nameOpt = input("name").flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
                  val specOrErr: Either[String, EventTriggerSpec] = kind match
                    case EventTaskKind.Scheduled =>
                      cronOpt match
                        case Some(cronExpr) =>
                          CronExpression.parse(cronExpr).flatMap { parsed =>
                            parsed.nextFireAfter(now, java.time.ZoneId.systemDefault()) match
                              case Some(nextAt) =>
                                Right(EventTriggerSpec.Scheduled(nextAt, None, refPath, Some(parsed.raw)))
                              case None => Left(s"Cron expression has no future trigger time: $cronExpr")
                          }
                        case None =>
                          parseTriggerAt(input, now).flatMap { at =>
                            if at <= now then Left("triggerAt must be in the future")
                            else Right(EventTriggerSpec.Scheduled(at, repeat, refPath))
                          }
                    case EventTaskKind.Conditional =>
                      input("condition").flatMap(_.asString).map(_.trim).filter(_.nonEmpty) match
                        case None => Left("conditional event task requires condition")
                        case Some(cond) =>
                          val (pk, pp) = ConditionalProbeKind.detectFromCondition(cond)
                          val intervalMs = input("intervalSeconds")
                            .flatMap(_.asNumber)
                            .flatMap(_.toLong)
                            .map(_ * 1000L)
                            .getOrElse(60 * 1000L)
                          parseTriggerAt(input, now).map { at =>
                            EventTriggerSpec.Conditional(
                              pk,
                              pp,
                              math.max(60_000L, intervalMs),
                              at,
                              repeat,
                              None,
                              refPath,
                              edge = Some(true)
                            )
                          }
                    case EventTaskKind.Heartbeat =>
                      val intervalSec = input("intervalSeconds").flatMap(_.asNumber).flatMap(_.toLong).getOrElse(1800L)
                      if intervalSec <= 0 then Left("heartbeat intervalSeconds must be positive")
                      else
                        val intervalMs = intervalSec * 1000L
                        Right(EventTriggerSpec.Heartbeat(intervalMs, now + intervalMs, refPath))

                  specOrErr match
                    case Left(err) => IO.pure(Left(ToolError(err)))
                    case Right(spec) =>
                      ctx.sessionId match
                        case None => IO.pure(Left(ToolError("No session ID available")))
                        case Some(sid) =>
                          resolveScope(ctx).flatMap { case (requester, bots) =>
                            val task = EventTask.create(
                              title = if title.nonEmpty then title else "事件任务",
                              content = content.get,
                              targetSessionId = sid,
                              kind = kind,
                              triggerSpec = spec,
                              source = EventTaskSource.AgentTool,
                              detail = detail,
                              name = nameOpt,
                              now = now,
                              botId = Some(requester)
                            )
                            store.upsertByName(task, bots).flatMap { case (saved, replaced) =>
                              service.traverse_(_.notifyTaskChange()) *>
                                IO.pure(
                                  Right(
                                    s"Created event task ${saved.id} (${saved.kind.wire}): ${saved.title}" +
                                      replaced.map(r => s" (replaced ${r.id})").getOrElse("")
                                  )
                                )
                            }
                          }

          case other =>
            IO.pure(Left(ToolError(s"Unknown EventTask action: $other")))
