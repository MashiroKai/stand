package nebflow.core.eventtask

import cats.effect.IO
import io.circe.parser.decode
import nebflow.core.project.{TaskLedgerData, TaskLedgerStore}
import nebflow.shared.PathUtil

/**
 * Engine-native event sources (ledger #5527).
 *
 * Adding a new built-in source costs three small edits:
 *   1. a `ConditionalProbeKind` case + `detectFromCondition` prefix (EventTaskModel.scala);
 *   2. an evaluator object (this file / ConditionEvaluators.scala) registered in
 *      `TaskConditionEvaluator.prefixed`;
 *   3. one wiring line in GatewayMain that calls `eventTaskService.onEngineEvent(...)`
 *      when the engine observes the state change (plus a fallback poll interval).
 * The evaluator owns the cursor semantics (state = persisted `conditionState` snapshot);
 * the service owns delivery, edge wrapper for level probes, audit and evidence.
 */
sealed trait EngineEvent

object EngineEvent:
  /** Task ledger status/phase transition (hooked on TaskLedgerStore.writeSync). */
  final case class LedgerChanged(taskId: String) extends EngineEvent

  /** Branch tip moved (land spool poke or fallback poll). */
  final case class GitTipChanged(repo: String, branch: String) extends EngineEvent

  /** Device online/offline roster changed (NebLink peer callback or fallback poll). */
  case object DevicePresenceChanged extends EngineEvent

/** One device's current presence (id + display name + online flag). */
final case class DevicePresence(deviceId: String, deviceName: String, online: Boolean)

/**
 * Presence data provider for the `device-online:` / `device-offline:` event source.
 * GatewayMain registers a provider backed by NeblinkService peers; tests inject a fake.
 * Unset / failing provider degrades to an empty roster (rule stays unmet, visible reason).
 */
object DevicePresenceProbe:
  @volatile private var provider: Option[() => IO[List[DevicePresence]]] = None

  def setProvider(p: Option[() => IO[List[DevicePresence]]]): Unit =
    provider = p

  def current(): IO[List[DevicePresence]] =
    provider match
      case None => IO.pure(Nil)
      case Some(fn) => fn().handleError(_ => Nil)

// ------------------------------------------------------------
// 内置事件源 1：任务台账变化（状态 / 阶段）
// 条件：task-ledger:<taskId>:status=<open|completed|closed>
//      task-ledger:<taskId>:phase=<phase>
//      task-ledger:<taskId>:change            （任意状态或阶段变化）
// 游标（conditionState）= 上次观察到的 "status|phase" 快照；首次观察只建基线不触发。
// 台账损坏 ⇒ Failed（fail-closed，不算成立）。
// ------------------------------------------------------------

