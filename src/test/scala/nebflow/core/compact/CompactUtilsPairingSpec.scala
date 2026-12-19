package nebflow.core.compact

import io.circe.JsonObject
import munit.FunSuite
import nebflow.shared.*

/**
 * #5110 tool-pair legality regression (incident session bot-sess-bot-06ab32b5,
 * 2026-12-17): emergencyClean's phase-2 dropped an assistant message whose only
 * surviving block was a ToolUse (`hasContent` treated ToolUse as empty) while
 * keeping its paired user(tool_result) message later in the list — the orphan
 * `role:"tool"` message landed at wire messages[10] and UTSC/deepseek-flash
 * rejected the request with `messages.[10].tool_call_id ... invalid`.
 *
 * Pins:
 *   P1  the incident shape: a surviving ToolUse assistant is kept, paired with
 *       its later ToolResult (phase-2 branch);
 *   P2  repairToolPairs drops a mid-list orphan tool_result and keeps the
 *       paired neighbours;
 *   P3  dangling ToolUse blocks are dropped while Text/Image/Thinking survive;
 *   P4  out-of-order result-before-use drops both;
 *   P5  a fully legal list is returned unchanged (identity);
 *   P6  the phase-1 small-list exit of emergencyClean also repairs mid-list
 *       orphans.
 */
