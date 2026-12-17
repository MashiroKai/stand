package nebflow.shared

import java.util.Locale

/**
 * Per-request image count limit (2026-12-17 fix batch, incident
 * delegate-nebflow-1d3a0008; author ruling 2026-12-17 23:25): strict providers
 * reject a request carrying more images than they allow with HTTP 400 —
 * `Invalid multimodal request: 11 image items, above limit of 10`
 * (UTSC / deepseek-flash).
 *
 * Author ruling: NO declarative/configurable per-request cap — the model /
 * provider does not declare it and the author does not fill it in. The limit
 * is learned from the upstream error text (`above limit of N`); the reaction is
 * "strip the OLDEST image(s) and retry" (request-level retry in the LLM call
 * wrapper, compaction-ladder image strip in the emergency path).
 *
 * Pure predicates / parsers (zero IO) so they are unit-testable.
 */
object ImageRequestLimit:

  /**
   * Conservative fallback when the upstream error names the image-limit class
   * but does not state the numeric limit. ONLY used in lossy emergency clean
   * paths (L2 emergency clean / compaction-ladder image strip); the normal
   * request path must react to the error text only (no pre-flight cap).
   */
  val DefaultMaxImages: Int = 8

  private val LimitOfPattern = """(?i)limit\s+of\s+(\d+)""".r

  /** True when the upstream error text names a too-many-images request rejection. */
  def isMessage(message: String): Boolean =
    if message == null || message.isBlank then false
    else
      val low = message.toLowerCase(Locale.ROOT)
      val mentionsImage =
        low.contains("image") || low.contains("图片") || low.contains("multimodal")
      val limitShape =
        low.contains("above limit") || low.contains("limit of") || low.contains("exceed") ||
          low.contains("too many") || low.contains("maximum")
      val named =
        low.contains("image items") || low.contains("too many images") || low.contains("number of images") ||
          low.contains("image count") || low.contains("image limit") || low.contains("images")
      mentionsImage && limitShape && named
  end isMessage

  /** True when the throwable (or any FallbackAttempt in the chain) is an image-limit rejection. */
  def isError(error: Throwable): Boolean =
    if error == null then false
    else
      error match
        case e: FallbackExhaustedError =>
          e.attempts.exists(a => a.message.exists(isMessage)) || isMessage(e.getMessage)
        case _ =>
          var cur: Throwable = error
          var depth = 0
          var found = false
          while cur != null && depth < 8 && !found do
            if isMessage(cur.getMessage) then found = true
            else
              val next = cur.getCause
              cur = if next eq cur then null else next
              depth += 1
          found

  /** Parse the `limit of N` number stated in an upstream error text, if any. */
  def parseLimitFromText(text: String): Option[Int] =
    if text == null then None
    else
      LimitOfPattern
        .findFirstMatchIn(text)
        .flatMap(m => m.group(1).toIntOption)
        .filter(_ > 0)
  end parseLimitFromText

end ImageRequestLimit
