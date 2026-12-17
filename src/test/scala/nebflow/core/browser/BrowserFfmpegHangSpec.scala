package nebflow.core.browser

import munit.FunSuite
import nebflow.core.util.ProcessTree

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.concurrent.atomic.AtomicBoolean
import scala.util.Try

/**
 * 2026-12-17 同类排查黄项 #8（浏览器/媒体 ffmpeg）红绿测试：
 *   - requireFfmpeg：`-version` 探测超时到点必须杀进程树（旧实现固定 waitFor(10s) 后
 *     只 destroyForcibly 根进程，且无测试缝）；启动即关 stdin。
 *   - ffmpegEncode：帧写入独立线程 + 总时限（可注入）到点杀进程树；旧实现写 stdin 后
 *     在调用线程 waitFor(120s)，编码器挂死时超时窗口不可控。
 *
 * 测试缝：`nebflow.ffmpeg.executable` / `nebflow.ffmpeg.probeTimeoutMs` /
 * `nebflow.ffmpeg.timeoutMs`；探针写 pid 文件并挂睡，测试断言挂死子进程在时限窗口
 * 内消失。外部 watchdog 线程兜底防旧实现阻塞导致测试永久挂死。
 */
class BrowserFfmpegHangSpec extends FunSuite:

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

  private def fwd(p: Path): String = p.toString.replace('\\', '/')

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
    val t = new Thread(runnable, "ffmpeg-hang-watchdog")
    t.setDaemon(true)
    t.start()
    try body
    finally
      done.set(true)
      t.interrupt()

  private def withHangProbe(prefix: String)(body: (Path, Path, Path) => Unit): Unit =
    val tmp = Files.createTempDirectory(prefix)
    try
      val pidFile = tmp.resolve("ffmpeg.pid")
      val script =
        s"""import os, time
           |open("${fwd(pidFile)}", "w").write(str(os.getpid()))
           |time.sleep(15)
           |""".stripMargin
      val wrapper = writeWrapper(tmp, "hang_ffmpeg.py", script)
      body(tmp, wrapper, pidFile)
    finally
      readPidOpt(tmp.resolve("ffmpeg.pid")).foreach(killOwn)
      os.remove.all(os.Path(tmp))

  test("requireFfmpeg probe timeout reaps the hung child within the deadline") {
    withHangProbe("nb-ffmpeg-probe-hang") { (_, wrapper, pidFile) =>
      withProp("nebflow.ffmpeg.executable", wrapper.toString) {
        withProp("nebflow.ffmpeg.probeTimeoutMs", "800") {
          withWatchdog(pidFile, 4000L) {
            val t0 = System.nanoTime()
            val thrown =
              try
                BrowserSessions.requireFfmpeg()
                None
              catch case e: Throwable => Some(e)
            val elapsed = (System.nanoTime() - t0) / 1_000_000L
            assert(thrown.isDefined, s"hung ffmpeg -version must fail fast, returned after ${elapsed}ms")
            val pid = waitPidFile(pidFile, 1000L).getOrElse(
              fail("probe never ran — nebflow.ffmpeg.executable test seam was not honored")
            )
            assert(elapsed < 3500L, s"probe timeout must fire near 800ms, took ${elapsed}ms")
            assert(waitGone(pid, 4000L), s"hung ffmpeg probe pid=$pid must be killed after timeout")
          }
        }
      }
    }
  }

  test("requireFfmpeg closes stdin immediately after start") {
    val tmp = Files.createTempDirectory("nb-ffmpeg-stdin")
    val marker = tmp.resolve("stdin.marker")
    val script =
      s"""import os, sys, threading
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
         |open("${fwd(marker)}", "w").write("stdin-closed" if done else "stdin-open")
         |sys.exit(0 if done else 3)
         |""".stripMargin
    try
      val wrapper = writeWrapper(tmp, "stdin_ffmpeg.py", script)
      withProp("nebflow.ffmpeg.executable", wrapper.toString) {
        withProp("nebflow.ffmpeg.probeTimeoutMs", "5000") {
          val ex =
            try BrowserSessions.requireFfmpeg()
            catch case e: Throwable => fail(s"probe should succeed: $e")
          assertEquals(ex.toString, wrapper.toString)
          val content = Try(Files.readString(marker)).getOrElse("")
          assert(content == "stdin-closed", s"ffmpeg probe saw open stdin (marker='$content')")
        }
      }
    finally os.remove.all(os.Path(tmp))
  }

  test("ffmpegEncode timeout reaps the hung encoder within the deadline") {
    withHangProbe("nb-ffmpeg-encode-hang") { (tmp, wrapper, pidFile) =>
      val frame = tmp.resolve("frame_00000.jpg")
      Files.writeString(frame, "FAKE-JPEG-DATA", StandardCharsets.US_ASCII)
      val out = tmp.resolve("out.webm")
      withProp("nebflow.ffmpeg.executable", wrapper.toString) {
        withProp("nebflow.ffmpeg.timeoutMs", "800") {
          withWatchdog(pidFile, 4000L) {
            val t0 = System.nanoTime()
            val thrown =
              try
                BrowserSessions.ffmpegEncode(List(frame, frame), out)
                None
              catch case e: Throwable => Some(e)
            val elapsed = (System.nanoTime() - t0) / 1_000_000L
            val msg = thrown.map(e => Option(e.getMessage).getOrElse("")).getOrElse("")
            assert(msg.nonEmpty, s"hung encoder must fail with timeout, returned after ${elapsed}ms")
            assert(msg.contains("超时") || msg.toLowerCase.contains("timed out"), s"timeout text expected: $msg")
            val pid = waitPidFile(pidFile, 1000L).getOrElse(
              fail("probe never ran — nebflow.ffmpeg.executable test seam was not honored")
            )
            assert(elapsed < 3500L, s"encode timeout must fire near 800ms, took ${elapsed}ms")
            assert(waitGone(pid, 4000L), s"hung ffmpeg encoder pid=$pid must be killed after timeout")
          }
        }
      }
    }
  }

end BrowserFfmpegHangSpec
