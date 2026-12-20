package nebflow.cli

import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.hotrestart.InstallPointer

import scala.concurrent.duration.*

/**
 * 升级前置校验（事故修复 P0-3，2026-12-16）spec：
 *   - 纯函数面：候选端口选择（避开 6138/6140/8080/8097/在役口）、版本比对、
 *     健康载荷三态判据；
 *   - 安装面候选解析：pointer current-version / winsort 最新包 / STAND_JAR 覆盖；
 *   - 失败面（真实 canary 子进程）：坏候选包 ⇒ 预检 Left + 应用日志落 FAIL 行；
 *   - host-smoke（`-Dstand.host.smoke=1 -Dapply.e2e.jar=<assembly jar>`）：真包
 *     在隔离 canary 上起得来 ⇒ Right，且收尾后 canary 进程死、端口无监听、隔离
 *     home 已删。
 */
class UpgradePrecheckSpec extends FunSuite:

  // host-smoke 真包 canary 要等到首个 `lag-scorecard:` 日志（SweepIntervalSec=60s）才放行，
  // 默认 30s 的 munit 超时会先把真包 precheck 判死（2026-12-16 实测：canary 本身健康、
  // 预检在 66s 正常 PASS 并完成清理）。
  override def munitTimeout: scala.concurrent.duration.FiniteDuration = 360.seconds

  private def sandbox(): os.Path = os.temp.dir(prefix = "precheck-spec-")

  private def jsonOk(version: String): Json =
    Json.obj("status" -> "ok".asJson, "version" -> version.asJson, "product" -> "stand".asJson)

  // ── 纯函数面 ───────────────────────────────────────────────────────────

  test("forbiddenPorts: brand defaults + protected ports + live port are all excluded") {
    val f = UpgradePrecheck.forbiddenPorts(Some(21033))
    assert(f.contains(6138), f.toString)
    assert(f.contains(6140), f.toString)
    assert(f.contains(8080), f.toString)
    assert(f.contains(8097), f.toString)
    assert(f.contains(21033), f.toString)
    assert(!f.contains(52001), f.toString)
  }

  test("pickCanaryPort: skips forbidden and invalid allocations, gives up when exhausted") {
    val seq = Iterator(0, -1, 65536, 6138, 6140, 8097, 52011).map(Some(_))
    val picked =
      UpgradePrecheck.pickCanaryPort(UpgradePrecheck.forbiddenPorts(Some(6138)), () => seq.nextOption().flatten)
    assertEquals(picked, Some(52011))
    assertEquals(
      UpgradePrecheck.pickCanaryPort(Set(6138), () => Some(6138), attempts = 3),
      None
    )
    assertEquals(UpgradePrecheck.pickCanaryPort(Set.empty, () => None, attempts = 2), None)
  }

  test("versionMatches: numeric/prerelease compare, v-prefix tolerated, unparseable falls back to literal") {
    assert(UpgradePrecheck.versionMatches("2026.12.16-beta.1", "2026.12.16-beta.1"))
    assert(UpgradePrecheck.versionMatches("v2026.12.16-beta.1", "2026.12.16-beta.1"))
    assert(UpgradePrecheck.versionMatches("2026.12.16-beta.1", "2026.12.16-beta.1"))
    assert(!UpgradePrecheck.versionMatches("2026.12.16-beta.1", "2026.12.15-beta.1"))
    assert(!UpgradePrecheck.versionMatches("2026.12.16-beta.1", "2026.12.16-beta.2"))
    assert(UpgradePrecheck.versionMatches("dev-build", "dev-build"))
    assert(!UpgradePrecheck.versionMatches("dev-build", "dev-build-2"))
  }

  test("healthVerdict: status/version/expected matrix") {
    assertEquals(
      UpgradePrecheck.healthVerdict(Some("2026.12.16-beta.1"), Left("HTTP 503")),
      UpgradePrecheck.HealthVerdict.NotServing("HTTP 503")
    )
    UpgradePrecheck.healthVerdict(Some("2026.12.16-beta.1"), Right(Json.obj("status" -> "down".asJson))) match
      case UpgradePrecheck.HealthVerdict.NotServing(_) => ()
      case other => fail(s"expected NotServing, got $other")
    UpgradePrecheck.healthVerdict(Some("2026.12.16-beta.1"), Right(Json.obj("status" -> "ok".asJson))) match
      case UpgradePrecheck.HealthVerdict.BadPayload(reason) => assert(reason.contains("no version"), reason)
      case other => fail(s"expected BadPayload, got $other")
    assertEquals(
      UpgradePrecheck.healthVerdict(Some("2026.12.16-beta.1"), Right(jsonOk("2026.12.16-beta.1"))),
      UpgradePrecheck.HealthVerdict.Ready("2026.12.16-beta.1")
    )
    assertEquals(
      UpgradePrecheck.healthVerdict(None, Right(jsonOk("2026.12.16-beta.1"))),
      UpgradePrecheck.HealthVerdict.Ready("2026.12.16-beta.1")
    )
    UpgradePrecheck.healthVerdict(Some("2026.12.16-beta.1"), Right(jsonOk("2026.12.15-beta.1"))) match
      case UpgradePrecheck.HealthVerdict.BadPayload(reason) =>
        assert(reason.contains("2026.12.15-beta.1") && reason.contains("2026.12.16-beta.1"), reason)
      case other => fail(s"expected BadPayload on version mismatch, got $other")
  }

  test("healthVerdict: required health keys (lag) missing ⇒ retryable NotServing; present ⇒ Ready") {
    val noLag = Json.obj("status" -> "ok".asJson, "version" -> "2026.12.16-beta.1".asJson)
    UpgradePrecheck.healthVerdict(Some("2026.12.16-beta.1"), Right(noLag), List("lag")) match
      case UpgradePrecheck.HealthVerdict.NotServing(reason) => assert(reason.contains("lag"), reason)
      case other => fail(s"expected NotServing for missing lag key, got $other")
    val withLag = Json.obj("status" -> "ok".asJson, "version" -> "2026.12.16-beta.1".asJson, "lag" -> Json.obj())
    assertEquals(
      UpgradePrecheck.healthVerdict(Some("2026.12.16-beta.1"), Right(withLag), List("lag")),
      UpgradePrecheck.HealthVerdict.Ready("2026.12.16-beta.1")
    )
    // version mismatch still fails fast even when required keys are missing
    UpgradePrecheck.healthVerdict(Some("2026.12.16-beta.2"), Right(noLag), List("lag")) match
      case UpgradePrecheck.HealthVerdict.BadPayload(reason) => assert(reason.contains("version"), reason)
      case other => fail(s"expected BadPayload on version mismatch, got $other")
  }

  test("selectKeyDataFiles: largest .json under sessions, bounded by maxFiles and maxBytes") {
    val root = sandbox()
    val sessions = root / "sessions"
    os.makeDir.all(sessions)
    os.write.over(sessions / "small.ui.json", "a" * 100)
    os.write.over(sessions / "big.ui.json", "b" * 1000)
    os.write.over(sessions / "mid.json", "c" * 500)
    os.write.over(sessions / "ignore.txt", "d" * 5000)
    val all = UpgradePrecheck.selectKeyDataFiles(root, maxBytes = 10_000, maxFiles = 8)
    assertEquals(all.map(_._1.last), List("big.ui.json", "mid.json", "small.ui.json"))
    val cappedFiles = UpgradePrecheck.selectKeyDataFiles(root, maxBytes = 10_000, maxFiles = 2)
    assertEquals(cappedFiles.map(_._1.last), List("big.ui.json", "mid.json"))
    // cumulative bound: big(1000)+mid(500)=1500 fits, small(100) would exceed 1550
    val cappedBytes = UpgradePrecheck.selectKeyDataFiles(root, maxBytes = 1550, maxFiles = 8)
    assertEquals(cappedBytes.map(_._1.last), List("big.ui.json", "mid.json"))
    // a single file larger than the bound is skipped (never truncated)
    val tooSmall = UpgradePrecheck.selectKeyDataFiles(root, maxBytes = 200, maxFiles = 8)
    assertEquals(tooSmall.map(_._1.last), List("small.ui.json"))
    // source dir pointing straight at the sessions dir works too
    assertEquals(
      UpgradePrecheck.selectKeyDataFiles(sessions, maxBytes = 10_000, maxFiles = 1).map(_._1.last),
      List("big.ui.json")
    )
    assert(UpgradePrecheck.selectKeyDataFiles(root / "missing", 10_000, 8).isEmpty)
  }

  test("copyKeyDataFiles: copies selected files into the isolated home sessions dir (bounded)") {
    val root = sandbox()
    val src = root / "data-copy"
    os.makeDir.all(src / "sessions")
    os.write.over(src / "sessions" / "big.ui.json", "B" * 1000)
    os.write.over(src / "sessions" / "mid.json", "M" * 500)
    os.write.over(src / "sessions" / "small.json", "S" * 100)
    val home = root / "canary"
    os.makeDir.all(home)
    val res = UpgradePrecheck.copyKeyDataFiles(home, UpgradePrecheck.DataCopySpec(src, maxBytes = 1550, maxFiles = 2))
    assertEquals(res, Right((2, 1500L)))
    assert(os.exists(home / "sessions" / "big.ui.json"))
    assert(os.exists(home / "sessions" / "mid.json"))
    assert(!os.exists(home / "sessions" / "small.json"))
    assertEquals(os.size(home / "sessions" / "big.ui.json"), 1000L)
    val missing = UpgradePrecheck.copyKeyDataFiles(home, UpgradePrecheck.DataCopySpec(root / "nope"))
    assert(missing.isLeft)
    assert(missing.left.exists(_.contains("not found")))
  }

  test("P2-5: copyKeyDataFiles: zero selected files under the enabled gate is Left (no false pass)") {
    val root = sandbox()
    val home = root / "canary"
    os.makeDir.all(home)
    val emptyData = root / "empty-data"
    os.makeDir.all(emptyData)
    val r1 = UpgradePrecheck.copyKeyDataFiles(home, UpgradePrecheck.DataCopySpec(emptyData))
    assert(r1.isLeft, s"zero selected files must be Left, got $r1")
    assert(r1.left.exists(_.contains("no key data files selected")), r1.toString)
    val emptySessions = root / "empty-sessions"
    os.makeDir.all(emptySessions / "sessions")
    assert(UpgradePrecheck.copyKeyDataFiles(home, UpgradePrecheck.DataCopySpec(emptySessions)).isLeft)
  }

  test("P2-5: copyKeyDataFiles aligns relative position when sourceDir has no sessions/ dir") {
    val root = sandbox()
    val src = root / "root-data"
    os.makeDir.all(src)
    os.write.over(src / "big.json", "R" * 300)
    val home = root / "canary"
    os.makeDir.all(home)
    val res = UpgradePrecheck.copyKeyDataFiles(home, UpgradePrecheck.DataCopySpec(src))
    assertEquals(res, Right((1, 300L)))
    assert(os.exists(home / "big.json"), "root-level source file must land at the canary root")
    assert(!os.exists(home / "sessions" / "big.json"), "must not be misplaced under sessions/")
  }

  test("canaryLogsContain finds the marker in canary stand.log/daemon.out only") {
    val home = sandbox()
    os.makeDir.all(home / "logs")
    assert(!UpgradePrecheck.canaryLogsContain(home, "lag-scorecard:"))
    os.write.over(home / "logs" / "stand.log", "INFO boot\nINFO lag-scorecard: degraded=false\n")
    assert(UpgradePrecheck.canaryLogsContain(home, "lag-scorecard:"))
    assert(!UpgradePrecheck.canaryLogsContain(home, "other-marker"))
  }

  // ── 候选包解析 ─────────────────────────────────────────────────────────

  test("resolveCandidate: STAND_JAR override wins, Pointer reads current-version, WinsortFlat picks newest") {
    val root = sandbox()
    val bin = root / "bin"
    val oldV = "2026.12.15-beta.1"
    val newV = "2026.12.16-beta.1"
    os.makeDir.all(bin / "versions" / oldV)
    os.write.over(bin / "current-version", oldV)
    val oldJar = bin / "versions" / oldV / s"stand-assembly-$oldV.jar"
    os.write.over(oldJar, "OLD")
    val overrideJar = root / s"stand-assembly-$newV.jar"
    os.write.over(overrideJar, "NEW")

    val rOverride = UpgradePrecheck
      .resolveCandidate(bin, DetachedApply.Layout.Pointer, Map("STAND_JAR" -> overrideJar.toString))
      .unsafeRunSync()
    assertEquals(rOverride, Right((overrideJar, Some(newV))))

    val rPointer = UpgradePrecheck.resolveCandidate(bin, DetachedApply.Layout.Pointer, Map.empty).unsafeRunSync()
    assertEquals(rPointer, Right((oldJar, Some(oldV))))

    val flat = root / "flat"
    os.makeDir.all(flat)
    os.write.over(flat / "stand-assembly-2026.10.1.jar", "A")
    os.write.over(flat / s"stand-assembly-$oldV.jar", "B")
    os.write.over(flat / s"stand-assembly-$newV.jar", "C")
    os.write.over(flat / "notes.txt", "ignored")
    val rFlat = UpgradePrecheck.resolveCandidate(flat, DetachedApply.Layout.WinsortFlat, Map.empty).unsafeRunSync()
    assertEquals(rFlat, Right((flat / s"stand-assembly-$newV.jar", Some(newV))))

    val emptyDir = root / "empty"
    os.makeDir.all(emptyDir)
    assert(UpgradePrecheck.resolveCandidate(emptyDir, DetachedApply.Layout.Pointer, Map.empty).unsafeRunSync().isLeft)
    assert(
      UpgradePrecheck.resolveCandidate(emptyDir, DetachedApply.Layout.WinsortFlat, Map.empty).unsafeRunSync().isLeft
    )
    // pointer 布局：current-version 在场但 version 目录缺包 ⇒ Left（不猜）
    os.write.over(bin / "current-version", "2026.12.17-beta.1")
    assert(UpgradePrecheck.resolveCandidate(bin, DetachedApply.Layout.Pointer, Map.empty).unsafeRunSync().isLeft)
  }

  test(
    "resolveInstalledCandidate: platform launcher polarity is correct (Windows ⇒ LOCALAPPDATA stand.cmd, POSIX ⇒ home/.stand/bin/stand)"
  ) {
    val root = sandbox()
    val version = "2026.12.16-beta.1"
    val jarName = s"stand-assembly-$version.jar"

    // Windows 安装面：%LOCALAPPDATA%\stand\stand.cmd + 同目录扁平候选包
    val localAppData = root / "LocalAppData"
    val winInstall = localAppData / "stand"
    os.makeDir.all(winInstall)
    os.write.over(winInstall / "stand.cmd", "@echo off\r\n")
    val winJar = winInstall / jarName
    os.write.over(winJar, "WIN")

    // POSIX 安装面：home/.stand/bin/stand + 同目录扁平候选包
    val home = root / "home"
    val posixInstall = home / nebflow.shared.Branding.homeDirName / "bin"
    os.makeDir.all(posixInstall)
    os.write.over(posixInstall / "stand", "#!/bin/sh\n")
    val posixJar = posixInstall / jarName
    os.write.over(posixJar, "POSIX")

    val env = Map("LOCALAPPDATA" -> localAppData.toString)
    // 显式 isWindows 两向都按对应平台解析（取反 bug：Windows 判 false、POSIX 判 true）。
    assertEquals(
      UpgradePrecheck.resolveInstalledCandidate(env, home.toString, isWindows = true).unsafeRunSync(),
      Right((winJar, Some(version)))
    )
    assertEquals(
      UpgradePrecheck.resolveInstalledCandidate(env, home.toString, isWindows = false).unsafeRunSync(),
      Right((posixJar, Some(version)))
    )
    // 默认值必须与宿主平台一致（os.name 含 win ⇒ Windows，不再是 !contains）。
    val hostIsWindows = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")
    val expected = if hostIsWindows then winJar else posixJar
    assertEquals(
      UpgradePrecheck.resolveInstalledCandidate(env, home.toString).unsafeRunSync(),
      Right((expected, Some(version)))
    )
  }

  // ── 失败面（真实 canary 子进程）──────────────────────────────────────────

  test("run: missing/empty candidate rejected before any spawn, FAIL recorded in apply-restart.log") {
    val root = sandbox()
    val dataRoot = root / "data"
    val missing = root / "stand-assembly-2026.12.16-beta.1.jar"
    val r1 = UpgradePrecheck
      .run(UpgradePrecheck.Request(missing, Some("2026.12.16-beta.1"), dataRoot, None, deadlineMs = 5000L))
      .unsafeRunSync()
    assert(r1.isLeft, r1.toString)
    assert(r1.swap.toOption.getOrElse("").contains("not found"), r1.toString)

    val empty = root / "stand-assembly-2026.12.16-beta.1.jar"
    os.write.over(empty, Array.emptyByteArray)
    val r2 = UpgradePrecheck
      .run(UpgradePrecheck.Request(empty, Some("2026.12.16-beta.1"), dataRoot, None, deadlineMs = 5000L))
      .unsafeRunSync()
    assert(r2.isLeft, r2.toString)
    assert(r2.swap.toOption.getOrElse("").contains("empty"), r2.toString)

    val log = os.read(DetachedApply.logPath(dataRoot))
    assert(log.contains("precheck: FAIL"), log)
  }

  test("run: a non-jar candidate exits before healthy ⇒ Left with exit detail, canary cleaned up") {
    val root = sandbox()
    val dataRoot = root / "data"
    val badJar = root / "stand-assembly-2026.12.16-beta.1.jar"
    os.write.over(badJar, "this is not a jar file")
    val res = UpgradePrecheck
      .run(
        UpgradePrecheck.Request(
          badJar,
          Some("2026.12.16-beta.1"),
          dataRoot,
          livePort = None,
          deadlineMs = 30_000L,
          pollMs = 200L,
          killGraceMs = 2000L
        )
      )
      .unsafeRunSync()
    assert(res.isLeft, s"a non-jar candidate must not pass the precheck: $res")
    val msg = res.swap.toOption.getOrElse("")
    assert(msg.contains("exited before becoming healthy"), msg)
    val log = os.read(DetachedApply.logPath(dataRoot))
    assert(log.contains("precheck: FAIL"), log)
    assert(log.contains("precheck: candidate="), log)
  }

  // ── host-smoke：真包隔离 canary ─────────────────────────────────────────

  test("host-smoke: real candidate jar passes isolated canary precheck and is fully cleaned up") {
    val smoke = sys.props.get("stand.host.smoke").contains("1")
    val jar = sys.props
      .get("apply.e2e.jar")
      .map(_.trim)
      .filter(_.nonEmpty)
      .map(p => os.Path(p, os.pwd))
      .filter(os.exists)
    assume(smoke && jar.isDefined, "set -Dstand.host.smoke=1 -Dapply.e2e.jar=<assembly jar> to run the real canary")
    val root = sandbox()
    val dataRoot = root / "data"
    val j = jar.get
    val expected = UpdateStage.versionOfJar(j.last)
    val started = System.currentTimeMillis()
    val res = UpgradePrecheck
      .run(
        UpgradePrecheck.Request(
          j,
          expected,
          dataRoot,
          livePort = Some(61877),
          deadlineMs = 120_000L,
          pollMs = 500L,
          killGraceMs = 5000L
        )
      )
      .unsafeRunSync()
    res match
      case Left(err) => fail(s"real candidate jar failed the isolated canary precheck: $err")
      case Right(r) =>
        assertEquals(r.jarPath, j)
        assert(expected.forall(e => UpgradePrecheck.versionMatches(e, r.version)), s"${r.version} vs $expected")
        assert(!upgradePrecheckForbidden(r.canaryPort), s"canary port ${r.canaryPort} must not be a protected port")
        assert(r.elapsedMs >= 0 && System.currentTimeMillis() - started >= r.elapsedMs)
        // 收尾核验：进程死、端口无监听、隔离 home 已删
        assert(
          !java.lang.ProcessHandle.of(r.canaryPid).map(_.isAlive).orElse(false),
          s"canary pid ${r.canaryPid} still alive"
        )
        assert(!SingleInstanceGuard.connectProbeAccepted(r.canaryPort), s"canary port ${r.canaryPort} still listening")
        assert(!os.exists(r.canaryHome), s"canary home ${r.canaryHome} not removed")
        val log = os.read(DetachedApply.logPath(dataRoot))
        assert(log.contains("precheck: PASS"), log)
  }

  test("host-smoke: real candidate passes data-copy canary with lag key and lag-scorecard log marker") {
    val smoke = sys.props.get("stand.host.smoke").contains("1")
    val jar = sys.props
      .get("apply.e2e.jar")
      .map(_.trim)
      .filter(_.nonEmpty)
      .map(p => os.Path(p, os.pwd))
      .filter(os.exists)
    assume(smoke && jar.isDefined, "set -Dstand.host.smoke=1 -Dapply.e2e.jar=<assembly jar> to run the real canary")
    val root = sandbox()
    val dataRoot = root / "data"
    val dataCopy = root / "data-copy"
    os.makeDir.all(dataCopy / "sessions")
    // synthetic large session file: proves the bounded data copy is copied + booted against
    os.write.over(dataCopy / "sessions" / "big.ui.json", "X" * (2 * 1024 * 1024))
    os.write.over(dataCopy / "sessions" / "small.json", "Y" * 2048)
    val j = jar.get
    val expected = UpdateStage.versionOfJar(j.last)
    val res = UpgradePrecheck
      .run(
        UpgradePrecheck.Request(
          j,
          expected,
          dataRoot,
          livePort = Some(61878),
          deadlineMs = 240_000L,
          pollMs = 500L,
          killGraceMs = 5000L,
          requireHealthKeys = List("lag"),
          requireLogMarker = Some("lag-scorecard:"),
          logMarkerDeadlineMs = 150_000L,
          dataCopy = Some(UpgradePrecheck.DataCopySpec(dataCopy, maxBytes = 16L * 1024 * 1024, maxFiles = 4))
        )
      )
      .unsafeRunSync()
    res match
      case Left(err) => fail(s"real candidate failed the data-copy canary: $err")
      case Right(r) =>
        assertEquals(r.copiedFiles, 2)
        assertEquals(r.copiedBytes, 2L * 1024 * 1024 + 2048L)
        assertEquals(r.logMarker, Some("lag-scorecard:"))
        assert(!java.lang.ProcessHandle.of(r.canaryPid).map(_.isAlive).orElse(false), "canary pid still alive")
        assert(!SingleInstanceGuard.connectProbeAccepted(r.canaryPort), "canary port still listening")
        assert(!os.exists(r.canaryHome), "canary home not removed")
        val log = os.read(DetachedApply.logPath(dataRoot))
        assert(log.contains("precheck: PASS"), log)
        assert(log.contains("dataCopyFiles=2"), log)
  }

  private def upgradePrecheckForbidden(port: Int): Boolean =
    UpgradePrecheck.forbiddenPorts(None).contains(port)
