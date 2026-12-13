package nebflow.core.processor

import cats.effect.{IO, Ref}
import munit.CatsEffectSuite
import nebflow.shared.{ContentBlock, Message, MessageRole}
import io.circe.JsonObject

/**
 * O-14「终止本轮 + 最小损失续跑」规划面负控。
 *
 * 钉死三件事：①正常现场 ⇒ 从**最后一个已完成**调用续跑且提示语逐字含「已完成的不重做」；
 * ②无已完成调用 ⇒ `None`（出卡不续跑，绝不重造成本）；③末尾悬空的 `tool_use`（有调用没结果）
 * 不是完成点 ⇒ 自动回退到前一个完成的调用（不许把「未完成的调用」当正常点）。
 */
class MinimalLossResumeSpec extends CatsEffectSuite:

  private def assistantToolUse(id: String, name: String) =
    Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse(id, name, JsonObject.empty))))

  private def toolResult(id: String, content: String) =
    Message(MessageRole.User, Right(List(ContentBlock.ToolResult(id, content))))

  test("plans a resume from the LAST completed tool call, with the 'do not redo' instruction verbatim") {
    val msgs = List(
      Message(MessageRole.User, Left("refactor the module")),
      assistantToolUse("t1", "Read"),
      toolResult("t1", "file contents"),
      assistantToolUse("t2", "Edit"),
      toolResult("t2", "edited 3 lines"),
      Message(MessageRole.Assistant, Right(List(ContentBlock.Thinking("...", None))))
    )
    val p = MinimalLossResume.plan(msgs)
    assert(p.isDefined, "a resume plan must exist when a completed tool call exists")
    assertEquals(p.get.toolCallId, "t2", "the LAST completed call is the resume point")
    assertEquals(p.get.toolName, "Edit")
    assert(p.get.prompt.contains("已完成的不重做"), s"the prompt must say it verbatim: ${p.get.prompt}")
    assert(p.get.prompt.contains("edited 3 lines"), "the re-sent tool_result must ride the trigger")
    assertEquals(MinimalLossResume.describe(p.get).contains("t2"), true)
  }

  test("negative control: no completed tool call at all ⇒ no plan (card only, never recompute from scratch)") {
    val msgs = List(
      Message(MessageRole.User, Left("just chat")),
      Message(MessageRole.Assistant, Right(List(ContentBlock.Text("hello"))))
    )
    assertEquals(MinimalLossResume.plan(msgs), None)
  }

  test("negative control: a trailing tool_use WITHOUT a result is not a completion point (falls back)") {
    val msgs = List(
      Message(MessageRole.User, Left("go")),
      assistantToolUse("t1", "Read"),
      toolResult("t1", "ok"),
      assistantToolUse("t2", "Bash") // 有调用、无结果：不可当正常完成点
    )
    val p = MinimalLossResume.plan(msgs)
    assertEquals(p.map(_.toolCallId), Some("t1"), "must fall back to the last call that actually completed")
  }

  test("attempt cap reuses the delegate revival budget (no new prop)") {
    assert(!MinimalLossResume.exhausted(0))
    assert(MinimalLossResume.exhausted(nebflow.shared.Defaults.DelegateRevivalMaxPerTask))
  }

  // ── O-14 注入面（terminateTurn 轨）：三出口都不许静默 ──────────────────────

  private def withCards[A](body: Ref[IO, List[nebflow.core.processor.HumanDecision.Request]] => IO[A]): IO[A] =
    for
      cards <- Ref.of[IO, List[nebflow.core.processor.HumanDecision.Request]](Nil)
      _ <- IO(nebflow.core.processor.HumanDecision.clear())
      _ <- IO(nebflow.core.processor.HumanDecision.clearLedger())
      _ <- IO(
        nebflow.core.processor.HumanDecision.install(
          new nebflow.core.processor.HumanDecision.Face:
            def raise(req: nebflow.core.processor.HumanDecision.Request): IO[String] =
              cards.update(req :: _).as(s"card-${req.gate}")
        )
      )
      out <- body(cards)
      _ <- IO(nebflow.core.processor.HumanDecision.clear())
      _ <- IO(nebflow.core.processor.HumanDecision.clearLedger())
    yield out

  test("injection: a completed call is re-sent verbatim as the resume trigger (O-14)") {
    val msgs = List(
      Message(MessageRole.User, Left("go")),
      assistantToolUse("t1", "Edit"),
      toolResult("t1", "patched 2 files")
    )
    withCards { cards =>
      for
        sent <- Ref.of[IO, List[String]](Nil)
        ok <- MinimalLossResume.resume(msgs, p => sent.update(p :: _), "s-1", "s-1")
        got <- sent.get
        cs <- cards.get
      yield
        assertEquals(ok, true, "an injection must report success")
        assertEquals(cs, Nil, "a successful injection must not raise a card")
        assertEquals(got.size, 1, s"exactly one resume trigger expected, got: $got")
        assert(got.head.contains("已完成的不重做"), s"prompt contract: ${got.head}")
        assert(got.head.contains("patched 2 files"), "the tool_result must ride the trigger")
    }
  }

  test("negative control: no completed call ⇒ card, ZERO injection (never recompute)") {
    val msgs = List(Message(MessageRole.User, Left("chat only")))
    withCards { cards =>
      for
        sent <- Ref.of[IO, List[String]](Nil)
        ok <- MinimalLossResume.resume(msgs, p => sent.update(p :: _), "s-2", "s-2")
        got <- sent.get
        cs <- cards.get
      yield
        assertEquals(ok, false)
        assertEquals(got, Nil, "no completed call ⇒ no trigger")
        assertEquals(cs.size, 1, s"a card must be raised, got: $cs")
        assertEquals(cs.head.gate, "MinimalLossResume")
        assert(cs.head.detail.contains("不重造"), s"the card must explain the negative control: ${cs.head.detail}")
    }
  }

  test("negative control: attempt cap exhausted ⇒ card, ZERO injection") {
    val msgs = List(
      Message(MessageRole.User, Left("go")),
      assistantToolUse("t1", "Read"),
      toolResult("t1", "ok")
    )
    withCards { cards =>
      for
        sent <- Ref.of[IO, List[String]](Nil)
        ok <- MinimalLossResume.resume(
          msgs,
          p => sent.update(p :: _),
          "s-3",
          "s-3",
          attempts = nebflow.shared.Defaults.DelegateRevivalMaxPerTask
        )
        got <- sent.get
        cs <- cards.get
      yield
        assertEquals(ok, false)
        assertEquals(got, Nil)
        assertEquals(cs.size, 1)
        assert(cs.head.title.contains("用尽"), s"the card must say why: ${cs.head.title}")
    }
  }
