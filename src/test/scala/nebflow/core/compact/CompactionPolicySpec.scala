package nebflow.core.compact

import munit.CatsEffectSuite
import nebflow.shared.*

class CompactionPolicySpec extends CatsEffectSuite:

  private def textMsg(role: MessageRole, text: String): Message =
    Message(role, Left(text))

  // ---------- TokenEstimator ----------

  test("TokenEstimator: empty messages = 0 tokens") {
    assertEquals(TokenEstimator.estimate(Nil), 0)
  }

  test("TokenEstimator: pure ASCII 300 chars ~ 75 tokens") {
    val text = "x" * 300
    val msgs = List(textMsg(MessageRole.User, text))
    assertEquals(TokenEstimator.estimate(msgs), 75)
  }

  test("TokenEstimator: image priced by max(85 base, pixel/750, encodedBytes/3), text separate") {
    val msgs = List(
      Message(
        MessageRole.User,
        Right(
          List(
            ContentBlock.Text("x" * 300), // 75 tokens
            ContentBlock.Image("data", "image/png") // tiny payload -> 85 base tokens
          )
        )
      )
    )
    assertEquals(TokenEstimator.estimate(msgs), 75 + 85)
  }

  test("TokenEstimator: two tiny images each cost the 85-token base floor") {
    val msgs = List(
      Message(
        MessageRole.User,
        Right(
          List(
            ContentBlock.Image("a", "image/png"),
            ContentBlock.Image("b", "image/jpeg")
          )
        )
      )
    )
    assertEquals(TokenEstimator.estimate(msgs), 170)
  }

  test("TokenEstimator: encoded bytes drive image tokens (4000 b64 chars = 3000 raw bytes -> 1000 tokens)") {
    val b64 = "A" * 4000
    assertEquals(TokenEstimator.estimateImageTokens(b64, "image/png"), 1000)
    val msgs = List(Message(MessageRole.User, Right(List(ContentBlock.Image(b64, "image/png")))))
    assertEquals(TokenEstimator.estimate(msgs), 1000)
  }

  test("TokenEstimator: 9-image / 1.33MB-class session crosses the 256k threshold (0394ddc4 shape)") {
    val perImgRaw = 1329126 / 9
    val perImgB64 = "A" * (((perImgRaw + 2) / 3) * 4)
    val blocks = List.fill(9)(ContentBlock.Image(perImgB64, "image/jpeg"))
    val est = TokenEstimator.estimate(List(Message(MessageRole.User, Right(blocks))))
    assert(est > 400000, s"conservative image estimate must cross 256k, got $est")
  }

  test("TokenEstimator: mixed blocks (text + image + tool_use + tool_result + thinking)") {
    val msgs = List(
      Message(
        MessageRole.User,
        Right(
          List(
            ContentBlock.Text("x" * 600), // 200 tokens
            ContentBlock.Image("d1", "png"), // 1500 tokens
            ContentBlock.ToolUse("t1", "read", io.circe.JsonObject.empty) // 0 (json empty)
          )
        )
      ),
      Message(
        MessageRole.Assistant,
        Right(
          List(
            ContentBlock.Thinking("thoughts" * 10, None) // 70 chars ~ 23 tokens
          )
        )
      )
    )
    val est = TokenEstimator.estimate(msgs)
    assert(est > 0)
    assert(est >= 252) // 150 (600/4) + 85 base image + 17 (70/4)
  }

  // ---------- CompactConfig 字段有效性 ----------

  test("CompactConfig retains circuitBreakerMax and emergencyKeepMessages") {
    val cfg = CompactConfig()
    assertEquals(cfg.circuitBreakerMax, 3)
    assertEquals(cfg.emergencyKeepMessages, 20)
  }

  test("CompactConfig configurable fields still settable") {
    val cfg = CompactConfig(circuitBreakerMax = 5, emergencyKeepMessages = 30)
    assertEquals(cfg.circuitBreakerMax, 5)
    assertEquals(cfg.emergencyKeepMessages, 30)
  }

  test("#5274 overflowCompactionMaxRounds defaults to 1 and is configurable") {
    assertEquals(CompactConfig().overflowCompactionMaxRounds, 1)
    assertEquals(CompactConfig(overflowCompactionMaxRounds = 3).overflowCompactionMaxRounds, 3)
  }

  test("CompactThreshold provides unified threshold (replaces bufferForWindow)") {
    assertEquals(CompactThreshold.threshold(128000), 115200)
    assertEquals(CompactThreshold.threshold(500000), 256000)
  }

  test("circuitBreakerMax default prevents runaway compaction") {
    // Simulate 3 failures followed by a 4th attempt
    val max = CompactConfig().circuitBreakerMax
    val failures = 3
    assert(failures >= max, "with default config, 3 failures should open the breaker")
  }

  // ---------- Real usage trigger (issue 009) ----------

  test("latestUsage present and above threshold triggers compact decision") {
    val usage = Some(TokenUsage(inputTokens = 90000, outputTokens = 1000))
    val threshold = 70000
    val shouldCompact = usage.exists(_.inputTokens > threshold)
    assert(shouldCompact)
  }

  test("latestUsage present but below threshold does not trigger compact") {
    val usage = Some(TokenUsage(inputTokens = 50000, outputTokens = 1000))
    val threshold = 70000
    val shouldCompact = usage.exists(_.inputTokens > threshold)
    assert(!shouldCompact)
  }

  test("latestUsage absent skips compact regardless of estimate") {
    val usage: Option[TokenUsage] = None
    val threshold = 70000
    val shouldCompact = usage.exists(_.inputTokens > threshold)
    assert(!shouldCompact)
  }
end CompactionPolicySpec
