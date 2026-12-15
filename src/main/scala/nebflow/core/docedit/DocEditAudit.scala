package nebflow.core.docedit

import nebflow.shared.{NebflowLogger, PathUtil}

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, StandardOpenOption}

import scala.util.control.NonFatal

/**
 * Audit trail for diff edit decisions (proposal / accept / reject / deny).
 *
 * Appends one JSON object per line to `<dataRoot>/docedit/audit.jsonl`.
 * Fail-open on write errors: the verdict is never affected, only the trail.
 */
object DocEditAudit:

  private val logger = NebflowLogger.forName("nebflow.docedit.audit")

  val RelativeFile: String = "docedit/audit.jsonl"

  def defaultFile: Path = Path.of(PathUtil.dataRoot.toString, "docedit", "audit.jsonl")

  @volatile private var injectedTarget: Option[Path] = None

  def injectTargetForTest(target: Option[Path]): Unit = injectedTarget = target

  def currentTarget: Path = injectedTarget.getOrElse(defaultFile)

  def record(
    identity: String,
    action: String,
    path: String,
    blockId: String,
    result: String,
    reason: String = ""
  ): Unit =
    recordTo(currentTarget, identity, action, path, blockId, result, reason)

  def recordTo(
    file: Path,
    identity: String,
    action: String,
    path: String,
    blockId: String,
    result: String,
    reason: String
  ): Unit =
    val ts = System.currentTimeMillis()
    val line = io.circe.Json
      .obj(
        "ts" -> io.circe.Json.fromLong(ts),
        "iso" -> io.circe.Json.fromString(java.time.Instant.ofEpochMilli(ts).toString),
        "identity" -> io.circe.Json.fromString(identity),
        "action" -> io.circe.Json.fromString(action),
        "path" -> io.circe.Json.fromString(path),
        "blockId" -> io.circe.Json.fromString(blockId),
        "result" -> io.circe.Json.fromString(result),
        "reason" -> io.circe.Json.fromString(reason)
      )
      .noSpaces
    logger.info(
      s"docedit-audit identity=$identity action=$action result=$result path=${q(path)} " +
        s"block=${q(blockId)} reason=${q(reason)}"
    )
    try
      val parent = file.getParent
      if parent != null then Files.createDirectories(parent)
      Files.write(
        file,
        (line + "\n").getBytes(StandardCharsets.UTF_8),
        StandardOpenOption.CREATE,
        StandardOpenOption.APPEND
      )
    catch
      case NonFatal(e) =>
        logger.warn(s"docedit audit append failed (non-fatal): ${e.getMessage}")

  private def q(value: String): String =
    "\"" + Option(value).getOrElse("").replace('\n', '⏎').replace('\r', '⏎') + "\""

  def readAll(file: Path): List[String] =
    try
      if !Files.exists(file) then Nil
      else
        new String(Files.readAllBytes(file), StandardCharsets.UTF_8)
          .split('\n')
          .toList
          .filter(_.trim.nonEmpty)
    catch case NonFatal(_) => Nil

end DocEditAudit
