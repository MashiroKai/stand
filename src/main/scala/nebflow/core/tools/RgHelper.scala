// scalafix:off DisableSyntax.return
package nebflow.core.tools

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import nebflow.core.util.ProcessTree

import java.io.{BufferedReader, File, InputStreamReader}
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

import scala.collection.mutable.StringBuilder
import scala.concurrent.duration.*

/**
 * Shared helpers for running ripgrep (rg) subprocesses.
 * Used by GrepTool and GlobTool to avoid duplicating process management and output limiting logic.
 *
 * rg is expected to be installed by the install script (install.sh/ps1) to
 * <home>/<homeDirName>/bin/rg (~/.stand/bin/rg since the data-root switch;
 * legacy installs keep ~/.nebflow/bin/rg — both positions probed, see
 * rgLocalPaths). Falls back to PATH lookup and, after it, to curated
 * well-known prefixes (launchd/systemd service contexts run with a minimal
 * PATH that strips the login shell's entries).
 *
 * 2026-12-17 修复批（Grep/Glob Windows 永久卡死）：
 *  - 动态参数（pattern / glob / type）不再经 Windows 命令行传递：pattern 写入
 *    临时文件经 `-f <file>`，glob/type 写入 `RIPGREP_CONFIG_PATH` 配置文件（一行
 *    一参，原样保留引号/空格/中文等）；固定 flag 与路径参数仍走 argv（Java 在
 *    Windows 上只对有引号的参数撕错，路径非法字符 `"` 在 Windows 文件系统本就不存在）。
 *  - 子进程启动后立即关闭 stdin（`proc.getOutputStream.close()`），rg 缺路径时也
 *    不会转去读 stdin 而永久阻塞。
 *  - stdin 复位/超时/取消清理走同一套 bracket：读 stdout/stderr 与 waitFor 在独立
 *    线程并发执行，总时限（60s，可经 `nebflow.rg.timeoutMs` 测试覆盖）由独立看门狗
 *    覆盖整个等待周期；到点/取消都会杀进程树并给出可行动错误文案。
 */
