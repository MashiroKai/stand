package nebflow.core.daemon

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import munit.FunSuite

/**
 * 常驻进程 boot 扇出（常驻进程统一批 2026-12-21，作者令「常驻进程是需要跟随
 * stand 启动而启动的」）验收面：
 *
 *   1. `ResidentBootPolicy.bootConfigs` 纯策略钉——autoStart=true 才进扇出；
 *      Mail 封存（perceptionSealed=true）时剔除引擎内置感知条目（历史残留不许
 *      被 boot 拉起），感知在线时家族语义保留（prepare 先 upsert、扇出一并拉起）。
 *   2. `DaemonService.autoStartConfigs` 行为钉——重启（新 service 实例 + 同一份
 *      daemons.json）后常驻进程自动拉起；重复扇出零重复 spawn（Running 短路）；
 *      端口被外部进程占住时零重复 spawn（既有 port 预检路径）。
 *
 * 载体进程与 DaemonLifecycleSpec 同款（Windows = ping、POSIX = sleep）。
 */
class DaemonResidentBootSpec extends FunSuite:

  private def withDispatcher[A](f: Dispatcher[IO] => A): A =
    val (disp, release) = Dispatcher.parallel[IO].allocated.unsafeRunSync()
    try f(disp)
    finally release.unsafeRunSync()

  private def tmpDir(name: String): os.Path =
    os.pwd / "target" / "daemon-resident-boot" / s"$name-${System.nanoTime()}"

  private def isWin: Boolean = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  private def sleeperArgv(secs: Int): List[String] =
    if isWin then List("ping", "-n", (secs + 1).toString, "127.0.0.1")
    else List("sleep", secs.toString)

  private def isAlive(pid: Long): Boolean =
    Option(ProcessHandle.of(pid).orElse(null)).exists(_.isAlive)

  // ── 1. 纯策略（boot 扇出预筛单源）────────────────────────

  test("bootConfigs: autoStart=false 条目不进扇出；Mail 封存时剔除 perception-daemon 历史残留") {
    val user = DaemonConfig("web", "Web", sleeperArgv(30), autoStart = true)
    val manual = DaemonConfig("manual", "Manual", sleeperArgv(30), autoStart = false)
    val perception = DaemonConfig(
      ResidentBootPolicy.PerceptionEntryId,
      "感知守护进程",
      sleeperArgv(30),
      autoStart = true
    )

    val sealed1 = ResidentBootPolicy.bootConfigs(List(user, manual, perception), perceptionSealed = true)
    assertEquals(sealed1.map(_.id), List("web"), "封存态：只留 autoStart 用户条目，感知残留剔除")

    val online = ResidentBootPolicy.bootConfigs(List(user, manual, perception), perceptionSealed = false)
    assertEquals(online.map(_.id), List("web", "perception-daemon"), "感知在线：家族语义保留（prepare 已 upsert）")

    // 字面单源：策略常量与 PerceptionDaemonDock.EntryId 同值（_gateway 依赖方向
    // 不许 core.test 反向引用 gateway，等值钉在这里）。
    assertEquals(ResidentBootPolicy.PerceptionEntryId, "perception-daemon")
  }

  // ── 2. 重启后自动拉起（autoStartConfigs 行为）─────────────

  test("重启模拟：新 service 实例读同一 daemons.json，autoStartConfigs 把常驻进程拉起来") {
    withDispatcher { disp =>
      val dir = tmpDir("boot-autostart")
      val store = new DaemonStore(dir / "daemons.json")
      store.add(DaemonConfig("web", "Web", sleeperArgv(30), autoStart = true)).unsafeRunSync()

      // 「上一实例」：同 store、独立实例，先拉起再整体停掉（模拟引擎退出收尸）。
      val prev = new DaemonService(disp, dir / "daemon-pids.json")
      prev
        .autoStartConfigs(ResidentBootPolicy.bootConfigs(store.load().unsafeRunSync(), perceptionSealed = true))
        .unsafeRunSync()
      val prevPid =
        prev.getState("web").unsafeRunSync().flatMap(_.pid).getOrElse(fail("precondition: first boot started it"))
      assert(isAlive(prevPid))
      prev.stopAll().unsafeRunSync()
      assert(!isAlive(prevPid), "precondition: previous instance stopped its daemons")

      // 「重启」：全新实例（进程内 Ref 为空、marker 文件同位）——boot 扇出必须
      // 重新拉起，不需要任何手动再启动。
      val next = new DaemonService(disp, dir / "daemon-pids.json")
      next
        .autoStartConfigs(ResidentBootPolicy.bootConfigs(store.load().unsafeRunSync(), perceptionSealed = true))
        .unsafeRunSync()
      val fresh = next.getState("web").unsafeRunSync()
      assertEquals(fresh.map(_.status), Some(DaemonStatus.Running), "重启后常驻进程必须随启动自动拉起")
      val freshPid = fresh.flatMap(_.pid).getOrElse(fail("fresh process must have a pid"))
      assert(freshPid != prevPid && isAlive(freshPid), "拉起的是新进程（不是复活旧句柄）")

      // 重复扇出（双保险路径）：Running 短路 ⇒ 不重复 spawn。
      next
        .autoStartConfigs(ResidentBootPolicy.bootConfigs(store.load().unsafeRunSync(), perceptionSealed = true))
        .unsafeRunSync()
      val again = next.getState("web").unsafeRunSync()
      assertEquals(again.flatMap(_.pid), Some(freshPid), "重复扇出零重复 spawn（同一进程仍在跑）")
      next.stopAll().unsafeRunSync()
    }
  }

  test("boot 扇出遇外部进程占端口：零重复 spawn（Stopped + portOpen，等端口释放接管）") {
    withDispatcher { disp =>
      val dir = tmpDir("boot-port-held")
      val store = new DaemonStore(dir / "daemons.json")
      val ss = new java.net.ServerSocket()
      ss.bind(new java.net.InetSocketAddress("127.0.0.1", 0))
      val port = ss.getLocalPort
      try
        store
          .add(DaemonConfig("web", "Web", sleeperArgv(30), autoStart = true, port = Some(port)))
          .unsafeRunSync()
        val svc = new DaemonService(disp, dir / "daemon-pids.json")
        svc
          .autoStartConfigs(ResidentBootPolicy.bootConfigs(store.load().unsafeRunSync(), perceptionSealed = true))
          .unsafeRunSync()
        val st = svc.getState("web").unsafeRunSync()
        assertEquals(st.map(_.status), Some(DaemonStatus.Stopped), "端口被外部进程占住 ⇒ 不许再 spawn 一份")
        assertEquals(st.flatMap(_.pid), None, "被占端口 ⇒ 没有 pid（零重复进程）")
        assertEquals(st.flatMap(_.portOpen), Some(true), "端口可达照旧可见（打开链路不哑）")
      finally ss.close()
    }
  }

end DaemonResidentBootSpec
