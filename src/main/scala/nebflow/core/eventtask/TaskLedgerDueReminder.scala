package nebflow.core.eventtask

import cats.effect.IO
import io.circe.generic.semiauto.*
import io.circe.parser.decode
import io.circe.syntax.*
import io.circe.{Decoder, Encoder, Json, JsonObject}
import nebflow.core.project.TaskLedgerStore.Status
import nebflow.core.project.{TaskEntry, TaskLedgerStore}
import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, StandardCopyOption}
import java.time.Instant
import java.util.UUID

import scala.collection.mutable

/**
 * 阶段三：任务账本到期/超期提醒监视器（接入既有 `ScheduledTaskService` 注入管线，不另起第二套定时体系）。
 *
 * 纪律（对齐合流设计 §4.1 & 审核意见 11/12）：
 * - 扫描 `dueTime`（T-7d / T-3d / T-0 / overdue）、`nextCheckAt`、`staleAfter`；
 * - **引擎兜底（四刀·③，2026-12-10 作者令）**：open 且无推进证据（`lastEvidenceAt`
 *   缺失或早于 30 天窗口）的条目派生 `stale-evidence` 档位——不依赖 agent 自设
 *   `staleAfter`，历史淤积条目也能进核验面；
 * - 重要度（`importance`）高者置顶，单轮最多注入 `maxItems` 条，避免历史 open 任务刷屏；
 * - **消警不绑 `<report>`**：主代理更新账本（`lastEvidenceAt` / `phase` / `nextCheckAt` / `staleAfter` /
 *   关闭或完成）即自动消警；仅需作者拍板或知情时才在回复中汇报（retire-report-block PR B：`<report>` 块已退役）。
 */
