package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.docedit.BoundSessionHistory
import nebflow.shared.{SessionMeta, UiMessage}

/**
 * WS frames for document-bound temporary sessions (bound-temp-session standard §2/§4):
 *
 *   boundAnchorUpdate {sessionId, anchor} → update the persisted boundTarget.anchor
 *     and broadcast `boundTargetUpdated {sessionId, boundTarget}`.
 *   boundDocHistory {ref, device} → reply `boundDocHistory {ref, device, sessions:[...]}`
 *     with all doc-bound temp sessions for that document (newest first), first
 *     question and turn count included.
 */
private[nebflow] object WsBoundTempHandlers:

  val handlers: Map[String, WsDispatch.WsHandler] = Map(
    "boundAnchorUpdate" -> handleAnchorUpdate,
    "boundDocHistory" -> handleDocHistory
  )

  /** Bounded page size for history summaries (never an unbounded read). */
  private val HistorySummaryMessages = 200

  private def handleAnchorUpdate(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] =
    val json = WsDispatch.parsedJson(text)
    val sid = json.hcursor.downField("sessionId").as[String].getOrElse("").trim
    if sid.isEmpty then IO.unit
    else
      val anchorOpt = json.hcursor.downField("anchor").as[Option[Json]].toOption.flatten.filterNot(_.isNull)
      ctx.sessionStore
        .getSessionMeta(sid)
        .flatMap {
          case Some(meta) if meta.sessionKind.contains("temp") =>
            meta.boundTarget match
              case Some(bt) =>
                val updated = bt.withAnchor(anchorOpt)
                ctx.sessionStore.updateSessionBoundTarget(sid, Some(updated)).flatMap { updatedMeta =>
                  val payload = Json.obj(
                    "type" -> "boundTargetUpdated".asJson,
                    "sessionId" -> sid.asJson,
                    "boundTarget" -> updated.asJson
                  )
                  wsSend(payload).handleError(_ => ()).as(())
                }
              case None => IO.unit
          case _ => IO.unit
        }
        .handleError(_ => ())

  private def handleDocHistory(
    ctx: WsDispatchCtx,
    text: String,
    wsSend: Json => IO[Unit],
    session: ExplorerWatchSession
  ): IO[Unit] =
    val json = WsDispatch.parsedJson(text)
    val ref = json.hcursor.downField("ref").as[String].getOrElse("").trim
    val device = json.hcursor.downField("device").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
    if ref.isEmpty then
      wsSend(
        Json.obj(
          "type" -> "boundDocHistory".asJson,
          "ref" -> ref.asJson,
          "device" -> device.asJson,
          "sessions" -> List.empty[Json].asJson
        )
      ).handleError(_ => ())
    else
      ctx.sessionStore.listSessions
        .flatMap { sessions =>
          val matching = sessions
            .filter(m => BoundSessionHistory.matches(m, ref, device))
            .sortBy(m => (-m.updatedAt, m.id))
            .take(30)
          matching
            .traverse((m: SessionMeta) =>
              ctx.sessionStore
                .getUiMessages(m.id, 0, HistorySummaryMessages)
                .map { case (ui, _) => (m, ui) }
                .handleError(_ => (m, List.empty[UiMessage]))
            )
            .map { pairs =>
              val entries = pairs.map { case (m, ui) => BoundSessionHistory.summarize(m, ui) }
              Json.obj(
                "type" -> "boundDocHistory".asJson,
                "ref" -> ref.asJson,
                "device" -> device.asJson,
                "sessions" -> entries.map(_.toJson).asJson
              )
            }
        }
        .flatMap(payload => wsSend(payload).handleError(_ => ()))
        .handleError(_ => ())

end WsBoundTempHandlers
