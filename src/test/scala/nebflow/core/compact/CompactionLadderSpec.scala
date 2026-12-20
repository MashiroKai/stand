package nebflow.core.compact

import munit.FunSuite
import nebflow.shared.*

/**
 * Pure-function tests for the compaction fallback ladder (author ruling
 * 2026-12-16 00:32): L1 slims only re-runnable tool results, leaves Mail /
 * SubTask / user text untouched, and never creates orphan tool_results.
 */
class CompactionLadderSpec extends FunSuite:

  private def toolUse(id: String, name: String): ContentBlock.ToolUse =
    ContentBlock.ToolUse(id, name, io.circe.JsonObject.empty, None)

  private def toolRes(id: String, content: String): ContentBlock.ToolResult =
    ContentBlock.ToolResult(id, content, None)

  private def asst(blocks: ContentBlock*): Message =
    Message(MessageRole.Assistant, Right(blocks.toList))

  private def user(blocks: ContentBlock*): Message =
    Message(MessageRole.User, Right(blocks.toList))

  private def mkHistory(toolCount: Int, toolName: String = "Bash"): List[Message] =
    (1 to toolCount).toList.flatMap { i =>
      List(
        asst(toolUse(s"t$i", toolName)),
        user(toolRes(s"t$i", s"x" * 1000))
      )
    }

  test("CompactableTools single source includes re-runnable tools and excludes Mail/SubTask") {
    assert(CompactableTools.names.contains("Read"))
    assert(CompactableTools.names.contains("Bash"))
    assert(!CompactableTools.names.contains("Mail"))
    assert(!CompactableTools.names.contains("SubTask"))
  }

  test("L1 slim replaces only old compactable tool results (keeps newest N)") {
    val msgs = mkHistory(8, "Bash")
    val Some(slim) = CompactUtils.slimCompactableToolResults(msgs, keepRecent = 5): @unchecked
    assertEquals(slim.replaced, 3)
    assert(slim.freedChars > 0)
    // newest 5 remain verbatim
    (4 to 8).foreach { i =>
      val res = slim.messages.flatMap(_.content.toOption.toList.flatten).collectFirst {
        case ContentBlock.ToolResult(id, c, _) if id == s"t$i" => c
      }
      assertEquals(res, Some("x" * 1000), s"t$i must be kept verbatim")
    }
    // oldest 3 slimmed
    (1 to 3).foreach { i =>
      val res = slim.messages.flatMap(_.content.toOption.toList.flatten).collectFirst {
        case ContentBlock.ToolResult(id, c, _) if id == s"t$i" => c
      }
      assert(res.exists(_.contains("slimmed")), s"t$i should be slimmed, got $res")
    }
  }

  test("L1 slim leaves Mail / SubTask / user text untouched, even when old") {
    val mail = asst(toolUse("m1", "Mail"))
    val mailRes = user(toolRes("m1", "mail-result-" + "y" * 5000))
    val sub = asst(toolUse("s1", "SubTask"))
    val subRes = user(toolRes("s1", "subtask-result-" + "z" * 5000))
    val userMsg = Message(MessageRole.User, Left("user original text " + "u" * 5000))
    val msgs = mail :: mailRes :: sub :: subRes :: userMsg :: mkHistory(8, "Read")
    val Some(slim) = CompactUtils.slimCompactableToolResults(msgs, keepRecent = 5): @unchecked
    val allBlocks = slim.messages.flatMap(_.content.toOption.toList.flatten)
    val mailContent = allBlocks.collectFirst { case ContentBlock.ToolResult("m1", c, _) => c }
    val subContent = allBlocks.collectFirst { case ContentBlock.ToolResult("s1", c, _) => c }
    assert(mailContent.exists(_.startsWith("mail-result-")), "Mail result must not be slimmed")
    assert(subContent.exists(_.startsWith("subtask-result-")), "SubTask result must not be slimmed")
    assert(
      slim.messages.exists(_.textContent == "user original text " + "u" * 5000),
      "user original text must be preserved verbatim"
    )
  }

  test("L1 slim produces zero orphan tool_result and zero orphan tool_use (message structure preserved)") {
    val msgs = mkHistory(9, "Bash")
    val Some(slim) = CompactUtils.slimCompactableToolResults(msgs, keepRecent = 2): @unchecked
    assertEquals(slim.messages.size, msgs.size, "no message removed or added")
    val uses = slim.messages
      .flatMap(_.content.toOption.toList.flatten)
      .collect { case ContentBlock.ToolUse(id, _, _, _) =>
        id
      }
      .toSet
    val results = slim.messages
      .flatMap(_.content.toOption.toList.flatten)
      .collect { case ContentBlock.ToolResult(id, _, _) =>
        id
      }
      .toSet
    assertEquals(results, uses, "every tool_result still has its matching tool_use")
  }

  test("slim returns None when there are not enough compactable results") {
    assertEquals(CompactUtils.slimCompactableToolResults(mkHistory(3, "Read"), keepRecent = 5), None)
  }

  test("emergencyClean orphan guard remains reachable via the public helper") {
    val orphanHead = Message(
      MessageRole.User,
      Right(List(ContentBlock.ToolResult("gone", "orphan", None)))
    )
    val msgs = List(orphanHead, Message(MessageRole.User, Left("hello")))
    val cleaned = CompactUtils.dropOrphanHeadToolResults(msgs)
    assertEquals(cleaned.size, 1)
    assertEquals(cleaned.head.textContent, "hello")
  }

  test("emergencyClean never leaves orphan head tool_results after phase-3 truncation") {
    val msgs = (1 to 30).toList.flatMap { i =>
      List(
        asst(toolUse(s"e$i", "Bash")),
        user(toolRes(s"e$i", "x" * 2000))
      )
    }
    val (cleaned, _) = CompactUtils.emergencyClean(msgs, keepAtEnd = 4)
    cleaned.headOption.foreach { head =>
      val allResults = head.content.toOption.toList.flatten.nonEmpty &&
        head.content.toOption.toList.flatten.forall(_.isInstanceOf[ContentBlock.ToolResult])
      assert(!allResults, s"head must not be an orphan tool_result-only message: $head")
    }
  }
end CompactionLadderSpec