class CompactUtilsPairingSpec extends FunSuite:

  private def userText(t: String) = Message(MessageRole.User, Left(t))
  private def asstText(t: String) = Message(MessageRole.Assistant, Left(t))

  private def toolUse(id: String): ContentBlock.ToolUse =
    ContentBlock.ToolUse(id, "Read", JsonObject.empty)

  private def toolUseMsg(ids: String*): Message =
    Message(MessageRole.Assistant, Right(ids.toList.map(toolUse)))

  private def toolResultMsg(id: String, content: String = "out"): Message =
    Message(MessageRole.User, Right(List(ContentBlock.ToolResult(id, content, Some(false)))))

  /** Assert wire legality: every result follows a declared use, every use has a result. */
  private def assertPairsLegal(msgs: List[Message], where: => String): Unit =
    val declared = scala.collection.mutable.HashSet.empty[String]
    msgs.foreach { m =>
      m.content.toOption.foreach { blocks =>
        m.role match
          case MessageRole.Assistant =>
            blocks.foreach {
              case ContentBlock.ToolUse(id, _, _, _) => declared += id
              case _ => ()
            }
          case MessageRole.User =>
            blocks.foreach {
              case ContentBlock.ToolResult(id, _, _) =>
                assert(declared.contains(id), s"orphan tool_result '$id' ($where): $msgs")
              case _ => ()
            }
          case _ => ()
      }
    }
    val uses = msgs
      .flatMap(_.content.toOption.toList.flatten)
      .collect { case ContentBlock.ToolUse(id, _, _, _) =>
        id
      }
      .toSet
    val results = msgs
      .flatMap(_.content.toOption.toList.flatten)
      .collect { case ContentBlock.ToolResult(id, _, _) =>
        id
      }
      .toSet
    assertEquals(uses -- results, Set.empty[String], s"dangling tool_use ($where): $msgs")
    assertEquals(results -- uses, Set.empty[String], s"orphan tool_result ($where): $msgs")

  test("P1 incident repro: surviving ToolUse assistant is kept and its later ToolResult stays paired") {
    // size 14, keepAtEnd 6 → safeEnd 8; old results at idx 2/4 are removed, the
    // assistant at idx 3 carries [old1b (removed), keepK (survives)] and keepK's
    // result sits at idx 9 (inside the kept tail). Pre-fix hasContent treated the
    // surviving ToolUse(keepK) as empty and dropped the assistant → orphan result.
    val msgs: List[Message] = List(
      userText("task"), // 0
      toolUseMsg("old1"), // 1
      toolResultMsg("old1"), // 2
      toolUseMsg("old1b", "keepK"), // 3
      toolResultMsg("old1b"), // 4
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
    assertPairsLegal(cleaned, "phase2")
    val useIds = cleaned.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.ToolUse(id, _, _, _) =>
      id
    }
    val resultIds = cleaned.flatMap(_.content.toOption.toList.flatten).collect {
      case ContentBlock.ToolResult(id, _, _) => id
    }
    assert(useIds.contains("keepK"), s"assistant carrying the surviving ToolUse must be kept: $cleaned")
    assert(resultIds.contains("keepK"), s"paired tool_result must be kept: $cleaned")
    assert(!useIds.contains("old1") && !useIds.contains("old1b"), s"removed ToolUse blocks must be gone: $cleaned")
    assertEquals(cleaned.headOption.map(_.role), Some(MessageRole.User), "head must be a user message")
  }

  test("P2 repairToolPairs drops a mid-list orphan tool_result and preserves paired neighbours") {
    val msgs = List(
      userText("hi"),
      toolUseMsg("a"),
      toolResultMsg("a"),
      asstText("ok"),
      toolResultMsg("ghost"),
      asstText("done")
    )
    val repaired = CompactUtils.repairToolPairs(msgs)
    assertEquals(repaired, List(msgs(0), msgs(1), msgs(2), msgs(3), msgs(5)))
    assertPairsLegal(repaired, "mid-list orphan")
    assertEquals(CompactUtils.repairToolPairs(repaired), repaired, "repairToolPairs must be idempotent")
  }

  test("P3 dangling ToolUse blocks dropped; Text/Image/Thinking and mixed messages survive") {
    val img = ContentBlock.Image("AAAA", "image/png")
    val msgs = List(
      userText("hi"),
      Message(
        MessageRole.Assistant,
        Right(
          List(
            ContentBlock.Text("visible reply"),
            ContentBlock.ToolUse("dangling", "Read", JsonObject.empty),
            ContentBlock.Thinking("kept thought")
          )
        )
      ),
      Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("only", "Read", JsonObject.empty)))),
      Message(
        MessageRole.User,
        Right(List(ContentBlock.Text("question"), ContentBlock.ToolResult("ghost2", "x"), img))
      ),
      asstText("tail")
    )
    val repaired = CompactUtils.repairToolPairs(msgs)
    assertEquals(repaired.size, 4)
    val assistantBlocks = repaired(1).content.toOption.get
    assertEquals(assistantBlocks.collect { case ContentBlock.Text(t) => t }, List("visible reply"))
    assertEquals(assistantBlocks.collect { case ContentBlock.Thinking(t, _) => t }, List("kept thought"))
    assert(!assistantBlocks.exists(_.isInstanceOf[ContentBlock.ToolUse]))
    val userBlocks = repaired(2).content.toOption.get
    assert(userBlocks.exists(_.isInstanceOf[ContentBlock.Text]), s"text must survive: $userBlocks")
    assert(userBlocks.exists(_.isInstanceOf[ContentBlock.Image]), s"image must survive: $userBlocks")
    assert(!userBlocks.exists(_.isInstanceOf[ContentBlock.ToolResult]), s"orphan result must drop: $userBlocks")
    assertPairsLegal(repaired, "mixed")
  }

  test("P4 out-of-order result before use drops both sides") {
    val msgs = List(userText("hi"), toolResultMsg("x"), toolUseMsg("x"), asstText("tail"))
    val repaired = CompactUtils.repairToolPairs(msgs)
    assertEquals(repaired, List(msgs(0), msgs(3)))
    assertPairsLegal(repaired, "out-of-order")
  }

  test("P5 legal pair list is returned unchanged") {
    val msgs = List(
      userText("hi"),
      toolUseMsg("a", "b"),
      Message(
        MessageRole.User,
        Right(List(ContentBlock.ToolResult("a", "1", None), ContentBlock.ToolResult("b", "2", None)))
      ),
      asstText("done")
    )
    assertEquals(CompactUtils.repairToolPairs(msgs), msgs)
  }

  test("P7 emergencyClean strips image payloads: estimate drops below hard limit, image-only messages drop") {
    val bigB64 = "A" * 130000 // transport bound ≈ 32.5k tokens
    val cw = 10000
    val hardLimit = (cw * 0.95).toInt
    val msgs: List[Message] = List(
      userText("hello"),
      Message(MessageRole.User, Right(List(ContentBlock.Image(bigB64, "image/png")))),
      toolUseMsg("a"),
      toolResultMsg("a", "x" * 1000),
      Message(MessageRole.User, Right(List(ContentBlock.Image(bigB64, "image/png")))),
      asstText("done")
    )
    assert(TokenEstimator.estimate(msgs) > hardLimit, "fixture must exceed the 0.95 hard limit")
    val (cleaned, desc) = CompactUtils.emergencyClean(msgs, keepAtEnd = 20)
    val estAfter = TokenEstimator.estimate(cleaned)
    assert(estAfter < hardLimit, s"cleaned estimate ($estAfter) must fall below hardLimit ($hardLimit): $desc")
    assert(cleaned.size < msgs.size, s"image-only messages must drop: before=${msgs.size} after=${cleaned.size}")
    assert(
      !cleaned.exists(m => m.content.toOption.exists(_.exists(_.isInstanceOf[ContentBlock.Image]))),
      s"no image payload may survive emergencyClean: $cleaned"
    )
    assert(desc.contains("removed 2 image payloads"), s"desc must report the image strip: $desc")
    assertPairsLegal(cleaned, "image strip")
  }

  test("P8 mixed text+image message keeps its text and loses only the image block") {
    val msgs = List(
      userText("hi"),
      Message(
        MessageRole.User,
        Right(List(ContentBlock.Text("look at this"), ContentBlock.Image("A" * 1000, "image/png")))
      ),
      asstText("ok")
    )
    val (cleaned, _) = CompactUtils.emergencyClean(msgs, keepAtEnd = 20)
    assertEquals(cleaned.size, 3)
    val blocks = cleaned(1).content.toOption.get
    assertEquals(blocks.collect { case ContentBlock.Text(t) => t }, List("look at this"))
    assert(!blocks.exists(_.isInstanceOf[ContentBlock.Image]), s"image block must be dropped: $blocks")
  }

  test("P6 emergencyClean phase-1 (small list) also repairs a mid-list orphan tool_result") {
    val msgs = List(
      userText("hi"),
      toolUseMsg("a"),
      toolResultMsg("a"),
      asstText("ok"),
      toolResultMsg("ghost"),
      userText("again")
    )
    val (cleaned, _) = CompactUtils.emergencyClean(msgs, keepAtEnd = 20)
    assertPairsLegal(cleaned, "phase1")
    val ghostBlocks = cleaned.flatMap(_.content.toOption.toList.flatten).collect {
      case ContentBlock.ToolResult("ghost", _, _) => "ghost"
    }
    assert(ghostBlocks.isEmpty, s"ghost tool_result must be gone: $cleaned")
    assert(cleaned.exists(m => m.textContent.contains("hi")), s"user text messages must survive: $cleaned")
  }

end CompactUtilsPairingSpec
