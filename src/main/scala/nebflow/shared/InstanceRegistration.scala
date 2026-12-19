package nebflow.shared

import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/**
 * Registered instance identity for a data root (同机多实例换包作业实例归属修复 ·
 * #5388). The target instance's pid/port come ONLY from the registrations this root
 * owns (`.pid`, `.pid.meta`, `db/INSTANCE.lock`, `<root>/<config>` and the registered
 * pid's own command line / listening socket) — never from inherited caller env
 * (`STAND_GATEWAY_PORT` / `STAND_HOST_PID`). Env disagreement is logged as a WARN
 * naming both values and the registration wins.
 *
 * Shared layer: core (`RestartHelper`) and cli (`InstanceOwnership`,
 * `SystemCommands`, `RestartCommand`) consume the same single implementation.
 */
object InstanceRegistration:

  /** Injectable OS/filesystem probes (specs drive the full matrix with zero real signals). */
  final case class Probe(
    readPid: os.Path => Option[Long],
    readMetaPid: os.Path => Option[Long],
    readLockPid: os.Path => Option[Long],
    readConfigPort: os.Path => Option[Int],
    isAlive: Long => Boolean,
    isStandEngine: String => Boolean,
    cmdLine: Long => Option[String],
    listeningPorts: Long => List[Int]
  )

  final case class Resolved(
    machineRoot: os.Path,
    dataRoot: os.Path,
    pid: Option[Long],
    pidSource: Option[String],
    port: Int,
    portSource: String,
    warnings: List[String]
  )

  private def bindable(p: Int): Boolean = p > 0 && p <= 65535

  // ── registration file readers (single source for cli + core) ─────────────

  /** `<root>/.pid`（P0 根归一化：调用方按**有效根**传参——账号档 = 账号根、平铺档 = 机器根）。 */
  def readPidFile(root: os.Path): Option[Long] =
    val p = root / ".pid"
    try if os.exists(p) then os.read(p).trim.toLongOption else None
    catch case _: Exception => None

  /** `<root>/.pid.meta`（同 `.pid`：按有效根读）。 */
  def readMetaPidFile(root: os.Path): Option[Long] =
    val p = root / ".pid.meta"
    try
      if !os.exists(p) then None
      else
        io.circe.parser
          .parse(os.read(p).trim.stripPrefix("\uFEFF"))
          .toOption
          .flatMap(_.hcursor.get[Long]("pid").toOption)
    catch case _: Exception => None

  def readLockPid(dataRoot: os.Path): Option[Long] =
    val p = dataRoot / "db" / "INSTANCE.lock"
    try
      if !os.exists(p) then None
      else
        io.circe.parser
          .parse(os.read(p).trim.stripPrefix("\uFEFF"))
          .toOption
          .flatMap(_.hcursor.get[Long]("pid").toOption)
    catch case _: Exception => None

  def readConfigPort(dataRoot: os.Path): Option[Int] =
    try
      val path = PathUtil.configJsonReadPath(dataRoot)
      if !os.exists(path) then None
      else
        val raw = os.read(path).trim.stripPrefix("\uFEFF")
        if raw.isEmpty || raw == "{}" then None
        else
          io.circe.parser
            .parse(raw)
            .toOption
            .flatMap(_.hcursor.downField("port").focus.flatMap(_.asNumber).flatMap(_.toInt))
            .filter(bindable)
    catch case _: Exception => None

  /** Engine command-line markers (same recognizer shape as the stop/health faces). */
  def isStandEngineCommandLine(cmd: String): Boolean =
    cmd.contains("nebflow.Main") || cmd.contains("GatewayMain") ||
      cmd.contains(s"${Branding.lowerName}-assembly") ||
      cmd.contains("nebflow-assembly") ||
      cmd.contains(s"${Branding.lowerName}.jar") ||
      cmd.contains("nebflow.jar")

  private def processHandleCmdLine(pid: Long): Option[String] =
    try
      import scala.jdk.OptionConverters.*
      java.lang.ProcessHandle
        .of(pid)
        .toScala
        .flatMap(_.info.commandLine.toScala)
        .map(_.trim)
        .filter(_.nonEmpty)
    catch case _: Exception => None

  /** ProcessHandle-only default probe (core layer cannot reach gateway's CIM/PowerShell legs). */
  val defaultProbe: Probe = Probe(
    readPid = readPidFile,
    readMetaPid = readMetaPidFile,
    readLockPid = readLockPid,
    readConfigPort = readConfigPort,
    isAlive = pid => java.lang.ProcessHandle.of(pid).map(_.isAlive).orElse(false),
    isStandEngine = isStandEngineCommandLine,
    cmdLine = processHandleCmdLine,
    listeningPorts = _ => Nil
  )

  /** `--port <n>` / `--port=<n>` from a registered process command line. */
  def portFromCommandLine(cmd: String): Option[Int] =
    val toks = cmd.replace('\u0000', ' ').split("\\s+").toList.filter(_.nonEmpty)
    def loop(rest: List[String]): Option[Int] =
      rest match
        case Nil => None
        case tok :: tail =>
          if tok == "--port" then tail.headOption.flatMap(_.toIntOption)
          else if tok.startsWith("--port=") then tok.drop("--port=".length).toIntOption
          else loop(tail)
    loop(toks).filter(bindable)

  private def isDefaultRoot(dataRoot: os.Path): Boolean =
    val caller = InstanceScope.callerOf(dataRoot, os.home, Branding.homeDirName, PathUtil.LegacyHomeDirName)
    !caller.overridden

  /**
   * Resolve the target instance identity for `dataRoot`.
   *
   * pid priority: `.pid` > `.pid.meta` > `db/INSTANCE.lock` (first live entry wins).
   * `.pid` / `.pid.meta` are read from the **effective root** (`dataRoot`) — the same
   * per-root ledger `DeviceLedger` / `ProcessManager` / `PidMeta` write since P0
   * (2026-12-19); flat roots have `dataRoot == machineRoot` (byte-unchanged), account
   * roots keep their own ledger at the account root. `machineRoot` is carried only for
   * the ownership report — this function's decision rules are unchanged.
   * port priority:
   *   1. `--port` in the registered live pid's command line (only when that pid is a
   *      stand engine whose home proof is Same for this data root — an Other-home
   *      pid is never adopted);
   *   2. listening port of the same verified registered pid;
   *   3. this root's config `port` key;
   *   4. brand default port, ONLY for the default root (isolated root ⇒ Left).
   */
  def resolve(
    machineRoot: os.Path,
    dataRoot: os.Path,
    env: Map[String, String],
    probe: Probe
  ): Either[String, Resolved] =
    val candidates = List(
      probe.readPid(dataRoot).map(_ -> ".pid"),
      probe.readMetaPid(dataRoot).map(_ -> ".pid.meta"),
      probe.readLockPid(dataRoot).map(_ -> "db/INSTANCE.lock")
    ).flatten.distinctBy(_._1)
    val live = candidates.find { case (p, _) => probe.isAlive(p) }
    val ownPidFile = probe.readPid(dataRoot)

    val fromPid: Option[(Int, String)] = live.flatMap { case (pid, src) =>
      val engineCmd = probe.cmdLine(pid).filter(probe.isStandEngine)
      val sameHome = engineCmd.exists { cmd =>
        InstanceScope.proveHome(Some(cmd), pid, dataRoot.toString, ownPidFile) match
          case _: InstanceScope.HomeProof.Same => true
          case _ => false
      }
      if !sameHome then None
      else
        portFromCommandLine(engineCmd.get)
          .map(_ -> s"--port in command line of registered pid $pid ($src)")
          .orElse(
            probe
              .listeningPorts(pid)
              .sorted
              .headOption
              .map(_ -> s"listening port of registered pid $pid ($src)")
          )
    }

    val configPort = probe.readConfigPort(dataRoot).filter(bindable)
    val portResult: Either[String, (Int, String)] =
      fromPid
        .orElse(
          configPort.map(_ -> s"config 'port' key in ${PathUtil.configJsonReadPath(dataRoot)}")
        )
        .map(Right(_))
        .getOrElse {
          if isDefaultRoot(dataRoot) then Right((Defaults.brandDefaultPort, "brand default port"))
          else
            Left(
              s"refusing to resolve a port for isolated data root $dataRoot: no registered live stand " +
                s"instance with its own port and no \"port\" key in ${PathUtil.configJsonReadPath(dataRoot)}; " +
                "inherited env ports are never adopted as the target instance's port"
            )
        }

    portResult.map { case (port, portSource) =>
      val warnings = envWarnings(env, dataRoot, live.map(_._1), live.map(_._2), port, portSource)
      Resolved(
        machineRoot = machineRoot,
        dataRoot = dataRoot,
        pid = live.map(_._1),
        pidSource = live.map(_._2),
        port = port,
        portSource = portSource,
        warnings = warnings
      )
    }
  end resolve

  private def envWarnings(
    env: Map[String, String],
    dataRoot: os.Path,
    pid: Option[Long],
    pidSource: Option[String],
    port: Int,
    portSource: String
  ): List[String] =
    val portKeys = List(s"${Branding.envPrefix}_GATEWAY_PORT", "NEBFLOW_GATEWAY_PORT").distinct
    val pidKeys = List(s"${Branding.envPrefix}_HOST_PID", "NEBFLOW_HOST_PID").distinct
    val portWarnings = portKeys.flatMap { k =>
      env
        .get(k)
        .map(_.trim)
        .filter(_.nonEmpty)
        .flatMap(_.toIntOption)
        .filter(_ != port)
        .map { envPort =>
          s"WARN: ignoring inherited $k=$envPort — instance registration for home $dataRoot serves port $port ($portSource); using the registered port"
        }
    }
    val pidWarnings = pidKeys.flatMap { k =>
      env
        .get(k)
        .map(_.trim)
        .filter(_.nonEmpty)
        .flatMap(_.toLongOption)
        .filter(envPid => !pid.contains(envPid))
        .map { envPid =>
          val reg = pid.fold("none")(_.toString) + pidSource.fold("")(s => s" via $s")
          s"WARN: ignoring inherited $k=$envPid — instance registration for home $dataRoot has pid $reg; using the registered identity"
        }
    }
    portWarnings ::: pidWarnings

  /** Append WARN lines to `<dataRoot>/logs/apply-restart.log` (single append point). */
  def appendWarningsLog(dataRoot: os.Path, warnings: List[String]): Unit =
    if warnings.nonEmpty then
      try
        val ts = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))
        val log = dataRoot / "logs" / "apply-restart.log"
        os.write.append(log, warnings.map(w => s"$ts apply: $w\n").mkString, createFolders = true)
      catch case _: Exception => ()

end InstanceRegistration
