package nebflow.cli

import cats.effect.IO
import cats.syntax.all.*
import nebflow.core.hotrestart.{HealthHttp, HealthPayload, InstallPointer}
import nebflow.shared.Defaults

import scala.concurrent.duration.*
import scala.util.control.NonFatal

/**
 * 升级前置校验（事故修复 P0-3，2026-12-16）：**新包起不来时绝不停旧进程**。
 *
 * 事故为镜（2026-12-16 11:12–13:37 不可达）：引擎内升级任务先 POST
 * `/api/shutdown` 停了旧实例，随后新包 2026.12.16-beta.1 三次启动全部 OOM
 * 没到 listening，旧进程又卡在关机 —— 既没有服务、也没有回滚能救。报告 P0
 * 要求：升级流程「停 → 起」加前置校验，新包起不来时不停旧进程（旧进程继续服务）。
 *
 * 本件把这道校验做成**隔离 canary 真启动**：在停旧动作（detached apply 注册 /
 * inline stop）与选取面变更（pointer promote / winsort 留包）之前，把候选包
 * 复制进一次性隔离 home，用与生产守护子进程**同一套**启动参数
 * （[[DaemonSpawn.buildChildArgs]] + [[JvmHeapPlan.spawnArgs]]）在**临时回环
 * 端口**上把新包真正拉起来，断言：
 *   1. 候选进程在期限内没有退出（OOM/缺类/坏包/启动异常都会在这里现形）；
 *   2. `GET /api/health` 返回 200 且 `status == "ok"`（真 HTTP、真载荷，
 *      走 [[HealthHttp]] 的 NoProxy 回环腿，单一健康面单点）；
 *   3. 载荷 `version` 非空，且与期望版本一致（期望版本来自 `--from` 暂存版本 /
 *      pointer current-version / winsort 文件名）；
 *   4. 收尾核验 canary 进程已死、临时端口无监听、隔离 home 已清理。
 *
 * 隔离纪律（避免「预检实例占锁/抢端口/抢数据根」）：
 *   - **端口**：`127.0.0.1:0` 由内核分配，显式排除品牌默认口 6138/6140、
 *     `ProcessManager.ProtectedPorts`（8080/8097）与在役实听端口；
 *   - **数据根**：`os.temp.dir` 一次性 home（独立 machineRoot ⇒ 独立 `.pid`
 *     台账；Flat 档 IsolationGuards 通过；不读不写生产数据根/生产日志——子进程
 *     env 显式覆写 `STAND_HOME`/`NEBFLOW_HOME`，否则 logback 会按 env 写生产日志）；
 *   - **候选 jar**：复制到 `<canaryHome>/candidate.jar` 再启动（隔离子进程看到的
 *     代码源路径：Windows [[nebflow.core.LauncherRefresh]] 对「运行 jar 所在安装
 *     目录」做对账，直接用原路径会去碰真实安装目录；复制也避开 Windows jar 锁）；
 *   - **进程**：只 destroy 本次 spawn 的 pid 及其 descendants，绝不按模式杀进程。
 *
 * 校验不过 ⇒ 调用方（[[SystemCommands]] 的 `twoPhaseLocal` /
 * [[RestartCommand]] 的 `runDetached`/`runRestart`）**不注册 apply 作业、不落
 * 停旧/定时任务、不切 pointer、不留新包在 winsort 选取面、不发任何停机信号**，
 * 旧进程继续服务；失败原因与证据行写 `<dataRoot>/logs/apply-restart.log`。
 *
 * 已知边界（如实写）：隔离**空** home 的 canary 能抓「包自身起不来」（坏包/
 * 缺类/OOM/版本不符），抓不到「新包只有读生产真实数据根的大会话文件才 OOM」
 * 这类数据依赖型失败（不复制/不链接生产数据根，避免抢锁抢数据根）；后者由
 * P0-1（监听前不整份加载会话）治本。
 */
