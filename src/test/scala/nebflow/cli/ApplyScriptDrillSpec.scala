package nebflow.cli

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.GuardPlan
import nebflow.core.hotrestart.HealthHttp
import nebflow.gateway.GatewayConfig
import nebflow.shared.PathUtil
import nebflow.testsupport.TestWait

import java.net.{InetSocketAddress, ServerSocket}
import java.nio.file.Files
import java.util.concurrent.TimeUnit
import scala.concurrent.duration.*

/**
 * 换包收回产品能力批（2026-12-16）· 真包隔离演练（gated）：
 *
 *   - `-Dstand.host.drill=1`
 *   - `-Dapply.e2e.jar.new=<assembly jar>`（新包）
 *   - `-Dapply.e2e.jar.old=<assembly jar>`（旧包）
 *   - `-Dapply.drill.base=<empty dir>`（证据/隔离根；全部在隔离 home + 隔离回环端口）
 *   - `-Dapply.drill.launcher=<stand.cmd>`（默认复制本机已装 launcher 的读本）
 *
 * 覆盖三条真进程链路（不碰生产 :6138 / 生产数据根 / 计划任务 —— 不注册
 * schtasks，用唯一演练任务名直接 PowerShell -File 启动本分支渲染的 apply 脚本）：
 *   1. 正常本地包更新：停前数据副本 canary（lag 键 + lag-scorecard 标记）→ 停旧
 *      （端口释放 + 实例锁释放）→ 起新 → 起后门（健康键 + post-start 钩子 + 日志
 *      标记）→ done；暂停旗标 finally 清除。
 *   2. 假失败（新包起不来）：起新健康门失败 → 独立回滚腿隔离坏包并拉起旧版 →
 *      rolled-back，旧版继续服务。
 *   3. 回滚也救不回来：停旧走身份校验强杀成功，但回滚无可用旧包 → 告警文件
 *      ROLLBACK-FAILED-alert.txt + state=failed + 无监听，暂停旗标仍清除。
 */
