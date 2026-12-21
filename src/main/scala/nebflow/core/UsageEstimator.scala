package nebflow.core

import nebflow.shared.{ContentBlock, Message, ToolCall}

/**
 * Stand-side token estimation for LLM calls whose provider does not report
 * usage (e.g. QoderCN through the local proxy) and for failed attempts
 * (`status=failed`, estimate only).
 *
 * Constants are calibrated against real production pairs (2026-12-19, see
 * `.stand/tmp/usage-metering-completeness-20261219/evidence/calibration.json`):
 *   - input: for each usage record of a session we reconstructed the prompt
 *     message bytes from the persisted session JSON (exact UTF-8 bytes of
 *     text / thinking / tool_result / tool_use.input; images 4 KiB per block)
 *     and paired it with the provider-reported `inputTokens`:
 *       UTSC/deepseek-flash  n=4478  median 0.387 tok/byte  (IQR 0.350–0.485)
 *       zhipu/glm-5.4        n=17    median 0.682 tok/byte  (IQR 0.631–0.739)
 *   - output: paired the assistant message text/thinking/tool_use.input chars
 *     with the provider-reported `outputTokens`:
 *       UTSC/deepseek-flash  n=3660  median 0.328 tok/char  (IQR 0.281–0.384)
 *       zhipu/glm-5.4        n=15    median 0.365 tok/char  (IQR 0.323–0.546)
 *
 * The message-byte metric deliberately matches the approximation the runtime
 * has in hand at `LlmComplete` (`state.messages`) — it does not include the
 * system prompt / tool schema, which is why the calibrated ratio is higher
 * than a bare tokenizer ratio (the overhead is folded into the median).
 * QoderCN has no provider usage to calibrate against, so it uses the default
 * (cross-provider mean of the measured medians).
 */
object UsageEstimator:

  /** tokens per UTF-8 byte of prompt message text (message-bytes metric). */
  val TokensPerByteByProvider: Map[String, Double] = Map(
    "zhipu" -> 0.682,
    "UTSC" -> 0.387,
    "qoder" -> 0.45
  )

  val DefaultTokensPerByte: Double = 0.45

  /** tokens per output character (text/thinking/tool-call args). */
  val TokensPerCharByProvider: Map[String, Double] = Map(
    "zhipu" -> 0.365,
    "UTSC" -> 0.328
  )

  val DefaultTokensPerChar: Double = 0.33

  private def providerKey(provider: String): String =
    val p = UsageAggCache.canonicalProvider(provider)
    if p.toLowerCase.startsWith("qoder") then "qoder" else p

  def tokensPerByte(provider: String): Double =
    TokensPerByteByProvider.getOrElse(providerKey(provider), DefaultTokensPerByte)

  def tokensPerChar(provider: String): Double =
    TokensPerCharByProvider.getOrElse(providerKey(provider), DefaultTokensPerChar)

  /** UTF-8 byte size of one message, mirroring the calibration reconstruction. */
  def messageBytes(m: Message): Long =
    m.content match
      case Left(s) => utf8Len(s)
      case Right(blocks) =>
        blocks.foldLeft(0L) {
          case (acc, ContentBlock.Text(t)) => acc + utf8Len(t)
          case (acc, ContentBlock.Thinking(t, _)) => acc + utf8Len(t)
          case (acc, ContentBlock.ToolResult(_, content, _)) => acc + utf8Len(content)
          case (acc, ContentBlock.ToolUse(_, _, input, _)) => acc + utf8Len(input.toString)
          case (acc, ContentBlock.Image(_, _)) => acc + 4096L
        }

  private def utf8Len(s: String): Long =
    if s == null || s.isEmpty then 0L
    else s.getBytes(java.nio.charset.StandardCharsets.UTF_8).length.toLong

  /** Prompt message bytes (system prompt / tool schema excluded — folded into the ratio). */
  def requestBytes(messages: List[Message]): Long =
    messages.foldLeft(0L)((acc, m) => acc + messageBytes(m))

  /** Estimated input tokens from prompt messages. */
  def estimateInputTokens(provider: String, messages: List[Message]): Int =
    val bytes = requestBytes(messages)
    estimateInputTokensFromBytes(provider, bytes)

  def estimateInputTokensFromBytes(provider: String, bytes: Long): Int =
    if bytes <= 0 then 0
    else math.max(1, math.round(bytes * tokensPerByte(provider)).toInt)

  /** Estimated output tokens from generated text (text + thinking + tool-call args). */
  def estimateOutputTokens(
    provider: String,
    text: String,
    thinking: Option[String] = None,
    toolCalls: List[ToolCall] = Nil
  ): Int =
    val textChars = (Option(text).map(_.length).getOrElse(0) +
      thinking.map(_.length).getOrElse(0) +
      toolCalls.map(tc => tc.input.toString.length).sum).toLong
    estimateOutputTokensFromChars(provider, textChars)

  def estimateOutputTokensFromChars(provider: String, chars: Long): Int =
    if chars <= 0 then 0
    else math.max(1, math.round(chars * tokensPerChar(provider)).toInt)

end UsageEstimator
