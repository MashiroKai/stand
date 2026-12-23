/* 严格DAG第⑥步第二批裁定(2026-09-27):本文件自 nebflow/neblink/RemoteUpdateAction.scala 整文件落 core/hotupdate(原样迁移,package 改 nebflow.core.hotupdate;InstallLayout 引用自此为同包系上行引用),斩断 core→neblink 边;neblink 侧(NeblinkRelayTunnel)与 gateway 侧(NeblinkRoutes)改经下行 import/FQN 引用本处。 */
package nebflow.core.hotupdate

import cats.effect.IO
import cats.syntax.all.*
import nebflow.net.HttpFaces
import nebflow.shared.NebflowLogger

import scala.concurrent.duration.*

/**
 * Runs the remote update install script and returns the result.
 *
 * Shared logic used by:
 *   - RestApiRoutes POST /neblink/update (P2P endpoint)
 *   - NeblinkRelayTunnel handleRelayRequest for "RemoteUpdate" action (relay)
 *   - UpdateOrchestrator.defaultInstall (统一更新七相位的「更新」相位安装动作)
 *
 * The caller is responsible for scheduling the actual JVM restart after a
 * successful install — see RestartHelper.spawnRestart().
 *
 * msi guard (Team #11 ③, 2026-08-28): on an msi install the update script
 * would silently re-install as a plain-jar layout (form drift), so it is
 * refused with a pointer to the download page instead. The msi form is
 * identified by the marker file packaging/build-msi.sh stages into the
 * app payload (nebflow.core.InstallLayout.isMsiInstall).
 *
 * Desktop-app guard (D-2, 2026-12-23): the Stand desktop app (Tauri shell)
 * bundles the engine jar under its own layout; the same script-driven update
 * would swap the app-managed package out from under the shell (same form
 * drift), so the app install form is refused with a pointer to the shell's
 * own update entry (tray menu). Identified via
 * nebflow.core.InstallLayout.isDesktopAppInstall (desktop-install.marker
 * next to the running jar). Both forms share one refusal decision —
 * [[installFormRefusalFor]] (single source, `not_remote_updatable` semantics).
 *
 * **校验拒装腿（统一更新系统 M3 ③，DESIGN §5「装前校验，不符 ⇒ Aborted，绝不入
 * staging swap」）**：安装动作本体仍是既有 install.sh（禁双实现——staging swap、
 * 指针写入、wrapper 生成全部在脚本单一处），本件只在其前面加一段 **manifest 时代
 * 的取件校验**：
 *   1. manifest 可读且带 `artifacts.jar` 校验字段 ⇒ 引擎先拉 jar 到临时文件，
 *      按 manifest 的 `sha256` + `sizeBytes` 逐字节校验；**任一不符 ⇒ Left 拒装**
 *      （install.sh 根本不起跑，在役包与 staging 区零接触）；校验通过 ⇒ 以
 *      `NEBFLOW_STAGED_JAR` / `NEBFLOW_EXPECTED_JAR_SHA256` 环境变量把已校验文件
 *      交接给 install.sh（脚本侧对交接件**再验一次哈希**才采用——防交接窗内文件被换，
 *      双向都不信任未验哈希的字节）；另带 `minCompatibleEngine` 防呆（低于 ⇒ 拒装 +
 *      「需先手动跨版」可见解释）。
 *   2. manifest 不可读（读序回落到裸 txt 的过渡期常态）⇒ 无校验面 ⇒ **既有路径
 *      逐字节照旧**（install.sh 自身的 checksums.txt 警示级校验不受影响）。
 * 失败语义：拒装/脚本失败都折成 `Left` ⇒ 编排器既有 Aborted 相位（旧实例续服），
 * 不新增失败类别。
 */
