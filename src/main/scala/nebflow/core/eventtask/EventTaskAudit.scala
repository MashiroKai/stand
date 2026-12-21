package nebflow.core.eventtask

import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, StandardOpenOption}
import java.time.{Instant, ZoneId}
import java.time.format.DateTimeFormatter

/**
 * Append-only JSONL audit of every condition check (met or not, including failures and
 * timeouts) — ledger #5527. One line per check: time, rule id, result, reason.
 *
 * Failure policy: an audit write failure is logged and swallowed (it must never stop the
 * scheduler); the in-memory visual record (process log + task fields) remains authoritative.
 * When the file exceeds [[MaxBytes]] it rotates once to `<file>.1` (keeping one old file).
 */
final case class EventTaskAuditRow(
  ts: Long,
  taskId: String,
  probeKind: String,
  condition: String,
  result: String,
  reason: String,
  fired: Boolean,
  origin: String,
  checksSinceTrigger: Int
)

object EventTaskAudit:

  private val logger = NebflowLogger.forName("stand.eventtask.audit")

  private val timeFmt =
    DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss").withZone(ZoneId.systemDefault())

  val MaxBytes: Long = 2L * 1024 * 1024
  val MaxConditionChars: Int = 200
  val MaxReasonChars: Int = 500

  private val monitor = new Object

  def append(path: os.Path, row: EventTaskAuditRow): Unit =
    monitor.synchronized {
      try
        os.makeDir.all(path / os.up)
        if os.exists(path) && os.size(path) > MaxBytes then
          val rotated = os.Path(path.toString + ".1")
          try os.move(path, rotated, replaceExisting = true, createFolders = true)
          catch case _: Exception => ()
        val line = toJson(row).noSpaces + "\n"
        Files.write(
          path.toNIO,
          line.getBytes(StandardCharsets.UTF_8),
          StandardOpenOption.CREATE,
          StandardOpenOption.WRITE,
          StandardOpenOption.APPEND
        )
        ()
      catch
        case e: Exception =>
          logger.warnSync(s"audit append failed (${path}): ${e.getMessage}")
    }

  private def clip(s: String, max: Int): String =
    val flat = s.replaceAll("\\s+", " ").trim
    if flat.length <= max then flat else flat.take(max) + "…"

  def toJson(row: EventTaskAuditRow): Json =
    Json.obj(
      "ts" -> row.ts.asJson,
      "time" -> timeFmt.format(Instant.ofEpochMilli(row.ts)).asJson,
      "taskId" -> row.taskId.asJson,
      "probeKind" -> row.probeKind.asJson,
      "condition" -> clip(row.condition, MaxConditionChars).asJson,
      "result" -> row.result.asJson,
      "reason" -> clip(row.reason, MaxReasonChars).asJson,
      "fired" -> row.fired.asJson,
      "origin" -> row.origin.asJson,
      "checksSinceTrigger" -> row.checksSinceTrigger.asJson
    )

end EventTaskAudit
