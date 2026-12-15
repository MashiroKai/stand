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

  private def handleState(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] =
    val json = WsDispatch.parsedJson(text)
    val sid = json.hcursor.downField("sessionId").as[String].getOrElse("")
    wsSend(stateFrame(sid, DocEditReviews.reviewFor(sid))).handleError(_ => ())

  private def handleResolve(
    action: String,
    text: String,
    wsSend: Json => IO[Unit]
  ): IO[Unit] =
    val json = WsDispatch.parsedJson(text)
    val sid = json.hcursor.downField("sessionId").as[String].getOrElse("")
    val blockId = json.hcursor.downField("blockId").as[Option[String]].toOption.flatten.filter(_.nonEmpty)
    val run = action match
      case "accept" => DocEditReviews.accept(sid, blockId)
      case "reject" => DocEditReviews.reject(sid, blockId)
      case _ => DocEditReviews.dismiss(sid)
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

  private def handleAccept(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] = handleResolve("accept", text, wsSend)

  private def handleReject(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] = handleResolve("reject", text, wsSend)

  private def handleDismiss(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] = handleResolve("dismiss", text, wsSend)

end WsDiffEditHandlers
