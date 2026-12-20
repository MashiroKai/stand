package nebflow.core.delegate

import nebflow.core.compact.CompactUtils
import nebflow.shared.{
  ContentBlock,
  FallbackExhaustedError,
  FormatRepairText,
  ImageRequestLimit,
  Message,
  ProviderFailureDetail
}

/**
 * #5248 — freezes a format-rejected delegate with a deterministic, mechanically
 * repairable history defect and auto-heal it before resuming (author ruling
 * 2026-12-17 23:03: only self-heal, never switch models).
 *
 * Pure functions only (zero IO — the wake leg owns persistence):
 *   - [[classify]] recognizes the two sub-types defined in
 *     [[FormatRepairText]] (ORPHAN_TOOL_CALL_ID / IMAGE_LIMIT_EXCEEDED);
 *   - [[isRepairable]] is the family-gate predicate shared with the health
 *     probe sweep and the presentation hints;
 *   - [[repair]] applies the matching repair to a full history and returns
 *     None when nothing changed (idempotent: a second call is a no-op).
 *
 * ORPHAN repair reuses the reusable full-scan pairing repair from the
 * compaction batch ([[CompactUtils.repairToolPairsWithReport]] — every
 * tool_result needs an earlier tool_use and vice versa; unpaired blocks are
 * dropped). IMAGE repair keeps the NEWEST M images and replaces older image
 * blocks with a text placeholder `[image omitted to fit model limit (N→M)]`.
 */
object FormatRepair:

  enum FormatFault:
    case OrphanToolCallId
    case ImageLimitExceeded(carried: Int, limit: Int)

  final case class Repair(messages: List[Message], changes: List[String]):
    def changed: Boolean = changes.nonEmpty

  def classify(errorText: String): Option[FormatFault] =
    FormatRepairText.classify(errorText).map {
      case FormatRepairText.Fault.OrphanToolCallId => FormatFault.OrphanToolCallId
      case FormatRepairText.Fault.ImageLimitExceeded(carried, limit) =>
        FormatFault.ImageLimitExceeded(carried, limit)
    }

  def isRepairable(detail: String): Boolean = classify(detail).isDefined

  /** Repair from a frozen detail line: classify then repair; None when unrepairable or unchanged. */
  def repairFromDetail(messages: List[Message], detail: String): Option[Repair] =
    classify(detail).flatMap(f => repair(messages, f))

  def repair(messages: List[Message], fault: FormatFault): Option[Repair] = fault match
    case FormatFault.OrphanToolCallId =>
      val res = CompactUtils.repairToolPairsWithReport(messages)
      if res.repairs.isEmpty then None
      else Some(Repair(res.messages, res.repairs))
    case FormatFault.ImageLimitExceeded(carried, limit) =>
      val total = countImages(messages)
      if limit <= 0 || total <= limit || (carried > 0 && carried <= limit) then None
      else
        val (out, removed) = stripOldestImages(messages, keep = limit, total = total, limit = limit)
        if removed <= 0 then None
        else
          Some(
            Repair(
              out,
              List(s"image limit: kept the newest $limit of $total image(s), removed $removed oldest")
            )
          )

  private def countImages(messages: List[Message]): Int =
    messages.flatMap(_.content.toOption.toList.flatten).count(_.isInstanceOf[ContentBlock.Image])

  private def stripOldestImages(
    messages: List[Message],
    keep: Int,
    total: Int,
    limit: Int
  ): (List[Message], Int) =
    var toRemove = total - keep
    var removed = 0
    val placeholder = s"[image omitted to fit model limit ($total→$limit)]"
    val out = messages.map { msg =>
      msg.content match
        case Right(blocks) if toRemove > 0 && blocks.exists(_.isInstanceOf[ContentBlock.Image]) =>
          val rewritten = blocks.map {
            case _: ContentBlock.Image if toRemove > 0 =>
              toRemove -= 1
              removed += 1
              ContentBlock.Text(placeholder)
            case other => other
          }
          msg.copy(content = Right(rewritten))
        case _ => msg
    }
    (out, removed)

  /**
   * Sanitized, single-line raw failure excerpt suitable for the frozen detail
   * line (requirement ③: keep the de-identified, truncated 400 text so
   * [[classify]] can read `tool_call_id` / `limit of M`). Attempt messages
   * that look like the format fault are moved to the front so the first 400
   * characters carry the actionable text.
   */
  def rawExcerptOf(error: Throwable): Option[String] =
    val rawMessages: List[String] = error match
      case f: FallbackExhaustedError =>
        val fromAttempts = f.attempts.flatMap(_.message).filter(_.trim.nonEmpty)
        val fromMessage = Option(f.getMessage).filter(_.trim.nonEmpty).toList
        if fromAttempts.nonEmpty then fromAttempts else fromMessage
      case e => Option(e.getMessage).filter(_.trim.nonEmpty).toList
    val cleaned = rawMessages.flatMap { m =>
      val s = ProviderFailureDetail.sanitize(m).replaceAll("\\s+", " ").trim
      Option.when(s.nonEmpty)(s)
    }.distinct
    if cleaned.isEmpty then None
    else
      def looksLikeFormat(s: String): Boolean =
        FormatRepairText.classify(s).isDefined || ImageRequestLimit.isMessage(s) ||
          s.toLowerCase(java.util.Locale.ROOT).contains("invalid request") ||
          s.toLowerCase(java.util.Locale.ROOT).contains("bad request") ||
          s.toLowerCase(java.util.Locale.ROOT).contains("400")
      val ordered = cleaned.filter(looksLikeFormat) ++ cleaned.filterNot(looksLikeFormat)
      Some(ordered.mkString(" | "))

end FormatRepair
