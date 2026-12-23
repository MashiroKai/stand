package nebflow.core.hotupdate

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import nebflow.shared.NebflowLogger

/**
 * 统一更新协调器（B1，作者令 2026-12-14 20:29「先下载安装包，下载好了，弹窗等用户确认」）。
 *
 * ## 它是什么
 *
 * 三条入口（控制台设置页 / 命令行 `stand update` / 官网设备卡）**共用的一段实现**：
 * 读清单、下载、校验、落待装区、停在 READY、确认后安装 + 交出重启。三端自己只负责
 * 「怎么发起、怎么显示」——**任何一端都不允许再出现第二套下载/校验/装包逻辑**。
 *
 * ## 两段式（本批的全部新增语义）
 *
 * ```
 * prepare(req)  检查 → 下载 → 校验 → 落盘 READY（停在等你确认，可跨进程存活）
 * confirm(req)  READY → 装（已就位件，不重复下载）→ 交出重启（单一接缝）
 * later()       保留包，只翻「稍后」标记（下次启动提示一次）
 * state()       现读 READY 状态（三端同一个快照结构）
 * ```
 *
 * ## 重启腿：一个接缝，不预做机制
 *
 * 作者 2026-12-14 22:06 改了重启模型（「不等待任务结束，在工具执行边界停住，重启之后
 * 优雅地不中断续跑」），机制本体另立调研+实现批。因此本件**不留等待模型**：
 *   · 唯一重启调用点 = `restart: RestartSeam`（[[UpdateCoordinator.RestartSeam]]）；
 *   · 回执类型 = [[UpdateCoordinator.RestartOutcome]]（已交出 / 被拒 / 未装配）；
 *   · 默认实现 = **统一门**（`GracefulRestart.request(hr, Intent.Update(…), outcome)`，
 *     #5856 第一批 2026-12-22：接缝从 `HotRestart` 窄入口改道统一门——窄入口
 *     `parkWindowMs=None` 无 park 相位，换包重启会把在跑 delegate 回合硬杀在半途；
 *     统一门带 park 窗口，delegate 在工具边界让出后才切换，与 `UpdateOrchestrator`
 *     的重启腿同型，回执读数（parked/unparked）进日志）。
 * 接缝回执形状（`RestartOutcome` 三态）不变，本件其余代码零改动。
 *
 * ## 闸（后端，不再依赖前端自觉）
 *
 *   · 无更新闸：通道最新版**不比在役版本更新**（序比较）⇒ `UpToDate`，不下载、不装；
 *   · msi 形态：应用内更新会把它变成 jar 布局 ⇒ 拒做（`MsiInstallUnsupported`）；
 *   · 桌面应用形态（自带引擎）：脚本式更新会换掉壳托管的引擎包 ⇒ 拒做
 *     （`AppInstallUnsupported`，更新走壳内托盘入口；D-2，2026-12-23）；
 *   · 排他：已有一次安装/重启在途 ⇒ `UpdateInFlight`（更新排他、无队列）；
 *   · 幂等：同版本已就位 ⇒ 直接回 READY，不重复下载。
 */
