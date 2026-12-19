package nebflow.shared

import io.circe.syntax.*
import io.circe.{Json, JsonObject}

/**
 * The structured result of an executor's `Finish` tool call (design §2, author ruling
 * 2026-12-14 21:24: five delivery fields; waiting later gained two optional wait fields).
 *
 * This is a **wire- and engine-level value**, not a protocol content block: it rides
 * `ToolExecResult.finish` through the tool pipeline, `AgentEvent.Completed.finish`
 * across the actor boundary and `metadata.finish` on the parent delivery envelope.
 * The provider-facing `ContentBlock.ToolResult` stays untouched — the transcript pair
 * for the call is a plain `"accepted"` string, so no wire schema grows a field.
 *
 * @param status       `done` (the task is finished; the supervisor releases) or
 *                     `waiting` (an external wait: a Mail / an approval — the ONLY wake
 *                     leg is Mail to `delegate:<id>`; an engine restart does not resume a
 *                     pure standby, it settles as failed with a notice to the dispatcher).
 * @param summary      the deliverable, markdown; the card renders it, the parent
 *                     receives it as the text payload.
 * @param artifacts    ABSOLUTE paths of files produced (rendered as file chips).
 * @param verification what was run and what the reading was (free text).
 * @param issues       blockers / unresolved items / risks.
 * @param waitFor      optional: what the session is waiting for (one line).
 * @param waitUntil    optional: expected latest deadline (epoch ms); used only by the
 *                     standby watchdog and the standby receipt — never auto-wakes.
 */
final case class FinishPayload(
  status: String,
  summary: String,
  artifacts: List[FinishArtifact] = Nil,
  verification: Option[String] = None,
  issues: List[String] = Nil,
  waitFor: Option[String] = None,
  waitUntil: Option[Long] = None
):
  def isDone: Boolean = status == FinishPayload.Done
  def isWaiting: Boolean = status == FinishPayload.Waiting

  def toJson: Json = Json.obj(
    "status" -> status.asJson,
    "summary" -> summary.asJson,
    "artifacts" -> artifacts.map(_.toJson).asJson,
    "verification" -> verification.asJson,
    "issues" -> issues.asJson,
    "waitFor" -> waitFor.asJson,
    "waitUntil" -> waitUntil.asJson
  )
end FinishPayload

/** One produced file in a [[FinishPayload]] (`kind` / `note` optional). */
final case class FinishArtifact(path: String, kind: Option[String] = None, note: Option[String] = None):

  def toJson: Json =
    Json.obj(
      "path" -> path.asJson,
      "kind" -> kind.asJson,
      "note" -> note.asJson
    )
end FinishArtifact

object FinishPayload:

  val Done: String = "done"
  val Waiting: String = "waiting"
  val Statuses: List[String] = List(Done, Waiting)

  /** Parent-facing text form: description line + summary + artifacts + verification + issues. */
  def textPayload(description: String, p: FinishPayload): String =
    val body = if p.summary.trim.nonEmpty then p.summary.trim else "(no summary)"
    val head = s"\"$description\":\n$body"
    val artifactsBlock =
      if p.artifacts.isEmpty then ""
      else
        "\n\nArtifacts:\n" + p.artifacts
          .map { a =>
            val kind = a.kind.fold("")(k => s" ($k)")
            val note = a.note.fold("")(n => s" — $n")
            s"- ${a.path}$kind$note"
          }
          .mkString("\n")
    val verificationBlock = p.verification.map(_.trim).filter(_.nonEmpty).fold("")(v => s"\n\nVerification: $v")
    val issuesBlock =
      if p.issues.isEmpty then ""
      else "\n\nIssues:\n" + p.issues.map(i => s"- $i").mkString("\n")
    head + artifactsBlock + verificationBlock + issuesBlock
  end textPayload

  def fromJson(json: Json): Either[String, FinishPayload] =
    json.asObject match
      case None => Left("finish payload must be a JSON object")
      case Some(obj) =>
        val status = obj("status").flatMap(_.asString)
        val summary = obj("summary").flatMap(_.asString)
        (status, summary) match
          case (None, _) => Left("finish payload requires a string 'status'")
          case (_, None) => Left("finish payload requires a string 'summary'")
          case (Some(st), Some(su)) =>
            val rawArtifacts = obj("artifacts").flatMap(_.asArray).map(_.toList).getOrElse(Nil)
            val parsed = rawArtifacts.foldRight(List.empty[FinishArtifact]) { (a, acc) =>
              FinishArtifact.fromJson(a).toOption.fold(acc)(_ :: acc)
            }
            Right(
              FinishPayload(
                status = st,
                summary = su,
                artifacts = parsed,
                verification = obj("verification").flatMap(_.asString).filter(_.trim.nonEmpty),
                issues = obj("issues").flatMap(_.asArray).map(_.toList).getOrElse(Nil).flatMap(_.asString),
                waitFor = obj("waitFor").flatMap(_.asString).map(_.trim).filter(_.nonEmpty),
                waitUntil = obj("waitUntil").flatMap(jsonLong)
              )
            )

  /** Epoch millis given as a JSON number (or a numeric string); None otherwise. */
  def jsonLong(j: Json): Option[Long] =
    j.asNumber.flatMap(_.toLong).orElse(j.asString.flatMap(s => scala.util.Try(s.toLong).toOption))

end FinishPayload

object FinishArtifact:

  /** `{path, kind?, note?}` — `path` required, the rest optional (`null` and absent both mean none). */
  def fromJson(json: Json): Either[String, FinishArtifact] =
    json.asObject match
      case None => Left("finish artifact must be a JSON object")
      case Some(obj) =>
        obj("path").flatMap(_.asString).map(_.trim).filter(_.nonEmpty) match
          case None => Left("finish artifact requires a non-empty 'path'")
          case Some(path) =>
            Right(
              FinishArtifact(
                path = path,
                kind = obj("kind").flatMap(_.asString).filter(_.trim.nonEmpty),
                note = obj("note").flatMap(_.asString).filter(_.trim.nonEmpty)
              )
            )

  /** Tolerant read of a whole `artifacts` array (unknown shapes are dropped, never throw). */
  def listFromJson(obj: JsonObject): List[FinishArtifact] =
    obj("artifacts").flatMap(_.asArray).map(_.toList).getOrElse(Nil).flatMap(fromJson(_).toOption)

end FinishArtifact
