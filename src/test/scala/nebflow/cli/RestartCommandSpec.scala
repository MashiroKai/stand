package nebflow.cli

import cats.effect.unsafe.implicits.global
import cats.effect.{ExitCode, IO}
import munit.FunSuite
import nebflow.shared.PathUtil

/**
 * `nebflow restart` orchestration (phase 2 daemon plan §5,
 * RestartCommandSpec): the stop leg is driven through stub deps and the
 * launch leg through an injected stub — "refused stop ⇒ zero spawns" is the
 * load-bearing assertion (a restart must never start a second instance over
 * a refused stop).
 */
class RestartCommandSpec extends FunSuite:

  /**
   * 隔离根（临时数据根）。自 隔离实例误伤批 2026-11-04 起，被覆盖的数据根**必须**
   * 自带端口声明才允许起实例（绝不静默回落品牌缺省口 6138）——本 spec 的临时根
   * 因此写一份 `nebflow.json` 声明自己的端口；这条纪律本身由
   * `IsolatedInstanceScopeSpec` 的 spec A/C 正面钉。
   */
  private val TempRootPort = 21033

  private def withTempRoot(f: => Unit): Unit =
    val original = PathUtil.dataRoot
    val tmp = os.temp.dir(prefix = "restart-spec-")
    try
      PathUtil.setDataRoot(tmp)
      os.write.over(tmp / nebflow.shared.Branding.configFileName, s"""{"port": $TempRootPort}""", createFolders = true)
      f
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)

  private val NebCmd = "java -cp /opt/nebflow/nebflow-assembly-1.0.jar nebflow.Main start"

  private def selfPid(): Long = java.lang.ProcessHandle.current().pid()

  /** 内核分配的空闲回环口（测试纪律：不写死端口字面量）。 */
  private def freePort(): Int =
    scala.util.Using.resource(new java.net.ServerSocket(0))(_.getLocalPort)

  /** StopDeps that never signal: stop outcome shaped by `aliveAfterDestroy`. */
  private def depsRefusing(readCmd: Long => Option[String]): ProcessManager.StopDeps =
    ProcessManager.StopDeps(
      readCmd = readCmd,
      listeningPortsOf = _ => Nil,
      listenerAlive = _ => false,
      destroy = _ => (),
      isRunning = _ => true, // stays alive ⇒ graceful stop fails closed
      graceTimeoutMs = 0L,
      drainTimeoutMs = 0L,
      pollMs = 0L
    )

  test("stop refused ⇒ restart refuses, zero spawns, exit 1") {
    withTempRoot {
      ProcessManager.writePid(selfPid())
      val launches = scala.collection.mutable.ListBuffer[String]()
      val res = RestartCommand
        .runRestart(
          ProcessManager.StopOptions(),
          depsRefusing(_ => Some("sleep 9876")),
          (home, port, noBrowser) => IO { launches += s"$home/$port/$noBrowser"; ExitCode.Success },
          precheck = () => IO.pure(Right("precheck passed (injected)"))
        )
        .unsafeRunSync()
      res match
        case CliResult.Error(msg, code) =>
          assertEquals(code, 1)
          assert(msg.contains("not starting"), msg)
        case other => fail(s"expected Error, got $other")
      assert(launches.isEmpty)
    }
  }

  test("precheck failure ⇒ restart refuses before any stop signal, zero spawns, exit 1") {
    withTempRoot {
      val launches = scala.collection.mutable.ListBuffer[String]()
      val res = RestartCommand
        .runRestart(
          ProcessManager.StopOptions(),
          depsRefusing(_ => Some("sleep 9876")),
          (home, port, noBrowser) => IO { launches += s"$home/$port/$noBrowser"; ExitCode.Success },
          precheck = () => IO.pure(Left("canary exited before becoming healthy (exit 1)"))
        )
        .unsafeRunSync()
      res match
        case CliResult.Error(msg, code) =>
          assertEquals(code, 1)
          assert(msg.contains("candidate precheck failed"), msg)
          assert(msg.contains("NOT stopped"), msg)
          assert(msg.contains("keeps serving"), msg)
        case other => fail(s"expected Error, got $other")
      assert(launches.isEmpty)
    }
  }

  test("detached face precheck failure ⇒ zero apply job registered, running instance untouched") {
    withTempRoot {
      val sandbox = os.temp.dir(prefix = "restart-precheck-plan-")
      val probePort = freePort()
      val plan = DetachedApply.Plan(
        kind = DetachedApply.Kind.Restart,
        dataRoot = sandbox / "data",
        installDir = sandbox / "bin",
        launcher = (sandbox / "bin" / "stand").toString,
        port = probePort,
        layout = DetachedApply.Layout.WinsortFlat,
        oldPid = Some(selfPid())
      )
      val registered = scala.collection.mutable.ListBuffer.empty[DetachedApply.Plan]
      val res = RestartCommand
        .registerOrStart(
          port = probePort, // 内核分配的空闲口（不碰品牌口/受保护口）
          pidAlive = true,
          pidOpt = Some(selfPid()),
          register = p => IO { registered += p; Right("registered") },
          launch = (_, _, _) => IO.pure(ExitCode.Success),
          precheck = _ => IO.pure(Left("canary exited before becoming healthy (exit 1)")),
          planOf = (_, _) => Right(plan)
        )
        .unsafeRunSync()
      res match
        case CliResult.Error(msg, code) =>
          assertEquals(code, 1)
          assert(msg.contains("candidate precheck failed"), msg)
          assert(msg.contains("NOT stopped"), msg)
          assert(msg.contains("no apply job was registered"), msg)
        case other => fail(s"expected Error, got $other")
      assert(registered.isEmpty, "precheck failure must register no apply job (zero stop→start job)")
    }
  }

  test("stop stopped ⇒ launch called once with the data root, port and browser state") {
    withTempRoot {
      val pid = selfPid()
      ProcessManager.writePid(pid)
      PidMeta.writeFreshFor(PidMeta.StartedByLauncher, PidMeta.ModeDaemon, pid)
      var dead = false
      val deps = ProcessManager.StopDeps(
        readCmd = _ => Some(NebCmd),
        listeningPortsOf = _ => Nil,
        listenerAlive = _ => false,
        destroy = _ => dead = true,
        isRunning = _ => !dead,
        graceTimeoutMs = 0L,
        drainTimeoutMs = 0L,
        pollMs = 0L,
        // 残留扫描注入零真实信号：默认 sweepHomeJars 在 Windows 上对全机每个 pid
        // 回落 viaPowershellCim（逐进程起 PowerShell），一次可耗 90s+，30s 超时即红。
        // 本测关心「停 → launch 一次」链路，残留扫描另有注入面用例。
        homeSweep = () => Nil
      )
      val launches = scala.collection.mutable.ListBuffer.empty[os.Path]
      val res = RestartCommand
        .runRestart(
          ProcessManager.StopOptions(),
          deps,
          (home, port, noBrowser) => IO { launches += home; ExitCode.Success },
          precheck = () => IO.pure(Right("precheck passed (injected)"))
        )
        .unsafeRunSync()
      assert(res.isInstanceOf[CliResult.Exit], res.toString)
      assertEquals(launches.size, 1)
      assertEquals(launches.head, PathUtil.dataRoot)
    }
  }

  test("not running ⇒ restart still starts (cold start face)") {
    withTempRoot {
      val launches = scala.collection.mutable.ListBuffer[Int]()
      val res = RestartCommand
        .runRestart(
          ProcessManager.StopOptions(),
          ProcessManager.StopDeps(),
          (home, port, noBrowser) => IO { launches += 1; ExitCode.Success },
          precheck = () => IO.pure(Right("precheck passed (injected)"))
        )
        .unsafeRunSync()
      assert(res.isInstanceOf[CliResult.Exit], res.toString)
      assertEquals(launches.size, 1)
    }
  }

  test("--force passes through: sbt-owned target stops, launch runs (dev-host gate still holds)") {
    withTempRoot {
      val pid = selfPid()
      ProcessManager.writePid(pid)
      os.write.over(PathUtil.dataRoot / ".pid.meta", """{"startedBy":"sbt"}""")
      var dead = false
      val deps = ProcessManager.StopDeps(
        readCmd = _ => Some(NebCmd), // verified nebflow, NOT a dev-host form
        listeningPortsOf = _ => Nil,
        listenerAlive = _ => false,
        destroy = _ => dead = true,
        isRunning = _ => !dead,
        graceTimeoutMs = 0L,
        drainTimeoutMs = 0L,
        pollMs = 0L,
        homeSweep = () => Nil // 同上一测：默认 homeSweep 在 Windows 上逐 pid 起 PowerShell，注入零真实信号
      )
      // sanity: without --force the stop is refused ⇒ no launch
      val launches1 = scala.collection.mutable.ListBuffer[Int]()
      RestartCommand
        .runRestart(
          ProcessManager.StopOptions(),
          deps,
          (_, _, _) => IO { launches1 += 1; ExitCode.Success },
          precheck = () => IO.pure(Right("precheck passed (injected)"))
        )
        .unsafeRunSync()
      assert(launches1.isEmpty)

      val launches2 = scala.collection.mutable.ListBuffer[Int]()
      val res = RestartCommand
        .runRestart(
          ProcessManager.StopOptions(force = true),
          deps,
          (_, _, _) =>
            IO {
              launches2 += 1; ExitCode.Success
            },
          precheck = () => IO.pure(Right("precheck passed (injected)"))
        )
        .unsafeRunSync()
      assert(res.isInstanceOf[CliResult.Exit], res.toString)
      assertEquals(launches2.size, 1)
    }
  }

end RestartCommandSpec
