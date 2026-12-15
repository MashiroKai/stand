package nebflow.llm

import munit.FunSuite
import nebflow.shared.*

/**
 * Context-overflow classification (author extension 2026-12-16 00:32):
 * UTSC/qwen3.8-flash-next answers HTTP 400 with litellm.ContextWindowExceededError
 * which used to classify as FailoverReason.Format. It must be a dedicated
 * ContextOverflow reason so the agent layer triggers the compaction ladder.
 */
class ContextOverflowClassifySpec extends FunSuite:

  private val litellmSample =
    """{"error":{"message":"litellm.ContextWindowExceededError: litellm.BadRequestError: ContextWindowExceededError: This model's maximum context length is 131072 tokens. However, you requested 154000 tokens."}}"""

  test("markers recognise litellm / OpenAI / Anthropic / vLLM wording") {
    val samples = List(
      litellmSample,
      "ContextWindowExceededError: request too large",
      "context_length_exceeded: maximum context length is 128000",
      "This model's maximum context length is 32768 tokens",
      "prompt is too long: 250000 tokens > 200000 maximum",
      "input is too long for requested model",
      "reduce the length of the messages",
      "exceeds the context window",
      "too many tokens in the request"
    )
    samples.foreach(s => assert(ContextOverflow.isMessage(s), s"expected context overflow: $s"))
    assert(!ContextOverflow.isMessage("image decode error: unexpected end of file"))
    assert(!ContextOverflow.isMessage("invalid request: bad tool schema"))
  }

  test("structured HTTP 400 litellm.ContextWindowExceededError → ContextOverflow (not Format)") {
    val cls = Fallback.classifyError(sttp.client4.HttpError(litellmSample, sttp.model.StatusCode(400)))
    assertEquals(cls.reason, FailoverReason.ContextOverflow)
    assertEquals(cls.permanence, ErrorPermanence.Fatal)
    assert(cls.evict, "context overflow still affects all providers (evict=true)")
  }

  test("plain HTTP 400 stays Format with evict=false") {
    val cls = Fallback.classifyError(
      sttp.client4.HttpError("""{"error":"invalid request: bad tool schema"}""", sttp.model.StatusCode(400))
    )
    assertEquals(cls.reason, FailoverReason.Format)
    assertEquals(cls.permanence, ErrorPermanence.Permanent)
    assert(!cls.evict)
  }

  test("stringly (status-less) litellm error is classified ContextOverflow") {
    val e = new RuntimeException(
      "litellm.ContextWindowExceededError: litellm.BadRequestError: ContextWindowExceededError: 400"
    )
    assert(ContextOverflow.isError(e))
    val cls = Fallback.classifyError(e)
    assertEquals(cls.reason, FailoverReason.ContextOverflow)
    assertEquals(cls.permanence, ErrorPermanence.Fatal)
  }

  test("FallbackExhaustedError with ContextOverflow attempt is detected and labelled") {
    val ex = new FallbackExhaustedError(
      List(
        FallbackAttempt(
          "UTSC",
          "qwen3.8-flash-next",
          Some(FailoverReason.ContextOverflow),
          Some(ErrorPermanence.Fatal),
          12L,
          0,
          "2026-12-15T10:21:13Z",
          Some("litellm.ContextWindowExceededError: litellm.BadRequestError")
        )
      )
    )
    assert(ContextOverflow.isError(ex))
    val msg = ex.getMessage
    assert(msg.contains("[context-overflow]"), msg)
    assert(msg.contains("families: context-overflow"), msg)
  }

  test("ContextOverflow is mapped to FormatRejected family for structured freeze diagnostics") {
    import nebflow.core.delegate.ProviderFault
    assertEquals(
      ProviderFault.familyOfFailover(FailoverReason.ContextOverflow, quota = false),
      Some(ProviderFault.Family.FormatRejected)
    )
  }
end ContextOverflowClassifySpec
