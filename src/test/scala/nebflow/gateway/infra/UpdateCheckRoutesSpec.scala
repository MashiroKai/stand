package nebflow.gateway.infra

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import munit.FunSuite
import nebflow.agent.SharedResources
import nebflow.core.compact.HistoryArchiver
import nebflow.core.hotupdate.{ManifestArtifact, ReleaseManifest, UiManifest}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.{BgTaskOutputDisk, BgTaskOutputStore, BgTaskRegistry, FileLockManager}
import nebflow.gateway.*
import nebflow.llm.ModelCandidate
import nebflow.neblink.core.*
import nebflow.shared.*
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.server.Router
import org.typelevel.ci.CIString
import java.nio.charset.StandardCharsets
import java.nio.file.Files

/**
 * 段 1 ②「壳内检查更新接口」定向验收（`POST /api/update/client-check`）：
 *  - 四种判定各有测试：已是最新（up-to-date）/ 有新版本（update-available）/
 *    清单不完整（manifest-incomplete）/ 校验失败（verify-failed，含 sha256 不符）；
 *  - 鉴权口径与现有网关接口一致（无凭据 403 + `X-Nf-Reason: credential-required`）；
 *  - 清单缺字段 / 不可达不崩（HTTP 200 + 判定，不 5xx）；
 *  - 回包目标条目 `url / sha256 / sizeBytes / version / webFingerprint` 齐全；
 *  - 平台归一（Windows / macOS / iPhone / android 等别名）；不代下载任何东西。
 */
