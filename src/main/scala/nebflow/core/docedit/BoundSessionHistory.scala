package nebflow.core.docedit

import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.{BoundTarget, SessionMeta, UiMessage}

/**
 * Per-document Q&A history for bound temp sessions (standard §4):
 * all temp sessions whose `boundTarget` is a `doc` matching the requested
 * `ref` (and device), newest first, each carrying its first question and
 * turn count. Pure aggregation: callers provide the UI message loader.
 */
object BoundSessionHistory:

  final case class Entry(
    sessionId: String,
    name: String,
    createdAt: Long,
    updatedAt: Long,
    firstQuestion: String,
    turnCount: Int,
    boundTarget: BoundTarget
  ):

    def toJson: Json = Json.obj(
      "sessionId" -> sessionId.asJson,
      "id" -> sessionId.asJson,
      "name" -> name.asJson,
      "createdAt" -> createdAt.asJson,
      "updatedAt" -> updatedAt.asJson,
      "firstQuestion" -> firstQuestion.asJson,
      "turnCount" -> turnCount.asJson,
      "boundTarget" -> boundTarget.asJson
    )

  def normRef(raw: String): String =
    val s = Option(raw).getOrElse("").trim.replace('\\', '/')
    if scala.util.Properties.isWin then s.toLowerCase else s

  def normDevice(raw: Option[String]): String =
    raw
      .map(_.trim)
      .filter(s => s.nonEmpty && !s.equalsIgnoreCase("local"))
      .getOrElse("")

  def sameDocRef(a: String, b: String): Boolean = normRef(a) == normRef(b)

  /** True when `meta` is a doc-bound temp session for this ref/device. */
  def matches(meta: SessionMeta, ref: String, device: Option[String]): Boolean =
    meta.sessionKind.contains("temp") && meta.boundTarget.exists { bt =>
      bt.isDoc && sameDocRef(bt.ref, ref) && normDevice(bt.device) == normDevice(device)
    }

  private def userQuestionText(m: UiMessage): Option[String] = m match
    case u: UiMessage.User if !u.injected && u.text.trim.nonEmpty =>
      val clean = u.text.trim.replaceAll("\\s+", " ")
      Some(if clean.length > 140 then clean.take(140) + "…" else clean)
    case _ => None

  def summarize(meta: SessionMeta, ui: List[UiMessage]): Entry =
    val questions = ui.flatMap(userQuestionText)
    val first = questions.headOption.getOrElse(meta.name)
    Entry(
      sessionId = meta.id,
      name = meta.name,
      createdAt = meta.createdAt,
      updatedAt = meta.updatedAt,
      firstQuestion = first,
      turnCount = questions.size,
      boundTarget = meta.boundTarget.get
    )

  def entriesFor(
    sessions: List[SessionMeta],
    ref: String,
    device: Option[String],
    uiOf: String => List[UiMessage],
    limit: Int = 30
  ): List[Entry] =
    sessions
      .filter(m => matches(m, ref, device))
      .sortBy(m => (-m.updatedAt, m.id))
      .take(limit)
      .map(m => summarize(m, uiOf(m.id)))

end BoundSessionHistory