final class TaskLedgerDueReminder(
  stateFile: os.Path,
  loadTasks: () => List[TaskEntry],
  maxItems: Int = TaskLedgerDueReminder.DefaultMaxItems,
  backoffMs: Long = TaskLedgerDueReminder.DefaultBackoffMs,
  globalCooldownMs: Long = TaskLedgerDueReminder.DefaultGlobalCooldownMs,
  retryThrottleMs: Long = TaskLedgerDueReminder.DefaultRetryThrottleMs
):
  import TaskLedgerDueReminder.*

  private val lock = new Object
  private val logger = NebflowLogger.forName("stand.task-ledger-due-reminder")
  private var cachedState: Option[ReminderState] = None
  private var dirty: Boolean = false

  private def loadStateLocked(): ReminderState =
    cachedState.getOrElse {
      val loaded = readState(stateFile)
      cachedState = Some(loaded)
      loaded
    }

  private def persistLocked(state: ReminderState): Unit =
    try
      writeState(stateFile, state)
      dirty = false
    catch
      case e: Throwable =>
        // 投递成功但落盘失败：内存态保持已提交（下一 tick 仍按已提醒处理，不重复投递），
        // 并在后续 tick 重试落盘；进程重启后最多可能重发一次（见提交说明）。
        dirty = true
        logger.warnSync(
          s"TaskLedgerDueReminder state write failed: " +
            s"${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)} — kept in memory, will retry"
        )

  private def flushDirtyLocked(state: ReminderState): Unit =
    if dirty then persistLocked(state)

  /**
   * Evaluate due tasks once and return one [[DueGroup]] per group key
   * (`groupOf` resolves each entry to its target route). Backoff / global cooldown
   * state stays keyed by task id globally; per-group summary counts / top alerts are
   * recomputed for the group.
   *
   * 本方法**不**写入「已提醒」记录：调用方只有在投递成功后才调用
   * [[commitDelivered]]；投递失败/无会话时调用 [[recordDeferred]]。仅清理已消警
   * 记录、同步快照这类不构成提醒记账的状态变更会在此持久化。
   */
  def tickGrouped[K](
    nowMs: Long,
    groupOf: TaskEntry => K,
    attemptKeyOf: K => String
  ): IO[List[DueGroup[K]]] =
    IO.blocking {
      lock.synchronized {
        val tasks = scala.util.Try(loadTasks()).getOrElse(Nil)
        val prevState = loadStateLocked()
        flushDirtyLocked(prevState)
        val forceIf: TaskEntry => Boolean =
          t => prevState.retryAttempts.contains(attemptKeyOf(groupOf(t)))
        val (alerts, baseState, _) =
          evaluateAlertsDetailed(tasks, prevState, nowMs, backoffMs, globalCooldownMs, forceIf)
        if baseState != prevState then
          cachedState = Some(baseState)
          persistLocked(baseState)
        if alerts.isEmpty then Nil
        else
          val grouped = mutable.LinkedHashMap.empty[K, mutable.ListBuffer[DueAlert]]
          alerts.foreach { alert =>
            grouped.getOrElseUpdate(groupOf(alert.task), mutable.ListBuffer.empty) += alert
          }
          grouped.toList.map { case (key, groupAlerts) =>
            val allAlerts = groupAlerts.toList
            val summary = summarizeGroup(allAlerts, maxItems)
            DueGroup(key, buildDispatch(summary, nowMs), allAlerts)
          }
      }
    }

  /** 该路由是否已过无会话/投递失败的节流窗口（可再次尝试）。 */
  def shouldAttempt(attemptKey: String, nowMs: Long): IO[Boolean] =
    IO.blocking {
      lock.synchronized {
        val state = loadStateLocked()
        state.retryAttempts.get(attemptKey).forall(last => nowMs - last >= retryThrottleMs)
      }
    }

  /** 记录一次未成功的投递尝试（无会话或注入失败）：只记尝试时间，不写「已提醒」记录。 */
  def recordDeferred(attemptKey: String, nowMs: Long): IO[Unit] =
    IO.blocking {
      lock.synchronized {
        val state = loadStateLocked()
        val next = state.copy(retryAttempts = state.retryAttempts.updated(attemptKey, nowMs))
        cachedState = Some(next)
        persistLocked(next)
      }
    }

  /** 投递确实注入属主会话后才提交「已提醒」记录（覆盖该组全部命中任务，含未展示的合并项）。 */
  def commitDelivered(attemptKey: String, alerts: List[DueAlert], nowMs: Long): IO[Unit] =
    IO.blocking {
      lock.synchronized {
        val state = loadStateLocked()
        val finalRecords = alerts.foldLeft(state.records) { (acc, alert) =>
          val t = alert.task
          acc.updated(
            t.id,
            AlertRecord(
              taskId = t.id,
              tier = alert.tier.code,
              remindedAt = nowMs,
              lastEvidenceAtSnapshot = t.lastEvidenceAt,
              nextCheckAtSnapshot = t.nextCheckAt,
              phaseSnapshot = t.phase,
              staleAfterSnapshot = t.staleAfter
            )
          )
        }
        val next = state.copy(
          records = finalRecords,
          lastDispatchedAt = Some(nowMs),
          retryAttempts = state.retryAttempts - attemptKey
        )
        cachedState = Some(next)
        persistLocked(next)
      }
    }

end TaskLedgerDueReminder