object TaskLedgerEvaluator extends TaskConditionEvaluator:

  val Prefix = "task-ledger:"

  override def handles(condition: String): Boolean = condition.trim.startsWith(Prefix)

  final case class Parsed(taskId: String, selector: String)

  def parse(condition: String): Either[String, Parsed] =
    val rest = condition.trim.stripPrefix(Prefix)
    rest.split(":", 2).toList match
      case taskId :: selector :: Nil if taskId.trim.nonEmpty && selector.trim.nonEmpty =>
        val s = selector.trim
        if s == "change" || s.startsWith("status=") || s.startsWith("phase=") then Right(Parsed(taskId.trim, s))
        else Left(s"unknown task-ledger selector \"$s\" (use status=VALUE, phase=VALUE or change)")
      case _ =>
        Left("malformed task-ledger condition: expected task-ledger:<taskId>:status=VALUE|phase=VALUE|change")

  override def evaluate(taskId: String, conditionState: Option[String], condition: String): IO[ConditionOutcome] =
    parse(condition) match
      case Left(err) => IO.pure(ConditionOutcome(ConditionVerdict.Failed(err), None))
      case Right(parsed) =>
        val file = PathUtil.dataRoot / TaskLedgerStore.FileName
        if !os.exists(file) then
          IO.pure(
            ConditionOutcome(
              ConditionVerdict.Unmet,
              None,
              reason = Some(s"task ledger not found: $file")
            )
          )
        else
          IO.blocking(readLedger(parsed.taskId)).map {
            case Left(err) => ConditionOutcome(ConditionVerdict.Failed(err), None)
            case Right(None) =>
              ConditionOutcome(
                ConditionVerdict.Unmet,
                None,
                reason = Some(s"task #${parsed.taskId} not found in ledger")
              )
            case Right(Some(entry)) => evaluateEntry(parsed, conditionState, entry)
          }

  private final case class EntrySnapshot(id: String, title: String, status: String, phase: Option[String])

  /** Left = ledger unreadable/corrupt (fail-closed → Failed); Right(None) = task absent. */
  private def readLedger(taskId: String): Either[String, Option[EntrySnapshot]] =
    val file = PathUtil.dataRoot / TaskLedgerStore.FileName
    if !os.exists(file) then Right(None)
    else
      try
        decode[TaskLedgerData](os.read(file)) match
          case Left(err) => Left(s"task ledger corrupt: ${err.getMessage.take(200)}")
          case Right(data) =>
            Right(
              data.tasks
                .find(_.id == taskId)
                .map(t => EntrySnapshot(t.id, t.title, t.status, t.phase.map(_.trim).filter(_.nonEmpty)))
            )
      catch case e: Exception => Left(s"task ledger unreadable: ${e.getMessage}")

  private def evaluateEntry(parsed: Parsed, conditionState: Option[String], entry: EntrySnapshot): ConditionOutcome =
    val curSnap = s"${entry.status}|${entry.phase.getOrElse("")}"
    val curDesc = s"task #${entry.id} status=${entry.status} phase=${entry.phase.getOrElse("-")}"
    conditionState match
      case None =>
        // Baseline only — sentinel fires on changes after arming, never on first observe.
        ConditionOutcome(
          ConditionVerdict.Unmet,
          Some(curSnap),
          reason = Some(s"baseline recorded: $curDesc")
        )
      case Some(prev) =>
        val prevParts = prev.split("\\|", -1)
        val prevStatus = prevParts.headOption.getOrElse("")
        val prevPhase = prevParts.lift(1).getOrElse("")
        parsed.selector match
          case "change" =>
            if prev != curSnap then
              val oldDesc = s"status=$prevStatus phase=${if prevPhase.isEmpty then "-" else prevPhase}"
              ConditionOutcome(
                ConditionVerdict.Met,
                Some(curSnap),
                output =
                  Some(s"${entry.title}: $oldDesc -> status=${entry.status} phase=${entry.phase.getOrElse("-")}"),
                oldValue = Some(oldDesc),
                newValue = Some(s"status=${entry.status} phase=${entry.phase.getOrElse("-")}"),
                reason = Some(
                  s"task #${entry.id} (${entry.title}) changed: $oldDesc -> status=${entry.status} phase=${entry.phase.getOrElse("-")}"
                )
              )
            else ConditionOutcome(ConditionVerdict.Unmet, Some(curSnap), reason = Some(s"unchanged: $curDesc"))
          case s if s.startsWith("status=") =>
            val expected = s.stripPrefix("status=").trim
            val newMatch = entry.status == expected
            val oldMatch = prevStatus == expected
            if newMatch && !oldMatch then
              ConditionOutcome(
                ConditionVerdict.Met,
                Some(curSnap),
                output = Some(s"task #${entry.id} status: $prevStatus -> ${entry.status}"),
                oldValue = Some(s"status=$prevStatus"),
                newValue = Some(s"status=${entry.status}"),
                reason = Some(s"task #${entry.id} (${entry.title}) status $prevStatus -> ${entry.status}")
              )
            else
              ConditionOutcome(
                ConditionVerdict.Unmet,
                Some(curSnap),
                reason = Some(s"task #${entry.id} status=${entry.status} (expected $expected)")
              )
          case s if s.startsWith("phase=") =>
            val expected = s.stripPrefix("phase=").trim
            val newMatch = entry.phase.contains(expected)
            val oldMatch = prevPhase == expected
            if newMatch && !oldMatch then
              ConditionOutcome(
                ConditionVerdict.Met,
                Some(curSnap),
                output = Some(s"task #${entry.id} phase: ${if prevPhase.isEmpty then "-" else prevPhase} -> $expected"),
                oldValue = Some(s"phase=${if prevPhase.isEmpty then "-" else prevPhase}"),
                newValue = Some(s"phase=$expected"),
                reason = Some(
                  s"task #${entry.id} (${entry.title}) phase ${
                      if prevPhase.isEmpty then "-" else prevPhase
                    } -> $expected"
                )
              )
            else
              ConditionOutcome(
                ConditionVerdict.Unmet,
                Some(curSnap),
                reason = Some(s"task #${entry.id} phase=${entry.phase.getOrElse("-")} (expected $expected)")
              )
          case other =>
            ConditionOutcome(ConditionVerdict.Failed(s"unknown task-ledger selector: $other"), None)

