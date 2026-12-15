package nebflow.core.docedit

import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.shared.{BoundTarget, Message, MessageRole}

class BoundDocContextSpec extends FunSuite:

  private def doc(anchor: Option[Json] = None, params: Map[String, Json] = Map.empty): BoundTarget =
    BoundTarget(
      "doc",
      "/tmp/example.md",
      None,
      "example.md",
      anchor,
      Map("shortDocMaxChars" -> 8000.asJson, "selectionWindowChars" -> 1000.asJson) ++ params
    )

  test("short document (<= 8000 chars) first question carries the whole document text") {
    val text = "# Short\n\nHello bound temp session.\n"
    val selection = Json.obj("kind" -> "selection".asJson, "text" -> "Hello".asJson)
    val inj = BoundDocContext.planInjection(doc(Some(selection)), Some(text), injected = false, prevSig = None).get
    assertEquals(inj.mode, "full")
    assert(inj.block.contains(text), inj.block)
    assert(inj.block.contains("path: /tmp/example.md"))
    assert(inj.block.contains("name: example.md"))
    assert(inj.block.contains("Hello"))
    assertEquals(inj.paramsUpdate.get("contextMode").flatMap(_.asString), Some("full"))
    assertEquals(inj.paramsUpdate.get("contextInjected").flatMap(_.asBoolean), Some(true))
  }

  test("long document (> 8000 chars) carries headings + selection snippet, never the full text") {
    val body = "Lorem ipsum dolor sit amet. " * 600 // > 8000 chars
    val md = s"# Long Title\n\n## Section One\n${body}\n## Section Two\nTAIL_MARKER_UNIQUE\n"
    assert(md.length > 8000)
    val selection = Json.obj("kind" -> "selection".asJson, "text" -> "TAIL_MARKER_UNIQUE".asJson)
    val inj = BoundDocContext.planInjection(doc(Some(selection)), Some(md), injected = false, prevSig = None).get
    assertEquals(inj.mode, "structure")
    assert(inj.block.contains("1: 1 Long Title"), inj.block)
    assert(inj.block.contains("## Section One") || inj.block.contains("Section One"), inj.block)
    assert(inj.block.contains("Section Two"), inj.block)
    assert(inj.block.contains("TAIL_MARKER_UNIQUE"), inj.block)
    assert(inj.block.contains("Read") && inj.block.contains("Grep"), inj.block)
    // full body must NOT be injected (only the heading outline + a bounded snippet
    // around the selection; the 600x repeated body is far larger than the block)
    assert(!inj.block.contains("<document-content>"), inj.block)
    assert(inj.block.length < md.length / 2, s"block=${inj.block.length} doc=${md.length}")
    assert(!inj.block.contains(body), "full repeated body must not be injected")
    // selection snippet window is capped at 2000 chars
    val snippet = BoundDocContext.selectionSnippet(md, Some(selection), 1000)
    assert(snippet.length <= BoundDocContext.MaxSelectionSnippetChars, s"snippet=${snippet.length}")
  }

  test("subsequent turns do not re-inject the document; anchor change injects only a new selection snapshot") {
    val text = "# Doc\nfirst part\nsecond part\n"
    val a1 = Json.obj("kind" -> "selection".asJson, "text" -> "first part".asJson)
    val a2 = Json.obj("kind" -> "selection".asJson, "text" -> "second part".asJson)
    val first = BoundDocContext.planInjection(doc(Some(a1)), Some(text), injected = false, prevSig = None).get
    assertEquals(first.mode, "full")
    // same anchor -> nothing
    assertEquals(
      BoundDocContext.planInjection(doc(Some(a1)), Some(text), injected = true, prevSig = Some(first.anchorSig)),
      None
    )
    // changed anchor -> selection-only update
    val second =
      BoundDocContext.planInjection(doc(Some(a2)), Some(text), injected = true, prevSig = Some(first.anchorSig)).get
    assertEquals(second.mode, "selection")
    assert(second.block.contains("second part"), second.block)
    assert(!second.block.contains("<document-content>"), second.block)
    assert(second.paramsUpdate.contains("lastAnchorSig"))
  }

  test("PDF document first question yields pdf structure and points at PdfPage") {
    val pdf = BoundTarget("doc", "/tmp/paper.pdf", None, "paper.pdf", None, Map.empty)
    val inj =
      BoundDocContext.planInjection(pdf, BoundDocContext.readDocText(pdf.ref), injected = false, prevSig = None).get
    assertEquals(inj.mode, "pdf")
    assert(inj.block.contains("PdfPage"), inj.block)
    assert(inj.block.contains("paper.pdf"))
  }

  test("selectionWindowChars param is honored and capped at 2000") {
    val big = BoundTarget(
      "doc",
      "/tmp/big.md",
      None,
      "big.md",
      Some(Json.obj("kind" -> "selection".asJson, "text" -> "TARGET".asJson)),
      Map("selectionWindowChars" -> 9999.asJson)
    )
    assertEquals(big.selectionWindowChars, 2000)
    val text = ("a" * 5000) + "TARGET" + ("b" * 5000)
    val snippet = BoundDocContext.selectionSnippet(text, big.anchor, big.selectionWindowChars)
    assert(snippet.length <= 2000, s"snippet=${snippet.length}")
    assert(snippet.contains("TARGET"))
  }

  test("appendToLastUserMessage appends the context block to the last real user message") {
    val msgs = List(
      Message(MessageRole.User, Left("first question")),
      Message(MessageRole.User, Left("<system-reminder>time</system-reminder>"))
    )
    val out = BoundDocContext.appendToLastUserMessage(msgs, "<bound-document-context>CTX</bound-document-context>")
    // The trailing system-reminder is skipped; the last real user message gets the block.
    val target = out.head
    assertEquals(target.role, MessageRole.User)
    assertEquals(target.content, Left("first question\n\n<bound-document-context>CTX</bound-document-context>"))
    assertEquals(out(1), msgs(1))
    assertEquals(out.length, 2)
  }

end BoundDocContextSpec
