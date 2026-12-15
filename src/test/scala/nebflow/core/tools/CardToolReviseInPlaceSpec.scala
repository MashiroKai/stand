package nebflow.core.tools

import cats.effect.unsafe.implicits.global
import io.circe.{Json, JsonObject}
import io.circe.syntax.*
import munit.FunSuite

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}

/**
 * card-tool-revise-in-place batch (2026-12-15; relaxed-refs + in-place收口).
 *
 *   1. unresolved local references NEVER block rendering: `rendered:true` +
 *      html are present, the raw reference stays blank in the card, the model
 *      face gets a short neutral `unresolved` line + structured warnings (no
 *      prose detail), and the chat header has no warning note;
 *   2. in-place iteration: html → saved file → Edit → Card(filePath) keeps ONE
 *      file in `cards/` with the same `persist.path` across iterations;
 *   3. an external `filePath` (outside `cards/`) is still copied into `cards/`;
 *   4. structural failure ONLY (source can't be saved) → `rendered:false`, no
 *      html, `notRenderedReason` + `nextStep`;
 *   5. relaxed path forms resolve: WSL `/mnt/<d>/…`, MSYS `/<d>/…`, `file:///…`
 *      URLs and backslash paths (normalized forms still run the shared probe);
 *   6. `notes` (decoded-form disclosure) still rides and never blocks.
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
    if !Files.exists(cardsDir) || !Files.isDirectory(cardsDir) then Nil
    else
      val s = Files.list(cardsDir)
      try s.toArray.map(_.asInstanceOf[Path]).toList
      finally s.close()

  private def field(json: Json, name: String): Option[Json] =
    json.hcursor.downField(name).focus

  private def fieldStr(json: Json, name: String): String =
    json.hcursor.get[String](name).toOption.getOrElse("")

  private def persistPathOf(payload: Json): String =
    fieldStr(field(payload, "persist").getOrElse(Json.obj()), "path")

  private def writePng(path: Path): Unit =
    Files.createDirectories(path.getParent)
    val bytes = java.util.Base64.getDecoder.decode(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
    Files.write(path, bytes)

  test("unresolved references do NOT block rendering; model gets a neutral one-line list; header stays clean"):
    val missing = "D:/TokenWorks/captures/audit-desktop/04-missing.png"
    val html = s"""<div class="revise-demo"><img src="$missing" alt="shot"><p>content</p></div>"""
    val input = JsonObject("html" -> html.asJson, "title" -> "Unresolved Ref Demo".asJson)
    val raw = callCard(input)
    val payload = parsePayload(raw)

    assertEquals(
      payload.hcursor.get[Boolean]("rendered").toOption,
      Some(true),
      "unresolved refs must NOT block rendering"
    )
    assertEquals(
      fieldStr(payload, "html").contains(missing),
      true,
      "the unresolved reference stays in the card markup (blank slot)"
    )
    val warnings = payload.hcursor.downField("warnings").as[List[Json]].getOrElse(Nil)
    assertEquals(warnings.length, 1, s"one structured warning expected: $warnings")
    val w = warnings.head
    assertEquals(w.hcursor.get[String]("ref").toOption, Some(missing))
    assertEquals(w.hcursor.get[String]("reason").toOption, Some("not-found"))
    val fileRefs = payload.hcursor.downField("fileRefs")
    assertEquals(fileRefs.get[Int]("failed").toOption, Some(1))

    val persistPath = persistPathOf(payload)
    assert(persistPath.nonEmpty && Files.exists(Path.of(persistPath)), s"source persists normally: $persistPath")
    assertEquals(Path.of(persistPath).getParent.getFileName.toString, "cards")
    assert(!Path.of(persistPath).getFileName.toString.contains("_draft_"), "no _draft_ marker")
    assertEquals(cardFiles.length, 1, s"only one card file written: ${cardFiles.map(_.getFileName)}")
    assertEquals(
      new String(Files.readAllBytes(Path.of(persistPath)), StandardCharsets.UTF_8),
      html,
      "persisted bytes equal the submitted source verbatim"
    )
    val nextStep = fieldStr(payload, "nextStep")
    assert(nextStep.contains(persistPath), s"success nextStep names the saved path: $nextStep")
    assert(nextStep.contains("filePath"), s"success nextStep names filePath: $nextStep")

    val modelFace = CardTool.modelFacingResult(raw)
    val modelJson = io.circe.parser.parse(modelFace).getOrElse(fail(s"model face not JSON: $modelFace"))
    assertEquals(modelJson.hcursor.get[Boolean]("rendered").toOption, Some(true))
    assert(field(modelJson, "html").isEmpty, "model face never carries html")
    val unresolved = fieldStr(modelJson, "unresolved")
    assertEquals(unresolved, "04-missing.png (missing)", s"one neutral line: $unresolved")
    assert(!modelFace.contains("could not"), s"no error wording in model face: $modelFace")
    assert(!modelFace.contains("nearest existing parent"), s"no long prose in model face: $modelFace")
    val modelWarnings = modelJson.hcursor.downField("warnings").as[List[Json]].getOrElse(Nil)
    assertEquals(modelWarnings.length, 1)
    assert(
      field(modelWarnings.head, "detail").isEmpty,
      s"model warnings are structured without prose detail: ${modelWarnings.head}"
    )
    assertEquals(
      modelWarnings.head.hcursor.get[String]("reason").toOption,
      Some("not-found"),
      "structured warning keeps the machine code for tests"
    )
    assert(fieldStr(modelJson, "note").toLowerCase.contains("left blank"), s"note says left blank: $modelFace")
    assert(
      fieldStr(modelJson, "note").toLowerCase.contains("no re-render"),
      s"note says no re-render needed: $modelFace"
    )

    val summary = CardTool.summarizeResult(input, modelFace)
    assertEquals(summary, "Unresolved Ref Demo rendered", "header carries no warning note")

  test("in-place iteration: html → saved card → Edit → Card(filePath) keeps ONE file and the same path"):
    val v1 = """<div class="revise-demo"><p>content v1</p></div>"""
    val first = parsePayload(callCard(JsonObject("html" -> v1.asJson, "title" -> "In Place Demo".asJson)))
    assertEquals(first.hcursor.get[Boolean]("rendered").toOption, Some(true))
    val savedPath = persistPathOf(first)
    val savedFile = Path.of(savedPath)
    assertEquals(cardFiles.length, 1, s"html call writes ONE card file: ${cardFiles.map(_.getFileName)}")

    val v2 = """<div class="revise-demo"><p>content v2</p></div>"""
    Files.write(savedFile, v2.getBytes(StandardCharsets.UTF_8))
    val secondInput = JsonObject("filePath" -> savedPath.asJson)
    assertEquals(secondInput.keys.toSet, Set("filePath"), "the second call input carries only filePath")
    val second = parsePayload(callCard(secondInput))
    assertEquals(second.hcursor.get[Boolean]("rendered").toOption, Some(true))
    assertEquals(fieldStr(second, "html"), v2, "rendered html is the edited file's content")
    assertEquals(persistPathOf(second), savedPath, "persist.path stays the same in-cards file")
    assertEquals(fieldStr(second, "nextStep").contains(savedPath), true, s"nextStep names the stable path: $second")
    assertEquals(cardFiles.length, 1, s"html → edit → filePath keeps ONE card file: ${cardFiles.map(_.getFileName)}")
    assertEquals(cardFiles.head, savedFile)

    val v3 = """<div class="revise-demo"><p>content v3</p></div>"""
    Files.write(savedFile, v3.getBytes(StandardCharsets.UTF_8))
    val third = parsePayload(callCard(JsonObject("filePath" -> savedPath.asJson)))
    assertEquals(fieldStr(third, "html"), v3)
    assertEquals(persistPathOf(third), savedPath)
    assertEquals(cardFiles.length, 1, s"second iteration still keeps ONE card file: ${cardFiles.map(_.getFileName)}")

  test("external filePath: a source outside cards/ is copied into cards/; the copy then iterates in place"):
    val external = root.resolve("project-src.html")
    val html = """<div style="padding:12px">external source</div>"""
    Files.write(external, html.getBytes(StandardCharsets.UTF_8))
    val payload = parsePayload(callCard(JsonObject("filePath" -> external.toAbsolutePath.normalize.toString.asJson)))
    assertEquals(payload.hcursor.get[Boolean]("rendered").toOption, Some(true))
    val persisted = persistPathOf(payload)
    assert(persisted.nonEmpty, s"external source is persisted: $payload")
    assert(Path.of(persisted) != external.toAbsolutePath.normalize, "external source is copied, not used in place")
    assertEquals(Path.of(persisted).getParent.getFileName.toString, "cards")
    assertEquals(new String(Files.readAllBytes(Path.of(persisted)), StandardCharsets.UTF_8), html)
    assert(Files.exists(external), "the original external file is left untouched")
    assertEquals(cardFiles.length, 1, s"exactly one copy lands in cards/: ${cardFiles.map(_.getFileName)}")

    val edited = """<div style="padding:12px">edited external</div>"""
    Files.write(Path.of(persisted), edited.getBytes(StandardCharsets.UTF_8))
    val again = parsePayload(callCard(JsonObject("filePath" -> persisted.asJson)))
    assertEquals(persistPathOf(again), persisted, "the in-cards copy is kept in place on the next call")
    assertEquals(fieldStr(again, "html"), edited)
    assertEquals(cardFiles.length, 1)

  test("structural failure ONLY: an unsaveable source yields rendered=false, no html, and a next step"):
    // A plain file named `cards` makes the card directory impossible to create.
    Files.write(root.resolve("cards"), "blocker".getBytes(StandardCharsets.UTF_8))
    val html = """<div>structural failure probe</div>"""
    val input = JsonObject("html" -> html.asJson, "title" -> "Structural Fail".asJson)
    val raw = callCard(input)
    val payload = parsePayload(raw)
    assertEquals(payload.hcursor.get[Boolean]("rendered").toOption, Some(false))
    assert(field(payload, "html").isEmpty, "a structural failure carries no html")
    val persist = payload.hcursor.downField("persist")
    assertEquals(persist.get[Boolean]("ok").toOption, Some(false))
    assert(
      field(payload, "draftPath").exists(_.isNull),
      s"no draft path when saving failed: ${field(payload, "draftPath")}"
    )
    assert(fieldStr(payload, "notRenderedReason").nonEmpty, s"structural reason present: $payload")
    assert(
      fieldStr(payload, "nextStep").contains("NOT rendered"),
      s"nextStep explains the structural failure: $payload"
    )

    val modelFace = CardTool.modelFacingResult(raw)
    val modelJson = io.circe.parser.parse(modelFace).getOrElse(fail(s"model face not JSON: $modelFace"))
    assertEquals(modelJson.hcursor.get[Boolean]("rendered").toOption, Some(false))
    assert(field(modelJson, "html").isEmpty)
    assertEquals(CardTool.summarizeResult(input, modelFace), "Structural Fail NOT rendered")

  test("relaxed path forms resolve: WSL /mnt/<drive>, MSYS /<drive>, file:/// URL and backslash paths"):
    val img = root.resolve("projects/demo/02_仿真/fig.png")
    writePng(img)
    val abs = img.toAbsolutePath.normalize.toString
    assert(abs.length >= 3 && abs.charAt(1) == ':', s"expected a Windows drive path fixture, got: $abs")
    val drive = abs.charAt(0)
    val lower = drive.toLower
    val rest = abs.substring(3).replace('\\', '/')
    val restEncoded = rest.replace("02_仿真", "02_%E4%BB%BF%E7%9C%9F")
    val forms = List(
      "wsl" -> s"/mnt/$lower/$restEncoded",
      "msys" -> s"/$lower/$rest",
      "file-url" -> s"file:///$drive:/$rest",
      "backslash" -> s"\\mnt\\$lower\\${rest.replace('/', '\\')}"
    )
    forms.foreach { (label, ref) =>
      val html = s"""<div class="path-form"><img src="$ref" alt="fig"></div>"""
      val payload = parsePayload(callCard(JsonObject("html" -> html.asJson, "title" -> s"Path Form ${label}".asJson)))
      assertEquals(payload.hcursor.get[Boolean]("rendered").toOption, Some(true), s"$label renders: $payload")
      assertEquals(
        payload.hcursor.downField("warnings").as[List[Json]].getOrElse(Nil),
        Nil,
        s"$label resolved with no warnings: $payload"
      )
      val outHtml = fieldStr(payload, "html")
      assert(
        outHtml.contains("data:image/png;base64,") || outHtml.contains("/api/nf-file?path="),
        s"$label rewritten to a servable reference: $outHtml"
      )
      assertEquals(payload.hcursor.downField("fileRefs").get[Int]("failed").toOption, Some(0), s"$label no failed refs")
    }

  test("author examples: /mnt/d/projects/PsCube/... resolves to the real D: images (when present)"):
    val names = List(
      "fig1_s13360_asic_chain.png",
      "fig2_asic_discrimination_gcr_sep.png",
      "fig3_asic_unfolding_and_saturation.png"
    )
    val dir = Path.of("D:/projects/PsCube/02_仿真/nustrip_nuslab/figs")
    val files = names.map(dir.resolve)
    if files.forall(Files.exists(_)) then
      val refs = names.map(n => s"/mnt/d/projects/PsCube/02_%E4%BB%BF%E7%9C%9F/nustrip_nuslab/figs/$n")
      val html = refs.map(r => s"""<img src="$r" alt="fig">""").mkString("<div>", "", "</div>")
      val payload = parsePayload(callCard(JsonObject("html" -> html.asJson, "title" -> "Author Examples".asJson)))
      assertEquals(payload.hcursor.get[Boolean]("rendered").toOption, Some(true))
      assertEquals(
        payload.hcursor.downField("warnings").as[List[Json]].getOrElse(Nil),
        Nil,
        s"all three author refs resolve: $payload"
      )
      val outHtml = fieldStr(payload, "html")
      assert(outHtml.contains("/api/nf-file?path="), s"resolved to proxied URLs: $outHtml")
      val fileRefs = payload.hcursor.downField("fileRefs")
      val served =
        fileRefs.get[Int]("proxied").toOption.getOrElse(0) + fileRefs.get[Int]("inlined").toOption.getOrElse(0)
      assertEquals(served, 3, s"all three images served: $fileRefs")
    else println(s"[skip] author example files not present on this host under $dir")

  test("notes: a decoded-form hit is disclosure only and never blocks rendering"):
    val img = root.resolve("plots/space dir/demo shot.png")
    writePng(img)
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
    val persistPath = persistPathOf(payload)
    assert(persistPath.nonEmpty && Files.exists(Path.of(persistPath)), s"success persisted: $persistPath")
    assert(!Path.of(persistPath).getFileName.toString.contains("_draft_"), "notes path renders normally")
    assert(Path.of(persistPath).getParent.getFileName.toString == "cards")
    assert(fieldStr(payload, "nextStep").contains("filePath"), s"success next step present: $payload")

end CardToolReviseInPlaceSpec
