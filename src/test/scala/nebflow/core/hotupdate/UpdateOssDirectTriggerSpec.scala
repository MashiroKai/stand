package nebflow.core.hotupdate

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.parser.parse
import munit.FunSuite

/**
 * 更新包 OSS 直拉 + 两段式触发报（2026-12-18）：
 *   · 触发报载荷加法字段（action / clientRequestId）与缺席逐字节兼容；
 *   · `action=prepare` 走协调器：读清单 → 下载 → 校 sha256/sizeBytes → 落待装区 READY，
 *     **不装不重启**；`action=confirm` 才是显式第二步（装 + 重启）；
 *   · 200 回执解释（prepare 绝不说「重启中」；ok:false ⇒ Left 且不回落中继）；
 *   · CLI `stand update --device` 默认 action=prepare、`--apply` 才是 confirm。
 */
class UpdateOssDirectTriggerSpec extends FunSuite:

  private val current = "2026.12.1"
  private val latest = "2026.12.20"

  private def manifest(
    version: String = latest,
    sha: Option[String] = Some("a" * 64),
    size: Option[Long] = Some(1024L)
  ): ReleaseManifest =
    ReleaseManifest(
      channel = "beta",
      version = version,
      build = Some("deadbeef"),
      publishedAt = None,
      releaseNotesUrl = None,
      jarUrl = Some(s"https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/stand-assembly-$version.jar"),
      jarSha256 = sha,
      jarSizeBytes = size,
      minCompatibleEngine = None
    )

  private def req(source: UpdateSource = UpdateSource.DeviceList, key: String = "trigger-key"): UpdateRequest =
    UpdateRequest(
      source = source,
      confirm = true,
      channel = UpdateChannel.Beta,
      idempotencyKey = Some(key)
    )

  private final case class Harness(
    coordinator: UpdateCoordinator,
    ready: UpdateReadyStore,
    stageCalls: Ref[IO, Int],
    installCalls: Ref[IO, Int],
    restarts: Ref[IO, Int]
  )

  private def harness(
    dir: os.Path,
    manifestFn: Boolean => IO[Option[ReleaseManifest]] = _ => IO.pure(Some(manifest()))
  ): IO[Harness] =
    for
      stageCalls <- Ref.of[IO, Int](0)
      installCalls <- Ref.of[IO, Int](0)
      restarts <- Ref.of[IO, Int](0)
      ready = new UpdateReadyStore(dir)
      coordinator = new UpdateCoordinator(
        orchestrator = None,
        ready = ready,
        broadcast = _ => IO.unit,
        currentVersion = () => current,
        manifest = manifestFn,
        stage = (_, dest, _) =>
          stageCalls.update(_ + 1) *> IO.blocking {
            os.makeDir.all(dest / os.up)
            os.write.over(dest, Array.fill[Byte](1024)(7))
            Right(RemoteUpdateAction.StagedJar(dest, "a" * 64, 1024L))
          },
        installStaged = (_, _, _) => installCalls.update(_ + 1).as(Right("installed")),
        restart = (_: String, _: Option[String]) =>
          restarts.update(_ + 1).as(UpdateCoordinator.RestartOutcome.HandedOver),
        isMsi = () => false,
        now = () => 1_700_000_000_000L
      )
    yield Harness(coordinator, ready, stageCalls, installCalls, restarts)

  // ===== 触发报词汇与载荷 =====

  test("parseBeta：channel 优先于 beta 布尔，缺省 stable") {
    def hc(s: String) = parse(s).toOption.get.hcursor
    assertEquals(UpdateTrigger.parseBeta(hc("""{"beta":false,"channel":"beta"}""")), true)
    assertEquals(UpdateTrigger.parseBeta(hc("""{"beta":true,"channel":"stable"}""")), false)
    assertEquals(UpdateTrigger.parseBeta(hc("""{"beta":true}""")), true)
    assertEquals(UpdateTrigger.parseBeta(hc("""{}""")), false)
  }

  test("parseAction：trim/lowercase，空串与缺席都是 None") {
    def hc(s: String) = parse(s).toOption.get.hcursor
    assertEquals(UpdateTrigger.parseAction(hc("""{"action":" Prepare "}""")), Some("prepare"))
    assertEquals(UpdateTrigger.parseAction(hc("""{"action":""}""")), None)
    assertEquals(UpdateTrigger.parseAction(hc("""{}""")), None)
  }

  test("p2pPayload：action 缺席时与改前载荷逐字节相同；带 action 时为加法字段") {
    assertEquals(UpdateTrigger.p2pPayload(true, None, None).noSpaces, """{"beta":true}""")
    assertEquals(
      UpdateTrigger.p2pPayload(false, Some("cid-1"), None).noSpaces,
      """{"beta":false,"clientRequestId":"cid-1"}"""
    )
    assertEquals(
      UpdateTrigger.p2pPayload(true, Some("cid-1"), Some("prepare")).noSpaces,
      """{"beta":true,"clientRequestId":"cid-1","action":"prepare"}"""
    )
  }

  // ===== 回执解释 =====

  test("interpretOkResponse：prepare 的 ready / up-to-date 文案不说「重启中」；confirm/缺席保持旧文案") {
    val readyBody = """{"ok":true,"status":"ready","version":"2026.12.20"}"""
    val ready = UpdateTrigger.interpretOkResponse(readyBody, Some("prepare"), "DEV-A")
    assert(ready.isRight)
    assert(ready.toOption.get.contains("staged on DEV-A 2026.12.20"), ready.toString)
    assert(ready.toOption.get.contains("nothing restarted"), ready.toString)
    val uptodate = UpdateTrigger.interpretOkResponse(
      """{"ok":true,"status":"up-to-date","latestVersion":"2026.12.20"}""",
      Some("prepare"),
      "DEV-A"
    )
    assert(uptodate.toOption.get.contains("already up to date"))
    assertEquals(
      UpdateTrigger.interpretOkResponse("""{"ok":true,"status":"installed"}""", Some("confirm"), "DEV-A"),
      Right("Update installed, device is restarting...")
    )
    assertEquals(
      UpdateTrigger.interpretOkResponse("""{"ok":true}""", None, "DEV-A"),
      Right("Update installed, device is restarting...")
    )
  }

  test("interpretOkResponse：ok:false ⇒ Left(设备原因)，不当作成功") {
    val r = UpdateTrigger.interpretOkResponse(
      """{"ok":false,"error":"already-up-to-date: no update"}""",
      Some("prepare"),
      "DEV-A"
    )
    assertEquals(r, Left("already-up-to-date: no update"))
  }

  // ===== action 路由（协调器两段式）=====

  test("action=prepare：落待装区 READY，零安装零重启（绝不自动应用）") {
    val dir = os.temp.dir(prefix = "oss-direct-prepare")
    val program = for
      h <- harness(dir)
      json <- UpdateTrigger.routeAction(Some(h.coordinator), "prepare", req())
      stage <- h.stageCalls.get
      install <- h.installCalls.get
      restarts <- h.restarts.get
      state <- h.ready.read
    yield (json, stage, install, restarts, state)
    val (json, stage, install, restarts, state) = program.unsafeRunSync()
    val hc = json.hcursor
    assertEquals(hc.downField("ok").as[Boolean].toOption, Some(true))
    assertEquals(hc.downField("status").as[String].toOption, Some("ready"))
    assertEquals(hc.downField("action").as[String].toOption, Some("prepare"))
    assertEquals(hc.downField("version").as[String].toOption, Some(latest))
    assertEquals(hc.downField("sha256").as[String].toOption, Some("a" * 64))
    assertEquals(hc.downField("sizeBytes").as[Long].toOption, Some(1024L))
    assertEquals(hc.downField("channel").as[String].toOption, Some("beta"))
    assertEquals(hc.downField("idempotencyKey").as[String].toOption, Some("trigger-key"))
    assertEquals(stage, 1)
    assertEquals(install, 0, "prepare must never install")
    assertEquals(restarts, 0, "prepare must never restart")
    assertEquals(state.map(_.version), Some(latest))
  }

  test("两段式显式第二步：prepare 后再 action=confirm 才安装并交出重启") {
    val dir = os.temp.dir(prefix = "oss-direct-two-phase")
    val program = for
      h <- harness(dir)
      prepared <- UpdateTrigger.routeAction(Some(h.coordinator), "prepare", req())
      beforeInstall <- h.installCalls.get
      beforeRestart <- h.restarts.get
      confirmed <- UpdateTrigger.routeAction(Some(h.coordinator), "confirm", req())
      install <- h.installCalls.get
      restarts <- h.restarts.get
    yield (prepared, beforeInstall, beforeRestart, confirmed, install, restarts)
    val (prepared, beforeInstall, beforeRestart, confirmed, install, restarts) = program.unsafeRunSync()
    assertEquals(prepared.hcursor.downField("status").as[String].toOption, Some("ready"))
    assertEquals(beforeInstall, 0)
    assertEquals(beforeRestart, 0)
    assertEquals(confirmed.hcursor.downField("ok").as[Boolean].toOption, Some(true))
    assertEquals(confirmed.hcursor.downField("status").as[String].toOption, Some("installed"))
    assertEquals(install, 1)
    assertEquals(restarts, 1)
  }

  test("action=prepare 清单不可达 ⇒ ok:false + manifest-unavailable，零安装零重启") {
    val dir = os.temp.dir(prefix = "oss-direct-nomanifest")
    val program = for
      h <- harness(dir, manifestFn = _ => IO.pure(None))
      json <- UpdateTrigger.routeAction(Some(h.coordinator), "prepare", req())
      stage <- h.stageCalls.get
      install <- h.installCalls.get
      restarts <- h.restarts.get
    yield (json, stage, install, restarts)
    val (json, stage, install, restarts) = program.unsafeRunSync()
    assertEquals(json.hcursor.downField("ok").as[Boolean].toOption, Some(false))
    assertEquals(json.hcursor.downField("reason").as[String].toOption, Some("manifest-unavailable"))
    assert(
      json.hcursor.downField("error").as[String].toOption.getOrElse("").startsWith("manifest-unavailable:"),
      json.noSpaces
    )
    assertEquals(stage, 0)
    assertEquals(install, 0)
    assertEquals(restarts, 0)
  }

  test("action=confirm 无已暂存包 ⇒ refused no-prepared-update，零安装零重启") {
    val dir = os.temp.dir(prefix = "oss-direct-noprepared")
    val program = for
      h <- harness(dir)
      json <- UpdateTrigger.routeAction(Some(h.coordinator), "confirm", req())
      install <- h.installCalls.get
      restarts <- h.restarts.get
    yield (json, install, restarts)
    val (json, install, restarts) = program.unsafeRunSync()
    assertEquals(json.hcursor.downField("ok").as[Boolean].toOption, Some(false))
    assertEquals(json.hcursor.downField("reason").as[String].toOption, Some("no-prepared-update"))
    assertEquals(install, 0)
    assertEquals(restarts, 0)
  }

  test("未知 action / 未装配协调器 ⇒ 显式失败（不回退旧编排器自动装）") {
    val dir = os.temp.dir(prefix = "oss-direct-refuse")
    val program = for
      h <- harness(dir)
      unknown <- UpdateTrigger.routeAction(Some(h.coordinator), "explode", req())
      unavailable <- UpdateTrigger.routeAction(None, "prepare", req())
      install <- h.installCalls.get
      restarts <- h.restarts.get
    yield (unknown, unavailable, install, restarts)
    val (unknown, unavailable, install, restarts) = program.unsafeRunSync()
    assertEquals(unknown.hcursor.downField("ok").as[Boolean].toOption, Some(false))
    assert(unknown.hcursor.downField("error").as[String].toOption.exists(_.contains("Unknown update action")))
    assertEquals(unavailable.hcursor.downField("ok").as[Boolean].toOption, Some(false))
    assert(
      unavailable.hcursor.downField("error").as[String].toOption.exists(_.contains("coordinator is unavailable"))
    )
    assertEquals(install, 0)
    assertEquals(restarts, 0)
  }
