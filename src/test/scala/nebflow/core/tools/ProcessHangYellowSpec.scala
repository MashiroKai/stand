package nebflow.core.tools

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import com.sun.net.httpserver.HttpServer
import io.circe.JsonObject
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.desktop.{DesktopObserve, DesktopRecord}
import nebflow.core.project.GitGraph
import nebflow.core.util.ProcessTree
import nebflow.core.{DeviceIdentityView, NeblinkClientPort, NeblinkServicePort, PresenceServicePort, RelayTunnelPort}
import nebflow.shared.PeerInfo

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.{Callable, Executors, ThreadFactory, TimeUnit}
import scala.concurrent.duration.*
import scala.util.Try

/**
 * 2026-12-17 同类排查黄项红绿测试（B6 表 #4/#5/#6/#7/#8/#10）：
 *   - GitGraph / BlockingSubagent git / ScriptTool / DesktopObserve：旧实现「阻塞读
 *     先于 waitFor」或超时只杀根进程 → 子进程挂死时超时被架空/孤儿残留；新实现到点
 *     杀进程树并在时限内回收。
 *   - DesktopRecord：launch 未关 stdin（探针读 stdin 4s 才返回）＋ killTree 回收挂死
 *     进程树（时限内）。
 *   - RemoteExecutor：sttp readTimeout 映射 JDK HttpRequest.timeout（请求总时限），
 *     挂死本地 HTTP server 在时限内返回可行动超时错误。
 *
 * 每个探针脚本写 pid 文件，测试断言「挂死子进程在时限窗口内消失」；外部 watchdog
 * 线程兜底（防旧实现阻塞读把测试永久挂死）：超过窗口仍未返回则杀掉探针。
 */