object RemoteUpdateAction:

  private val logger = NebflowLogger.forName("stand.hotupdate")

  /** 交接环境变量名（install.sh download_jar 消费，两侧同字面，禁漂移）。 */
  val StagedJarEnv = "NEBFLOW_STAGED_JAR"
  val ExpectedShaEnv = "NEBFLOW_EXPECTED_JAR_SHA256"

  /** 已校验交接件。 */
  final case class StagedJar(path: os.Path, sha256: String, sizeBytes: Long)

  /**
   * 取件失败类别（B1）：把「取不到 / 包不合格 / 不该装」分成可判别的机器 token，
   * 供 [[UpdateCoordinator]] 映射成相位原因（界面上三种不同的话），而不是靠字符串猜。
   *
   * 🔴 这是**取件腿的唯一失败词汇表**——新增失败类别必须进本枚举。
   */
  enum StageFailureKind(val wire: String):
    /** manifest 读不到（网络/超时/schema 不识别）。 */
    case ManifestUnavailable extends StageFailureKind("manifest-unavailable")

    /** manifest 可达但缺 `artifacts.jar` 的 url/sha256/sizeBytes。 */
    case ManifestIncomplete extends StageFailureKind("manifest-incomplete")

    /** 在役版本低于清单的 `minCompatibleEngine`。 */
    case MinEngineTooLow extends StageFailureKind("min-engine-too-low")

    /** 取件失败（DNS/连接/超时/HTTP 码/IO）。 */
    case DownloadFailed extends StageFailureKind("download-failed")

    /** 落盘后体积与清单不符。 */
    case SizeMismatch extends StageFailureKind("size-mismatch")

    /** 落盘后 sha256 与清单不符。 */
    case Sha256Mismatch extends StageFailureKind("sha256-mismatch")

  /** 取件失败（类别 + 人类可读明细）。 */
  final case class StageFailure(kind: StageFailureKind, detail: String)

  /**
   * 安装形态守卫判定（纯函数，验证面）：两种自带载荷布局（msi 安装包、Stand 桌面
   * 应用）都拒脚本式更新——脚本会把壳/安装器管理的引擎包换成脚本布局（形态漂移，
   * 壳版本与引擎版本错开）。在场 ⇒ 返回带正确更新入口指引的拒装文案；普通脚本
   * 安装 ⇒ None 照旧走既有链。msi 先例见 2026-08-28 hazard；桌面应用形态为 D-2
   * （2026-12-23，照 msi 守卫同构，`not_remote_updatable` 语义）。
   */
  private[hotupdate] def installFormRefusalFor(
    isMsiInstall: Boolean,
    isDesktopAppInstall: Boolean
  ): Option[String] =
    if isMsiInstall then
      Some(
        "This copy was installed with the Windows installer (msi); the in-app update " +
          "script would replace it with a plain-jar layout, so it was skipped. " +
          "Please download the latest msi from the download page and install it over this copy."
      )
    else if isDesktopAppInstall then
      Some(
        "This copy was installed by the Stand desktop app; the update script would " +
          "replace the app-managed engine package with a script layout the shell does " +
          "not manage, so it was refused. Please update from inside the desktop app " +
          "instead (tray menu: check for updates / swap engine package)."
      )
    else None

  private[hotupdate] def isWindowsOs(osName: String = sys.props.getOrElse("os.name", "")): Boolean =
    osName.toLowerCase.contains("win")

  /**
   * Windows PowerShell 安装脚本正文（由 `runScript` 写入临时 `.ps1` 后经
   * `powershell.exe -NoProfile -ExecutionPolicy Bypass -File ...` 执行，避开
   * `/bin/sh` 缺失及 `cmd /c` 引号剥离陷阱）。
   */
  private[hotupdate] def psInstallScript(beta: Boolean): String =
    val prefix = if beta then "$env:CHANNEL = 'beta'\n" else ""
    s"${prefix}Invoke-Expression (Invoke-WebRequest -UseBasicParsing '${nebflow.shared.Branding.installPs1Url}').Content\n"

  /** Windows 下拉起 `.ps1` 安装脚本的标准参数列表（路径含空格/中文时由 ProcessBuilder 原样传递）。 */
  private[hotupdate] def buildPsFileInvocation(ps1Path: String): Seq[String] =
    Seq("powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1Path)

  /**
   * 按操作系统构造 `overrideCmd`（验证注入命令）或 Unix 安装脚本的执行参数列表。
   * Unix 维持 `/bin/sh -c`；Windows 走 `cmd.exe /c`（绝不硬编码 `/bin/sh`）。
   */
  private[hotupdate] def buildShellInvocation(cmd: String, isWindows: Boolean): Seq[String] =
    if isWindows then Seq("cmd.exe", "/c", cmd)
    else Seq("/bin/sh", "-c", cmd)

  /**
   * The exact install command this action would run for the given channel (single
   * source: [[runInstallScript]] executes what this returns, the hot-update batch-1
   * verification reads it without executing).
   */
  def installCommand(beta: Boolean): String =
    val isWindows = isWindowsOs()
    if beta then
      if isWindows then
        """powershell -NoProfile -ExecutionPolicy Bypass -Command "$env:CHANNEL='beta'; iwr """ + nebflow.shared.Branding.installPs1Url + """ | iex" """
      else "curl -fsSL " + nebflow.shared.Branding.installUrl + " | sh -s -- --beta"
    else if isWindows then
      """powershell -NoProfile -ExecutionPolicy Bypass -Command "& { iwr """ + nebflow.shared.Branding.installPs1Url + """ | iex }" """
    else "curl -fsSL " + nebflow.shared.Branding.installUrl + " | sh"

  /** Run the install script. Returns Right(msg) on success, Left(error) on failure. */
  def runInstallScript(beta: Boolean): IO[Either[String, String]] =
    runInstallScriptWithProgress(beta, _ => IO.unit)

  /**
   * Run the install script with structured streaming progress callbacks
   * (`downloading` -> `verifying` -> `staging`).
   */
  def runInstallScriptWithProgress(
    beta: Boolean,
    onProgress: UpdateProgressDetail => IO[Unit]
  ): IO[Either[String, String]] =
    installFormRefusalFor(
      nebflow.core.InstallLayout.isMsiInstall,
      nebflow.core.InstallLayout.isDesktopAppInstall
    ) match
      case Some(refusal) => IO.pure(Left(refusal))
      case None =>
        // M3 ③：manifest 时代先取件校验；校验不过 ⇒ 拒装（Aborted 相位，在役包不动）
        verifiedStagedJar(beta, onProgress).flatMap {
          case Left(verifyErr) =>
            IO.pure(
              Left(
                s"manifest artifact verification failed — install REFUSED, the in-service " +
                  s"package is untouched: $verifyErr"
              )
            )
          case Right(staged) =>
            onProgress(
              UpdateProgressDetail(
                step = UpdateStep.Staging,
                stepIndex = UpdateStep.Staging.defaultIndex,
                detail = s"staging update package (channel=${if beta then "beta" else "stable"})"
              )
            ) *>
              runScript(beta, staged).guarantee(
                staged.traverse_(s => IO.blocking(os.remove(s.path)).handleErrorWith(_ => IO.unit))
              )
        }

  /**
   * 取件 + 校验的**唯一核心**（B1 抽取；两条腿共用，禁第二套下载/校验）：
   *   · 安装腿 [[verifiedStagedJar]]：`dest = None` ⇒ 落系统临时目录，装完即删（既有语义逐字不变）；
   *   · 准备腿 [[stageArtifactTo]]：`dest = Some(p)` ⇒ 落安装目录待装区，确认前一直在。
   *
   * 失败语义：`Left(StageFailure(类别, 明细))`，且**任何失败都不留包**（临时件 / `.part` /
   * 目标件一律删）——「失败不留包、在役包零接触」由本函数的 finally 保证。
   */
  private def stageCore(
    beta: Boolean,
    dest: Option[os.Path],
    onProgress: UpdateProgressDetail => IO[Unit]
  ): IO[Either[StageFailure, Option[StagedJar]]] =
    VersionCheck.fetchManifest(beta).flatMap {
      case None =>
        IO.pure(
          Left(
            StageFailure(
              StageFailureKind.ManifestUnavailable,
              s"release manifest for ${
                  if beta then "beta" else "stable"
                } channel is unavailable (network / timeout / schema)"
            )
          )
        )
      case Some(m) =>
        val current = nebflow.Version.string
        m.minCompatibleEngine match
          case Some(minimum) if VersionCheck.compareVersions(current, minimum.stripPrefix("v")) < 0 =>
            IO.pure(
              Left(
                StageFailure(
                  StageFailureKind.MinEngineTooLow,
                  s"current version $current is below minCompatibleEngine ${minimum.stripPrefix("v")} — " +
                    "automatic update refused; a manual cross-version update is required first"
                )
              )
            )
          case _ =>
            (m.jarUrl, m.jarSha256, m.jarSizeBytes) match
              case (Some(url), Some(sha), Some(size)) =>
                pullAndVerify(url, sha, size, dest, onProgress).map(_.map(Some(_)))
              case _ =>
                IO.pure(
                  Left(
                    StageFailure(
                      StageFailureKind.ManifestIncomplete,
                      s"manifest ${m.version} is reachable but artifacts.jar integrity fields (url/sha256/sizeBytes) are missing"
                    )
                  )
                )
        end match
    }

  /**
   * 取件校验（安装腿的读序与语义见文件头，**逐字保留**）：manifest 不可读 / 校验字段不齐
   * ⇒ `Right(None)`（legacy 路径，界面/安装脚本自行取件）；校验失败 ⇒ `Left(明细)`（拒装）。
   *
   * B1 起本方法只是 [[stageCore]] 到「临时文件 + 旧失败口径」的适配器，判据一条没变。
   */
  private[nebflow] def verifiedStagedJar(
    beta: Boolean,
    onProgress: UpdateProgressDetail => IO[Unit] = _ => IO.unit
  ): IO[Either[String, Option[StagedJar]]] =
    stageCore(beta, None, onProgress).map {
      case Right(v) => Right(v)
      case Left(f @ StageFailure(StageFailureKind.ManifestUnavailable | StageFailureKind.ManifestIncomplete, detail)) =>
        logger.warn(s"[hotupdate] ${f.kind.wire}: $detail — falling back to the legacy install path")
        Right(None)
      case Left(f) => Left(f.detail)
    }

  /**
   * **准备腿的取件入口（B1）**：把清单指定的 jar 下载到 `dest` 并按 sha256 + sizeBytes 校验，
   * 通过后返回已就位的 [[StagedJar]]（`.part` 已原子改名到 `dest`）；任一失败 ⇒ 删干净后
   * 返回类型化失败。调用方 = [[UpdateCoordinator]]（唯一调用点）。
   */
  def stageArtifactTo(
    beta: Boolean,
    dest: os.Path,
    onProgress: UpdateProgressDetail => IO[Unit] = _ => IO.unit
  ): IO[Either[StageFailure, StagedJar]] =
    stageCore(beta, Some(dest), onProgress).map {
      case Right(Some(staged)) => Right(staged)
      case Right(None) =>
        Left(StageFailure(StageFailureKind.ManifestIncomplete, "manifest reported no verifiable artifact"))
      case Left(f) => Left(f)
    }

  /**
   * 装**已就位且已校验**的包（B1 确认腿的唯一安装入口）。
   *
   * 与 [[runInstallScriptWithProgress]] 的差别只有两点，且都是刻意的：
   *   1. 不再下载、不再取清单——校验在准备相位已做完（sha256 + sizeBytes），这里只把
   *      已就位件经既有交接变量交给安装脚本（脚本侧**再验一次哈希**才采用，双向不信任）；
   *   2. **不删包**——待装区的件留着，供安装失败重试 / 用户选「稍后」后稍后再装。
   *
   * 安装动作本体仍是 [[runScript]] 单一处（禁第二套安装实现）。
   */
  def installStaged(
    beta: Boolean,
    staged: StagedJar,
    onProgress: UpdateProgressDetail => IO[Unit] = _ => IO.unit
  ): IO[Either[String, String]] =
    installFormRefusalFor(
      nebflow.core.InstallLayout.isMsiInstall,
      nebflow.core.InstallLayout.isDesktopAppInstall
    ) match
      case Some(refusal) => IO.pure(Left(refusal))
      case None =>
        onProgress(
          UpdateProgressDetail(
            step = UpdateStep.Staging,
            stepIndex = UpdateStep.Staging.defaultIndex,
            detail = s"installing the verified package at ${staged.path} (channel=${
                if beta then "beta" else "stable"
              }, sha256 ${staged.sha256.take(16)}…)"
          )
        ) *> runScript(beta, Some(staged))

  /** 拉 jar（流式读块实时计算字节/百分比/速率并节流上报）+ sizeBytes/sha256 逐项校验；任一不过 ⇒ Left（残件即删）。 */
  private def pullAndVerify(
    url: String,
    expectedSha: String,
    expectedSize: Long,
    dest: Option[os.Path],
    onProgress: UpdateProgressDetail => IO[Unit]
  ): IO[Either[StageFailure, StagedJar]] =
    cats.effect.std.Dispatcher.sequential[IO].use { dispatcher =>
      IO.blocking {
        // dest = None ⇒ 系统临时件（安装腿，装完即删）；
        // dest = Some(p) ⇒ 先写 `p.part`，全套校验通过后才原子改名到 p（准备腿）。
        val target: os.Path = dest match
          case None => os.temp(prefix = "stand-staged-jar-", suffix = ".jar")
          case Some(p) =>
            os.makeDir.all(p / os.up)
            os.Path(p.toString + ".part")
        val emit: UpdateProgressDetail => Unit = detail =>
          try dispatcher.unsafeRunAndForget(onProgress(detail))
          catch case _: Throwable => ()
        try
          val conn = HttpFaces.urlConnection(
            HttpFaces.UrlConnRequest(java.net.URI.create(url).toURL, Some(5.seconds), Some(5.seconds))
          )
          val headerLen = conn.getContentLengthLong
          val totalBytes = if headerLen > 0 then headerLen else if expectedSize > 0 then expectedSize else -1L
          val startNs = System.nanoTime()
          var lastEmitNs = startNs
          var lastPercent = -10.0
          var downloaded = 0L

          emit(
            UpdateProgressDetail(
              step = UpdateStep.Downloading,
              stepIndex = UpdateStep.Downloading.defaultIndex,
              downloadedBytes = Some(0L),
              totalBytes = Option.when(totalBytes > 0)(totalBytes),
              percent = Option.when(totalBytes > 0)(0.0),
              speedBps = Some(0L),
              detail = s"downloading artifact from $url"
            )
          )

          val in = conn.getInputStream
          val out = java.nio.file.Files.newOutputStream(target.toNIO)
          try
            val buf = new Array[Byte](64 * 1024)
            var n = 0
            while { n = in.read(buf); n != -1 } do
              out.write(buf, 0, n)
              downloaded += n
              val nowNs = System.nanoTime()
              val elapsedNs = math.max(1L, nowNs - startNs)
              val speed = (downloaded.toDouble * 1_000_000_000.0 / elapsedNs.toDouble).toLong
              val pctOpt =
                if totalBytes > 0 then Some(math.min(100.0, (downloaded.toDouble * 100.0) / totalBytes.toDouble))
                else None
              val timeDue = (nowNs - lastEmitNs) >= 200_000_000L
              val pctDue = pctOpt.exists(p => (p - lastPercent) >= 2.0)
              if timeDue || pctDue then
                lastEmitNs = nowNs
                pctOpt.foreach(p => lastPercent = p)
                val pctStr = pctOpt.map(p => f"$p%.1f%%").getOrElse(s"${downloaded / 1024} KB")
                emit(
                  UpdateProgressDetail(
                    step = UpdateStep.Downloading,
                    stepIndex = UpdateStep.Downloading.defaultIndex,
                    downloadedBytes = Some(downloaded),
                    totalBytes = Option.when(totalBytes > 0)(totalBytes),
                    percent = pctOpt.map(p => math.round(p * 10.0) / 10.0),
                    speedBps = Some(speed),
                    detail = s"downloading artifact ($pctStr)"
                  )
                )
          finally
            try in.close()
            catch case _: Throwable => ()
            out.close()
          end try

          val finalElapsedNs = math.max(1L, System.nanoTime() - startNs)
          val finalSpeed = (downloaded.toDouble * 1_000_000_000.0 / finalElapsedNs.toDouble).toLong
          val finalTotal = if totalBytes > 0 then totalBytes else downloaded
          emit(
            UpdateProgressDetail(
              step = UpdateStep.Downloading,
              stepIndex = UpdateStep.Downloading.defaultIndex,
              downloadedBytes = Some(downloaded),
              totalBytes = Some(finalTotal),
              percent = Some(100.0),
              speedBps = Some(finalSpeed),
              detail = "artifact downloaded (100.0%)"
            )
          )

          emit(
            UpdateProgressDetail(
              step = UpdateStep.Verifying,
              stepIndex = UpdateStep.Verifying.defaultIndex,
              downloadedBytes = Some(downloaded),
              totalBytes = Some(finalTotal),
              percent = Some(100.0),
              detail = "verifying artifact size and SHA-256"
            )
          )

          val actualSize = os.size(target)
          if actualSize != expectedSize then
            os.remove(target)
            Left(
              StageFailure(
                StageFailureKind.SizeMismatch,
                s"size mismatch for $url: got $actualSize bytes, manifest declares $expectedSize"
              )
            )
          else
            val actualSha = sha256Of(target)
            if actualSha != expectedSha then
              os.remove(target)
              Left(
                StageFailure(
                  StageFailureKind.Sha256Mismatch,
                  s"sha256 mismatch for $url: got $actualSha, manifest declares $expectedSha"
                )
              )
            else
              // 准备腿：校验通过后才把 `.part` 换成正式名（确认前一直在，失败时不留包）
              val finalPath = dest match
                case None => target
                case Some(p) =>
                  java.nio.file.Files.move(
                    target.toNIO,
                    p.toNIO,
                    java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                    java.nio.file.StandardCopyOption.ATOMIC_MOVE
                  )
                  p
              Right(StagedJar(finalPath, actualSha, actualSize))
        catch
          case t: Throwable =>
            try os.remove(target)
            catch case _: Throwable => ()
            Left(
              StageFailure(
                StageFailureKind.DownloadFailed,
                s"artifact fetch failed for $url: ${Option(t.getMessage).getOrElse(t.toString)}"
              )
            )
        end try
      }
    }

  /** 流式 sha256（64MB 级 jar 不进内存）。 */
  private def sha256Of(path: os.Path): String =
    val digest = java.security.MessageDigest.getInstance("SHA-256")
    val in = java.nio.file.Files.newInputStream(path.toNIO)
    try
      val buf = new Array[Byte](64 * 1024)
      var n = 0
      while { n = in.read(buf); n != -1 } do digest.update(buf, 0, n)
    finally in.close()
    digest.digest().map("%02x" format _).mkString

  /**
   * 跑既有安装脚本（安装动作本体单一处）。`staged` 在场 ⇒ 以环境变量交接已校验件
   * （install.sh 侧再验哈希后才采用；脚本不认识这些变量时 = 旧安装器，自然忽略并
   * 自行下载——零破坏）。验证注入面（`nebflow.hotupdate.installCommand`）沿用既有
   * 语义：注入命令替换真实脚本，交接变量照传（良性验证链可断言交接发生了）。
   */
  private def runScript(beta: Boolean, staged: Option[StagedJar]): IO[Either[String, String]] =
    val overrideCmd =
      sys.props
        .get("nebflow.hotupdate.installCommand")
        .map(_.trim)
        .filter(_.nonEmpty)
        .orElse(sys.env.get("NEBFLOW_HOTUPDATE_INSTALL_COMMAND").map(_.trim).filter(_.nonEmpty))
    val extraEnv: Seq[(String, String)] = staged match
      case Some(s) => Seq(StagedJarEnv -> s.path.toString, ExpectedShaEnv -> s.sha256)
      case None => Seq.empty
    overrideCmd match
      case Some(cmd) =>
        logger.warn(
          s"[hotupdate] install command OVERRIDDEN by verification injection: $cmd — the real install script is NOT run"
        )
        val argv = buildShellInvocation(cmd, isWindowsOs())
        IO.blocking {
          import sys.process.*
          Process(argv, None, extraEnv*).!
        }.map {
          case 0 => Right("verification install command succeeded")
          case code => Left(s"verification install command failed (exit code: $code)")
        }.handleErrorWith(e =>
          IO.pure(Left(s"verification install command error: ${Option(e.getMessage).getOrElse(e.toString)}"))
        )
      case None =>
        if isWindowsOs() then
          IO.blocking {
            val ps1 = os.temp(prefix = "stand-install-", suffix = ".ps1")
            val bom = Array(0xef.toByte, 0xbb.toByte, 0xbf.toByte)
            os.write.over(
              ps1,
              bom ++ psInstallScript(beta).getBytes(java.nio.charset.StandardCharsets.UTF_8),
              createFolders = true
            )
            ps1
          }.flatMap { ps1 =>
            val argv = buildPsFileInvocation(ps1.toString)
            IO.blocking {
              import sys.process.*
              Process(argv, None, extraEnv*).!
            }.guarantee(IO.blocking(os.remove(ps1)).void.handleErrorWith(_ => IO.unit))
              .flatMap {
                case 0 => IO.pure(Right("Update installed, restarting..."))
                case code => IO.pure(Left(s"Install script failed (exit code: $code)"))
              }
              .handleErrorWith(e => IO.pure(Left(s"Install error: ${e.getMessage}")))
          }
        else
          val argv = buildShellInvocation(installCommand(beta), isWindows = false)
          IO.blocking {
            import sys.process.*
            Process(argv, None, extraEnv*).!
          }.flatMap {
            case 0 => IO.pure(Right("Update installed, restarting..."))
            case code => IO.pure(Left(s"Install script failed (exit code: $code)"))
          }.handleErrorWith(e => IO.pure(Left(s"Install error: ${e.getMessage}")))
        end if
    end match
  end runScript

end RemoteUpdateAction