class ApplyScriptDrillSpec extends FunSuite:

  override def munitTimeout: FiniteDuration = 900.seconds

  private val enabled = sys.props.get("stand.host.drill").contains("1")
  private val baseDir = sys.props.get("apply.drill.base").map(p => os.Path(p.trim, os.pwd))
  private val newJar = sys.props.get("apply.e2e.jar.new").map(p => os.Path(p.trim, os.pwd)).filter(os.exists)
  private val oldJar = sys.props.get("apply.e2e.jar.old").map(p => os.Path(p.trim, os.pwd)).filter(os.exists)

  private val launcherSrc = os.Path(
    sys.props.getOrElse("apply.drill.launcher", "C:\\Users\\admin\\AppData\\Local\\stand\\stand.cmd"),
    os.pwd
  )

  private def gate(): Unit =
    assume(
      enabled && baseDir.isDefined && newJar.isDefined && oldJar.isDefined && os.exists(launcherSrc),
      "set -Dstand.host.drill=1 -Dapply.e2e.jar.new=<jar> -Dapply.e2e.jar.old=<jar> -Dapply.drill.base=<dir> to run the apply drill"
    )
    val b = baseDir.get
    assert(
      !b.toString.toLowerCase.contains("appdata") && !b.toString.toLowerCase.contains("stand-data"),
      s"drill base must be an isolated directory inside the workspace tmp tree: $b"
    )
    os.makeDir.all(b)

  // ── 小工具 ────────────────────────────────────────────────────────────

  /** Bind an ephemeral loopback port and release it so concurrent/rerun drills never collide. */
  private def freePort(): Int =
    val ss = new ServerSocket()
    try
      ss.bind(new InetSocketAddress("127.0.0.1", 0))
      ss.getLocalPort
    finally ss.close()

  private def cleanEnv(pb: ProcessBuilder, root: os.Path): Unit =
    pb.environment().remove("GATEWAY_PORT")
    pb.environment().remove("STAND_GATEWAY_PORT")
    pb.environment().remove("NEBFLOW_GATEWAY_PORT")
    pb.environment().put("STAND_HOME", root.toString)
    pb.environment().put("NEBFLOW_HOME", root.toString)
    pb.environment().put("STAND_UPDATE_PRE_STOP_HOOK", "")
    pb.environment().put("STAND_UPDATE_POST_START_HOOK", "")
    ()

  private def writeConfig(root: os.Path, port: Int, extra: String = ""): Unit =
    val body = s"""{"port": $port${if extra.isEmpty then "" else ", " + extra}}"""
    os.write.over(root / ("stand" + ".json"), body, createFolders = true)

  private def copyLauncher(installDir: os.Path): os.Path =
    os.makeDir.all(installDir)
    val dst = installDir / "stand.cmd"
    os.copy.over(launcherSrc, dst)
    dst

  private def healthJson(port: Int): Option[io.circe.Json] =
    HealthHttp.fetchSync("127.0.0.1", port, 1500).toOption

  private def waitHealthy(port: Int, expectedVersion: String, deadlineSec: Int): Option[io.circe.Json] =
    val dl = System.currentTimeMillis() + deadlineSec * 1000L
    var out: Option[io.circe.Json] = None
    while out.isEmpty && System.currentTimeMillis() < dl do
      val h = healthJson(port).filter { j =>
        j.hcursor.downField("status").as[String].toOption.contains("ok") &&
        j.hcursor.downField("version").as[String].toOption.contains(expectedVersion)
      }
      if h.isDefined then out = h else TestWait.pause(500L)
    out

  private def listenerPid(port: Int): Option[Long] =
    try
      val pb = new ProcessBuilder("netstat", "-ano", "-p", "tcp")
      pb.redirectErrorStream(true)
      val p = pb.start()
      val rows = new String(p.getInputStream.readAllBytes(), "UTF-8")
      p.waitFor(20, TimeUnit.SECONDS)
      rows.linesIterator.toList.flatMap { line =>
        val cols = line.trim.split("\\s+")
        if cols.length >= 5 && cols(0) == "TCP" && cols(3) == "LISTENING" then
          val addr = cols(1)
          val idx = addr.lastIndexOf(':')
          if idx > 0 && addr.substring(idx + 1) == port.toString then cols.last.toLongOption else None
        else None
      }.headOption
    catch case _: Throwable => None

  private def cmdlineOf(pid: Long): Option[String] =
    val fromHandle =
      try
        val opt = java.lang.ProcessHandle.of(pid)
        if opt.isPresent then Option(opt.get().info().commandLine().orElse("")).filter(_.nonEmpty)
        else None
      catch case _: Throwable => None
    fromHandle.map(_.replace("\u0000", " ")).orElse {
      try
        val pb = new ProcessBuilder(
          "powershell",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          s"(Get-CimInstance Win32_Process -Filter 'ProcessId=$pid').CommandLine"
        )
        pb.redirectErrorStream(true)
        val p = pb.start()
        val out = new String(p.getInputStream.readAllBytes(), "UTF-8").trim
        p.waitFor(20, TimeUnit.SECONDS)
        Option(out).filter(_.nonEmpty)
      catch case _: Throwable => None
    }

  private def startOldInstance(installDir: os.Path, launcher: os.Path, root: os.Path, port: Int, log: os.Path): Unit =
    val pb = new ProcessBuilder(
      launcher.toString,
      "start",
      "--home",
      root.toString,
      "--port",
      port.toString,
      "--no-browser"
    )
    pb.directory(root.toIO)
    cleanEnv(pb, root)
    pb.redirectErrorStream(true)
    pb.redirectOutput(ProcessBuilder.Redirect.appendTo(log.toIO))
    val p = pb.start()
    assert(p.waitFor(150, TimeUnit.SECONDS), s"launcher start did not return within 150s: $launcher")
    val code = p.exitValue()
    assert(code == 0, s"launcher start exited $code (log tail: ${tailOf(log)})")
    val oldV = UpdateStage.versionOfJar((os.list(installDir).map(_.last).filter(_.endsWith(".jar")).head)).get
    assert(
      waitHealthy(port, oldV, 90).isDefined,
      s"old instance did not become healthy on $port (log tail: ${tailOf(log)})"
    )

  private def tailOf(path: os.Path, n: Int = 10): String =
    try
      if os.exists(path) then os.read.lines(path).takeRight(n).mkString(" | ")
      else ""
    catch case _: Throwable => ""

  /** 停掉并核验本演练 root 的实例（精确 pid + 命令行校验，绝不按模式杀）。 */
  private def stopDrillInstance(root: os.Path, port: Int, label: String): String =
    val pidFromFile =
      try if os.exists(root / ".pid") then os.read(root / ".pid").trim.toLongOption else None
      catch case _: Throwable => None
    val targets = (pidFromFile.toList ++ listenerPid(port).toList).distinct
    targets.foreach { pid =>
      val cmd = cmdlineOf(pid)
      if cmd.exists(c => c.contains(root.toString) || c.contains("stand-assembly")) then
        java.lang.ProcessHandle.of(pid).ifPresent(h => h.destroyForcibly())
    }
    val dl = System.currentTimeMillis() + 20_000L
    while (listenerPid(port).isDefined || targets.exists(pid => java.lang.ProcessHandle.of(pid).isPresent)) &&
      System.currentTimeMillis() < dl
    do TestWait.pause(250L)
    val alive = targets.filter(pid => java.lang.ProcessHandle.of(pid).isPresent)
    val stillListening = SingleInstanceGuard.connectProbeAccepted(port)
    assert(alive.isEmpty, s"$label: drill pids still alive after stop: $alive")
    assert(!stillListening, s"$label: drill port $port still listening after stop")
    s"$label cleanup: pids=$targets gone, port $port free"

  private def waitFinalState(root: os.Path, timeoutSec: Int): DetachedApply.ApplyState =
    val finalPhases = Set("done", "failed", "rolled-back", "interrupted")
    val dl = System.currentTimeMillis() + timeoutSec * 1000L
    var out: Option[DetachedApply.ApplyState] = None
    while out.isEmpty && System.currentTimeMillis() < dl do
      val st = DetachedApply.readState(root).unsafeRunSync()
      if st.exists(s => finalPhases.contains(s.phase)) then out = st else TestWait.pause(1000L)
    out.getOrElse(
      fail(
        s"apply did not reach a final state within ${timeoutSec}s (state=${DetachedApply.readState(root).unsafeRunSync()}, log tail: ${tailOf(DetachedApply.logPath(root), 15)})"
      )
    )

  /**
   * 演练注册面：与生产 `DetachedApply.register` 在 Windows 上同构（touch 暂停旗标 →
   * 渲染 ps1（BOM 契约）→ 解析闸 → 写 registered state → 分离启动脚本），唯一差别
   * 是不注册 Windows 计划任务（演练零接触任务计划程序），改由 PowerShell -File 直启。
   */
  private def drillRegister(
    root: os.Path,
    launcher: os.Path,
    installDir: os.Path,
    taskName: String,
    tweak: DetachedApply.Plan => DetachedApply.Plan
  ): DetachedApply.Plan => IO[Either[String, String]] = plan =>
    val p = tweak(
      plan.copy(
        dataRoot = root,
        launcher = launcher.toString,
        installDir = installDir,
        winTask = taskName
      )
    )
    IO.blocking {
      GuardPlan.touchPauseFlag(p.dataRoot)
      val script = DetachedApply.applyDir(p.dataRoot) / DetachedApply.ScriptNamePs1
      os.makeDir.all(script / os.up)
      Files.write(script.toNIO, DetachedApply.ps1Bytes(DetachedApply.renderPowerShell(p), isWindows = true))
      script
    }.flatMap { script =>
      DetachedApply.livePsParse(script).flatMap {
        case Some(diag) => IO.pure(Left(s"drill apply script failed PowerShell parse gate: $diag"))
        case None =>
          DetachedApply.writeRegisteredState(p).attempt.flatMap {
            case Left(e) => IO.pure(Left(s"drill registered state write failed: ${e.getMessage}"))
            case Right(_) =>
              IO.blocking {
                val out = DetachedApply.applyDir(p.dataRoot) / "drill-spawn.out"
                val pb = new ProcessBuilder(
                  "powershell",
                  "-NoProfile",
                  "-ExecutionPolicy",
                  "Bypass",
                  "-WindowStyle",
                  "Hidden",
                  "-File",
                  script.toString
                )
                pb.redirectErrorStream(true)
                pb.redirectOutput(ProcessBuilder.Redirect.appendTo(out.toIO))
                val proc = pb.start()
                Right(
                  s"drill detached apply script started (pid=${proc.pid()}, script=$script, task name '$taskName' never registered)"
                )
              }.attempt
                .map(_.getOrElse(Left("drill spawn failed")))
          }
      }
    }

  private def cliText(r: CliResult): String =
    r match
      case CliResult.Text(lines) => lines.mkString("\n")
      case CliResult.Error(msg, _) => s"ERROR: $msg"
      case other => other.toString

  private def hookScript(path: os.Path, marker: os.Path): Unit =
    val content =
      s"""Add-Content -LiteralPath '${marker.toString.replace(
          "'",
          "''"
        )}' -Value ("phase=" + $$env:STAND_UPDATE_PHASE + " target=" + $$env:STAND_UPDATE_TARGET_VERSION)
         |exit 0
         |""".stripMargin
    os.write.over(path, content, createFolders = true)

  // ── 1. 正常本地包更新（预检 → 停旧 → 起新 → 起后门 → done）──────────────

  test("drill: local package update precheck(data-copy+lag+marker) -> stop -> start -> post-start gate -> done") {
    gate()
    val root = baseDir.get / "good"
    if os.exists(root) then os.remove.all(root)
    os.makeDir.all(root / "logs")
    val port = freePort()
    assert(!SingleInstanceGuard.connectProbeAccepted(port), s"drill port $port already in use")
    val copyDir = root / "data-copy"
    os.makeDir.all(copyDir / "sessions")
    os.write.over(copyDir / "sessions" / "big.ui.json", "X" * (1024 * 1024))
    os.write.over(copyDir / "sessions" / "small.json", "Y" * 2048)

    val preStopMarker = root / "hooks" / "pre-stop-ran.txt"
    val postStartMarker = root / "hooks" / "post-start-ran.txt"
    hookScript(root / "hooks" / "update-pre-stop.ps1", preStopMarker)
    hookScript(root / "hooks" / "update-post-start.ps1", postStartMarker)
    val copyDirEsc = copyDir.toString.replace("\\", "\\\\")
    writeConfig(
      root,
      port,
      s""""update": {"requireHealthKeys": ["lag"], "requireLogMarker": "lag-scorecard:", "logMarkerDeadlineSec": 150, "dataPrecheck": {"enabled": true, "sourceDir": "$copyDirEsc", "maxBytes": 33554432, "maxFiles": 4}}"""
    )
    PathUtil.setDataRoot(root)
    val settings = UpdateHooks.resolve(root)
    assert(settings.preStopHook.exists(_.endsWith("update-pre-stop.ps1")), settings.toString)
    assert(settings.postStartHook.exists(_.endsWith("update-post-start.ps1")), settings.toString)
    assert(
      settings.dataPrecheck.enabled && settings.dataPrecheck.sourceDir.contains(copyDir.toString),
      settings.toString
    )
    assertEquals(
      GatewayConfig.load.unsafeRunSync().port.value,
      port,
      "drill GatewayConfig must resolve the isolated port"
    )

    val installDir = root / "install"
    val launcher = copyLauncher(installDir)
    val oldV = UpdateStage.versionOfJar(oldJar.get.last).get
    val newV = UpdateStage.versionOfJar(newJar.get.last).get
    os.copy.over(oldJar.get, installDir / oldJar.get.last)

    startOldInstance(installDir, launcher, root, port, root / "logs" / "old-start.out")
    val oldPid = listenerPid(port).getOrElse(fail(s"no listener on $port after old start"))
    assert(os.exists(root / "db" / "INSTANCE.lock"), "old instance must hold db/INSTANCE.lock")

    val r = UpdateCommand.UpdateRun
      .twoPhaseLocal(
        newJar.get,
        stageOnly = false,
        resolveL = () => Some(launcher.toString),
        doRegister =
          drillRegister(root, launcher, installDir, s"StandApplyDrillGood-${System.currentTimeMillis()}", identity),
        fetchHealthVersion = IO.pure(Some(oldV)),
        settings = settings
      )
      .unsafeRunSync()
    val text = cliText(r)
    assert(!text.startsWith("ERROR:"), s"twoPhaseLocal failed: $text")
    assert(text.contains("phase2 promoted + detached apply registered"), text)
    assert(text.contains("precheck passed"), text)
    assert(text.contains("data copy 2 file(s)"), text)
    assert(text.contains("log marker 'lag-scorecard:' seen"), text)

    val st = waitFinalState(root, 300)
    assertEquals(st.phase, "done", s"state=$st log=${tailOf(DetachedApply.logPath(root), 20)}")
    val h = waitHealthy(port, newV, 20).getOrElse(fail(s"new version $newV not serving on $port"))
    assert(h.hcursor.downField("lag").focus.isDefined, s"health must carry lag: $h")
    val newPid = listenerPid(port).getOrElse(fail("no listener after update"))
    assert(newPid != oldPid, s"listener pid must change: old=$oldPid new=$newPid")
    assert(!java.lang.ProcessHandle.of(oldPid).isPresent, s"old pid $oldPid still alive")
    val log = os.read(DetachedApply.logPath(root))
    assert(log.contains("precheck: PASS"), log)
    assert(log.contains("dataCopyFiles=2"), log)
    assert(log.contains("hook[pre-stop]:") && log.contains("hook[pre-stop] exit=0"), log)
    assert(log.contains(s"stop leg: port $port free and instance lock released"), log)
    assert(log.contains("hook[post-start]:") && log.contains("hook[post-start] exit=0"), log)
    assert(log.contains("post-start health keys OK: lag"), log)
    assert(log.contains("post-start log marker FOUND"), log)
    assert(log.contains("=== apply done ==="), log)
    assert(os.exists(preStopMarker) && os.exists(postStartMarker), "hook markers must exist")
    val pauseFlag = root / "logs" / "watchdog-paused"
    assert(!os.exists(pauseFlag), "watchdog pause flag must be cleared by finally")
    println(s"[drill-good] oldPid=$oldPid newPid=$newPid oldV=$oldV newV=$newV state=${st.phase}")
    println(s"[drill-good] ${stopDrillInstance(root, port, "good")}")
    os.write.over(baseDir.get / "drill-good-result.txt", s"state=done newPid=$newPid oldPid=$oldPid\n$text\n")
  }

  // ── 2. 假失败（新包起不来）→ 独立回滚拉起旧版 ─────────────────────────────

  test("drill: bad new jar fails the health gate -> independent rollback starts old version -> rolled-back") {
    gate()
    val root = baseDir.get / "rollback-ok"
    if os.exists(root) then os.remove.all(root)
    os.makeDir.all(root / "logs")
    val port = freePort()
    assert(!SingleInstanceGuard.connectProbeAccepted(port), s"drill port $port already in use")
    writeConfig(root, port)
    PathUtil.setDataRoot(root)

    val installDir = root / "install"
    val launcher = copyLauncher(installDir)
    val oldV = UpdateStage.versionOfJar(oldJar.get.last).get
    os.copy.over(oldJar.get, installDir / oldJar.get.last)
    startOldInstance(installDir, launcher, root, port, root / "logs" / "old-start.out")
    val oldPid = listenerPid(port).getOrElse(fail(s"no listener on $port after old start"))

    val badJar = root / "bad" / "stand-assembly-2026.12.16-beta.99.jar"
    os.write.over(badJar, "this is not a jar file".getBytes("UTF-8"), createFolders = true)
    val settings = UpdateHooks(requireHealthKeys = List("lag"), requireLogMarker = None)
    val r = UpdateCommand.UpdateRun
      .twoPhaseLocal(
        badJar,
        stageOnly = false,
        resolveL = () => Some(launcher.toString),
        doRegister = drillRegister(
          root,
          launcher,
          installDir,
          s"StandApplyDrillRollback-${System.currentTimeMillis()}",
          p => p.copy(healthDeadlineSec = 25, stopDeadlineSec = 20)
        ),
        fetchHealthVersion = IO.pure(Some(oldV)),
        settings = settings,
        doPrecheck = Some((_, _, _) => IO.pure(Right("drill: precheck bypassed to exercise the script rollback leg")))
      )
      .unsafeRunSync()
    val text = cliText(r)
    assert(!text.startsWith("ERROR:"), s"twoPhaseLocal failed: $text")

    val st = waitFinalState(root, 240)
    assertEquals(st.phase, "rolled-back", s"state=$st log=${tailOf(DetachedApply.logPath(root), 20)}")
    val h = waitHealthy(port, oldV, 20).getOrElse(fail(s"old version $oldV not serving after rollback on $port"))
    assertEquals(h.hcursor.downField("status").as[String].toOption, Some("ok"))
    val listener = listenerPid(port).getOrElse(fail("no listener after rollback"))
    assert(listener != oldPid, s"rollback must start a fresh process: oldPid=$oldPid listener=$listener")
    val log = os.read(DetachedApply.logPath(root))
    assert(log.contains("ROLLBACK: new version failed the health gate"), log)
    assert(log.contains("quarantined staged jar"), log)
    assert(log.contains("rollback verify: listener pid"), log)
    assert(log.contains("rollback complete"), log)
    val installNames = os.list(installDir).map(_.last)
    assert(!installNames.contains("stand-assembly-2026.12.16-beta.99.jar"), installNames.toString)
    assert(installNames.exists(_.startsWith("stand-assembly-2026.12.16-beta.99.jar.bak-")), installNames.toString)
    assert(!os.exists(root / "logs" / "watchdog-paused"), "pause flag must be cleared")
    assert(
      !os.exists(DetachedApply.applyDir(root) / "ROLLBACK-FAILED-alert.txt"),
      "no alert file for a recovered rollback"
    )
    println(s"[drill-rollback-ok] oldPid=$oldPid listener=$listener oldV=$oldV state=${st.phase}")
    println(s"[drill-rollback-ok] ${stopDrillInstance(root, port, "rollback-ok")}")
    os.write.over(
      baseDir.get / "drill-rollback-ok-result.txt",
      s"state=rolled-back oldV=$oldV listener=$listener oldPid=$oldPid\n$text\n"
    )
  }

  // ── 3. 回滚也救不回来 → 兜底失败告警 + 身份校验强杀停旧 ───────────────────

  test("drill: identity-gated force stop succeeds but rollback has no startable jar -> alert file + failed state") {
    gate()
    val root = baseDir.get / "rollback-fail"
    if os.exists(root) then os.remove.all(root)
    os.makeDir.all(root / "logs")
    val port = freePort()
    assert(!SingleInstanceGuard.connectProbeAccepted(port), s"drill port $port already in use")
    writeConfig(root, port)
    PathUtil.setDataRoot(root)

    val oldInstall = root / "old-install"
    val oldLauncher = copyLauncher(oldInstall)
    val oldV = UpdateStage.versionOfJar(oldJar.get.last).get
    os.copy.over(oldJar.get, oldInstall / oldJar.get.last)
    startOldInstance(oldInstall, oldLauncher, root, port, root / "logs" / "old-start.out")
    val oldPid = listenerPid(port).getOrElse(fail(s"no listener on $port after old start"))

    // apply 安装面只有 launcher（没有旧包、没有回滚包）：坏新包落位后回滚无任何可启动包。
    val installDir = root / "install"
    val launcher = copyLauncher(installDir)
    val badJar = root / "bad" / "stand-assembly-2026.12.16-beta.99.jar"
    os.write.over(badJar, "this is not a jar file".getBytes("UTF-8"), createFolders = true)
    val settings = UpdateHooks(requireHealthKeys = List("lag"), requireLogMarker = None)
    val r = UpdateCommand.UpdateRun
      .twoPhaseLocal(
        badJar,
        stageOnly = false,
        resolveL = () => Some(launcher.toString),
        doRegister = drillRegister(
          root,
          launcher,
          installDir,
          s"StandApplyDrillFail-${System.currentTimeMillis()}",
          p => p.copy(healthDeadlineSec = 10, stopDeadlineSec = 6)
        ),
        fetchHealthVersion = IO.pure(Some(oldV)),
        settings = settings,
        doPrecheck =
          Some((_, _, _) => IO.pure(Right("drill: precheck bypassed to exercise the rollback-failure alert")))
      )
      .unsafeRunSync()
    val text = cliText(r)
    assert(!text.startsWith("ERROR:"), s"twoPhaseLocal failed: $text")

    val st = waitFinalState(root, 240)
    assertEquals(st.phase, "failed", s"state=$st log=${tailOf(DetachedApply.logPath(root), 20)}")
    val alert = DetachedApply.applyDir(root) / "ROLLBACK-FAILED-alert.txt"
    assert(
      os.exists(alert),
      s"rollback failure must write the alert file; log=${tailOf(DetachedApply.logPath(root), 20)}"
    )
    val alertText = os.read(alert)
    assert(alertText.contains("ROLLBACK FAILED"), alertText)
    assert(alertText.contains(port.toString), alertText)
    val log = os.read(DetachedApply.logPath(root))
    assert(log.contains("identity verified"), log)
    assert(log.contains("Stop-Process sent to pid"), log)
    assert(log.contains("rollback fallback: no rollback jar available"), log)
    assert(log.contains("FATAL: rollback failed"), log)
    assert(!java.lang.ProcessHandle.of(oldPid).isPresent, s"old pid $oldPid must be gone after force stop")
    assert(listenerPid(port).isEmpty, s"port $port must have no listener after failed rollback")
    assert(!os.exists(root / "logs" / "watchdog-paused"), "pause flag must be cleared in finally even on failure")
    println(s"[drill-rollback-fail] oldPid=$oldPid state=${st.phase} alert=${alert.toString}")
    println(s"[drill-rollback-fail] ${stopDrillInstance(root, port, "rollback-fail")}")
    os.write.over(
      baseDir.get / "drill-rollback-fail-result.txt",
      s"state=failed oldPid=$oldPid alert=$alert\n$text\n"
    )
  }
