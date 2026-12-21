package nebflow.core.util

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.util.concurrent.{ConcurrentHashMap, Executors, ScheduledExecutorService, TimeUnit}

import scala.jdk.CollectionConverters.*
import scala.jdk.StreamConverters.*

object ProcessTree:

  private val log: NebflowLogger = NebflowLogger.forName("stand.core.util.ProcessTree")

  /** Host OS name, read once — the single input of [[platformPlan]]. */
  private val hostOsName: String = System.getProperty("os.name", "")

  /**
   * Tree-kill plan. Pure function of the OS name so every leg is testable off
   * platform (T6 red spec pins all three).
   */
  private[util] sealed trait Plan

  private[util] object Plan:
    /**
     * Windows: `taskkill /F /T /PID <pid>` PLUS MSYS process-tree/group sweep
     * (see [[TreeTracker]] and [[refreshTrackerBlocking]]).
     *
     * `ProcessHandle.destroy()/destroyForcibly()` is `TerminateProcess` on a
     * single pid — a reparented grandchild escapes. `taskkill /T` walks the
     * Win32 PPID chain, which is ALSO blind to MSYS/Git-Bash descendants:
     * Cygwin's `exec` creates a fresh Windows process and exits the previous
     * one, so every `grep.exe`/`sleep.exe`/`bash.exe` child is left with a
     * ParentProcessId that already points at a dead transient stub (empirical
     * repro 2026-12-19, ledger #5497: `taskkill /F /T` killed the wrapper
     * chain but left `sleep` and all `grep -v` pipeline members running with
     * dead PPIDs). The Windows leg therefore adds:
     *   - MSYS PGID/POSIX-PPID closure read from Git Bash's `/proc` (the shell
     *     writes `$$` to a side-channel file at script entry);
     *   - per-PID kill after verifying the recorded creation-time/command
     *     fingerprint (never by process name);
     *   - `kill -9 -<pgid>` inside the task's own MSYS process group.
     */
    case object TaskKill extends Plan

    /**
     * macOS/darwin: the historical TERM → 5s → KILL escalation, with a
     * SIGSTOP freeze inserted between the "decide to hard-kill" moment and the
     * SIGKILL so nothing can fork while the tree is being resolved.
     */
    case object SignalStopThenKill extends Plan

    /** POSIX default: the historical TERM → 5s → KILL → resweep, unchanged. */
    case object TermThenKill extends Plan

  end Plan

  private[util] def platformPlan(osName: String): Plan =
    val n = Option(osName).getOrElse("").toLowerCase(java.util.Locale.ROOT)
    if n.contains("windows") then Plan.TaskKill
    else if n.contains("mac") || n.contains("darwin") then Plan.SignalStopThenKill
    else Plan.TermThenKill

  /** Single point of Windows detection — everything else asks this. */
  private[util] val isWindows: Boolean = platformPlan(hostOsName) == Plan.TaskKill

  private val hostPlan: Plan = platformPlan(hostOsName)

  /**
   * Absolute path of the trusted `taskkill.exe`. Never resolved through PATH:
   * an earlier PATH entry could shadow `taskkill.exe` and we would execute
   * whatever it points at with our privileges (pi `utils/shell.ts` / Cline
   * convention: "use the trusted System32 executable so cleanup does not
   * depend on PATH").
   */
  private[util] def taskkillPath: String =
    val systemRoot = sys.env.getOrElse("SystemRoot", "C:\\Windows")
    val exe = new java.io.File(new java.io.File(systemRoot, "System32"), "taskkill.exe")
    // SystemRoot is drive-absolute on Windows; the fallback keeps it absolute
    // even if some environment reported a relative root.
    if exe.isAbsolute then exe.getPath else exe.getAbsolutePath

  /**
   * `taskkill` argument vector: `/F` (force) + `/T` (whole tree — the point:
   * reparented descendants die with the root) + `/PID`.
   */
  private[util] def taskkillArgs(pid: Long): Seq[String] =
    Seq(taskkillPath, "/F", "/T", "/PID", pid.toString)

  // ------------------------------------------------------------------
  // #5497 (2026-12-19): descendant fingerprint tracking (Windows MSYS safe)
  // ------------------------------------------------------------------

  /** Immutable process identity: PID + creation instant (ms) + executable. */
  final case class ProcessFingerprint(pid: Long, startedAtMs: Long, command: String)

  /** How to invoke the MSYS/Git-Bash helper used for `/proc` scans and group kills. */
  final case class MsysBash(path: String, loginShell: Boolean)

  /**
   * Per-spawn descendant tracker.
   *
   * Registered on the task record ([[nebflow.core.tools.JobHealth.tracker]]) at
   * spawn time and shared by cancel / timeout / release / session-finish paths.
   * Holds the fingerprints of every PID observed as a descendant of this spawn
   * (Win32 handle descendants + MSYS `/proc` PGID/POSIX-PPID closure) and the
   * MSYS process-group id of the shell. A kill never trusts a bare PID: the
   * fingerprint is verified again right before the kill.
   */
  final class TreeTracker private[util] (
    val rootPid: Long,
    val msys: Option[MsysBash],
    val pgidFile: Option[java.nio.file.Path]
  ):
    private val knownMap = new ConcurrentHashMap[Long, ProcessFingerprint]()
    @volatile private[util] var pgidValue: Long = 0L
    @volatile private[util] var rootCypidValue: Long = 0L

    def record(fp: ProcessFingerprint): Unit =
      if fp != null && fp.pid > 0 then knownMap.put(fp.pid, fp)

    def fingerprints: List[ProcessFingerprint] =
      knownMap.values().asScala.toList.sortBy(_.pid)

    /** MSYS process-group id resolved for this task (0 = not an MSYS spawn). */
    def pgid: Long = pgidValue

    /** MSYS cygwin pid of the shell (the value written by `echo $$`). */
    def rootCypid: Long = rootCypidValue

    def knownPids: Set[Long] = fingerprints.iterator.map(_.pid).toSet

    private[util] def updateSeeds(cyp: Long, pg: Long): Unit =
      if cyp > 0 then rootCypidValue = cyp
      if pg > 0 then pgidValue = pg

  end TreeTracker

  /** Resolve a PID's handle if the process table still knows it. */
  private def handleOf(pid: Long): Option[ProcessHandle] =
    if pid <= 0 then None
    else
      val opt = ProcessHandle.of(pid)
      if opt.isPresent then Some(opt.get()) else None

  /** Fingerprint of a live handle (startInstant is the identity anchor). */
  private def fingerprintOfHandle(h: ProcessHandle): ProcessFingerprint =
    val info = h.info()
    val started =
      val si = info.startInstant()
      if si.isPresent then si.get().toEpochMilli else -1L
    val cmd =
      val c = info.command()
      if c.isPresent then c.get() else ""
    ProcessFingerprint(h.pid(), started, cmd)

  /**
   * Does the live handle still denote the SAME process as the fingerprint?
   * Start instant is checked when both sides have it (the normal Windows case);
   * otherwise fall back to executable identity.
   */
  private def matchesFingerprint(h: ProcessHandle, fp: ProcessFingerprint): Boolean =
    if fp == null || !h.isAlive then false
    else
      val info = h.info()
      val si = info.startInstant()
      if fp.startedAtMs > 0 then
        if si.isPresent then si.get().toEpochMilli == fp.startedAtMs
        else
          val c = info.command()
          fp.command.nonEmpty && c.isPresent && c.get() == fp.command
      else
        val c = info.command()
        fp.command.nonEmpty && c.isPresent && c.get() == fp.command

  private def stillMatches(fp: ProcessFingerprint): Boolean =
    handleOf(fp.pid).exists(h => matchesFingerprint(h, fp))

  private def recordHandle(tracker: TreeTracker, h: ProcessHandle): Unit =
    try if h != null && h.isAlive then tracker.record(fingerprintOfHandle(h))
    catch case _: Exception => ()

  private def recordPid(tracker: TreeTracker, pid: Long): Unit =
    handleOf(pid).foreach(h => recordHandle(tracker, h))

  /** Create a tracker for a freshly started process. */
  def newTracker(
    root: Process,
    msys: Option[MsysBash] = None,
    pgidFile: Option[java.nio.file.Path] = None
  ): TreeTracker =
    val pid = if root != null then root.pid() else 0L
    val t = new TreeTracker(pid, msys, pgidFile)
    if root != null then
      try recordHandle(t, root.toHandle)
      catch case _: Exception => ()
    t

  def newTracker(
    rootPid: Long,
    msys: Option[MsysBash],
    pgidFile: Option[java.nio.file.Path]
  ): TreeTracker =
    val t = new TreeTracker(rootPid, msys, pgidFile)
    handleOf(rootPid).foreach(h => recordHandle(t, h))
    t

  /**
   * Is this spawn an MSYS/Git-Bash shell? Only then do we pay for the `/proc`
   * helper; native Windows executables (rg.exe, external executors) keep the
   * Win32 PPID tree (which is reliable for native parents) and skip MSYS work.
   */
  private def resolveMsysBash(root: ProcessHandle): Option[MsysBash] =
    if !isWindows then None
    else
      val fromRoot =
        try
          val info = root.info()
          val c = info.command()
          if c.isPresent then
            val p = c.get()
            val low = p.toLowerCase(java.util.Locale.ROOT)
            if low.endsWith("bash.exe") || low.endsWith("sh.exe") then Some(MsysBash(p, p.contains("\\app\\git\\")))
            else None
          else None
        catch case _: Exception => None
      fromRoot.orElse {
        // No usable command on the root handle — only fall back when the
        // process looks like a shell name, never for arbitrary native exes.
        val rootName =
          try root.info().command().map(_.toLowerCase(java.util.Locale.ROOT)).orElse("")
          catch case _: Exception => ""
        if rootName.contains("bash") || rootName.contains("sh.exe") then
          val candidates = scala.collection.mutable.ListBuffer.empty[String]
          nebflow.core.InstallLayout.bundledBash.foreach(candidates += _)
          val progFiles = sys.env.getOrElse("ProgramFiles", "C:\\Program Files")
          candidates += s"$progFiles\\Git\\bin\\bash.exe"
          candidates += s"$progFiles\\Git\\usr\\bin\\bash.exe"
          candidates
            .find(p => new java.io.File(p).isFile)
            .map(p => MsysBash(p, p.contains("\\app\\git\\")))
        else None
      }

  private val MsysScanScript: String =
    """for d in /proc/[0-9]*; do
      |  p=${d#/proc/}
      |  if [ -r "$d/stat" ]; then
      |    IFS= read -r pg < "$d/pgid" 2>/dev/null || pg=
      |    IFS= read -r pp < "$d/ppid" 2>/dev/null || pp=
      |    IFS= read -r wp < "$d/winpid" 2>/dev/null || wp=
      |    if [ -n "$pg" ] && [ -n "$pp" ] && [ -n "$wp" ]; then
      |      printf '%s|%s|%s|%s\n' "$p" "$pp" "$pg" "$wp"
      |    fi
      |  fi
      |done
      |""".stripMargin

  private final case class MsysRow(cyp: Long, ppid: Long, pgid: Long, winpid: Long)

  /** Run a small script inside the same MSYS installation (stdin-fed, quoted-safe). */
  private def runMsysScript(msys: MsysBash, script: String, timeoutMs: Long): Option[String] =
    var outFile: java.nio.file.Path = null
    try
      outFile = java.nio.file.Files.createTempFile("stand-msys-probe-", ".out")
      val args = if msys.loginShell then List(msys.path, "-l", "-s") else List(msys.path, "-s")
      val pb = new ProcessBuilder(args*)
      if msys.loginShell then pb.environment().put("MSYSTEM", "MINGW64")
      pb.redirectInput(ProcessBuilder.Redirect.PIPE)
      pb.redirectOutput(outFile.toFile)
      pb.redirectError(ProcessBuilder.Redirect.DISCARD)
      val proc = pb.start()
      try
        val os = proc.getOutputStream
        os.write(script.getBytes(StandardCharsets.UTF_8))
        os.close()
      catch case _: java.io.IOException => ()
      val done = proc.waitFor(timeoutMs, TimeUnit.MILLISECONDS)
      if !done then proc.destroyForcibly()
      val bytes = java.nio.file.Files.readAllBytes(outFile)
      Some(new String(bytes, StandardCharsets.UTF_8))
    catch case _: Exception => None
    finally
      if outFile != null then
        try java.nio.file.Files.deleteIfExists(outFile)
        catch case _: Exception => ()

  private def scanMsysTable(msys: MsysBash): List[MsysRow] =
    runMsysScript(msys, MsysScanScript, 5000L).toList.flatMap(_.linesIterator).flatMap { line =>
      val parts = line.trim.split("\\|")
      if parts.length == 4 then
        for
          cyp <- parts(0).toLongOption
          pp <- parts(1).toLongOption
          pg <- parts(2).toLongOption
          wp <- parts(3).toLongOption
        yield MsysRow(cyp, pp, pg, wp)
      else None
    }

  private def readLongFile(p: java.nio.file.Path): Option[Long] =
    try
      val raw = new String(java.nio.file.Files.readAllBytes(p), StandardCharsets.UTF_8).trim
      raw.toLongOption
    catch case _: Exception => None

  /**
   * Refresh the tracker: enumerate handle descendants and (on Windows) the
   * MSYS PGID/POSIX-PPID closure from `/proc`, recording a fingerprint for
   * every live member. Returns the MSYS process-group ids found in the closure
   * (empty on non-Windows / non-MSYS).
   */
  private def refreshTrackerBlocking(tracker: TreeTracker, root: Option[ProcessHandle]): List[Long] =
    val liveRoot = root.filter(_.isAlive)
    liveRoot.foreach { h =>
      recordHandle(tracker, h)
      try h.descendants().toScala(List).foreach(ch => recordHandle(tracker, ch))
      catch case _: Exception => ()
    }
    if !isWindows then Nil
    else
      tracker.msys match
        case None => Nil
        case Some(msys) =>
          val table = scanMsysTable(msys)
          if table.isEmpty then Nil
          else
            val fileCyp = tracker.pgidFile.flatMap(readLongFile).filter(_ > 0)
            val seedCypids = scala.collection.mutable.LinkedHashSet.empty[Long]
            val seedPgids = scala.collection.mutable.LinkedHashSet.empty[Long]
            fileCyp.foreach(seedCypids += _)
            if tracker.rootCypidValue > 0 then seedCypids += tracker.rootCypidValue
            if tracker.pgidValue > 0 then seedPgids += tracker.pgidValue
            val rootWinPids: Set[Long] =
              ((tracker.rootPid :: root.toList
                .flatMap { h =>
                  try h :: h.descendants().toScala(List)
                  catch case _: Exception => Nil
                }
                .map(_.pid()))).filter(_ > 0).toSet
            table.foreach { r =>
              if rootWinPids.contains(r.winpid) then
                seedCypids += r.cyp
                if r.pgid > 0 then seedPgids += r.pgid
            }
            // `$$` written by the shell: if its /proc row is still present,
            // take the authoritative pgid; if the shell already exited, its
            // cygwin pid IS the process-group id (session leader).
            fileCyp.foreach { c =>
              table.find(_.cyp == c) match
                case Some(r) =>
                  if r.pgid > 0 then seedPgids += r.pgid
                case None => seedPgids += c
            }
            if seedPgids.nonEmpty then
              val primaryPg = seedPgids.find(_ > 1).getOrElse(0L)
              val primaryCyp = fileCyp.orElse(seedCypids.find(_ > 0)).getOrElse(0L)
              tracker.updateSeeds(primaryCyp, primaryPg)
            val included = scala.collection.mutable.Set.empty[Long]
            table.foreach { r =>
              if seedCypids.contains(r.cyp) || (r.pgid > 0 && seedPgids.contains(r.pgid)) then included += r.cyp
            }
            var changed = true
            while changed do
              changed = false
              table.foreach { r =>
                if !included.contains(r.cyp) && included.contains(r.ppid) then
                  included += r.cyp
                  changed = true
              }
            val rows = table.filter(r => included.contains(r.cyp))
            rows.foreach(r => recordPid(tracker, r.winpid))
            rows.map(_.pgid).filter(_ > 1).distinct

  /** Public IO face: capture the current descendant set into the tracker. */
  def refresh(tracker: TreeTracker): IO[Unit] =
    IO.blocking {
      refreshTrackerBlocking(tracker, handleOf(tracker.rootPid))
      ()
    }

  /**
   * 启动任务时登记快照差集（#5497）：spawn 后短延迟抓一次后代 PID 集，
   * 把命令行/创建时间指纹写进任务记录（[[TreeTracker.fingerprints]]）。
   * 单线程后台调度，零 fiber 生命周期负担；任务很快结束时文件已被回收，
   * 扫描自然 no-op。
   */
  def recordInitialSnapshot(tracker: TreeTracker, delayMs: Long = 300L): Unit =
    try
      snapshotScheduler.schedule(
        new Runnable:
          def run(): Unit =
            try refreshTrackerBlocking(tracker, handleOf(tracker.rootPid))
            catch case _: Throwable => ()
        ,
        delayMs,
        TimeUnit.MILLISECONDS
      )
      ()
    catch case _: Throwable => ()

  private lazy val snapshotScheduler: ScheduledExecutorService =
    Executors.newSingleThreadScheduledExecutor { r =>
      val t = new Thread(r, "stand-process-tree-snapshot")
      t.setDaemon(true)
      t
    }

  private def runMsysKillGroup(msys: MsysBash, pgid: Long): Unit =
    if pgid > 1 then
      val script = s"kill -9 -- -$pgid 2>/dev/null; exit 0\n"
      runMsysScript(msys, script, 4000L)

  private def killFingerprint(fp: ProcessFingerprint): Unit =
    handleOf(fp.pid).foreach { h =>
      if h.isAlive && matchesFingerprint(h, fp) then h.destroyForcibly()
    }

  /**
   * Kill a process and all its descendants.
   *
   * #22 (2026-08-19, 20:35 Backend incident): the old single-snapshot kill
   * missed grandchildren — `descendants()` is unreliable for deep trees on
   * macOS (sbt → sh → java, as shell.scala's own CPU sampler notes), and any
   * child forked AFTER the snapshot (or surviving SIGTERM while the parent
   * exits and it gets reparented to launchd) escaped both kill phases holding
   * the stdout/stderr pipes, blocking the caller's stream drains for as long
   * as the orphan lived (37 minutes in the incident).
   *
   * Hardened strategy (unchanged core):
   *  - enumerate descendants via ProcessHandle AND a `ps`-based ppid walk
   *    (union), so deep trees are found — on Windows the `ps` leg is absent
   *    (see [[descendantsViaPs]]), so the platform plan carries the tree reach
   *    (`taskkill /T` + MSYS `/proc` PGID closure added in #5497);
   *  - remember every pid ever seen — a reparented orphan is unreachable by
   *    tree walks afterwards, but still killable BY PID from the remembered
   *    set;
   *  - SIGTERM all → wait 5s → SIGKILL all (fresh enumeration ∪ remembered)
   *    → wait 2s → one more SIGKILL sweep for late forkers.
   *
   * T6 (author order 2026-11-04): the kill phases are dispatched by
   * [[Plan]] — `TaskKill` on Windows, `SignalStopThenKill` on macOS,
   * `TermThenKill` (the historical behaviour, verbatim) everywhere else.
   *
   * #5497: the Windows leg additionally uses the per-spawn [[TreeTracker]]
   * (MSYS process-group + verified fingerprints) because Win32 PPID chains are
   * broken for every MSYS exec'd child.
   */
  def killProcessTree(p: Process): IO[Unit] =
    if p == null then IO.unit
    else
      val h =
        try p.toHandle
        catch case _: Exception => null
      val tracker = newTracker(p.pid(), resolveMsysBash(h), None)
      if h != null then recordHandle(tracker, h)
      killProcessTreeImpl(h, tracker)

  /**
   * Sync variant (黄项最小修复：waitFor 超时后从阻塞工具代码里直接回收子进程树).
   * Reuses [[killProcessTree]].
   */
  def killProcessTreeNow(p: Process): Unit =
    try killProcessTree(p).unsafeRunSync()
    catch case _: Throwable => ()

  def killProcessTreeNow(p: Process, tracker: TreeTracker): Unit =
    try killProcessTree(p, tracker).unsafeRunSync()
    catch case _: Throwable => ()

  def killProcessTreeNow(pid: Long): Unit =
    if pid > 0 then
      ProcessHandle.of(pid).ifPresent { h =>
        try killProcessTree(h).unsafeRunSync()
        catch case _: Throwable => ()
      }

  /** Tracker-aware overload: survives a dead root handle (the #5497 orphan shape). */
  def killProcessTree(p: Process, tracker: TreeTracker): IO[Unit] =
    if tracker == null then killProcessTree(p)
    else
      val h =
        try if p != null then p.toHandle else null
        catch case _: Exception => null
      killProcessTreeImpl(h, tracker)

  /** Kill using only the tracker (session-finish / cancel after root exited). */
  def killTracked(tracker: TreeTracker): IO[Unit] =
    if tracker == null then IO.unit
    else killProcessTreeImpl(handleOf(tracker.rootPid).filter(_.isAlive).orNull, tracker)

  /**
   * PID-based variant of [[killProcessTree]] — for stale-process reclaim when
   * only the pid is known (daemon marker file from a previous instance).
   */
  def killProcessTree(root: ProcessHandle): IO[Unit] =
    if root == null then IO.unit
    else
      val tracker = newTracker(root.pid(), resolveMsysBash(root), None)
      recordHandle(tracker, root)
      killProcessTreeImpl(root, tracker)

  private def killProcessTreeImpl(root: ProcessHandle, tracker: TreeTracker): IO[Unit] =
    IO.blocking {
      try
        val rootPid = if root != null && root.pid() > 0 then root.pid() else tracker.rootPid
        def rootAlive: Boolean = root != null && root.isAlive

        val msysPotential =
          isWindows && tracker.msys.nonEmpty &&
            (tracker.pgid > 0 || tracker.pgidFile.flatMap(readLongFile).exists(_ > 0))
        val knownAlive = tracker.fingerprints.exists(stillMatches)
        if rootAlive || knownAlive || msysPotential then
          hostPlan match
            case Plan.TermThenKill =>
              var known: List[ProcessHandle] = Nil

              def fresh(): List[ProcessHandle] =
                refreshTrackerBlocking(tracker, if rootAlive then Some(root) else None)
                val tracked = tracker.fingerprints.flatMap(fp =>
                  handleOf(fp.pid).filter(h => h.isAlive && matchesFingerprint(h, fp))
                )
                ((if rootAlive then descendantsViaHandle(root) else Nil) ++
                  descendantsViaPs(rootPid) ++ tracked).distinct

              def sweep(force: Boolean): Unit =
                val targets = (fresh() ++ known).distinct.filter(_.isAlive)
                known = targets
                targets.foreach(ph => if force then ph.destroyForcibly() else ph.destroy())
                if rootAlive then if force then root.destroyForcibly() else root.destroy()

              def waitExit(ms: Long): Unit =
                var waited = 0L
                while rootAlive && waited < ms do
                  Thread.sleep(100)
                  waited += 100

              def survivorsAlive: Boolean = rootAlive || known.exists(_.isAlive)

              sweep(force = false)
              waitExit(5000)
              if survivorsAlive then
                sweep(force = true)
                waitExit(2000)
                sweep(force = true)

            case Plan.SignalStopThenKill =>
              var known: List[ProcessHandle] = Nil

              def fresh(): List[ProcessHandle] =
                refreshTrackerBlocking(tracker, if rootAlive then Some(root) else None)
                val tracked = tracker.fingerprints.flatMap(fp =>
                  handleOf(fp.pid).filter(h => h.isAlive && matchesFingerprint(h, fp))
                )
                ((if rootAlive then descendantsViaHandle(root) else Nil) ++
                  descendantsViaPs(rootPid) ++ tracked).distinct

              def sweep(force: Boolean): Unit =
                val targets = (fresh() ++ known).distinct.filter(_.isAlive)
                known = targets
                targets.foreach(ph => if force then ph.destroyForcibly() else ph.destroy())
                if rootAlive then if force then root.destroyForcibly() else root.destroy()

              def waitExit(ms: Long): Unit =
                var waited = 0L
                while rootAlive && waited < ms do
                  Thread.sleep(100)
                  waited += 100

              def survivorsAlive: Boolean = rootAlive || known.exists(_.isAlive)

              def freezeSurvivors(): Unit =
                val alive = (fresh() ++ known).filter(_.isAlive)
                val pids = (alive.map(_.pid()) ++ (if rootAlive then List(root.pid()) else Nil)).distinct
                signalStopAll(pids)

              sweep(force = false)
              waitExit(5000)
              if survivorsAlive then
                freezeSurvivors()
                sweep(force = true)
                waitExit(2000)
                sweep(force = true)

            case Plan.TaskKill =>
              // Resolve the MSYS group/seed set BEFORE taskkill kills the
              // wrapper chain (the root's Windows children are the only way
              // to map a preamble-less root to its MSYS pgid).
              refreshTrackerBlocking(tracker, if rootAlive then Some(root) else None)
              if rootAlive then runTaskkill(rootPid)
              var round = 0
              var done = false
              while round < 3 && !done do
                val groups =
                  refreshTrackerBlocking(tracker, if rootAlive then Some(root) else None)
                val targets = tracker.fingerprints.filter(stillMatches)
                // 1) per-PID kill after fingerprint verification
                targets.foreach(killFingerprint)
                // 2) MSYS process-group kill (membership verified by the
                //    /proc closure above; group id belongs to this spawn)
                tracker.msys.foreach { msys =>
                  groups.filter(_ > 1).foreach(pg => runMsysKillGroup(msys, pg))
                }
                val waitMs = if round == 0 then 900L else 600L
                val deadline = System.currentTimeMillis() + waitMs
                var alive = true
                while alive && System.currentTimeMillis() < deadline do
                  Thread.sleep(100)
                  alive = rootAlive || tracker.fingerprints.exists(stillMatches)
                // If the MSYS sweep actually had group members, do one
                // verification round even when the tracked set is already
                // empty (catches a fork racing with the group kill).
                val verifyPending = round == 0 && groups.nonEmpty
                if !alive && !verifyPending then done = true
                round += 1
        ()
      catch case _: Exception => ()
    }

  /**
   * Run `taskkill /F /T /PID <pid>` with suppressed IO and a 10s watchdog.
   * Failures are swallowed (the caller's snapshot sweeps still run) but
   * logged, because a silent failure here would look like a successful kill.
   */
  private def runTaskkill(pid: Long): Unit =
    try
      val pb = new java.lang.ProcessBuilder(taskkillArgs(pid)*)
      pb.redirectErrorStream(true)
      pb.redirectOutput(java.lang.ProcessBuilder.Redirect.DISCARD)
      val proc = pb.start()
      if !proc.waitFor(10, TimeUnit.SECONDS) then
        proc.destroyForcibly()
        log.warnSync(
          s"taskkill /F /T /PID $pid did not finish within 10s (watchdog killed it) — falling back to snapshot sweeps"
        )
      else if proc.exitValue() != 0 then
        // taskkill exits 128 for "process not found": benign, but log it so a
        // real failure (policy block) is not invisible.
        log.warnSync(
          s"taskkill /F /T /PID $pid exited ${proc.exitValue()} — falling back to snapshot sweeps"
        )
    catch
      case e: Exception =>
        log.warnSync(
          s"taskkill /F /T /PID $pid failed (${e.getClass.getSimpleName}: ${e.getMessage}) — falling back to snapshot sweeps"
        )

  /**
   * SIGSTOP every pid in one `/bin/kill -STOP p1 p2 …` (absolute path, no PATH
   * reliance; `kill` is also a shell builtin, which we deliberately do not
   * want). Best-effort: a failure only logs — the SIGKILL phase follows.
   */
  private def signalStopAll(pids: List[Long]): Unit =
    if pids.nonEmpty then
      try
        val killCmd = List("/bin/kill", "-STOP") ++ pids.map(_.toString)
        val pb = new java.lang.ProcessBuilder(killCmd*)
        pb.redirectErrorStream(true)
        pb.redirectOutput(java.lang.ProcessBuilder.Redirect.DISCARD)
        val proc = pb.start()
        if !proc.waitFor(2, TimeUnit.SECONDS) then proc.destroyForcibly()
      catch
        case e: Exception =>
          log.warnSync(
            s"SIGSTOP freeze of ${pids.size} pid(s) failed (${e.getClass.getSimpleName}: ${e.getMessage}) — best-effort, continuing with SIGKILL"
          )

  private def descendantsViaHandle(root: ProcessHandle): List[ProcessHandle] =
    try root.descendants().toScala(List)
    catch case _: Exception => Nil

  /**
   * Enumerate descendants via `ps -A -o pid=,ppid=` + ppid-tree walk. Catches
   * deeply nested / freshly forked processes that ProcessHandle.descendants()
   * misses on macOS. Best-effort: on any failure returns Nil (the handle walk
   * still runs).
   *
   * T6: on Windows there is no `ps` at all. The old code let the missing
   * binary throw and swallowed the exception into Nil, so the "dual
   * enumeration" silently degraded to a single snapshot. We now short-circuit
   * explicitly — the degradation is a declared property, not an accident, and
   * the tree reach comes from `taskkill /T` + the MSYS `/proc` closure instead.
   */
  private def descendantsViaPs(rootPid: Long): List[ProcessHandle] =
    if isWindows then Nil
    else
      try
        val pb = new java.lang.ProcessBuilder("ps", "-A", "-o", "pid=,ppid=")
        pb.redirectInput(new java.io.File("/dev/null"))
        pb.redirectOutput(java.lang.ProcessBuilder.Redirect.PIPE)
        pb.redirectErrorStream(true)
        val psProc = pb.start()
        if !psProc.waitFor(2, TimeUnit.SECONDS) then
          psProc.destroyForcibly()
          Nil
        else
          val out =
            new String(psProc.getInputStream.readAllBytes(), StandardCharsets.UTF_8)
          psProc.getInputStream.close()
          val children = scala.collection.mutable.Map.empty[Long, List[Long]]
          out.linesIterator.foreach { line =>
            val parts = line.trim.split("\\s+")
            if parts.length >= 2 then
              parts(0).toLongOption.foreach { pid =>
                parts(1).toLongOption.foreach { ppid =>
                  children(ppid) = pid :: children.getOrElse(ppid, Nil)
                }
              }
          }
          def collect(pid: Long): List[Long] =
            children.getOrElse(pid, Nil).flatMap(child => child :: collect(child))
          collect(rootPid).flatMap { pid =>
            val opt = ProcessHandle.of(pid)
            if opt.isPresent then List(opt.get()) else Nil
          }
        end if
      catch case _: Exception => Nil
end ProcessTree
