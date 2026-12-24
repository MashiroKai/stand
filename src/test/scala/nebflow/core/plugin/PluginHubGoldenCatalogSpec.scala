package nebflow.core.plugin

import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.parser.*
import munit.FunSuite
import nebflow.shared.PathUtil

import java.nio.file.Files
import scala.concurrent.duration.*

/**
 * 插件 Hub 金样目录端到端（M2 T3 #5282 验证前置 + T5 #5283 本地预演基线）。
 *
 * 把 T0 契约仓 golden fixtures（`contracts/plugin-hub/v1/fixtures/`：12 个官方包的
 * index + office-viewers 真包 manifest/listing/zip + 12 份 listing 初稿）经本地 HTTP
 * 伺服给**现役读栈**——PluginHub → PluginSourceCheck → PluginSourceInstall 全链路，
 * 零 mock 替身：
 *  - list/search/detail 走金样 index + listing 初稿（真实元数据）；
 *  - install 走金样 zip 双值校验（归档 sha256 + 解包内容树 digest 现算，与
 *    [[PluginRegistry.computeDigest]] 逐字节同配方复算咬合）+ 账本落行；
 *  - 重装拒（already exists，零副作用）。
 *
 * 唯一本地替换 = 安装源 manifest 的归档 URL 指到 fixture 伺服器（sha256/digest/
 * sizeBytes 原样保留——hub↔安装源双值守卫比较的就是这两值，URL 不在守卫面）。
 * 官方 OSS 端点在 #5545 放行后，同一 spec 只需把伺服面换回真实 URL 即成 T5 线上验收。
 */