class UpdateCoordinator(
  /** 编排器（只用于读「有没有一次更新正在装/重启」这一个事实，不重跑它的链）。 */
  orchestrator: Option[UpdateOrchestrator],
  /** 待装区状态库（磁盘唯一事实源）。 */
  ready: UpdateReadyStore,
  /** 统一进度帧广播（既有构造点 = `wsHub.broadcast`）。 */
  broadcast: Json => IO[Unit],
  /** 在役版本（唯一来源 `nebflow.Version.string`）。 */
  currentVersion: () => String = () => nebflow.Version.string,
  /** 读清单（唯一实现 = [[VersionCheck.fetchManifest]]；注入面仅供验证）。 */
  manifest: Boolean => IO[Option[ReleaseManifest]] = beta => VersionCheck.fetchManifest(beta),
  /** 取件+校验（唯一实现 = [[RemoteUpdateAction.stageArtifactTo]]）。 */
  stage: (Boolean, os.Path, UpdateProgressDetail => IO[Unit]) => IO[
    Either[RemoteUpdateAction.StageFailure, RemoteUpdateAction.StagedJar]
  ] = (beta, dest, onProgress) => RemoteUpdateAction.stageArtifactTo(beta, dest, onProgress),
  /** 装已就位件（唯一实现 = [[RemoteUpdateAction.installStaged]]）。 */
  installStaged: (Boolean, RemoteUpdateAction.StagedJar, UpdateProgressDetail => IO[Unit]) => IO[
    Either[String, String]
  ] = (beta, staged, onProgress) => RemoteUpdateAction.installStaged(beta, staged, onProgress),
  /** 重启接缝（见类头；默认 = 未装配，由装配点注入现有重启入口）。 */
  restart: UpdateCoordinator.RestartSeam = UpdateCoordinator.RestartSeam.Unavailable,
  /** msi 形态判定（既有 `InstallLayout.isMsiInstall`）。 */
  isMsi: () => Boolean = () => nebflow.core.InstallLayout.isMsiInstall,
  /** 桌面应用（自带引擎）形态判定（既有 `InstallLayout.isDesktopAppInstall`，D-2）。 */
  isAppForm: () => Boolean = () => nebflow.core.InstallLayout.isDesktopAppInstall,
  now: () => Long = () => System.currentTimeMillis()
):

  private val logger = NebflowLogger.forName("stand.hotupdate")

  // ===== 读面（三端同一个快照）=====

  /** 现读待装区状态（None = 没有已下载待确认的包）。 */
  def state: IO[Option[PreparedUpdate]] = ready.read

  /**
   * 「下次启动该提示一次」的那份状态：**只有用户点过「稍后」才返回**。
   * 三端据此在启动后给一行提示（控制台设置卡 / 命令行 `stand start` 后一行），
   * 不弹窗、不打断。
   */
  def pendingNotice: IO[Option[PreparedUpdate]] = ready.read.map(_.filter(_.later))

  // ===== 准备相位 =====

  /**
   * 检查 + 下载 + 校验 + 落待装区。返回 [[UpdateCoordinator.PrepareOutcome]]：
   *   · `Ready`     —— 已就位（可能复用同版本已就位的件，不重复下载）；
   *   · `UpToDate`  —— 通道没有更新的版本（不下载、不装、不留状态）；
   *   · `Failed`    —— 取件/校验/闸拒绝，原因按 [[UpdateReason]] 冻结字面回报。
   *
   * 进度帧：`checking` → `preparing`(downloading 明细) → `ready`；字节/百分比/速率字段
   * 与安装相位同形（[[UpdateFrames]] 单一构造点）。
   */
  def prepare(
    req: UpdateRequest,
    onProgress: Json => IO[Unit] = _ => IO.unit
  ): IO[UpdateCoordinator.PrepareOutcome] =
    val startedAt = now()
    val ctx = UpdateFrames.Context(req.source, req.effectiveKey, req.channel, startedAt)
    var stepStart = startedAt

    def emit(
      phase: UpdatePhase,
      step: UpdateStep,
      detail: String,
      latest: Option[String],
      percent: Option[Double] = None,
      downloaded: Option[Long] = None,
      total: Option[Long] = None,
      speed: Option[Long] = None,
      reason: Option[UpdateReason] = None,
      failedStep: Option[UpdateStep] = None,
      error: Option[String] = None,
      readyInfo: Option[UpdateFrames.ReadyInfo] = None
    ): IO[Unit] =
      val nowMs = now()
      if step != UpdateStep.Done && step != UpdateStep.Failed then stepStart = nowMs
      val sub = UpdateProgressDetail(
        step = step,
        stepIndex = step.defaultIndex,
        totalSteps = 6,
        downloadedBytes = downloaded,
        totalBytes = total,
        percent = percent.map(p => math.round(p * 10.0) / 10.0),
        speedBps = speed,
        detail = detail,
        failedStep = failedStep,
        error = error
      )
      val frame = UpdateFrames.frame(
        ctx = ctx,
        phase = phase,
        detail = detail,
        latest = latest,
        currentVersion = currentVersion(),
        progress = percent.map(p => math.max(0.0, math.min(1.0, p / 100.0))),
        reason = reason,
        sub = sub,
        stepStartMs = stepStart,
        nowMs = nowMs,
        ready = readyInfo
      )
      logger.info(s"[hotupdate] prepare phase=${phase.wire} step=${step.wire} key=${ctx.idempotencyKey}: $detail") *>
        onProgress(frame).handleErrorWith(e =>
          logger.warn(s"[hotupdate] prepare observer failed (ignored): ${msg(e)}")
        ) *>
        broadcast(frame)

    val em = new UpdateCoordinator.Emit(emit)

    def fail(
      reason: UpdateReason,
      step: UpdateStep,
      detail: String,
      latest: Option[String]
    ): IO[UpdateCoordinator.PrepareOutcome] =
      emit(
        UpdatePhase.Aborted,
        step,
        s"prepare failed [${reason.wire}]: $detail",
        latest,
        reason = Some(reason),
        failedStep = Some(step),
        error = Some(detail)
      ).as(UpdateCoordinator.PrepareOutcome.Failed(reason, detail))

    emit(
      UpdatePhase.Checking,
      UpdateStep.Checking,
      s"checking the ${req.channel.wire} release manifest (current version ${currentVersion()})",
      None
    ) *>
      (if isMsi() then
         fail(
           UpdateReason.MsiInstallUnsupported,
           UpdateStep.Checking,
           "this copy was installed with the Windows msi; an in-app update would turn it into a plain-jar layout — download the msi from the download page instead",
           None
         )
       else if isAppForm() then
         fail(
           UpdateReason.AppInstallUnsupported,
           UpdateStep.Checking,
           "this copy was installed by the Stand desktop app; an in-app update would replace the app-managed engine package with a script layout the shell does not manage — update from inside the desktop app (tray menu) instead",
           None
         )
       else
         activeInFlight.flatMap {
           case true =>
             fail(
               UpdateReason.UpdateInFlight,
               UpdateStep.Checking,
               "another update is already installing or restarting on this instance — updates are exclusive and never queue; wait for it to finish",
               None
             )
           case false =>
             manifest(req.channel == UpdateChannel.Beta).flatMap {
               case None =>
                 fail(
                   UpdateReason.ManifestUnavailable,
                   UpdateStep.Checking,
                   s"the ${req.channel.wire} release manifest is unreachable (network / timeout / schema not recognized)",
                   None
                 )
               case Some(m) =>
                 val current = currentVersion()
                 val latest = Some(m.version.stripPrefix("v"))
                 if VersionCheck.compareVersions(m.version.stripPrefix("v"), current) <= 0 then
                   // 无更新闸（序比较）：相等或通道更旧都不装——绝不把「回退」当更新
                   emit(
                     UpdatePhase.Completed,
                     UpdateStep.Done,
                     s"no update: the ${req.channel.wire} channel is at ${m.version.stripPrefix("v")}, the installed version is $current",
                     latest,
                     percent = Some(100.0),
                     downloaded = Some(0L),
                     total = Some(0L),
                     reason = Some(UpdateReason.AlreadyUpToDate)
                   ).as(UpdateCoordinator.PrepareOutcome.UpToDate(current, latest))
                 else
                   m.minCompatibleEngine match
                     case Some(minimum) if VersionCheck.compareVersions(current, minimum.stripPrefix("v")) < 0 =>
                       fail(
                         UpdateReason.MinEngineTooLow,
                         UpdateStep.Checking,
                         s"current version $current is below minCompatibleEngine ${minimum.stripPrefix("v")} — a manual cross-version update is required first",
                         latest
                       )
                     case _ =>
                       (m.jarUrl, m.jarSha256, m.jarSizeBytes) match
                         case (Some(_), Some(sha), Some(size)) =>
                           downloadAndStage(ctx, req, m, sha, size, latest, em, fail)
                         case _ =>
                           fail(
                             UpdateReason.ManifestIncomplete,
                             UpdateStep.Checking,
                             s"manifest ${m.version} is reachable but artifacts.jar integrity fields (url/sha256/sizeBytes) are missing — refusing to download an unverifiable package",
                             latest
                           )
             }
         })

  /** 排他闸：一次安装/重启在途时，不许再准备（更新排他、无队列）。 */
  private def activeInFlight: IO[Boolean] =
    orchestrator.flatTraverse(_.status).map(_.exists(a => a.phase != UpdatePhase.Idle))

  private def downloadAndStage(
    ctx: UpdateFrames.Context,
    req: UpdateRequest,
    m: ReleaseManifest,
    sha: String,
    size: Long,
    latest: Option[String],
    emit: UpdateCoordinator.Emit,
    fail: (UpdateReason, UpdateStep, String, Option[String]) => IO[UpdateCoordinator.PrepareOutcome]
  ): IO[UpdateCoordinator.PrepareOutcome] =
    val version = m.version.stripPrefix("v")
    val dest = ready.destinationFor(version)

    // 幂等：同版本已就位且文件仍在 ⇒ 不重复下载，直接 READY
    ready.read.flatMap {
      case Some(p) if p.version == version =>
        ready.stagedJar(p).flatMap {
          case Some(staged) =>
            emit(
              UpdatePhase.Ready,
              UpdateStep.Staging,
              s"package for $version is already downloaded and verified — waiting for the user to confirm the restart",
              latest,
              Some(100.0),
              Some(staged.sizeBytes),
              Some(staged.sizeBytes),
              None,
              None,
              None,
              None,
              Some(UpdateFrames.ReadyInfo(p.version, p.downloadedAt, p.later))
            ).as(UpdateCoordinator.PrepareOutcome.Ready(p))
          case None =>
            // 状态在但文件没了 ⇒ 清掉陈旧状态，正常走下载
            ready.clear *> stageFresh(ctx, req, version, sha, size, latest, dest, emit, fail)
        }
      case _ => stageFresh(ctx, req, version, sha, size, latest, dest, emit, fail)
    }

  private def stageFresh(
    ctx: UpdateFrames.Context,
    req: UpdateRequest,
    version: String,
    sha: String,
    size: Long,
    latest: Option[String],
    dest: os.Path,
    emit: UpdateCoordinator.Emit,
    fail: (UpdateReason, UpdateStep, String, Option[String]) => IO[UpdateCoordinator.PrepareOutcome]
  ): IO[UpdateCoordinator.PrepareOutcome] =
    val onDetail: UpdateProgressDetail => IO[Unit] = d =>
      emit(
        UpdatePhase.Preparing,
        d.step,
        d.detail,
        latest,
        d.percent,
        d.downloadedBytes,
        d.totalBytes,
        d.speedBps,
        None,
        None,
        None,
        None
      )
    emit(
      UpdatePhase.Preparing,
      UpdateStep.Downloading,
      s"downloading $version into the pending-update area (${dest.toString})",
      latest,
      Some(0.0),
      Some(0L),
      Some(size),
      Some(0L)
    ) *>
      stage(req.channel == UpdateChannel.Beta, dest, onDetail).flatMap {
        case Left(f) =>
          val reason = UpdateCoordinator.reasonOf(f.kind)
          val step = f.kind match
            case RemoteUpdateAction.StageFailureKind.Sha256Mismatch |
                RemoteUpdateAction.StageFailureKind.SizeMismatch =>
              UpdateStep.Verifying
            case RemoteUpdateAction.StageFailureKind.MinEngineTooLow => UpdateStep.Checking
            case _ => UpdateStep.Downloading
          fail(reason, step, f.detail, latest)
        case Right(staged) =>
          val prepared = PreparedUpdate(
            version = version,
            channel = req.channel.wire,
            jarPath = staged.path.toString,
            sha256 = staged.sha256,
            sizeBytes = staged.sizeBytes,
            downloadedAt = now(),
            later = false,
            source = req.source.wire
          )
          ready.write(prepared) *>
            emit(
              UpdatePhase.Ready,
              UpdateStep.Staging,
              s"package $version is downloaded and verified (sha256 ${staged.sha256.take(16)}…, ${staged.sizeBytes} bytes) — waiting for the user to confirm the restart",
              latest,
              Some(100.0),
              Some(staged.sizeBytes),
              Some(staged.sizeBytes),
              None,
              None,
              None,
              None,
              Some(UpdateFrames.ReadyInfo(prepared.version, prepared.downloadedAt, prepared.later))
            ).as(UpdateCoordinator.PrepareOutcome.Ready(prepared))
      }

  // ===== 确认相位 =====

  /**
   * 用户点了「现在重启安装」：装已就位件（不重复下载）→ 交出重启（单一接缝）。
   *
   * 安装成功后**清掉待装区状态**（包已进在役布局；留着会被当成还没装）；
   * 安装失败**保留**包与状态（可重试，也可能是包的问题——真装过才知道）。
   *
   * 🔴 本件不含任何「等任务结束」逻辑：重启模型由接缝那一侧决定。
   */
  def confirm(
    req: UpdateRequest,
    onInstallOutcome: Either[String, String] => IO[Unit] = _ => IO.unit,
    onProgress: Json => IO[Unit] = _ => IO.unit
  ): IO[UpdateCoordinator.ConfirmOutcome] =
    val startedAt = now()
    val ctx = UpdateFrames.Context(req.source, req.effectiveKey, req.channel, startedAt)
    var stepStart = startedAt

    def emit(
      phase: UpdatePhase,
      step: UpdateStep,
      detail: String,
      latest: Option[String],
      percent: Option[Double] = None,
      reason: Option[UpdateReason] = None,
      failedStep: Option[UpdateStep] = None,
      error: Option[String] = None
    ): IO[Unit] =
      val nowMs = now()
      if step != UpdateStep.Done && step != UpdateStep.Failed then stepStart = nowMs
      val sub = UpdateProgressDetail(
        step = step,
        stepIndex = step.defaultIndex,
        totalSteps = 6,
        percent = percent.map(p => math.round(p * 10.0) / 10.0),
        detail = detail,
        failedStep = failedStep,
        error = error
      )
      val frame = UpdateFrames.frame(
        ctx = ctx,
        phase = phase,
        detail = detail,
        latest = latest,
        currentVersion = currentVersion(),
        progress = percent.map(p => math.max(0.0, math.min(1.0, p / 100.0))),
        reason = reason,
        sub = sub,
        stepStartMs = stepStart,
        nowMs = nowMs
      )
      logger.info(s"[hotupdate] confirm phase=${phase.wire} step=${step.wire} key=${ctx.idempotencyKey}: $detail") *>
        onProgress(frame).handleErrorWith(e =>
          logger.warn(s"[hotupdate] confirm observer failed (ignored): ${msg(e)}")
        ) *>
        broadcast(frame)

    ready.read.flatMap {
      case None =>
        emit(
          UpdatePhase.Aborted,
          UpdateStep.Failed,
          "confirm refused: nothing is waiting in the pending-update area",
          None,
          reason = Some(UpdateReason.NoPreparedUpdate),
          failedStep = Some(UpdateStep.Checking),
          error = Some("no downloaded package to install — run prepare first")
        ).as(
          UpdateCoordinator.ConfirmOutcome.Refused(
            UpdateReason.NoPreparedUpdate,
            "no downloaded package to install — run prepare first"
          )
        )
      case Some(prepared) =>
        val versionNote: IO[Unit] = req.version match
          case Some(v) if v != prepared.version =>
            logger.warn(
              s"[hotupdate] confirm requested version '$v' differs from the prepared package ${prepared.version} — the READY state on disk stays authoritative"
            )
          case Some(v) =>
            logger.info(s"[hotupdate] confirm requested version '$v' matches the prepared package")
          case None => IO.unit
        versionNote *> ready.stagedJar(prepared).flatMap {
          case None =>
            ready.clear *>
              emit(
                UpdatePhase.Aborted,
                UpdateStep.Failed,
                s"confirm refused: the prepared package for ${prepared.version} is gone from disk",
                Some(prepared.version),
                reason = Some(UpdateReason.NoPreparedUpdate),
                failedStep = Some(UpdateStep.Staging),
                error = Some(s"${prepared.jarPath} is missing or truncated — prepare again")
              ).as(
                UpdateCoordinator.ConfirmOutcome.Refused(
                  UpdateReason.NoPreparedUpdate,
                  s"${prepared.jarPath} is missing or truncated — prepare again"
                )
              )
          case Some(staged) =>
            val latest = Some(prepared.version)
            emit(
              UpdatePhase.Updating,
              UpdateStep.Staging,
              s"installing the verified package for ${prepared.version} (no re-download; sha256 ${prepared.sha256.take(16)}…)",
              latest
            ) *>
              installStaged(req.channel == UpdateChannel.Beta, staged, _ => IO.unit).attempt
                .map {
                  case Right(r) => r
                  case Left(e) => Left(s"install action raised: ${msg(e)}")
                }
                .flatMap {
                  case Left(err) =>
                    onInstallOutcome(Left(err)) *>
                      emit(
                        UpdatePhase.Aborted,
                        UpdateStep.Failed,
                        s"install failed: $err — the old instance keeps serving; the package stays on disk for a retry",
                        latest,
                        reason = Some(UpdateReason.InstallFailed),
                        failedStep = Some(UpdateStep.Staging),
                        error = Some(err)
                      ).as(UpdateCoordinator.ConfirmOutcome.InstallFailed(err))
                  case Right(ok) =>
                    // 包已进在役布局 ⇒ 待装区状态作废（否则会被当成「还没装」）
                    onInstallOutcome(Right(ok)) *> ready.clear *>
                      emit(
                        UpdatePhase.Restarting,
                        UpdateStep.Restarting,
                        "package installed — handing over to the restart seam (the seam decides when in-flight work stops; this coordinator does not wait)",
                        latest
                      ) *>
                      restart(req.idempotencyKey.getOrElse(""), latest).flatMap {
                        case UpdateCoordinator.RestartOutcome.HandedOver =>
                          emit(
                            UpdatePhase.Recovering,
                            UpdateStep.VerifyingHealth,
                            "restart invoked — the successor process runs the existing boot/recovery chain",
                            latest
                          ) *>
                            emit(
                              UpdatePhase.Completed,
                              UpdateStep.Done,
                              s"update completed: ${prepared.version} installed, restart handed over",
                              latest,
                              percent = Some(100.0)
                            ).as(UpdateCoordinator.ConfirmOutcome.Installed)
                        case UpdateCoordinator.RestartOutcome.Refused(kind, detail) =>
                          emit(
                            UpdatePhase.Aborted,
                            UpdateStep.Failed,
                            s"restart not triggered [$kind]: $detail — the package stays installed on disk; restart later to complete",
                            latest,
                            reason = Some(UpdateReason.RestartRefused),
                            failedStep = Some(UpdateStep.Restarting),
                            error = Some(detail)
                          ).as(UpdateCoordinator.ConfirmOutcome.RestartNotTriggered(kind, detail))
                        case UpdateCoordinator.RestartOutcome.Unavailable(detail) =>
                          emit(
                            UpdatePhase.Aborted,
                            UpdateStep.Failed,
                            s"restart seam unavailable: $detail — the package stays installed on disk; restart later to complete",
                            latest,
                            reason = Some(UpdateReason.OrchestratorUnavailable),
                            failedStep = Some(UpdateStep.Restarting),
                            error = Some(detail)
                          ).as(UpdateCoordinator.ConfirmOutcome.RestartNotTriggered("unavailable", detail))
                      }
                }
        }
    }

  /**
   * 用户点了「稍后」：保留包，只翻标记（下次启动提示一次），并**发一帧 READY 状态的
   * 统一进度帧**（`readyVersion / readyAt / readyLater=true`）。
   *
   * 为什么必须发帧（#4841 续令 D）：官网/link-server 的待装身份**以帧为准**
   * （`remote_update_status` 的 ready 三键）。旧实现只 `ready.markLater` 落盘、不发帧 ⇒
   * 服务端永远看不到 `readyLater:true`。本帧与 prepare 结束时的 READY 帧同形，只是
   * `readyLater` 翻成 true。
   *
   * `req` 缺席（CLI / 控制台旧调用点）时从待装区状态自身取 source / channel 作为帧上下文；
   * 传入 `req`（relay 腿）时用请求的 source / channel / idempotencyKey。
   */
  def later(
    req: Option[UpdateRequest] = None,
    onProgress: Json => IO[Unit] = _ => IO.unit
  ): IO[Option[PreparedUpdate]] =
    ready.markLater.flatMap {
      case Some(p) =>
        val startedAt = now()
        val source = req
          .map(_.source)
          .getOrElse(
            UpdateSource.values.find(_.wire == p.source).getOrElse(UpdateSource.Relay)
          )
        val channel = req
          .map(_.channel)
          .getOrElse(
            UpdateChannel.values.find(_.wire == p.channel).getOrElse(UpdateChannel.Stable)
          )
        val key = req.map(_.effectiveKey).getOrElse(s"later:${p.version}")
        val detail =
          s"deferred: version ${p.version} stays in the pending-update area and is reminded once on next start"
        val sub = UpdateProgressDetail(
          step = UpdateStep.Staging,
          stepIndex = UpdateStep.Staging.defaultIndex,
          totalSteps = 6,
          downloadedBytes = Some(p.sizeBytes),
          totalBytes = Some(p.sizeBytes),
          percent = Some(100.0),
          detail = detail
        )
        val frame = UpdateFrames.frame(
          ctx = UpdateFrames.Context(source, key, channel, startedAt),
          phase = UpdatePhase.Ready,
          detail = detail,
          latest = Some(p.version),
          currentVersion = currentVersion(),
          progress = Some(1.0),
          reason = None,
          sub = sub,
          stepStartMs = startedAt,
          nowMs = startedAt,
          ready = Some(UpdateFrames.ReadyInfo(p.version, p.downloadedAt, p.later))
        )
        val requestedNote = req.flatMap(_.version) match
          case Some(v) if v != p.version =>
            logger.warn(
              s"[hotupdate] later requested version '$v' differs from the prepared package ${p.version} — keeping the prepared package"
            )
          case _ => IO.unit
        requestedNote *>
          logger.info(
            s"[hotupdate] later phase=${UpdatePhase.Ready.wire} step=${UpdateStep.Staging.wire} key=$key: $detail (readyVersion=${p.version}, readyLater=${p.later})"
          ) *>
          onProgress(frame).handleErrorWith(e =>
            logger.warn(s"[hotupdate] later observer failed (ignored): ${msg(e)}")
          ) *>
          broadcast(frame).as(Some(p))
      case None => IO.pure(None)
    }

  /** 丢弃待装区的包与状态（用户明确不要了）。 */
  def discard(): IO[Unit] =
    ready.read.flatMap { p =>
      p.traverse_(x =>
        IO.blocking(if os.exists(os.Path(x.jarPath)) then os.remove(os.Path(x.jarPath)))
          .void
          .handleErrorWith(e => logger.warn(s"[hotupdate] discard failed for ${x.jarPath}: ${msg(e)}"))
      ) *> ready.clear
    }

  private def msg(e: Throwable): String = Option(e.getMessage).getOrElse(e.toString)

