package nebflow.core.hotupdate

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import io.circe.Json
import munit.FunSuite

/**
 * B1 统一更新协调器（作者令 2026-12-14 20:29「先下载安装包，下载好了，弹窗等用户确认」）。
 *
 * 覆盖面（每条对应协调器头部的闸/两段式语义）：
 *   · 无更新闸（序比较，不是字符串不等）；
 *   · 排他闸（已有安装在途 ⇒ update-in-flight，不排队）；
 *   · 幂等复用（同版本已就位 ⇒ 不再下载）；
 *   · 取件/校验失败**不留包**；
 *   · confirm 没有包 ⇒ 同步拒绝；
 *   · confirm 走已就位件（install 收到的是待装区那份，不重下）；
 *   · 装失败 ⇒ 包保留、旧实例继续服务；
 *   · 重启接缝被拒 ⇒ 包已装、回执 restarted=false；
 *   · later / pendingNotice（下次启动提示一次）；
 *   · 进度帧含 READY 的三个 additive 键（readyVersion / readyAt / readyLater）。
 */
class UpdateCoordinatorSpec extends FunSuite:

  private val current = "2026.12.1"
  private val latest = "2026.12.2"

  private def manifest(
    version: String = latest,
    sha: Option[String] = Some("a" * 64),
    size: Option[Long] = Some(1024L),
    minEngine: Option[String] = None
  ): ReleaseManifest =
    ReleaseManifest(
      channel = "stable",
      version = version,
      build = Some("deadbeef"),
      publishedAt = None,
      releaseNotesUrl = None,
      jarUrl = Some(s"https://example.invalid/stand-assembly-$version.jar"),
      jarSha256 = sha,
      jarSizeBytes = size,
      minCompatibleEngine = minEngine
    )

  private def req(key: String = "spec-key"): UpdateRequest =
    UpdateRequest(
      source = UpdateSource.Settings,
      confirm = true,
      channel = UpdateChannel.Stable,
      idempotencyKey = Some(key)
    )

  private final case class Harness(
    coordinator: UpdateCoordinator,
    ready: UpdateReadyStore,
    frames: Ref[IO, Vector[Json]],
    stageCalls: Ref[IO, Int],
    installCalls: Ref[IO, Vector[RemoteUpdateAction.StagedJar]],
    restarts: Ref[IO, Int]
  )

  private def harness(
    dir: os.Path,
    manifestFn: Boolean => IO[Option[ReleaseManifest]] = _ => IO.pure(Some(manifest())),
    stageFn: Option[(Boolean, os.Path, UpdateProgressDetail => IO[Unit]) => IO[
      Either[RemoteUpdateAction.StageFailure, RemoteUpdateAction.StagedJar]
    ]] = None,
    installFn: Option[
      (Boolean, RemoteUpdateAction.StagedJar, UpdateProgressDetail => IO[Unit]) => IO[Either[String, String]]
    ] = None,
    restartFn: () => IO[UpdateCoordinator.RestartOutcome] = () => IO.pure(UpdateCoordinator.RestartOutcome.HandedOver),
    orchestrator: Option[UpdateOrchestrator] = None,
    isAppForm: () => Boolean = () => false
  ): IO[Harness] =
    for
      frames <- Ref.of[IO, Vector[Json]](Vector.empty)
      stageCalls <- Ref.of[IO, Int](0)
      installCalls <- Ref.of[IO, Vector[RemoteUpdateAction.StagedJar]](Vector.empty)
      restarts <- Ref.of[IO, Int](0)
      ready = new UpdateReadyStore(dir)
      stage = stageFn.getOrElse { (_, dest, _) =>
        stageCalls.update(_ + 1) *> IO.blocking {
          os.makeDir.all(dest / os.up)
          os.write.over(dest, Array.fill[Byte](1024)(7))
          Right(RemoteUpdateAction.StagedJar(dest, "a" * 64, 1024L))
        }
      }
      install = installFn.getOrElse { (_, staged, _) =>
        installCalls.update(_ :+ staged).as(Right("installed"))
      }
      coordinator = new UpdateCoordinator(
        orchestrator = orchestrator,
        ready = ready,
        broadcast = _ => IO.unit,
        currentVersion = () => current,
        manifest = manifestFn,
        stage = stage,
        installStaged = install,
        restart = (_: String, _: Option[String]) => restarts.update(_ + 1) *> restartFn(),
        isMsi = () => false,
        isAppForm = isAppForm,
        now = () => 1_700_000_000_000L
      )
    yield Harness(coordinator, ready, frames, stageCalls, installCalls, restarts)

  // ===== 准备相位 =====

  test("无更新闸：通道最新版不比在役版本新 ⇒ UpToDate，不下载、不留状态") {
    val dir = os.temp.dir(prefix = "b1-uptodate")
    val program = for
      h <- harness(dir, manifestFn = _ => IO.pure(Some(manifest(version = current))))
      out <- h.coordinator.prepare(req())
      staged <- h.stageCalls.get
      state <- h.ready.read
    yield (out, staged, state)
    val (out, staged, state) = program.unsafeRunSync()
    assert(out.isInstanceOf[UpdateCoordinator.PrepareOutcome.UpToDate], s"got $out")
    assertEquals(staged, 0)
    assertEquals(state, None)
  }

  test("无更新闸用序比较：通道比在役**旧**也判 UpToDate（绝不把回退当更新）") {
    val dir = os.temp.dir(prefix = "b1-rollback")
    val program = for
      h <- harness(dir, manifestFn = _ => IO.pure(Some(manifest(version = "2026.11.9"))))
      out <- h.coordinator.prepare(req())
    yield out
    assert(program.unsafeRunSync().isInstanceOf[UpdateCoordinator.PrepareOutcome.UpToDate])
  }

  test("应用安装形态（D-2）：prepare 直接拒做 AppInstallUnsupported，不取清单、不下载、不留状态") {
    val dir = os.temp.dir(prefix = "b1-appform")
    val program = for
      h <- harness(dir, isAppForm = () => true)
      out <- h.coordinator.prepare(req())
      staged <- h.stageCalls.get
      state <- h.ready.read
    yield (out, staged, state)
    val (out, staged, state) = program.unsafeRunSync()
    out match
      case UpdateCoordinator.PrepareOutcome.Failed(reason, _) =>
        assertEquals(reason, UpdateReason.AppInstallUnsupported)
      case other => fail(s"expected Failed, got $other")
    assertEquals(staged, 0)
    assertEquals(state, None)
  }

  test("准备成功：下载到安装目录 + 落 state + 末帧 phase=ready 且带三个 additive 键") {
    val dir = os.temp.dir(prefix = "b1-prepare")
    val program = for
      h <- harness(dir)
      framesRef <- Ref.of[IO, Vector[Json]](Vector.empty)
      out <- h.coordinator.prepare(req(), onProgress = f => framesRef.update(_ :+ f))
      frames <- framesRef.get
      state <- h.ready.read
    yield (out, frames, state)
    val (out, frames, state) = program.unsafeRunSync()
    out match
      case UpdateCoordinator.PrepareOutcome.Ready(p) =>
        assertEquals(p.version, latest)
        assertEquals(p.channel, "stable")
        assertEquals(p.source, "settings")
        assert(os.exists(os.Path(p.jarPath)), s"package missing: ${p.jarPath}")
      case other => fail(s"expected Ready, got $other")
    assertEquals(state.map(_.version), Some(latest))
    val last = frames.last.hcursor
    assertEquals(last.downField("phase").as[String].toOption, Some("ready"))
    assertEquals(last.downField("state").as[String].toOption, Some("ready"))
    assertEquals(last.downField("step").as[String].toOption, Some("staging"))
    assertEquals(last.downField("percent").as[Double].toOption, Some(100.0))
    assertEquals(last.downField("readyVersion").as[String].toOption, Some(latest))
    assertEquals(last.downField("readyAt").as[Long].toOption, Some(1_700_000_000_000L))
    assertEquals(last.downField("readyLater").as[Boolean].toOption, Some(false))
    // 准备腿的帧里也要有契约给官网直接读的进度字段（step/percent/bytes/speed 已在流动）
    assert(frames.exists(_.hcursor.downField("totalBytes").as[Long].toOption.contains(1024L)))
  }

  test("校验失败：返回 ArtifactVerifyFailed，且待装区**不留包、不留状态**") {
    val dir = os.temp.dir(prefix = "b1-verify")
    val boom: (Boolean, os.Path, UpdateProgressDetail => IO[Unit]) => IO[
      Either[RemoteUpdateAction.StageFailure, RemoteUpdateAction.StagedJar]
    ] = (_, _, _) =>
      IO.pure(Left(RemoteUpdateAction.StageFailure(RemoteUpdateAction.StageFailureKind.Sha256Mismatch, "sha mismatch")))
    val program = for
      h <- harness(dir, stageFn = Some(boom))
      out <- h.coordinator.prepare(req())
      state <- h.ready.read
      onDisk <- IO.blocking(os.list(dir))
    yield (out, state, onDisk)
    val (out, state, onDisk) = program.unsafeRunSync()
    out match
      case UpdateCoordinator.PrepareOutcome.Failed(reason, _) =>
        assertEquals(reason, UpdateReason.ArtifactVerifyFailed)
      case other => fail(s"expected Failed, got $other")
    assertEquals(state, None)
    assert(!onDisk.exists(_.last.startsWith("stand-assembly-")), s"left a package behind: $onDisk")
  }

  test("幂等复用：同版本已就位 ⇒ 直接 Ready，不调用取件") {
    val dir = os.temp.dir(prefix = "b1-reuse")
    val jar = dir / nebflow.core.hotrestart.InstallPointer.jarName(latest)
    val program = for
      h <- harness(dir, stageFn = Some((_, _, _) => IO.raiseError(new AssertionError("stage must not be called"))))
      _ <- IO.blocking(os.write.over(jar, Array.fill[Byte](1024)(1)))
      _ <- h.ready.write(
        PreparedUpdate(latest, "stable", jar.toString, "a" * 64, 1024L, 1_600_000_000_000L, later = false, "cli")
      )
      out <- h.coordinator.prepare(req())
    yield out
    program.unsafeRunSync() match
      case UpdateCoordinator.PrepareOutcome.Ready(p) => assertEquals(p.version, latest)
      case other => fail(s"expected Ready, got $other")
  }

  test("排他闸：已有一次更新在途 ⇒ update-in-flight，不下载") {
    val dir = os.temp.dir(prefix = "b1-inflight")
    // 把在途那一次的检查腿**悬住**（latestVersion 等一个永不完成的 Deferred）：
    // 相位稳定停在 checking ⇒ 排他闸的判定是确定的，不靠抢时序。
    // （早先版本让编排器自然跑到 freezing 再 abort：整套测试满载时相位一闪而过，
    //  轮询可能只看到已 Aborted ⇒ 偶发「never became busy」。）
    val hold = cats.effect.Deferred.unsafe[IO, Unit]
    val orch = new UpdateOrchestrator(
      hotRestart = None,
      broadcast = _ => IO.unit,
      currentVersion = () => current,
      latestVersion = () => hold.get.as(Some(latest)),
      install = _ => IO.pure(Right("held"))
    )
    val program = for
      h <- harness(dir, orchestrator = Some(orch))
      _ <- orch.request(req("in-flight"))
      _ <- waitBusy(orch)
      out <- h.coordinator.prepare(req("second"))
      staged <- h.stageCalls.get
      _ <- hold.complete(()).void // 放行在途腿（它随后按 hotRestart=None 自行收口）
    yield (out, staged)
    val (out, staged) = program.unsafeRunSync()
    out match
      case UpdateCoordinator.PrepareOutcome.Failed(reason, _) => assertEquals(reason, UpdateReason.UpdateInFlight)
      case other => fail(s"expected Failed(UpdateInFlight), got $other")
    assertEquals(staged, 0)
  }

  // ===== 确认相位 =====

  test("confirm 没有包 ⇒ 同步 Refused(NoPreparedUpdate)，不装、不重启") {
    val dir = os.temp.dir(prefix = "b1-confirm-empty")
    val program = for
      h <- harness(dir)
      out <- h.coordinator.confirm(req())
      installs <- h.installCalls.get
      restarts <- h.restarts.get
    yield (out, installs, restarts)
    val (out, installs, restarts) = program.unsafeRunSync()
    out match
      case UpdateCoordinator.ConfirmOutcome.Refused(reason, _) => assertEquals(reason, UpdateReason.NoPreparedUpdate)
      case other => fail(s"expected Refused, got $other")
    assertEquals(installs, Vector.empty)
    assertEquals(restarts, 0)
  }

  test("confirm 走已就位件：install 收到待装区那份，不重下；成功后清状态并交出重启") {
    val dir = os.temp.dir(prefix = "b1-confirm-ok")
    val jar = dir / nebflow.core.hotrestart.InstallPointer.jarName(latest)
    val program = for
      h <- harness(dir, stageFn = Some((_, _, _) => IO.raiseError(new AssertionError("stage must not be called"))))
      _ <- IO.blocking(os.write.over(jar, Array.fill[Byte](1024)(2)))
      _ <- h.ready.write(
        PreparedUpdate(latest, "stable", jar.toString, "a" * 64, 1024L, 1_600_000_000_000L, later = true, "settings")
      )
      out <- h.coordinator.confirm(req())
      installs <- h.installCalls.get
      restarts <- h.restarts.get
      state <- h.ready.read
    yield (out, installs, restarts, state)
    val (out, installs, restarts, state) = program.unsafeRunSync()
    assertEquals(out, UpdateCoordinator.ConfirmOutcome.Installed)
    assertEquals(installs.map(_.sha256), Vector("a" * 64))
    assertEquals(restarts, 1)
    assertEquals(state, None) // 包已进在役布局 ⇒ 待装区状态作废
  }

  test("装失败 ⇒ InstallFailed，待装区**保留**（可重试），不触发重启") {
    val dir = os.temp.dir(prefix = "b1-confirm-fail")
    val jar = dir / nebflow.core.hotrestart.InstallPointer.jarName(latest)
    val program = for
      h <- harness(
        dir,
        installFn = Some((_, _, _) => IO.pure(Left("script exited 1")))
      )
      _ <- IO.blocking(os.write.over(jar, Array.fill[Byte](1024)(3)))
      _ <- h.ready.write(
        PreparedUpdate(latest, "stable", jar.toString, "a" * 64, 1024L, 1_600_000_000_000L, later = false, "settings")
      )
      out <- h.coordinator.confirm(req())
      restarts <- h.restarts.get
      state <- h.ready.read
    yield (out, restarts, state)
    val (out, restarts, state) = program.unsafeRunSync()
    assert(out.isInstanceOf[UpdateCoordinator.ConfirmOutcome.InstallFailed], s"got $out")
    assertEquals(restarts, 0)
    assertEquals(state.map(_.version), Some(latest))
  }

  test("重启接缝被拒 ⇒ RestartNotTriggered，回执带出拒因（包已装、稍后重启即可）") {
    val dir = os.temp.dir(prefix = "b1-confirm-restart")
    val jar = dir / nebflow.core.hotrestart.InstallPointer.jarName(latest)
    val program = for
      h <- harness(
        dir,
        restartFn = () => IO.pure(UpdateCoordinator.RestartOutcome.Refused("busy", "background task cannot be adopted"))
      )
      _ <- IO.blocking(os.write.over(jar, Array.fill[Byte](1024)(4)))
      _ <- h.ready.write(
        PreparedUpdate(latest, "stable", jar.toString, "a" * 64, 1024L, 1_600_000_000_000L, later = false, "settings")
      )
      framesRef <- Ref.of[IO, Vector[Json]](Vector.empty)
      out <- h.coordinator.confirm(req(), onProgress = f => framesRef.update(_ :+ f))
      frames <- framesRef.get
    yield (out, frames)
    val (out, frames) = program.unsafeRunSync()
    out match
      case UpdateCoordinator.ConfirmOutcome.RestartNotTriggered(kind, detail) =>
        assertEquals(kind, "busy")
        assert(detail.contains("cannot be adopted"))
      case other => fail(s"expected RestartNotTriggered, got $other")
    val last = frames.last.hcursor
    assertEquals(last.downField("phase").as[String].toOption, Some("aborted"))
    assertEquals(last.downField("reason").as[String].toOption, Some("restart-refused"))
    assertEquals(last.downField("failedStep").as[String].toOption, Some("restarting"))
  }

  // ===== 稍后 / 提示 =====

  test("later：只有点过稍后才有 pendingNotice（读面同源、跨进程可读）") {
    val dir = os.temp.dir(prefix = "b1-later")
    val jar = dir / nebflow.core.hotrestart.InstallPointer.jarName(latest)
    val program = for
      h <- harness(dir)
      _ <- IO.blocking(os.write.over(jar, Array.fill[Byte](1024)(5)))
      _ <- h.ready.write(
        PreparedUpdate(latest, "stable", jar.toString, "a" * 64, 1024L, 1_600_000_000_000L, later = false, "cli")
      )
      before <- h.coordinator.pendingNotice
      _ <- h.coordinator.later()
      after <- h.coordinator.pendingNotice
      freshStore <- IO.pure(new UpdateReadyStore(dir))
    yield (before, after, freshStore)
    val (before, after, freshStore) = program.unsafeRunSync()
    assertEquals(before, None)
    assertEquals(after.map(_.version), Some(latest))
    assert(after.exists(_.later))
    // 新实例（模拟重启后）读同一磁盘状态 ⇒ 提示不丢
    assertEquals(freshStore.read.unsafeRunSync().map(_.later), Some(true))
  }

  test("later：翻标记并广播一帧 ready 状态帧（readyVersion/readyAt 原样，readyLater=true）") {
    val dir = os.temp.dir(prefix = "b1-later-frame")
    val jar = dir / nebflow.core.hotrestart.InstallPointer.jarName(latest)
    val program = for
      h <- harness(dir)
      _ <- IO.blocking(os.write.over(jar, Array.fill[Byte](1024)(6)))
      _ <- h.ready.write(
        PreparedUpdate(latest, "stable", jar.toString, "a" * 64, 1024L, 1_600_000_000_000L, later = false, "cli")
      )
      framesRef <- Ref.of[IO, Vector[Json]](Vector.empty)
      out <- h.coordinator.later(onProgress = f => framesRef.update(_ :+ f))
      frames <- framesRef.get
    yield (out, frames)
    val (out, frames) = program.unsafeRunSync()
    assertEquals(out.map(_.later), Some(true))
    assertEquals(frames.size, 1)
    val c = frames.head.hcursor
    assertEquals(c.downField("phase").as[String].toOption, Some("ready"))
    assertEquals(c.downField("state").as[String].toOption, Some("ready"))
    assertEquals(c.downField("step").as[String].toOption, Some("staging"))
    assertEquals(c.downField("readyVersion").as[String].toOption, Some(latest))
    assertEquals(c.downField("readyAt").as[Long].toOption, Some(1_600_000_000_000L))
    assertEquals(c.downField("readyLater").as[Boolean].toOption, Some(true))
  }

  // ===== 失败类别 → 原因（单点映射）=====

  test("StageFailureKind 六值全部映射到冻结原因字面（无兜底遗漏）") {
    val mapping = RemoteUpdateAction.StageFailureKind.values.map(k => k -> UpdateCoordinator.reasonOf(k)).toMap
    assertEquals(mapping.size, 6)
    assertEquals(mapping(RemoteUpdateAction.StageFailureKind.ManifestUnavailable), UpdateReason.ManifestUnavailable)
    assertEquals(mapping(RemoteUpdateAction.StageFailureKind.ManifestIncomplete), UpdateReason.ManifestIncomplete)
    assertEquals(mapping(RemoteUpdateAction.StageFailureKind.MinEngineTooLow), UpdateReason.MinEngineTooLow)
    assertEquals(mapping(RemoteUpdateAction.StageFailureKind.DownloadFailed), UpdateReason.ArtifactDownloadFailed)
    assertEquals(mapping(RemoteUpdateAction.StageFailureKind.SizeMismatch), UpdateReason.ArtifactVerifyFailed)
    assertEquals(mapping(RemoteUpdateAction.StageFailureKind.Sha256Mismatch), UpdateReason.ArtifactVerifyFailed)
  }

  private def waitBusy(orch: UpdateOrchestrator, attempts: Int = 200): IO[Unit] =
    orch.status.flatMap {
      case Some(a)
          if a.phase != UpdatePhase.Idle && a.phase != UpdatePhase.Completed && a.phase != UpdatePhase.Aborted =>
        IO.unit
      case _ if attempts <= 0 => IO.raiseError(new AssertionError("orchestrator never became busy"))
      case _ => IO.sleep(scala.concurrent.duration.DurationInt(10).millis) *> waitBusy(orch, attempts - 1)
    }
