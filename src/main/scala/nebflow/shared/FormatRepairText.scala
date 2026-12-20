package nebflow.shared

import java.util.regex.Pattern

/**
 * #5248 — pure text classification for the two mechanically repairable
 * format-rejected (HTTP 400) subtypes. Lives in `shared` so both the actor
 * presentation layer (`FreezeDisplay`, which may not depend on `core.delegate`)
 * and the `core.delegate.FormatRepair` repair engine read the SAME patterns.
 *
 *   - ORPHAN_TOOL_CALL_ID: OpenAI-compatible
 *     `messages.[16].tool_call_id: 'call_x' not found in the 'tool_calls' of messages.[14]`
 *     or Anthropic-compatible
 *     `unexpected tool_use_id found in tool_result blocks` /
 *     `tool_result ... without corresponding tool_use`.
 *   - IMAGE_LIMIT_EXCEEDED:
 *     `... carries N image items, above this model's limit of M` (alias shapes
 *     accepted by [[ImageRequestLimit.isMessage]]), with M parsed via
 *     [[ImageRequestLimit.parseLimitFromText]]; repairable only when N is absent
 *     or N > M.
 */
object FormatRepairText:

  enum Fault:
    case OrphanToolCallId
    case ImageLimitExceeded(carried: Int, limit: Int)

  private val OpenAiToolCallIdNotFound =
    Pattern.compile("(?i)tool_call_id[^\\n]{0,200}?not\\s+found")

  private val AnthropicUnexpectedToolUseId =
    Pattern.compile("(?i)unexpected\\s+[`'\"]?tool_use_id[`'\"]?[^\\n]{0,80}?tool_result")

  private val AnthropicToolResultWithoutUse =
    Pattern.compile("(?i)tool_result[^\\n]{0,160}?without\\s+(?:a\\s+)?(?:corresponding\\s+)?tool_use")

  private val ToolUseIdMissing =
    Pattern.compile("(?i)tool_use_id[^\\n]{0,120}?(?:not\\s+found|without\\s+(?:a\\s+)?(?:corresponding\\s+)?tool_use)")

  private val ImageItemCount = Pattern.compile("(?i)(\\d+)\\s+image\\s+items?")
  private val ImagePlainCount = Pattern.compile("(?i)(\\d+)\\s+images?\\b")

  def isOrphanText(text: String): Boolean =
    if text == null || text.isBlank then false
    else
      OpenAiToolCallIdNotFound.matcher(text).find() ||
      AnthropicUnexpectedToolUseId.matcher(text).find() ||
      AnthropicToolResultWithoutUse.matcher(text).find() ||
      ToolUseIdMissing.matcher(text).find()

  /** Parsed N from "N image items" / "N images" (0 = not stated in text). */
  def parseCarriedImages(text: String): Int =
    if text == null then 0
    else
      val m = ImageItemCount.matcher(text)
      if m.find() then m.group(1).toIntOption.getOrElse(0)
      else
        val m2 = ImagePlainCount.matcher(text)
        if m2.find() then m2.group(1).toIntOption.getOrElse(0) else 0

  /** Image-limit fault when the text names the class AND states a numeric limit; N<=M is not repairable. */
  def imageLimitFault(text: String): Option[Fault.ImageLimitExceeded] =
    if !ImageRequestLimit.isMessage(text) then None
    else
      ImageRequestLimit.parseLimitFromText(text).flatMap { limit =>
        val carried = parseCarriedImages(text)
        if carried > 0 && carried <= limit then None
        else Some(Fault.ImageLimitExceeded(carried, limit))
      }

  def classify(text: String): Option[Fault] =
    if text == null || text.isBlank then None
    else if isOrphanText(text) then Some(Fault.OrphanToolCallId)
    else imageLimitFault(text)

  def isRepairable(text: String): Boolean = classify(text).isDefined

  /** True when the detail self-identifies as the format-rejected family (diagnostic prefix / wire suffix). */
  def isFormatRejected(text: String): Boolean =
    Option(text).exists(t => t.toLowerCase(java.util.Locale.ROOT).contains("format-rejected"))

end FormatRepairText