end UpdateCoordinator

object UpdateCoordinator:

  /**
   * 进度发射器：十二个字段 + **全默认值**。`Function12` 不支持默认参数、也不支持未指名
   * 位置的省略，故包一层——否则「发一帧进度」在调用点必须写满十二个 `None`。
   */
  private[hotupdate] object Emit:

    type Fn = (
      UpdatePhase,
      UpdateStep,
      String,
      Option[String],
      Option[Double],
      Option[Long],
      Option[Long],
      Option[Long],
      Option[UpdateReason],
      Option[UpdateStep],
      Option[String],
      Option[UpdateFrames.ReadyInfo]
    ) => IO[Unit]

  private[hotupdate] final class Emit(fn: Emit.Fn):

    def apply(
      phase: UpdatePhase,
      step: UpdateStep,
      detail: String,
      latest: Option[String],
      percent: Option[Double] = None,
      downloaded: Option[Long] = None,
      total: Option[Long] = None,
      speed: Option[Long] = None,
      reason: Option[UpdateReason] = None,
      failedStep: Option[UpdateStep] = None,
      error: Option[String] = None,
      readyInfo: Option[UpdateFrames.ReadyInfo] = None
    ): IO[Unit] =
      fn(phase, step, detail, latest, percent, downloaded, total, speed, reason, failedStep, error, readyInfo)

  /** 准备相位结果。 */
  enum PrepareOutcome:
    /** 包已就位（复用已有件或刚下载完），停在 READY 等确认。 */
    case Ready(prepared: PreparedUpdate)

    /** 通道没有更新的版本（无更新闸命中）：不下载、不装、不留状态。 */
    case UpToDate(current: String, channelVersion: Option[String])

    /** 准备失败（取件/校验/闸拒绝），`reason` = 冻结字面。 */
    case Failed(reason: UpdateReason, detail: String)

  /** 确认相位结果（回执类型——三端按它决定「显示什么」）。 */
  enum ConfirmOutcome:
    /** 已装且重启已交出。 */
    case Installed

    /** 装失败：旧实例继续服务，包留在盘上可重试。 */
    case InstallFailed(detail: String)

    /** 装好了但重启没起来（被拒/接缝缺席）：包已装，稍后重启即可完成。 */
    case RestartNotTriggered(kind: String, detail: String)

    /** 同步拒绝（没有可装的包等），什么都没做。 */
    case Refused(reason: UpdateReason, detail: String)

  /** 重启回执。 */
  enum RestartOutcome:
    /** 现有重启入口已受理并触发交出（后继进程自行续跑）。 */
    case HandedOver

    /** 现有入口拒绝（忙 / 不可跨进程接管的后台任务 / 自检失败 …）。 */
    case Refused(kind: String, detail: String)

    /** 本实例没有装配重启能力。 */
    case Unavailable(detail: String)

  /**
   * **重启接缝**（唯一重启调用点）。新机制（工具执行边界停住 → 重启 → 续跑）落地时，
   * 只换本接缝的实现，协调器其余代码零改动。
   */
  trait RestartSeam:
    /**
     * 触发重启。`runId` / `targetVersion` 只进统一门的意图（回执与日志可读），不参与
     * 编排——模式永远由 `Intent.Update` 派生（RestartNow + park 窗口），调用方不得自带
     * 等待时长。
     */
    def apply(runId: String, targetVersion: Option[String]): IO[RestartOutcome]

  object RestartSeam:
    private val logger = NebflowLogger.forName("stand.hotupdate")

    val Unavailable: RestartSeam = (_: String, _: Option[String]) =>
      IO.pure(RestartOutcome.Unavailable("no restart seam wired in this instance"))

    /**
     * 默认接缝 = **统一门**：`GracefulRestart.request(hr, Intent.Update(…), outcome)`
     * （#5856 第一批 2026-12-22：从 `HotRestart` 窄入口改道——窄入口 `parkWindowMs=None`
     * 无 park 相位，换包重启会把在跑 delegate 回合硬杀在半途；统一门带 park 窗口，
     * delegate 在工具边界让出后才切换，与 `UpdateOrchestrator` 的重启腿同型）。
     *
     * 交接观测沿用同一 outcome 信号契约：门把本信号接到在途那一次上（合并同结果），
     * 信号 `Right(())` = 四档健康自检通过且已触发优雅让渡——「交接已受理」绝不冒充完成。
     */
    def existing(hotRestart: Option[nebflow.core.hotrestart.HotRestart]): RestartSeam =
      hotRestart match
        case None =>
          (_: String, _: Option[String]) =>
            IO.pure(RestartOutcome.Unavailable("hot-restart orchestrator is unavailable in this instance"))
        case Some(hr) =>
          (runId: String, targetVersion: Option[String]) =>
            val intent = nebflow.core.hotrestart.Intent.Update(
              runId = runId,
              targetVersion = targetVersion,
              installPhase = nebflow.core.hotrestart.InstallPhase.AfterHandover
            )
            cats.effect
              .Deferred[IO, Either[nebflow.core.hotrestart.HotRestart.HandoverFailure, Unit]]
              .flatMap { signal =>
                nebflow.core.hotrestart.GracefulRestart.request(hr, intent, Some(signal)).flatMap {
                  case Left(failure) => IO.pure(RestartOutcome.Refused(failure.kind.wire, failure.reason))
                  case Right(receipt) =>
                    logger
                      .info(
                        s"[update-coordinator] restart accepted via the unified door: restartId=${receipt.restartId} " +
                          s"phase=${receipt.phase} parkWindowMs=${receipt.parkWindowMs} " +
                          s"parked=${receipt.parked.size} unparked=${receipt.unparked.size} " +
                          s"intent=${nebflow.core.hotrestart.GracefulRestart.intentToken(intent)}"
                      )
                      .as(signal.get)
                      .flatten
                      .map {
                        case Left(failure) => RestartOutcome.Refused(failure.kind.wire, failure.reason)
                        case Right(()) => RestartOutcome.HandedOver
                      }
                }
              }
              .handleErrorWith(e =>
                IO.pure(RestartOutcome.Refused("unexpected-error", Option(e.getMessage).getOrElse(e.toString)))
              )

  /** 取件失败类别 → 相位原因（单点映射，禁散落）。 */
  def reasonOf(kind: RemoteUpdateAction.StageFailureKind): UpdateReason = kind match
    case RemoteUpdateAction.StageFailureKind.ManifestUnavailable => UpdateReason.ManifestUnavailable
    case RemoteUpdateAction.StageFailureKind.ManifestIncomplete => UpdateReason.ManifestIncomplete
    case RemoteUpdateAction.StageFailureKind.MinEngineTooLow => UpdateReason.MinEngineTooLow
    case RemoteUpdateAction.StageFailureKind.DownloadFailed => UpdateReason.ArtifactDownloadFailed
    case RemoteUpdateAction.StageFailureKind.SizeMismatch | RemoteUpdateAction.StageFailureKind.Sha256Mismatch =>
      UpdateReason.ArtifactVerifyFailed

end UpdateCoordinator
