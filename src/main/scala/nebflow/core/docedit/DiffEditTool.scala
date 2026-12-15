package nebflow.core.docedit

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.tools.{Tool, ToolContext, ToolError}

import scala.util.control.NonFatal

/**
 * Generic `diff_edit` tool (author ruling 2, design §3).
 *
 * Input: target document (`path`, optional `device`) + a list of replacement
 * blocks (`{oldText, newText, label?, anchor?}`). Output: per-block diff +
 * a review entry (`reviewId`). The tool call itself NEVER writes the document:
 * it enters a pending review state; the user accepts/rejects blocks inline in
 * the Canvas document page, and accepted blocks are merged + audited there.
 *
 * Authorization: only a temp session bound to that exact document (doc class)
 * may see or call this tool; main sessions, unbound temp sessions and sessions
 * bound to another document are refused. Ordinary Edit/Write are closed for
 * the bound document in that temp session (see BoundDocGuard).
 */
object DiffEditTool extends Tool:

  val Name: String = "diff_edit"

  override def name: String = Name

  override def description: String =
    """Propose search-and-replace edits to the document this temporary session is bound to.
      |The tool does NOT write the document immediately: it returns diff blocks plus a review id and
      |shows an inline diff review in the Canvas document page. The user accepts or rejects each block.
      |Only the bound document can be edited; ordinary Edit/Write are closed for it in this session.""".stripMargin

  override def inputSchema: JsonObject = JsonObject(
    "type" -> "object".asJson,
    "properties" -> Json.obj(
      "path" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "Absolute path of the bound document (must resolve to the session's bound document).".asJson
      ),
      "device" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "Optional target device; must match the bound document device (omit/local for this machine).".asJson
      ),
      "edits" -> Json.obj(
        "type" -> "array".asJson,
        "description" -> "List of replacement blocks; each oldText must match the document uniquely.".asJson,
        "items" -> Json
          .obj(
            "type" -> "object".asJson,
            "properties" -> Json.obj(
              "oldText" -> Json
                .obj("type" -> "string".asJson, "description" -> "Exact existing text to replace.".asJson),
              "newText" -> Json.obj("type" -> "string".asJson, "description" -> "Replacement text.".asJson),
              "label" -> Json.obj("type" -> "string".asJson, "description" -> "Optional short block label.".asJson),
              "anchor" -> Json
                .obj("type" -> "object".asJson, "description" -> "Optional anchor hint (block/heading/line).".asJson)
            ),
            "required" -> Json.arr("oldText".asJson, "newText".asJson)
          )
          .asJson
      )
    ),
    "required" -> Json.arr("path".asJson, "edits".asJson)
  )

  override def summarize(input: JsonObject): String =
    val p = input("path").flatMap(_.asString).getOrElse("").takeRight(48)
    val n = input("edits").flatMap(_.asArray).map(_.size).getOrElse(0)
    s"diff_edit($p, $n block${if n == 1 then "" else "s"})"

  override def summarizeResult(input: JsonObject, result: String): String =
    if result.length > 240 then result.take(237) + "..." else result

  private def pushPendingFrame(review: DocEditReview, ctx: ToolContext): IO[Unit] =
    ctx.wsSend match
      case Some(send) =>
        send(
          Json.obj("type" -> "diffEditPending".asJson).deepMerge(review.toJson)
        ).handleError(_ => ())
      case None => IO.unit

  private def reply(review: DocEditReview): String =
    s"OK:PENDING diff_edit review ${review.reviewId} on ${review.path}: ${review.count} block(s) awaiting user review " +
      "in the Canvas document page (accept / reject per block, or accept-all / reject-all). " +
      "The document on disk has NOT been changed yet; accepted blocks will be written after the user's decision. " +
      "Tell the user to review the inline diff in the document page."

  override def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    val sid = ctx.sessionId.getOrElse("")
    val path = input("path").flatMap(_.asString).orElse(input("file_path").flatMap(_.asString)).getOrElse("")
    val device = input("device").flatMap(_.asString)
    val parsedEdits = parseEdits(input)
    parsedEdits match
      case Left(err) => IO.pure(Left(ToolError(err)))
      case Right(edits) =>
        BoundDocGuard.authorizeDiffEdit(ctx, path, device) match
          case Left(err) =>
            DocEditAudit.record(sid, "call", path, "", "deny", err)
            IO.pure(Left(ToolError(err)))
          case Right(bound) =>
            DocEditReviews
              .propose(sid, bound, path, device, edits)
              .flatMap {
                case Left(err) =>
                  if !err.startsWith("diff edit refused") then DocEditAudit.record(sid, "call", path, "", "deny", err)
                  IO.pure(Left(ToolError(err)))
                case Right(review) =>
                  pushPendingFrame(review, ctx).as(Right(reply(review)))
              }
              .handleErrorWith(e =>
                IO.pure(
                  Left(ToolError(s"diff_edit failed: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}"))
                )
              )
    end match
  end call

  private def parseEdits(input: JsonObject): Either[String, List[DocEditSpec]] =
    input("edits").flatMap(_.asArray) match
      case None => Left("diff_edit: `edits` must be a non-empty array of {oldText, newText} blocks")
      case Some(arr) if arr.isEmpty =>
        Left("diff_edit: `edits` must be a non-empty array of {oldText, newText} blocks")
      case Some(arr) =>
        val parsed = arr.toList.map { item =>
          val c = item.hcursor
          val oldE = c.downField("oldText").as[String]
          val newE = c.downField("newText").as[String]
          (oldE, newE) match
            case (Right(o), Right(n)) =>
              Right(
                DocEditSpec(
                  oldText = o,
                  newText = n,
                  label = c.downField("label").as[Option[String]].toOption.flatten,
                  anchor = c.downField("anchor").as[Option[Json]].toOption.flatten
                )
              )
            case _ => Left("diff_edit: each edit block requires string `oldText` and `newText`")
        }
        parsed.collectFirst { case Left(e) => e } match
          case Some(err) => Left(err)
          case None => Right(parsed.collect { case Right(s) => s })

end DiffEditTool
