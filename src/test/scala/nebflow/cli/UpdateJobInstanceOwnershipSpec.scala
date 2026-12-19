package nebflow.cli

import cats.effect.{ExitCode, IO}
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.shared.{InstanceRegistration, PathUtil}
import nebflow.testsupport.TestPort

import java.nio.file.Files
import java.util.concurrent.TimeUnit
import scala.concurrent.duration.*

/**
 * #5388 同机多实例换包作业实例归属修复 — 三条硬要求的机械验收：
 *   1. update（旧路径 --from 与新路径 action=prepare/confirm）及重启辅助流程的
 *      端口/PID 只取自该 home 的登记面，绝不取自继承的 STAND_GATEWAY_PORT /
 *      STAND_HOST_PID；环境变量不一致时以登记为准并写日志（双方取值）。
 *   2. 回滚门校验被停掉的实例（同 home、同端口、版本）已在服务。
 *   3. 停掉后拉不起来必须报 ROLLBACK-FAILED（带 home、端口、最后日志尾部），
 *      不得报「旧版本在服务」。
 */
class UpdateJobInstanceOwnershipSpec extends FunSuite:

  private val incidentPort = 6138
  private val isolatedPort = 6139
  private val mainPid = 22724L
  private val isolatedPid = 17560L

  private def tmpRoot(prefix: String): os.Path = os.temp.dir(prefix = prefix)

  private def mkProbe(
    pid: Option[Long] = None,
    metaPid: Option[Long] = None,
    lockPid: Option[Long] = None,
    alive: Set[Long] = Set.empty,
    cmd: Map[Long, String] = Map.empty,
    listening: Map[Long, List[Int]] = Map.empty,
    configPort: Option[Int] = None
  ): InstanceRegistration.Probe =
    InstanceRegistration.Probe(
      readPid = _ => pid,
      readMetaPid = _ => metaPid,
      readLockPid = _ => lockPid,
      readConfigPort = _ => configPort,
      isAlive = p => alive.contains(p),
      isStandEngine = c => c.contains("nebflow.Main") || c.contains("stand-assembly") || c.contains("nebflow-assembly"),
      cmdLine = p => cmd.get(p),
      listeningPorts = p => listening.getOrElse(p, Nil)
    )

  private def engineCmd(home: os.Path, port: Int): String =
    s"java --add-opens java.base/java.lang=ALL-UNNAMED -jar /opt/stand/bin/stand-assembly-2026.12.16-beta.3.jar start --home ${home.toString} --port $port --daemon-child"

  // ── 硬要求 1：登记解析（端口/PID 不取 env；冲突写日志含双方取值）──────────

  test(
    "req1: incident replay — env port 6139 / host pid 17560 are ignored; registered pid/port win and WARN names both"
  ) {
    val root = tmpRoot("ownership-incident-")
    try
      val probe = mkProbe(
        pid = Some(mainPid),
        metaPid = Some(mainPid),
        alive = Set(mainPid),
        cmd = Map(mainPid -> engineCmd(root, incidentPort)),
        listening = Map(mainPid -> List(incidentPort))
      )
      val env = Map("STAND_GATEWAY_PORT" -> isolatedPort.toString, "STAND_HOST_PID" -> isolatedPid.toString)
      val r = InstanceRegistration.resolve(root, root, env, probe)
      val res = r.getOrElse(fail(s"resolution failed: $r"))
      assertEquals(res.port, incidentPort, "port must come from the registered instance (6138), not env 6139")
      assertEquals(res.pid, Some(mainPid), "pid must come from the registration (.pid), not env 17560")
      assert(res.portSource.contains("--port in command line of registered pid"), res.portSource)
      assert(res.warnings.exists(w => w.contains("STAND_GATEWAY_PORT=6139") && w.contains("6138")), res.warnings)
      assert(
        res.warnings.exists(w =>
          w.contains("STAND_HOST_PID=17560") && w.contains(mainPid.toString) && w.contains(".pid")
        ),
        res.warnings
      )
    finally os.remove.all(root)
  }

  test("req1: consistent env produces zero warnings (old path byte-unchanged behavior)") {
    val root = tmpRoot("ownership-consistent-")
    try
      val probe = mkProbe(
        pid = Some(mainPid),
        alive = Set(mainPid),
        cmd = Map(mainPid -> engineCmd(root, incidentPort)),
        listening = Map(mainPid -> List(incidentPort))
      )
      val env =
        Map("STAND_GATEWAY_PORT" -> incidentPort.toString, "STAND_HOST_PID" -> mainPid.toString)
      val res = InstanceRegistration.resolve(root, root, env, probe).getOrElse(fail("must resolve"))
      assertEquals(res.port, incidentPort)
      assertEquals(res.pid, Some(mainPid))
      assertEquals(res.warnings, Nil)
    finally os.remove.all(root)
  }

  test("req1: isolated home resolves its own registered pid command-line port, never inherited env") {
    val iso = tmpRoot("ownership-isolated-")
    try
      val probe = mkProbe(
        pid = Some(isolatedPid),
        alive = Set(isolatedPid),
        cmd = Map(isolatedPid -> engineCmd(iso, isolatedPort)),
        listening = Map(isolatedPid -> List(isolatedPort))
      )
      val env = Map("STAND_GATEWAY_PORT" -> incidentPort.toString, "STAND_HOST_PID" -> mainPid.toString)
      val res = InstanceRegistration.resolve(iso, iso, env, probe).getOrElse(fail("must resolve isolated"))
      assertEquals(res.port, isolatedPort)
      assertEquals(res.pid, Some(isolatedPid))
      assert(res.warnings.exists(_.contains("STAND_GATEWAY_PORT=6138")), res.warnings)
      assert(res.warnings.exists(_.contains("STAND_HOST_PID=22724")), res.warnings)
    finally os.remove.all(iso)
  }

  test("req1: registration priority .pid > .pid.meta > INSTANCE.lock; stale dead pid is skipped") {
    val root = tmpRoot("ownership-priority-")
    try
      // dead .pid, live .pid.meta
      val pMeta = mkProbe(
        pid = Some(111L),
        metaPid = Some(222L),
        alive = Set(222L),
        cmd = Map(222L -> engineCmd(root, 62001))
      )
      val r1 = InstanceRegistration.resolve(root, root, Map.empty, pMeta).getOrElse(fail("meta fallback"))
      assertEquals(r1.pid, Some(222L))
      assertEquals(r1.pidSource, Some(".pid.meta"))
      assertEquals(r1.port, 62001)

      // only live lock pid with no cmd port -> listening port wins
      val pLock = mkProbe(
        lockPid = Some(333L),
        alive = Set(333L),
        cmd = Map(333L -> engineCmd(root, 62002)),
        listening = Map(333L -> List(62002))
      )
      val r2 = InstanceRegistration.resolve(root, root, Map.empty, pLock).getOrElse(fail("lock fallback"))
      assertEquals(r2.pid, Some(333L))
      assertEquals(r2.pidSource, Some("db/INSTANCE.lock"))
      assertEquals(r2.port, 62002)

      // no live registered pid -> root config port
      val pCfg = mkProbe(pid = Some(444L), alive = Set.empty, configPort = Some(62003))
      val r3 = InstanceRegistration.resolve(root, root, Map.empty, pCfg).getOrElse(fail("config fallback"))
      assertEquals(r3.pid, None)
      assertEquals(r3.port, 62003)
      assert(r3.portSource.contains("config 'port' key"), r3.portSource)
    finally os.remove.all(root)
  }

  test(
    "req1 (P0): account root reads .pid/.pid.meta from the effective root (account root), never the host root's ledger"
  ) {
    val host = tmpRoot("ownership-acct-")
    try
      val acct = host / "accounts" / "acct-a"
      os.makeDir.all(acct)
      // 宿主机器根上是另一个账号的台账；账号根上才是本有效根的台账
      os.write.over(host / ".pid", "777")
      os.write.over(host / ".pid.meta", """{"pid":777}""")
      os.write.over(acct / ".pid", "555")
      val probe = InstanceRegistration.Probe(
        readPid = InstanceRegistration.readPidFile,
        readMetaPid = InstanceRegistration.readMetaPidFile,
        readLockPid = _ => None,
        readConfigPort = _ => Some(62100),
        isAlive = p => p == 555L || p == 556L || p == 777L,
        isStandEngine = _ => false,
        cmdLine = _ => None,
        listeningPorts = _ => Nil
      )
      val res = InstanceRegistration.resolve(host, acct, Map.empty, probe).getOrElse(fail("must resolve"))
      assertEquals(res.pid, Some(555L), "必须读有效根（账号根）的 .pid，不得读宿主根别人的台账")
      assertEquals(res.pidSource, Some(".pid"))
      assertEquals(res.machineRoot, host, "归属报告仍保留机器根")
      assertEquals(res.dataRoot, acct)
      assertEquals(res.port, 62100)

      // .pid 缺失时，.pid.meta 回落同样按有效根读
      os.remove(acct / ".pid")
      os.write.over(acct / ".pid.meta", """{"pid":556}""")
      val res2 = InstanceRegistration.resolve(host, acct, Map.empty, probe).getOrElse(fail("must resolve meta"))
      assertEquals(res2.pid, Some(556L))
      assertEquals(res2.pidSource, Some(".pid.meta"))
    finally os.remove.all(host)
  }

  test("req1: a registered pid whose command line proves another home is never adopted for this root's port") {
    val root = tmpRoot("ownership-otherhome-")
    try
      val other = tmpRoot("ownership-otherhome-b-")
      try
        val probe = mkProbe(
          pid = Some(mainPid),
          alive = Set(mainPid),
          cmd = Map(mainPid -> engineCmd(other, isolatedPort)),
          listening = Map(mainPid -> List(isolatedPort)),
          configPort = Some(62004)
        )
        val res = InstanceRegistration.resolve(root, root, Map.empty, probe).getOrElse(fail("must resolve via config"))
        assertEquals(res.port, 62004, "other-home pid's port must not be adopted")
        assert(!res.portSource.contains("registered pid"), res.portSource)
      finally os.remove.all(other)
    finally os.remove.all(root)
  }

  test("req1: isolated root without any registration or config port refuses (never brand default / env)") {
    val root = tmpRoot("ownership-refuse-")
    try
      val probe = mkProbe()
      val r = InstanceRegistration.resolve(root, root, Map("STAND_GATEWAY_PORT" -> "6138"), probe)
      assert(r.isLeft, s"isolated root with no own port must be refused: $r")
      assert(r.left.toOption.exists(_.contains("isolated data root")), r)
    finally os.remove.all(root)
  }

  test("req1: portFromCommandLine handles both --port N and --port=N") {
    assertEquals(InstanceRegistration.portFromCommandLine("java x --home /a --port 6139 --daemon-child"), Some(6139))
    val eqPort = TestPort.free()
    assertEquals(InstanceRegistration.portFromCommandLine(s"java x --port=$eqPort"), Some(eqPort))
    assertEquals(InstanceRegistration.portFromCommandLine("java x --port 0"), None)
  }

  test("req1: twoPhaseLocal uses injected registered port/oldPid and logs env-vs-registration WARN") {
    val root = tmpRoot("ownership-twophase-")
    val bin = root / "bin"
    os.makeDir.all(bin)
    val dataRoot = root / "data"
    os.makeDir.all(dataRoot)
    val jar = root / "stand-assembly-2026.12.18-beta.4.jar"
    val stagedJar = bin / "stand-assembly-2026.12.18-beta.4.jar"
    os.write.over(jar, "JAR")
    os.write.over(stagedJar, "JAR")
    val original = PathUtil.dataRoot
    var captured: Option[DetachedApply.Plan] = None
    val port = TestPort.free()
    val warn =
      s"WARN: ignoring inherited STAND_GATEWAY_PORT=6139 — instance registration for home $dataRoot serves port $port (--port); using the registered port"
    val resolved = InstanceRegistration.Resolved(
      machineRoot = dataRoot,
      dataRoot = dataRoot,
      pid = Some(424242L),
      pidSource = Some(".pid"),
      port = port,
      portSource = "--port in command line of registered pid 424242 (.pid)",
      warnings = List(warn)
    )
    val staged = UpdateStage.Staged(
      version = "2026.12.18-beta.4",
      sha256 = "abc123",
      jarName = stagedJar.last,
      stagedPath = stagedJar.toString,
      layout = DetachedApply.Layout.WinsortFlat,
      idempotentHit = false
    )
    val io = for
      _ <- IO(PathUtil.setDataRoot(dataRoot))
      outcome <- UpdateCommand.UpdateRun.twoPhaseLocal(
        jar,
        stageOnly = false,
        resolveL = () => Some((bin / "stand.cmd").toString),
        doStage = (_, _, _) => IO.pure(Right(staged)),
        doRegister = p =>
          IO {
            captured = Some(p); Right("registered")
          },
        fetchHealthVersion = IO.pure(Some("2026.12.16-beta.3")),
        doPrecheck = Some((_, _, _) => IO.pure(Right("precheck passed (injected)"))),
        resolveInstance = IO.pure(Right(resolved))
      )
      _ = assert(outcome.isInstanceOf[CliResult.Text], outcome.toString)
      plan = captured.getOrElse(fail("doRegister never called"))
      _ = assertEquals(plan.port, port, "plan port must be the registered port, not env 6139")
      _ = assertEquals(plan.oldPid, Some(424242L), "plan oldPid must be the registered pid")
      _ = assertEquals(plan.rollbackVersion, Some("2026.12.16-beta.3"))
      log = os.read(DetachedApply.logPath(dataRoot))
      _ = assert(log.contains(warn), s"warning must be appended to apply-restart.log: $log")
      _ = assert(log.contains("6139") && log.contains(port.toString), log)
    yield ()
    io.guarantee(IO {
      PathUtil.setDataRoot(original)
      os.remove.all(root)
    })
  }

  test("req1: twoPhaseLocal resolution failure refuses before any register/stop") {
    val root = tmpRoot("ownership-twophase-left-")
    val bin = root / "bin"
    os.makeDir.all(bin)
    val dataRoot = root / "data"
    os.makeDir.all(dataRoot)
    val jar = root / "stand-assembly-2026.12.18-beta.4.jar"
    val stagedJar = bin / "stand-assembly-2026.12.18-beta.4.jar"
    os.write.over(jar, "JAR")
    os.write.over(stagedJar, "JAR")
    val original = PathUtil.dataRoot
    var registered = 0
    val staged = UpdateStage.Staged(
      version = "2026.12.18-beta.4",
      sha256 = "abc123",
      jarName = stagedJar.last,
      stagedPath = stagedJar.toString,
      layout = DetachedApply.Layout.WinsortFlat,
      idempotentHit = false
    )
    val io = for
      _ <- IO(PathUtil.setDataRoot(dataRoot))
      outcome <- UpdateCommand.UpdateRun.twoPhaseLocal(
        jar,
        stageOnly = false,
        resolveL = () => Some((bin / "stand.cmd").toString),
        doStage = (_, _, _) => IO.pure(Right(staged)),
        doRegister = _ =>
          IO {
            registered += 1; Right("registered")
          },
        fetchHealthVersion = IO.pure(None),
        doPrecheck = Some((_, _, _) => IO.pure(Right("precheck passed (injected)"))),
        resolveInstance = IO.pure(Left("isolated root has no own registered port"))
      )
      _ = outcome match
        case CliResult.Error(msg, code) =>
          assertEquals(code, 1)
          assert(msg.contains("instance resolution failed"), msg)
          assert(msg.contains("NOT stopped"), msg)
        case other => fail(s"expected Error, got $other")
      _ = assertEquals(registered, 0, "no apply job may be registered on resolution failure")
    yield ()
    io.guarantee(IO {
      PathUtil.setDataRoot(original)
      os.remove.all(root)
    })
  }

  test("req1: remoteUpdate action=prepare/confirm opens the registered port, not env, and logs mismatch") {
    val root = tmpRoot("ownership-remote-")
    val dataRoot = root / "data"
    os.makeDir.all(dataRoot)
    val original = PathUtil.dataRoot
    val port = TestPort.free()
    val warn =
      s"WARN: ignoring inherited STAND_GATEWAY_PORT=6139 — instance registration for home $dataRoot serves port $port; using the registered port"
    val resolved = InstanceRegistration.Resolved(
      machineRoot = dataRoot,
      dataRoot = dataRoot,
      pid = Some(424242L),
      pidSource = Some(".pid"),
      port = port,
      portSource = "--port in command line of registered pid 424242 (.pid)",
      warnings = List(warn)
    )
    val io = for
      _ <- IO(PathUtil.setDataRoot(dataRoot))
      seen = scala.collection.mutable.ListBuffer[Int]()
      _ <- UpdateCommand.UpdateRun.remoteUpdate(
        "DEV-A",
        beta = true,
        apply = false,
        resolveInstance = IO.pure(Right(resolved)),
        openClientAt = p =>
          IO {
            seen += p; None
          }
      )
      _ <- UpdateCommand.UpdateRun.remoteUpdate(
        "DEV-A",
        beta = true,
        apply = true,
        resolveInstance = IO.pure(Right(resolved)),
        openClientAt = p =>
          IO {
            seen += p; None
          }
      )
      _ = assertEquals(seen.toList, List(port, port), "prepare/confirm both target the registered port")
      log = os.read(DetachedApply.logPath(dataRoot))
      _ = assert(log.contains(warn), log)
    yield ()
    io.guarantee(IO {
      PathUtil.setDataRoot(original)
      os.remove.all(root)
    })
  }

  test("req1: restart inline face starts on the registered port, never inherited env") {
    val root = tmpRoot("ownership-restart-inline-")
    val dataRoot = root / "data"
    os.makeDir.all(dataRoot)
    val original = PathUtil.dataRoot
    val port = TestPort.free()
    val warn =
      s"WARN: ignoring inherited STAND_GATEWAY_PORT=6139 — instance registration for home $dataRoot serves port $port; using the registered port"
    val resolved = InstanceRegistration.Resolved(
      machineRoot = dataRoot,
      dataRoot = dataRoot,
      pid = None,
      pidSource = None,
      port = port,
      portSource = "config 'port' key",
      warnings = List(warn)
    )
    val io = for
      _ <- IO(PathUtil.setDataRoot(dataRoot))
      launches = scala.collection.mutable.ListBuffer[(os.Path, Int, Boolean)]()
      outcome <- RestartCommand.runRestart(
        ProcessManager.StopOptions(),
        ProcessManager.StopDeps(),
        (home, port, noBrowser) =>
          IO {
            launches += ((home, port, noBrowser)); ExitCode.Success
          },
        precheck = () => IO.pure(Right("precheck passed (injected)")),
        resolveInstance = IO.pure(Right(resolved))
      )
      _ = assert(outcome.isInstanceOf[CliResult.Exit], outcome.toString)
      _ = assertEquals(launches.toList.map(_._2), List(port), "start leg port must be registered port")
      log = os.read(DetachedApply.logPath(dataRoot))
      _ = assert(log.contains(warn), log)
    yield ()
    io.guarantee(IO {
      PathUtil.setDataRoot(original)
      os.remove.all(root)
    })
  }

  test("req1: RestartHelper.buildRestartCommand pins --home/--port after --no-browser (both launcher and fallback)") {
    val win = nebflow.core.RestartHelper
      .buildRestartCommand(
        delaySeconds = 1,
        isWindows = true,
        launcherOpt = Some("""C:\tools\stand.cmd"""),
        javaBin = "java",
        jarPathOpt = None,
        homeOpt = Some("""C:\Users\x\.stand"""),
        portOpt = Some(6138)
      )
      .getOrElse(fail("win cmd"))
      .mkString(" ")
    assert(win.contains("""'C:\tools\stand.cmd' start --no-browser --home 'C:\Users\x\.stand' --port 6138"""), win)

    val unix = nebflow.core.RestartHelper
      .buildRestartCommand(
        delaySeconds = 1,
        isWindows = false,
        launcherOpt = Some("/opt/stand/bin/stand"),
        javaBin = "java",
        jarPathOpt = None,
        homeOpt = Some("/data/iso home"),
        portOpt = Some(6139)
      )
      .getOrElse(fail("unix cmd"))
      .mkString(" ")
    assert(unix.contains("exec '/opt/stand/bin/stand' start --no-browser --home '/data/iso home' --port 6139"), unix)

    val fallback = nebflow.core.RestartHelper
      .buildRestartCommand(
        delaySeconds = 1,
        isWindows = false,
        launcherOpt = None,
        javaBin = "/usr/bin/java",
        jarPathOpt = Some("/opt/stand/stand-assembly-2026.12.18-beta.4.jar"),
        homeOpt = Some("/data/iso"),
        portOpt = Some(6139)
      )
      .getOrElse(fail("fallback cmd"))
      .mkString(" ")
    assert(fallback.contains("start --no-browser --home '/data/iso' --port 6139"), fallback)
  }

  // ── 硬要求 2：回滚门校验同 home + 同端口 + 版本 ────────────────────────────

  private def rollbackPlan(root: os.Path, port: Int): DetachedApply.Plan =
    DetachedApply.Plan(
      kind = DetachedApply.Kind.Update,
      dataRoot = root / "data",
      installDir = root / "install",
      launcher = "/opt/stand/bin/stand",
      port = port,
      layout = DetachedApply.Layout.WinsortFlat,
      targetVersion = Some("2026.12.18-beta.4"),
      rollbackVersion = Some("2026.12.16-beta.3"),
      oldPid = Some(22724L),
      stopDeadlineSec = 3,
      healthDeadlineSec = 1
    )

  test("req2: both apply scripts pin stop legs to --home AND --port") {
    val root = tmpRoot("ownership-scripts-")
    try
      val plan = rollbackPlan(root, 62701)
      val ps1 = DetachedApply.renderPowerShell(plan)
      val sh = DetachedApply.renderBash(plan)
      assert(ps1.contains("stop leg: $Launcher stop --home $DataRoot --port $Port"), "PS stop log pins port")
      assert(ps1.contains("& $Launcher stop --home $DataRoot --port $Port 2>&1"), "PS stop leg pins --port")
      assert(
        ps1.contains(
          "& $Launcher stop --home $DataRoot --port $Port 2>&1 | ForEach-Object { Log \"rollback stop: $_\" }"
        ),
        "PS rollback stop pins --port"
      )
      assert(sh.contains("""stop --home "$DATA_ROOT" --port "$PORT""""), "bash stop pins --home/--port")
    finally os.remove.all(root)
  }

  test("req2: rollback gate verifies same home + port + version (not arbitrary health OK)") {
    val root = tmpRoot("ownership-rbgate-")
    try
      val plan = rollbackPlan(root, 62702)
      val ps1 = DetachedApply.renderPowerShell(plan)
      val sh = DetachedApply.renderBash(plan)

      // PS: RbHealth proves the listener belongs to this DataRoot before trusting health,
      // and checks the listener on $Port + expected rollback version.
      val psRbStart = ps1.indexOf("function RbHealth")
      val psRbEnd = ps1.indexOf("function RbWaitVerified")
      val psRb = ps1.substring(psRbStart, psRbEnd)
      assert(psRb.contains("IsVerifiedStandProc $lp"), psRb)
      assert(psRb.contains("same-home identity check for $DataRoot"), psRb)
      assert(psRb.contains("RbListenerPid"), "port-checked listener")
      assert(psRb.contains("if ($ExpectVersion -and \"$($j.version)\" -ne $ExpectVersion)"), "version gate")
      assert(ps1.contains("RbWaitVerified $RollbackVersion $HealthDeadlineSec"), "rollback waits via verified gate")
      assert(ps1.contains("RbWaitVerified $RollbackVersion 120"), "direct fallback waits via verified gate")

      // bash: rb_health_check verifies listener cmdline is a stand engine AND names DATA_ROOT,
      // on the plan PORT with the expected rollback version.
      val shRbStart = sh.indexOf("rb_health_check() {")
      val shRbEnd = sh.indexOf("rb_wait_verified() {")
      val shRb = sh.substring(shRbStart, shRbEnd)
      assert(shRb.contains("""ps -p "$__rlp" -o command="""), shRb)
      assert(shRb.contains("*nebflow.Main*|*stand-assembly*|*nebflow-assembly*"), shRb)
      assert(shRb.contains("""*"$DATA_ROOT"*"""), shRb)
      assert(shRb.contains("""grep -q "\"version\"[[:space:]]*:[[:space:]]*\"$1\""""), shRb)
      assert(sh.contains("rb_wait_verified \"$ROLLBACK_VERSION\" \"$HEALTH_DEADLINE\""), sh)
      assert(sh.contains("rb_wait_verified \"$ROLLBACK_VERSION\" 120"), sh)
    finally os.remove.all(root)
  }

  // ── 硬要求 3：ROLLBACK-FAILED 带 home/端口/日志尾部，不报旧版本在服务 ──────

  test(
    "req3: rollback failure alerts carry ROLLBACK-FAILED + home + port + log tail; failure never says previous version serving"
  ) {
    val root = tmpRoot("ownership-failedmsg-")
    try
      val plan = rollbackPlan(root, 62703)
      val ps1 = DetachedApply.renderPowerShell(plan)
      val sh = DetachedApply.renderBash(plan)

      val psAlertIdx = ps1.indexOf("ROLLBACK-FAILED ROLLBACK FAILED")
      assert(psAlertIdx >= 0, "PS alert must say ROLLBACK-FAILED (and legacy ROLLBACK FAILED substring)")
      val psTail = ps1.substring(psAlertIdx)
      assert(ps1.contains("Get-Content -LiteralPath $Log -Tail 20 -ErrorAction SilentlyContinue"), ps1)
      assert(psTail.contains("home $DataRoot"), psTail)
      assert(psTail.contains("port $Port could not be brought back"), psTail)
      assert(psTail.contains("last log lines (tail 20):"), psTail)
      assert(psTail.contains("$tail"), psTail)
      assert(psTail.contains("Log \"FATAL: rollback failed - home $DataRoot port $Port"), psTail)
      assert(psTail.contains("FATAL tail:"), psTail)
      assert(!psTail.contains("previous version serving"), "failure path must never claim previous version serving")
      val psLastSuccess = ps1.lastIndexOf("previous version serving")
      assert(psLastSuccess >= 0 && psLastSuccess < psAlertIdx, "only success branches may say previous version serving")

      val shAlertIdx = sh.indexOf("ROLLBACK-FAILED ROLLBACK FAILED")
      assert(shAlertIdx >= 0, "bash alert must say ROLLBACK-FAILED")
      val shTail = sh.substring(shAlertIdx)
      assert(shTail.contains("home %s"), shTail)
      assert(shTail.contains("\"$DATA_ROOT\" \"$PORT\""), shTail)
      assert(shTail.contains("tail -n 20"), shTail)
      assert(shTail.contains("FATAL: rollback failed - home $DATA_ROOT port $PORT"), shTail)
      assert(shTail.contains("FATAL tail:"), shTail)
      assert(
        !shTail.contains("previous version serving"),
        "bash failure path must never claim previous version serving"
      )
      val shLastSuccess = sh.lastIndexOf("previous version serving")
      assert(
        shLastSuccess >= 0 && shLastSuccess < shAlertIdx,
        "only bash success branches may say previous version serving"
      )
    finally os.remove.all(root)
  }

  // ── 执行级：bash 回滚失败路径真实跑一遍（stub launcher/lsof/curl）───────────

  private val onWindows = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  private def posixPath(p: os.Path): String =
    if !onWindows then p.toString
    else
      val s = p.toString.replace('\\', '/')
      s"/${s.charAt(0).toLower}/${s.substring(3)}"

  private def bashExe: Option[String] =
    if !onWindows then Some("/bin/bash")
    else
      List(
        "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
        "C:\\Program Files\\Git\\bin\\bash.exe",
        "C:\\Program Files (x86)\\Git\\usr\\bin\\bash.exe"
      ).find(p => Files.exists(java.nio.file.Paths.get(p)))

  private def freePort(): Int =
    scala.util.Using.resource(new java.net.ServerSocket(0))(_.getLocalPort)

  test(
    "req3 (exec): bash rollback-failure run writes ROLLBACK-FAILED alert with home/port/log tail and no success claim"
  ) {
    assume(bashExe.isDefined, "no bash available to execute rendered apply script")
    val root = tmpRoot("ownership-exec-")
    try
      val port = freePort()
      val installDir = root / "install"
      os.makeDir.all(installDir)
      val launcher = installDir / "stand"
      val calls = root / "launcher.calls"
      os.write.over(
        launcher,
        s"""#!/bin/sh
           |echo "$$@" >> '${calls.toString.replace("\\", "/")}'
           |exit 0
           |""".stripMargin
      )
      try os.perms.set(launcher, "rwxr-xr-x")
      catch case _: Throwable => ()
      val tools = root / "tools"
      os.makeDir.all(tools)
      os.write.over(tools / "lsof", "#!/bin/sh\nexit 0\n")
      os.write.over(tools / "curl", "#!/bin/sh\nprintf '{\\\"status\\\":\\\"ok\\\"}'\n")
      os.write.over(tools / "uname", "#!/bin/sh\necho Linux\n")
      List("lsof", "curl", "uname").foreach { n =>
        try os.perms.set(tools / n, "rwxr-xr-x")
        catch case _: Throwable => ()
      }
      val plan = DetachedApply
        .Plan(
          kind = DetachedApply.Kind.Update,
          dataRoot = root / "data",
          installDir = installDir,
          launcher = launcher.toString,
          port = port,
          layout = DetachedApply.Layout.WinsortFlat,
          targetVersion = Some("2026.12.18-beta.4"),
          rollbackVersion = Some("2026.12.16-beta.3"),
          oldPid = None,
          stopDeadlineSec = 3,
          healthDeadlineSec = 1
        )
      val scriptPath = plan.dataRoot / "apply" / DetachedApply.ScriptNameBash
      os.makeDir.all(scriptPath / os.up)
      os.write.over(scriptPath, DetachedApply.renderBash(plan))
      try os.perms.set(scriptPath, "rwxr-xr-x")
      catch case _: Throwable => ()
      val pb = new ProcessBuilder(bashExe.get, scriptPath.toString).redirectErrorStream(true)
      pb.environment().put("PATH", posixPath(tools) + ":/usr/bin:/bin")
      val proc = pb.start()
      val out = new String(proc.getInputStream.readAllBytes(), "UTF-8")
      val code = proc.waitFor(60, TimeUnit.SECONDS)
      assert(code, s"bash apply did not finish: $out")
      assertEquals(proc.exitValue(), 4, s"update start-gate failure exits 4:\n$out")
      val st = DetachedApply.readState(plan.dataRoot).unsafeRunSync().getOrElse(fail("no state"))
      assertEquals(st.phase, "failed", s"state=$st log=${os.read(DetachedApply.logPath(plan.dataRoot))}")
      val alert = DetachedApply.applyDir(plan.dataRoot) / "ROLLBACK-FAILED-alert.txt"
      assert(os.exists(alert), "ROLLBACK-FAILED-alert.txt must exist")
      val alertText = os.read(alert)
      assert(alertText.contains("ROLLBACK-FAILED"), alertText)
      assert(alertText.contains("ROLLBACK FAILED"), alertText)
      assert(alertText.contains(plan.dataRoot.toString), alertText)
      assert(alertText.contains(port.toString), alertText)
      assert(alertText.contains("last log lines (tail -n 20):"), alertText)
      assert(alertText.contains("ROLLBACK: new version failed the health gate"), alertText)
      assert(!alertText.contains("previous version serving"), alertText)
      val log = os.read(DetachedApply.logPath(plan.dataRoot))
      assert(log.contains(s"FATAL: rollback failed - home ${plan.dataRoot} port $port"), log)
      assert(log.contains("FATAL tail:"), log)
      assert(!log.contains("previous version serving"), log)
      val callLines = os.read(calls)
      assert(callLines.contains(s"stop --home ${plan.dataRoot} --port $port"), callLines)
    finally os.remove.all(root)
  }

end UpdateJobInstanceOwnershipSpec
