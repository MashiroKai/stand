package nebflow.core.plugin

import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.shared.PathUtil

import java.nio.file.Files
import scala.concurrent.duration.*

/**
 * Plugin Hub M2（#5278 T0 契约落地 / #5282 T3 Stand 市场面）：
 *  - `PluginRegistry` 接受 schema 1.1.0 + 内联 `contributes.viewers`（与侧车等价；冲突取 contributes + 告警；
 *    未知 schema 仍拒载；1.0.0 旧包零改动）；
 *  - `PluginHub` 静态 JSON 读客户端：index/listing/manifest 解析、过滤分页、10 分钟缓存（失败不缓存）、
 *    digest 守卫拒装零副作用、安装成功复用既有 `installOfficial`。
 */
class PluginHubM2Spec extends FunSuite:

  override val munitTimeout: FiniteDuration = Duration(240, "s")

  private var prevRoot: os.Path = os.Path("/tmp")
  private var home: os.Path = os.Path("/tmp")

  private val propKeys = List(
    "nebflow.plugins.hubBaseUrl",
    "nebflow.plugins.hubCacheTtlMs",
    "nebflow.plugins.indexUrl",
    "nebflow.plugins.indexFallbackUrl",
    "nebflow.plugins.channel"
  )
  private var savedProps: Map[String, Option[String]] = Map.empty

  override def beforeAll(): Unit =
    prevRoot = PathUtil.dataRoot
    home = os.Path(Files.createTempDirectory("nb-plugin-hub-m2"))
    PathUtil.setDataRoot(home)
    os.makeDir.all(home / "plugins")
    os.write.over(home / nebflow.shared.Branding.configFileName, "{}")

  override def afterAll(): Unit =
    PathUtil.setDataRoot(prevRoot)
    propKeys.foreach { k =>
      savedProps.get(k).flatten match
        case Some(v) => System.setProperty(k, v)
        case None => System.clearProperty(k)
    }
    try nebflow.testsupport.SpecCleanup.removeTree(home)
    catch case _: Throwable => ()

  override def beforeEach(context: munit.BeforeEach): Unit =
    savedProps = propKeys.map(k => k -> Option(System.getProperty(k))).toMap
    propKeys.foreach(System.clearProperty)
    System.setProperty("nebflow.plugins.channel", "stable")
    nebflow.testsupport.SpecCleanup.removeTree(home / "plugins")
    os.makeDir.all(home / "plugins")
    nebflow.testsupport.SpecCleanup.removeTree(PluginSourceLedger.ledgerDir)
    nebflow.testsupport.SpecCleanup.removeTree(home / ".plugin-staging")
    PluginRegistry.invalidateCache()
    PluginRegistry.resetProvenanceBackfillGate()
    PluginHub.invalidateCache()

  override def afterEach(context: munit.AfterEach): Unit =
    savedProps.foreach {
      case (k, Some(v)) => System.setProperty(k, v)
      case (k, None) => System.clearProperty(k)
    }

  // ── 夹具构建 ──────────────────────────────────────────────

  private def writePlugin(name: String, manifest: String, files: Map[String, String] = Map.empty): os.Path =
    val d = home / "plugins" / name
    os.makeDir.all(d)
    os.write.over(d / "plugin.json", manifest)
    files.foreach { case (rel, body) =>
      val p = d / os.RelPath(rel)
      os.makeDir.all(p / os.up)
      os.write.over(p, body)
    }
    d

  private def manifest110(name: String, extra: String = ""): String =
    s"""{"$$schema":"${PluginRegistry.StandSchema110}","name":"$name","version":"1.0.0","description":"$name fixture"$extra}"""

  private val viewerJson =
    """{"id":"demo","name":"demo","label":{"en":"Demo Viewer","zh":"演示查看器"},"extensions":[".demo"],""" +
      """"mimeTypes":["text/x-demo"],"binary":false,"priority":50,"entry":"viewers/demo.html",""" +
      """"permissions":["file.read"],"minEngine":"2026.0.0"}"""

  private def zipOf(files: Map[String, Array[Byte]]): Array[Byte] =
    val bos = new java.io.ByteArrayOutputStream()
    val zos = new java.util.zip.ZipOutputStream(bos)
    files.toList.sortBy(_._1).foreach { case (name, content) =>
      zos.putNextEntry(new java.util.zip.ZipEntry(name))
      zos.write(content)
      zos.closeEntry()
    }
    zos.close()
    bos.toByteArray

  private def treeDigest(files: Map[String, Array[Byte]]): String =
    val dir = os.Path(Files.createTempDirectory("nb-hub-digest-probe"))
    try
      files.foreach { case (rel, bytes) =>
        val p = dir / os.SubPath(rel)
        os.makeDir.all(p / os.up)
        os.write.over(p, bytes)
      }
      PluginRegistry.computeDigest(dir).toOption.get._1
    finally os.remove.all(dir)

  private def sha256Hex(bytes: Array[Byte]): String =
    java.security.MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  private val HubIndexJson =
    """{"schema":1,"sequence":47,"updatedAt":"2026-12-19T00:00:00Z","minCompatibleEngine":"2026.11.0","plugins":[
      |{"id":"canvas-pack","latest":"1.2.0","sequence":45,"kind":["canvas"],"categories":["viewer"],"tags":["viewer","media"],
      | "summary":"Canvas pack summary",
      | "publisher":{"id":"stand","displayName":"Stand Team","class":"official","verified":true}},
      |{"id":"agent-pack","latest":"2.0.0","sequence":44,"kind":["agent"],"tags":["search"],"summary":"Agent pack summary"},
      |{"id":"no-listing","latest":"1.0.0","sequence":43}
      |]}""".stripMargin.replaceAll("\n", "")

  private def listingJson(id: String, titleZh: String, face: String, tag: String): String =
    s"""{"schema":1,"id":"$id","title":{"zh":"$titleZh","en":"${id} EN"},"summary":{"zh":"$titleZh 摘要","en":"$id summary"},
       |"description":{"zh":"$titleZh 描述","en":"$id description"},"kind":["$face"],"categories":["cat"],
       |"tags":["$tag"],"license":"Apache-2.0","permissionsSummary":["file.read"],"extensions":[".demo"],
       |"minEngine":"2026.12.0","sizeBytes":12345,"updatedAt":"2026-12-19T00:00:00Z",
       |"publisher":{"id":"stand","displayName":"Stand Team","class":"official","verified":true}}""".stripMargin
      .replaceAll("\n", "")

  private final case class HubEnv(
    fixture: FixtureHttp,
    id: String,
    zip: Array[Byte],
    sha: String,
    digest: String
  )

  private def installTree(id: String, version: String, canonical: Boolean = true): Map[String, Array[Byte]] =
    val schema = if canonical then PluginRegistry.CanonicalSchema else PluginRegistry.StandSchema110
    Map(
      "plugin.json" ->
        s"""{"$$schema":"$schema","name":"$id","version":"$version","description":"$id hub install fixture"}"""
          .getBytes("UTF-8"),
      "skills/demo/SKILL.md" ->
        s"---\nname: demo\ndescription: fixture\n---\n$id body\n".getBytes("UTF-8")
    )

  /**
   * 伺服 Hub 静态 JSON（`<fixture.base>/hub`）+ 官方安装源（`<fixture.base>/plugins`）。
   * `digestMismatch = true` 时 Hub manifest 的 sha256/digest 与安装源不一致（拒装负例）。
   */
  private def mkHubEnv(id: String = "canvas-pack", mismatch: Boolean = false): HubEnv =
    val fixture = FixtureHttp().start()
    val files = installTree(id, "1.2.0")
    val zip = zipOf(files)
    val digest = treeDigest(files)
    val sha = sha256Hex(zip)
    val artifactUrl = s"${fixture.base}/plugins/$id/files/$id-1.2.0.zip"
    fixture.serveBytes(s"/plugins/$id/files/$id-1.2.0.zip", 200, zip)
    def manifest(shaValue: String, digestValue: String): String =
      s"""{"schema":1,"id":"$id","sequence":45,"versions":[
         |{"version":"1.2.0","publishedAt":"2026-12-19T00:00:00Z",
         | "requires":{"minEngine":"2026.12.0","manifestSchema":"1.0.0"},
         | "artifacts":[{"format":"zip","sizeBytes":${zip.length},"sha256":"$shaValue","digest":"$digestValue",
         |  "url":"$artifactUrl","mirror":null}]}]}""".stripMargin.replaceAll("\n", "")
    // Hub 侧 manifest 与安装源分开伺服：错误场景只改 Hub 一份。
    val hubSha = if mismatch then "0" * 64 else sha
    val hubDig = if mismatch then "0" * 64 else digest
    fixture.serve(s"/hub/$id/manifest.json", 200, manifest(hubSha, hubDig))
    fixture.serve(s"/plugins/$id/manifest.json", 200, manifest(sha, digest))
    fixture.serve(
      s"/plugins/index.json",
      200,
      s"""{"schema":1,"sequence":47,"plugins":[{"id":"$id","latest":"1.2.0","sequence":45}]}"""
    )
    HubEnv(fixture, id, zip, sha, digest)

  private def setHubEndpoints(fixture: FixtureHttp): Unit =
    System.setProperty("nebflow.plugins.hubBaseUrl", s"${fixture.base}/hub")
    System.setProperty("nebflow.plugins.indexUrl", s"${fixture.base}/plugins/index.json")
    System.setProperty(
      "nebflow.plugins.indexFallbackUrl",
      s"http://127.0.0.1:${FixtureHttp.deadPort()}/plugins/index.json"
    )

  // ── 契约校验：12 个 listing 初稿与 goldens 都在 → 抽查解析路径 ──────────

  test("PluginHub.parseIndex/parseListing: schema=1 门 + 必填 id；非法输入拒绝"):
    val idx = PluginHub.parseIndex(HubIndexJson)
    assert(idx.isDefined, "valid index must parse")
    assertEquals(idx.get.plugins.map(_.id), List("canvas-pack", "agent-pack", "no-listing"))
    assertEquals(idx.get.plugins.head.latest, Some("1.2.0"))
    assertEquals(idx.get.plugins.head.kind, List("canvas"))
    assertEquals(idx.get.plugins.head.publisher.map(_.publisherClass), Some("official"))
    assertEquals(PluginHub.parseIndex("""{"schema":2,"plugins":[]}"""), None, "schema != 1 rejected")
    assertEquals(PluginHub.parseIndex("not json"), None)
    val listing = PluginHub.parseListing(listingJson("canvas-pack", "画布包", "canvas", "viewer"))
    assert(listing.isRight, s"valid listing must parse: $listing")
    val l = listing.toOption.get
    assertEquals(l.id, "canvas-pack")
    assertEquals(PluginHub.localizedText(l.title, "zh"), Some("画布包"))
    assertEquals(PluginHub.localizedText(l.title, "en"), Some("canvas-pack EN"))
    assertEquals(l.minEngine, Some("2026.12.0"))
    assertEquals(l.sizeBytes, Some(12345L))
    assert(PluginHub.parseListing("""{"schema":2,"id":"x"}""").isLeft, "listing schema=2 rejected")
    assert(PluginHub.parseListing("""{"schema":1}""").left.exists(_.contains("id")), "listing missing id rejected")

  // ── PluginRegistry：schema 1.1.0 + contributes.viewers ───────────────────

  test("schema 1.1.0: contributes.viewers 内联声明装载，规范化结果与侧车等价"):
    writePlugin(
      "inline110",
      manifest110("inline110", s""","contributes":{"viewers":[$viewerJson]}"""),
      Map("viewers/demo.html" -> "<!doctype html><html><body>demo</body></html>")
    )
    writePlugin(
      "sidecar110",
      manifest110("sidecar110"),
      Map(
        "viewers/demo.html" -> "<!doctype html><html><body>demo</body></html>",
        "org.nebflow/viewers.json" -> s"""{"schema":1,"viewers":[$viewerJson]}"""
      )
    )
    PluginRegistry.invalidateCache()
    val loaded = PluginRegistry.scan().unsafeRunSync()
    def defOf(name: String): PluginRegistry.PluginDef =
      loaded.find(_.name == name).getOrElse(fail(s"'$name' must load; got ${loaded.map(_.name)}"))
    val inline = defOf("inline110")
    val sidecar = defOf("sidecar110")
    assertEquals(inline.viewers.map(_.fullId), List("inline110/demo"))
    assertEquals(inline.viewers.head.label, Json.obj("en" -> "Demo Viewer".asJson, "zh" -> "演示查看器".asJson))
    assertEquals(inline.viewers.head.priority, 50)
    assertEquals(inline.viewers.head.extensions, List(".demo"))
    assertEquals(inline.viewers.head.permissions, List("file.read"))
    assert(inline.viewers.head.executable, s"inline viewer must be executable: ${inline.viewers.head.entryError}")
    assert(inline.warnings.forall(!_.contains("contributes")), s"no warning expected: ${inline.warnings}")
    def shape(p: PluginRegistry.PluginDef) =
      p.viewers.map(v => (v.id, v.extensions, v.mimeTypes, v.priority, v.executable, v.permissions, v.label))
    assertEquals(shape(inline), shape(sidecar), "contributes.viewers 与 viewers.json 侧车规范化结果逐字段等价")
    assertEquals(inline.kind, sidecar.kind)

  test("contributes.viewers 与 sidecar 并存：contributes 胜 + 告警"):
    writePlugin(
      "both110",
      manifest110("both110", s""","contributes":{"viewers":[$viewerJson]}"""),
      Map(
        "viewers/demo.html" -> "<html></html>",
        "org.nebflow/viewers.json" ->
          """{"schema":1,"viewers":[{"id":"sidecar","name":"sidecar","extensions":[".side"],"entry":"viewers/demo.html"}]}"""
      )
    )
    PluginRegistry.invalidateCache()
    val loaded = PluginRegistry.scan().unsafeRunSync()
    val p = loaded.find(_.name == "both110").getOrElse(fail("both110 must load"))
    assertEquals(p.viewers.map(_.id), List("demo"), "冲突取 contributes.viewers")
    assert(
      p.warnings.exists(w => w.contains("contributes.viewers") && w.contains("wins")),
      s"冲突告警缺失: ${p.warnings}"
    )

  test("未知 schema 仍拒载（PLUGIN_SCHEMA_UNSUPPORTED）；1.0.0 旧包零改动"):
    writePlugin(
      "future2",
      """{"$schema":"https://agent-plugins.org/schemas/2.0.0/plugin.schema.json","name":"future2","version":"1.0.0","description":"future"}""",
      Map("skills/s/SKILL.md" -> "---\nname: s\ndescription: s\n---\nbody")
    )
    writePlugin(
      "legacy100",
      s"""{"$$schema":"${PluginRegistry.CanonicalSchema}","name":"legacy100","version":"1.0.0","description":"legacy"}""",
      Map("skills/s/SKILL.md" -> "---\nname: s\ndescription: s\n---\nbody")
    )
    PluginRegistry.invalidateCache()
    val (loaded, rejected) = PluginRegistry.listWithRejected().unsafeRunSync()
    assert(loaded.exists(_.name == "legacy100"), "1.0.0 旧包必须照常装载")
    assert(!loaded.exists(_.name == "future2"), "未知 schema 必须拒载（fail-closed）")
    val reason = rejected.toMap.getOrElse("future2", fail(s"future2 必须有拒载原因，got $rejected"))
    assert(reason.contains("PLUGIN_SCHEMA_UNSUPPORTED"), s"稳定错误码保留: $reason")

  test("contributes.viewers 畸形（非数组 / contributes 非对象）降级告警，不阻断装载"):
    writePlugin(
      "badcontrib",
      manifest110("badcontrib", ""","contributes":{"viewers":"not-an-array"}"""),
      Map("skills/s/SKILL.md" -> "---\nname: s\ndescription: s\n---\nbody")
    )
    PluginRegistry.invalidateCache()
    val loaded = PluginRegistry.scan().unsafeRunSync()
    val p = loaded.find(_.name == "badcontrib").getOrElse(fail("badcontrib must still load via skills"))
    assertEquals(p.viewers, Nil)
    assert(p.warnings.exists(_.contains("contributes.viewers")), s"畸形告警缺失: ${p.warnings}")

  // ── PluginHub 读面：列表 / 过滤 / 缓存 / 详情 ─────────────────────────────

  test("list: 合并 index+listing，按 q/face/tag 过滤，page 越界收敛；listing 缺失不拖垮列表"):
    val fixture = FixtureHttp().start()
    try
      fixture.serve("/hub/index.json", 200, HubIndexJson)
      fixture.serve("/hub/canvas-pack/listing.json", 200, listingJson("canvas-pack", "画布包", "canvas", "viewer"))
      fixture.serve("/hub/agent-pack/listing.json", 200, listingJson("agent-pack", "代理包", "agent", "search"))
      setHubEndpoints(fixture)
      PluginHub.invalidateCache()

      val all = PluginHub.list("", "", "", 1).unsafeRunSync()
      assert(all.isRight, s"list must succeed: $all")
      val r = all.toOption.get
      assertEquals(r.total, 3)
      assertEquals(r.plugins.map(_.entry.id), List("canvas-pack", "agent-pack", "no-listing"))
      assertEquals(r.plugins.head.listing.flatMap(l => PluginHub.localizedText(l.title, "zh")), Some("画布包"))
      assertEquals(r.plugins(2).listing, None, "listing 缺失时仍按 index 条目列出")
      assertEquals(r.page, 1)
      assertEquals(r.totalPages, 1)
      assertEquals(r.sequence, Some(47L))

      val byFace = PluginHub.list("", "canvas", "", 1).unsafeRunSync().toOption.get
      assertEquals(byFace.plugins.map(_.entry.id), List("canvas-pack"))
      val byTag = PluginHub
        .list("", "", "search", 1)
        .unsafeRunSync()
        .toOption
        .get // 多余的 "" 实参删除（list 现为 (q, face, tag, page, refresh) 五参）
      assertEquals(byTag.plugins.map(_.entry.id), List("agent-pack"))
      val byQ = PluginHub.list("画布", "", "", 1).unsafeRunSync().toOption.get
      assertEquals(byQ.plugins.map(_.entry.id), List("canvas-pack"))
      val none = PluginHub.list("no-such-keyword-xyz", "", "", 1).unsafeRunSync().toOption.get
      assertEquals(none.total, 0)
      assertEquals(none.plugins, Nil)
      val clamped = PluginHub.list("", "", "", 99).unsafeRunSync().toOption.get
      assertEquals(clamped.page, 1, "page 越界收敛到最后一页")

      // 投影：title(zh)/summary/compatible/installed=null
      val entry = r.plugins.head
      val json = PluginHub.listedPluginJson(entry.entry, entry.listing, None)
      assertEquals(json.hcursor.downField("id").as[String].toOption, Some("canvas-pack"))
      assertEquals(json.hcursor.downField("title").as[String].toOption, Some("画布包"))
      assertEquals(json.hcursor.downField("summary").as[String].toOption, Some("画布包 摘要"))
      assertEquals(json.hcursor.downField("compatible").as[Boolean].toOption, Some(true))
      assert(json.hcursor.downField("installed").focus.exists(_.isNull), "未安装 → installed:null")
    finally fixture.stop()

  test("10 分钟缓存：第二次读不打上游；invalidate 后重取；失败不缓存（恢复即成功）"):
    val fixture = FixtureHttp().start()
    try
      setHubEndpoints(fixture)
      PluginHub.invalidateCache()
      // 首读失败（index 未伺服）→ 不缓存
      val fail1 = PluginHub.fetchIndex().unsafeRunSync()
      assert(fail1.isLeft && fail1.left.exists(_.contains(PluginHub.CodeUnreachable)), s"got $fail1")
      assertEquals(fixture.requestedTimes("/hub/index.json"), 1)
      // 上游恢复 → 立即成功（失败没被缓存）
      fixture.serve("/hub/index.json", 200, HubIndexJson)
      val ok1 = PluginHub.fetchIndex().unsafeRunSync()
      assert(ok1.isRight, s"recovered fetch must succeed: $ok1")
      assertEquals(fixture.requestedTimes("/hub/index.json"), 2)
      // 命中缓存
      assert(PluginHub.fetchIndex().unsafeRunSync().isRight, "cached fetch must succeed")
      assertEquals(fixture.requestedTimes("/hub/index.json"), 2, "TTL 内不再打上游")
      // 强制刷新
      assert(PluginHub.fetchIndex(refresh = true).unsafeRunSync().isRight, "refresh must succeed")
      assertEquals(fixture.requestedTimes("/hub/index.json"), 3, "refresh=true 绕过缓存")
      // 清缓存后重取
      PluginHub.invalidateCache()
      assert(PluginHub.fetchIndex().unsafeRunSync().isRight, "after invalidate must re-fetch")
      assertEquals(fixture.requestedTimes("/hub/index.json"), 4)
    finally fixture.stop()

  test("index/listing HTTP 404：不可达消息带「目录未发布」分型判定（连不上市场的第一眼判据）"):
    val fixture = FixtureHttp().start()
    try
      // 不伺服任何路由 → FixtureHttp 未注册路径一律 404
      setHubEndpoints(fixture)
      PluginHub.invalidateCache()
      val idx = PluginHub.fetchIndex(refresh = true).unsafeRunSync()
      idx match
        case Left(err) =>
          assert(err.contains("HTTP 404"), s"404 reason must surface: $err")
          assert(err.contains(PluginHub.CodeUnreachable), s"code token must stay: $err")
          assert(err.contains("catalog not published"), s"404 verdict hint missing: $err")
          assert(err.contains("hubBaseUrl"), s"config-key pointer missing: $err")
        case Right(_) => fail("expected Left for 404 index")
      val lst = PluginHub.fetchListing("canvas-pack", refresh = true).unsafeRunSync()
      lst match
        case Left(err) =>
          assert(err.contains("HTTP 404"), s"404 reason must surface: $err")
          assert(err.contains("catalog not published"), s"404 verdict hint missing: $err")
        case Right(_) => fail("expected Left for 404 listing")
    finally fixture.stop()

  test("TTL=0 关闭缓存：每次读都打上游"):
    val fixture = FixtureHttp().start()
    try
      fixture.serve("/hub/index.json", 200, HubIndexJson)
      setHubEndpoints(fixture)
      System.setProperty("nebflow.plugins.hubCacheTtlMs", "0")
      PluginHub.invalidateCache()
      assert(PluginHub.fetchIndex().unsafeRunSync().isRight)
      assert(PluginHub.fetchIndex().unsafeRunSync().isRight)
      assert(PluginHub.fetchIndex().unsafeRunSync().isRight)
      assertEquals(fixture.requestedTimes("/hub/index.json"), 3)
    finally fixture.stop()

  test("detail: listing + manifest 版本历史；listing 非法/缺失给出可行动错误"):
    val fixture = FixtureHttp().start()
    try
      fixture.serve("/hub/canvas-pack/listing.json", 200, listingJson("canvas-pack", "画布包", "canvas", "viewer"))
      fixture.serve(
        "/hub/canvas-pack/manifest.json",
        200,
        """{"schema":1,"id":"canvas-pack","sequence":45,"versions":[{"version":"1.2.0","publishedAt":"2026-12-19T00:00:00Z",
          |"requires":{"minEngine":"2026.12.0","manifestSchema":"1.0.0"},
          |"artifacts":[{"format":"zip","sizeBytes":10,"sha256":"aa","digest":"bb","url":"https://example/x.zip"}]}]}""".stripMargin
          .replaceAll("\n", "")
      )
      fixture.serve("/hub/bad-schema/listing.json", 200, """{"schema":2,"id":"bad-schema"}""")
      setHubEndpoints(fixture)
      PluginHub.invalidateCache()

      val d = PluginHub.detail("canvas-pack").unsafeRunSync()
      assert(d.isRight, s"detail must succeed: $d")
      val hd = d.toOption.get
      assertEquals(hd.id, "canvas-pack")
      assertEquals(hd.manifest.map(_.versions.map(_.version)), Some(List("1.2.0")))
      assertEquals(PluginHub.localizedText(hd.listing.summary, "zh"), Some("画布包 摘要"))

      val bad = PluginHub.detail("bad-schema").unsafeRunSync()
      assert(bad.isLeft, "schema=2 listing must fail")
      assert(bad.left.exists(_.contains("schema")), s"error must mention schema: $bad")

      val missing = PluginHub.detail("no-such-id").unsafeRunSync()
      assert(missing.isLeft, "missing listing must fail")

      val invalid = PluginHub.detail("Bad Name").unsafeRunSync()
      assert(invalid.isLeft && invalid.left.exists(_.contains("invalid plugin id")), s"got $invalid")
    finally fixture.stop()

  // ── 安装：digest 守卫 + 复用 installOfficial ──────────────────────────────

  test("install: Hub manifest 与安装源 sha256/digest 不一致 ⇒ 拒装零副作用（HUB_DIGEST_MISMATCH）"):
    val env = mkHubEnv("canvas-pack", mismatch = true)
    try
      setHubEndpoints(env.fixture)
      PluginHub.invalidateCache()
      val before = os.list(home / "plugins").map(_.last).toList
      val res = PluginHub.install("canvas-pack", Some("1.2.0")).unsafeRunSync()
      val msg = res.left.toOption.getOrElse(fail(s"mismatch must refuse install, got $res"))
      assert(msg.contains(PluginHub.CodeDigestMismatch), s"must carry HUB_DIGEST_MISMATCH: $msg")
      assertEquals(os.list(home / "plugins").map(_.last).toList, before, "拒装零副作用：plugins/ 零落盘")
      assertEquals(
        env.fixture.requestedTimes("/plugins/canvas-pack/files/canvas-pack-1.2.0.zip"),
        0,
        "拒装发生在下载归档之前（零下载副作用）"
      )
      val ledger = PluginSourceLedger.query("canvas-pack")
      assert(ledger.isInstanceOf[PluginSourceLedger.UnknownSource], s"零账本行: $ledger")
    finally env.fixture.stop()

  test("install: 双值一致 ⇒ 走既有 installOfficial 装成 + 账本 + 可见"):
    val env = mkHubEnv("canvas-pack")
    try
      setHubEndpoints(env.fixture)
      PluginHub.invalidateCache()
      val res = PluginHub.install("canvas-pack", Some("1.2.0")).unsafeRunSync()
      assert(res.isRight, s"install must succeed: ${res.left.toOption.getOrElse("")}")
      assert(os.isDir(home / "plugins" / "canvas-pack"), "包必须落盘 plugins/canvas-pack")
      assertEquals(env.fixture.requestedTimes("/hub/canvas-pack/manifest.json"), 1, "安装前取 Hub manifest 做守卫")
      assertEquals(env.fixture.requestedTimes("/plugins/canvas-pack/files/canvas-pack-1.2.0.zip"), 1, "归档只下载一次")
      PluginRegistry.invalidateCache()
      val scanned = PluginRegistry.scan().unsafeRunSync()
      assert(scanned.exists(_.name == "canvas-pack"), s"装后注册表可见（在位即信任），got ${scanned.map(_.name)}")
      PluginSourceLedger.query("canvas-pack") match
        case PluginSourceLedger.Known(e) =>
          assertEquals(e.version, "1.2.0")
          assertEquals(e.digest, env.digest)
        case other => fail(s"账本行缺失: $other")
      // 已装投影：updateAvailable 基于 latest 比较
      val installed = scanned.find(_.name == "canvas-pack").get
      val json = PluginHub.listedPluginJson(
        PluginHub.IndexEntry("canvas-pack", Some("1.2.0"), Some(45L), None, List("canvas"), Nil, Nil, None, None, None),
        None,
        Some(installed)
      )
      assertEquals(json.hcursor.downField("installed").downField("version").as[String].toOption, Some("1.2.0"))
      assertEquals(
        json.hcursor.downField("installed").downField("updateAvailable").as[Boolean].toOption,
        Some(false)
      )
    finally env.fixture.stop()

  test("install: 版本不在清单 / 非法 id ⇒ 明确错误零副作用"):
    val env = mkHubEnv("canvas-pack")
    try
      setHubEndpoints(env.fixture)
      PluginHub.invalidateCache()
      val missingVersion = PluginHub.install("canvas-pack", Some("9.9.9")).unsafeRunSync()
      assert(
        missingVersion.left.exists(_.contains(PluginHub.CodeVersionNotFound)),
        s"must carry HUB_VERSION_NOT_FOUND: $missingVersion"
      )
      val badId = PluginHub.install("Bad Name", None).unsafeRunSync()
      assert(badId.isLeft && badId.left.exists(_.contains(PluginHub.CodeIdNotFound)), s"got $badId")
      assertEquals(os.list(home / "plugins").map(_.last).toList, List.empty[String], "零副作用")
    finally env.fixture.stop()

  test("engineCompatible: 缺失/非法宽容为兼容；版本比较生效"):
    assert(PluginHub.engineCompatible(None))
    assert(PluginHub.engineCompatible(Some("not-a-version")))
    assert(PluginHub.engineCompatible(Some("2020.1.0"), "2026.12.0"))
    assert(!PluginHub.engineCompatible(Some("9999.0.0"), "2026.12.0"))

end PluginHubM2Spec
