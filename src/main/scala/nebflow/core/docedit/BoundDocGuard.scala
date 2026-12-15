package nebflow.core.docedit

import nebflow.core.tools.ToolContext

/**
 * Single permission/guard point for bound-document sessions:
 *   - `diff_edit` is available only to a temp session whose `boundTarget`
 *     is a `doc` and whose target matches the bound document;
 *   - ordinary `Edit` / `Write` are closed for the bound document in that
 *     temp session (the modification must go through diff_edit review).
 */
object BoundDocGuard:

  /** The context must be an actual temp-session execution (trusted identity wins when present). */
  def isTempSessionCtx(ctx: ToolContext): Boolean =
    if ctx.hasTrustedExecutionIdentity then ctx.isTrustedTempExecution
    else ctx.agentDef.exists(_.name == "temp")

  /** A document-bound temp session context (binding present and a doc type). */
  def boundDoc(ctx: ToolContext): Option[nebflow.shared.BoundTarget] =
    ctx.boundTarget.filter(_.isDoc)

  /** Full authorization for diff_edit: temp session + doc binding + requested target matches. */
  def authorizeDiffEdit(
    ctx: ToolContext,
    requestedPath: String,
    requestedDevice: Option[String]
  ): Either[String, nebflow.shared.BoundTarget] =
    if ctx.sessionId.forall(_.trim.isEmpty) then
      Left("diff_edit: permission denied — a temporary session identity is required. (DIFF_EDIT_FORBIDDEN)")
    else if !isTempSessionCtx(ctx) then
      Left(
        "diff_edit: permission denied — this tool is available only to a temporary session bound to a document. (DIFF_EDIT_FORBIDDEN)"
      )
    else
      boundDoc(ctx) match
        case None =>
          Left(
            "diff_edit: permission denied — this temporary session has no document binding. (DIFF_EDIT_NO_BINDING)"
          )
        case Some(bound) =>
          val devNorm = requestedDevice
            .flatMap(d => Option(d.trim).filter(_.nonEmpty))
            .map(d => if d.equalsIgnoreCase("local") then "" else d)
            .flatMap(s => if s.isEmpty then None else Some(s))
          val boundDev = bound.device.map(_.trim).filter(_.nonEmpty)
          if devNorm != boundDev then
            Left(
              s"diff_edit: target device ${requestedDevice.getOrElse("(local)")} does not match the bound document device " +
                s"${bound.device.getOrElse("(local)")}. (DIFF_EDIT_DEVICE_MISMATCH)"
            )
          else if !DocPathBoundary.isBoundDocument(bound.ref, requestedPath) then
            Left(
              "diff_edit: target document does not match this session's bound document — " +
                "diff edit can modify only the bound document. (DIFF_EDIT_PATH_MISMATCH)"
            )
          else Right(bound)

  /**
   * Ordinary Edit/Write denial for the bound document in its bound temp
   * session. Returns `Some(message)` when the write must be refused.
   * Only active for a doc-bound temp session; other sessions are unaffected.
   */
  def ordinaryWriteDenied(ctx: ToolContext, requestedPath: String, toolName: String): Option[String] =
    if !isTempSessionCtx(ctx) then None
    else
      boundDoc(ctx).flatMap { bound =>
        if DocPathBoundary.isBoundDocument(bound.ref, requestedPath) then
          Some(
            s"$toolName: the bound document is read-only for ordinary $toolName in this temporary session — " +
              "use the diff_edit tool so changes can be reviewed and accepted per block. (BOUND_DOC_WRITE_CLOSED)"
          )
        else None
      }

  val OrdinaryWriteClosedMessagePrefix: String = "BOUND_DOC_WRITE_CLOSED"

end BoundDocGuard
