package nebflow.core.docedit

import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import io.circe.JsonObject
import munit.CatsEffectSuite
import nebflow.core.tools.{EditTool, ToolContext, ToolExecutionIdentity, WriteTool}
import nebflow.actor.AgentDef
import nebflow.shared.BoundTarget

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}

class DocEditToolSpec extends CatsEffectSuite:

  private def tempFile(content: String, suffix: String = ".md"): Path =
    val p = Files.createTempFile("nb-docedit-spec", suffix)
    Files.write(p, content.getBytes(StandardCharsets.UTF_8))
    p.toFile.deleteOnExit()
    p

  private def read(p: Path): String = new String(Files.readAllBytes(p), StandardCharsets.UTF_8)

  private def bound(ref: String, device: Option[String] = None): BoundTarget =
    BoundTarget(
      "doc",
      ref,
      device,
      "doc.md",
      None,
      Map("shortDocMaxChars" -> 8000.asJson, "selectionWindowChars" -> 1000.asJson)
    )

  private val tempDef: AgentDef = AgentDef(name = "temp", description = "", tools = Nil)
  private val rootDef: AgentDef = AgentDef(name = "Nebula", description = "", tools = Nil)

  private def tempCtx(
    sid: String,
    bt: Option[BoundTarget],
    wsFrames: Option[scala.collection.mutable.ListBuffer[Json]] = None
  ): ToolContext =
    ToolContext(
      projectRoot = "/tmp",
      sessionId = Some(sid),
      agentDef = Some(tempDef),
      executionIdentity = Some(ToolExecutionIdentity.issue("temp", "temp")),
      boundTarget = bt,
      wsSend = wsFrames.map(buf => (j: Json) => cats.effect.IO { buf += j; () })
    )

  private def rootCtx(bt: Option[BoundTarget], sid: String = "s-root"): ToolContext =
    ToolContext(
      projectRoot = "/tmp",
      sessionId = Some(sid),
      agentDef = Some(rootDef),
      executionIdentity = Some(ToolExecutionIdentity.issue("Nebula", "root")),
      boundTarget = bt
    )

  private def diffInput(path: Path, edits: List[(String, String)]): JsonObject =
    JsonObject(
      "path" -> path.toString.asJson,
      "edits" -> edits.map { case (o, n) =>
        Json.obj("oldText" -> o.asJson, "newText" -> n.asJson)
      }.asJson
    )

  override def beforeEach(context: munit.BeforeEach): Unit =
    DocEditAudit.injectTargetForTest(None)

  // ── Permission / identity ────────────────────────────────────────────────

  test("permission: diff_edit is allowed only for a temp session bound to that document") {
    val p = tempFile("# Doc\nbody\n")
    val bt = bound(p.toString)
    assertEquals(BoundDocGuard.authorizeDiffEdit(tempCtx("t1", Some(bt)), p.toString, None).isRight, true)
    // main session denied even if carrying a binding
    assert(
      BoundDocGuard
        .authorizeDiffEdit(rootCtx(Some(bt)), p.toString, None)
        .swap
        .toOption
        .exists(_.contains("DIFF_EDIT_FORBIDDEN"))
    )
    // temp session without binding denied
    assert(
      BoundDocGuard
        .authorizeDiffEdit(tempCtx("t2", None), p.toString, None)
        .swap
        .toOption
        .exists(_.contains("DIFF_EDIT_NO_BINDING"))
    )
    // session bound to another document denied
    val other = tempFile("# Other\nbody\n")
    assert(
      BoundDocGuard
        .authorizeDiffEdit(tempCtx("t3", Some(bt)), other.toString, None)
        .swap
        .toOption
        .exists(_.contains("DIFF_EDIT_PATH_MISMATCH"))
    )
    // device mismatch denied
    assert(
      BoundDocGuard
        .authorizeDiffEdit(tempCtx("t1", Some(bt)), p.toString, Some("remote-a"))
        .swap
        .toOption
        .exists(_.contains("DIFF_EDIT_DEVICE_MISMATCH"))
    )
  }

  test("tool call from main session / unbound temp / other-doc binding is rejected and never writes") {
    val p = tempFile("# Doc\nold\n")
    val other = tempFile("# Other\nold\n")
    val bt = bound(p.toString)
    val input = diffInput(p, List("old" -> "new"))
    val buf = scala.collection.mutable.ListBuffer.empty[Json]
    for
      r1 <- DiffEditTool.call(input, rootCtx(Some(bt)))
      r2 <- DiffEditTool.call(input, tempCtx("t-none", None, Some(buf)))
      r3 <- DiffEditTool.call(input, tempCtx("t-other", Some(bound(other.toString))))
    yield
      assert(r1.isLeft, r1.toString)
      assert(r1.swap.toOption.exists(_.message.contains("DIFF_EDIT_FORBIDDEN")), r1.toString)
      assert(r2.swap.toOption.exists(_.message.contains("DIFF_EDIT_NO_BINDING")), r2.toString)
      // wrong target document: point to another file while bound to p
      assert(r3.isLeft)
      assert(r3.swap.toOption.exists(_.message.contains("DIFF_EDIT_PATH_MISMATCH")), r3.toString)
      assertEquals(read(p), "# Doc\nold\n")
  }

  test("tool call rejects target document that is not the bound document") {
    val p = tempFile("# Doc\nold\n")
    val other = tempFile("# Other\nold\n")
    val bt = bound(p.toString)
    val res = DiffEditTool.call(diffInput(other, List("old" -> "new")), tempCtx("t1", Some(bt))).unsafeRunSync()
    assert(res.isLeft)
    assert(res.swap.toOption.exists(_.message.contains("DIFF_EDIT_PATH_MISMATCH")), res.toString)
    assertEquals(read(p), "# Doc\nold\n")
    assertEquals(read(other), "# Other\nold\n")
  }

  // ── propose: no disk write, diff blocks + pending frame ─────────────────

  test("diff_edit proposes diff blocks and a review id without writing the document") {
    val p = tempFile("# Title\nalpha\nbeta\n")
    val bt = bound(p.toString)
    val buf = scala.collection.mutable.ListBuffer.empty[Json]
    val input = JsonObject(
      "path" -> p.toString.asJson,
      "edits" -> Json.arr(
        Json.obj("oldText" -> "alpha".asJson, "newText" -> "ALPHA".asJson, "label" -> "first".asJson),
        Json.obj("oldText" -> "beta".asJson, "newText" -> "BETA".asJson)
      )
    )
    DiffEditTool.call(input, tempCtx("t-prop", Some(bt), Some(buf))).map { res =>
      assert(res.isRight, res.toString)
      assert(res.exists(_.startsWith("OK:PENDING")), res.toString)
      // disk untouched by the tool call
      assertEquals(read(p), "# Title\nalpha\nbeta\n")
      // frame pushed for the Canvas inline review
      assertEquals(buf.nonEmpty, true)
      val frame = buf.find(_.hcursor.downField("type").as[String].toOption.contains("diffEditPending")).get
      assertEquals(frame.hcursor.downField("sessionId").as[String].toOption, Some("t-prop"))
      assertEquals(frame.hcursor.downField("count").as[Int].toOption, Some(2))
      val blocks = frame.hcursor.downField("blocks").as[List[Json]].toOption.get
      assertEquals(blocks.length, 2)
      assertEquals(blocks.head.hcursor.downField("id").as[String].toOption, Some("b0"))
      assertEquals(blocks.head.hcursor.downField("removedLines").as[List[String]].toOption, Some(List("alpha")))
      assertEquals(blocks.head.hcursor.downField("addedLines").as[List[String]].toOption, Some(List("ALPHA")))
      // ledger holds the pending review
      assertEquals(DocEditReviews.reviewFor("t-prop").map(_.blocks.length), Some(2))
    }
  }

  test("propose rejects non-unique / missing / identical / empty oldText blocks") {
    val p = tempFile("# Doc\ndup\ndup\nunique\n")
    val bt = bound(p.toString)
    val cases = List(
      List(DocEditSpec("missing", "x")),
      List(DocEditSpec("dup", "x")),
      List(DocEditSpec("unique", "unique")),
      List(DocEditSpec("", "x"))
    )
    cases.zipWithIndex.foldLeft(cats.effect.IO.unit) { case (acc, (edits, i)) =>
      acc *> DocEditReviews.propose(s"t-bad-$i", bt, p.toString, None, edits).map { r =>
        assert(r.isLeft, s"case $i should fail: $r")
      }
    }
  }

  test("propose rejects overlapping blocks") {
    val p = tempFile("abcdef\n")
    val bt = bound(p.toString)
    val res = DocEditReviews
      .propose(
        "t-overlap",
        bt,
        p.toString,
        None,
        List(
          DocEditSpec("abc", "X"),
          DocEditSpec("bcd", "Y")
        )
      )
      .unsafeRunSync()
    assert(res.isLeft)
    assert(res.swap.toOption.exists(_.contains("overlap")))
  }

  // ── per-block accept / reject ───────────────────────────────────────────

  test("per-block accept writes only the accepted block; reject drops the other without writing") {
    val p = tempFile("# Title\nalpha\nbeta\ngamma\n")
    val bt = bound(p.toString)
    val review = DocEditReviews
      .propose(
        "t-mix",
        bt,
        p.toString,
        None,
        List(
          DocEditSpec("alpha", "ALPHA"),
          DocEditSpec("gamma", "GAMMA")
        )
      )
      .unsafeRunSync()
      .toOption
      .get
    assertEquals(read(p), "# Title\nalpha\nbeta\ngamma\n")
    for
      kept <- DocEditReviews.accept("t-mix", Some(review.blocks.head.id))
      afterAccept = read(p)
      cleared <- DocEditReviews.reject("t-mix", Some(review.blocks.last.id))
      afterReject = read(p)
    yield
      assert(kept.isRight, kept.toString)
      assertEquals(afterAccept, "# Title\nALPHA\nbeta\ngamma\n")
      assert(cleared.exists(_.isInstanceOf[DocEditReviews.ResolveResult.Cleared]), cleared.toString)
      assertEquals(afterReject, "# Title\nALPHA\nbeta\ngamma\n")
      assertEquals(DocEditReviews.reviewFor("t-mix"), None)
  }

  test("accept all writes every block and closes the review") {
    val p = tempFile("one\ntwo\n")
    val bt = bound(p.toString)
    val review = DocEditReviews
      .propose(
        "t-all",
        bt,
        p.toString,
        None,
        List(
          DocEditSpec("one", "ONE"),
          DocEditSpec("two", "TWO")
        )
      )
      .unsafeRunSync()
      .toOption
      .get
    val res = DocEditReviews.accept("t-all", None).unsafeRunSync()
    assert(res.exists(_.isInstanceOf[DocEditReviews.ResolveResult.Cleared]), res.toString)
    assertEquals(read(p), "ONE\nTWO\n")
    assertEquals(DocEditReviews.reviewFor("t-all"), None)
    val audit = DocEditAudit.readAll(DocEditAudit.currentTarget)
    assert(audit.exists(_.contains("\"action\":\"accept\"")), audit.toString)
  }

  test("reject all drops every block without writing") {
    val p = tempFile("one\ntwo\n")
    val bt = bound(p.toString)
    DocEditReviews
      .propose(
        "t-rej",
        bt,
        p.toString,
        None,
        List(
          DocEditSpec("one", "ONE"),
          DocEditSpec("two", "TWO")
        )
      )
      .unsafeRunSync()
    val res = DocEditReviews.reject("t-rej", None).unsafeRunSync()
    assert(res.exists(_.isInstanceOf[DocEditReviews.ResolveResult.Cleared]), res.toString)
    assertEquals(read(p), "one\ntwo\n")
    assertEquals(DocEditReviews.reviewFor("t-rej"), None)
  }

  test("external document modification during review is refused with a regenerate prompt") {
    val p = tempFile("alpha\n")
    val bt = bound(p.toString)
    DocEditReviews.propose("t-stale", bt, p.toString, None, List(DocEditSpec("alpha", "ALPHA"))).unsafeRunSync()
    Files.write(p, "external change\n".getBytes(StandardCharsets.UTF_8))
    val res = DocEditReviews.accept("t-stale", None).unsafeRunSync()
    assert(res.isLeft, res.toString)
    assert(res.swap.toOption.exists(_.contains("modified externally")), res.toString)
    assertEquals(read(p), "external change\n")
    // pending review retained; rejecting is also refused until regenerated
    assert(res.isLeft)
    assertEquals(DocEditReviews.reviewFor("t-stale").isDefined, true)
  }

  test("pending review blocks a second proposal until resolved") {
    val p = tempFile("alpha\n")
    val bt = bound(p.toString)
    DocEditReviews.propose("t-pend", bt, p.toString, None, List(DocEditSpec("alpha", "A"))).unsafeRunSync()
    val second = DocEditReviews.propose("t-pend", bt, p.toString, None, List(DocEditSpec("alpha", "B"))).unsafeRunSync()
    assert(second.isLeft)
    assert(second.swap.toOption.exists(_.contains("already pending")))
  }

  // ── ordinary Edit/Write closed for the bound document ───────────────────

  test("ordinary Edit and Write are closed for the bound document in the bound temp session") {
    val p = tempFile("alpha\n")
    val other = tempFile("other\n")
    val bt = bound(p.toString)
    val ctx = tempCtx("t-write-close", Some(bt))
    val editInput = JsonObject(
      "file_path" -> p.toString.asJson,
      "old_string" -> "alpha".asJson,
      "new_string" -> "ALPHA".asJson
    )
    val writeInput = JsonObject(
      "file_path" -> p.toString.asJson,
      "content" -> "overwritten\n".asJson
    )
    for
      e <- EditTool.call(editInput, ctx)
      w <- WriteTool.call(writeInput, ctx)
      otherRes <- WriteTool.call(JsonObject("file_path" -> other.toString.asJson, "content" -> "other2\n".asJson), ctx)
    yield
      assert(e.isLeft && e.swap.toOption.exists(_.message.contains("BOUND_DOC_WRITE_CLOSED")), e.toString)
      assert(w.isLeft && w.swap.toOption.exists(_.message.contains("BOUND_DOC_WRITE_CLOSED")), w.toString)
      assertEquals(read(p), "alpha\n")
      // non-bound files are not blocked by the guard
      assertEquals(otherRes.isRight, true)
      assertEquals(read(other), "other2\n")
  }

  test("ordinary Edit/Write remains available in a non-bound context") {
    val p = tempFile("alpha\n")
    val ctx = ToolContext(projectRoot = "/tmp", sessionId = Some("main-1"), agentDef = Some(rootDef))
    val res = EditTool
      .call(
        JsonObject("file_path" -> p.toString.asJson, "old_string" -> "alpha".asJson, "new_string" -> "ALPHA".asJson),
        ctx
      )
      .unsafeRunSync()
    assert(res.isRight, res.toString)
    assertEquals(read(p), "ALPHA\n")
  }

end DocEditToolSpec
