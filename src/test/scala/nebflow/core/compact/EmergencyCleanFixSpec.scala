package nebflow.core.compact

import io.circe.JsonObject
import munit.FunSuite
import nebflow.actor.CompactionState
import nebflow.shared.*

/**
 * 2026-12-17 fix batch (incident bot-sess-bot-06ab32b5 / delegate-nebflow-1d3a0008):
 *
 *   F1  full-scan pairing invariant: surviving ToolUse assistant kept, no orphan
 *       tool_result left behind after a compression pass;
 *   F2  stateful receipts (AskUser / AskHost / permission; requestId payloads)
 *       survive `emergencyClean` verbatim while other tool results become the
 *       placeholder;
 *   F3  budget-driven emergency clean keeps shrinking past the old message-count
 *       shortcut until the estimate is at or below target;
 *   F4  an unsatisfiable clean reports `belowTarget = false` explicitly and the
 *       hard-guard suppression state is keyed on that estimate;
 *   F5  reusable pure repair function returns repaired messages + repair ledger
 *       (for compaction self-check and the freeze-recovery batch);
 *   F6  image-cap strip removes the OLDEST images down to the configured cap;
 *   F7  image-limit error predicate + configurable limit resolution chain.
 */
class EmergencyCleanFixSpec extends FunSuite:

  private def userText(t: String) = Message(MessageRole.User, Left(t))
  private def asstText(t: String) = Message(MessageRole.Assistant, Left(t))
  private def toolUseMsg(id: String, name: String = "Read"): Message =
    Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse(id, name, JsonObject.empty))))
  private def toolResultMsg(id: String, content: String): Message =
    Message(MessageRole.User, Right(List(ContentBlock.ToolResult(id, content, Some(false)))))

  test("F1: surviving ToolUse assistant message is counted as content and kept paired") {
    val msgs: List[Message] = List(
      userText("task"), // 0
      toolUseMsg("old1"), // 1
      toolResultMsg("old1", "old"), // 2
      Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("old1b", "Read", JsonObject.empty),
        ContentBlock.ToolUse("keepK", "Read", JsonObject.empty)))), // 3
      toolResultMsg("old1b", "old"), // 4
      userText("m5"), // 5
      asstText("m6"), // 6
      userText("m7"), // 7
      asstText("m8"), // 8
      toolResultMsg("keepK", "kept result"), // 9
      asstText("m10"), // 10
      userText("m11"), // 11
      asstText("m12"), // 12
      userText("m13") // 13
    )
    val (cleaned, _) = CompactUtils.emergencyClean(msgs, keepAtEnd = 6)
    assertEquals(CompactUtils.toolPairViolations(cleaned), Nil, s"pairing must stay legal: $cleaned")
    val useIds = cleaned.flatMap(_.content.toOption.toList.flatten).collect {
      case ContentBlock.ToolUse(id, _, _, _) => id
    }
    assert(useIds.contains("keepK"), s"assistant carrying the surviving ToolUse must be kept: $cleaned")
    assert(!useIds.contains("old1") && !useIds.contains("old1b"))
  }

  test("F2: stateful receipts survive emergencyClean verbatim; ordinary tool results still get placeholder") {
    val askAck =
      "requestId=asknb-018997d6d5084067 · 1 question(s) · non-blocking: the answer will arrive later as a " +
        "message in this session — do not wait for it; if no answer arrives and you cannot decide, proceed with your best judgment."
    val askHostResult = "AskHost reply durably recorded for corr-abc123"
    val permResult = "requestId=perm-9f3a21 · permission window pending"
    val bashId = "call_bash"
    val msgs: List[Message] = List(
      userText("question"),
      toolUseMsg("call_ask", "AskUserQuestion"),
      toolResultMsg("call_ask", askAck),
      toolUseMsg(bashId, "Bash"),
      toolResultMsg(bashId, "x" * 5000),
      toolUseMsg("call_host", "AskHost"),
      toolResultMsg("call_host", askHostResult),
      // tool name deliberately unrelated: content-level receipt marker must preserve it
      toolUseMsg("call_perm", "SomeCustomTool"),
      toolResultMsg("call_perm", permResult),
      asstText("tail")
    )
    val (cleaned, _) = CompactUtils.emergencyClean(msgs, keepAtEnd = 20)
    val results = cleaned.flatMap(_.content.toOption.toList.flatten).collect {
      case ContentBlock.ToolResult(id, content, _) => id -> content
    }.toMap
    assertEquals(results.get("call_ask"), Some(askAck), "AskUser requestId ack must survive verbatim")
    assertEquals(results.get("call_host"), Some(askHostResult), "AskHost receipt must survive verbatim")
    assertEquals(results.get("call_perm"), Some(permResult), "permission requestId receipt must survive verbatim")
    assertEquals(results.get(bashId), Some("[Output removed to free context space]"), "ordinary tool result keeps placeholder")
    assertEquals(CompactUtils.toolPairViolations(cleaned), Nil)
  }

  test("F3: budget-driven clean keeps shrinking past the message-count shortcut until estimate <= target") {
    val msgs: List[Message] = (0 until 30).toList.map(i =>
      if i % 2 == 0 then userText("u" + i + ":" + "x" * 2000) else asstText("a" + i + ":" + "x" * 2000)
    )
    val oldClean = CompactUtils.emergencyClean(msgs, keepAtEnd = 20)._1
    assert(
      TokenEstimator.estimate(oldClean) > 6000,
      s"old count-shortcut clean stops at ${oldClean.size} messages with estimate ${TokenEstimator.estimate(oldClean)}"
    )
    val report = CompactUtils.emergencyCleanToBudget(msgs, targetTokens = 6000, keepAtEnd = 20)
    assert(report.belowTarget, s"budget clean must fit below target: ${report.desc}")
    assert(TokenEstimator.estimate(report.messages) <= 6000, s"estAfter=${report.estimateAfter} target=6000")
    assert(report.messages.size < msgs.size, s"must reduce messages: ${report.beforeMessages} -> ${report.afterMessages}")
    assert(report.desc.contains("phase4"), s"should reach the progressive shrink phase: ${report.desc}")
    assertEquals(CompactUtils.toolPairViolations(report.messages), Nil)
  }

  test("F4: unsatisfiable clean reports belowTarget=false explicitly; suppression keyed on exhausted estimate") {
    val msgs = List(userText("x" * 40000)) // ≈10000 tokens > target 9500
    assert(TokenEstimator.estimate(msgs) > 9500)
    val report = CompactUtils.emergencyCleanToBudget(msgs, targetTokens = 9500, keepAtEnd = 20)
    assert(!report.belowTarget, s"cannot fit a single huge message below target: ${report.desc}")
    assert(report.estimateAfter > 9500)
    assert(report.desc.contains("CANNOT reduce"), s"desc must explicitly report the unsatisfiable state: ${report.desc}")
    assert(report.desc.contains("cannot reduce further"), s"desc tail: ${report.desc}")

    assert(!CompactionState().hardGuardExhaustedAt(100), "no exhausted estimate ⇒ never suppressed")
    val exhausted = CompactionState(hardGuardExhaustedEstimate = Some(10000))
    assert(exhausted.hardGuardExhaustedAt(9999), "below exhausted estimate ⇒ suppressed")
    assert(exhausted.hardGuardExhaustedAt(10000), "same estimate ⇒ suppressed (no loop)")
    assert(!exhausted.hardGuardExhaustedAt(10001), "estimate grew past exhausted ⇒ guard may re-fire")
  }

  test("F5: repairToolPairsWithReport full-scans orphans/dangling blocks and returns a repair ledger") {
    val paired = List(
      userText("hello"),
      toolUseMsg("a"),
      toolResultMsg("a", "out-a"),
      asstText("ok"),
      toolResultMsg("ghost1", "orphan"),
      toolUseMsg("dangling", "Read")
    )
    val repaired = CompactUtils.repairToolPairsWithReport(paired)
    assertEquals(CompactUtils.toolPairViolations(repaired.messages), Nil, s"repaired must be legal: ${repaired.messages}")
    assertEquals(
      repaired.repairs.count(_.contains("orphan tool_result id=ghost1")),
      1,
      s"orphan ledger entry missing: ${repaired.repairs}"
    )
    assertEquals(
      repaired.repairs.count(_.contains("dangling tool_use id=dangling")),
      1,
      s"dangling ledger entry missing: ${repaired.repairs}"
    )
    val ids = repaired.messages.flatMap(_.content.toOption.toList.flatten).collect {
      case ContentBlock.ToolUse(id, _, _, _) => id
      case ContentBlock.ToolResult(id, _, _) => id
    }
    assertEquals(ids, List("a", "a"), "paired blocks survive, unpaired blocks drop")
    val second = CompactUtils.repairToolPairsWithReport(repaired.messages)
    assertEquals(second.repairs, Nil, "idempotent: legal input yields no further repairs")
    assertEquals(second.messages, repaired.messages)

    val legal = List(userText("hi"), toolUseMsg("k"), toolResultMsg("k", "v"), asstText("done"))
    assertEquals(CompactUtils.toolPairViolations(legal), Nil)
    assertEquals(CompactUtils.repairToolPairsWithReport(legal).repairs, Nil)
  }

  test("F6: stripImagesToLimit removes OLDEST images down to cap, keeps newest and tool_result blocks") {
    val img = (s: String) => ContentBlock.Image(s, "image/png")
    val msgs: List[Message] = List(
      userText("hi"),
      Message(MessageRole.User, Right(List(img("OLD1"), img("OLD2")))),
      toolUseMsg("t1", "Read"),
      Message(MessageRole.User, Right(List(ContentBlock.ToolResult("t1", "res", Some(false)), img("OLD3")))),
      asstText("mid"),
      Message(MessageRole.User, Right(List(img("NEW1"), img("NEW2"))))
    )
    val res = CompactUtils.stripImagesToLimit(msgs, maxImages = 2)
    assertEquals(res.removedImages, 3)
    assertEquals(res.remainingImages, 2)
    assertEquals(res.droppedMessages, 1, "the old image-only message disappears")
    val remainingImageData = res.messages.flatMap(_.content.toOption.toList.flatten).collect {
      case ContentBlock.Image(d, _) => d
    }
    assertEquals(remainingImageData, List("NEW1", "NEW2"), "newest images survive")
    assert(res.messages.exists(_.content.toOption.exists(_.exists {
      case ContentBlock.ToolResult("t1", "res", _) => true
      case _ => false
    })), s"tool_result block beside a stripped image must stay: ${res.messages}")
    assertEquals(CompactUtils.toolPairViolations(res.messages), Nil)
    val unchanged = CompactUtils.stripImagesToLimit(msgs, maxImages = 10)
    assertEquals(unchanged.removedImages, 0)
    assertEquals(unchanged.messages, msgs)
  }

  test("F7: image-limit error predicate and configurable limit resolution chain") {
    val real =
      "Invalid multimodal request: 11 image items, above limit of 10 (request id: req-123)"
    assert(ImageRequestLimit.isMessage(real))
    assert(!ImageRequestLimit.isMessage("upstream=model deepseek-v4-1-flash-261017 does not support image input; choose a vision-capable model"))
    assert(!ImageRequestLimit.isMessage("context window exceeded"))
    assertEquals(ImageRequestLimit.parseLimitFromText(real), Some(10))
    assertEquals(ImageRequestLimit.parseLimit(Some("12")), Some(12))
    assertEquals(ImageRequestLimit.parseLimit(Some("0")), None)
    assertEquals(ImageRequestLimit.parseLimit(Some("oops")), None)

    assertEquals(ImageRequestLimit.effectiveLimit(None, None, None, None, None), ImageRequestLimit.DefaultMaxImages)
    assertEquals(ImageRequestLimit.effectiveLimit(Some(12), Some(9), None, None, None), 12, "model wins")
    assertEquals(ImageRequestLimit.effectiveLimit(None, Some(9), None, None, None), 9, "provider next")
    assertEquals(ImageRequestLimit.effectiveLimit(None, None, None, Some("6"), Some("5")), 6, "env next")
    assertEquals(ImageRequestLimit.effectiveLimit(None, None, None, None, Some("5")), 5, "prop next")
    assertEquals(ImageRequestLimit.effectiveLimit(None, None, Some(10), None, None), 10, "error-stated limit next")
    assertEquals(ImageRequestLimit.effectiveLimit(None, None, None, None, None), ImageRequestLimit.DefaultMaxImages)

    val attempt = FallbackAttempt(
      providerId = "utsc",
      model = "deepseek-flash",
      reason = None,
      permanence = None,
      durationMs = 1L,
      retriesUsed = 0,
      timestamp = "t",
      message = Some(real)
    )
    val err = new FallbackExhaustedError(List(attempt))
    assert(ImageRequestLimit.isError(err), "FallbackExhaustedError attempt message must match")
    assert(ImageRequestLimit.isError(new RuntimeException("outer", new RuntimeException(real))))
    assert(!ImageRequestLimit.isError(new RuntimeException("unrelated 400")))

    val cfg = NebflowServiceConfig(
      llm = ServiceLlmConfig(
        providers = Map(
          "utsc" -> ProviderConfig(
            baseUrl = "http://example",
            apiKey = "k",
            protocol = LlmProtocol.OpenAI,
            models = List(
              ModelConfig(id = "deepseek-flash", maxImagesPerRequest = Some(12)),
              ModelConfig(id = "plain")
            ),
            maxImagesPerRequest = Some(9)
          )
        )
      )
    )
    assertEquals(ImageRequestLimit.fromConfig(cfg, Some("utsc"), Some("deepseek-flash"), None, None, None), 12)
    assertEquals(ImageRequestLimit.fromConfig(cfg, Some("utsc"), Some("plain"), None, None, None), 9)
    assertEquals(
      ImageRequestLimit.fromConfig(cfg, Some("utsc"), Some("unknown"), None, None, None),
      9,
      "provider-level cap applies when the model has no override"
    )
  }

end EmergencyCleanFixSpec
