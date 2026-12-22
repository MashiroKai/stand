package nebflow.core.daemon

import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Resource}
import io.circe.parser.decode
import io.circe.syntax.*
import munit.FunSuite

import java.nio.charset.StandardCharsets

import scala.jdk.StreamConverters.*

/**
 * Daemon lifecycle hardening tests (⑥ Dev Server daemon lifecycle, 2026-08-24):
 *   - spawn-marker persistence (stale-process reclaim at boot);
 *   - boot reclaim kills ONLY stale processes of a previous instance
 *     (pid-reuse guard: an unrelated live process is never touched);
 *   - reconcile stops processes whose config was removed/changed in daemons.json
 *     (hot-edit → no ghost process holding the port);
 *   - remove() drops the entry (takeover fiber exits — no deleted-daemon
 *     resurrection).
 */
class DaemonLifecycleSpec extends FunSuite:

  private def withDispatcher[A](f: Dispatcher[IO] => A): A =
    val (disp, release) = Dispatcher.parallel[IO].allocated.unsafeRunSync()
    try f(disp)
    finally release.unsafeRunSync()

  private def tmpDir(name: String): os.Path =
    os.pwd / "target" / "daemon-lifecycle" / s"$name-${System.nanoTime()}"

  private def await(pred: => Boolean, timeoutMs: Long = 15000, intervalMs: Long = 100): Boolean =
    val deadline = System.currentTimeMillis() + timeoutMs
    var ok = false
    while System.currentTimeMillis() < deadline && !ok do
      if pred then ok = true
      else Thread.sleep(intervalMs)
    ok

  private def isAlive(pid: Long): Boolean =
    Option(ProcessHandle.of(pid).orElse(null)).exists(_.isAlive)

  /**
   * C4 窄修（Gate F 批2 §五）：被测语义是进程控制（marker 持久化 / 陈旧回收 /
   * reconcile / 端口探测），载体进程可换、断言逐字不动。POSIX 臂保持 `sleep` 逐字；
   * Windows 臂 = `ping -n N 127.0.0.1`（headless 可用、≈1s/跳、destroyForcibly
   * 可杀；`timeout /t` 因 stdin 重定向限制排除）—— 离线探针 P2 实证（evidence/
   * FixtureCarrierProbe.out.txt）。
   */
  private def isWin: Boolean = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  private def sleeperArgv(secs: Int): List[String] =
    if isWin then List("ping", "-n", (secs + 1).toString, "127.0.0.1")
    else List("sleep", secs.toString)

  private def markerMap(path: os.Path): Map[String, DaemonPidMarker] =
    if !os.exists(path) then Map.empty
    else
      decode[DaemonPidMarkerFile](os.read(path)) match
        case Right(f) => f.markers.map(m => m.id -> m).toMap
        case Left(err) => fail(s"marker file unreadable: $err")

  // ── Spawn-marker lifecycle ─────────────────────────────
  test("marker is written on start and removed on clean stop") {
    withDispatcher { disp =>
      val dir = tmpDir("marker-lifecycle")
      val markerFile = dir / "daemon-pids.json"
      val svc = new DaemonService(disp, markerFile)
      val cfg = DaemonConfig("sleeper", "Sleeper", sleeperArgv(30))
      val state = svc.start(cfg).unsafeRunSync()
      assertEquals(state.status, DaemonStatus.Running)
      val pid = state.pid.getOrElse(fail("expected a pid"))

      assert(
        await(markerMap(markerFile).contains("sleeper")),
        "marker must be persisted after start"
      )
      assertEquals(markerMap(markerFile)("sleeper").pid, pid)

      svc.stop("sleeper").unsafeRunSync()
      assert(await(markerMap(markerFile).isEmpty), "marker must be removed after stop")
      assert(!isAlive(pid), s"process $pid must be dead after stop")
    }
  }

  test("marker survives abnormal process death (crash) and is dropped on remove") {
    withDispatcher { disp =>
      val dir = tmpDir("marker-crash")
      val markerFile = dir / "daemon-pids.json"
      val svc = new DaemonService(disp, markerFile)
      val cfg = DaemonConfig("crashy", "Crashy", sleeperArgv(60))
      val state = svc.start(cfg).unsafeRunSync()
      assertEquals(state.status, DaemonStatus.Running)
      assert(await(markerMap(markerFile).contains("crashy")))

      // Simulate an abnormal crash: force-kill the process out from under us
      // (no stopRequested, no doStop — like a SIGKILL'd child).
      val pid = state.pid.get
      Option(ProcessHandle.of(pid).orElse(null)).foreach(_.destroyForcibly())
      assert(await(!isAlive(pid)), "process should be dead after force kill")

      // Marker file still holds the (now-dead) pid — harmless, cleaned at boot.
      assert(markerMap(markerFile).contains("crashy"), "marker must survive a crash")

      // remove() clears it.
      svc.remove("crashy").unsafeRunSync()
      assert(await(markerMap(markerFile).isEmpty), "remove must clear the marker")
    }
  }

  // ── Boot reclaim (stale process of a previous instance) ─

  test("autoStart reclaims a stale process recorded in the marker file, then starts fresh") {
    withDispatcher { disp =>
      val dir = tmpDir("reclaim")
      val markerFile = dir / "daemon-pids.json"
      val store = new DaemonStore(dir / "daemons.json")

      // Simulate the previous instance: a live daemon process it spawned and
      // recorded, then died without running its shutdown hook (SIGKILL).
      // No port configured — the reclaim works on pid+start-time alone and the
      // subsequent autoStart spawn is deterministic (no port-probe race).
      val staleProc = new ProcessBuilder(sleeperArgv(60)*).start()
      val stalePid = staleProc.pid()
      val staleStart = staleProc.toHandle.info.startInstant().get().toEpochMilli
      val marker = DaemonPidMarker("web", stalePid, "Stale Web", None, staleStart)
      os.write(markerFile, DaemonPidMarkerFile(List(marker)).asJson.noSpaces, createFolders = true)
      assert(isAlive(stalePid), "precondition: stale process alive")

      store.add(DaemonConfig("web", "Web", sleeperArgv(30), autoStart = true)).unsafeRunSync()

      val svc = new DaemonService(disp, markerFile)
      svc.autoStart(store).unsafeRunSync()

      assert(await(!isAlive(stalePid)), s"stale process $stalePid must be reclaimed (killed)")

      // autoStart then spawned a fresh process under the same id; the marker
      // now records the FRESH pid (never the reclaimed stale one).
      val fresh = svc.getState("web").unsafeRunSync()
      assert(fresh.exists(_.status == DaemonStatus.Running), s"fresh daemon should run, got $fresh")
      val freshPid = fresh.flatMap(_.pid).getOrElse(fail("fresh process must have a pid"))
      assert(freshPid != stalePid && isAlive(freshPid), "fresh process must be alive and new")
      assert(markerMap(markerFile).get("web").map(_.pid).contains(freshPid), "marker must record the fresh pid")

      svc.stopAll().unsafeRunSync()
    }
  }

  test("autoStart does NOT kill a pid-reused / foreign live process (safety guard)") {
    withDispatcher { disp =>
      val dir = tmpDir("reclaim-guard")
      val markerFile = dir / "daemon-pids.json"
      val store = new DaemonStore(dir / "daemons.json")

      // A live process the marker WRONGLY points at (pid reused / foreign):
      // startedAt is deliberately 60s in the past → start-time mismatch.
      val foreign = new ProcessBuilder(sleeperArgv(60)*).start()
      val foreignPid = foreign.pid()
      val wrongStart = System.currentTimeMillis() - 60000
      os.write(
        markerFile,
        DaemonPidMarkerFile(List(DaemonPidMarker("web", foreignPid, "Stale Web", None, wrongStart))).asJson.noSpaces,
        createFolders = true
      )

      store.add(DaemonConfig("web", "Web", sleeperArgv(30), autoStart = true)).unsafeRunSync()

      val svc = new DaemonService(disp, markerFile)
      svc.autoStart(store).unsafeRunSync()

      assert(isAlive(foreignPid), s"foreign process $foreignPid must NOT be killed (pid-reuse guard)")

      // The daemon was started fresh (autoStart); the marker now records the
      // fresh pid, not the foreign one.
      val fresh = svc.getState("web").unsafeRunSync()
      assert(fresh.exists(_.status == DaemonStatus.Running))
      val freshPid = fresh.flatMap(_.pid).getOrElse(fail("fresh process must have a pid"))
      assert(markerMap(markerFile).get("web").map(_.pid).contains(freshPid), "marker must record the fresh pid")
      assert(freshPid != foreignPid, "marker must not record the foreign process")
      foreign.destroyForcibly()
      svc.stopAll().unsafeRunSync()
    }
  }

  // ── Reconcile (hot-edit of daemons.json) ───────────────

  test("reconcile stops a running daemon whose config was removed from the store") {
    withDispatcher { disp =>
      val dir = tmpDir("reconcile-removed")
      val markerFile = dir / "daemon-pids.json"
      val store = new DaemonStore(dir / "daemons.json")
      val cfg = DaemonConfig("web", "Web", sleeperArgv(30), autoStart = true)
      store.add(cfg).unsafeRunSync()

      val svc = new DaemonService(disp, markerFile)
      val state = svc.start(cfg).unsafeRunSync()
      assertEquals(state.status, DaemonStatus.Running)
      val pid = state.pid.get
      assert(await(markerMap(markerFile).contains("web")))

      // Hot-edit: daemon removed from daemons.json while still running.
      store.remove("web").unsafeRunSync()
      svc.reconcile(store.load().unsafeRunSync()).unsafeRunSync()

      assert(!isAlive(pid), s"process $pid must be stopped after config removal")
      assert(svc.getState("web").unsafeRunSync().isEmpty, "entry must be dropped")
      assert(markerMap(markerFile).isEmpty, "marker must be cleared")
    }
  }

  test("reconcile stops a running daemon whose config changed (same id, new command)") {
    withDispatcher { disp =>
      val dir = tmpDir("reconcile-changed")
      val markerFile = dir / "daemon-pids.json"
      val store = new DaemonStore(dir / "daemons.json")
      val oldCfg = DaemonConfig("web", "Web", sleeperArgv(30), autoStart = true)
      store.add(oldCfg).unsafeRunSync()

      val svc = new DaemonService(disp, markerFile)
      val state = svc.start(oldCfg).unsafeRunSync()
      val pid = state.pid.get
      assert(await(markerMap(markerFile).contains("web")))

      // Hot-edit: same id, different command.
      val newCfg = oldCfg.copy(command = sleeperArgv(45))
      store.update("web", _ => newCfg).unsafeRunSync()
      svc.reconcile(store.load().unsafeRunSync()).unsafeRunSync()

      assert(!isAlive(pid), s"old-config process $pid must be stopped")
      assert(svc.getState("web").unsafeRunSync().isEmpty, "old entry must be dropped")
      assert(markerMap(markerFile).isEmpty, "marker must be cleared")

      // New config starts fresh on demand.
      val restarted = svc.startById(store, "web").unsafeRunSync()
      assert(restarted.exists(_.status == DaemonStatus.Running))
      svc.stopAll().unsafeRunSync()
    }
  }

  /**
   * 内置感知守护进程的**可见性 vs 可杀性**分离（2026-12-15）：
   * `GET /api/daemons` 把 `perception-daemon` 从可见心跳进程面板过滤掉（作者裁定
   * 「已收敛为引擎内置感知通道」），但过滤后的清单直接喂给 `reconcile` 时，对账会把它
   * 判成「config removed」当场停掉 ⇒ 控制台一打开，草稿/附件/发送面立刻 503（作者报
   * 「邮件确认卡片空白」的一半成因）。`keep` 白名单把「不显示」与「不许杀」分开。
   */
  test("reconcile 不杀 keep 白名单里的内置守护进程（perception-daemon 不在可见清单也不许停）") {
    withDispatcher { disp =>
      val dir = tmpDir("reconcile-keep")
      val markerFile = dir / "daemon-pids.json"
      val store = new DaemonStore(dir / "daemons.json")
      val builtin = DaemonConfig("perception-daemon", "Perception", sleeperArgv(30), autoStart = true)
      store.add(builtin).unsafeRunSync()

      val svc = new DaemonService(disp, markerFile)
      val pid = svc.start(builtin).unsafeRunSync().pid.get
      assert(await(markerMap(markerFile).contains("perception-daemon")))

      // 可见清单 = 过滤掉内置项（PresenceRoutes 的同一过滤）。
      val visible = store.load().unsafeRunSync().filterNot(_.id == "perception-daemon")
      svc.reconcile(visible, keep = Set("perception-daemon")).unsafeRunSync()

      assert(isAlive(pid), s"keep 白名单内的进程 $pid 不许被停")
      assert(
        svc.getState("perception-daemon").unsafeRunSync().exists(_.status == DaemonStatus.Running),
        "keep 白名单内的条目必须仍在册且 Running"
      )
      assert(markerMap(markerFile).contains("perception-daemon"), "marker 不许被清")

      // 负控（同一姿态、只差 keep）：不传 keep ⇒ 既有「config removed」语义照旧。
      svc.reconcile(visible).unsafeRunSync()
      assert(!isAlive(pid), s"不传 keep 时 $pid 必须按既有语义被停")
      assert(svc.getState("perception-daemon").unsafeRunSync().isEmpty)
      assert(markerMap(markerFile).isEmpty)
      svc.stopAll().unsafeRunSync()
    }
  }

  test("remove() stops and drops the entry (deleted daemon cannot be resurrected by takeover)") {
    withDispatcher { disp =>
      val dir = tmpDir("remove")
      val markerFile = dir / "daemon-pids.json"
      val store = new DaemonStore(dir / "daemons.json")
      val cfg = DaemonConfig("web", "Web", sleeperArgv(30), autoStart = true)
      store.add(cfg).unsafeRunSync()

      val svc = new DaemonService(disp, markerFile)
      val state = svc.start(cfg).unsafeRunSync()
      val pid = state.pid.get

      svc.remove("web").unsafeRunSync()
      assert(!isAlive(pid), s"process $pid must be stopped by remove")
      assert(svc.getState("web").unsafeRunSync().isEmpty, "entry must be gone")
      assert(markerMap(markerFile).isEmpty, "marker must be gone")
      assert(svc.stop("web").unsafeRunSync().isEmpty, "stop on a removed id returns None")
    }
  }

  // ── probePort correctness (phantom ::1 regression, 2026-08-24) ─────

  test("daemon start: real listener on the port → Stopped+portOpen (no duplicate spawn)") {
    withDispatcher { disp =>
      val dir = tmpDir("probe-real")
      val svc = new DaemonService(disp, dir / "daemon-pids.json")
      val ss = new java.net.ServerSocket()
      ss.bind(new java.net.InetSocketAddress("127.0.0.1", 0))
      val port = ss.getLocalPort
      try
        val state = svc.start(DaemonConfig("web", "Web", sleeperArgv(30), port = Some(port))).unsafeRunSync()
        assertEquals(state.status, DaemonStatus.Stopped, s"port $port is held by a real listener — must not spawn")
        assertEquals(state.portOpen, Some(true))
      finally ss.close()
      svc.stopAll().unsafeRunSync()
    }
  }

  test("daemon start: real listener on IPv6 ::1 → Stopped+portOpen (both 127.0.0.1 and ::1 probed)") {
    withDispatcher { disp =>
      val dir = tmpDir("probe-real-v6")
      val svc = new DaemonService(disp, dir / "daemon-pids.json")
      val ss = new java.net.ServerSocket()
      val bound =
        try
          ss.bind(new java.net.InetSocketAddress("::1", 0))
          true
        catch case _: Exception => false
      assume(bound, "IPv6 loopback ::1 not available on this host")
      val port = ss.getLocalPort
      try
        val state = svc.start(DaemonConfig("web-v6", "WebV6", sleeperArgv(30), port = Some(port))).unsafeRunSync()
        assertEquals(
          state.status,
          DaemonStatus.Stopped,
          s"IPv6 ::1 port $port is held by a real listener — must not spawn"
        )
        assertEquals(state.portOpen, Some(true))
      finally ss.close()
      svc.stopAll().unsafeRunSync()
    }
  }

  test("daemon start: freed port → Running (probePort has NO phantom ::1 false-positive)") {
    withDispatcher { disp =>
      val dir = tmpDir("probe-free")
      val svc = new DaemonService(disp, dir / "daemon-pids.json")
      // Bind then release: the port is free for the start that follows.
      // Pre-fix, `new Socket().connect(::1:port)` phantom-succeeded on
      // macOS+JDK23 → EVERY free port looked open → daemon stayed
      // Stopped+portOpen forever ("Dev Server 无法打开").
      val port =
        val ss = new java.net.ServerSocket()
        try
          ss.bind(new java.net.InetSocketAddress("127.0.0.1", 0))
          ss.getLocalPort
        finally ss.close()
      val state = svc.start(DaemonConfig("web", "Web", sleeperArgv(30), port = Some(port))).unsafeRunSync()
      assertEquals(state.status, DaemonStatus.Running, s"port $port is free — daemon must start (got $state)")
      svc.stopAll().unsafeRunSync()
    }
  }

  // ── ProcessTree PID-based kill ─────────────────────────

  test("ProcessTree.killProcessTree(ProcessHandle) kills the whole tree") {
    assume(!sys.props.getOrElse("os.name", "").toLowerCase.contains("win"), "requires POSIX sh")
    val proc = new ProcessBuilder("sh", "-c", "sleep 30 & sleep 30 & wait").start()
    val rootPid = proc.pid()
    Thread.sleep(500)
    val children =
      Option(ProcessHandle.of(rootPid).orElse(null))
        .map(_.descendants().toScala(List))
        .getOrElse(Nil)
    assert(children.nonEmpty, "expected sh to have spawned sleep children")

    nebflow.core.util.ProcessTree.killProcessTree(proc.toHandle).unsafeRunSync()

    // SIGTERM/SIGKILL 已由 killProcessTree 送达（TERM→5s→KILL→resweep 的硬化为
    // T6 既有契约）；进程从「被杀」到 `/proc/<pid>` 消失还要等 init/subreaper 收尸
    // ——CI 高载下固定 400ms 拍会读到尚未收尸的僵尸态（runner 2026-12-13 实证：
    // kill 已送达、400ms 后 isAlive 仍真）。改为有界轮询至消失，判据强度不变
    // （超时仍红：5s 内收不了尸的环境同样说明树没死透）。
    val deadline = System.currentTimeMillis() + 5000L
    var survivors = children.filter(ph => isAlive(ph.pid))
    while survivors.nonEmpty && System.currentTimeMillis() < deadline do
      nebflow.testsupport.TestWait.pause(100)
      survivors = children.filter(ph => isAlive(ph.pid))

    assert(!isAlive(rootPid), s"root $rootPid still alive")
    assertEquals(survivors.map(_.pid), Nil, s"descendants still alive: ${survivors.map(_.pid).mkString(", ")}")
  }

  // ── probeHost（#5813 USTC 号池：服务只绑非环回地址，2026-12-22）────

  test("daemon start with probeHost: listener on the probed host → Stopped+portOpen (no duplicate spawn)") {
    withDispatcher { disp =>
      val dir = tmpDir("probe-host-hit")
      val svc = new DaemonService(disp, dir / "daemon-pids.json")
      val ss = new java.net.ServerSocket()
      ss.bind(new java.net.InetSocketAddress("127.0.0.1", 0))
      val port = ss.getLocalPort
      try
        val state = svc
          .start(DaemonConfig("pool", "Pool", sleeperArgv(30), port = Some(port), probeHost = Some("127.0.0.1")))
          .unsafeRunSync()
        assertEquals(
          state.status,
          DaemonStatus.Stopped,
          s"probed host holds port $port — must not spawn (got $state)"
        )
        assertEquals(state.portOpen, Some(true))
      finally ss.close()
      svc.stopAll().unsafeRunSync()
    }
  }

  test("daemon start with probeHost: probed host misses the listener → spawns (host is really consulted)") {
    withDispatcher { disp =>
      val dir = tmpDir("probe-host-miss")
      val svc = new DaemonService(disp, dir / "daemon-pids.json")
      val ss = new java.net.ServerSocket()
      ss.bind(new java.net.InetSocketAddress("127.0.0.1", 0))
      val port = ss.getLocalPort
      try
        // Listener lives on 127.0.0.1 but the config probes ::1 — the pre-flight
        // must MISS (a custom probeHost is not silently widened to loopback) and
        // spawn the daemon.
        val state = svc
          .start(DaemonConfig("pool", "Pool", sleeperArgv(30), port = Some(port), probeHost = Some("::1")))
          .unsafeRunSync()
        assertEquals(state.status, DaemonStatus.Running, "probed host sees no listener — daemon must spawn")
      finally ss.close()
      svc.stopAll().unsafeRunSync()
    }
  }

  test("DaemonConfig codec: probeHost absent → dropped on re-encode (zero drift); present → round-trips") {
    // 旧格式（无 probeHost）⇒ 解码取缺省 None，重编码不含该键（缺省键不落盘纪律）。
    val legacy =
      """{"id":"a","name":"A","command":["ping","-n","2","127.0.0.1"],"cwd":null,"env":{},"autoStart":false,"restartOnExit":false,"port":null,"restartBackoffSec":2,"restartMaxAttempts":5,"restartStableWindowSec":60,"healthCheckSec":15}"""
    decode[DaemonConfig](legacy) match
      case Left(err) => fail(s"legacy decode failed: $err")
      case Right(cfg) =>
        assertEquals(cfg.probeHost, None)
        assertEquals(cfg.asJson.noSpaces, legacy)
    // 新格式（probeHost 在场）⇒ 解码读出、编码保留。
    val full =
      """{"id":"a","name":"A","command":["x"],"cwd":null,"env":{},"autoStart":false,"restartOnExit":false,"port":null,"restartBackoffSec":2,"restartMaxAttempts":5,"restartStableWindowSec":60,"healthCheckSec":15,"probeHost":"100.94.94.15"}"""
    decode[DaemonConfig](full) match
      case Left(err) => fail(s"full decode failed: $err")
      case Right(cfg) =>
        assertEquals(cfg.probeHost, Some("100.94.94.15"))
        assertEquals(cfg.asJson.noSpaces, full)
  }

end DaemonLifecycleSpec
