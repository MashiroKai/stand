package nebflow.core.docedit

import cats.effect.IO

import java.nio.file.{Files, Path}

import scala.util.control.NonFatal

/**
 * Path identity boundary for bound-document diff edit (ported semantics from
 * the legacy AskPathBoundary: normalize spellings + realpath + Files.isSameFile,
 * allow only when the requested path resolves to the exact bound document).
 */
object DocPathBoundary:

  final case class Decision(allowed: Boolean, canonical: String, reason: String):
    def refused: Boolean = !allowed

  val ScopeRule: String = "diff edit can modify only the document this temporary session is bound to"

  def refusal(why: String): String = s"diff edit refused: $why — $ScopeRule"

  def decide(boundFile: String, requested: String): IO[Decision] =
    IO.blocking(decideSync(boundFile, requested))

  def decideSync(boundFile: String, requested: String): Decision =
    val raw = Option(requested).map(_.trim).getOrElse("")
    if raw.isEmpty then Decision(false, "", refusal("`path` is required"))
    else
      try
        val bound = Path.of(boundFile)
        val resolved = resolveSpelling(bound, raw)
        if !Files.exists(resolved) then
          Decision(
            false,
            resolved.toString,
            refusal(s"the requested path does not exist (${resolved.toString}) — diff edit never creates files")
          )
        else if Files.isDirectory(resolved) then
          Decision(
            false,
            resolved.toString,
            refusal(s"the requested path is a directory, not a document (${resolved.toString})")
          )
        else if !Files.exists(bound) then
          Decision(false, resolved.toString, refusal(s"the bound document no longer exists (${bound.toString})"))
        else
          val requestedReal = resolved.toRealPath()
          val boundReal = bound.toRealPath()
          val sameDocument = Files.isSameFile(resolved, bound) || requestedReal == boundReal
          if sameDocument then Decision(true, requestedReal.toString, "")
          else
            Decision(
              false,
              requestedReal.toString,
              refusal(
                s"the requested path spells out a different document than the bound one " +
                  s"(requested ${resolved.toString} → ${requestedReal.toString}; bound ${boundReal.toString})"
              )
            )
      catch
        case NonFatal(e) =>
          Decision(
            false,
            raw,
            refusal(
              s"the requested path could not be resolved (${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)})"
            )
          )

  private def resolveSpelling(bound: Path, raw: String): Path =
    val asGiven = Path.of(raw)
    if asGiven.isAbsolute then asGiven.normalize()
    else
      val dir = Option(bound.getParent).getOrElse(bound.toAbsolutePath.getParent)
      Option(dir).getOrElse(Path.of("/")).resolve(asGiven).normalize()

  def isBoundDocument(boundFile: String, requested: String): Boolean =
    decideSync(boundFile, requested).allowed

end DocPathBoundary
