package nebflow.shared

/**
 * Context-window overflow classification (author extension 2026-12-16 00:32).
 *
 * Some upstreams (notably UTSC/qwen3.8-flash-next via litellm) answer HTTP 400
 * with `litellm.ContextWindowExceededError` — previously classified as
 * [[FailoverReason.Format]] and failed the turn immediately, even though the
 * correct action is compaction (shrink the request and retry).
 *
 * This object is the single pure predicate for that failure shape:
 *   - message markers cover litellm / OpenAI / Anthropic / vLLM wording;
 *   - [[isError]] also recognises a [[FallbackExhaustedError]] whose attempts
 *     carry [[FailoverReason.ContextOverflow]] (or whose attempt messages match).
 */
object ContextOverflow:

  /** Lowercase substrings that identify a context-window overflow error. */
  val Markers: List[String] = List(
    "contextwindowexceedederror",
    "context window exceeded",
    "context_window_exceeded",
    "context_length_exceeded",
    "context length exceeded",
    "maximum context length",
    "exceeds the context window",
    "exceeds the context length",
    "reduce the length of the messages",
    "prompt is too long",
    "input is too long",
    "input length and `max_tokens` exceed context limit",
    "too many tokens",
    "context window is full",
    "context length is too long",
    "max_tokens is too large"
  )

  /** True when a free-text error message names a context-window overflow. */
  def isMessage(message: String): Boolean =
    if message == null then false
    else
      val lower = message.toLowerCase(java.util.Locale.ROOT)
      Markers.exists(lower.contains)

  /** True when the throwable (or any FallbackAttempt in the exhausted chain) is a context overflow. */
  def isError(error: Throwable): Boolean =
    if error == null then false
    else
      error match
        case e: FallbackExhaustedError =>
          e.attempts.exists(a =>
            a.reason.contains(FailoverReason.ContextOverflow) ||
              a.message.exists(isMessage)
          ) || isMessage(e.getMessage)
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

  /**
   * #5274 actionable user-facing message when the compaction ladder still
   * overflows after the allowed complete round(s). Bilingual (zh + en), no
   * HTTP status code or internal class name.
   */
  def compactionCapExhaustedMessage(rounds: Int): String =
    s"上下文超出模型上限，压缩后仍超限（已完整压缩 $rounds 轮）。请精简最近的超长内容或新开会话，或换上下文更大的模型。" +
      s" The context is beyond the model limit and still overflows after compaction " +
      s"($rounds full compaction round(s) completed). Please trim the recent oversized content, " +
      "start a new session, or switch to a model with a larger context window."
end ContextOverflow