object TaskLedgerDueReminder:

  val DefaultMaxItems: Int = 10
  val DefaultBackoffMs: Long = 24L * 3_600_000L
  val DefaultGlobalCooldownMs: Long = 30L * 60_000L

  /**
   * 无会话 / 投递失败后的重试节流窗口（5 分钟）。
   * 10 秒轮询下，缺失会话的属主 Bot 每 tick 告警会刷出 6 条/分钟日志；
   * 5 分钟把同一路由的告警压到 ≤12 条/小时，同时属主会话一出现（tick 内会话检测
   * 不受节流限制）就能在下一个 10 秒 tick 立刻投递，不会等满窗口。
   */
  val DefaultRetryThrottleMs: Long = 5L * 60_000L
  private val DayMs: Long = 86_400_000L

  /** 四刀·③（2026-12-10 作者令）：open 任务推进证据的超龄窗口（30 天，缺证据同判）。 */
  val EvidenceStaleWindowMs: Long = 30L * DayMs

  enum DueTier(val code: String, val priority: Int):
    case Overdue extends DueTier("overdue", 6)
    case NextCheck extends DueTier("nextCheckAt", 5)
    case DueT0 extends DueTier("due-T0", 4)
    case DueT3d extends DueTier("due-T3d", 3)
    case DueT7d extends DueTier("due-T7d", 2)
    case StaleEvidence extends DueTier("stale-evidence", 2)
    case Stale extends DueTier("stale", 1)

  private def tierPriority(code: String): Int =
    DueTier.values.find(_.code == code).map(_.priority).getOrElse(0)

  final case class AlertRecord(
    taskId: String,
    tier: String,
    remindedAt: Long,
    lastEvidenceAtSnapshot: Option[Long] = None,
    nextCheckAtSnapshot: Option[Long] = None,
    phaseSnapshot: Option[String] = None,
    staleAfterSnapshot: Option[Long] = None
  )

  final case class ReminderState(
    records: Map[String, AlertRecord] = Map.empty,
    lastDispatchedAt: Option[Long] = None,
    /** 按路由键记录最近一次未成功投递（无会话/注入失败）的时间，仅用于重试节流。 */
    retryAttempts: Map[String, Long] = Map.empty
  )

  given Encoder[AlertRecord] = deriveEncoder
  given Decoder[AlertRecord] = deriveDecoder
  given Encoder[ReminderState] = deriveEncoder

  // 手写解码以兼容新增 retryAttempts 之前的旧状态文件（缺字段 ⇒ 空表）。
  given Decoder[ReminderState] = Decoder.instance { c =>
    val records =
      c.downField("records").focus.flatMap(_.as[Map[String, AlertRecord]].toOption).getOrElse(Map.empty)
    val lastDispatchedAt = c.downField("lastDispatchedAt").focus.flatMap(_.as[Long].toOption)
    val retryAttempts =
      c.downField("retryAttempts").focus.flatMap(_.as[Map[String, Long]].toOption).getOrElse(Map.empty)
    Right(ReminderState(records, lastDispatchedAt, retryAttempts))
  }

  final case class DueAlert(task: TaskEntry, tier: DueTier)

  final case class DueSummary(
    topAlerts: List[DueAlert],
    totalCount: Int,
    tierCounts: Map[DueTier, Int],
    importanceCounts: Map[Int, Int]
  ):
    def isEmpty: Boolean = totalCount == 0 || topAlerts.isEmpty

  object DueSummary:
    val empty: DueSummary = DueSummary(Nil, 0, Map.empty, Map.empty)

  final case class DueDispatch(
    alerts: List[DueAlert],
    payload: String,
    scheduleMeta: Json,
    correlationId: String,
    totalCount: Int = 0
  )

  /** 一轮评估产出的分组派发计划（`alerts` 含被合并但未展示的全部命中任务，供成功投递后记账）。 */
  final case class DueGroup[K](
    key: K,
    dispatch: DueDispatch,
    alerts: List[DueAlert]
  )

  def default(dataRoot: os.Path): TaskLedgerDueReminder =
    new TaskLedgerDueReminder(
      stateFile = dataRoot / "task-ledger-due-reminder-state.json",
      loadTasks = () => TaskLedgerStore.open().allTasksSync()
    )

  private def parseInstantMs(ts: Option[String]): Long =
    ts.flatMap(s => scala.util.Try(Instant.parse(s.trim).toEpochMilli).toOption).getOrElse(0L)

  private def lastActivityMs(t: TaskEntry): Long =
    math.max(parseInstantMs(t.updatedAt), parseInstantMs(t.createdAt))

  private def isHistoricalUnscheduledBacklog(t: TaskEntry, nowMs: Long): Boolean =
    val hasScheduleOrDelegate =
      t.dueTime.isDefined ||
        t.nextCheckAt.isDefined ||
        t.staleAfter.isDefined ||
        t.delegateAddress.exists(_.trim.nonEmpty)
    val activityMs = lastActivityMs(t)
    !hasScheduleOrDelegate &&
    t.lastEvidenceAt.isEmpty &&
    (activityMs <= 0L || activityMs < nowMs - EvidenceStaleWindowMs)

  /** 判定单条 open 任务在 `nowMs` 下的最高优先级到期档位。 */
  def detectTier(t: TaskEntry, nowMs: Long): Option[DueTier] =
    if t.status != Status.Open then None
    else
      val dueTier = t.dueTime.flatMap { due =>
        if nowMs >= due then Some(DueTier.Overdue)
        else if nowMs >= due - DayMs then Some(DueTier.DueT0)
        else if nowMs >= due - 3L * DayMs then Some(DueTier.DueT3d)
        else if nowMs >= due - 7L * DayMs then Some(DueTier.DueT7d)
        else None
      }
      val nextCheckTier = t.nextCheckAt.collect { case nc if nowMs >= nc => DueTier.NextCheck }
      val staleTier = t.staleAfter.collect { case sa if nowMs >= sa => DueTier.Stale }
      // 四刀·③（2026-12-10 作者令）：引擎兜底——open 且推进证据缺失或超龄（默认 30 天）
      // 即派生 stale-evidence 档位，不依赖 agent 自设 staleAfter；
      // 边界收紧（2026-12-11）：排除无 dueTime / 无 nextCheckAt / 无 staleAfter / 无活跃 delegate
      // 且长期无任何活动记录（>30 天或缺失时间戳）的历史陈年积压条目，避免陈年积压触发高频告警。
      val evidenceStaleTier =
        if isHistoricalUnscheduledBacklog(t, nowMs) then None
        else if t.lastEvidenceAt.exists(_ >= nowMs - EvidenceStaleWindowMs) then None
        else Some(DueTier.StaleEvidence)
      List(dueTier, nextCheckTier, staleTier, evidenceStaleTier).flatten.maxByOption(_.priority)

  /**
   * 纯评估函数（兼容入口）：返回展示用 top `maxItems` 条告警及更新后的状态。
   * 单轮内所有命中任务均已合并计入本轮摘要并写入 `records` 退避，不会拆批连发。
   */
  def evaluate(
    tasks: List[TaskEntry],
    state: ReminderState,
    nowMs: Long,
    maxItems: Int = DefaultMaxItems,
    backoffMs: Long = DefaultBackoffMs,
    globalCooldownMs: Long = DefaultGlobalCooldownMs
  ): (List[DueAlert], ReminderState) =
    val (summary, nextState) = evaluateSummary(tasks, state, nowMs, maxItems, backoffMs, globalCooldownMs)
    (summary.topAlerts, nextState)

  /** 评估本轮所有到期告警并推进按任务 id 记录的退避/全局冷却状态。 */
  private def evaluateAlerts(
    tasks: List[TaskEntry],
    state: ReminderState,
    nowMs: Long,
    backoffMs: Long,
    globalCooldownMs: Long
  ): (List[DueAlert], ReminderState) =
    val (alerts, _, committed) =
      evaluateAlertsDetailed(tasks, state, nowMs, backoffMs, globalCooldownMs, _ => false)
    (alerts, committed)

  /**
   * 评估的详细形态：返回 (本轮告警, 基础态, 已记账态)。
   * - 基础态 = 清理已消警记录 + 同步快照，不含本轮新告警的「已提醒」记录；
   * - 已记账态 = 基础态 + 本轮全部告警的「已提醒」记录（纯评估/兼容入口沿用）；
   * - `forceIf` 让此前投递未成功（无会话/注入失败）的待重试任务绕过全局冷却，
   *   避免别的 Bot 组成功投递后把这些未送达的提醒压在 30 分钟冷却里。
   */
  private def evaluateAlertsDetailed(
    tasks: List[TaskEntry],
    state: ReminderState,
    nowMs: Long,
    backoffMs: Long,
    globalCooldownMs: Long,
    forceIf: TaskEntry => Boolean
  ): (List[DueAlert], ReminderState, ReminderState) =
    val byId = tasks.map(t => t.id -> t).toMap
    // 1. 清理已关闭/完成/不存在/不再触发的任务记录（自动消警）
    val prunedRecords = state.records.filter { case (id, _) =>
      byId.get(id).exists(t => detectTier(t, nowMs).isDefined)
    }

    val inGlobalCooldown = state.lastDispatchedAt.exists(last => nowMs - last < globalCooldownMs)
    val candidates = List.newBuilder[DueAlert]
    var updatedRecords = prunedRecords

    tasks.foreach { t =>
      detectTier(t, nowMs).foreach { tier =>
        updatedRecords.get(t.id) match
          case None =>
            if !inGlobalCooldown || forceIf(t) then candidates += DueAlert(t, tier)
          case Some(rec) =>
            val updatedMs = parseInstantMs(t.updatedAt)
            val evidenceUpdated = t.lastEvidenceAt.exists(_ > rec.remindedAt)
            val phaseUpdated = t.phase != rec.phaseSnapshot && updatedMs > rec.remindedAt
            val nextCheckUpdated = t.nextCheckAt != rec.nextCheckAtSnapshot && updatedMs > rec.remindedAt
            val staleUpdated = t.staleAfter != rec.staleAfterSnapshot && updatedMs > rec.remindedAt
            val clearedSinceLast = evidenceUpdated || phaseUpdated || nextCheckUpdated || staleUpdated

            val newNextCheckArrived =
              t.nextCheckAt.exists(nc => nc > rec.remindedAt && nc <= nowMs)

            val shouldFire =
              if clearedSinceLast then newNextCheckArrived || (nowMs - rec.remindedAt >= backoffMs)
              else
                tier.priority > tierPriority(rec.tier) || newNextCheckArrived || (nowMs - rec.remindedAt >= backoffMs)

            if shouldFire && !inGlobalCooldown then
              val effectiveTier = if newNextCheckArrived then DueTier.NextCheck else tier
              candidates += DueAlert(t, effectiveTier)
            else if clearedSinceLast then
              // 同步最新快照，保持已消警状态直到退避期满或新 nextCheckAt 到期
              updatedRecords = updatedRecords.updated(
                t.id,
                rec.copy(
                  lastEvidenceAtSnapshot = t.lastEvidenceAt,
                  nextCheckAtSnapshot = t.nextCheckAt,
                  phaseSnapshot = t.phase,
                  staleAfterSnapshot = t.staleAfter
                )
              )
      }
    }

    val allSorted = candidates
      .result()
      .sortBy { a =>
        val imp = a.task.importance.getOrElse(3)
        val due = a.task.dueTime.getOrElse(Long.MaxValue)
        (-imp, -a.tier.priority, due, a.task.id)
      }

    val baseState = ReminderState(updatedRecords, state.lastDispatchedAt, state.retryAttempts)
    if allSorted.isEmpty then (Nil, baseState, baseState)
    else
      val finalRecords = allSorted.foldLeft(updatedRecords) { (acc, alert) =>
        val t = alert.task
        acc.updated(
          t.id,
          AlertRecord(
            taskId = t.id,
            tier = alert.tier.code,
            remindedAt = nowMs,
            lastEvidenceAtSnapshot = t.lastEvidenceAt,
            nextCheckAtSnapshot = t.nextCheckAt,
            phaseSnapshot = t.phase,
            staleAfterSnapshot = t.staleAfter
          )
        )
      }
      (allSorted, baseState, ReminderState(finalRecords, Some(nowMs), state.retryAttempts))

  /**
   * 纯评估函数（合并摘要版）：
   * - 非 open 任务或不再命中任何触发条件的任务自动从状态表清除（消警）；
   * - 已通过更新 `lastEvidenceAt` / `phase` / `nextCheckAt` / `staleAfter` 核验的任务在退避窗内不再重复打扰，
   *   除非新设定的 `nextCheckAt` 到期；
   * - 未核验任务在同档位内受 `backoffMs` 退避，仅当档位升级（如 T-7d → T-3d → T-0 → overdue）或退避期满才再次触发；
   * - 单次周期内所有命中任务合并为 1 条 `DueSummary`（展示前 `maxItems` 条），并将全部命中任务记入退避状态表，
   *   同时受 `globalCooldownMs` 全局冷却窗口约束，杜绝分批连发与高频唤醒。
   */
  def evaluateSummary(
    tasks: List[TaskEntry],
    state: ReminderState,
    nowMs: Long,
    maxItems: Int = DefaultMaxItems,
    backoffMs: Long = DefaultBackoffMs,
    globalCooldownMs: Long = DefaultGlobalCooldownMs
  ): (DueSummary, ReminderState) =
    val (allSorted, nextState) = evaluateAlerts(tasks, state, nowMs, backoffMs, globalCooldownMs)
    if allSorted.isEmpty then (DueSummary.empty, nextState)
    else (summarizeGroup(allSorted, maxItems), nextState)

  private def summarizeGroup(alerts: List[DueAlert], maxItems: Int): DueSummary =
    val topAlerts = alerts.take(maxItems.max(1))
    val tierCounts = alerts.groupBy(_.tier).view.mapValues(_.size).toMap
    val importanceCounts = alerts.groupBy(a => a.task.importance.getOrElse(3)).view.mapValues(_.size).toMap
    DueSummary(
      topAlerts = topAlerts,
      totalCount = alerts.size,
      tierCounts = tierCounts,
      importanceCounts = importanceCounts
    )

  private def buildDispatch(summary: DueSummary, nowMs: Long): DueDispatch =
    val payload = formatSummaryPayload(summary)
    val meta = JsonObject(
      "kind" -> "task-ledger-due".asJson,
      "count" -> summary.totalCount.asJson,
      "shownCount" -> summary.topAlerts.size.asJson,
      "coalesced" -> true.asJson,
      "taskIds" -> summary.topAlerts.map(_.task.id).asJson,
      "triggeredAt" -> nowMs.asJson
    ).asJson
    DueDispatch(
      alerts = summary.topAlerts,
      payload = payload,
      scheduleMeta = meta,
      correlationId = firingKey(summary.topAlerts, nowMs),
      totalCount = summary.totalCount
    )

  private def formatAlertLine(a: DueAlert): String =
    val t = a.task
    val title = t.title.replaceAll("\\s+", " ").trim.take(80)
    val phase = t.phase.getOrElse("-")
    val imp = t.importance.getOrElse(3)
    val due = t.dueTime.map(ms => Instant.ofEpochMilli(ms).toString).getOrElse("-")
    val ev = t.lastEvidenceAt.map(ms => Instant.ofEpochMilli(ms).toString).getOrElse("-")
    val del = t.delegateAddress.getOrElse("-")
    s"- #${t.id} [${a.tier.code}] $title | phase=$phase | importance=$imp | due=$due | lastEvidence=$ev | delegate=$del"

  def formatSummaryPayload(summary: DueSummary): String =
    val tierLine = summary.tierCounts.toList
      .sortBy { case (tier, _) => (-tier.priority, tier.code) }
      .map { case (tier, cnt) => s"${tier.code}=$cnt" }
      .mkString(", ")
    val impLine = summary.importanceCounts.toList
      .sortBy { case (imp, _) => -imp }
      .map { case (imp, cnt) => s"P$imp=$cnt" }
      .mkString(", ")
    val lines = summary.topAlerts.map(formatAlertLine)
    val header =
      s"[Task Ledger Due Verification] 共 ${summary.totalCount} 条任务到达核验窗口（已合并为 1 条摘要，展示最需关注的前 ${summary.topAlerts.size} 条）；核验后更新 Task 账本（phase / blocker / nextAction / lastEvidenceAt / nextCheckAt / completed / closed）即自动消警，仅需作者拍板或知情时才在回复里说明："
    val breakdown = List(
      s"按类别汇总：$tierLine",
      s"按重要度汇总：$impLine"
    )
    val footer =
      if summary.totalCount > summary.topAlerts.size then
        List(
          s"（其余 ${summary.totalCount - summary.topAlerts.size} 条已合并计入本次冷却周期，不再分批刷屏；可通过 stand task-ledger dredge 或 Task 工具集中清理。）"
        )
      else Nil
    (List(header) ++ breakdown ++ lines ++ footer).mkString("\n")

  def formatPayload(alerts: List[DueAlert]): String =
    val lines = alerts.map(formatAlertLine)
    (List(
      "[Task Ledger Due Verification] 以下任务到达核验窗口；核验后更新 Task 账本（phase / blocker / nextAction / lastEvidenceAt / nextCheckAt / completed / closed）即自动消警，仅需作者拍板或知情时才在回复里说明："
    ) ++ lines).mkString("\n")

  def firingKey(alerts: List[DueAlert], nowMs: Long): String =
    val ids = alerts.map(_.task.id).sorted.mkString(",")
    val hash = Integer.toHexString(ids.hashCode)
    s"task-ledger-due-$hash@$nowMs"

  private def readState(file: os.Path): ReminderState =
    scala.util
      .Try {
        if !os.isFile(file) then ReminderState()
        else decode[ReminderState](os.read(file)).toOption.getOrElse(ReminderState())
      }
      .getOrElse(ReminderState())

  private def writeState(file: os.Path, state: ReminderState): Unit =
    val parent = file / os.up
    Files.createDirectories(parent.toNIO)
    val tmp = parent / s".${file.last}.tmp-${UUID.randomUUID()}.tmp"
    try
      Files.writeString(tmp.toNIO, state.asJson.noSpaces, StandardCharsets.UTF_8)
      Files.move(tmp.toNIO, file.toNIO, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    finally Files.deleteIfExists(tmp.toNIO)

end TaskLedgerDueReminder