object UpgradePrecheck:

  /** 默认预检期限（秒级旋钮 `nebflow.upgradePrecheck.deadlineSec` / env 可覆盖）。 */
  def defaultDeadlineMs: Long =
    sys.props
      .get("nebflow.upgradePrecheck.deadlineSec")
      .orElse(sys.env.get("NEBFLOW_UPGRADE_PRECHECK_DEADLINE_SEC"))
      .flatMap(_.trim.toIntOption)
      .filter(_ > 0)
      .map(_ * 1000L)
      .getOrElse(120_000L)

  final case class Request(
    jarPath: os.Path,
    expectedVersion: Option[String],
    dataRoot: os.Path,
    livePort: Option[Int],
    deadlineMs: Long = UpgradePrecheck.defaultDeadlineMs,
    pollMs: Long = 500L,
    killGraceMs: Long = 5000L
  )

  final case class Report(
    jarPath: os.Path,
    version: String,
    expectedVersion: Option[String],
    canaryHome: os.Path,
    canaryPort: Int,
    canaryPid: Long,
    elapsedMs: Long
  )

  /** 健康/版本断言的三态（纯函数输出，spec 直驱零进程）。 */
  enum HealthVerdict:
    case Ready(version: String)
    case BadPayload(reason: String)
    case NotServing(reason: String)

  // ── 端口与版本纯函数 ───────────────────────────────────────────────────

  /** canary 禁用的端口集合：品牌默认口 + protected 口 + 在役实听口。 */
  def forbiddenPorts(livePort: Option[Int]): Set[Int] =
    Set(Defaults.GatewayPort, Defaults.NebflowBrandGatewayPort) ++ ProcessManager.ProtectedPorts ++ livePort

  /** 从 allocator 抽一个不在 forbidden 内的合法回环口（纯函数，spec 注入 allocator）。 */
  def pickCanaryPort(forbidden: Set[Int], alloc: () => Option[Int], attempts: Int = 24): Option[Int] =
    @annotation.tailrec
    def loop(n: Int): Option[Int] =
      if n <= 0 then None
      else
        alloc() match
          case Some(p) if p > 0 && p < 65536 && !forbidden.contains(p) => Some(p)
          case _ => loop(n - 1)
    loop(attempts)

  private[cli] def allocateLoopbackPort(): Option[Int] =
    try
      val ss = new java.net.ServerSocket()
      try
        ss.setReuseAddress(false)
        ss.bind(new java.net.InetSocketAddress(java.net.InetAddress.getByName("127.0.0.1"), 0), 1)
        Some(ss.getLocalPort)
      finally ss.close()
    catch case _: Throwable => None

  /** 版本比对：优先按版本序（[[nebflow.Version.compareVersions]]），不可解析则逐字比。 */
  def versionMatches(expected: String, actual: String): Boolean =
    val e = expected.trim.stripPrefix("v")
    val a = actual.trim.stripPrefix("v")
    nebflow.Version.compareVersions(a, e).contains(0) || a == e

  /**
   * 单次健康取样的判据：`status == "ok"` 且 `version` 非空；期望版本在场时版本
   * 必须匹配（版本不符 = 候选包不对，立刻判失败，不浪费期限继续轮询）。
   */
  def healthVerdict(expected: Option[String], body: Either[String, io.circe.Json]): HealthVerdict =
    body match
      case Left(err) => HealthVerdict.NotServing(err)
      case Right(json) =>
        val status = json.hcursor.downField("status").as[String].toOption
        if status != Some("ok") then HealthVerdict.NotServing(s"health status=${status.getOrElse("<absent>")}")
        else
          HealthPayload.versionOf(json) match
            case None => HealthVerdict.BadPayload("health payload carries no version")
            case Some(v) =>
              expected match
                case None => HealthVerdict.Ready(v)
                case Some(e) if versionMatches(e, v) => HealthVerdict.Ready(v)
                case Some(e) => HealthVerdict.BadPayload(s"served version '$v' != expected version '$e'")

  // ── 主入口（隔离 canary 真启动）───────────────────────────────────────

  private final case class Prepared(
    copiedJar: os.Path,
    canaryHome: os.Path,
    canaryPort: Int,
    daemonOut: os.Path,
    child: Process,
    startedAt: Long
  )

  /**
   * 跑一次前置校验。Right = 新包在隔离 canary 上真起来并通过健康/版本断言；
   * Left = 原因（调用方据此拒绝停旧/换装）。任何路径（成功/失败/取消）都收尾
   * canary 进程与隔离 home。
   */
  def run(req: Request): IO[Either[String, Report]] =
    prepare(req).flatMap {
      case Left(err) =>
        logLine(req.dataRoot, s"precheck: FAIL candidate=${req.jarPath} expected=${expectedLabel(req)}: $err") *>
          IO.pure(Left(err))
      case Right(p) =>
        val banner =
          s"precheck: candidate=${req.jarPath} expected=${expectedLabel(req)} canaryHome=${p.canaryHome} port=${p.canaryPort} pid=${p.child.pid()}"
        logLine(req.dataRoot, banner) *>
          poll(req, p, p.startedAt)
            .guarantee(cleanup(p, req).attempt.void)
            .flatTap {
              case Right(r) =>
                logLine(
                  req.dataRoot,
                  s"precheck: PASS candidate=${r.jarPath} version=${r.version} canaryPort=${r.canaryPort} elapsedMs=${r.elapsedMs}"
                )
              case Left(err) =>
                logLine(
                  req.dataRoot,
                  s"precheck: FAIL candidate=${req.jarPath} expected=${expectedLabel(req)}: $err"
                )
            }
    }

  private def expectedLabel(req: Request): String = req.expectedVersion.getOrElse("<any>")

  private def prepare(req: Request): IO[Either[String, Prepared]] =
    IO.blocking {
      val jar = req.jarPath
      if !os.exists(jar) then Left(s"candidate jar not found: $jar")
      else if !os.isFile(jar) then Left(s"candidate is not a file: $jar")
      else if os.size(jar) <= 0L then Left(s"candidate jar is empty: $jar")
      else
        val forbidden = forbiddenPorts(req.livePort)
        pickCanaryPort(forbidden, () => allocateLoopbackPort()) match
          case None =>
            Left(
              s"no free loopback port available for the canary (forbidden: ${forbidden.toList.sorted.mkString(",")})"
            )
          case Some(port) =>
            val canaryHome = os.temp.dir(prefix = "stand-upgrade-precheck-")
            try
              val logsDir = canaryHome / "logs"
              os.makeDir.all(logsDir)
              val copied = canaryHome / "candidate.jar"
              os.copy.over(jar, copied)
              val daemonOut = logsDir / "daemon.out"
              val posix = !sys.props.getOrElse("os.name", "").toLowerCase.contains("win")
              val inherited = DaemonSpawn.filterJvmArgs(DaemonSpawn.currentJvmArgs)
              // 与真实守护子进程同口径的堆参数（转储/ErrorFile 落 canary home 的 logs/jvm）
              val heapArgs =
                try JvmHeapPlan.spawnArgs(inherited = inherited, home = canaryHome)
                catch case _: Throwable => Nil
              val args = DaemonSpawn.buildChildArgs(
                sys.props.getOrElse("java.home", "java"),
                canaryHome.toString,
                port,
                noBrowser = true,
                inherited,
                copied.toString,
                posix,
                extraJvmArgs = heapArgs
              )
              val pb = new ProcessBuilder(args*)
              pb.directory(canaryHome.toIO)
              pb.redirectInput(ProcessBuilder.Redirect.from(new java.io.File(if posix then "/dev/null" else "NUL")))
              pb.redirectErrorStream(true)
              pb.redirectOutput(ProcessBuilder.Redirect.appendTo(daemonOut.toIO))
              // 子进程环境隔离：--home 已显式传，但 logback.xml 的 ${STAND_HOME} 走环境变量 ——
              // 不覆盖就会把 canary 日志写进生产日志目录；继承的端口 env 亦清掉（--port 已显式）。
              pb.environment().put("STAND_HOME", canaryHome.toString)
              pb.environment().put("NEBFLOW_HOME", canaryHome.toString)
              pb.environment().remove("GATEWAY_PORT")
              pb.environment().remove("STAND_GATEWAY_PORT")
              pb.environment().remove("NEBFLOW_GATEWAY_PORT")
              val child = pb.start()
              Right(Prepared(copied, canaryHome, port, daemonOut, child, System.currentTimeMillis()))
            catch
              case NonFatal(e) =>
                try os.remove.all(canaryHome)
                catch case _: Throwable => ()
                Left(s"failed to spawn canary from $jar: ${Option(e.getMessage).getOrElse(e.toString)}")
    }.handleErrorWith(e => IO.pure(Left(s"precheck preparation failed: ${Option(e.getMessage).getOrElse(e.toString)}")))

  private def poll(req: Request, p: Prepared, startedAt: Long): IO[Either[String, Report]] =
    val deadline = startedAt + req.deadlineMs
    def loop: IO[Either[String, Report]] =
      IO.blocking(p.child.isAlive).flatMap {
        case false =>
          IO.blocking {
            val code =
              try p.child.exitValue()
              catch case _: Throwable => -1
            Left(s"canary exited before becoming healthy (exit $code)${tailSuffix(p)}")
          }
        case true =>
          HealthHttp.fetch("127.0.0.1", p.canaryPort, 1500).flatMap { body =>
            healthVerdict(req.expectedVersion, body) match
              case HealthVerdict.Ready(v) =>
                IO.pure(
                  Right(
                    Report(
                      jarPath = req.jarPath,
                      version = v,
                      expectedVersion = req.expectedVersion,
                      canaryHome = p.canaryHome,
                      canaryPort = p.canaryPort,
                      canaryPid = p.child.pid(),
                      elapsedMs = System.currentTimeMillis() - startedAt
                    )
                  )
                )
              case HealthVerdict.BadPayload(reason) =>
                failWith(p, s"canary health/version check failed: $reason")
              case HealthVerdict.NotServing(reason) =>
                val now = System.currentTimeMillis()
                if now >= deadline then
                  failWith(p, s"canary did not become healthy within ${req.deadlineMs}ms: $reason")
                else IO.sleep(math.max(50L, req.pollMs).millis) *> loop
          }
      }
    loop

  private def failWith(p: Prepared, msg: String): IO[Either[String, Report]] =
    IO.blocking(Left(s"$msg${tailSuffix(p)}"))

  private def tailSuffix(p: Prepared): String =
    val tail = tailOf(p.daemonOut, 12)
    if tail.isEmpty then "" else " — daemon.out tail: " + tail.mkString(" | ")

  /** 只收尾本次 spawn 的 canary：destroy 根与 descendants → 强杀 → 核验端口 → 删隔离 home。 */
  private def cleanup(p: Prepared, req: Request): IO[Unit] =
    IO.blocking {
      try
        import scala.jdk.CollectionConverters.*
        val descendants =
          try p.child.descendants().iterator().asScala.toList
          catch case _: Throwable => Nil
        try p.child.destroy()
        catch case _: Throwable => ()
        descendants.foreach(h =>
          try h.destroy()
          catch case _: Throwable => ()
        )
        val grace = math.max(0L, req.killGraceMs)
        val graceDeadline = System.currentTimeMillis() + grace
        while (p.child.isAlive || descendants.exists(_.isAlive)) && System.currentTimeMillis() < graceDeadline do
          Thread.sleep(100L)
        if p.child.isAlive then
          try p.child.destroyForcibly()
          catch case _: Throwable => ()
        descendants
          .filter(_.isAlive)
          .foreach(h =>
            try h.destroyForcibly()
            catch case _: Throwable => ()
          )
        val killDeadline = System.currentTimeMillis() + grace
        while (p.child.isAlive || descendants.exists(_.isAlive)) && System.currentTimeMillis() < killDeadline do
          Thread.sleep(100L)
        // 端口回落核验（有界；子进程已死则监听必随进程退出）
        val portDeadline = System.currentTimeMillis() + 3000L
        while SingleInstanceGuard.connectProbeAccepted(p.canaryPort) && System.currentTimeMillis() < portDeadline do
          Thread.sleep(100L)
      catch case _: Throwable => ()
      finally
        var attempts = 0
        while os.exists(p.canaryHome) && attempts < 8 do
          try os.remove.all(p.canaryHome)
          catch case _: Throwable => Thread.sleep(150L)
          attempts += 1
    }.attempt
      .void

  private[cli] def tailOf(path: os.Path, max: Int): List[String] =
    try
      if os.exists(path) then
        val raw = new String(os.read.bytes(path), java.nio.charset.StandardCharsets.UTF_8)
        raw.linesIterator.map(_.trim).filter(_.nonEmpty).toList.takeRight(max)
      else Nil
    catch case _: Throwable => Nil

  private def logLine(dataRoot: os.Path, msg: String): IO[Unit] =
    IO.blocking {
      val log = DetachedApply.logPath(dataRoot)
      os.makeDir.all(log / os.up)
      val ts = java.time.LocalDateTime.now().format(java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))
      os.write.append(log, s"$ts $msg\n")
    }.attempt
      .void

  // ── 候选包解析（安装面单源：pointer / winsort / STAND_JAR）────────────────

  /**
   * 解析安装面的候选包 `(jar 路径, 期望版本)`：`STAND_JAR` env 最强覆盖；
   * pointer 布局读 current-version + `jarIn`；winsort 扁平布局按
   * `AutoStartAudit.newestJarName` 取最新可解析包。无候选 ⇒ Left（调用方拒绝停旧）。
   */
  def resolveCandidate(
    installDir: os.Path,
    layout: DetachedApply.Layout,
    env: Map[String, String] = sys.env
  ): IO[Either[String, (os.Path, Option[String])]] =
    env.get("STAND_JAR").map(_.trim).filter(_.nonEmpty) match
      case Some(p) =>
        val path = os.Path(p)
        IO.pure(Right((path, UpdateStage.versionOfJar(path.last))))
      case None =>
        layout match
          case DetachedApply.Layout.Pointer =>
            InstallPointer.readCurrent(installDir).flatMap {
              case None => IO.pure(Left(s"no current-version pointer in $installDir"))
              case Some(v) =>
                InstallPointer.jarIn(installDir, v).map {
                  case Right(p) => Right((os.Path(p), Some(v)))
                  case Left(err) => Left(err)
                }
            }
          case DetachedApply.Layout.WinsortFlat =>
            IO.blocking {
              val names =
                if os.exists(installDir) then os.list(installDir).map(_.last).filter(_.endsWith(".jar")).toList
                else Nil
              nebflow.core.AutoStartAudit.newestJarName(names) match
                case None => Left(s"no winsort-selectable candidate jar in $installDir")
                case Some(n) =>
                  val p = installDir / n
                  Right((p, UpdateStage.versionOfJar(n)))
            }.attempt
              .map {
                case Right(r) => r
                case Left(NonFatal(e)) =>
                  Left(s"candidate lookup failed in $installDir: ${Option(e.getMessage).getOrElse(e.toString)}")
                case Left(e) => Left(e.toString)
              }

  /**
   * 解析「当前安装面」的候选包：launcher（[[nebflow.core.RestartHelper.resolveLauncher]]
   * 单源：STAND_LAUNCHER > INSTALL_DIR > 运行 jar 旁 > 平台缺省）→ 安装根 →
   * 布局 → [[resolveCandidate]]；无 launcher（dev/sbt 形态）退到 classpath 里的
   * 发行包名（只认 `<brand>-assembly-<v>.jar`，不认任意依赖 jar）。
   */
  def resolveInstalledCandidate(
    env: Map[String, String] = sys.env,
    userHome: String = sys.props.getOrElse("user.home", ""),
    isWindows: Boolean = !sys.props.getOrElse("os.name", "").toLowerCase.contains("win")
  ): IO[Either[String, (os.Path, Option[String])]] =
    nebflow.core.RestartHelper.resolveLauncher(env, userHome, isWindows) match
      case Some(launcher) =>
        val dir = DetachedApply.installDirOf(launcher)
        resolveCandidate(dir, DetachedApply.detectLayout(dir), env)
      case None =>
        val jarOpt = sys.props
          .getOrElse("java.class.path", "")
          .split(java.io.File.pathSeparatorChar)
          .find { p =>
            val name = new java.io.File(p).getName
            p.endsWith(".jar") && UpdateStage.versionOfJar(name).isDefined
          }
        jarOpt match
          case Some(p) =>
            val name = new java.io.File(p).getName
            IO.pure(Right((os.Path(p), UpdateStage.versionOfJar(name))))
          case None =>
            IO.pure(
              Left(
                "stand launcher not found and no candidate jar on the classpath (posix: ~/.stand/bin/stand; windows: %LOCALAPPDATA%\\stand\\stand.cmd; override: STAND_LAUNCHER)"
              )
            )

  private def reportLine(r: Report): String =
    s"precheck passed: ${r.jarPath.last} served version ${r.version} on isolated canary port ${r.canaryPort} (${r.elapsedMs}ms)"

  /** `stand update --from` 面：候选 = 已暂存的新包。 */
  def runForUpdate(
    jar: os.Path,
    expectedVersion: Option[String],
    dataRoot: os.Path,
    livePort: Option[Int]
  ): IO[Either[String, String]] =
    run(Request(jar, expectedVersion, dataRoot, livePort)).map(_.map(reportLine))

  /** detached restart 面：候选 = Plan 的安装面（pointer/winsort 选取面当前胜者）。 */
  def precheckRestartCandidate(plan: DetachedApply.Plan): IO[Either[String, String]] =
    resolveCandidate(plan.installDir, plan.layout).flatMap {
      case Left(err) => IO.pure(Left(err))
      case Right((jar, expected)) =>
        run(Request(jar, expected.orElse(plan.targetVersion), plan.dataRoot, Some(plan.port))).map(_.map(reportLine))
    }

  /** inline restart 面：候选 = 当前安装面（launcher 解析单源）。 */
  def precheckInstalledForRestart(dataRoot: os.Path, livePort: Option[Int]): IO[Either[String, String]] =
    resolveInstalledCandidate().flatMap {
      case Left(err) => IO.pure(Left(err))
      case Right((jar, expected)) =>
        run(Request(jar, expected, dataRoot, livePort)).map(_.map(reportLine))
    }

end UpgradePrecheck
