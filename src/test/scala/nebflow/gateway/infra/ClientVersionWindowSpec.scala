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

  test("policyFloor: 最近 2 个次版本政策推导下界 = 上一个次版本的 .0") {
    assertEquals(ClientVersionHandshake.policyFloor("2026.12.15-beta.1"), Some("2026.11.0"))
    assertEquals(ClientVersionHandshake.policyFloor("2026.12.20"), Some("2026.11.0"))
    assertEquals(ClientVersionHandshake.policyFloor("v2026.3.7"), Some("2026.2.0"))
    assertEquals(ClientVersionHandshake.policyFloor("dev"), None)
    assertEquals(ClientVersionHandshake.policyFloor("2026"), None)
  }

  test("fallback window: 读不到清单 ⇒ 政策兜底下界（不是引擎版本本身），协议号基线 1") {
    val expectedFloor = ClientVersionHandshake
      .policyFloor(EngineVersion.string)
      .getOrElse(EngineVersion.string)
    val w = ClientVersionHandshake.windowFromManifest(None)
    assertEquals(w.minClientVersion, expectedFloor)
    assertNotEquals(w.minClientVersion, EngineVersion.string, "兜底不得比政策更严（不得退回引擎版本）")
    assertEquals(w.minCompatibleEngine, EngineVersion.string)
    assertEquals(w.protocolVersion, 1)
    assertEquals(w.minorVersions, ClientVersionHandshake.minorSpan(expectedFloor, EngineVersion.string))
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

  test("manifest missing minClientVersion ⇒ floor derived by compatibility policy, protocol still read") {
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
    assertEquals(w.minClientVersion, ClientVersionHandshake.derivedFloor)
    assertEquals(
      w.minClientVersion,
      ClientVersionHandshake.policyFloor(EngineVersion.string).getOrElse(EngineVersion.string)
    )
    assertEquals(w.minCompatibleEngine, "2026.10.1")
    assertEquals(w.protocolVersion, 4)
  }

  test("policy window: 上一/当前次版本内的客户端不提示，更早的次版本提示（仍不硬拦）") {
    val floor = ClientVersionHandshake.derivedFloor // 引擎 2026.12.x ⇒ 2026.11.0
    val w = ClientVersionHandshake.fallbackWindow
    assertEquals(w.minClientVersion, floor)
    for v <- List("2026.11.0", "2026.11.5", EngineVersion.string) do
      assertEquals(
        ClientVersionHandshake.compatJson(Some(v), w).hcursor.downField("upgrade").as[Boolean].toOption,
        Some(false),
        s"政策窗口内不得提示: $v"
      )
    for v <- List("2026.10.31", "2026.9.1") do
      assertEquals(
        ClientVersionHandshake.compatJson(Some(v), w).hcursor.downField("upgrade").as[Boolean].toOption,
        Some(true),
        s"超窗只提示: $v"
      )
  }

  test("client version higher than manifest version stays in-window (只按低于下界判超窗)") {
    // 例：beta 客户端（高于正式清单 version）连到读正式清单的引擎 —— 仍按窗口内处理。
    val w = ClientVersionHandshake.CompatWindow("2026.11.0", 1, "2026.11.0", Some(1))
    for v <- List("2026.12.20-beta.1", EngineVersion.string, "2027.1.1", "9999.9999.9") do
      val c = ClientVersionHandshake.compatJson(Some(v), w).hcursor
      assertEquals(c.downField("upgrade").as[Boolean].toOption, Some(false), s"高于最新版不得判超窗: $v")
      assertEquals(ClientVersionHandshake.isOutdated(v, w), false, s"isOutdated must only flag below-floor: $v")
    assertEquals(ClientVersionHandshake.isOutdated("2026.10.31", w), true)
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

  test("manifest unreachable: fallback to policy floor, ONE INFO line per URL (no WARN/ERROR)") {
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
        assertEquals(w1.minClientVersion, ClientVersionHandshake.derivedFloor)
        val hits = appender.list.asScala.toList.filter(_.getLoggerName == "stand.gateway.ClientVersionHandshake")
        assertEquals(hits.size, 1, s"same URL logs fallback once, got=${hits.map(_.getFormattedMessage)}")
        assertEquals(hits.head.getLevel, ch.qos.logback.classic.Level.INFO)
        assert(
          hits.head.getFormattedMessage.contains(
            s"falling back to compatibility policy lower bound ${ClientVersionHandshake.derivedFloor}"
          ),
          hits.head.getFormattedMessage
        )
        assert(hits.head.getFormattedMessage.contains("minorSpan="), "minorSpan 读数进日志一行")
        assert(!appender.list.asScala.exists(_.getLevel.isGreaterOrEqual(ch.qos.logback.classic.Level.WARN)))
      }
    finally
      lbLogger.detachAppender(appender)
      ClientVersionHandshake.resetCompatWindowCache()
  }

  test("channel: 引擎自报 beta 通道 ⇒ 清单选择 beta（prewarm/currentWindow 同源），可显式注入 beta 清单 URL") {
    assertEquals(ClientVersionHandshake.usesBetaManifest, EngineVersion.channel == "beta")
    val stableUrl = writeFixture(manifestJson(minClient = "2026.10.1", protocol = 2, minEngine = "2026.10.1"))
    val betaUrl = writeFixture(manifestJson(minClient = "2026.11.1", protocol = 5, minEngine = "2026.11.1"))
    withProps(
      manifestProp -> stableUrl,
      "nebflow.updates.manifestBetaUrl" -> betaUrl
    ) {
      ClientVersionHandshake.resetCompatWindowCache()
      val stable = ClientVersionHandshake.fetchWindow(false).unsafeRunSync()
      assertEquals(stable.protocolVersion, 2)
      assertEquals(stable.minClientVersion, "2026.10.1")
      val beta = ClientVersionHandshake.fetchWindow(true).unsafeRunSync()
      assertEquals(beta.protocolVersion, 5)
      assertEquals(beta.minClientVersion, "2026.11.1")
    }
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
      assertEquals(c.downField("min").as[String].toOption, Some(ClientVersionHandshake.fallbackWindow.minClientVersion))
      assertEquals(appender.list.size, 0, "no header ⇒ zero handshake log lines")
    finally
      lbLogger.detachAppender(appender)
      ClientVersionHandshake.resetCompatWindowCache()
  }
