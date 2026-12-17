package nebflow.core.delegate

import io.circe.parser.decode
import nebflow.core.compact.CompactUtils
import nebflow.shared.*
import nebflow.shared.given
import munit.FunSuite

/**
 * #5248 format-repair pure unit anchor:
 *   - classify the two mechanically repairable format-rejected subtypes
 *     (ORPHAN_TOOL_CALL_ID / IMAGE_LIMIT_EXCEEDED) and reject random 400s;
 *   - repair(ORPHAN) removes orphan tool_result / dangling tool_use, idempotent;
 *   - repair(IMAGE) keeps the NEWEST M images, replaces older ones with a text
 *     placeholder, N<=M / missing M / already-within-limit is a no-op;
 *   - optional replay of the incident snapshot (snapshots/32.json) when
 *     FORMAT_REPAIR_REPLAY_FILE or -Dformat.repair.replay.file points at it.
 */
class FormatRepairSpec extends FunSuite:

  private val openAiOrphan =
    "messages.[16].tool_call_id: 'call_5978c5fb216ccfaac595a9dd' not found in the 'tool_calls' of messages.[14]"
  private val anthropicOrphan1 = "unexpected tool_use_id found in tool_result blocks"
  private val anthropicOrphan2 =
    "tool_result block for 'call_abc' without corresponding tool_use in the previous message"
  private val imageLimit10 =
    "Invalid multimodal request: the request carries 11 image items, above this model's limit of 10"

  test("classify hits ORPHAN for OpenAI and Anthropic shapes") {
    assertEquals(FormatRepair.classify(openAiOrphan), Some(FormatRepair.FormatFault.OrphanToolCallId))
    assertEquals(FormatRepair.classify(anthropicOrphan1), Some(FormatRepair.FormatFault.OrphanToolCallId))
    assertEquals(FormatRepair.classify(anthropicOrphan2), Some(FormatRepair.FormatFault.OrphanToolCallId))
    assert(FormatRepair.isRepairable(openAiOrphan))
  }

  test("classify hits IMAGE_LIMIT_EXCEEDED with parsed carried/limit; missing limit or N<=M is not repairable") {
    assertEquals(
      FormatRepair.classify(imageLimit10),
      Some(FormatRepair.FormatFault.ImageLimitExceeded(carried = 11, limit = 10))
    )
    assertEquals(
      FormatRepair.classify("too many images: 9 images, limit of 8"),
      Some(FormatRepair.FormatFault.ImageLimitExceeded(carried = 9, limit = 8))
    )
    assertEquals(
      FormatRepair.classify("Invalid multimodal request: 11 image items, above the limit"),
      None
    )
    assertEquals(
      FormatRepair.classify("Invalid multimodal request: 5 image items, above this model's limit of 10"),
      None
    )
  }

  test("classify does not hit random 400 / unrelated errors") {
    List(
      "HTTP 400 invalid request: unknown parameter 'foo'",
      "400 bad request: messages.[2].role must be user or assistant",
      "422 budget_exceeded: over quota",
      "500 internal server error",
      ""
    ).foreach(text => assertEquals(FormatRepair.classify(text), None, text))
    assert(!FormatRepair.isRepairable("HTTP 400 invalid request: unknown parameter 'foo'"))
  }

  private def toolUse(id: String): ContentBlock = ContentBlock.ToolUse(id, "Read", io.circe.JsonObject.empty)
  private def toolResult(id: String): ContentBlock = ContentBlock.ToolResult(id, "ok")
  private def img(n: Int): ContentBlock = ContentBlock.Image(s"data-$n", "image/png")

  test("repair(ORPHAN): removes orphan tool_result / dangling tool_use, keeps matched pair, idempotent") {
    val msgs = List(
      Message(MessageRole.Assistant, Right(List(toolUse("call_a"), toolUse("call_b"))), timestamp = 1L),
      Message(MessageRole.User, Right(List(toolResult("call_a"), toolResult("call_b"))), timestamp = 2L),
      Message(MessageRole.Assistant, Right(List(ContentBlock.Text("next"), toolUse("call_dangling"))), timestamp = 3L),
      Message(MessageRole.User, Right(List(ContentBlock.Text("hello"), toolResult("call_orphan"))), timestamp = 4L)
    )
    val repaired = FormatRepair.repair(msgs, FormatRepair.FormatFault.OrphanToolCallId)
    val out = repaired.getOrElse(fail("orphan repair must produce a change")).messages
    assertEquals(CompactUtils.toolPairViolations(out), Nil)
    val allResultIds = out.flatMap(_.content.toOption.toList.flatten).collect {
      case ContentBlock.ToolResult(id, _, _) => id
    }
    assertEquals(allResultIds, List("call_a", "call_b"))
    val allUseIds = out.flatMap(_.content.toOption.toList.flatten).collect {
      case ContentBlock.ToolUse(id, _, _, _) => id
    }
    assertEquals(allUseIds, List("call_a", "call_b"))
    // text survives in the message that carried the orphan result
    assert(out.exists(_.textContent.contains("hello")))
    // idempotent: repairing the repaired history is a no-op
    assertEquals(FormatRepair.repair(out, FormatRepair.FormatFault.OrphanToolCallId), None)
  }

  test("repair(ORPHAN) on a legal history is a no-op (None)") {
    val legal = List(
      Message(MessageRole.Assistant, Right(List(toolUse("call_a"))), timestamp = 1L),
      Message(MessageRole.User, Right(List(toolResult("call_a"))), timestamp = 2L)
    )
    assertEquals(FormatRepair.repair(legal, FormatRepair.FormatFault.OrphanToolCallId), None)
  }

  test("repair(IMAGE): keeps the newest M images, replaces oldest with the text placeholder, idempotent") {
    // 11 images total: 4 in an assistant message, 7 in later user messages.
    val msgs = List(
      Message(
        MessageRole.Assistant,
        Right(List(ContentBlock.Text("look"), img(1), img(2), img(3), img(4))),
        timestamp = 1L
      ),
      Message(MessageRole.User, Right(List(img(5), img(6), img(7))), timestamp = 2L),
      Message(MessageRole.User, Right(List(ContentBlock.Text("tail"), img(8), img(9), img(10), img(11))), timestamp = 3L)
    )
    val fault = FormatRepair.FormatFault.ImageLimitExceeded(carried = 11, limit = 10)
    val rep = FormatRepair.repair(msgs, fault).getOrElse(fail("image repair must produce a change"))
    val out = rep.messages
    val remaining = out.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.Image(d, _) => d }
    assertEquals(remaining.size, 10)
    assertEquals(remaining, (2 to 11).map(n => s"data-$n").toList, "newest 10 kept, oldest removed")
    val texts = out.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.Text(t) => t }
    assert(texts.exists(_.contains("[image omitted to fit model limit (11→10)]")), s"placeholder missing: $texts")
    assertEquals(FormatRepair.repair(out, fault), None, "idempotent")
  }

  test("repair(IMAGE) with N<=M, unparseable fault or within-limit history is a no-op") {
    val msgs = List(Message(MessageRole.User, Right(List(img(1), img(2), img(3)))))
    assertEquals(
      FormatRepair.repair(msgs, FormatRepair.FormatFault.ImageLimitExceeded(carried = 3, limit = 10)),
      None
    )
    assertEquals(
      FormatRepair.repair(msgs, FormatRepair.FormatFault.ImageLimitExceeded(carried = 0, limit = 0)),
      None
    )
    assertEquals(
      FormatRepair.repair(msgs, FormatRepair.FormatFault.ImageLimitExceeded(carried = 11, limit = 10)),
      None,
      "actual history has 3 <= 10 images: nothing to do"
    )
  }

  test("replay snapshots/32.json (opt-in via FORMAT_REPAIR_REPLAY_FILE / -Dformat.repair.replay.file)") {
    val path = sys.env
      .get("FORMAT_REPAIR_REPLAY_FILE")
      .orElse(Option(System.getProperty("format.repair.replay.file")))
      .filter(_.trim.nonEmpty)
    path match
      case None => ()
      case Some(p) =>
        val raw = java.nio.file.Files.readString(java.nio.file.Path.of(p))
        val msgs = decode[List[Message]](raw).fold(e => fail(s"decode $p: ${e.getMessage}"), identity)
        assertEquals(msgs.size, 14, s"incident snapshot 32.json message count: $p")
        val detail =
          "trigger=failed-event; errorType=LlmFailed; family=format-rejected; raw: " + openAiOrphan
        val fault = FormatRepair.classify(detail).getOrElse(fail("snapshot detail must classify as ORPHAN"))
        val rep = FormatRepair.repair(msgs, fault).getOrElse(fail("snapshot orphan repair must change history"))
        assertEquals(CompactUtils.toolPairViolations(rep.messages), Nil)
        assertEquals(FormatRepair.repair(rep.messages, fault), None)
        // image sub-type on the same snapshot (8 images > 6 -> keep newest 6)
        val imgFault = FormatRepair.FormatFault.ImageLimitExceeded(carried = 8, limit = 6)
        val imgRep = FormatRepair.repair(rep.messages, imgFault).getOrElse(fail("image repair must change"))
        val left = imgRep.messages.flatMap(_.content.toOption.toList.flatten).count(_.isInstanceOf[ContentBlock.Image])
        assertEquals(left, 6)
        assert(imgRep.messages.exists(_.textContent.contains("[image omitted to fit model limit (8→6)]")))
  }
end FormatRepairSpec
