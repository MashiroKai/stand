package nebflow.core.delegate

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.JsonObject
import io.circe.syntax.*
import nebflow.actor.{AgentCommand, AgentRecord, AgentStatus}
import nebflow.core.AgentRuntimePort
import nebflow.core.tools.BgNotifyDelivery
import nebflow.shared.{Defaults, NebflowLogger}

/**
 * DelegateStandbyWatch —— 待命停靠的**阈值看护**（finish-waiting-standby-care 阶段 1）.
 *
 * 背景：`Finish(waiting)` 后会话停靠在 `DelegateRegistry.Record.standbySince` 上，
 * 任务行保持 running，唯一的唤醒腿是 `Mail(address="delegate:<id>")`。看护判读**不读**
 * `AgentStatus.Waiting`（该枚举没有生产写入点，待命会话状态是 Idle），改读盘上的
 * `standbySince` + 活体 agentRegistry 的 Idle 状态。
 *
 * 只做两件事（幂等升级给 root，**绝不动** delegate 状态、绝不向待命会话注入）：
 *   - 待命超阈值（缺省 4h，`nebflow.delegate.standby.overdueMs`）⇒ `standby-overdue`；
 *   - TTL 临近（缺省提前 12h，`nebflow.delegate.standby.ttlWarnLeadMs`）⇒ `standby-ttl-warning`。
 *
 * 判读前提：`standbySince` 在场 ∧ 未冻结 ∧ 未置顶 ∧ 未 settled ∧ 活体 Idle
 * （actor 活 + status == Idle）。活体 Processing（Mail 已唤醒正在跑）与 actor 已死
 * （归复活/收殓/TTL 链）不在本看护范围。
 */
