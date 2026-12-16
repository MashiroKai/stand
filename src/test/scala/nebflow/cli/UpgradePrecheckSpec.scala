package nebflow.cli

import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.hotrestart.InstallPointer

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

  private def upgradePrecheckForbidden(port: Int): Boolean =
    UpgradePrecheck.forbiddenPorts(None).contains(port)