class ProcessHangYellowSpec extends FunSuite:

  private val isWindows: Boolean =
    sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  private def withProp[A](key: String, value: String)(body: => A): A =
    val prev = sys.props.get(key)
    sys.props.update(key, value)
    try body
    finally
      prev match
        case Some(v) => sys.props.update(key, v)
        case None => sys.props.remove(key)

  private def writeWrapper(dir: Path, scriptName: String, script: String): Path =
    Files.createDirectories(dir)
    val py = dir.resolve(scriptName)
    Files.writeString(py, script, StandardCharsets.UTF_8)
    if isWindows then
      val w = dir.resolve(scriptName.stripSuffix(".py") + ".cmd")
      Files.writeString(w, s"@python \"%~dp0$scriptName\" %*\r\n", StandardCharsets.US_ASCII)
      w
    else
      val w = dir.resolve(scriptName.stripSuffix(".py") + ".sh")
      Files.writeString(
        w,
        s"#!/bin/sh\nexec /usr/bin/python3 \"$$(dirname \"$$0\")/$scriptName\" \"$$@\"\n",
        StandardCharsets.UTF_8
      )
      w.toFile.setExecutable(true)
      w

  private def withEmbeddedPidProbe(prefix: String)(
    body: (Path, Path, Path) => Unit
  ): Unit =
    val tmp = Files.createTempDirectory(prefix)
    try
      val pidFile = tmp.resolve("probe.pid")
      val fwd = pidFile.toString.replace('\\', '/')
      val script =
        s"""import os, time
           |open("$fwd", "w").write(str(os.getpid()))
           |time.sleep(15)
           |""".stripMargin
      val wrapper = writeWrapper(tmp, "hang_probe.py", script)
      body(tmp, wrapper, pidFile)
    finally
      if Files.exists(tmp.resolve("probe.pid")) then killOwn(readPidOpt(tmp.resolve("probe.pid")).getOrElse(0L))
      os.remove.all(os.Path(tmp))

  private def readPidOpt(path: Path): Option[Long] =
    Try(Files.readString(path).trim.toLong).toOption

  private def waitPidFile(path: Path, timeoutMs: Long): Option[Long] =
    val deadline = System.currentTimeMillis + timeoutMs
    var out: Option[Long] = None
    while out.isEmpty && System.currentTimeMillis < deadline do
      out = readPidOpt(path)
      if out.isEmpty then Thread.sleep(30)
    out

  private def waitGone(pid: Long, timeoutMs: Long): Boolean =
    if pid <= 0 then true
    else
      val deadline = System.currentTimeMillis + timeoutMs
      var alive = true
      while alive && System.currentTimeMillis < deadline do
        val h = ProcessHandle.of(pid)
        alive = h.isPresent && h.get().isAlive
        if alive then Thread.sleep(50)
      !alive

  private def killOwn(pid: Long): Unit =
    if pid > 0 then
      val h = ProcessHandle.of(pid)
      if h.isPresent && h.get().isAlive then ProcessTree.killProcessTreeNow(pid)

  /** 外部兜底：body 超过 delayMs 未结束则按 pid 文件杀掉挂死探针（防红测试永久挂死）。 */
  private def withWatchdog(pidFile: Path, delayMs: Long)(body: => Unit): Unit =
    val done = new AtomicBoolean(false)
    val runnable: Runnable = () =>
      try
        var waited = 0L
        while !done.get && waited < delayMs do
          Thread.sleep(50)
          waited += 50
        if !done.get then
          val deadline = System.currentTimeMillis + 500
          var pid: Option[Long] = None
          while pid.isEmpty && System.currentTimeMillis < deadline do
            pid = readPidOpt(pidFile)
            if pid.isEmpty then Thread.sleep(20)
          pid.foreach(killOwn)
      catch case _: InterruptedException => ()
    val t = new Thread(runnable, "yellow-spec-watchdog")
    t.setDaemon(true)
    t.start()
    try body
    finally
      done.set(true)
      t.interrupt()

  private def fwd(p: Path): String = p.toString.replace('\\', '/')

  private def runScriptTool(command: String, timeoutSeconds: Int): (Long, Either[ToolError, String]) =
    val dir = os.temp.dir(prefix = "yellow-script-tool")
    try
      val tool = ScriptTool(
        ExternalToolConfig(
          name = "yellow-probe",
          description = "yellow probe",
          command = command,
          inputSchema = JsonObject.empty,
          timeoutSeconds = timeoutSeconds
        ),
        dir
      )
      val t0 = System.nanoTime()
      val r = tool.call(JsonObject.empty, ToolContext(projectRoot = dir.toString)).unsafeRunSync()
      ((System.nanoTime() - t0) / 1_000_000L, r)
    finally os.remove.all(dir)

  // ---- 1. GitGraph（gitviz_graph）----

  test("GitGraph.git timeout is effective and reaps the hung child tree") {
    withEmbeddedPidProbe("nb-gitgraph-hang") { (tmp, wrapper, pidFile) =>
      withProp("nebflow.git.executable", wrapper.toString) {
        withWatchdog(pidFile, 4000L) {
          val t0 = System.nanoTime()
          val r = GitGraph.git(tmp.toString, List("status"), timeoutMs = 800L)
          val elapsed = (System.nanoTime() - t0) / 1_000_000L
          assert(r.isLeft, s"hung git must fail with timeout, got: $r")
          val msg = r.swap.toOption.get
          assert(msg.contains("timed out"), s"timeout text expected: $msg")
          assert(elapsed < 3500L, s"timeout must fire near 800ms, took ${elapsed}ms")
          val pid = waitPidFile(pidFile, 1000L).getOrElse(fail("probe never ran"))
          assert(waitGone(pid, 4000L), s"hung git child pid=$pid must be killed after timeout")
        }
      }
    }
  }

  // ---- 2. BlockingSubagent git ----

  test("BlockingSubagent.runGit timeout is effective and reaps the hung child tree") {
    withEmbeddedPidProbe("nb-subagent-git-hang") { (tmp, wrapper, pidFile) =>
      withProp("nebflow.git.executable", wrapper.toString) {
        withProp("nebflow.git.timeoutMs", "800") {
          withWatchdog(pidFile, 4000L) {
            val t0 = System.nanoTime()
            val (code, msg) = BlockingSubagent.runGit(tmp, "status")
            val elapsed = (System.nanoTime() - t0) / 1_000_000L
            assertEquals(code, 124, s"timeout must be distinct exit code 124, msg=$msg")
            assert(msg.contains("timed out"), s"timeout text expected: $msg")
            assert(elapsed < 3500L, s"timeout must fire near 800ms, took ${elapsed}ms")
            val pid = waitPidFile(pidFile, 1000L).getOrElse(fail("probe never ran"))
            assert(waitGone(pid, 4000L), s"hung git child pid=$pid must be killed after timeout")
          }
        }
      }
    }
  }

  // ---- 3. ScriptTool ----

  test("ScriptTool timeout is effective and kills the hung child process tree") {
    val tmp = Files.createTempDirectory("nb-script-hang")
    // 探针用 shell 子进程启动（python 是 sh 的子进程）：旧实现只 destroyForcibly 根 sh，
    // python 孤儿继续挂死 → pid 不消失（红）。
    val pidFile = tmp.resolve("script.pid")
    val script =
      s"""import os, time
         |open("${fwd(pidFile)}", "w").write(str(os.getpid()))
         |time.sleep(15)
         |""".stripMargin
    val py = Files.writeString(tmp.resolve("script_hang.py"), script)
    val command = "python \"" + fwd(py) + "\""
    try
      val (elapsed, r) = runScriptTool(command, timeoutSeconds = 1)
      assert(r.isLeft, s"hung script must time out, got: $r")
      val msg = r.swap.toOption.get.message
      assert(msg.contains("timed out"), s"timeout text expected: $msg")
      assert(elapsed < 3500L, s"timeout must fire near 1s, took ${elapsed}ms")
      val pid = waitPidFile(pidFile, 1000L).getOrElse(fail("probe never ran"))
      assert(waitGone(pid, 4000L), s"hung script child pid=$pid must be killed with the tree")
    finally
      readPidOpt(pidFile).foreach(killOwn)
      os.remove.all(os.Path(tmp))
  }

  test("ScriptTool drains large output concurrently (no waitFor-before-read pipe deadlock)") {
    val tmp = Files.createTempDirectory("nb-script-bigout")
    val py = Files.writeString(
      tmp.resolve("bigout.py"),
      """import sys
        |sys.stdout.write("B" * 300000)
        |sys.stdout.flush()
        |""".stripMargin
    )
    val command = "python \"" + fwd(py) + "\""
    try
      val (elapsed, r) = runScriptTool(command, timeoutSeconds = 3)
      r match
        case Right(out) =>
          assert(out.length >= 300000, s"all 300KB stdout must be captured, got ${out.length}")
          assert(elapsed < 2800L, s"large output must drain without waiting for timeout, took ${elapsed}ms")
        case Left(err) =>
          fail(s"300KB output must not deadlock until timeout; got Left after ${elapsed}ms: ${err.message}")
    finally os.remove.all(os.Path(tmp))
  }

  // ---- 4. DesktopObserve ----

  test("DesktopObserve.exec timeout is effective and reaps the hung child") {
    withEmbeddedPidProbe("nb-desktop-observe-hang") { (_, wrapper, pidFile) =>
      withWatchdog(pidFile, 4000L) {
        val t0 = System.nanoTime()
        val r = DesktopObserve.exec(List(wrapper.toString), timeoutSec = 1L)
        val elapsed = (System.nanoTime() - t0) / 1_000_000L
        r match
          case Left(msg) =>
            assert(msg.contains("timed out"), s"timeout text expected: $msg")
            assert(elapsed < 3500L, s"timeout must fire near 1s, took ${elapsed}ms")
            val pid = waitPidFile(pidFile, 1000L).getOrElse(fail("probe never ran"))
            assert(waitGone(pid, 4000L), s"hung observe child pid=$pid must be killed after timeout")
          case Right(out) => fail(s"expected timeout Left, got Right($out) after ${elapsed}ms")
      }
    }
  }

  // ---- 5. DesktopRecord ----

  test("DesktopRecord LiveController.launch closes stdin immediately (reader child sees EOF)") {
    val tmp = Files.createTempDirectory("nb-desktop-record-stdin")
    val dir = os.Path(tmp)
    val probe =
      """import os, sys, threading
        |done = []
        |def _read():
        |    try:
        |        sys.stdin.buffer.read()
        |    except Exception:
        |        pass
        |    done.append(True)
        |t = threading.Thread(target=_read, daemon=True)
        |t.start()
        |t.join(4.0)
        |if done:
        |    print("stdin-closed", flush=True)
        |    sys.exit(0)
        |else:
        |    print("stdin-open", flush=True)
        |    os._exit(3)
        |""".stripMargin
    try
      val wrapper = writeWrapper(tmp, "record_stdin_probe.py", probe)
      val launched = DesktopRecord.LiveController.launch(List(wrapper.toString), dir).unsafeRunSync()
      launched match
        case Left(e) => fail(s"launch failed: $e")
        case Right(pid) =>
          val log = tmp.resolve("loop.log")
          val deadline = System.currentTimeMillis + 7000L
          var content = ""
          while !content.contains("stdin-") && System.currentTimeMillis < deadline do
            content = if Files.exists(log) then Try(Files.readString(log)).getOrElse("") else ""
            if !content.contains("stdin-") then Thread.sleep(80)
          assert(
            content.contains("stdin-closed") && !content.contains("stdin-open"),
            s"record child saw open stdin (loop.log='$content'); launch must close stdin right after start"
          )
          killOwn(pid)
    finally os.remove.all(dir)
  }

  test("DesktopRecord LiveController.killTree reaps a hung child within the timeout window") {
    withEmbeddedPidProbe("nb-desktop-record-kill") { (tmp, wrapper, pidFile) =>
      val dir = os.Path(tmp.resolve("rec-out"))
      os.makeDir.all(dir)
      DesktopRecord.LiveController.launch(List(wrapper.toString), dir).unsafeRunSync() match
        case Left(e) => fail(s"launch failed: $e")
        case Right(rootPid) =>
          val probePid = waitPidFile(pidFile, 4000L).getOrElse(fail("probe never ran"))
          assert(waitAlive(probePid), s"probe pid=$probePid should be alive before killTree")
          val t0 = System.nanoTime()
          DesktopRecord.LiveController.killTree(rootPid).unsafeRunSync()
          val elapsed = (System.nanoTime() - t0) / 1_000_000L
          assert(elapsed < 5000L, s"killTree must complete in bounded time, took ${elapsed}ms")
          assert(waitGone(rootPid, 4000L), s"root pid=$rootPid must be gone after killTree")
          assert(waitGone(probePid, 4000L), s"hung child pid=$probePid must be gone after killTree")
    }
  }

  private def waitAlive(pid: Long): Boolean =
    val h = ProcessHandle.of(pid)
    h.isPresent && h.get().isAlive

  // ---- 6. RemoteExecutor P2P 请求总时限 ----

  private val dispatcher: Dispatcher[IO] =
    Dispatcher.parallel[IO].allocated.map(_._1).unsafeRunSync()

  private final class StubNeblink extends NeblinkServicePort:
    def identity: IO[DeviceIdentityView] = IO.raiseError(new UnsupportedOperationException("identity"))
    def peers: IO[List[PeerInfo]] = IO.pure(Nil)
    def scanNow: IO[List[PeerInfo]] = IO.pure(Nil)
    def addDataHandler(handler: io.circe.Json => IO[Unit]): IO[Unit] = IO.unit
    def sendData(deviceId: String, channel: String, payload: io.circe.Json): IO[Boolean] = IO.pure(false)
    def relayClientOpt: Option[NeblinkClientPort] = None

    private[nebflow] def httpBackend: sttp.client4.SyncBackend =
      sttp.client4.httpclient.HttpClientSyncBackend()
    def relayTunnelOpt: Option[RelayTunnelPort] = None
    def presenceServiceOpt: Option[PresenceServicePort] = None
    def syncIntervalSec: IO[Int] = IO.pure(45)

  private def daemonFactory(name: String): ThreadFactory = new ThreadFactory:
    def newThread(r: Runnable): Thread =
      val t = new Thread(r, name)
      t.setDaemon(true)
      t

  test("RemoteExecutor P2P dispatch honors total request timeout against a hung HTTP peer") {
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    val serverPool = Executors.newCachedThreadPool(daemonFactory("remote-exec-hang-http"))
    server.setExecutor(serverPool)
    server.createContext(
      "/api/neblink/remote-exec",
      exchange =>
        try Thread.sleep(10000L)
        catch case _: InterruptedException => ()
        try
          exchange.sendResponseHeaders(200, -1)
          exchange.close()
        catch case _: Throwable => ()
    )
    server.start()
    val endpoint = s"http://127.0.0.1:${server.getAddress.getPort}"
    val peer = PeerInfo(
      deviceId = "peer-device-id",
      deviceName = "peer-box",
      platform = "test",
      address = endpoint
    )
    val re = new RemoteExecutor(new StubNeblink, dispatcher, None)
    val callPool = Executors.newSingleThreadExecutor(daemonFactory("remote-exec-test-call"))
    try
      val fut = callPool.submit(
        new Callable[Either[ToolError, String]]:
          def call(): Either[ToolError, String] =
            re.p2pExecuteAt(
              peer,
              endpoint,
              "self-device-id",
              "Bash",
              JsonObject("command" -> "echo hi".asJson),
              1.second,
              P2pPathDecision.probeBudget(true)
            ).unsafeRunSync()
      )
      val t0 = System.nanoTime()
      val result =
        try fut.get(6000L, TimeUnit.MILLISECONDS)
        catch
          case _: java.util.concurrent.TimeoutException =>
            fut.cancel(true)
            fail("p2pExecuteAt against a hung HTTP peer did not return within 6s (total timeout ineffective)")
      val elapsed = (System.nanoTime() - t0) / 1_000_000L
      result match
        case Left(err) =>
          assert(
            err.message.toLowerCase.contains("timed out") || err.message.toLowerCase.contains("timeout"),
            s"actionable timeout message expected: ${err.message}"
          )
          assert(elapsed < 3500L, s"timeout must fire near 1s, took ${elapsed}ms")
        case Right(out) => fail(s"hung HTTP peer must yield timeout Left, got Right($out) after ${elapsed}ms")
    finally
      callPool.shutdownNow()
      server.stop(0)
      serverPool.shutdownNow()
  }

end ProcessHangYellowSpec
