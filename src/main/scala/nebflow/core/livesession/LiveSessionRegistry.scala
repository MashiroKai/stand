package nebflow.core.livesession

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

import scala.collection.mutable.ArrayBuffer
import scala.jdk.CollectionConverters.*

/** Authoritative process-local state machine for unified BU / CU live sessions (R1–R8). */
final class LiveSessionRegistry(
  now: () => Long = () => System.currentTimeMillis(),
  maxAuditEntries: Int = 512,
  cuActiveTtlMs: Long = 90_000L,
  buActiveTtlMs: Long = 120_000L
):

  private final case class ScopeKey(
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String
  )

  private final case class ActiveLease(
    leaseId: String,
    owner: String,
    origin: TakeoverOrigin,
    requestId: String,
    inputEnabled: Boolean
  )

  private final class TargetSlot(val key: ScopeKey):
    var generation: Long = 0L
    var owner: String = ""
    var agentName: Option[String] = None
    var title: String = ""
    var redactedUrl: Option[String] = None
    var connection: ConnectionState = ConnectionState.Closed
    var controller: ControllerState = ControllerState.Idle
    var pendingAskHostId: Option[String] = None
    var canObserve: Boolean = false
    var canTakeover: Boolean = false
    var unsupportedReason: Option[String] = None
    var inFlightWrites: Int = 0
    var lastActiveAtMs: Long = 0L
    var activeLease: Option[ActiveLease] = None
    val settledLeaseIds: ArrayBuffer[String] = ArrayBuffer.empty

  private val nextGen = new AtomicLong(1L)
  private val slots = new ConcurrentHashMap[ScopeKey, TargetSlot]()
  private val auditRing = new ArrayBuffer[LiveSessionAuditEvent]()

  private def slotFor(key: ScopeKey): TargetSlot =
    slots.computeIfAbsent(key, k => new TargetSlot(k))

  private def recordAudit(
    slot: TargetSlot,
    action: String,
    from: ControllerState,
    to: ControllerState,
    reasonCode: Option[String] = None
  ): Unit =
    val ev = LiveSessionAuditEvent(
      timestampMs = now(),
      kind = slot.key.kind,
      taskSessionId = slot.key.taskSessionId,
      deviceId = slot.key.deviceId,
      targetKey = slot.key.targetKey,
      generation = slot.generation,
      action = action,
      fromController = from,
      toController = to,
      connection = slot.connection,
      reasonCode = reasonCode
    )
    auditRing.synchronized {
      if auditRing.size >= maxAuditEntries then auditRing.remove(0)
      auditRing += ev
    }

  def recentAuditEvents(): List[LiveSessionAuditEvent] =
    auditRing.synchronized { auditRing.toList }

  /** Register or refresh a live target. Closed targets get a new monotonic generation on re-registration (R2/R7). */
  def registerTarget(
    owner: String,
    taskSessionId: String,
    kind: LiveKind,
    deviceId: String,
    targetKey: String,
    agentName: Option[String],
    title: String,
    redactedUrl: Option[String] = None,
    pendingAskHostId: Option[String] = None,
    canObserve: Boolean = true,
    canTakeover: Boolean = true,
    unsupportedReason: Option[String] = None,
    agentActive: Boolean = true,
    touchActive: Boolean = true
  ): TargetIdentity =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    val slot = slotFor(key)
    slot.synchronized {
      val wasClosed = slot.connection == ConnectionState.Closed || slot.generation == 0L || slot.owner != owner
      if wasClosed then
        slot.generation = nextGen.getAndIncrement()
        slot.owner = owner
        slot.activeLease = None
        slot.lastActiveAtMs = 0L
        val prev = slot.controller
        slot.controller = if agentActive then ControllerState.Agent else ControllerState.Idle
        slot.connection = ConnectionState.Live
        recordAudit(slot, "register", prev, slot.controller)
      else if slot.connection == ConnectionState.Disconnected || slot.connection == ConnectionState.LastFrame then
        slot.connection = ConnectionState.Live
      slot.agentName = agentName
      slot.title = title
      slot.redactedUrl = redactedUrl
      slot.pendingAskHostId = pendingAskHostId
      slot.canObserve = canObserve
      slot.canTakeover = canTakeover && pendingAskHostId.isDefined
      slot.unsupportedReason = unsupportedReason
      // 「查看」按需出现（#5102）：只有真正有动词在跑/刷新时写活跃钟；轮询登记（touchActive=false）
      // 不得把常开页签永久标成活跃，否则按钮永不消失。
      if touchActive then slot.lastActiveAtMs = now()
      TargetIdentity(owner, taskSessionId, kind, deviceId, targetKey, slot.generation)
    }

  private def activeTtlMs(kind: LiveKind): Long = kind match
    case LiveKind.Cu => cuActiveTtlMs
    case LiveKind.Bu => buActiveTtlMs

  private def isSlotActive(slot: TargetSlot, atMs: Long): Boolean =
    slot.connection != ConnectionState.Closed &&
      (slot.inFlightWrites > 0 ||
        slot.pendingAskHostId.isDefined ||
        (slot.lastActiveAtMs > 0L && atMs - slot.lastActiveAtMs <= activeTtlMs(slot.key.kind)))

  /** 刷新单个目标的活跃钟（动词开始/结束调用）。返回目标是否存在且未关闭。 */
  def touchActive(
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String
  ): Boolean =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)) match
      case None => false
      case Some(slot) =>
        slot.synchronized {
          if slot.connection == ConnectionState.Closed || slot.generation == 0L then false
          else
            slot.lastActiveAtMs = now()
            true
        }

  /** 按 targetKey 前缀刷新某会话下所有未关闭目标的活跃钟（BU 浏览器动词）。返回命中数。 */
  def touchByPrefix(
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKeyPrefix: String
  ): Int =
    var n = 0
    slots.values().asScala.foreach { slot =>
      slot.synchronized {
        if slot.key.kind == kind &&
          slot.key.taskSessionId == taskSessionId &&
          (deviceId.isEmpty || slot.key.deviceId == deviceId) &&
          slot.key.targetKey.startsWith(targetKeyPrefix) &&
          slot.connection != ConnectionState.Closed &&
          slot.generation > 0L
        then
          slot.lastActiveAtMs = now()
          n += 1
      }
    }
    n

  private def invalidateSlot(slot: TargetSlot, reasonCode: String): Boolean =
    slot.synchronized {
      if slot.generation == 0L || slot.connection == ConnectionState.Closed then false
      else
        val prev = slot.controller
        slot.activeLease = slot.activeLease.map(_.copy(inputEnabled = false))
        slot.connection = ConnectionState.Closed
        slot.controller = ControllerState.Idle
        slot.pendingAskHostId = None
        slot.lastActiveAtMs = 0L
        recordAudit(slot, "invalidate", prev, slot.controller, Some(reasonCode))
        true
    }

  /** 按 (kind, targetKey) 精确失效（不依赖 owner/taskSessionId；BU 页签关闭路径使用）。 */
  def invalidateByTargetKey(kind: LiveKind, targetKey: String, reasonCode: String = "TARGET_CLOSED"): Int =
    var n = 0
    slots.values().asScala.foreach { slot =>
      if slot.key.kind == kind && slot.key.targetKey == targetKey then
        if invalidateSlot(slot, reasonCode) then n += 1
    }
    n

  /** 按 targetKey 前缀失效（BU 浏览器会话关闭：`<bSession>:` 覆盖其全部页签）。 */
  def invalidateByTargetPrefix(kind: LiveKind, targetKeyPrefix: String, reasonCode: String = "TARGET_CLOSED"): Int =
    var n = 0
    slots.values().asScala.foreach { slot =>
      if slot.key.kind == kind && slot.key.targetKey.startsWith(targetKeyPrefix) then
        if invalidateSlot(slot, reasonCode) then n += 1
    }
    n

  /** 会话终态批量失效（该 taskSessionId 下全部目标）。 */
  def invalidateForTaskSession(taskSessionId: String, reasonCode: String = "SESSION_ENDED"): Int =
    var n = 0
    slots.values().asScala.foreach { slot =>
      if slot.key.taskSessionId == taskSessionId then if invalidateSlot(slot, reasonCode) then n += 1
    }
    n

  /** Mark target gone/closed; revokes input immediately and prevents stale follow (R2/R7). */
  def invalidateTarget(
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String,
    reasonCode: String = "TARGET_CLOSED"
  ): Unit =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)).foreach { slot =>
      slot.synchronized {
        invalidateSlot(slot, reasonCode)
      }
    }

  /** Record a sanitized audit event when a read-only observer attempts to send input (R3/A8). */
  def auditInputRejected(
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String,
    reasonCode: String = TakeoverRejectReason.ReadonlyObserver.code
  ): Unit =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)).foreach { slot =>
      slot.synchronized {
        recordAudit(slot, "input_rejected", slot.controller, slot.controller, Some(reasonCode))
      }
    }

  /** Enumerate only authorized live/paused targets for the given owner (R1/A5). */
  def listForOwner(owner: String, taskSessionFilter: Option[Set[String]] = None): List[LiveSessionSummary] =
    slots
      .values()
      .asScala
      .iterator
      .flatMap { slot =>
        slot.synchronized {
          val ownerMatches = slot.owner.nonEmpty && slot.owner == owner
          val sessionMatches = taskSessionFilter.forall(_.contains(slot.key.taskSessionId))
          val visible = slot.generation > 0L && slot.connection != ConnectionState.Closed
          if ownerMatches && sessionMatches && visible then
            Some(
              LiveSessionSummary(
                identity = TargetIdentity(
                  slot.owner,
                  slot.key.taskSessionId,
                  slot.key.kind,
                  slot.key.deviceId,
                  slot.key.targetKey,
                  slot.generation
                ),
                agentName = slot.agentName,
                title = slot.title,
                redactedUrl = slot.redactedUrl,
                connection = slot.connection,
                controller = slot.controller,
                pendingAskHostId = slot.pendingAskHostId,
                canObserve = slot.canObserve,
                canTakeover = slot.canTakeover,
                unsupportedReason = slot.unsupportedReason
              )
            )
          else None
        }
      }
      .toList
      .sortBy(s => (s.identity.taskSessionId, s.identity.kind.wire, s.identity.targetKey))

  /**
   * 「查看」按需出现投影（#5102 · 设计稿 §2.2）：与 [[listForOwner]] 同 owner / 会话范围，
   * 额外给出 active（活跃钟/在途写/待接管请求）与 viewable（canObserve && live）两个谓词。
   */
  def liveViewForOwner(owner: String, taskSessionFilter: Option[Set[String]] = None): LiveViewProjection =
    val atMs = now()
    val targets = slots
      .values()
      .asScala
      .iterator
      .flatMap { slot =>
        slot.synchronized {
          val ownerMatches = slot.owner.nonEmpty && slot.owner == owner
          val sessionMatches = taskSessionFilter.forall(_.contains(slot.key.taskSessionId))
          val visible = slot.generation > 0L && slot.connection != ConnectionState.Closed
          if ownerMatches && sessionMatches && visible then
            val viewable = slot.canObserve && slot.connection == ConnectionState.Live
            val active = isSlotActive(slot, atMs)
            val (session, tabId) = slot.key.kind match
              case LiveKind.Bu =>
                val idx = slot.key.targetKey.indexOf(':')
                if idx > 0 then
                  (
                    Some(slot.key.targetKey.substring(0, idx)),
                    Some(slot.key.targetKey.substring(idx + 1)).filter(_.nonEmpty)
                  )
                else (Some(slot.key.targetKey), None)
              case LiveKind.Cu => (None, None)
            Some(
              LiveViewTarget(
                kind = slot.key.kind,
                taskSessionId = slot.key.taskSessionId,
                deviceId = slot.key.deviceId,
                targetKey = slot.key.targetKey,
                generation = slot.generation,
                stableId = TargetIdentity(
                  slot.owner,
                  slot.key.taskSessionId,
                  slot.key.kind,
                  slot.key.deviceId,
                  slot.key.targetKey,
                  slot.generation
                ).stableId,
                label = if slot.title.nonEmpty then slot.title else slot.key.targetKey,
                title = slot.title,
                agentName = slot.agentName,
                url = slot.redactedUrl,
                session = session,
                tabId = tabId,
                active = active,
                viewable = viewable,
                canObserve = slot.canObserve,
                connection = slot.connection,
                controller = slot.controller
              )
            )
          else None
        }
      }
      .toList
      .sortBy(t => (t.kind.wire, t.taskSessionId, t.targetKey))
    val activeViewable = targets.filter(t => t.active && t.viewable)
    LiveViewProjection(
      visible = activeViewable.nonEmpty,
      count = activeViewable.size,
      kinds = activeViewable.map(_.kind.wire).distinct.sorted,
      targets = targets
    )

  /** Read-only observation check: never acquires a write lease and never pauses the agent (R3). */
  def authorizeObserver(
    owner: String,
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String,
    generation: Option[Long] = None
  ): Either[TakeoverRejectReason, LiveSessionSummary] =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)) match
      case None => Left(TakeoverRejectReason.TargetGone)
      case Some(slot) =>
        slot.synchronized {
          if slot.connection == ConnectionState.Closed || slot.generation == 0L then
            Left(TakeoverRejectReason.TargetGone)
          else if slot.owner != owner then Left(TakeoverRejectReason.Unauthorized)
          else if generation.exists(_ != slot.generation) then Left(TakeoverRejectReason.GenerationMismatch)
          else if !slot.canObserve then Left(TakeoverRejectReason.Unsupported)
          else
            Right(
              LiveSessionSummary(
                identity = TargetIdentity(
                  slot.owner,
                  slot.key.taskSessionId,
                  slot.key.kind,
                  slot.key.deviceId,
                  slot.key.targetKey,
                  slot.generation
                ),
                agentName = slot.agentName,
                title = slot.title,
                redactedUrl = slot.redactedUrl,
                connection = slot.connection,
                controller = slot.controller,
                pendingAskHostId = slot.pendingAskHostId,
                canObserve = slot.canObserve,
                canTakeover = slot.canTakeover,
                unsupportedReason = slot.unsupportedReason
              )
            )
        }

  /** Agent write gate: enter before mutating target; refused while Human or Paused (R5). */
  def enterAgentWrite(
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String
  ): Either[String, Unit] =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    val slot = slotFor(key)
    slot.synchronized {
      slot.controller match
        case ControllerState.Human => Left("作者正在接管，禁止代理写入")
        case ControllerState.Paused => Left("会话处于暂停待确认状态，禁止代理写入")
        case _ =>
          slot.inFlightWrites += 1
          Right(())
    }

  def exitAgentWrite(
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String
  ): Unit =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)).foreach { slot =>
      slot.synchronized {
        if slot.inFlightWrites > 0 then slot.inFlightWrites -= 1
      }
    }

  /** Request takeover (AskHost-only). Rejects unrequested or mismatched takeover attempts (R4/R5). */
  def requestTakeover(
    owner: String,
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String,
    generation: Long,
    origin: TakeoverOrigin,
    requestId: String
  ): Either[TakeoverRejectReason, TakeoverGrant] =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)) match
      case None => Left(TakeoverRejectReason.TargetGone)
      case Some(slot) =>
        slot.synchronized {
          if slot.connection == ConnectionState.Closed || slot.generation == 0L then
            Left(TakeoverRejectReason.TargetGone)
          else if slot.owner != owner then Left(TakeoverRejectReason.Unauthorized)
          else if slot.generation != generation then Left(TakeoverRejectReason.GenerationMismatch)
          else if origin != TakeoverOrigin.AskHost || !slot.pendingAskHostId.contains(requestId) then
            Left(TakeoverRejectReason.Unauthorized)
          else if !slot.canTakeover then Left(TakeoverRejectReason.Unsupported)
          else if slot.connection == ConnectionState.Disconnected then Left(TakeoverRejectReason.Disconnected)
          else if slot.inFlightWrites > 0 then Left(TakeoverRejectReason.InFlightAgentWrite)
          else
            val effectiveOrigin = TakeoverOrigin.AskHost
            val effectiveReqId = requestId
            val boundExisting = true

            slot.activeLease match
              case Some(existing) if existing.requestId == effectiveReqId && slot.controller == ControllerState.Human =>
                // Same request already holds the lease — reject duplicate second writer (R5/A4).
                Left(TakeoverRejectReason.TargetBusy)
              case Some(_) =>
                Left(TakeoverRejectReason.TargetBusy)
              case None =>
                val prev = slot.controller
                val leaseId = UUID.randomUUID().toString
                slot.activeLease =
                  Some(ActiveLease(leaseId, owner, effectiveOrigin, effectiveReqId, inputEnabled = true))
                slot.controller = ControllerState.Human
                recordAudit(slot, "takeover_begin", prev, slot.controller, Some(effectiveOrigin.wire))
                Right(
                  TakeoverGrant(
                    leaseId = leaseId,
                    identity = TargetIdentity(owner, taskSessionId, kind, deviceId, targetKey, slot.generation),
                    origin = effectiveOrigin,
                    requestId = effectiveReqId,
                    boundExistingAskHost = boundExisting
                  )
                )
        }

  /** Authorize a human input frame; rejects observers, stale generations, disconnected, paused, or wrong lease (R3/R5/A5). */
  def authorizeInput(
    owner: String,
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String,
    generation: Long,
    leaseId: String
  ): Either[TakeoverRejectReason, Unit] =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)) match
      case None => Left(TakeoverRejectReason.TargetGone)
      case Some(slot) =>
        slot.synchronized {
          if slot.connection == ConnectionState.Closed then Left(TakeoverRejectReason.TargetGone)
          else if slot.owner != owner then Left(TakeoverRejectReason.Unauthorized)
          else if slot.generation != generation then Left(TakeoverRejectReason.GenerationMismatch)
          else if slot.connection != ConnectionState.Live then Left(TakeoverRejectReason.Disconnected)
          else if slot.controller != ControllerState.Human then Left(TakeoverRejectReason.Unauthorized)
          else
            slot.activeLease match
              case Some(l) if l.leaseId == leaseId && l.inputEnabled && l.owner == owner => Right(())
              case _ => Left(TakeoverRejectReason.Unauthorized)
        }

  /** Disconnect / stream stall: immediately revoke input; hold Paused if takeover was active so agent cannot double-write (R7). */
  def onDisconnect(
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String,
    lastFrameAvailable: Boolean = true
  ): Unit =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)).foreach { slot =>
      slot.synchronized {
        val prev = slot.controller
        slot.activeLease = slot.activeLease.map(_.copy(inputEnabled = false))
        slot.connection = if lastFrameAvailable then ConnectionState.LastFrame else ConnectionState.Disconnected
        if prev == ControllerState.Human then slot.controller = ControllerState.Paused
        recordAudit(slot, "disconnect", prev, slot.controller, Some(slot.connection.wire))
      }
    }

  /** Re-verify ownership and generation after disconnect to resume human control (R7). */
  def reconnectTakeover(
    owner: String,
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String,
    generation: Long,
    leaseId: String
  ): Either[TakeoverRejectReason, Unit] =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)) match
      case None => Left(TakeoverRejectReason.TargetGone)
      case Some(slot) =>
        slot.synchronized {
          if slot.connection == ConnectionState.Closed then Left(TakeoverRejectReason.TargetGone)
          else if slot.owner != owner then Left(TakeoverRejectReason.Unauthorized)
          else if slot.generation != generation then Left(TakeoverRejectReason.GenerationMismatch)
          else if !slot.canTakeover then Left(TakeoverRejectReason.Unsupported)
          else
            slot.activeLease match
              case Some(l) if l.leaseId == leaseId && l.owner == owner && slot.controller == ControllerState.Paused =>
                val prev = slot.controller
                slot.connection = ConnectionState.Live
                slot.controller = ControllerState.Human
                slot.activeLease = Some(l.copy(inputEnabled = true))
                recordAudit(slot, "takeover_reconnect", prev, slot.controller)
                Right(())
              case _ => Left(TakeoverRejectReason.Unauthorized)
        }

  /** Hand back control: revoke human input first, check recoverability and task liveness, idempotent (R6). */
  def handback(
    owner: String,
    kind: LiveKind,
    taskSessionId: String,
    deviceId: String,
    targetKey: String,
    leaseId: String,
    targetRecoverable: Boolean,
    taskAlive: Boolean
  ): Either[TakeoverRejectReason, HandbackOutcome] =
    val key = ScopeKey(kind, taskSessionId, deviceId, targetKey)
    Option(slots.get(key)) match
      case None => Left(TakeoverRejectReason.TargetGone)
      case Some(slot) =>
        slot.synchronized {
          if slot.owner != owner then Left(TakeoverRejectReason.Unauthorized)
          else if slot.settledLeaseIds.contains(leaseId) then Right(HandbackOutcome.AlreadySettled)
          else
            slot.activeLease match
              case None => Left(TakeoverRejectReason.Unauthorized)
              case Some(lease) if lease.leaseId != leaseId => Left(TakeoverRejectReason.Unauthorized)
              case Some(lease) =>
                val prev = slot.controller
                // Step 1: revoke human input immediately before any recovery check.
                slot.activeLease = Some(lease.copy(inputEnabled = false))
                if !taskAlive then
                  slot.activeLease = None
                  slot.settledLeaseIds += leaseId
                  slot.connection = ConnectionState.Closed
                  slot.controller = ControllerState.Idle
                  recordAudit(slot, "handback_closed_task", prev, slot.controller)
                  Right(HandbackOutcome.ClosedFinishedTask(lease.origin, lease.requestId))
                else if !targetRecoverable then
                  slot.controller = ControllerState.Paused
                  recordAudit(slot, "handback_kept_paused", prev, slot.controller, Some("TARGET_UNRECOVERABLE"))
                  Right(HandbackOutcome.KeptPaused("目标不可恢复，保持暂停待所有者处理"))
                else
                  slot.activeLease = None
                  slot.settledLeaseIds += leaseId
                  slot.controller = ControllerState.Agent
                  if slot.pendingAskHostId.contains(lease.requestId) then slot.pendingAskHostId = None
                  recordAudit(slot, "handback_resumed", prev, slot.controller, Some(lease.origin.wire))
                  Right(HandbackOutcome.Resumed(lease.origin, lease.requestId))
        }

  /** Rollback / feature-disable: immediately revoke all active human write authorizations for the given kind (R8/A8). */
  def revokeAllTakeovers(kindOpt: Option[LiveKind] = None, reasonCode: String = "FEATURE_DISABLED"): Int =
    var revoked = 0
    slots.values().asScala.foreach { slot =>
      slot.synchronized {
        if kindOpt.forall(_ == slot.key.kind) && slot.activeLease.isDefined then
          val prev = slot.controller
          slot.activeLease.foreach(l => slot.settledLeaseIds += l.leaseId)
          slot.activeLease = None
          slot.controller = ControllerState.Paused
          slot.canTakeover = false
          recordAudit(slot, "revoke_all", prev, slot.controller, Some(reasonCode))
          revoked += 1
      }
    }
    revoked
