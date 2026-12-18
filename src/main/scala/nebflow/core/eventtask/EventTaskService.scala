package nebflow.core.eventtask

import cats.effect.std.Dispatcher
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.actor.AgentCommand
import nebflow.core.{BotRecord, BotStore, BotTaskIsolation, InjectionChannel, SessionStorePort}
import nebflow.core.project.TaskEntry
import nebflow.shared.{NebflowLogger, UiMessage}

import java.time.format.DateTimeFormatter
import java.time.{Instant, ZoneId}

import scala.concurrent.duration.*

class EventTaskService(
  dispatcher: Dispatcher[IO],
  store: EventTaskStore,
  routeToAgent: (String, AgentCommand.ExternalEvent) => IO[Unit],
  broadcast: Json => IO[Unit],
  sessionStore: SessionStorePort,
  clock: () => Long = () => System.currentTimeMillis(),
  bootAtMs: Long = System.currentTimeMillis(),
  timerHook: Option[Long => IO[Unit]] = None,
  taskLedgerDueReminder: Option[TaskLedgerDueReminder] = None,
  conditionEvaluator: String => TaskConditionEvaluator = TaskConditionEvaluator.dispatch,
  /** Bot roster source (test-injectable). Failures degrade to Nil => every scope resolves to bot-default. */
  bots: IO[List[BotRecord]] = BotStore.default.list.handleError(_ => Nil),
  /** E5b plugin-event probe runtime (production wires PluginMcpManager + McpClientRegistry). */
  pluginEventRuntime: PluginEventRuntime = PluginEventRuntime.unwired
):
  private val logger = NebflowLogger.forName("stand.event-task.service")
  private val wakeSignal = Ref.unsafe[IO, Boolean](false)
  private val timeFmt = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(ZoneId.systemDefault())

  private val ConditionRetryMs: Long = 30 * 60 * 1000L
  private val ConditionWatcherTtlMs: Long = 24 * 3_600_000L
  private val IdleStreakThreshold: Int = 3
  private val ProbeFailureNotifyThreshold: Int = 3
  private val ProbeFailureSummaryPrefix: String = "探针运行失败"
  private val PollIntervalMs: Long = 10_000L
  private val MaxInjectedProbeOutputChars: Int = 1000

  private final case class EvalOutcome(
    task: EventTask,
    fire: Boolean,
    output: Option[String],
    probeFailure: Option[String],
    pluginHit: Option[PluginEventHit] = None
  )

  private final case class LedgerRoute(botId: String, sessionId: Option[String])

  def notifyTaskChange(): IO[Unit] =
    wakeSignal.set(true)

  def fireNow(id: String): IO[Option[EventTask]] =
    val now = clock()
    store.findById(id).flatMap {
      case None => IO.pure(None)
      case Some(task) =>
        resolveTargetSession(task, now).flatMap { sidOpt =>
          val summary = if sidOpt.isDefined then "已立即转发至 Bot 会话" else "未找到归属 Bot 的会话，未注入"
          for
            updatedOpt <- store.updateById(id)(cur =>
              cur.copy(
                lastFiredAt = Some(now),
                lastTriggeredAt = Some(now),
                lastResultSummary = Some(summary),
                updatedAt = now,
                revision = cur.revision + 1
              )
            )
            _ <- (sidOpt, updatedOpt) match
              case (Some(sid), Some(t)) => fireSingle(sid, t, now)
              case _ => IO.unit
          yield updatedOpt
        }
    }

  def start(): IO[Unit] =
    def loop: IO[Unit] =
      for
        _ <- fireDueTasks().handleErrorWith(e => logger.error(s"EventTaskService loop error: ${e.getMessage}"))
        now = clock()
        _ <- timerHook match
          case Some(hook) => hook(now)
          case None => IO.sleep(PollIntervalMs.millis)
        _ <- wakeSignal.set(false)
        _ <- loop
      yield ()
    store
      .pruneCompleted()
      .handleErrorWith(e => logger.warn(s"Startup pruneCompleted failed: ${e.getMessage}").as(0)) *> loop

  def fireDueTasks(): IO[Unit] =
    val now = clock()
    for
      due <- store.getDueTasks(now)
      _ <- if due.isEmpty then IO.unit else processDueTasks(due, now)
      _ <- fireTaskLedgerDueReminders(now)
    yield ()

  private def fireTaskLedgerDueReminders(nowMs: Long): IO[Unit] =
    taskLedgerDueReminder.traverse_ { monitor =>
      bots
        .handleError(_ => Nil)
        .flatMap { botList =>
          monitor
            .tickGrouped(nowMs, entry => resolveLedgerRoute(entry, botList))
            .flatMap { groups =>
              groups.traverse_ { case (route, dispatch) =>
                deliverLedgerDispatch(route, dispatch, nowMs)
              }
            }
        }
        .handleErrorWith(e => logger.warn(s"TaskLedgerDueReminder tick failed: ${e.getMessage}"))
    }

  private def resolveLedgerRoute(entry: TaskEntry, botList: List[BotRecord]): LedgerRoute =
    val ownerBotId = BotTaskIsolation.taskLedgerOwnerBotId(entry.ownerBotId, entry.project, botList)
    val sessionOpt = BotTaskIsolation.botSessionId(ownerBotId, botList)
    val canonicalBotId = sessionOpt
      .flatMap(sid => botList.find(b => BotTaskIsolation.effectiveSessionId(b).trim == sid).map(_.id))
      .getOrElse(ownerBotId)
    LedgerRoute(canonicalBotId, sessionOpt)

  private def deliverLedgerDispatch(
    route: LedgerRoute,
    dispatch: TaskLedgerDueReminder.DueDispatch,
    nowMs: Long
  ): IO[Unit] =
    val taskIds = dispatch.alerts.map(_.task.id).mkString(",")
    route.sessionId match
      case None =>
        logger.warn(
          s"TaskLedgerDueReminder: no target session for owner bot=${route.botId} kind=task-ledger-due " +
            s"tasks=${dispatch.totalCount} taskIds=$taskIds — recorded in state, delivery skipped"
        )
      case Some(sid) =>
        val event = AgentCommand.ExternalEvent(
          source = "event-task",
          eventType = "trigger",
          payload = dispatch.payload,
          metadata = dispatch.scheduleMeta.asObject.getOrElse(JsonObject.empty),
          correlationId = Some(dispatch.correlationId)
        )
        logger.info(
          s"TaskLedgerDueReminder delivered sessionId=$sid botId=${route.botId} kind=task-ledger-due tasks=${dispatch.totalCount}"
        ) *> injectAndBroadcast(sid, dispatch.payload, event, dispatch.scheduleMeta, nowMs).handleErrorWith { e =>
          logger.warn(
            s"TaskLedgerDueReminder delivery failed sessionId=$sid botId=${route.botId} kind=task-ledger-due " +
              s"tasks=${dispatch.totalCount} taskIds=$taskIds: ${e.getMessage}"
          )
        }

  private def processDueTasks(due: List[EventTask], now: Long): IO[Unit] =
    for
      evaluated <- due.traverse(t => evalCondition(t, now))
      (fireable, deferred) = evaluated.partition(_.fire)
      probeOutputs = fireable.flatMap(r => r.output.map(r.task.id -> _)).toMap
      pluginHits = fireable.flatMap(r => r.pluginHit.map(r.task.id -> _)).toMap
      _ <- deferred.traverse_(r => deferTask(r.task, now, r.probeFailure))
      claimed <- claimForFire(fireable.map(_.task), now)
      (pluginTasks, regularTasks) = claimed.partition(PluginEventRuntime.isPluginEventTask)
      _ <- pluginTasks.traverse_ { t =>
        resolveTargetSession(t, now).flatMap {
          case Some(sid) => fireSingle(sid, t, now, probeOutputs.get(t.id), pluginHits.get(t.id))
          case None => IO.unit
        }
      }
      grouped <- regularTasks
        .traverse(t => resolveTargetSession(t, now).map(_.map(sid => (sid, t))))
        .map(_.flatten.groupBy(_._1).view.mapValues(_.map(_._2)).toList)
      _ <- grouped.traverse_ {
        case (sid, single :: Nil) => fireSingle(sid, single, now, probeOutputs.get(single.id))
        case (sid, many) if many.size >= 2 =>
          fireMergedGroup(sid, many.sortBy(t => (t.nextTriggerAt.getOrElse(0L), t.id)), now, probeOutputs)
        case _ => IO.unit
      }
    yield ()

  private def applyShellEdgeSemantics(c: EventTriggerSpec.Conditional, raw: ConditionOutcome): ConditionOutcome =
    raw.verdict match
      case _: ConditionVerdict.Failed => raw
      case _ =>
        val isEdge =
          c.probeKind == ConditionalProbeKind.ShellProbe &&
            c.probeMode.exists(_.trim.equalsIgnoreCase("edge"))
        if !isEdge then raw
        else
          val curState = if raw.verdict == ConditionVerdict.Met then "met" else "unmet"
          val shouldFire = curState == "met" && !c.conditionState.contains("met")
          ConditionOutcome(
            verdict = if shouldFire then ConditionVerdict.Met else ConditionVerdict.Unmet,
            nextState = Some(curState),
            output = if shouldFire then raw.output else None
          )

  private def evalCondition(task: EventTask, now: Long): IO[EvalOutcome] =
    task.triggerSpec match
      case c: EventTriggerSpec.Conditional =>
        val evaluated: IO[ConditionOutcome] =
          if c.probeKind == ConditionalProbeKind.PluginEvent then
            bots.handleError(_ => Nil).flatMap { botList =>
              val ownerId = BotTaskIsolation.taskOwnerBotId(task, botList)
              val botOpt = botList.find(_.id == ownerId)
              pluginEventRuntime.evaluate(task, botOpt, c, now)
            }
          else conditionEvaluator(c.probeParam).evaluate(task.id, c.conditionState, c.probeParam)
        evaluated
          .flatMap { rawOutcome =>
            rawOutcome.verdict match
              case ConditionVerdict.Failed(reason) => handleFailedProbe(task, reason, now)
              case _ =>
                val outcome = applyShellEdgeSemantics(c, rawOutcome)
                val nextSpec = c.copy(conditionState = outcome.nextState)
                val clearFailureSummary = task.lastResultSummary.exists(_.startsWith(ProbeFailureSummaryPrefix))
                val nextSummary = if clearFailureSummary then None else task.lastResultSummary
                val failureFieldsChanged =
                  task.lastError.nonEmpty || task.probeFailureStreak != 0 || task.probeFailureNotified ||
                    task.probeFailureSince.nonEmpty || clearFailureSummary
                val updatedTask = task.copy(
                  triggerSpec = nextSpec,
                  lastError = None,
                  lastResultSummary = nextSummary,
                  probeFailureStreak = 0,
                  probeFailureNotified = false,
                  probeFailureSince = None,
                  updatedAt = now
                )
                val saveState =
                  if outcome.nextState != c.conditionState || failureFieldsChanged then
                    store
                      .updateById(task.id) { cur =>
                        val updatedSpec = cur.triggerSpec match
                          case cc: EventTriggerSpec.Conditional => cc.copy(conditionState = outcome.nextState)
                          case other => other
                        cur.copy(
                          triggerSpec = updatedSpec,
                          lastError = None,
                          lastResultSummary =
                            if cur.lastResultSummary.exists(_.startsWith(ProbeFailureSummaryPrefix)) then None
                            else cur.lastResultSummary,
                          probeFailureStreak = 0,
                          probeFailureNotified = false,
                          probeFailureSince = None,
                          updatedAt = now
                        )
                      }
                      .void
                  else IO.unit
                saveState.as(
                  EvalOutcome(
                    updatedTask,
                    outcome.verdict == ConditionVerdict.Met,
                    outcome.output,
                    None,
                    outcome.pluginEventHit
                  )
                )
          }
          .handleErrorWith { e =>
            val reason = Option(e.getMessage).filter(_.trim.nonEmpty).getOrElse(e.getClass.getSimpleName)
            logger.error(s"Conditional probe failed unexpectedly for ${task.id}: $reason") *>
              handleFailedProbe(task, reason, now)
          }
      case _ => IO.pure(EvalOutcome(task, fire = true, None, None))

  private def handleFailedProbe(
    task: EventTask,
    reason: String,
    now: Long
  ): IO[EvalOutcome] =
    val streak = task.probeFailureStreak + 1
    val shouldNotify = streak >= ProbeFailureNotifyThreshold && !task.probeFailureNotified
    val failureSummary = s"$ProbeFailureSummaryPrefix：$reason"
    val updatedTask = task.copy(
      lastError = Some(reason),
      lastResultSummary = Some(failureSummary),
      probeFailureStreak = streak,
      probeFailureNotified = task.probeFailureNotified || shouldNotify,
      probeFailureSince = task.probeFailureSince.orElse(Some(now)),
      updatedAt = now
    )
    val persist = store
      .updateById(task.id) { cur =>
        cur.copy(
          lastError = Some(reason),
          lastResultSummary = Some(failureSummary),
          probeFailureStreak = streak,
          probeFailureNotified = cur.probeFailureNotified || shouldNotify,
          probeFailureSince = cur.probeFailureSince.orElse(Some(now)),
          updatedAt = now
        )
      }
      .void
    persist *>
      broadcast(Json.obj("type" -> "eventTasksUpdated".asJson, "timestamp" -> now.asJson)).handleError(_ => ()) *>
      (if shouldNotify then
         logger.error(
           s"Condition probe failed $streak consecutive times for ${task.id} — notifying session ${task.targetSessionId}: $reason"
         ) *> notifyProbeFailure(updatedTask, reason, streak, now).handleErrorWith { e =>
           logger.error(s"Failed to notify probe failure for ${task.id}: ${e.getMessage}")
         }
       else IO.unit)
        .as(EvalOutcome(updatedTask, fire = false, None, Some(reason)))
  end handleFailedProbe

  private def notifyProbeFailure(task: EventTask, reason: String, streak: Int, now: Long): IO[Unit] =
    resolveTargetSession(task, now).flatMap {
      case None => IO.unit
      case Some(sid) =>
        val pluginEvent = PluginEventRuntime.isPluginEventTask(task)
        val payload =
          if pluginEvent then
            s"[事件任务 · 探针运行失败] ${task.title}：探针已连续失败 $streak 次：$reason"
          else s"[事件任务 · 探针运行失败] ${task.title}\n探针已连续失败 $streak 次：$reason"
        val meta = Json.obj(
          "taskId" -> task.id.asJson,
          "kind" -> task.kind.wire.asJson,
          "title" -> task.title.asJson,
          "probeFailed" -> true.asJson,
          "failureStreak" -> streak.asJson,
          "firedAt" -> now.asJson
        )
        val event = AgentCommand.ExternalEvent(
          source = "event-task",
          eventType = "probe-failed",
          payload = payload,
          metadata = JsonObject(
            "taskId" -> task.id.asJson,
            "kind" -> task.kind.wire.asJson,
            "probeFailed" -> true.asJson,
            "failureStreak" -> streak.asJson,
            "firedAt" -> now.asJson
          ),
          correlationId = Some(s"event-task-probe-failed:${task.id}:$streak")
        )
        injectAndBroadcast(sid, payload, event, meta, now, eventType = "probe-failed")
    }

  private def deferTask(task: EventTask, now: Long, probeFailure: Option[String] = None): IO[Unit] =
    task.triggerSpec match
      case c: EventTriggerSpec.Conditional if c.probeKind == ConditionalProbeKind.PluginEvent =>
        probeFailure match
          case Some(reason) =>
            val failureSince = task.probeFailureSince.getOrElse(task.createdAt)
            if now - failureSince > ConditionWatcherTtlMs then autoPausePluginEvent(task, reason, now)
            else
              val streak = math.max(1, task.probeFailureStreak)
              val next = now + PluginEventRuntime.failureBackoffMs(c.intervalMs, streak)
              store
                .updateById(task.id) { cur =>
                  cur.copy(
                    nextTriggerAt = Some(next),
                    triggerSpec = cur.triggerSpec match
                      case cc: EventTriggerSpec.Conditional => cc.copy(nextCheckAt = next)
                      case other => other,
                    updatedAt = now,
                    revision = cur.revision + 1
                  )
                }
                .void *>
                logger.warn(
                  s"Plugin event probe failed for ${task.id} (streak=$streak) — backoff to ${formatTime(next)}: $reason"
                )
          case None =>
            val next = now + math.max(1000L, c.intervalMs.min(ConditionRetryMs))
            store
              .updateById(task.id) { cur =>
                cur.copy(
                  nextTriggerAt = Some(next),
                  triggerSpec = cur.triggerSpec match
                    case cc: EventTriggerSpec.Conditional => cc.copy(nextCheckAt = next)
                    case other => other,
                  updatedAt = now,
                  revision = cur.revision + 1
                )
              }
              .void *>
              logger.info(s"Plugin event probe unmet for ${task.id} — re-check at ${formatTime(next)}")
      case c: EventTriggerSpec.Conditional =>
        c.repeat.filter(nextPeriodMs(_).isDefined) match
          case Some(r) =>
            val next = snapNextTrigger(c.nextCheckAt, r, now)
            store
              .updateById(task.id) { cur =>
                cur.copy(
                  nextTriggerAt = Some(next),
                  triggerSpec = c.copy(nextCheckAt = next),
                  updatedAt = now,
                  revision = cur.revision + 1
                )
              }
              .void *> (probeFailure match
              case Some(reason) =>
                logger.warn(s"Condition probe failed for ${task.id} ($r) — skipped to ${formatTime(next)}: $reason")
              case None =>
                logger.info(s"Condition unmet for ${task.id} ($r) — skipped to ${formatTime(next)}"))
          case None =>
            if now - task.createdAt > ConditionWatcherTtlMs then
              val summary = probeFailure match
                case Some(reason) => s"连续 24 小时探针运行失败，已自动暂停：$reason"
                case None => "连续 24 小时未满足，已自动暂停"
              store
                .updateById(task.id) { cur =>
                  cur.copy(
                    status = EventTaskStatus.Paused,
                    lastResultSummary = Some(summary),
                    updatedAt = now,
                    revision = cur.revision + 1
                  )
                }
                .void *>
                logger.warn(
                  probeFailure match
                    case Some(reason) => s"Condition watcher ${task.id} probe failed >24h — auto-PAUSED: $reason"
                    case None => s"Condition watcher ${task.id} unmet >24h — auto-PAUSED"
                )
            else
              val next = now + math.max(1000L, c.intervalMs.min(ConditionRetryMs))
              store
                .updateById(task.id) { cur =>
                  cur.copy(
                    nextTriggerAt = Some(next),
                    triggerSpec = c.copy(nextCheckAt = next),
                    updatedAt = now,
                    revision = cur.revision + 1
                  )
                }
                .void *> (probeFailure match
                case Some(reason) =>
                  logger.warn(s"Condition probe failed for ${task.id} — re-check at ${formatTime(next)}: $reason")
                case None =>
                  logger.info(s"Condition unmet for ${task.id} — re-check at ${formatTime(next)}"))
      case _ => IO.unit

  /** Plugin-event failure persisted >24h: pause once and notify the bot session once. */
  private def autoPausePluginEvent(task: EventTask, reason: String, now: Long): IO[Unit] =
    val summary = s"连续 24 小时探针运行失败，已自动暂停：$reason"
    store
      .updateById(task.id) { cur =>
        cur.copy(
          status = EventTaskStatus.Paused,
          lastResultSummary = Some(summary),
          updatedAt = now,
          revision = cur.revision + 1
        )
      }
      .void *>
      logger.warn(s"Plugin event watcher ${task.id} probe failed >24h — auto-PAUSED: $reason") *>
      notifyAutoPaused(task, reason, now).handleErrorWith { e =>
        logger.error(s"Failed to notify auto-pause for ${task.id}: ${e.getMessage}")
      }

  private def notifyAutoPaused(task: EventTask, reason: String, now: Long): IO[Unit] =
    resolveTargetSession(task, now).flatMap {
      case None => IO.unit
      case Some(sid) =>
        val payload =
          s"[事件任务 · 已自动暂停] ${task.title}：连续 24 小时探针运行失败，已自动暂停：$reason"
        val meta = Json.obj(
          "taskId" -> task.id.asJson,
          "kind" -> task.kind.wire.asJson,
          "title" -> task.title.asJson,
          "autoPaused" -> true.asJson,
          "firedAt" -> now.asJson
        )
        val event = AgentCommand.ExternalEvent(
          source = "event-task",
          eventType = "auto-paused",
          payload = payload,
          metadata = JsonObject(
            "taskId" -> task.id.asJson,
            "kind" -> task.kind.wire.asJson,
            "autoPaused" -> true.asJson,
            "firedAt" -> now.asJson
          ),
          correlationId = Some(s"event-task-auto-paused:${task.id}")
        )
        injectAndBroadcast(sid, payload, event, meta, now, eventType = "auto-paused")
    }

  /**
   * Linearization point: atomically advance nextTriggerAt / status inside store lock
   * BEFORE delivering injection, guaranteeing zero duplicate fires across ticks/restarts.
   */
  private def claimForFire(candidates: List[EventTask], now: Long): IO[List[EventTask]] =
    if candidates.isEmpty then IO.pure(Nil)
    else
      val candidateIds = candidates.map(_.id).toSet
      for
        idleMap <- candidates
          .traverse { t =>
            checkIdleStreak(t, now).map(res => t.id -> res)
          }
          .map(_.toMap)
        claimed <- store.mutateAll { all =>
          val claimedBuf = scala.collection.mutable.ListBuffer.empty[EventTask]
          val nextAll = all.flatMap { t =>
            if candidateIds.contains(t.id) && t.isRunnable && t.nextTriggerAt.exists(_ <= now) then
              val (streakOpt, crossed) = idleMap.getOrElse(t.id, (None, false))
              val updated = settleOnClaim(t, now, streakOpt, crossed)
              claimedBuf += t.copy(
                idleStreak = streakOpt.getOrElse(t.idleStreak),
                reviewFlag = t.reviewFlag || crossed
              )
              if updated.status == EventTaskStatus.Completed then None else Some(updated)
            else Some(t)
          }
          (nextAll, claimedBuf.toList)
        }
      yield claimed

  private def settleOnClaim(t: EventTask, now: Long, streakOpt: Option[Int], crossed: Boolean): EventTask =
    val nextStreak = streakOpt.getOrElse(t.idleStreak)
    val nextReview = t.reviewFlag || crossed
    val fireSummary = t.kind match
      case EventTaskKind.Scheduled => Some("定时到了已转发至 Bot 会话")
      case EventTaskKind.Conditional => Some("条件满足已转发至 Bot 会话")
      case EventTaskKind.Heartbeat => Some("心跳触发已转发至 Bot 会话")
    t.triggerSpec match
      case s: EventTriggerSpec.Scheduled =>
        s.cron.map(_.trim).filter(_.nonEmpty) match
          case Some(expr) =>
            CronExpression.parse(expr).toOption.flatMap(_.nextFireAfter(now, ZoneId.systemDefault())) match
              case Some(next) =>
                t.copy(
                  triggerSpec = s.copy(triggerAt = next),
                  lastTriggeredAt = Some(now),
                  lastFiredAt = Some(now),
                  lastResultSummary = fireSummary,
                  nextTriggerAt = Some(next),
                  idleStreak = nextStreak,
                  reviewFlag = nextReview,
                  updatedAt = now,
                  revision = t.revision + 1
                )
              case None =>
                t.copy(
                  status = EventTaskStatus.Completed,
                  lastTriggeredAt = Some(now),
                  lastFiredAt = Some(now),
                  lastResultSummary = fireSummary,
                  nextTriggerAt = None,
                  idleStreak = nextStreak,
                  reviewFlag = nextReview,
                  updatedAt = now,
                  revision = t.revision + 1
                )
          case None =>
            s.repeat.filter(nextPeriodMs(_).isDefined) match
              case Some(r) =>
                val r2 = if crossed then downfreqStep(r) else r
                val next = snapNextTrigger(s.triggerAt, r2, now)
                t.copy(
                  triggerSpec = s.copy(triggerAt = next, repeat = Some(r2)),
                  lastTriggeredAt = Some(now),
                  lastFiredAt = Some(now),
                  lastResultSummary = fireSummary,
                  nextTriggerAt = Some(next),
                  idleStreak = nextStreak,
                  reviewFlag = nextReview,
                  updatedAt = now,
                  revision = t.revision + 1
                )
              case None =>
                t.copy(
                  status = EventTaskStatus.Completed,
                  lastTriggeredAt = Some(now),
                  lastFiredAt = Some(now),
                  lastResultSummary = fireSummary,
                  nextTriggerAt = None,
                  idleStreak = nextStreak,
                  reviewFlag = nextReview,
                  updatedAt = now,
                  revision = t.revision + 1
                )
      case c: EventTriggerSpec.Conditional =>
        c.repeat.filter(nextPeriodMs(_).isDefined) match
          case Some(r) =>
            val r2 = if crossed then downfreqStep(r) else r
            val next = snapNextTrigger(c.nextCheckAt, r2, now)
            t.copy(
              triggerSpec = c.copy(nextCheckAt = next, repeat = Some(r2)),
              lastTriggeredAt = Some(now),
              lastFiredAt = Some(now),
              lastResultSummary = fireSummary,
              nextTriggerAt = Some(next),
              idleStreak = nextStreak,
              reviewFlag = nextReview,
              updatedAt = now,
              revision = t.revision + 1
            )
          case None if c.probeKind == ConditionalProbeKind.PluginEvent =>
            // Plugin-event reminders are recurring watchers: firing never completes the task.
            val next = now + math.max(1000L, c.intervalMs.min(ConditionRetryMs))
            t.copy(
              triggerSpec = c.copy(nextCheckAt = next),
              lastTriggeredAt = Some(now),
              lastFiredAt = Some(now),
              lastResultSummary = fireSummary,
              nextTriggerAt = Some(next),
              idleStreak = nextStreak,
              reviewFlag = nextReview,
              updatedAt = now,
              revision = t.revision + 1
            )
          case None =>
            t.copy(
              status = EventTaskStatus.Completed,
              lastTriggeredAt = Some(now),
              lastFiredAt = Some(now),
              lastResultSummary = fireSummary,
              nextTriggerAt = None,
              idleStreak = nextStreak,
              reviewFlag = nextReview,
              updatedAt = now,
              revision = t.revision + 1
            )
      case h: EventTriggerSpec.Heartbeat =>
        val interval2 = if crossed then math.min(24 * 3_600_000L, h.intervalMs * 2) else h.intervalMs
        val next = now + math.max(1000L, interval2)
        t.copy(
          triggerSpec = h.copy(intervalMs = interval2, nextBeatAt = next),
          lastTriggeredAt = Some(now),
          lastFiredAt = Some(now),
          lastResultSummary = fireSummary,
          nextTriggerAt = Some(next),
          idleStreak = nextStreak,
          reviewFlag = nextReview,
          updatedAt = now,
          revision = t.revision + 1
        )

  private def checkIdleStreak(task: EventTask, now: Long): IO[(Option[Int], Boolean)] =
    val isRecurring =
      task.repeatPattern
        .flatMap(nextPeriodMs)
        .isDefined || task.cronExpression.nonEmpty || task.kind == EventTaskKind.Heartbeat
    if !isRecurring then IO.pure((None, false))
    else
      task.lastFiredAt match
        case None => IO.pure((None, false))
        case Some(since) =>
          SessionToolActivity
            .idleSince(task.targetSessionId, since)
            .map {
              case Some(false) => (Some(0), false)
              case Some(true) =>
                val next = task.idleStreak + 1
                val crossed = next >= IdleStreakThreshold
                (Some(next), crossed)
              case None => (None, false)
            }
            .handleError(_ => (None, false))

  /**
   * Resolve the injection session for a task strictly INSIDE the task's bot scope (#5168).
   * Never redirects to the global active session of another bot: preferred target =
   * recorded targetSessionId when its session exists and belongs to the owner bot;
   * fallback = the owner bot's own session, then the active session only when it also
   * belongs to the owner bot. None = no safe target (skip injection + warn).
   */
  private def resolveTargetSession(task: EventTask, now: Long): IO[Option[String]] =
    bots.handleError(_ => Nil).flatMap { botList =>
      val owner = BotTaskIsolation.taskOwnerBotId(task, botList)
      val target = task.targetSessionId.trim
      def ownerOfSession(sid: String, metaBotId: Option[String]): String =
        BotTaskIsolation.sessionOwnerBotId(sid, metaBotId, botList)
      for
        targetMeta <-
          if target.isEmpty then IO.pure(None) else sessionStore.getSessionMeta(target).handleError(_ => None)
        targetOwner = if target.isEmpty then None else Some(ownerOfSession(target, targetMeta.flatMap(_.botId)))
        targetOk = target.nonEmpty && targetMeta.isDefined && targetOwner.contains(owner)
        activeRaw <- sessionStore.getActiveId.handleError(_ => "")
        active = activeRaw.trim
        activeMeta <-
          if active.isEmpty then IO.pure(None) else sessionStore.getSessionMeta(active).handleError(_ => None)
        activeOwner = if active.isEmpty then None else Some(ownerOfSession(active, activeMeta.flatMap(_.botId)))
        ownerBotSession = botList.find(_.id == owner).map(BotTaskIsolation.effectiveSessionId).map(_.trim).filter(_.nonEmpty)
        ownerFallback <- ownerBotSession.filter(_ != target) match
          case Some(s) =>
            sessionStore
              .getSessionMeta(s)
              .handleError(_ => None)
              .map(metaOpt => Option.when(metaOpt.exists(m => ownerOfSession(s, m.botId) == owner))(s))
          case None => IO.pure(None)
        resolved =
          if targetOk then Some(target)
          else
            ownerFallback.orElse(
              Option.when(active.nonEmpty && activeMeta.isDefined && activeOwner.contains(owner))(active)
            )
        _ <-
          if resolved.isEmpty then
            logger.warn(
              s"Event task ${task.id} (owner=$owner) has no session inside its bot scope " +
                s"(target='$target'); skipping injection to avoid cross-bot delivery"
            )
          else IO.unit
      yield resolved
    }

  private def truncateProbeOutput(raw: String): String =
    val t = raw.trim
    if t.length <= MaxInjectedProbeOutputChars then t
    else t.take(MaxInjectedProbeOutputChars) + "\n...(truncated)"

  private def fireSingle(
    resolvedSessionId: String,
    task: EventTask,
    now: Long,
    probeOutput: Option[String] = None,
    pluginHit: Option[PluginEventHit] = None
  ): IO[Unit] =
    val pluginEvent = PluginEventRuntime.isPluginEventTask(task)
    val note = catchupNote(task, now)
    val refLine = task.referencePath.map(p => s"\n参考路径：$p").getOrElse("")
    val probeLine = probeOutput
      .map(_.trim)
      .filter(_.nonEmpty)
      .map(o => s"\n探针输出：\n${truncateProbeOutput(o)}")
      .getOrElse("")
    val (payload, correlationId, eventMetadata) = pluginHit match
      case Some(hit) if pluginEvent =>
        val text = PluginEventRuntime.injectionText(hit.newCount, hit.maxUid)
        val cid = s"event-task:${task.id}:${hit.maxUid}"
        val md = JsonObject(
          "taskId" -> task.id.asJson,
          "kind" -> task.kind.wire.asJson,
          "firedAt" -> now.asJson,
          "newMailCount" -> hit.newCount.asJson,
          "maxUid" -> hit.maxUid.asJson
        )
        (text, cid, md)
      case _ =>
        val text = s"[事件任务 · ${task.kind.wire}] ${task.title}$note\n${task.content}$refLine$probeLine"
        val cid = s"event-task:${task.id}:$now"
        val md = JsonObject("taskId" -> task.id.asJson, "kind" -> task.kind.wire.asJson, "firedAt" -> now.asJson)
        (text, cid, md)
    val meta = Json.obj(
      "taskId" -> task.id.asJson,
      "kind" -> task.kind.wire.asJson,
      "title" -> task.title.asJson,
      "firedAt" -> now.asJson
    )
    val event = AgentCommand.ExternalEvent(
      source = "event-task",
      eventType = "trigger",
      payload = payload,
      metadata = eventMetadata,
      correlationId = Some(correlationId)
    )
    injectAndBroadcast(resolvedSessionId, payload, event, meta, now)

  private def fireMergedGroup(
    resolvedSessionId: String,
    tasks: List[EventTask],
    now: Long,
    probeOutputs: Map[String, String] = Map.empty
  ): IO[Unit] =
    val body = tasks.zipWithIndex
      .map { case (t, idx) =>
        val note = catchupNote(t, now)
        val probeLine = probeOutputs
          .get(t.id)
          .map(_.trim)
          .filter(_.nonEmpty)
          .map(o => s"\n探针输出：\n${truncateProbeOutput(o)}")
          .getOrElse("")
        s"${idx + 1}. [${t.kind.wire}] ${t.title}$note\n${t.content}$probeLine"
      }
      .mkString("\n\n")
    val payload = s"[事件任务合并触发 · ${tasks.size} 项]\n$body"
    val meta = Json.obj(
      "taskIds" -> tasks.map(_.id).asJson,
      "merged" -> true.asJson,
      "firedAt" -> now.asJson
    )
    val idsKey = tasks.map(_.id).sorted.mkString(",")
    val event = AgentCommand.ExternalEvent(
      source = "event-task",
      eventType = "trigger-batch",
      payload = payload,
      metadata = JsonObject("taskIds" -> tasks.map(_.id).asJson, "merged" -> true.asJson, "firedAt" -> now.asJson),
      correlationId = Some(s"event-task-batch:$idsKey:$now")
    )
    injectAndBroadcast(resolvedSessionId, payload, event, meta, now)

  private def injectAndBroadcast(
    resolvedSessionId: String,
    payload: String,
    event: AgentCommand.ExternalEvent,
    meta: Json,
    now: Long,
    eventType: String = "trigger"
  ): IO[Unit] =
    val row = UiMessage.User(
      payload,
      injected = true,
      timestamp = now,
      source = Some("schedule"),
      eventType = Some(eventType),
      schedule = Some(meta)
    )
    val extra = JsonObject("timestamp" -> now.asJson, "schedule" -> meta)
    for
      outcome <- InjectionChannel.deliver(sessionStore, broadcast, resolvedSessionId, row, extra = extra)
      _ <- outcome match
        case InjectionChannel.Outcome.Failed(appendFailed, broadcastFailed) =>
          logger.warn(
            s"Injection failed for session=$resolvedSessionId eventType=$eventType " +
              s"appendFailed=$appendFailed broadcastFailed=$broadcastFailed"
          )
        case _ => IO.unit
      _ <- routeToAgent(resolvedSessionId, event).handleErrorWith(e =>
        logger.warn(s"Failed to route event task to agent: ${e.getMessage}")
      )
      _ <- broadcast(Json.obj("type" -> "eventTasksUpdated".asJson, "timestamp" -> now.asJson)).handleError(_ => ())
    yield ()

  private def catchupNote(task: EventTask, now: Long): String =
    task.triggerSpec match
      case s: EventTriggerSpec.Scheduled =>
        s.cron.map(_.trim).filter(_.nonEmpty) match
          case Some(_) =>
            if s.triggerAt < bootAtMs then "（错过后补跑：cron 周期错过，恢复后自动补跑一次）" else ""
          case None =>
            s.repeat match
              case Some(r) =>
                val missed = missedPeriods(s.triggerAt, r, now)
                if missed >= 1 then s"（补跑：错过 $missed 个完整周期，本次补射一次）" else ""
              case None =>
                if s.triggerAt < bootAtMs then "（错过后补跑：引擎停机跨过预定触发时间，恢复后自动补跑一次）" else ""
      case c: EventTriggerSpec.Conditional =>
        c.repeat match
          case Some(r) =>
            val missed = missedPeriods(c.nextCheckAt, r, now)
            if missed >= 1 then s"（补跑：错过 $missed 个完整周期）" else ""
          case None =>
            if c.nextCheckAt < bootAtMs then "（错过后补跑：恢复后补检一次）" else ""
      case h: EventTriggerSpec.Heartbeat =>
        if h.nextBeatAt < bootAtMs then "（恢复后补跑心跳）" else ""

  private def nextPeriodMs(repeat: String): Option[Long] =
    repeat.trim.toLowerCase match
      case "hourly" => Some(3_600_000L)
      case "daily" => Some(24 * 3_600_000L)
      case "weekly" => Some(7 * 24 * 3_600_000L)
      case _ => None

  private def downfreqStep(repeat: String): String =
    repeat.trim.toLowerCase match
      case "hourly" => "daily"
      case "daily" => "weekly"
      case other => other

  private def snapNextTrigger(current: Long, repeat: String, now: Long): Long =
    nextPeriodMs(repeat) match
      case None => now
      case Some(period) =>
        if current > now then current
        else
          val steps = ((now - current) / period) + 1L
          current + steps * period

  private def missedPeriods(triggerAt: Long, repeat: String, now: Long): Long =
    nextPeriodMs(repeat) match
      case None => 0L
      case Some(period) =>
        if now <= triggerAt then 0L
        else (now - triggerAt) / period

  private def formatTime(ms: Long): String =
    timeFmt.format(Instant.ofEpochMilli(ms))
end EventTaskService