object RgHelper:

  private val MAX_STDOUT_BYTES = 500 * 1024

  private val DEFAULT_TIMEOUT_MS = 60_000L

  /** 测试缝：仓库既有的 sys.props 测试覆盖先例；生产缺省 60s。 */
  private val TIMEOUT_PROP = "nebflow.rg.timeoutMs"

  private def timeoutMillis: Long =
    sys.props
      .get(TIMEOUT_PROP)
      .flatMap(_.trim.toLongOption)
      .filter(_ > 0L)
      .getOrElse(DEFAULT_TIMEOUT_MS)

  class OutputTooLargeException extends Exception("rg output exceeded size limit")

  private def isWindows: Boolean =
    sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  private val rgBinName: String = if isWindows then "rg.exe" else "rg"

  /**
   * Local install positions of rg, probed in order (数据根指向切换批, 2026-10):
   *   1. <user.home>/<brand.homeDirName>/bin — the default data-root bin
   *      (install.sh HOME_DIR = brand.conf homeDirName, now ~/.stand/bin);
   *   2. <user.home>/.nebflow/bin — the hardcoded LEGACY position (old
   *      installs keep working until they re-run the installer).
   * Both are the literal-home install layout (NOT PathUtil.dataRoot): an
   * isolated instance (--home /tmp/...) has no installer-seeded bin of its
   * own, so it must still find the host's rg here. Equal when the brand dir
   * is the legacy name → single probe (dedup).
   * `def` on purpose: derived at call time like the rest of the render layer.
   */
  private def rgLocalPaths: List[String] =
    List(
      sys.props(
        "user.home"
      ) + File.separator + nebflow.shared.Branding.homeDirName + File.separator + "bin" + File.separator + rgBinName,
      sys.props("user.home") + File.separator + ".stand" + File.separator + "bin" + File.separator + rgBinName
    ).distinct

  /**
   * Windows install-dir legs (%LOCALAPPDATA%\<productName>\rg.exe)。
   *
   * 缺陷⑥（2026-11-02）：此处曾硬编码 `Nebflow`——**rebrand 漏网**（install.ps1
   * 自 REBRAND 后写的是 `$env:LOCALAPPDATA\stand\rg.exe`，见 release/install.ps1
   * 的 `ExtractToFile(... Join-Path $InstallDir "rg.exe")` + brand.conf productName）。
   * 后果两条：(a) 新装机的正确位置**从不被探测**；(b) 只有旧名残留物才被选中，
   * 于是一个孤儿二进制反而优先于「找不到」——错误消息还指着 pre-rebrand 路径，
   * 把「找不到 rg」误读成「发行包漏了 rg」。现在按品牌名探（`stand`），旧名
   * `Nebflow` 保留为次选（旧装机不破）。
   */
  private val rgWinInstallPaths: List[String] =
    if isWindows then
      Option(System.getenv("LOCALAPPDATA")).toList.flatMap { local =>
        List(
          local + File.separator + nebflow.shared.Branding.productName + File.separator + rgBinName,
          local + File.separator + "Nebflow" + File.separator + rgBinName
        )
      }.distinct
    else Nil

  /**
   * Well-known rg install prefixes probed after the PATH leg. Service
   * contexts (launchd/systemd) run with a minimal PATH that never contains
   * these, so the PATH leg alone cannot find a package-manager rg there
   * (incident 2026-09-21: launchd PATH=/usr/bin:/bin:/usr/sbin:/sbin, readings
   * .nebflow/evidence/20260921_env-rg-restore/). Author ruling 2026-09-21
   * (envfix batch): ADD resolution positions only — the relative priority of
   * the existing legs is unchanged. Empty on Windows (the msi bundled leg and
   * the %LOCALAPPDATA% leg already cover the Windows install forms).
   */
  private val curatedProbeDirs: List[String] =
    if isWindows then Nil
    else List("/opt/homebrew/bin", "/usr/local/bin", "/snap/bin")

  /**
   * Resolve rg path: bundled app-dir copy → PATH lookup → curated well-known
   * prefixes → local bin (~/.stand/bin, then legacy ~/.nebflow/bin) →
   * Windows install dir. The bundled copy (msi payload <install>\app\rg.exe,
   * staged by packaging/build-msi.sh) wins for determinism — pinned version,
   * tested with the release.
   */
  private def resolveRgPath: Option[String] =
    resolveRgPathFrom(
      pathEnv = sys.env.getOrElse("PATH", ""),
      probeDirs = curatedProbeDirs,
      localPaths = rgLocalPaths,
      winInstall = rgWinInstallPaths
    )

  /**
   * Pure core of [[resolveRgPath]] — parameterized so specs can drive the
   * resolution chain without touching the process environment (a JVM cannot
   * rewrite its own PATH).
   */
  private[tools] def resolveRgPathFrom(
    pathEnv: String,
    probeDirs: List[String],
    localPaths: List[String],
    winInstall: List[String]
  ): Option[String] =
    val fromBundled = nebflow.core.InstallLayout.bundledRg
    // 1. PATH lookup
    val fromPath = pathEnv
      .split(File.pathSeparator)
      .iterator
      .map(d => new File(d, rgBinName))
      .find(_.isFile)
      .map(_.getAbsolutePath)
    // 2. Curated well-known prefixes (see curatedProbeDirs)
    val fromProbe = probeDirs.iterator
      .map(d => new File(d, rgBinName))
      .find(_.isFile)
      .map(_.getAbsolutePath)
    // 3. Local bin (macOS/Linux: ~/.stand/bin/rg, legacy ~/.nebflow/bin/rg)
    val fromCache = localPaths.iterator
      .map(p => new File(p))
      .find(_.isFile)
      .map(_.getAbsolutePath)
    // 4. Windows install dir (%LOCALAPPDATA%\<productName>\rg.exe，旧名 Nebflow 次选)
    val fromWinInstall = winInstall.iterator
      .map(p => new File(p))
      .find(_.isFile)
      .map(_.getAbsolutePath)
    fromBundled.orElse(fromPath).orElse(fromProbe).orElse(fromCache).orElse(fromWinInstall)

  end resolveRgPathFrom

  /**
   * Not-found message enumerates every leg the resolver probed — the error is
   * the self-diagnosis sheet. 路径经 PathUtil.dataRootRenderValue 插值（home
   * 硬编码 → 运行时动态化批 2026-09-11）：默认 home ⇒ `~/.nebflow/bin`，隔离
   * 实例 ⇒ 其实例数据根下的 bin（该实例真正使用的缓存位）。
   */
  private def notFoundMessage: String =
    val probeNote =
      if curatedProbeDirs.nonEmpty then s", well-known prefixes (${curatedProbeDirs.mkString(", ")})" else ""
    s"ripgrep (rg) not found (checked bundled app dir, PATH$probeNote, ${nebflow.shared.PathUtil.dataRootRenderValue}/bin). Run 'nebflow update' or reinstall to get it: https://github.com/BurntSushi/ripgrep"

  /**
   * Resolved rg path — exposed for the boot-time dependency probe
   * (WindowsDepProbe).
   */
  def resolvedPath: Option[String] = resolveRgPath

  /**
   * Read an InputStream line-by-line up to MAX_STDOUT_BYTES. Returns
   * (content, truncated): over-limit reads stop early (the writer gets
   * SIGPIPE once the stream closes) instead of throwing — the caller decides
   * whether truncation is fatal (Grep keeps the hard error) or tolerable
   * (Glob truncates and annotates).
   */
  def readWithLimit(is: java.io.InputStream): (String, Boolean) =
    val reader = new BufferedReader(new InputStreamReader(is, "UTF-8"))
    val sb = new StringBuilder
    var totalBytes = 0
    var truncated = false
    var line = reader.readLine()
    while line != null && !truncated do
      val lineBytes = line.length + 1
      if totalBytes + lineBytes > MAX_STDOUT_BYTES then truncated = true // over-cap line dropped; stream closed below
      else
        if sb.nonEmpty then sb.append('\n')
        sb.append(line)
        totalBytes += lineBytes
        line = reader.readLine()
    reader.close()
    (sb.toString, truncated)
  end readWithLimit

  private def sizeLimitMessage: String =
    "Search results exceeded size limit (500KB). Use a more specific path, glob, type, or head_limit to narrow the search."

  private def timeoutMessage(elapsedMs: Long, timeoutMs: Long): String =
    val elapsed = f"${elapsedMs / 1000.0}%.1fs"
    val limit = f"${timeoutMs / 1000.0}%.1fs"
    s"Search timed out after $elapsed (limit $limit): ripgrep was stopped and its process tree was terminated. " +
      "Narrow the search so it can finish: pass a specific `path`, add a `glob` or `type` filter, " +
      "or set output_mode to \"files_with_matches\"."

  /**
   * Actionable error text for rg's exit code 2 diagnostics. Every branch keeps
   * the original stderr verbatim and appends one sentence the agent can act on
   * (parse error / missing path).
   */
  def formatRgError(stderr: String, exitCode: Int): String =
    val raw = if stderr.trim.nonEmpty then stderr.trim else s"rg exited with code $exitCode"
    val lower = stderr.toLowerCase(java.util.Locale.ROOT)
    val hint =
      if lower.contains("regex parse error") || lower.contains("error parsing regex") || lower.contains("unclosed") ||
        lower.contains("unrecognized escape")
      then
        Some(
          "Hint: ripgrep rejected the regex — check unbalanced character classes [] or groups (), " +
            "escape literal quotes/backslashes, or simplify the pattern and retry on a narrower path."
        )
      else if lower.contains("no such file") || lower.contains("could not find") || lower.contains("os error 2") ||
        lower.contains("os error 3") || lower.contains("系统找不到")
      then
        Some(
          "Hint: a searched path does not exist — verify the path with Glob, or omit `path` to search the project root."
        )
      else None
    hint.fold(raw)(h => s"$raw\n$h")

  private final case class TempFiles(
    dir: java.nio.file.Path,
    config: Option[java.nio.file.Path],
    pattern: Option[java.nio.file.Path]
  )

  /**
   * Temp channel for dynamic rg arguments. ripgrep's config file is line-based
   * with NO shell/command-line splitting: each line is one argv element, so
   * quotes, spaces, `|`, `^`, `&`, brackets, CJK and trailing backslashes
   * survive verbatim on every OS (including Windows where Java's ProcessBuilder
   * destroys embedded quotes). Patterns go to a separate `-f` file so no
   * newline escaping is involved; an empty pattern writes one empty line to
   * preserve the "match everything" semantics of `rg ""`.
   */
  private def prepareTempFiles(configLines: List[String], pattern: Option[String]): IO[TempFiles] =
    IO.blocking {
      val dir = java.nio.file.Files.createTempDirectory("stand-rg-")
      val config =
        if configLines.nonEmpty then
          val f = dir.resolve("rg.conf")
          java.nio.file.Files.writeString(f, configLines.mkString("\n") + "\n", StandardCharsets.UTF_8)
          Some(f)
        else None
      val pat = pattern.map { p =>
        val f = dir.resolve("pattern.txt")
        val bytes = if p.isEmpty then "\n".getBytes(StandardCharsets.UTF_8) else p.getBytes(StandardCharsets.UTF_8)
        java.nio.file.Files.write(f, bytes)
        f
      }
      TempFiles(dir, config, pat)
    }

  private def cleanupTempFiles(t: TempFiles): IO[Unit] =
    IO.blocking {
      try
        java.nio.file.Files.deleteIfExists(t.dir.resolve("rg.conf"))
        java.nio.file.Files.deleteIfExists(t.dir.resolve("pattern.txt"))
        java.nio.file.Files.deleteIfExists(t.dir)
      catch case _: Exception => ()
    }.attempt
      .void

  private def closeStdin(proc: Process): IO[Unit] =
    IO.delay {
      try proc.getOutputStream.close()
      catch case _: java.io.IOException => ()
    }

  /**
   * #5497：用 spawn tracker 杀树——root 已退出但子孙仍在（或包装进程已死）
   * 的形态也能收尾；指纹核对/幂等在 ProcessTree 内。
   */
  private def killIfAlive(proc: Process, tracker: ProcessTree.TreeTracker): IO[Unit] =
    ProcessTree.killTracked(tracker).attempt.void

  /**
   * Cancel-safe run of an already-started process:
   *  - stdout/stderr readers and waitFor each run on a blocking thread (started
   *    as fibers) so neither pipe filling nor a stuck child blocks the caller;
   *  - one watchdog covers the whole deadline (read + wait together);
   *  - timeout or fiber cancellation kills the whole process tree;
   *  - stdin is closed before anything else (rg falls back to stdin when no
   *    path is present — that was the permanent hang).
   */
  private def runStartedProcess(
    proc: Process,
    tracker: ProcessTree.TreeTracker,
    unregister: IO[Unit],
    timeoutMs: Long,
    truncateOnOverflow: Boolean,
    startedAtNanos: Long
  ): IO[Either[ToolError, (String, String, Int, Boolean)]] =
    val timedOut = new AtomicBoolean(false)
    val watchdog =
      IO.sleep(timeoutMs.millis) *>
        IO.delay(timedOut.set(true)) *>
        killIfAlive(proc, tracker)
    IO.uncancelable { poll =>
      for
        outF <- IO.blocking(readWithLimit(proc.getInputStream)).attempt.start
        errF <- IO.blocking(readWithLimit(proc.getErrorStream)).attempt.start
        waitF <- IO.blocking(proc.waitFor()).attempt.start
        watchdogF <- watchdog.start
        result <- poll(collectResult(outF, errF, waitF, timedOut, startedAtNanos, timeoutMs, truncateOnOverflow))
          .guarantee(
            watchdogF.cancel.timeout(3.seconds).attempt.void *>
              killIfAlive(proc, tracker) *>
              unregister.attempt.void *>
              outF.cancel.timeout(2.seconds).attempt.void *>
              errF.cancel.timeout(2.seconds).attempt.void *>
              waitF.cancel.timeout(2.seconds).attempt.void
          )
      yield result
    }

  private def collectResult(
    outF: cats.effect.Fiber[IO, Throwable, Either[Throwable, (String, Boolean)]],
    errF: cats.effect.Fiber[IO, Throwable, Either[Throwable, (String, Boolean)]],
    waitF: cats.effect.Fiber[IO, Throwable, Either[Throwable, Int]],
    timedOut: AtomicBoolean,
    startedAtNanos: Long,
    timeoutMs: Long,
    truncateOnOverflow: Boolean
  ): IO[Either[ToolError, (String, String, Int, Boolean)]] =
    for
      outR <- outF.joinWithNever
      errR <- errF.joinWithNever
      waitR <- waitF.joinWithNever
    yield
      val elapsedMs = (System.nanoTime() - startedAtNanos) / 1_000_000L
      if timedOut.get() then Left(ToolError(timeoutMessage(elapsedMs, timeoutMs)))
      else
        outR match
          case Left(e) =>
            Left(ToolError(s"Failed to read rg output: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}"))
          case Right((stdout, truncated)) =>
            if truncated && !truncateOnOverflow then Left(ToolError(sizeLimitMessage))
            else
              waitR match
                case Left(e) =>
                  Left(ToolError(s"Failed to wait for rg: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}"))
                case Right(exitCode) =>
                  val stderr = errR.getOrElse(("", false))._1
                  Right((stdout, stderr, exitCode, truncated))

  private def runProcessIO(
    executable: String,
    finalArgs: List[String],
    workDir: String,
    processCwd: Option[String],
    truncateOnOverflow: Boolean,
    configPath: Option[java.nio.file.Path],
    timeoutMs: Long,
    sessionId: Option[String]
  ): IO[Either[ToolError, (String, String, Int, Boolean)]] =
    val pb = new ProcessBuilder((executable :: finalArgs)*)
    // 显式 processCwd 已在调用方 fail-closed 校验；仅当 processCwd=None（GrepTool
    // 搜索根由 rg 位置参数承担）时，若 workDir 是有效目录则设 cwd，否则交给父进程 cwd。
    val cwd = new File(processCwd.getOrElse(workDir))
    if cwd.isDirectory then pb.directory(cwd)
    configPath.foreach(p => pb.environment().put("RIPGREP_CONFIG_PATH", p.toString))
    val startedAt = System.nanoTime()
    IO.blocking(pb.start()).attempt.flatMap {
      case Left(e) =>
        IO.pure(Left(ToolError(s"Failed to run rg: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}")))
      case Right(proc) =>
        val tracker = ProcessTree.newTracker(proc)
        IO.uncancelable { poll =>
          val body =
            closeStdin(proc) *>
              // 进程启动即关 stdin；随后登记进会话活动表，让 restart/Stop 的
              // killSessionProcesses 也能直接回收该 rg 进程树（与 fiber 取消双保险）。
              ShellSession
                .registerAuxiliaryProcess(sessionId, proc)
                .handleErrorWith(_ => IO.pure(IO.unit))
                .flatMap { unregister =>
                  runStartedProcess(proc, tracker, unregister, timeoutMs, truncateOnOverflow, startedAt)
                }
          poll(body).guarantee(killIfAlive(proc, tracker))
        }
    }

  /**
   * Tool-facing cancellable runner. Dynamic arguments that contain user text
   * must be passed through `configLines` (rg flags, one per line — e.g.
   * `--glob=...`, `--type=...`) and `pattern` (written to a temp file and
   * passed as `-f <file>`), never through Windows argv.
   */
  def runRgIO(
    args: List[String],
    workDir: String,
    processCwd: Option[String] = None,
    truncateOnOverflow: Boolean = false,
    sessionId: Option[String] = None,
    configLines: List[String] = Nil,
    pattern: Option[String] = None
  ): IO[Either[ToolError, (String, String, Int, Boolean)]] =
    runRgWithPathIO(args, workDir, processCwd, truncateOnOverflow, resolveRgPath, sessionId, configLines, pattern)

  /**
   * Run rg with the given args. Returns (stdout, stderr, exitCode, stdoutTruncated)
   * or a ToolError. Enforces 60s timeout and 500KB output limit.
   *
   * @param processCwd process working directory for rg (default: workDir). GlobTool
   *                   passes the search root and searches "." so rg's gitignore-style
   *                   glob anchoring resolves against the search root, not the
   *                   absolute-path prefix (single-segment wildcard patterns can
   *                   never match an absolute user-prefix).
   * @param truncateOnOverflow false (Grep): stdout over the limit stays a hard
   *                   ToolError. true (Glob): stdout is truncated at the limit and
   *                   stdoutTruncated=true is returned instead. stderr over the
   *                   limit is always truncated (diagnostic stream only).
   */
  def runRg(
    args: List[String],
    workDir: String,
    processCwd: Option[String] = None,
    truncateOnOverflow: Boolean = false
  ): Either[ToolError, (String, String, Int, Boolean)] =
    runRgWithPathIO(args, workDir, processCwd, truncateOnOverflow, resolveRgPath).unsafeRunSync()

  /** Test seam: resolve the executable in the caller, leaving production resolution unchanged. */
  private[tools] def runRgWithPath(
    args: List[String],
    workDir: String,
    processCwd: Option[String],
    truncateOnOverflow: Boolean,
    rgPath: Option[String]
  ): Either[ToolError, (String, String, Int, Boolean)] =
    runRgWithPathIO(args, workDir, processCwd, truncateOnOverflow, rgPath).unsafeRunSync()

  /** Cancellable core with an explicit executable seam (also drives spec fixtures). */
  private[tools] def runRgWithPathIO(
    args: List[String],
    workDir: String,
    processCwd: Option[String],
    truncateOnOverflow: Boolean,
    rgPath: Option[String],
    sessionId: Option[String] = None,
    configLines: List[String] = Nil,
    pattern: Option[String] = None
  ): IO[Either[ToolError, (String, String, Int, Boolean)]] =
    rgPath match
      case None => IO.pure(Left(ToolError(notFoundMessage)))
      case Some(rgPath) =>
        val cwdCheck: Either[ToolError, Unit] = processCwd match
          case Some(explicitDir) =>
            val explicitFile = new File(explicitDir)
            if !explicitFile.exists() then
              Left(
                ToolError(
                  s"Search path does not exist: ${explicitFile.getPath}. " +
                    "Verify the path (for example with Glob), or omit `path` to search the project root."
                )
              )
            else if !explicitFile.isDirectory then
              Left(
                ToolError(
                  s"Search path is not a directory: ${explicitFile.getPath}. " +
                    "Pass a directory (or the project root); to search a single file pass its parent directory with a glob filter."
                )
              )
            else Right(())
          case None => Right(())
        cwdCheck match
          case Left(err) => IO.pure(Left(err))
          case Right(_) =>
            prepareTempFiles(configLines, pattern).flatMap { temp =>
              val finalArgs = temp.pattern.fold(args)(p => List("-f", p.toString) ++ args)
              runProcessIO(
                rgPath,
                finalArgs,
                workDir,
                processCwd,
                truncateOnOverflow,
                temp.config,
                timeoutMillis,
                sessionId
              ).guarantee(cleanupTempFiles(temp))
            }

end RgHelper