class UpdateCheckRoutesSpec extends FunSuite:

  private val TestToken = "stage1-spec-token"
  private val manifestProp = "nebflow.updates.manifestUrl"
  private val ValidSha = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"

  private val tempRoot: os.Path = os.pwd / "target" / "test-update-check-stage1"
  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot)

  private val NullBackend =
    null.asInstanceOf[sttp.client4.StreamBackend[IO, sttp.capabilities.fs2.Fs2Streams[IO]]]

  private def mkResources: SharedResources =
    SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = null,
      projectRoot = os.pwd,
      thinkingConfigRef = cats.effect.Ref.unsafe[IO, ThinkingConfig](ThinkingConfig()),
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100_000,
      agentLibrary = null,
      taskStore = FileTaskStore,
      historyArchiver = HistoryArchiver.fileSystem(os.temp.dir() / "update-check-stage1-archives"),
      fileLockManager = FileLockManager.create.unsafeRunSync(),
      sessionModelOverrides = cats.effect.Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
      providerRegistry = new nebflow.llm.ProviderRegistry(
        cats.effect.Ref
          .unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
        NullBackend
      ),
      healthMonitor = nebflow.llm.ProviderHealthMonitor(null),
      actorSystem = null,
      voiceMutedRef = cats.effect.Ref.unsafe[IO, Boolean](false),
      friendService = None
    )

  private val routes = new RestApiRoutes(
    tokenRef = cats.effect.Ref.unsafe[IO, String](TestToken),
    configRef = cats.effect.Ref.unsafe[IO, NebflowServiceConfig](
      NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
    ),
    sharedResources = mkResources,
    sessionStore = null,
    wsRoutes = null
  )

  private val app = Router("/api" -> routes.routes).orNotFound

  private def req(body: Json, authed: Boolean = true): Request[IO] =
    val base = Request[IO](Method.POST, Uri.unsafeFromString("/api/update/client-check")).withEntity(body)
    if authed then base.putHeaders(Header.Raw(CIString("Authorization"), s"Bearer $TestToken")) else base

  private def bodyJson(r: Response[IO]): Json =
    io.circe.parser.parse(r.bodyText.compile.string.unsafeRunSync()).getOrElse(Json.Null)

  private def header(r: Response[IO], name: String): Option[String] =
    r.headers.headers.find(_.name.toString.equalsIgnoreCase(name)).map(_.value)

  private def withManifestUrl(url: String)(body: => Any): Any =
    val saved = Option(System.getProperty(manifestProp))
    System.setProperty(manifestProp, url)
    try body
    finally
      saved match
        case Some(v) => System.setProperty(manifestProp, v)
        case None => System.clearProperty(manifestProp)

  private def writeFixture(content: String): String =
    val f = Files.createTempFile("stage1-update-check", ".json")
    Files.write(f, content.getBytes(StandardCharsets.UTF_8))
    f.toUri.toString

  private def fixtureManifestJson(
    version: String = "2026.12.20",
    winSha: String = ValidSha,
    winUrl: String = "https://mystand.space/updates/desktop/stand-setup.exe",
    withUi: Boolean = true,
    withAndroid: Boolean = false
  ): String =
    val ui =
      if withUi then
        s""""ui": { "webFingerprint": "wf-1", "manifestUrl": "https://mystand.space/updates/ui/manifest.json", "sha256": "$ValidSha" },"""
      else ""
    val android =
      if withAndroid then
        s""", "android": { "url": "https://mystand.space/updates/mobile/stand.apk", "sha256": "$ValidSha", "sizeBytes": 4000 }"""
      else ""
    s"""{
       "schema": 1, "channel": "stable", "version": "$version", "build": "abcdef1",
       "publishedAt": "2026-12-20T02:00:00Z",
       $ui
       "protocolVersion": 1, "minClientVersion": "2026.11.1", "minCompatibleEngine": "2026.11.1",
       "artifacts": {
         "jar": { "url": "https://mystand.space/updates/stand.jar", "sha256": "$ValidSha", "sizeBytes": 1000 },
         "desktop": {
           "win": { "url": "$winUrl", "sha256": "$winSha", "sizeBytes": 5000, "version": "$version", "channel": "stable" }
         },
         "mobile": {
           "ios": { "url": "https://mystand.space/updates/mobile/stand.ipa", "sha256": "$ValidSha", "sizeBytes": 4000, "buildNumber": "1" }$android
         }
       }
     }"""

  // ── 纯判定（evaluate）──────────────────────────────────────────────────

  private val UiOk = UiManifest(Some("wf-1"), Some("https://mystand.space/updates/ui/manifest.json"), Some(ValidSha))

  private def winArtifact(
    url: Option[String] = Some("https://mystand.space/updates/desktop/stand-setup.exe"),
    sha256: Option[String] = Some(ValidSha),
    sizeBytes: Option[Long] = Some(5000L),
    sizeBytesInvalid: Boolean = false
  ): ManifestArtifact =
    ManifestArtifact(
      url = url,
      sha256 = sha256,
      sizeBytes = sizeBytes,
      channel = Some("stable"),
      buildNumber = None,
      sizeBytesInvalid = sizeBytesInvalid
    )

  private def manifest(
    desktopWin: Option[ManifestArtifact] = Some(winArtifact()),
    mobileIos: Option[ManifestArtifact] = None,
    ui: Option[UiManifest] = Some(UiOk),
    version: String = "2026.12.20"
  ): ReleaseManifest =
    ReleaseManifest(
      channel = "stable",
      version = version,
      build = None,
      publishedAt = None,
      releaseNotesUrl = None,
      jarUrl = None,
      jarSha256 = None,
      jarSizeBytes = None,
      minCompatibleEngine = Some("2026.11.1"),
      protocolVersion = 1,
      minClientVersion = Some("2026.11.1"),
      ui = ui,
      desktopArtifacts = desktopWin.map("win" -> _).toMap,
      mobileArtifacts = mobileIos.map("ios" -> _).toMap
    )

  private def verdictOf(json: Json): Option[String] =
    json.hcursor.downField("verdict").as[String].toOption

  test("verdict up-to-date: same version + same fingerprint, target entry complete") {
    val ev = UpdateCheckRoutes.evaluate(Some(manifest()), "desktop-client", "2026.12.20", Some("wf-1"), "win")
    assertEquals(ev.verdict, "up-to-date")
    assertEquals(verdictOf(ev.json), Some("up-to-date"))
    val c = ev.json.hcursor
    assertEquals(c.downField("ok").as[Boolean].toOption, Some(true))
    assertEquals(c.downField("target").downField("version").as[String].toOption, Some("2026.12.20"))
    assertEquals(c.downField("target").downField("webFingerprint").as[String].toOption, Some("wf-1"))
    assertEquals(
      c.downField("target").downField("url").as[String].toOption,
      Some("https://mystand.space/updates/desktop/stand-setup.exe")
    )
    assertEquals(c.downField("target").downField("sha256").as[String].toOption, Some(ValidSha))
    assertEquals(c.downField("target").downField("sizeBytes").as[Long].toOption, Some(5000L))
    assertEquals(c.downField("manifest").downField("protocolVersion").as[Int].toOption, Some(1))
    assertEquals(c.downField("ui").downField("webFingerprint").as[String].toOption, Some("wf-1"))
  }

  test("verdict update-available: older version OR different web fingerprint") {
    val older = UpdateCheckRoutes.evaluate(Some(manifest()), "desktop-client", "2026.12.19", Some("wf-1"), "win")
    assertEquals(older.verdict, "update-available")
    val fp = UpdateCheckRoutes.evaluate(Some(manifest()), "desktop-client", "2026.12.20", Some("wf-0"), "win")
    assertEquals(fp.verdict, "update-available")
    val mobile = UpdateCheckRoutes.evaluate(
      Some(
        manifest(
          desktopWin = None,
          mobileIos = Some(winArtifact(url = Some("https://mystand.space/updates/mobile/stand.ipa")))
        )
      ),
      "mobile-client",
      "2026.12.19",
      Some("wf-0"),
      "ios"
    )
    assertEquals(mobile.verdict, "update-available")
  }

  test("verdict manifest-incomplete: missing manifest / platform entry / required fields (never crashes)") {
    val none = UpdateCheckRoutes.evaluate(None, "desktop-client", "2026.12.20", Some("wf-1"), "win")
    assertEquals(none.verdict, "manifest-incomplete")
    assert(none.json.hcursor.downField("missing").as[List[String]].toOption.exists(_.contains("manifest")))
    assertEquals(none.json.hcursor.downField("target").focus, Some(Json.Null))

    val noWin =
      UpdateCheckRoutes.evaluate(Some(manifest(desktopWin = None)), "desktop-client", "2026.12.20", Some("wf-1"), "win")
    assertEquals(noWin.verdict, "manifest-incomplete")
    assert(
      noWin.json.hcursor.downField("missing").as[List[String]].toOption.exists(_.contains("artifacts.desktop.win"))
    )

    val noSha = UpdateCheckRoutes.evaluate(
      Some(manifest(desktopWin = Some(winArtifact(sha256 = None)))),
      "desktop-client",
      "2026.12.20",
      Some("wf-1"),
      "win"
    )
    assertEquals(noSha.verdict, "manifest-incomplete")
    assert(noSha.json.hcursor.downField("missing").as[List[String]].toOption.exists(_.contains("sha256")))

    val noUi =
      UpdateCheckRoutes.evaluate(Some(manifest(ui = None)), "desktop-client", "2026.12.20", Some("wf-1"), "win")
    assertEquals(noUi.verdict, "manifest-incomplete")
    assert(noUi.json.hcursor.downField("missing").as[List[String]].toOption.exists(_.contains("ui")))

    // #5540：missing 纳入 ui.sha256 与 sizeBytes（desktop/android 必填；ios 不要求）。
    val noUiSha = UpdateCheckRoutes.evaluate(
      Some(manifest(ui = Some(UiOk.copy(sha256 = None)))),
      "desktop-client",
      "2026.12.20",
      Some("wf-1"),
      "win"
    )
    assertEquals(noUiSha.verdict, "manifest-incomplete")
    assert(noUiSha.json.hcursor.downField("missing").as[List[String]].toOption.exists(_.contains("ui.sha256")))

    val noSize = UpdateCheckRoutes.evaluate(
      Some(manifest(desktopWin = Some(winArtifact(sizeBytes = None)))),
      "desktop-client",
      "2026.12.20",
      Some("wf-1"),
      "win"
    )
    assertEquals(noSize.verdict, "manifest-incomplete")
    assert(noSize.json.hcursor.downField("missing").as[List[String]].toOption.exists(_.contains("sizeBytes")))

    val noAndroidSize = UpdateCheckRoutes.evaluate(
      Some(
        manifest(desktopWin = None, mobileIos = None).copy(
          mobileArtifacts = Map("android" -> winArtifact(sizeBytes = None))
        )
      ),
      "mobile-client",
      "2026.12.20",
      Some("wf-1"),
      "android"
    )
    assertEquals(noAndroidSize.verdict, "manifest-incomplete")
    assert(noAndroidSize.json.hcursor.downField("missing").as[List[String]].toOption.exists(_.contains("sizeBytes")))

    val iosNoSize = UpdateCheckRoutes.evaluate(
      Some(manifest(desktopWin = None, mobileIos = Some(winArtifact(sizeBytes = None)))),
      "mobile-client",
      "2026.12.20",
      Some("wf-1"),
      "ios"
    )
    assertEquals(iosNoSize.verdict, "up-to-date", "ios 的 sizeBytes 非必填（对齐官网 schema）")
  }

  test("verdict verify-failed: sha256 mismatch / bad url / bad size / bad ui sha256") {
    val badSha = UpdateCheckRoutes.evaluate(
      Some(manifest(desktopWin = Some(winArtifact(sha256 = Some("deadbeef"))))),
      "desktop-client",
      "2026.12.20",
      Some("wf-1"),
      "win"
    )
    assertEquals(badSha.verdict, "verify-failed")
    assert(badSha.json.hcursor.downField("invalid").as[List[String]].toOption.exists(_.contains("artifact.sha256")))

    val badUrl = UpdateCheckRoutes.evaluate(
      Some(manifest(desktopWin = Some(winArtifact(url = Some("http://mystand.space/x.exe"))))),
      "desktop-client",
      "2026.12.20",
      Some("wf-1"),
      "win"
    )
    assertEquals(badUrl.verdict, "verify-failed")
    assert(badUrl.json.hcursor.downField("invalid").as[List[String]].toOption.exists(_.contains("artifact.url")))

    val badSize = UpdateCheckRoutes.evaluate(
      Some(manifest(desktopWin = Some(winArtifact(sizeBytes = None, sizeBytesInvalid = true)))),
      "desktop-client",
      "2026.12.20",
      Some("wf-1"),
      "win"
    )
    assertEquals(badSize.verdict, "verify-failed")
    assert(badSize.json.hcursor.downField("invalid").as[List[String]].toOption.exists(_.contains("artifact.sizeBytes")))

    val badUiSha = UpdateCheckRoutes.evaluate(
      Some(
        manifest(ui =
          Some(UiManifest(Some("wf-1"), Some("https://mystand.space/updates/ui/manifest.json"), Some("abc")))
        )
      ),
      "desktop-client",
      "2026.12.20",
      Some("wf-1"),
      "win"
    )
    assertEquals(badUiSha.verdict, "verify-failed")
    assert(badUiSha.json.hcursor.downField("invalid").as[List[String]].toOption.exists(_.contains("ui.sha256")))
  }

  // ── 路由层（鉴权 + HTTP 形状）──────────────────────────────────────────

  test("route: unauthenticated request is rejected 403 with X-Nf-Reason: credential-required") {
    val body = Json.obj(
      "kind" -> Json.fromString("desktop-client"),
      "version" -> Json.fromString("2026.12.20"),
      "platform" -> Json.fromString("win")
    )
    val resp = app(req(body, authed = false)).unsafeRunSync()
    assertEquals(resp.status, Status.Forbidden)
    assertEquals(header(resp, "X-Nf-Reason"), Some("credential-required"))
  }

  test("route: invalid request (missing kind/version/platform) ⇒ 400 invalid-request") {
    val resp = app(req(Json.obj("version" -> Json.fromString("2026.12.20")))).unsafeRunSync()
    assertEquals(resp.status, Status.BadRequest)
    val j = bodyJson(resp)
    assertEquals(j.hcursor.downField("ok").as[Boolean].toOption, Some(false))
    assertEquals(verdictOf(j), Some("invalid-request"))
  }

  test("route: up-to-date / update-available via manifest fixture; platform aliases normalized") {
    val url = writeFixture(fixtureManifestJson(version = "2026.12.20"))
    withManifestUrl(url) {
      val upToDate = app(
        req(
          Json.obj(
            "kind" -> Json.fromString("desktop-client"),
            "version" -> Json.fromString("2026.12.20"),
            "webFingerprint" -> Json.fromString("wf-1"),
            "platform" -> Json.fromString("Windows")
          )
        )
      ).unsafeRunSync()
      assertEquals(upToDate.status, Status.Ok)
      val j1 = bodyJson(upToDate)
      assertEquals(verdictOf(j1), Some("up-to-date"))
      assertEquals(j1.hcursor.downField("platform").as[String].toOption, Some("win"), "Windows alias ⇒ win")
      assertEquals(j1.hcursor.downField("target").downField("sha256").as[String].toOption, Some(ValidSha))

      val available = app(
        req(
          Json.obj(
            "kind" -> Json.fromString("desktop-client"),
            "version" -> Json.fromString("2026.12.19"),
            "platform" -> Json.fromString("win")
          )
        )
      ).unsafeRunSync()
      assertEquals(available.status, Status.Ok)
      assertEquals(verdictOf(bodyJson(available)), Some("update-available"))

      val mobile = app(
        req(
          Json.obj(
            "kind" -> Json.fromString("mobile-client"),
            "version" -> Json.fromString("2026.12.19"),
            "platform" -> Json.fromString("iPhone")
          )
        )
      ).unsafeRunSync()
      assertEquals(mobile.status, Status.Ok)
      val jm = bodyJson(mobile)
      assertEquals(verdictOf(jm), Some("update-available"))
      assertEquals(jm.hcursor.downField("platform").as[String].toOption, Some("ios"), "iPhone alias ⇒ ios")

      // #5540：ipad 别名 ⇒ ios。
      val ipad = app(
        req(
          Json.obj(
            "kind" -> Json.fromString("mobile-client"),
            "version" -> Json.fromString("2026.12.19"),
            "platform" -> Json.fromString("iPad")
          )
        )
      ).unsafeRunSync()
      assertEquals(ipad.status, Status.Ok)
      val jp = bodyJson(ipad)
      assertEquals(jp.hcursor.downField("platform").as[String].toOption, Some("ios"), "iPad alias ⇒ ios")
      assertEquals(verdictOf(jp), Some("update-available"))
    }
  }

  test("route: verify-failed propagates via manifest fixture (bad sha256 in manifest)") {
    val url = writeFixture(fixtureManifestJson(winSha = "not-a-valid-sha"))
    withManifestUrl(url) {
      val resp = app(
        req(
          Json.obj(
            "kind" -> Json.fromString("desktop-client"),
            "version" -> Json.fromString("2026.12.20"),
            "webFingerprint" -> Json.fromString("wf-1"),
            "platform" -> Json.fromString("win")
          )
        )
      ).unsafeRunSync()
      assertEquals(resp.status, Status.Ok)
      val j = bodyJson(resp)
      assertEquals(verdictOf(j), Some("verify-failed"))
      assert(j.hcursor.downField("invalid").as[List[String]].toOption.exists(_.contains("artifact.sha256")))
    }
  }

  test("route: manifest unreachable ⇒ 200 manifest-incomplete (no 5xx, no crash)") {
    withManifestUrl("file:///nonexistent-stage1/update-manifest.json") {
      val resp = app(
        req(
          Json.obj(
            "kind" -> Json.fromString("desktop-client"),
            "version" -> Json.fromString("2026.12.20"),
            "platform" -> Json.fromString("win")
          )
        )
      ).unsafeRunSync()
      assertEquals(resp.status, Status.Ok)
      val j = bodyJson(resp)
      assertEquals(verdictOf(j), Some("manifest-incomplete"))
      assertEquals(j.hcursor.downField("target").focus, Some(Json.Null))
    }
  }
