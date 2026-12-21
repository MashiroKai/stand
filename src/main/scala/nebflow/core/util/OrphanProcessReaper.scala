package nebflow.core.util

import cats.effect.IO
import io.circe.parser.parse
import nebflow.shared.{NebflowLogger, PathUtil}

import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.TimeUnit

import scala.concurrent.duration.*

/**
 * Narrow, engine-scoped orphan process reaper (2026-12-19 14-grep incident).
 *
 * Why this exists: on Windows + Git Bash (MSYS), a search child (`grep.exe`)
 * can end up with a dead Win32 ParentProcessId after its wrapper shell exits
 * (#5497 has the forensics and the spawn-tracker fix for live tasks).  Children
 * spawned BEFORE that fix — or wrappers lost to a crash — have no tracker left,
 * so they keep burning CPU until someone kills them by hand.  The author asked
 * for a startup + periodic sweep with criteria narrow enough that a false kill
 * is worse than a miss ("宁漏勿错杀").
 *
 * Criteria (all must hold, see [[selectCandidates]]):
 *   1. executable basename is a search tool (`grep`/`egrep`/`fgrep`/`rg`/`findstr`);
 *      build tools are NOT in this allowlist — killing a running sbt/JVM would
 *      destroy work, and the heavy-quota governor owns that class instead;
 *   2. its parent pid is absent from the current process snapshot (true orphan);
 *   3. it is at least `minAgeMs` old (default 5 min) so a just-finished shell's
 *      child that is still flushing output is never raced;
 *   4. its command line references an engine-owned tree: a configured root
 *      (data root / working directory, including the MSYS `/c/...` spelling) or
 *      an engine-brand path segment (`.stand`, `stand-data`, `stand-tmp`);
 *   5. never pid <= 4, never the current process, and the process fingerprint
 *      (start instant + command line) is re-verified right before the per-PID
 *      tree kill so PID reuse cannot hit an unrelated process.
 *
 * No kill-by-name: every kill is `ProcessTree.killProcessTreeNow(pid)` after
 * the fingerprint check.  Every sweep logs its scanned/candidate/reaped counts.
 */
