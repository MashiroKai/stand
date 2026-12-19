package nebflow.gateway.infra

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import munit.FunSuite
import nebflow.Version as EngineVersion
import nebflow.core.hotupdate.{ReleaseManifest, VersionCheck}
import nebflow.gateway.ClientVersionHandshake
import org.http4s.*
import org.typelevel.ci.CIString
import scala.jdk.CollectionConverters.*

/**
 * 段 1 ①「协议版本与兼容窗口」定向验收（引擎侧 + 握手回包读数）：
 *  - 窗口常量由发布清单声明（引擎从既有清单读取路径取 `minClientVersion` /
 *    `minCompatibleEngine` / `protocolVersion`），不在客户端硬编码；
 *  - 读不到清单 ⇒ 缺省窗口 = 引擎自身版本，且同一 URL 只记一行 INFO；
 *  - 握手回包 `clientCompat` 原四键保留，加法并 `protocolVersion` /
 *    `minCompatibleEngine` / `window`；协议号与窗口读数两边一致；
 *  - 超窗 `upgrade=true`（前端据此只读降级），窗口内静默（`upgrade=false`）。
 */
class ClientVersionWindowSpec extends FunSuite:

  private val manifestProp = "nebflow.updates.manifestUrl"

  private def withProps(p: (String, String)*)(body: => Any): Any =
    val saved = p.map((k, _) => k -> Option(System.getProperty(k)))
    p.foreach((k, v) => System.setProperty(k, v))
    try body
    finally
      saved.foreach {
        case (k, Some(v)) => System.setProperty(k, v)
        case (k, None) => System.clearProperty(k)
      }

  private def writeFixture(content: String): String =
    val f = java.nio.file.Files.createTempFile("stage1-compat-window", ".json")
    java.nio.file.Files.write(f, content.getBytes(java.nio.charset.StandardCharsets.UTF_8))
    f.toUri.toString

  private def versionReq(version: Option[String]): Request[IO] =
    val r = Request[IO](Method.GET, Uri.unsafeFromString("/api/health"))
    version.fold(r)(v => r.putHeaders(Header.Raw(CIString(ClientVersionHandshake.HeaderName), v)))

  private def manifestJson(
    minClient: String = "2026.10.1",
    protocol: Int = 3,
    minEngine: String = "2026.10.1"
  ): String =
    s"""{
       "schema": 1, "channel": "stable", "version": "2099.12.20", "build": "abcdef1",
       "publishedAt": "2026-12-20T02:00:00Z",
       "protocolVersion": $protocol,
       "minClientVersion": "$minClient",
       "minCompatibleEngine": "$minEngine",
       "artifacts": { "jar": { "url": "https://x/stand.jar", "sha256": "${"a" * 64}", "sizeBytes": 100 } }
     }"""

  private def handshakeLogger: ch.qos.logback.classic.Logger =
    org.slf4j.LoggerFactory
      .getLogger("stand.gateway.ClientVersionHandshake")
      .asInstanceOf[ch.qos.logback.classic.Logger]

  test("fallback window: 读不到清单 ⇒ 缺省 = 引擎自身版本（协议号基线 1）") {
    val w = ClientVersionHandshake.windowFromManifest(None)
    assertEquals(w.minClientVersion, EngineVersion.string)
    assertEquals(w.minCompatibleEngine, EngineVersion.string)
    assertEquals(w.protocolVersion, 1)
    assertEquals(w.minorVersions, None)
    assertEquals(w, ClientVersionHandshake.fallbackWindow)
  }

  test("manifest-driven window: protocolVersion / minClientVersion / minCompatibleEngine 与清单一致") {
    val m = ReleaseManifest(
      channel = "stable",
      version = "2099.12.20",
      build = None,
      publishedAt = None,
      releaseNotesUrl = None,
      jarUrl = None,
      jarSha256 = None,
      jarSizeBytes = None,
      minCompatibleEngine = Some("2026.10.1"),
      protocolVersion = 3,
      minClientVersion = Some("2026.11.1")
    )
    val w = ClientVersionHandshake.windowFromManifest(Some(m))
    assertEquals(w.protocolVersion, 3)
    assertEquals(w.minClientVersion, "2026.11.1")
    assertEquals(w.minCompatibleEngine, "2026.10.1")
    assertEquals(w.minorVersions, ClientVersionHandshake.minorSpan("2026.11.1", EngineVersion.string))
  }

  test("manifest missing minClientVersion ⇒ floor falls back to engine version, protocol still read") {
    val m = ReleaseManifest(
      channel = "stable",
      version = "2099.12.20",
      build = None,
      publishedAt = None,
      releaseNotesUrl = None,
      jarUrl = None,
      jarSha256 = None,
      jarSizeBytes = None,
      minCompatibleEngine = Some("2026.10.1"),
      protocolVersion = 4,
      minClientVersion = None
    )
    val w = ClientVersionHandshake.windowFromManifest(Some(m))
    assertEquals(w.minClientVersion, EngineVersion.string)
    assertEquals(w.minCompatibleEngine, "2026.10.1")
    assertEquals(w.protocolVersion, 4)
  }

  test("compatJson: out-of-window ⇒ upgrade=true + protocol/window readouts consistent") {
    val w = ClientVersionHandshake.CompatWindow("2026.11.1", 3, "2026.10.1", Some(2))
    val json = ClientVersionHandshake.compatJson(Some("2026.10.15"), w)
    val c = json.hcursor
    assertEquals(c.downField("min").as[String].toOption, Some("2026.11.1"))
    assertEquals(c.downField("latest").as[String].toOption, Some(EngineVersion.string))
    assertEquals(c.downField("reported").as[String].toOption, Some("2026.10.15"))
    assertEquals(c.downField("upgrade").as[Boolean].toOption, Some(true))
    assertEquals(c.downField("protocolVersion").as[Int].toOption, Some(3))
    assertEquals(c.downField("minCompatibleEngine").as[String].toOption, Some("2026.10.1"))
    val win = c.downField("window")
    assertEquals(win.downField("min").as[String].toOption, Some("2026.11.1"))
    assertEquals(win.downField("latest").as[String].toOption, Some(EngineVersion.string))
    assertEquals(win.downField("minorVersions").as[Int].toOption, Some(2))
    // 窗口内 / 相等 / 更高 / 不可解析 ⇒ 静默（upgrade=false）
    for v <- List("2026.11.1", "2026.12.1", "dev", "garbage") do
      assertEquals(
        ClientVersionHandshake.compatJson(Some(v), w).hcursor.downField("upgrade").as[Boolean].toOption,
        Some(false),
        s"version=$v must stay in window / unjudged"
      )
  }

  test("readout after fetchWindow: 协议号与窗口读数在握手回包里与清单一致") {
    val url = writeFixture(manifestJson(minClient = "2026.10.1", protocol = 7, minEngine = "2026.10.1"))
    withProps(manifestProp -> url) {
      ClientVersionHandshake.resetCompatWindowCache()
      val w = ClientVersionHandshake.fetchWindow(false).unsafeRunSync()
      assertEquals(w.protocolVersion, 7)
      assertEquals(w.minClientVersion, "2026.10.1")
      assertEquals(w.minCompatibleEngine, "2026.10.1")
      val readout = ClientVersionHandshake.readout(versionReq(Some("2026.9.1"))).unsafeRunSync()
      val c = readout.hcursor.downField(ClientVersionHandshake.Key)
      assertEquals(c.downField("upgrade").as[Boolean].toOption, Some(true), "低于窗口下界 ⇒ 超窗")
      assertEquals(c.downField("protocolVersion").as[Int].toOption, Some(7), "协议号与清单一致")
      assertEquals(c.downField("minCompatibleEngine").as[String].toOption, Some("2026.10.1"))
      val win = c.downField("window")
      assertEquals(win.downField("min").as[String].toOption, Some("2026.10.1"))
      assertEquals(win.downField("latest").as[String].toOption, Some(EngineVersion.string))
      assertEquals(
        win.downField("minorVersions").as[Int].toOption,
        ClientVersionHandshake.minorSpan("2026.10.1", EngineVersion.string)
      )
      // 同一缓存窗口下窗口内客户端静默
      val inWindow = ClientVersionHandshake.readout(versionReq(Some("2026.12.1"))).unsafeRunSync()
      assertEquals(
        inWindow.hcursor.downField(ClientVersionHandshake.Key).downField("upgrade").as[Boolean].toOption,
        Some(false),
        "窗口内静默"
      )
    }
    ClientVersionHandshake.resetCompatWindowCache()
  }

  test("manifest unreachable: fallback to engine version, ONE INFO line per URL (no WARN/ERROR)") {
    val url = "file:///nonexistent-stage1/stage1-manifest.json"
    val lbLogger = handshakeLogger
    val appender = new ch.qos.logback.core.read.ListAppender[ch.qos.logback.classic.spi.ILoggingEvent]
    appender.start()
    lbLogger.addAppender(appender)
    try
      withProps(manifestProp -> url) {
        ClientVersionHandshake.resetCompatWindowCache()
        val w1 = ClientVersionHandshake.fetchWindow(false).unsafeRunSync()
        val w2 = ClientVersionHandshake.fetchWindow(false).unsafeRunSync()
        assertEquals(w1, ClientVersionHandshake.fallbackWindow)
        assertEquals(w2, ClientVersionHandshake.fallbackWindow)
        val hits = appender.list.asScala.toList.filter(_.getLoggerName == "stand.gateway.ClientVersionHandshake")
        assertEquals(hits.size, 1, s"same URL logs fallback once, got=${hits.map(_.getFormattedMessage)}")
        assertEquals(hits.head.getLevel, ch.qos.logback.classic.Level.INFO)
        assert(hits.head.getFormattedMessage.contains(s"falling back to engine version ${EngineVersion.string}"))
        assert(!appender.list.asScala.exists(_.getLevel.isGreaterOrEqual(ch.qos.logback.classic.Level.WARN)))
      }
    finally
      lbLogger.detachAppender(appender)
      ClientVersionHandshake.resetCompatWindowCache()
  }

  test("readout without header: old shell gets upgrade=true, reported:null, no log line") {
    val lbLogger = handshakeLogger
    val appender = new ch.qos.logback.core.read.ListAppender[ch.qos.logback.classic.spi.ILoggingEvent]
    appender.start()
    lbLogger.addAppender(appender)
    try
      ClientVersionHandshake.resetCompatWindowCache()
      val json = ClientVersionHandshake.readout(versionReq(None)).unsafeRunSync()
      val c = json.hcursor.downField(ClientVersionHandshake.Key)
      assertEquals(c.downField("reported").focus, Some(Json.Null))
      assertEquals(c.downField("upgrade").as[Boolean].toOption, Some(true))
      assertEquals(c.downField("min").as[String].toOption, Some(EngineVersion.string))
      assertEquals(appender.list.size, 0, "no header ⇒ zero handshake log lines")
    finally
      lbLogger.detachAppender(appender)
      ClientVersionHandshake.resetCompatWindowCache()
  }