class PluginHubGoldenCatalogSpec extends FunSuite:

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
    home = os.Path(Files.createTempDirectory("nb-plugin-hub-golden"))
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

  // ── 金样定位与解析（全部来自 T0 契约仓，零手写期望值）────────────

  private lazy val contractDir: os.Path =
    val marker = os.RelPath("contracts/plugin-hub/v1/fixtures/index.json")
    var dir = os.Path(sys.props("user.dir"))
    var found: Option[os.Path] = None
    var guard = 0
    while found.isEmpty && guard < 6 do
      if os.isFile(dir / marker) then found = Some(dir / "contracts/plugin-hub/v1/fixtures")
      else dir = dir / os.up
      guard += 1
    found.getOrElse(fail(s"contract fixtures not found walking up from ${sys.props("user.dir")}"))

  private lazy val listingsDir: os.Path = contractDir / os.up / "listings"

  private lazy val goldenIndexJson: Json =
    parse(os.read(contractDir / "index.json")).toOption.getOrElse(fail("golden index.json unparseable"))

  private lazy val goldenIndexIds: List[String] =
    goldenIndexJson.hcursor
      .downField("plugins")
      .as[List[Json]]
      .toOption
      .getOrElse(Nil)
      .flatMap(
        _.hcursor.downField("id").as[String].toOption
      )

  /** 金样 index 里 kind 含 face 的 id 集（期望值从金样数据推导，不硬编码）。 */
  private def indexIdsWithFace(face: String): List[String] =
    goldenIndexJson.hcursor.downField("plugins").as[List[Json]].toOption.getOrElse(Nil).flatMap { e =>
      val id = e.hcursor.downField("id").as[String].toOption.getOrElse("")
      val kinds = e.hcursor.downField("kind").as[List[String]].toOption.getOrElse(Nil)
      Option.when(kinds.contains(face))(id)
    }

  private def indexIdsWithTag(tag: String): List[String] =
    goldenIndexJson.hcursor.downField("plugins").as[List[Json]].toOption.getOrElse(Nil).flatMap { e =>
      val id = e.hcursor.downField("id").as[String].toOption.getOrElse("")
      val tags = e.hcursor.downField("tags").as[List[String]].toOption.getOrElse(Nil)
      Option.when(tags.contains(tag))(id)
    }

  private lazy val officeExpected: Json =
    parse(os.read(contractDir / "office-viewers" / "expected.json")).toOption.getOrElse(
      fail("golden expected.json unparseable")
    )

  private lazy val goldenSha: String =
    officeExpected.hcursor.downField("sha256").as[String].toOption.getOrElse(fail("expected.sha256 missing"))

  private lazy val goldenDigest: String =
    officeExpected.hcursor.downField("digest").as[String].toOption.getOrElse(fail("expected.digest missing"))

  private lazy val goldenSizeBytes: Long =
    officeExpected.hcursor.downField("sizeBytes").as[Long].toOption.getOrElse(fail("expected.sizeBytes missing"))

  private lazy val goldenFileCount: Int =
    officeExpected.hcursor.downField("fileCount").as[Int].toOption.getOrElse(fail("expected.fileCount missing"))

  private lazy val goldenListingJson: Json =
    parse(os.read(contractDir / "office-viewers" / "listing.json")).toOption.getOrElse(
      fail("golden listing.json unparseable")
    )

  // ── 伺服面：hub 侧金样原样；安装侧仅归档 URL 换本地 ─────────────

  private final case class GoldenEnv(fixture: FixtureHttp, zipPath: String)

  private def mkGoldenEnv(): GoldenEnv =
    val fixture = FixtureHttp().start()
    val goldenIndex = os.read(contractDir / "index.json")
    // hub 侧：<base>/hub——index 原样 + 12 份 listing（office-viewers 用金样份）+ 金样 manifest
    fixture.serve("/hub/index.json", 200, goldenIndex)
    goldenIndexIds.foreach { id =>
      val listingPath =
        if id == "office-viewers" then contractDir / "office-viewers" / "listing.json"
        else listingsDir / s"$id.json"
      if os.isFile(listingPath) then fixture.serve(s"/hub/$id/listing.json", 200, os.read(listingPath))
    }
    fixture.serve("/hub/office-viewers/manifest.json", 200, os.read(contractDir / "office-viewers" / "manifest.json"))
    // 安装侧：<base>/plugins——index 原样；manifest 仅把归档 URL 换成本地伺服（sha256/digest/sizeBytes 原样）
    val zipRel = "/plugins/office-viewers/0.1.0/office-viewers-0.1.0.zip"
    val goldenManifest = os.read(contractDir / "office-viewers" / "manifest.json")
    val ossUrl =
      s"https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/plugins/office-viewers/0.1.0/office-viewers-0.1.0.zip"
    val swapped = goldenManifest.replace(ossUrl, s"${fixture.base}$zipRel")
    precond(swapped != goldenManifest, "golden manifest must declare the OSS artifact URL (precond)")
    fixture.serve("/plugins/index.json", 200, goldenIndex)
    fixture.serve("/plugins/office-viewers/manifest.json", 200, swapped)
    fixture.serveBytes(zipRel, 200, os.read.bytes(contractDir / "office-viewers" / "office-viewers-0.1.0.zip"))
    setHubEndpoints(fixture)
    GoldenEnv(fixture, zipRel)
  end mkGoldenEnv

  private def precond(cond: Boolean, msg: String): Unit = if !cond then fail(s"precond failed: $msg")

  private def setHubEndpoints(fixture: FixtureHttp): Unit =
    System.setProperty("nebflow.plugins.hubBaseUrl", s"${fixture.base}/hub")
    System.setProperty("nebflow.plugins.indexUrl", s"${fixture.base}/plugins/index.json")
    System.setProperty(
      "nebflow.plugins.indexFallbackUrl",
      s"http://127.0.0.1:${FixtureHttp.deadPort()}/plugins/index.json"
    )

  // ── 用例 ─────────────────────────────────────────────────

  test("金样 index 解析 + list 全量：12 个官方包、office-viewers 最新 0.1.0、listing 合并"):
    val env = mkGoldenEnv()
    try
      assertEquals(goldenIndexIds.sorted.size, 12, "金样 index 必须正好 12 个官方包")
      val res = PluginHub.list(q = "", face = "", tag = "", page = 1).unsafeRunSync()
      val listed = res.toOption.getOrElse(fail(s"list failed: ${res.left.toOption.getOrElse("")}"))
      assertEquals(listed.total, 12, "total 来自金样 index")
      assertEquals(listed.totalPages, 1, "PageSize=24 > 12 → 单页")
      val office = listed.plugins.find(_.entry.id == "office-viewers").getOrElse(fail("office-viewers missing"))
      assertEquals(office.entry.latest, Some("0.1.0"))
      val listing = office.listing.getOrElse(fail("office-viewers listing 未合并"))
      val goldenLicense = goldenListingJson.hcursor.downField("license").as[String].toOption
      assertEquals(listing.license, goldenLicense, "listing.license 逐字来自金样 listing.json")
      assertEquals(listing.minEngine, Some("2026.12.0"))
      assertEquals(listing.sizeBytes, Some(goldenSizeBytes), "listing.sizeBytes == 金样 expected.json")
    finally env.fixture.stop()

  test("金样目录 search/filter：face=canvas 与 tag=docx 命中集与金样推导一致"):
    val env = mkGoldenEnv()
    try
      val byFace = PluginHub
        .list(q = "", face = "canvas", tag = "", page = 1)
        .unsafeRunSync()
        .toOption
        .getOrElse(fail("face filter failed"))
      assertEquals(byFace.plugins.map(_.entry.id).sorted, indexIdsWithFace("canvas").sorted, "face=canvas 命中集")
      val byTag = PluginHub
        .list(q = "", face = "", tag = "docx", page = 1)
        .unsafeRunSync()
        .toOption
        .getOrElse(fail("tag filter failed"))
      assertEquals(byTag.plugins.map(_.entry.id).sorted, indexIdsWithTag("docx").sorted, "tag=docx 命中集")
      assert(byTag.plugins.map(_.entry.id).contains("office-viewers"), "office-viewers 必在 docx 命中集")
      val none = PluginHub
        .list(q = "zzz-no-such-token", face = "", tag = "", page = 1)
        .unsafeRunSync()
        .toOption
        .getOrElse(fail("q filter failed"))
      assertEquals(none.total, 0, "不存在的 token 零命中")
      val byQ = PluginHub
        .list(q = "office", face = "", tag = "", page = 1)
        .unsafeRunSync()
        .toOption
        .getOrElse(fail("q=office failed"))
      assert(byQ.plugins.map(_.entry.id).contains("office-viewers"), "q=office 必含 office-viewers")
      assert(byQ.total >= 1)
    finally env.fixture.stop()

  test("detail(office-viewers)：金样 manifest 版本/双值字段逐字咬合"):
    val env = mkGoldenEnv()
    try
      val res = PluginHub.detail("office-viewers").unsafeRunSync()
      val det = res.toOption.getOrElse(fail(s"detail failed: ${res.left.toOption.getOrElse("")}"))
      val manifest = det.manifest.getOrElse(fail("detail.manifest missing"))
      val v0 = manifest.versions.headOption.getOrElse(fail("manifest.versions empty"))
      assertEquals(v0.version, "0.1.0")
      val artifact = v0.artifacts.find(_.usableForZipInstall).getOrElse(fail("no usable zip artifact"))
      assertEquals(artifact.sha256.map(_.toLowerCase), Some(goldenSha), "金样 sha256 咬合")
      assertEquals(artifact.digest.map(_.toLowerCase), Some(goldenDigest), "金样 digest 咬合")
    finally env.fixture.stop()

  test("install office-viewers@0.1.0：金样 zip 双值装成 + 账本落行 + digest 复算一致（T5 本地预演判据）"):
    val env = mkGoldenEnv()
    try
      val res = PluginHub.install("office-viewers", Some("0.1.0")).unsafeRunSync()
      assert(res.isRight, s"install must succeed: ${res.left.toOption.getOrElse("")}")
      assert(os.isDir(home / "plugins" / "office-viewers"), "包落盘 plugins/office-viewers")
      assertEquals(env.fixture.requestedTimes("/hub/office-viewers/manifest.json"), 1, "安装前取 Hub manifest 做守卫")
      assertEquals(env.fixture.requestedTimes(env.zipPath), 1, "金样 zip 只下载一次")
      // 账本行：官方分发 id + 已验归档 sha256 + 内容树 digest
      PluginSourceLedger.query("office-viewers") match
        case PluginSourceLedger.Known(e) =>
          assertEquals(e.version, "0.1.0")
          assertEquals(e.digest, goldenDigest, "账本 digest == 金样 digest")
          assertEquals(e.artifactSha256, Some(goldenSha), "账本 artifactSha256 == 金样 sha256")
          assertEquals(e.distributionId, Some("office-viewers"), "官方分发 id 落账")
        case other => fail(s"账本行缺失: $other")
      // 注册表可见 + 内容树 digest 现算复算一致（T5 判据「digest 复算一致」）
      PluginRegistry.invalidateCache()
      val scanned = PluginRegistry.scan().unsafeRunSync()
      assert(scanned.exists(_.name == "office-viewers"), s"装后注册表可见, got ${scanned.map(_.name)}")
      PluginRegistry.computeDigest(home / "plugins" / "office-viewers") match
        case Right((digest, files)) =>
          assertEquals(digest, goldenDigest, "复算 digest == 金样 digest（逐字节同配方）")
          assertEquals(files, goldenFileCount, "复算文件数 == 金样 fileCount")
        case Left(err) => fail(s"digest recompute failed: $err")
    finally env.fixture.stop()

  test("重装拒绝：already exists，零副作用（幂等面）"):
    val env = mkGoldenEnv()
    try
      val first = PluginHub.install("office-viewers", Some("0.1.0")).unsafeRunSync()
      assert(first.isRight, s"first install must succeed: ${first.left.toOption.getOrElse("")}")
      val second = PluginHub.install("office-viewers", Some("0.1.0")).unsafeRunSync()
      val msg = second.left.toOption.getOrElse(fail(s"second install must refuse, got $second"))
      assert(msg.contains("already exists"), s"拒绝文案须带 already exists: $msg")
      assert(os.isDir(home / "plugins" / "office-viewers"), "首次安装的包原样保留")
      PluginSourceLedger.query("office-viewers") match
        case PluginSourceLedger.Known(e) => assertEquals(e.digest, goldenDigest, "账本行未被第二次安装改写")
        case other => fail(s"账本行缺失: $other")
    finally env.fixture.stop()

end PluginHubGoldenCatalogSpec