object DelegateStandbyWatch:

  private val logger = NebflowLogger.forName("stand.core.delegate.standby-watch")

  /** waitUntil 过点后的宽限（ms）；过点仍待命即视为逾期。 */
  val WaitUntilGraceMs: Long = 5L * 60L * 1000L

  final case class Cfg(
    overdueMs: Long = Defaults.DelegateStandbyOverdueMs,
    ttlWarnLeadMs: Long = Defaults.DelegateStandbyTtlWarnLeadMs,
    ttlMs: Long = Defaults.DelegateTerminalTtlMs,
    waitUntilGraceMs: Long = WaitUntilGraceMs
  )

  /** 纯判读结果（`None` = 本拍无动作）。 */
  sealed trait Verdict

  object Verdict:
    case object None extends Verdict
    final case class Overdue(ageMs: Long) extends Verdict
    final case class TtlWarning(ageMs: Long, remainingMs: Long) extends Verdict
  end Verdict

  /**
   * 纯判读（spec 判红锚；零 IO）。前提不满足一律 `None`。
   *
   * 次序：TTL 临近优先于 overdue —— 待命期在 6.5d 时 overdue 早已发出，此时的
   * 有效升级是 TTL 预警（两类各一条，按 kind 幂等）。
   */
  def verdict(rec: DelegateRegistry.Record, liveIdle: Boolean, nowMs: Long, cfg: Cfg): Verdict =
    rec.standbySince match
      case None => Verdict.None
      case Some(since) =>
        if rec.frozenSince.isDefined || rec.pinnedAt.isDefined || !liveIdle || DelegateVisibility.settledOf(rec) then
          Verdict.None
        else
          val age = math.max(0L, nowMs - since)
          val remaining = cfg.ttlMs - age
          if cfg.ttlMs > 0L && remaining <= cfg.ttlWarnLeadMs then Verdict.TtlWarning(age, remaining)
          else if isOverdue(since, rec.waitUntil, nowMs, cfg) then Verdict.Overdue(age)
          else Verdict.None

  private def isOverdue(since: Long, waitUntil: Option[Long], nowMs: Long, cfg: Cfg): Boolean =
    val byAge = since + cfg.overdueMs
    waitUntil match
      case None => nowMs >= byAge
      case Some(wu) =>
        // waitUntil 过点仍待命 ⇒ 立刻逾期；waitUntil 在未来则按 waitUntil+宽限 推后。
        wu + cfg.waitUntilGraceMs <= nowMs || nowMs >= math.max(byAge, wu + cfg.waitUntilGraceMs)

  private def detailHead(rec: DelegateRegistry.Record): String =
    rec.reportDetail.getOrElse("").trim.take(200)

  /**
   * 档上扫描（挂 `TaskStuckWatcher.scan` 尾部，30s 拍，零新增定时器）。
   * `sent` = 进程内去重：delegateId → (standbySince, 已发 kind 集)；重启丢内存由
   * correlationId（`delegateId + standbySince`）在 root 侧幂等吸收。
   */
  def scan(
    resources: AgentRuntimePort,
    nowMs: Long,
    sent: Ref[IO, Map[String, (Long, Set[String])]] = Ref.unsafe(Map.empty),
    cfg: Cfg = Cfg()
  ): IO[Unit] =
    if !Defaults.DelegateStandbyWatchEnabled then IO.unit
    else
      IO.blocking(DelegateRegistry.list()).attempt.flatMap {
        case Left(e) =>
          logger.warn(s"[standby-watch] registry read failed: ${e.getMessage}")
        case Right(all) =>
          val eligible = all.filter(r => r.standbySince.isDefined && r.frozenSince.isEmpty && r.pinnedAt.isEmpty)
          resources.agentRegistry.get.flatMap { liveMap =>
            eligible.traverse_(rec => inspect(resources, rec, liveMap, nowMs, sent, cfg))
          }
      }

  private def inspect(
    resources: AgentRuntimePort,
    rec: DelegateRegistry.Record,
    liveMap: Map[String, AgentRecord],
    nowMs: Long,
    sent: Ref[IO, Map[String, (Long, Set[String])]],
    cfg: Cfg
  ): IO[Unit] =
    liveIdleOf(resources, rec.id, liveMap).flatMap { liveIdle =>
      verdict(rec, liveIdle, nowMs, cfg) match
        case Verdict.None => IO.unit
        case Verdict.Overdue(ageMs) =>
          emit(resources, rec, nowMs, sent, "overdue", "standby-overdue", ageMs, None, cfg)
        case Verdict.TtlWarning(ageMs, remainingMs) =>
          emit(resources, rec, nowMs, sent, "ttl-warning", "standby-ttl-warning", ageMs, Some(remainingMs), cfg)
    }

  private def liveIdleOf(
    resources: AgentRuntimePort,
    id: String,
    liveMap: Map[String, AgentRecord]
  ): IO[Boolean] =
    liveMap.get(id) match
      case Some(agent) if agent.status == AgentStatus.Idle =>
        DelegateLiveness.isRefLive(resources.actorSystem, agent.ref)
      case _ => IO.pure(false)

  private def emit(
    resources: AgentRuntimePort,
    rec: DelegateRegistry.Record,
    nowMs: Long,
    sent: Ref[IO, Map[String, (Long, Set[String])]],
    kind: String,
    eventType: String,
    ageMs: Long,
    remainingMs: Option[Long],
    cfg: Cfg
  ): IO[Unit] =
    val since = rec.standbySince.getOrElse(0L)
    sent.get.flatMap { m =>
      val (trackedSince, kinds) = m.getOrElse(rec.id, (0L, Set.empty[String]))
      val already = trackedSince == since && kinds.contains(kind)
      if already then IO.unit
      else
        val fallback = if rec.parentSessionId.trim.nonEmpty then rec.parentSessionId else ""
        BgNotifyDelivery
          .resolveRootSessionId(Some(resources.agentRegistry), rec.id, fallback)
          .flatMap { rootId =>
            val event = buildEvent(rec, since, ageMs, remainingMs, eventType, kind, cfg)
            val delivered: IO[Boolean] =
              if rootId.trim.isEmpty then
                logger
                  .warn(s"[standby-watch] no responsible session for '${rec.id}' — $eventType dropped with this line")
                  .as(false)
              else
                BgNotifyDelivery
                  .deliverToRootOrInbox(Some(resources.actorSystem), Some(resources.agentRegistry), rootId, event)
                  .map(_ != BgNotifyDelivery.Route.Undeliverable)
                  .handleErrorWith(e =>
                    logger
                      .warn(s"[standby-watch] $eventType delivery failed for '${rec.id}': ${e.getMessage}")
                      .as(false)
                  )
            delivered.flatMap { ok =>
              if !ok then IO.unit
              else
                sent.update { cur =>
                  val (curSince, curKinds) = cur.getOrElse(rec.id, (0L, Set.empty[String]))
                  val nextKinds = if curSince == since then curKinds + kind else Set(kind)
                  cur.updated(rec.id, (since, nextKinds))
                }
            }
          }
    }

  private def buildEvent(
    rec: DelegateRegistry.Record,
    since: Long,
    ageMs: Long,
    remainingMs: Option[Long],
    eventType: String,
    kind: String,
    cfg: Cfg
  ): AgentCommand.ExternalEvent =
    val detail = detailHead(rec)
    val ageText = durationText(ageMs)
    val head =
      if kind == "ttl-warning" then
        val remainText = remainingMs.map(remaining => durationText(math.max(0L, remaining))).getOrElse("?")
        s"[standby-care] delegate '${rec.id}' has been parked on standby for $ageText (since $since). " +
          s"Terminal TTL cleanup is due in about $remainText.\n" +
          s"Waiting reason (reportDetail): ${if detail.nonEmpty then detail else "(none)"}\n" +
          s"Wake address: delegate:${rec.id} (a Mail to this address wakes it; this event does NOT wake it)"
      else
        s"[standby-care] delegate '${rec.id}' has been parked on standby for $ageText (since $since).\n" +
          s"Waiting reason (reportDetail): ${if detail.nonEmpty then detail else "(none)"}\n" +
          s"Wake address: delegate:${rec.id} (a Mail to this address wakes it; this event does NOT wake it)"
    val reminder =
      if kind == "ttl-warning" then
        s"""<system-reminder>
           |This is a standby TTL pre-warning escalation: the parked delegate record/row will be physically cleaned at the next boot sweep unless it is released now.
           |The delegate will only be woken by Mail(address="delegate:${rec.id}").
           |Decide: release it (send Mail), keep it queued, or cancel it. Do not re-dispatch the same task.
           |</system-reminder>""".stripMargin
      else s"""<system-reminder>
           |This is a standby-overdue escalation: the delegate will only be woken by Mail(address="delegate:${rec.id}").
           |Decide: release it (send Mail), keep it queued, or cancel it. Do not re-dispatch the same task.
           |</system-reminder>""".stripMargin
    val waitLines =
      List(
        rec.waitFor.map(wf => s"waitFor: $wf"),
        rec.waitUntil.map(wu => s"waitUntil: $wu")
      ).flatten
        .mkString("\n")
    val waitBlock = if waitLines.nonEmpty then "\n" + waitLines else ""
    val payload = head + waitBlock + "\n" + reminder
    val metadata = JsonObject(
      "delegateId" -> rec.id.asJson,
      "standbySince" -> since.asJson,
      "ageMs" -> ageMs.asJson,
      "taskId" -> rec.taskId.asJson,
      "parentSessionId" -> rec.parentSessionId.asJson,
      "waitDetailHead" -> detail.asJson,
      "wakeAddress" -> s"delegate:${rec.id}".asJson,
      "waitFor" -> rec.waitFor.asJson,
      "waitUntil" -> rec.waitUntil.asJson
    )
    AgentCommand.ExternalEvent(
      source = "standby-care",
      eventType = eventType,
      payload = payload,
      metadata = metadata,
      correlationId = Some(s"$eventType:${rec.id}:$since")
    )

  private def durationText(ms: Long): String =
    val minutes = ms / 60000L
    if minutes >= 60L then s"${minutes / 60L}h${minutes % 60L}m" else s"${minutes}m"

end DelegateStandbyWatch