object OrphanProcessReaper:

  private val log: NebflowLogger = NebflowLogger.forName("stand.core.util.OrphanProcessReaper")

  final case class RawProcess(
    pid: Long,
    ppid: Long,
    name: String,
    commandLine: String,
    startedAtMs: Long
  )

  final case class EngineRoots(normalizedPaths: List[String])

  final case class ReapAction(
    pid: Long,
    name: String,
    startedAtMs: Long,
    commandLine: String,
    reason: String
  )

  final case class ReapReport(
    scanned: Int,
    candidates: Int,
    reaped: List[ReapAction],
    skipped: List[String]
  )

  /** Search-only allowlist (basename, lowercase, `.exe` stripped). */
  private val SearchExecutables: Set[String] = Set("grep", "egrep", "fgrep", "rg", "findstr")

  /** Engine-brand path segment; `.stand` is the workspace/state dir, `stand-data` /
    * `stand-tmp` are the data/temp roots used by engine-side worktrees. */
  private val BrandPathSegmentRe =
    """(?i)(?:^|[/\s"'=])(?:\.stand|stand-data|stand-tmp)(?=$|[/\s"'])""".r

  def normalizePath(raw: String): String =
    Option(raw)
      .getOrElse("")
      .trim
      .stripPrefix("\"")
      .stripSuffix("\"")
      .replace('\\', '/')
      .toLowerCase(Locale.ROOT)

  private def msysVariants(norm: String): List[String] =
    if norm.length >= 3 && norm.charAt(1) == ':' && norm.charAt(2) == '/' then
      List(norm, "/" + norm.charAt(0) + norm.drop(2))
    else List(norm)

  /** Roots known to this engine process: the data root and the working directory. */
  def defaultRoots: EngineRoots =
    val candidates = List(
      PathUtil.dataRoot.toString,
      Option(System.getProperty("user.dir")).getOrElse("")
    ).filter(_.trim.nonEmpty)
    EngineRoots(candidates.flatMap(s => msysVariants(normalizePath(s))).distinct)

  def isSearchExecutable(name: String): Boolean =
    val n = normalizePath(name)
    val base = n.split('/').lastOption.getOrElse(n).stripSuffix(".exe")
    SearchExecutables.contains(base)

  def referencesEngineTree(commandLine: String, roots: EngineRoots): Boolean =
    val norm = normalizePath(commandLine)
    if norm.isEmpty then false
    else
      val byRoot = roots.normalizedPaths.exists { r =>
        val root = r.stripSuffix("/")
        root.nonEmpty && norm.contains(root)
      }
      byRoot || BrandPathSegmentRe.findFirstIn(norm).isDefined

  def isDeadParent(ppid: Long, alivePids: Set[Long]): Boolean =
    ppid <= 0 || !alivePids.contains(ppid)

  /** Pure selection predicate — the unit-test surface for "宁漏勿错杀". */
  def selectCandidates(
    procs: Seq[RawProcess],
    roots: EngineRoots,
    nowMs: Long,
    minAgeMs: Long,
    selfPid: Long,
    maxCandidates: Int = 64
  ): List[RawProcess] =
    val alive = procs.iterator.map(_.pid).toSet
    procs.iterator
      .filter { p =>
        p.pid > 4 &&
        p.pid != selfPid &&
        isSearchExecutable(p.name) &&
        isDeadParent(p.ppid, alive) &&
        p.startedAtMs > 0 &&
        nowMs - p.startedAtMs >= minAgeMs &&
        referencesEngineTree(p.commandLine, roots)
      }
      .toList
      .sortBy(_.startedAtMs)
      .take(maxCandidates)

  /** Re-read the live handle and confirm it is still the same process (PID reuse guard). */
  private[util] def stillSameProcess(p: RawProcess): Boolean =
    val opt = ProcessHandle.of(p.pid)
    if !opt.isPresent then false
    else
      val h = opt.get()
      if !h.isAlive then false
      else
        val info = h.info()
        val si = info.startInstant()
        val startOk =
          if !si.isPresent || p.startedAtMs <= 0 then true
          else math.abs(si.get().toEpochMilli - p.startedAtMs) <= 1500L
        if !startOk then false
        else
          val cl = info.commandLine()
          if cl.isPresent && p.commandLine.nonEmpty then cl.get().trim == p.commandLine.trim
          else true

  private val WinSnapshotScript: String =
    """$ErrorActionPreference='SilentlyContinue'; @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid=[int64]$_.ProcessId; ppid=[int64]$_.ParentProcessId; name=[string]$_.Name; cmd=[string]$_.CommandLine; startedMs= if($_.CreationDate){ [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } else { [int64]0 } } }) | ConvertTo-Json -Compress -Depth 3"""

  private def runCapture(args: Seq[String], timeoutMs: Long): Option[String] =
    try
      val pb = new ProcessBuilder(args*)
      pb.redirectErrorStream(true)
      val proc = pb.start()
      try
        val done = proc.waitFor(timeoutMs, TimeUnit.MILLISECONDS)
        if !done then
          proc.destroyForcibly()
          None
        else
          val bytes = proc.getInputStream.readAllBytes()
          proc.getInputStream.close()
          Some(new String(bytes, StandardCharsets.UTF_8))
      finally
        try proc.getInputStream.close()
        catch case _: Exception => ()
    catch case _: Exception => None

  private def parseSnapshotJson(json: String): List[RawProcess] =
    parse(json).toOption match
      case None => Nil
      case Some(j) =>
        val items = j.asArray.getOrElse(List(j))
        items.flatMap { item =>
          val c = item.hcursor
          for
            pid <- c.get[Long]("pid").toOption
            ppid <- c.get[Long]("ppid").toOption
          yield RawProcess(
            pid = pid,
            ppid = ppid,
            name = c.get[String]("name").getOrElse(""),
            commandLine = c.get[String]("cmd").getOrElse(""),
            startedAtMs = c.get[Long]("startedMs").getOrElse(0L)
          )
        }.toList

  private def snapshotWindows(): List[RawProcess] =
    val root = sys.env.getOrElse("SystemRoot", "C:\\Windows")
    val trusted = s"$root\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
    val exe =
      if new java.io.File(trusted).isFile then trusted
      else {
        val system32 = s"$root\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
        if new java.io.File(system32).isFile then system32 else "powershell"
      }
    runCapture(Seq(exe, "-NoProfile", "-NonInteractive", "-Command", WinSnapshotScript), 20000L)
      .toList
      .flatMap(parseSnapshotJson)

  private def snapshotPosix(nowMs: Long): List[RawProcess] =
    runCapture(Seq("ps", "-A", "-o", "pid=,ppid=,etimes=,comm=,args="), 5000L)
      .toList
      .flatMap(_.linesIterator)
      .flatMap { line =>
        val parts = line.trim.split("\\s+", 5)
        if parts.length >= 4 then
          for
            pid <- parts(0).toLongOption
            ppid <- parts(1).toLongOption
            et <- parts(2).toLongOption
          yield RawProcess(
            pid = pid,
            ppid = ppid,
            name = parts(3),
            commandLine = if parts.length >= 5 then parts(4) else parts(3),
            startedAtMs = nowMs - et * 1000L
          )
        else None
      }
      .toList

  private def snapshot(nowMs: Long): List[RawProcess] =
    val os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT)
    if os.contains("windows") then snapshotWindows()
    else snapshotPosix(nowMs)

  /**
   * One sweep: snapshot -> narrow predicate -> re-verify fingerprint -> per-PID
   * tree kill.  Safe to call from specs with a temp `roots` (no real process
   * should match when roots point at a non-existent directory).
   */
  def runOnce(
    roots: EngineRoots = defaultRoots,
    minAgeMs: Long = 5 * 60 * 1000L,
    selfPid: Long = ProcessHandle.current().pid(),
    maxCandidates: Int = 64
  ): IO[ReapReport] =
    IO.blocking {
      val now = System.currentTimeMillis()
      val procs = snapshot(now)
      val candidates = selectCandidates(procs, roots, now, minAgeMs, selfPid, maxCandidates)
      val skipped = scala.collection.mutable.ListBuffer.empty[String]
      val reaped = scala.collection.mutable.ListBuffer.empty[ReapAction]
      candidates.foreach { p =>
        if !stillSameProcess(p) then skipped += s"pid=${p.pid} fingerprint-changed"
        else
          try
            ProcessTree.killProcessTreeNow(p.pid)
            val opt = ProcessHandle.of(p.pid)
            val gone = !opt.isPresent || !opt.get().isAlive
            reaped += ReapAction(p.pid, p.name, p.startedAtMs, p.commandLine, "dead-parent-search-orphan")
            log.infoSync(
              s"orphan-reaper: reaped pid=${p.pid} name=${p.name} gone=$gone cmd=${p.commandLine.take(160)}"
            )
          catch
            case e: Throwable =>
              skipped += s"pid=${p.pid} kill-failed=${e.getClass.getSimpleName}"
      }
      if procs.isEmpty then log.warnSync("orphan-reaper: process snapshot empty (skip this sweep)")
      ReapReport(procs.size, candidates.size, reaped.toList, skipped.toList)
    }.handleErrorWith { e =>
      log.warn(s"orphan-reaper sweep failed: ${e.getMessage}").map { _ =>
        ReapReport(0, 0, Nil, List(Option(e.getMessage).getOrElse(e.getClass.getSimpleName)))
      }
    }

  /**
   * Startup + periodic loop (caller starts it as a background fiber).
   *
   * NOTE: recursion leg must be lazy (`IO.defer`) — `*>` evaluates its right operand
   * strictly, so a bare `*> next` self-reference recurses infinitely while BUILDING the
   * IO description: the boot wiring (GatewayMain background leg, after warmup) died with
   * StackOverflowError ~2s after phase=ready and took the JVM down (exit 1) — #5679,
   * same bug class as EventTaskService.spoolLoop / PerceptionService.sweepLoop/spoolLoop
   * (introduced 53afe2828, new since the in-service build; found by real empty-home boot
   * after the spoolLoop fix unblocked the earlier crash). Semantics unchanged:
   * runOnce → sleep interval → repeat.
   */
  def loop(
    roots: EngineRoots = defaultRoots,
    interval: FiniteDuration = 10.minutes,
    minAgeMs: Long = 5 * 60 * 1000L
  ): IO[Unit] =
    def next: IO[Unit] =
      runOnce(roots, minAgeMs).attempt.void *> IO.sleep(interval) *> IO.defer(next)
    next

end OrphanProcessReaper
