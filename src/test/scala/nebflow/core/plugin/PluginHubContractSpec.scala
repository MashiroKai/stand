package nebflow.core.plugin

import io.circe.Json
import munit.FunSuite

import java.io.ByteArrayInputStream
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.zip.ZipInputStream

/**
 * Plugin Hub 契约 v1（T0 #5278）单测：
 *  - 12 个官方 listing 初稿 + contract fixtures（index / manifest / listing）全部通过严格校验；
 *  - golden fixtures：内容树 digest 与 `PluginRegistry.computeDigest` 逐字节一致，
 *    zip sha256 / digest / 文件清单与 expected.json 一致，
 *    规范化 viewers 与包内真实声明一致；
 *  - 现役读端 `PluginSourceCheck.parseIndex` / `parseVersionManifest` 能读 fixtures（兼容）；
 *  - 三件 JSON 的契约正反例（schema 门、必填字段、枚举、hex/扩展名格式、requires 嵌套）。
 */
class PluginHubContractSpec extends FunSuite:

  private val contractDir: os.Path = os.pwd / "contracts" / "plugin-hub" / "v1"
  private val fixturesDir: os.Path = contractDir / "fixtures"
  private val listingsDir: os.Path = contractDir / "listings"
  private val examplesDir: os.Path = os.pwd / "examples"

  private def readJson(p: os.Path): Json =
    io.circe.parser.parse(os.read(p)) match
      case Right(j) => j
      case Left(err) => fail(s"invalid JSON at $p: ${err.message}")

  private def validateOrFail(result: Either[List[String], Any], what: String): Unit =
    result match
      case Right(_) => ()
      case Left(errs) => fail(s"$what failed contract validation:\n  - ${errs.mkString("\n  - ")}")

  private def errorsOf(result: Either[List[String], Any]): List[String] =
    result match
      case Left(errs) => errs
      case Right(_) => Nil

  private def extractZip(bytes: Array[Byte], dest: os.Path): List[String] =
    os.makeDir.all(dest)
    val zis = new ZipInputStream(new ByteArrayInputStream(bytes))
    val names = scala.collection.mutable.ListBuffer.empty[String]
    try
      var entry = zis.getNextEntry
      while entry != null do
        if !entry.isDirectory then
          val rel = entry.getName
          names += rel
          val out = dest / os.SubPath(rel)
          os.makeDir.all(out / os.up)
          os.write.over(out, zis.readAllBytes())
        zis.closeEntry()
        entry = zis.getNextEntry
    finally zis.close()
    names.toList

  // ── 1. 12 个官方 listing 初稿 ─────────────────────────────────

  test("12 official listing drafts validate and cover the 12 expected package ids"):
    val files = os.list(listingsDir).filter(_.ext == "json").map(_.last).toList.sorted
    val expectedFiles = PluginHubContract.ExpectedOfficialIds.sorted.map(_ + ".json")
    assertEquals(files, expectedFiles, "listings/ must contain exactly the 12 official package drafts")
    expectedFiles.foreach { fn =>
      val p = listingsDir / fn
      val json = readJson(p)
      validateOrFail(PluginHubContract.validateListing(json), fn)
      val doc = PluginHubContract.validateListing(json).toOption.get
      assertEquals(doc.id + ".json", fn, "listing id must match the filename")
      assertEquals(doc.status, "published")
      assertEquals(doc.publisher.publisherClass, "official")
      assert(doc.kind.nonEmpty)
      assert(doc.summary.asString.exists(_.nonEmpty))
    }

  test("office-viewers listing draft carries kind/extensions/permissionsSummary/minEngine/thirdParty/sizeBytes"):
    val doc = PluginHubContract.validateListing(readJson(listingsDir / "office-viewers.json")).toOption.get
    assertEquals(doc.kind, List("canvas"))
    assertEquals(doc.extensions, List(".docx", ".pptx", ".xlsx"))
    assertEquals(doc.permissionsSummary, List("file.read"))
    assertEquals(doc.minEngine, Some("2026.12.0"))
    assertEquals(doc.thirdParty.map(_.name), List("mammoth.js", "SheetJS Community Edition"))
    assertEquals(doc.thirdParty.map(_.license), List("BSD-2-Clause", "Apache-2.0"))
    assert(doc.thirdParty.forall(_.sha256.exists(_.length == 64)))
    assert(doc.sizeBytes.exists(_ > 1500000L))
    assertEquals(doc.license, Some("MIT"))

  // ── 2. fixtures 全部通过契约校验 + 现役读端兼容 ────────────────

  test("contract fixtures index/manifests/listings all validate"):
    validateOrFail(PluginHubContract.validateIndex(readJson(fixturesDir / "index.json")), "fixtures/index.json")
    val idx = PluginHubContract.validateIndex(readJson(fixturesDir / "index.json")).toOption.get
    assertEquals(idx.schema, 1)
    assertEquals(idx.plugins.map(_.id).sorted, PluginHubContract.ExpectedOfficialIds.sorted)
    List("minimal", "office-viewers").foreach { name =>
      validateOrFail(
        PluginHubContract.validateManifest(readJson(fixturesDir / name / "manifest.json")),
        s"fixtures/$name/manifest.json"
      )
      validateOrFail(
        PluginHubContract.validateListing(readJson(fixturesDir / name / "listing.json")),
        s"fixtures/$name/listing.json"
      )
    }

  test("existing PluginSourceCheck tolerant parser accepts index and manifests (old-client compatibility)"):
    val index = PluginSourceCheck.parseIndex(os.read(fixturesDir / "index.json"))
    assert(index.isDefined, "PluginSourceCheck.parseIndex must accept the v1 index fixture")
    assertEquals(index.get.plugins.size, 12)
    val officeEntry = index.get.entry("office-viewers")
    assert(officeEntry.isDefined)
    assertEquals(officeEntry.get.latest, Some("0.1.0"))
    assert(officeEntry.get.manifest.isEmpty, "index entry omits manifest => derived <dir>/<id>/manifest.json")

    List("minimal" -> "minimal-viewer", "office-viewers" -> "office-viewers").foreach { case (dir, id) =>
      val m = PluginSourceCheck.parseVersionManifest(os.read(fixturesDir / dir / "manifest.json"))
      assert(m.isDefined, s"PluginSourceCheck.parseVersionManifest must accept $dir manifest")
      val v = m.get.versions.headOption.getOrElse(fail(s"$dir manifest has no versions"))
      assertEquals(m.get.id, Some(id))
      assertEquals(v.minEngine, Some("2026.12.0"), "requires.minEngine is read by PluginSourceCheck")
      assert(v.manifestSchema.contains("1.0.0") || v.manifestSchema.contains("1.1.0"))
      val art = v.artifacts.headOption.getOrElse(fail("no artifact"))
      assert(art.usableForZipInstall, "fixture artifact must be install-usable")
    }

  // ── 3. golden fixtures：sha256 / digest / 与 PluginRegistry 一致 ─

  test("office-viewers golden fixture: digest matches PluginRegistry.computeDigest and committed zip"):
    val expected = readJson(fixturesDir / "office-viewers" / "expected.json").hcursor
    val expectedDigest = expected.downField("digest").as[String].getOrElse(fail("missing digest"))
    val expectedSha = expected.downField("sha256").as[String].getOrElse(fail("missing sha256"))
    val expectedCount = expected.downField("fileCount").as[Int].getOrElse(fail("missing fileCount"))
    val expectedBytes = expected.downField("sizeBytes").as[Long].getOrElse(fail("missing sizeBytes"))

    val realDir = examplesDir / "office-viewers"
    val contractDigest = PluginHubContract.digestOfDir(realDir).toOption.get
    assertEquals(contractDigest._1, expectedDigest, "contract digest must equal golden fixture")
    assertEquals(contractDigest._2, expectedCount)

    val registryDigest = PluginRegistry.computeDigest(realDir).toOption.get
    assertEquals(registryDigest._1, contractDigest._1, "digest must be byte-identical to PluginRegistry.computeDigest")
    assertEquals(registryDigest._2, contractDigest._2)

    val realSize = os.walk(realDir).filter(os.isFile).map(os.size).sum
    assertEquals(realSize, expectedBytes)

    val zipBytes = os.read.bytes(fixturesDir / "office-viewers" / "office-viewers-0.1.0.zip")
    assertEquals(PluginHubContract.sha256Hex(zipBytes), expectedSha, "committed zip sha256 must equal golden fixture")
    val tmp = os.Path(Files.createTempDirectory("nb-hub-fixture-office"))
    try
      val names = extractZip(zipBytes, tmp)
      assertEquals(names.size, expectedCount)
      assert(names.contains("plugin.json"), "zip root = package root (plugin.json at top)")
      assert(names.exists(_.startsWith("viewers/vendor/")), "vendored viewer assets must stay in the zip")
      val extractedDigest = PluginHubContract.digestOfDir(tmp).toOption.get
      assertEquals(extractedDigest._1, expectedDigest, "digest of extracted zip must equal golden fixture")
      assertEquals(PluginRegistry.computeDigest(tmp).toOption.get._1, expectedDigest)
    finally os.remove.all(tmp)

  test("minimal synthetic fixture (schema 1.1.0 + inline contributes.viewers): digest/sha256/normalized viewers"):
    val expected = readJson(fixturesDir / "minimal" / "expected.json").hcursor
    val expectedDigest = expected.downField("digest").as[String].getOrElse(fail("missing digest"))
    val expectedSha = expected.downField("sha256").as[String].getOrElse(fail("missing sha256"))
    val expectedCount = expected.downField("fileCount").as[Int].getOrElse(fail("missing fileCount"))
    val pkgDir = fixturesDir / "minimal" / "package"

    val d1 = PluginHubContract.digestOfDir(pkgDir).toOption.get
    val d2 = PluginRegistry.computeDigest(pkgDir).toOption.get
    assertEquals(d1._1, expectedDigest)
    assertEquals(d2._1, d1._1, "digest must be byte-identical to PluginRegistry.computeDigest")
    assertEquals(d1._2, expectedCount)

    val zipBytes = os.read.bytes(fixturesDir / "minimal" / "minimal-viewer-1.0.0.zip")
    assertEquals(PluginHubContract.sha256Hex(zipBytes), expectedSha)
    val tmp = os.Path(Files.createTempDirectory("nb-hub-fixture-minimal"))
    try
      val names = extractZip(zipBytes, tmp)
      assert(names.contains("plugin.json"))
      assertEquals(PluginHubContract.digestOfDir(tmp).toOption.get._1, expectedDigest)
    finally os.remove.all(tmp)

    val manifest = readJson(pkgDir / "plugin.json")
    assertEquals(
      manifest.hcursor.downField("$schema").as[String].toOption,
      Some("https://mystand.space/schemas/plugin/1.1.0/plugin.schema.json")
    )
    assert(manifest.hcursor.downField("contributes").downField("viewers").as[List[Json]].toOption.exists(_.size == 1))
    val viewers = expected.downField("viewers").as[List[Json]].getOrElse(fail("missing normalized viewers"))
    assertEquals(viewers.size, 1)
    val v = viewers.head.hcursor
    assertEquals(v.downField("fullId").as[String].toOption, Some("minimal-viewer/demo"))
    assertEquals(v.downField("extensions").as[List[String]].toOption, Some(List(".demo")))
    assertEquals(v.downField("permissions").as[List[String]].toOption, Some(List("file.read")))
    assertEquals(v.downField("entry").as[String].toOption, Some("viewers/demo.html"))
    assertEquals(v.downField("binary").as[Boolean].toOption, Some(false))
    assertEquals(v.downField("priority").as[Int].toOption, Some(50))

  test("office-viewers normalized viewers fixture matches real org.nebflow/viewers.json"):
    val expected = readJson(fixturesDir / "office-viewers" / "expected.json").hcursor
    val viewers = expected.downField("viewers").as[List[Json]].getOrElse(fail("missing normalized viewers"))
    assertEquals(
      viewers.map(_.hcursor.downField("id").as[String].toOption).flatten.sorted,
      List("docx", "pptx", "xlsx")
    )
    val real = readJson(examplesDir / "office-viewers" / "org.nebflow" / "viewers.json").hcursor
    val declared = real.downField("viewers").as[List[Json]].getOrElse(fail("declared viewers missing"))
    declared.foreach { dv =>
      val dc = dv.hcursor
      val id = dc.downField("id").as[String].getOrElse(fail("declared viewer id missing"))
      val ev = viewers
        .find(_.hcursor.downField("id").as[String].toOption.contains(id))
        .getOrElse(fail(s"missing expected viewer $id"))
      assertEquals(
        ev.hcursor.downField("extensions").as[List[String]].toOption,
        dc.downField("extensions").as[List[String]].toOption
      )
      assertEquals(
        ev.hcursor.downField("permissions").as[List[String]].toOption,
        dc.downField("permissions").as[List[String]].toOption
      )
      assertEquals(ev.hcursor.downField("entry").as[String].toOption, dc.downField("entry").as[String].toOption)
      assertEquals(ev.hcursor.downField("binary").as[Boolean].toOption, dc.downField("binary").as[Boolean].toOption)
      assertEquals(ev.hcursor.downField("priority").as[Int].toOption, dc.downField("priority").as[Int].toOption)
      assertEquals(ev.hcursor.downField("minEngine").as[String].toOption, dc.downField("minEngine").as[String].toOption)
    }

  // ── 4. 契约正反例 ─────────────────────────────────────────────

  private def validIndexJson: Json = Json.obj(
    "schema" -> Json.fromInt(1),
    "sequence" -> Json.fromLong(1),
    "updatedAt" -> Json.fromString("2026-12-19T18:00:00+08:00"),
    "plugins" -> Json.arr(
      Json.obj(
        "id" -> Json.fromString("office-viewers"),
        "latest" -> Json.fromString("0.1.0"),
        "sequence" -> Json.fromLong(1),
        "kind" -> Json.arr(Json.fromString("canvas")),
        "categories" -> Json.arr(Json.fromString("canvas")),
        "tags" -> Json.arr(Json.fromString("office")),
        "summary" -> Json.fromString("summary"),
        "publisher" -> Json.obj(
          "id" -> Json.fromString("stand"),
          "displayName" -> Json.fromString("Stand"),
          "class" -> Json.fromString("official")
        )
      )
    )
  )

  private def withField(json: Json, path: List[String], value: Json): Json =
    path match
      case Nil => value
      case head :: tail =>
        json.asObject match
          case Some(obj) => Json.fromJsonObject(obj.add(head, withField(obj(head).getOrElse(Json.obj()), tail, value)))
          case None => json

  private def withoutField(json: Json, path: String): Json =
    json.asObject match
      case Some(obj) => Json.fromJsonObject(obj.remove(path))
      case None => json

  // f: Json => Json（列车合入适配）：全部调用点（removed/updated/.json/mapFirstArtifact）
  // 均按 Json 进出书写，原签名 VersionJson => VersionJson 与之不符、任何分支都编译不过。
  private def mapFirstVersion(base: Json, f: Json => Json): Json =
    val versions = base.hcursor.downField("versions").as[List[Json]].toOption.getOrElse(Nil)
    val mutated = versions.headOption.map(f).toList ++ versions.drop(1)
    withField(base, List("versions"), Json.arr(mutated*))

  private final case class VersionJson(json: Json):
    def updated(path: List[String], value: Json): VersionJson = VersionJson(withField(json, path, value))
    def removed(field: String): VersionJson = VersionJson(withoutField(json, field))

  private def mapFirstArtifact(version: Json)(f: Json => Json): Json =
    val arts = version.hcursor.downField("artifacts").as[List[Json]].toOption.getOrElse(Nil)
    val mutated = arts.headOption.map(f).toList ++ arts.drop(1)
    withField(version, List("artifacts"), Json.arr(mutated*))

  test("index contract rejects bad schema / missing fields / bad enum / bad id"):
    assert(PluginHubContract.validateIndex(validIndexJson).isRight, "baseline positive sample must validate")

    val badSchema = PluginHubContract.validateIndex(withField(validIndexJson, List("schema"), Json.fromInt(2)))
    assert(errorsOf(badSchema).exists(_.contains("schema must be 1")))

    val missingPlugins = PluginHubContract.validateIndex(withoutField(validIndexJson, "plugins"))
    assert(errorsOf(missingPlugins).exists(_.contains("plugins is required")))

    val firstEntry = validIndexJson.hcursor.downField("plugins").as[List[Json]].toOption.get.head
    val badPublisher = PluginHubContract.validateIndex(
      withField(
        validIndexJson,
        List("plugins"),
        Json.arr(
          withField(firstEntry, List("publisher", "class"), Json.fromString("partner"))
        )
      )
    )
    assert(errorsOf(badPublisher).exists(_.contains("publisher.class must be one of")))

    val badKind = PluginHubContract.validateIndex(
      withField(
        validIndexJson,
        List("plugins"),
        Json.arr(
          withField(firstEntry, List("kind"), Json.arr(Json.fromString("tool")))
        )
      )
    )
    assert(errorsOf(badKind).exists(_.contains("unknown kind")))

    val badId = PluginHubContract.validateIndex(
      withField(
        validIndexJson,
        List("plugins"),
        Json.arr(
          withField(firstEntry, List("id"), Json.fromString("Bad_ID"))
        )
      )
    )
    assert(errorsOf(badId).exists(_.contains("must match 1-64 chars")))

  test("manifest contract rejects missing requires / flat minEngine / bad digest / bad format"):
    val base = readJson(fixturesDir / "office-viewers" / "manifest.json")
    assert(PluginHubContract.validateManifest(base).isRight, "office manifest fixture must validate")

    val noRequires = mapFirstVersion(base, v => VersionJson(v).removed("requires").json)
    assert(errorsOf(PluginHubContract.validateManifest(noRequires)).exists(_.contains("requires is required")))

    val flatMinEngine = mapFirstVersion(
      base,
      v => VersionJson(v).updated(List("minEngine"), Json.fromString("2026.12.0")).removed("requires").json
    )
    assert(
      errorsOf(PluginHubContract.validateManifest(flatMinEngine)).exists(_.contains("requires is required")),
      "flat minEngine (plan v3 wording) is not read by PluginSourceCheck and must be rejected by the contract"
    )

    val badDigest =
      mapFirstVersion(base, v => mapFirstArtifact(v)(a => withField(a, List("digest"), Json.fromString("ABC"))))
    assert(
      errorsOf(PluginHubContract.validateManifest(badDigest)).exists(_.contains("digest must be 64 lowercase hex"))
    )

    val badSha =
      mapFirstVersion(base, v => mapFirstArtifact(v)(a => withField(a, List("sha256"), Json.fromString("g" * 64))))
    assert(errorsOf(PluginHubContract.validateManifest(badSha)).exists(_.contains("sha256 must be 64 lowercase hex")))

    val badFormat =
      mapFirstVersion(base, v => mapFirstArtifact(v)(a => withField(a, List("format"), Json.fromString("tar"))))
    assert(errorsOf(PluginHubContract.validateManifest(badFormat)).exists(_.contains("format must be 'zip'")))

    val zeroSize =
      mapFirstVersion(base, v => mapFirstArtifact(v)(a => withField(a, List("sizeBytes"), Json.fromInt(0))))
    assert(errorsOf(PluginHubContract.validateManifest(zeroSize)).exists(_.contains("sizeBytes must be > 0")))

    val badManifestSchema = mapFirstVersion(
      base,
      v => VersionJson(v).updated(List("requires", "manifestSchema"), Json.fromString("2.0.0")).json
    )
    assert(
      errorsOf(PluginHubContract.validateManifest(badManifestSchema))
        .exists(_.contains("manifestSchema must be one of"))
    )

  test("listing contract rejects missing title / bad status / bad kind / bad extension / bad thirdParty sha"):
    val base = readJson(fixturesDir / "office-viewers" / "listing.json")
    assert(PluginHubContract.validateListing(base).isRight, "office listing fixture must validate")

    val noTitle = withoutField(base, "title")
    assert(errorsOf(PluginHubContract.validateListing(noTitle)).exists(_.contains("title is required")))

    val badStatus = withField(base, List("status"), Json.fromString("online"))
    assert(errorsOf(PluginHubContract.validateListing(badStatus)).exists(_.contains("status must be one of")))

    val badKind = withField(base, List("kind"), Json.arr(Json.fromString("tool")))
    assert(errorsOf(PluginHubContract.validateListing(badKind)).exists(_.contains("unknown kind")))

    val emptyDesc = withField(base, List("description"), Json.fromString("   "))
    assert(
      errorsOf(PluginHubContract.validateListing(emptyDesc))
        .exists(_.contains("description must be a non-empty string"))
    )

    val localized = withField(
      base,
      List("title"),
      Json.obj("zh" -> Json.fromString("Office 查看器"), "en" -> Json.fromString("Office Viewers"))
    )
    assert(PluginHubContract.validateListing(localized).isRight, "localized title object must validate")

    val badExt = withField(base, List("extensions"), Json.arr(Json.fromString("PPTX")))
    assert(errorsOf(PluginHubContract.validateListing(badExt)).exists(_.contains("invalid extension")))

    val badThirdPartySha = withField(
      base,
      List("thirdParty"),
      Json.arr(
        withField(
          base.hcursor.downField("thirdParty").as[List[Json]].toOption.get.head,
          List("sha256"),
          Json.fromString("xyz")
        )
      )
    )
    assert(
      errorsOf(PluginHubContract.validateListing(badThirdPartySha))
        .exists(_.contains("sha256 must be 64 lowercase hex"))
    )

    val badIcon = withField(base, List("icon"), Json.fromInt(3))
    assert(errorsOf(PluginHubContract.validateListing(badIcon)).exists(_.contains("icon must be a string or null")))

    val badSchema = withField(base, List("schema"), Json.fromInt(2))
    assert(errorsOf(PluginHubContract.validateListing(badSchema)).exists(_.contains("schema must be 1")))

  test("digestOfFiles matches PluginRegistry.computeDigest on a synthetic directory including nested/hidden files"):
    val tmp = os.Path(Files.createTempDirectory("nb-hub-digest-probe"))
    try
      val files = List(
        "plugin.json" -> """{"name":"x"}""".getBytes(StandardCharsets.UTF_8),
        "skills/a/SKILL.md" -> "---\nname: a\n---\nbody\n".getBytes(StandardCharsets.UTF_8),
        ".hidden" -> "h".getBytes(StandardCharsets.UTF_8),
        "viewers/vendor/lib.js" -> Array[Byte](0, 1, 2, 127, -1)
      )
      files.foreach { case (rel, bytes) =>
        val p = tmp / os.SubPath(rel)
        os.makeDir.all(p / os.up)
        os.write.over(p, bytes)
      }
      val a = PluginHubContract.digestOfDir(tmp).toOption.get
      val b = PluginRegistry.computeDigest(tmp).toOption.get
      assertEquals(a._1, b._1, "contract digest and PluginRegistry.computeDigest must be byte-identical")
      assertEquals(a._2, b._2)
      assertEquals(a._2, 4)
      assertEquals(PluginHubContract.digestOfFiles(files.map((r, b) => r -> b.clone())), a._1)
      // order independence of input file list
      assertEquals(PluginHubContract.digestOfFiles(files.reverse.map((r, b) => r -> b.clone())), a._1)
    finally os.remove.all(tmp)

end PluginHubContractSpec
