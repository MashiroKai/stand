package nebflow.gateway

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.docedit.DocEditReviews

/**
 * WS frame domain for the generic diff edit review (canvas-ask-temp-session 2a).
 *
 * Inbound frames:
 *   diffEditState   {sessionId} → reply {type:"diffEditState", sessionId, review|null}
 *   diffEditAccept  {sessionId, blockId?} → accept one block / all remaining blocks
 *   diffEditReject  {sessionId, blockId?} → reject one block / all blocks (no write)
 *   diffEditDismiss {sessionId} → discard pending review without writing
 *
 * Reply frame: `diffEditResolved {sessionId, action, blockId?, outcome:"done"|"error",
 * error?, path?, review?}` — `review` is the remaining pending review JSON or null
 * when the review closed.
 */
private[nebflow] object WsDiffEditHandlers:

  val handlers: Map[String, WsDispatch.WsHandler] = Map(
    "diffEditState" -> handleState,
    "diffEditAccept" -> handleAccept,
    "diffEditReject" -> handleReject,
    "diffEditDismiss" -> handleDismiss
  )

  private def stateFrame(sessionId: String, review: Option[nebflow.core.docedit.DocEditReview]): Json =
    Json.obj(
      "type" -> "diffEditState".asJson,
      "sessionId" -> sessionId.asJson,
      "review" -> review.map(_.toJson).getOrElse(Json.Null)
    )

  private def resolvedFrame(
    sessionId: String,
    action: String,
    blockId: Option[String],
    outcome: String,
    error: Option[String],
    path: String,
    review: Option[nebflow.core.docedit.DocEditReview]
  ): Json =
    Json.obj(
      "type" -> "diffEditResolved".asJson,
      "sessionId" -> sessionId.asJson,
      "action" -> action.asJson,
      "blockId" -> blockId.asJson,
      "outcome" -> outcome.asJson,
      "error" -> error.asJson,
      "path" -> path.asJson,
      "review" -> review.map(_.toJson).getOrElse(Json.Null)
    )

  /** diff_edit review actions are only available to a doc-bound temp session. */
  private def authorizedSession(ctx: WsDispatchCtx, sid: String): IO[Boolean] =
    if sid.trim.isEmpty then IO.pure(false)
    else
      ctx.sessionStore
        .getSessionMeta(sid)
        .map(_.exists(m => m.sessionKind.contains("temp") && m.boundTarget.exists(_.isDoc)))
        .handleError(_ => false)

  private def handleState(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] =
    val json = WsDispatch.parsedJson(text)
    val sid = json.hcursor.downField("sessionId").as[String].getOrElse("")
    authorizedSession(ctx, sid).flatMap { ok =>
      wsSend(stateFrame(sid, if ok then DocEditReviews.reviewFor(sid) else None)).handleError(_ => ())
    }

  private def handleResolve(
    action: String,
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit]
  ): IO[Unit] =
    val json = WsDispatch.parsedJson(text)
    val sid = json.hcursor.downField("sessionId").as[String].getOrElse("")
    val blockId = json.hcursor.downField("blockId").as[Option[String]].toOption.flatten.filter(_.nonEmpty)
    val run: IO[Either[String, DocEditReviews.ResolveResult]] = action match
      case "accept" => DocEditReviews.accept(sid, blockId)
      case "reject" => DocEditReviews.reject(sid, blockId)
      case _ => DocEditReviews.dismiss(sid)
    authorizedSession(ctx, sid).flatMap {
      case false =>
        wsSend(
          resolvedFrame(
            sid,
            action,
            blockId,
            "error",
            Some(
              "diff_edit: permission denied — only a temporary session bound to a document can review diff edits. (DIFF_EDIT_FORBIDDEN)"
            ),
            DocEditReviews.reviewFor(sid).map(_.path).getOrElse(""),
            DocEditReviews.reviewFor(sid)
          )
        ).handleError(_ => ())
      case true =>
        run
          .flatMap {
            case Right(DocEditReviews.ResolveResult.Kept(review)) =>
              wsSend(
                resolvedFrame(sid, action, blockId, "done", None, review.path, Some(review))
              ).handleError(_ => ())
            case Right(DocEditReviews.ResolveResult.Cleared(path, _)) =>
              wsSend(resolvedFrame(sid, action, blockId, "done", None, path, None)).handleError(_ => ())
            case Left(why) =>
              val path = DocEditReviews.reviewFor(sid).map(_.path).getOrElse("")
              val review = DocEditReviews.reviewFor(sid)
              wsSend(
                resolvedFrame(sid, action, blockId, "error", Some(why), path, review)
              ).handleError(_ => ())
          }
          .handleErrorWith(e =>
            wsSend(
              resolvedFrame(
                sid,
                action,
                blockId,
                "error",
                Some(Option(e.getMessage).getOrElse(e.getClass.getSimpleName)),
                "",
                DocEditReviews.reviewFor(sid)
              )
            ).handleError(_ => ())
          )
    }

  private def handleAccept(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] = handleResolve("accept", ctx, text, wsSend)

  private def handleReject(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] = handleResolve("reject", ctx, text, wsSend)

  private def handleDismiss(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] = handleResolve("dismiss", ctx, text, wsSend)

end WsDiffEditHandlers