end TaskLedgerEvaluator

// ------------------------------------------------------------
// 内置事件源 2：设备上线 / 下线
// 条件：device-online:<deviceId|deviceName>
//      device-offline:<deviceId|deviceName>
// 游标（conditionState）= "online" | "offline" | "unknown"；首次观察只建基线。
// ------------------------------------------------------------

object DeviceOnlineEvaluator extends TaskConditionEvaluator:

  val OnlinePrefix = "device-online:"
  val OfflinePrefix = "device-offline:"

  override def handles(condition: String): Boolean =
    val t = condition.trim
    t.startsWith(OnlinePrefix) || t.startsWith(OfflinePrefix)

  def parse(condition: String): Either[String, (String, Boolean)] =
    val t = condition.trim
    if t.startsWith(OnlinePrefix) then
      val target = t.stripPrefix(OnlinePrefix).trim
      if target.isEmpty then Left("device-online requires a device id or name")
      else Right((target, false))
    else if t.startsWith(OfflinePrefix) then
      val target = t.stripPrefix(OfflinePrefix).trim
      if target.isEmpty then Left("device-offline requires a device id or name")
      else Right((target, true))
    else Left(s"malformed device condition: ${t.take(80)}")

  override def evaluate(taskId: String, conditionState: Option[String], condition: String): IO[ConditionOutcome] =
    parse(condition) match
      case Left(err) => IO.pure(ConditionOutcome(ConditionVerdict.Failed(err), None))
      case Right((target, wantOffline)) =>
        DevicePresenceProbe.current().map { devices =>
          val wanted = target.toLowerCase
          devices.find(d => d.deviceId.equalsIgnoreCase(target) || d.deviceName.trim.toLowerCase == wanted) match
            case Some(dev) =>
              val state = if dev.online then "online" else "offline"
              val label = s"device ${dev.deviceName}(${dev.deviceId})"
              val prev = conditionState
              val matchedNew = if wantOffline then state == "offline" else state == "online"
              val matchedOld = prev.exists(p => if wantOffline then p == "offline" else p == "online")
              if prev.isEmpty then
                ConditionOutcome(
                  ConditionVerdict.Unmet,
                  Some(state),
                  reason = Some(s"baseline recorded: $label is $state")
                )
              else if matchedNew && !matchedOld then
                ConditionOutcome(
                  ConditionVerdict.Met,
                  Some(state),
                  output = Some(s"$label: ${prev.get} -> $state"),
                  oldValue = Some(prev.get),
                  newValue = Some(state),
                  reason = Some(s"$label ${prev.get} -> $state")
                )
              else ConditionOutcome(ConditionVerdict.Unmet, Some(state), reason = Some(s"$label is $state"))
            case None =>
              val prev = conditionState
              if wantOffline && prev.contains("online") then
                // Device disappeared from the roster after being online ⇒ offline transition.
                ConditionOutcome(
                  ConditionVerdict.Met,
                  Some("offline"),
                  output = Some(s"device $target: online -> offline (absent from roster)"),
                  oldValue = Some("online"),
                  newValue = Some("offline"),
                  reason = Some(s"device $target went offline (absent from roster)")
                )
              else
                ConditionOutcome(
                  ConditionVerdict.Unmet,
                  Some("unknown"),
                  reason = Some(s"device $target not in online roster")
                )
        }

end DeviceOnlineEvaluator
