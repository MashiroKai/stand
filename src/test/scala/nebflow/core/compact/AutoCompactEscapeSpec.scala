package nebflow.core.compact

import io.circe.JsonObject
import munit.FunSuite
import nebflow.shared.{ContentBlock, Message, MessageRole}

/**
 * 2026-12-18 自动压缩死循环修复批：纯函数面回归（触发估算投影 / 实质进展判据 /
 * 无进展体积收缩 / 保留尾部超大图片占位）。
 */
class AutoCompactEscapeSpec extends FunSuite:

  private def toolTexts(messages: List[Message]): Map[String, String] =
    messages
      .flatMap(_.content.toOption.toList.flatten)
      .collect { case ContentBlock.ToolResult(id, content, _) => id -> content }
      .toMap

  test("estimateRequestTokens prices the request-facing projection, not the raw persisted history") {
    val big = "x" * 40_000
    val mailBody = "M" * 40_000
    val messages =
      List(
        Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("m1", "Mail", JsonObject.empty, None)))),
        Message(MessageRole.User, Right(List(ContentBlock.ToolResult("m1", mailBody, None))))
      ) ++
        (1 to 6).toList.flatMap { i =>
          List(
            Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse(s"t$i", "Bash", JsonObject.empty, None)))),
            Message(MessageRole.User, Right(List(ContentBlock.ToolResult(s"t$i", s"R$i-" + big, None))))
          )
        }
    val raw = TokenEstimator.estimate(messages)
    val projected = CompactUtils.estimateRequestTokens(messages)
    // Old re-runnable Bash result t1 (outside newest-5) is slimmed in the projection
    // (~40k chars ⇒ ~10k tokens freed; the other 5 Bash results stay per keepRecent=5).
    assert(raw - projected >= 9_000, s"raw=$raw projected=$projected")
    val projectedTexts = toolTexts(CompactUtils.requestProjection(messages))
    assert(projectedTexts("t1").startsWith("[Tool output slimmed"), s"t1=${projectedTexts("t1").take(80)}")
    assert(projectedTexts("t6").contains("xxxx"), "newest re-runnable results stay verbatim")
    assertEquals(
      projectedTexts("m1"),
      mailBody,
      "non-compactable Mail tool result must NEVER be slimmed by the request projection"
    )
  }

  test("compactionMadeMaterialProgress requires at least a 10% drop") {
    assert(CompactUtils.compactionMadeMaterialProgress(1000, 900))
    assert(CompactUtils.compactionMadeMaterialProgress(1000, 100))
    assert(!CompactUtils.compactionMadeMaterialProgress(1000, 901))
    assert(!CompactUtils.compactionMadeMaterialProgress(1000, 1000))
    assert(!CompactUtils.compactionMadeMaterialProgress(1000, 1500))
    assert(!CompactUtils.compactionMadeMaterialProgress(0, 0))
  }

  test("shrinkVolumeHog removes oversized image + tool result down to target, preserving structure and user text") {
    val messages = List(
      Message(MessageRole.User, Left("keep this user instruction verbatim")),
      Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("t1", "Bash", JsonObject.empty, None)))),
      Message(MessageRole.User, Right(List(ContentBlock.ToolResult("t1", "R" * 80_000, None)))),
      Message(MessageRole.User, Right(List(ContentBlock.Image("A" * 1_300_000, "image/png"))))
    )
    assert(TokenEstimator.estimate(messages) > 256_000)
    val out = CompactUtils.shrinkVolumeHog(messages, targetTokens = 256_000)
    assert(out.shrunk >= 1, s"detail=${out.detail}")
    assert(TokenEstimator.estimate(out.messages) <= 256_000, s"after=${TokenEstimator.estimate(out.messages)}")
    assertEquals(out.messages.size, messages.size, "message structure preserved (no drops/reorders)")
    val trs = out.messages.flatMap(_.content.toOption.toList.flatten).collect { case tr: ContentBlock.ToolResult => tr }
    assertEquals(trs.map(_.toolUseId), List("t1"), "tool_result stays paired in place")
    assertEquals(
      out.messages.head.content,
      Left("keep this user instruction verbatim"),
      "user prose is never truncated"
    )
    val images = out.messages.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.Image(_, _) => 1 }
    assert(images.isEmpty, "oversized image degraded to a text placeholder")
    // idempotent: second pass has nothing left to shrink
    assertEquals(CompactUtils.shrinkVolumeHog(out.messages, targetTokens = 256_000).shrunk, 0)

    // Tool-result hog on its own: tightened target forces the ToolResult placeholder.
    val toolOnly = List(
      Message(MessageRole.User, Left("keep this user instruction verbatim")),
      Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("t1", "Bash", JsonObject.empty, None)))),
      Message(MessageRole.User, Right(List(ContentBlock.ToolResult("t1", "R" * 80_000, None))))
    )
    val out2 = CompactUtils.shrinkVolumeHog(toolOnly, targetTokens = 5_000)
    assert(out2.shrunk >= 1, s"detail=${out2.detail}")
    assert(TokenEstimator.estimate(out2.messages) <= 5_000)
    val trs2 =
      out2.messages.flatMap(_.content.toOption.toList.flatten).collect { case tr: ContentBlock.ToolResult => tr }
    assertEquals(trs2.map(_.toolUseId), List("t1"))
    assert(
      trs2.head.content.startsWith("[Tool output removed by auto-compaction"),
      s"got=${trs2.head.content.take(80)}"
    )
  }

  test("FullCompact preserved tail replaces an oversized image with a text placeholder") {
    val messages = List(
      Message(MessageRole.User, Left("task 1")),
      Message(MessageRole.Assistant, Left("a1")),
      Message(MessageRole.User, Left("task 2 (active)")),
      Message(MessageRole.Assistant, Left("working")),
      Message(MessageRole.User, Right(List(ContentBlock.Image("A" * 1_300_000, "image/png"))))
    )
    val result = FullCompact.parseResponseDetailed("<summary>1. Current Task: task 2.</summary>", messages)
    assert(result.isRight, clues(result))
    val outcome = result.toOption.get
    assertEquals(outcome.preservedRounds, 1, "the active round still rides the preserved tail")
    val hasImage = outcome.messages.exists(_.content.toOption.exists(_.exists(_.isInstanceOf[ContentBlock.Image])))
    assert(!hasImage, "oversized image must not ride the preserved tail verbatim")
    val placeholder = outcome.messages
      .flatMap(_.content.toOption.toList.flatten)
      .collect { case ContentBlock.Text(t) if t.contains("image omitted from preserved tail") => t }
    assert(placeholder.nonEmpty, s"expected an omission placeholder in ${outcome.messages}")
    assert(
      TokenEstimator.estimate(outcome.messages) < 256_000,
      s"post-compaction estimate must drop below threshold: ${TokenEstimator.estimate(outcome.messages)}"
    )
  }

end AutoCompactEscapeSpec
