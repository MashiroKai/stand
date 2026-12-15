package nebflow.core.tools

import cats.effect.unsafe.implicits.global
import io.circe.{Json, JsonObject}
import io.circe.syntax.*
import munit.FunSuite

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}

/**
 * card-tool-revise-in-place batch (2026-12-15) — the three Card outcome paths.
 *
 *   1. failure (any `warnings` entry): NOT rendered (no html in payload),
 *      source saved verbatim as an unrendered draft (`_draft_` name), result
 *      carries the per-reference error list, the draft's absolute path and a
 *      one-line next step; the model-facing projection exposes the same facts
 *      and the chat header says NOT rendered;
 *   2. fix path: Edit the draft file, then Card(filePath=<draft>) renders it
 *      with only `filePath` in the second call's input;
 *   3. success: payload keeps `persist` and adds `nextStep`; the persisted
 *      source equals the submitted bytes;
 *   4. `notes` (decoded-form disclosure, e.g. `+` folded to a space) never
 *      blocks rendering.
 */
class CardToolReviseInPlaceSpec extends FunSuite:

  private val cardTool: Tool =
    ToolRegistry.TOOL_MAP.getOrElse("Card", fail("Card is not registered"))

  private val ctx = ToolContext(
    projectRoot = os.pwd.toString,
    sessionId = Some("3f2b0c1a-1111-2222-3333-444455556666")
  )

  private var savedRoot: os.Path = scala.compiletime.uninitialized
  private var root: Path = null

  override def beforeAll(): Unit =
    nebflow.core.FilePolicyPort.install(nebflow.gateway.NfFilePolicy)
    savedRoot = nebflow.shared.PathUtil.dataRoot

  override def afterAll(): Unit =
    nebflow.shared.PathUtil.setDataRoot(savedRoot)

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    root = Files.createTempDirectory("card-revise-in-place-")
    Files.createDirectories(root.resolve("plots/space dir"))
    nebflow.shared.PathUtil.setDataRoot(os.Path(root))

  override def afterEach(context: AfterEach): Unit =
    nebflow.shared.PathUtil.setDataRoot(savedRoot)
    deleteTree(root)
    super.afterEach(context)

  private def deleteTree(p: Path): Unit =
    if p != null && Files.exists(p) then
      val s = Files.walk(p)
      try s.sorted(java.util.Comparator.reverseOrder()).forEach(x => Files.deleteIfExists(x))
      finally s.close()

  private def callCard(input: JsonObject): String =
    cardTool.call(input, ctx).unsafeRunSync() match
      case Right(body) => body
      case Left(err) => fail(s"expected Right, got Left(${err.message})")

  private def parsePayload(result: String): Json =
    assert(result.startsWith("___CARD_HTML___"), s"expected card sentinel, got: ${result.take(120)}")
    io.circe.parser.parse(result.stripPrefix("___CARD_HTML___")).getOrElse(fail(s"invalid payload: $result"))

  private def cardsDir: Path = root.resolve("cards")

  private def cardFiles: List[Path] =
    if !Files.exists(cardsDir) then Nil
    else
      val s = Files.list(cardsDir)
      try s.toArray.map(_.asInstanceOf[Path]).toList
      finally s.close()

  private def field(json: Json, name: String): Option[Json] =
    json.hcursor.downField(name).focus

  private def fieldStr(json: Json, name: String): String =
    json.hcursor.get[String](name).toOption.getOrElse("")

  test("failure: blocking warning does NOT render, persists an unrendered draft verbatim, and reports errors + draft + next step"):
    val html =
      """<div class="revise-demo"><img src="images/missing.png" alt="shot"><p>content</p></div>"""
    val input = JsonObject("html" -> html.asJson, "title" -> "Revise Failure Demo".asJson)
    val raw = callCard(input)
    val payload = parsePayload(raw)

    assertEquals(payload.hcursor.get[Boolean]("rendered").toOption, Some(false), "blocking warnings must set rendered=false")
    assert(field(payload, "html").isEmpty, "a failed render must not carry html")
    val warnings = payload.hcursor.downField("warnings").as[List[Json]].getOrElse(Nil)
    assertEquals(warnings.length, 1, s"one warning expected: $warnings")
    val w = warnings.head
    assertEquals(w.hcursor.get[String]("ref").toOption, Some("images/missing.png"))
    assertEquals(w.hcursor.get[String]("reason").toOption, Some("unresolvable"))
    assert(w.hcursor.get[String]("detail").toOption.exists(_.contains("relative")), s"detail: $w")
    assert(w.hcursor.downField("resolvedPath").focus.exists(_.isNull), "unresolvable ref carries resolvedPath=null")

    val draftPath = fieldStr(payload, "draftPath")
    assert(draftPath.nonEmpty, "draftPath must be present")
    val persist = payload.hcursor.downField("persist")
    assertEquals(persist.get[Boolean]("ok").toOption, Some(true))
    assertEquals(persist.get[Boolean]("draft").toOption, Some(true))
    assertEquals(persist.get[String]("path").toOption, Some(draftPath))
    val nextStep = fieldStr(payload, "nextStep")
    assert(nextStep.contains(draftPath), s"nextStep must name the draft path: $nextStep")
    assert(nextStep.contains("filePath"), s"nextStep must name filePath: $nextStep")
    assert(nextStep.toLowerCase.contains("do not resend"), s"nextStep must say not to resend: $nextStep")

    val draftFile = Path.of(draftPath)
    assert(Files.exists(draftFile), s"draft file must exist: $draftPath")
    assertEquals(draftFile.getParent.getFileName.toString, "cards", "draft lives in the card dir")
    assert(draftFile.getFileName.toString.contains("_draft_"), s"draft name must be recognizable: ${draftFile.getFileName}")
    assertEquals(
      new String(Files.readAllBytes(draftFile), StandardCharsets.UTF_8),
      html,
      "draft bytes must equal the submitted source verbatim"
    )
    assertEquals(cardFiles.length, 1, s"only the draft file may be written on failure: ${cardFiles.map(_.getFileName)}")

    val modelFace = CardTool.modelFacingResult(raw)
    val modelJson = io.circe.parser.parse(modelFace).getOrElse(fail(s"model face not JSON: $modelFace"))
    assertEquals(modelJson.hcursor.get[Boolean]("rendered").toOption, Some(false))
    assertEquals(fieldStr(modelJson, "draftPath"), draftPath)
    assertEquals(modelJson.hcursor.downField("warnings").as[List[Json]].getOrElse(Nil).length, 1)
    assertEquals(fieldStr(modelJson, "nextStep"), nextStep)
    assert(field(modelJson, "html").isEmpty, "model face succeeds without html")

    val summary = CardTool.summarizeResult(input, modelFace)
    assert(summary.contains("NOT rendered"), s"header must not claim rendered: $summary")
    assert(summary.contains("NOT proxied"), s"header must surface the failure: $summary")

  test("fix path: Edit the draft, then Card(filePath) renders with only filePath as input"):
    val broken = """<div class="revise-demo"><img src="images/missing.png" alt="shot"><p>content</p></div>"""
    val first = parsePayload(callCard(JsonObject("html" -> broken.asJson, "title" -> "Fix Path Demo".asJson)))
    assertEquals(first.hcursor.get[Boolean]("rendered").toOption, Some(false))
    val draftPath = fieldStr(first, "draftPath")
    val draftFile = Path.of(draftPath)

    // Simulate the model's Edit step on the draft file.
    val fixed = """<div class="revise-demo"><p>content</p><span>fixed</span></div>"""
    Files.write(draftFile, fixed.getBytes(StandardCharsets.UTF_8))

    val secondInput = JsonObject("filePath" -> draftPath.asJson)
    assertEquals(secondInput.keys.toSet, Set("filePath"), "the second call input carries only filePath")
    val raw2 = callCard(secondInput)
    val payload2 = parsePayload(raw2)
    assertEquals(payload2.hcursor.get[Boolean]("rendered").toOption, Some(true), "fixed render must succeed")
    assertEquals(payload2.hcursor.downField("warnings").as[List[Json]].getOrElse(Nil), Nil)
    assertEquals(fieldStr(payload2, "html"), fixed, "rendered html is the edited draft content")
    val persisted2 = fieldStr(payload2.hcursor.downField("persist").focus.getOrElse(Json.obj()), "path")
    assertEquals(
      new String(Files.readAllBytes(Path.of(persisted2)), StandardCharsets.UTF_8),
      fixed,
      "successful re-render saves the edited source verbatim"
    )
    assert(!Path.of(persisted2).getFileName.toString.contains("_draft_"), "a rendered card is not saved as a draft")
    assert(fieldStr(payload2, "nextStep").contains(persisted2), s"success nextStep names the new saved path: $payload2")

  test("success: payload keeps persist and carries the revise hint; summary says rendered"):
    val html = """<div style="padding:12px">ok</div>"""
    val input = JsonObject("html" -> html.asJson, "title" -> "Success Hint Demo".asJson)
    val raw = callCard(input)
    val payload = parsePayload(raw)

    assertEquals(payload.hcursor.get[Boolean]("rendered").toOption, Some(true))
    assertEquals(fieldStr(payload, "html"), html)
    assertEquals(payload.hcursor.downField("warnings").as[List[Json]].getOrElse(Nil), Nil)
    assertEquals(payload.hcursor.downField("notes").as[List[Json]].getOrElse(Nil), Nil)

    val persist = payload.hcursor.downField("persist")
    assertEquals(persist.get[Boolean]("ok").toOption, Some(true))
    assertEquals(persist.get[Boolean]("draft").toOption, Some(false))
    val path = persist.get[String]("path").getOrElse("")
    assert(path.nonEmpty && Files.exists(Path.of(path)), s"persisted source must exist: $path")
    assertEquals(
      new String(Files.readAllBytes(Path.of(path)), StandardCharsets.UTF_8),
      html,
      "persisted bytes equal the submitted source"
    )
    val nextStep = fieldStr(payload, "nextStep")
    assert(nextStep.contains(path), s"nextStep names the persisted path: $nextStep")
    assert(nextStep.contains("filePath"), s"nextStep names filePath: $nextStep")
    assert(nextStep.toLowerCase.contains("do not resend"), s"nextStep says not to resend: $nextStep")

    val modelFace = CardTool.modelFacingResult(raw)
    val modelJson = io.circe.parser.parse(modelFace).getOrElse(fail(s"model face not JSON: $modelFace"))
    assertEquals(modelJson.hcursor.get[Boolean]("rendered").toOption, Some(true))
    assertEquals(fieldStr(modelJson.hcursor.downField("persist").focus.getOrElse(Json.obj()), "path"), path)
    assertEquals(fieldStr(modelJson, "nextStep"), nextStep)
    assert(field(modelJson, "html").isEmpty, "model face still never carries html")

    assertEquals(CardTool.summarizeResult(input, modelFace), "Success Hint Demo rendered")

  test("notes: a decoded-form hit is disclosure only and never blocks rendering"):
    // The raw `+`-spelled reference names no file; the plus-folded form names
    // the real space-bearing file ⇒ `notes` is emitted and the card renders.
    val img = root.resolve("plots/space dir/demo shot.png")
    Files.write(img, Array[Byte](1, 2, 3, 4))
    val real = img.toAbsolutePath.normalize.toString.replace('\\', '/')
    val plusSpelled = real.replace(" ", "+")
    assert(plusSpelled != real, s"fixture must exercise the decoded form: $real")
    val html = s"""<div><img src="$plusSpelled" alt="shot"><p>content</p></div>"""
    val input = JsonObject("html" -> html.asJson, "title" -> "Notes Non Blocking".asJson)
    val raw = callCard(input)
    val payload = parsePayload(raw)

    assertEquals(payload.hcursor.get[Boolean]("rendered").toOption, Some(true), s"notes must not block: $payload")
    assertEquals(field(payload, "html").isDefined, true)
    assertEquals(payload.hcursor.downField("warnings").as[List[Json]].getOrElse(Nil), Nil)
    val notes = payload.hcursor.downField("notes").as[List[String]].getOrElse(Nil)
    assert(notes.nonEmpty, s"decoded-form disclosure must be present: $payload")
    val persistPath = fieldStr(payload.hcursor.downField("persist").focus.getOrElse(Json.obj()), "path")
    assert(persistPath.nonEmpty && Files.exists(Path.of(persistPath)), s"success persisted: $persistPath")
    assert(!Path.of(persistPath).getFileName.toString.contains("_draft_"), "notes path renders normally")
    assert(fieldStr(payload, "nextStep").contains("filePath"), s"success next step present: $payload")

end CardToolReviseInPlaceSpec
