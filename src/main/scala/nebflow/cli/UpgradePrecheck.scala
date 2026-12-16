package nebflow.cli

import cats.effect.IO
import cats.syntax.all.*
import nebflow.core.hotrestart.{HealthHttp, HealthPayload, InstallPointer}
import nebflow.shared.Defaults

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

  /**
   * 停前「数据副本」门配置（换包收回产品能力批 · 2026-12-16）：
   * 空 home canary 抓不到「只有读生产数据根大会话文件才 OOM」类失败（042e 事故：
   * 2026.12.16-beta.1 在 41GB 数据根上启动第 72 秒 OOM）。开启后从 `sourceDir`
   * （= 生产数据根，或指定数据根副本目录）挑出关键内容（大 `.ui.json`/`.json`，
   * 按体积降序，受 `maxBytes`/`maxFiles` 双重上界）复制进隔离 home，再真启动
   * 候选包验证到 listening/health；失败 ⇒ 调用方不停旧。
   */
  final case class DataCopySpec(
    sourceDir: os.Path,
    maxBytes: Long = DataCopyDefaults.MaxBytes,
    maxFiles: Int = DataCopyDefaults.MaxFiles
  )

  object DataCopyDefaults:
    val MaxBytes: Long = 512L * 1024 * 1024
    val MaxFiles: Int = 8

  final case class Request(
    jarPath: os.Path,
    expectedVersion: Option[String],
    dataRoot: os.Path,
    livePort: Option[Int],
    deadlineMs: Long = UpgradePrecheck.defaultDeadlineMs,
    pollMs: Long = 500L,
    killGraceMs: Long = 5000L,
    /** 就绪健康载荷必须携带的键（如 `lag` = 完整网关面就绪；缺键按未就绪继续轮询）。 */
    requireHealthKeys: List[String] = Nil,
    /** 就绪后必须出现在隔离 home 日志（stand.log/daemon.out）中的标记（如 `lag-scorecard:`）。 */
    requireLogMarker: Option[String] = None,
    logMarkerDeadlineMs: Long = 240_000L, // 大数据根实测到 lag-scorecard: 81.5s → 150s 余量偏紧，放宽默认
    dataCopy: Option[DataCopySpec] = None
  )

  final case class Report(
    jarPath: os.Path,
    version: String,
    expectedVersion: Option[String],
    canaryHome: os.Path,
    canaryPort: Int,
    canaryPid: Long,
    elapsedMs: Long,
    logMarker: Option[String] = None,
    copiedFiles: Int = 0,
    copiedBytes: Long = 0L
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
   * 必须匹配（版本不符 = 候选包不对，立刻判失败，不浪费期限继续轮询）；`requiredKeys`
   * 非空时（如 `lag`）缺键按未就绪继续轮询（启动早期 warming 载荷可能不含完整键）。
   */
  def healthVerdict(
    expected: Option[String],
    body: Either[String, io.circe.Json],
    requiredKeys: List[String] = Nil
  ): HealthVerdict =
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
                case Some(e) if !versionMatches(e, v) =>
                  HealthVerdict.BadPayload(s"served version '$v' != expected version '$e'")
                case _ =>
                  val missing = requiredKeys.filterNot(k => json.hcursor.downField(k).focus.isDefined)
                  if missing.nonEmpty then
                    HealthVerdict.NotServing(s"health payload missing required key(s): ${missing.mkString(",")}")
                  else HealthVerdict.Ready(v)

  // ── 主入口（隔离 canary 真启动）───────────────────────────────────────

  private final case class Prepared(
    copiedJar: os.Path,
    canaryHome: os.Path,
    canaryPort: Int,
    daemonOut: os.Path,
    child: Process,
    startedAt: Long,
    copiedFiles: Int = 0,
    copiedBytes: Long = 0L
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
          s"precheck: candidate=${req.jarPath} expected=${expectedLabel(req)} canaryHome=${p.canaryHome} port=${p.canaryPort} pid=${p.child.pid()}" +
            (if p.copiedFiles > 0 then s" dataCopyFiles=${p.copiedFiles} dataCopyBytes=${p.copiedBytes}" else "") +
            (if req.requireHealthKeys.nonEmpty then s" requireKeys=${req.requireHealthKeys.mkString(",")}" else "") +
            req.requireLogMarker.map(m => s" requireLogMarker=$m").getOrElse("")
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
              // 停前数据副本门（可选）：关键数据文件复制进隔离 home 后再启动。复制先于
              // spawn，失败即中止预检（旧实例未动）。
              val (dataFiles, dataBytes) = req.dataCopy match
                case None => (0, 0L)
                case Some(spec) =>
                  copyKeyDataFiles(canaryHome, spec) match
                    case Left(err) => throw new java.io.IOException(s"data precheck copy failed: $err")
                    case Right(stats) => stats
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
              Right(
                Prepared(copied, canaryHome, port, daemonOut, child, System.currentTimeMillis(), dataFiles, dataBytes)
              )
            catch
              case NonFatal(e) =>
                try os.remove.all(canaryHome)
                catch case _: Throwable => ()
                val msg = Option(e.getMessage).getOrElse(e.toString)
                if msg.startsWith("data precheck copy failed") then Left(msg)
                else Left(s"failed to spawn canary from $jar: $msg")
    }.handleErrorWith(e => IO.pure(Left(s"precheck preparation failed: ${Option(e.getMessage).getOrElse(e.toString)}")))

  private def poll(req: Request, p: Prepared, startedAt: Long): IO[Either[String, Report]] =
    IO.blocking(pollSync(req, p, startedAt))
      .handleErrorWith(e =>
        IO.pure(Left(s"precheck poll failed: ${Option(e.getMessage).getOrElse(e.toString)}${tailSuffix(p)}"))
      )

  /**
   * 有界轮询（单线程阻塞循环，不依赖定时器唤醒，见 2026-12-16 host-smoke 实测：
   * 定时器驱动的递归轮询在 Windows 上出现过挂起）：进程存活 + `/api/health` 判据
   * （[[healthVerdict]]，含 `requiredKeys`）+ 就绪后的日志标记等待
   * （[[canaryLogsContain]]），全程受 `deadlineMs` / `logMarkerDeadlineMs` 上界约束。
   */
  private def pollSync(req: Request, p: Prepared, startedAt: Long): Either[String, Report] =
    val deadline = startedAt + req.deadlineMs
    val sleepMs = math.max(50L, req.pollMs)
    def readyReport(v: String, marker: Option[String]): Either[String, Report] =
      Right(
        Report(
          jarPath = req.jarPath,
          version = v,
          expectedVersion = req.expectedVersion,
          canaryHome = p.canaryHome,
          canaryPort = p.canaryPort,
          canaryPid = p.child.pid(),
          elapsedMs = System.currentTimeMillis() - startedAt,
          logMarker = marker,
          copiedFiles = p.copiedFiles,
          copiedBytes = p.copiedBytes
        )
      )
    def waitLogMarker(v: String): Either[String, Report] =
      req.requireLogMarker match
        case None => readyReport(v, None)
        case Some(marker) =>
          val dl = System.currentTimeMillis() + math.max(0L, req.logMarkerDeadlineMs)
          @annotation.tailrec
          def loopMarker: Either[String, Report] =
            if !p.child.isAlive then failWith(p, s"canary exited while waiting for log marker '$marker'")
            else if canaryLogsContain(p.canaryHome, marker) then readyReport(v, Some(marker))
            else if System.currentTimeMillis() >= dl then
              failWith(p, s"canary log marker '$marker' not found within ${req.logMarkerDeadlineMs}ms")
            else
              Thread.sleep(sleepMs)
              loopMarker
          loopMarker
    @annotation.tailrec
    def loop: Either[String, Report] =
      if !p.child.isAlive then
        val code =
          try p.child.exitValue()
          catch case _: Throwable => -1
        Left(s"canary exited before becoming healthy (exit $code)${tailSuffix(p)}")
      else
        healthVerdict(
          req.expectedVersion,
          HealthHttp.fetchSync("127.0.0.1", p.canaryPort, 1500),
          req.requireHealthKeys
        ) match
          case HealthVerdict.Ready(v) => waitLogMarker(v)
          case HealthVerdict.BadPayload(reason) =>
            failWith(p, s"canary health/version check failed: $reason")
          case HealthVerdict.NotServing(reason) =>
            if System.currentTimeMillis() >= deadline then
              failWith(p, s"canary did not become healthy within ${req.deadlineMs}ms: $reason")
            else
              Thread.sleep(sleepMs)
              loop
    loop

  /** 隔离 home 日志（stand.log / daemon.out）中是否出现标记（纯读，best-effort）。 */
  private[cli] def canaryLogsContain(home: os.Path, marker: String): Boolean =
    List(home / "logs" / "stand.log", home / "logs" / "daemon.out").exists { p =>
      try os.exists(p) && new String(os.read.bytes(p), java.nio.charset.StandardCharsets.UTF_8).contains(marker)
      catch case _: Throwable => false
    }

  private def failWith(p: Prepared, msg: String): Either[String, Report] =
    Left(s"$msg${tailSuffix(p)}")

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

  /**
   * 关键数据文件选择（纯函数，spec 直测）：在 `sourceDir`（数据根或数据根副本目录）
   * 的 `sessions` 子目录（若存在，否则根目录）中挑选 `.ui.json` / `.json` 文件，
   * 按体积降序；受 `maxFiles` 与累计 `maxBytes` 双重上界约束。单文件超过 `maxBytes`
   * 时**跳过**（不截断——半截 JSON 不是有效输入），保证复制量有界。
   */
  private[cli] def selectKeyDataFiles(sourceDir: os.Path, maxBytes: Long, maxFiles: Int): List[(os.Path, Long)] =
    try
      val base = if os.exists(sourceDir / "sessions") then sourceDir / "sessions" else sourceDir
      if !os.exists(base) || !os.isDir(base) then Nil
      else
        val cands = os.list(base).filter { p =>
          try os.isFile(p) && p.last.endsWith(".json")
          catch case _: Throwable => false
        }
        val sized = cands
          .flatMap { p =>
            try Some((p, os.size(p)))
            catch case _: Throwable => None
          }
          .sortBy { case (_, sz) => -sz }
        val out = scala.collection.mutable.ListBuffer.empty[(os.Path, Long)]
        var total = 0L
        sized.foreach { case (p, sz) =>
          if out.size < maxFiles && sz > 0L && total + sz <= maxBytes then
            out += ((p, sz))
            total += sz
        }
        out.toList
    catch case _: Throwable => Nil

  /**
   * 把选中的关键数据文件复制进隔离 canary home，返回 `(文件数, 字节数)`；任何复制
   * 失败都返回 Left（调用方中止预检，旧实例不动）。
   *
   * 两个假通过面（2026-12-16 审查 P2-5）：
   *   - 选中 0 个文件时旧代码仍返回 `Right((0,0))`（门形同虚设）⇒ enabled 下判 Left；
   *   - 目标路径固定 `canaryHome/sessions/<name>`，而 sourceDir 无 `sessions/` 子目录
   *     时选的是根目录文件 ⇒ 按来源目录相对位置对齐（有 sessions 子目录 ⇒ 保持
   *     `sessions/<name>`；否则落 canaryHome 根 `<name>`）。
   */
  private[cli] def copyKeyDataFiles(canaryHome: os.Path, spec: DataCopySpec): Either[String, (Int, Long)] =
    try
      val src = spec.sourceDir
      if !os.exists(src) then Left(s"data precheck source dir not found: $src")
      else
        val files = selectKeyDataFiles(src, spec.maxBytes, spec.maxFiles)
        if files.isEmpty then
          Left(
            s"no key data files selected from $src (maxBytes=${spec.maxBytes}, maxFiles=${spec.maxFiles}) — data precheck gate would be meaningless"
          )
        else
          val hasSessionsDir = os.exists(src / "sessions")
          var bytes = 0L
          files.foreach { case (p, sz) =>
            val dest = if hasSessionsDir then canaryHome / "sessions" / p.last else canaryHome / p.last
            os.makeDir.all(dest / os.up)
            os.copy.over(p, dest)
            bytes += sz
          }
          Right((files.size, bytes))
    catch case NonFatal(e) => Left(s"copy failed: ${Option(e.getMessage).getOrElse(e.toString)}")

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
    val marker = r.logMarker.map(m => s", log marker '$m' seen").getOrElse("")
    val dataCopy =
      if r.copiedFiles > 0 || r.copiedBytes > 0 then s", data copy ${r.copiedFiles} file(s)/${r.copiedBytes} bytes"
      else ""
    s"precheck passed: ${r.jarPath.last} served version ${r.version} on isolated canary port ${r.canaryPort} (${r.elapsedMs}ms)$marker$dataCopy"

  /** `stand update --from` 面：候选 = 已暂存的新包。 */
  def runForUpdate(
    jar: os.Path,
    expectedVersion: Option[String],
    dataRoot: os.Path,
    livePort: Option[Int],
    requireHealthKeys: List[String] = Nil,
    requireLogMarker: Option[String] = None,
    logMarkerDeadlineMs: Long = 240_000L,
    dataCopy: Option[DataCopySpec] = None
  ): IO[Either[String, String]] =
    run(
      Request(
        jar,
        expectedVersion,
        dataRoot,
        livePort,
        requireHealthKeys = requireHealthKeys,
        requireLogMarker = requireLogMarker,
        logMarkerDeadlineMs = logMarkerDeadlineMs,
        dataCopy = dataCopy
      )
    ).map(_.map(reportLine))

  /** `stand update --from` 面：按 [[UpdateHooks]] 解析结果装配（数据门可选）。 */
  def runForUpdateFromHooks(
    jar: os.Path,
    expectedVersion: Option[String],
    dataRoot: os.Path,
    livePort: Option[Int],
    hooks: UpdateHooks
  ): IO[Either[String, String]] =
    val dataCopy =
      if hooks.dataPrecheck.enabled then
        val src = hooks.dataPrecheck.sourceDir.map(d => os.Path(d, dataRoot)).getOrElse(dataRoot)
        Some(DataCopySpec(src, hooks.dataPrecheck.maxBytes, hooks.dataPrecheck.maxFiles))
      else None
    runForUpdate(
      jar,
      expectedVersion,
      dataRoot,
      livePort,
      requireHealthKeys = hooks.requireHealthKeys,
      requireLogMarker = hooks.requireLogMarker,
      logMarkerDeadlineMs = hooks.logMarkerDeadlineSec * 1000L,
      dataCopy = dataCopy
    )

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
