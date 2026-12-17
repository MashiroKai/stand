package nebflow.core.tools

import cats.effect.Deferred
import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.JsonObject
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.util.ProcessTree
import nebflow.testsupport.TestWait

import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files

import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*
import scala.jdk.StreamConverters.*

/**
 * 2026-12-17 修复批红绿测试（Grep/Glob Windows 永久卡死）：
 *  - 参数保真：pattern 经 -f 临时文件、glob 经配置通道，含 `"` / 空格 / `|` / `^` /
 *    `&` / 括号 / 中文 / 尾部反斜杠 的样本全部原样到达 rg（两活体样本各一用例）；
 *  - 启动即关 stdin：探针子进程读取 stdin，若父侧未关会在探针超时后返回 code 3；
 *  - 超时真正生效：探针子进程挂 4s，800ms 时限到点必须杀进程树并返回可行动超时错误；
 *  - 可行动错误：路径不存在 / regex parse error 带一句可照做的提示；
 *  - 取消/会话重启回收：取消中的 Grep 调用、killSessionProcesses 都必须让 rg 子进程
 *    在超时窗口内消失。
 */
class SearchProcessHangSpec extends FunSuite:

  private val isWindows: Boolean =
    sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  private val TimeoutProp = "nebflow.rg.timeoutMs"

  private def withProp[A](key: String, value: String)(body: => A): A =
    val prev = sys.props.get(key)
    sys.props.update(key, value)
    try body
    finally
      prev match
        case Some(v) => sys.props.update(key, v)
        case None => sys.props.remove(key)

  private def withFixture(body: os.Path => Unit): Unit =
    val tmp = os.Path(Files.createTempDirectory("nb-search-hang"))
    try
      // 子目录名 evidence-* 让 Windows 旧实现的“路径被吞进正则”形态以非法转义
      // 快速失败（exit 2）而不是退化到 stdin 阻塞，保证红测试本身不挂死。
      val root = tmp / "evidence-fixture"
      os.makeDir.all(root)
      body(root)
    finally os.remove.all(tmp)

  private def grepCall(
    pattern: String,
    path: String,
    outputMode: String = "content",
    extra: (String, io.circe.Json)*
  ): Either[ToolError, String] =
    val base: Seq[(String, io.circe.Json)] = Seq(
      "pattern" -> pattern.asJson,
      "path" -> path.asJson,
      "output_mode" -> outputMode.asJson
    )
    GrepTool
      .call(
        JsonObject.fromIterable(base ++ extra),
        ToolContext(projectRoot = path, sandbox = nebflow.core.sandbox.SandboxPolicy.off)
      )
      .unsafeRunSync()

  private def globCall(pattern: String, path: String): Either[ToolError, String] =
    GlobTool
      .call(
        JsonObject("pattern" -> pattern.asJson, "path" -> path.asJson),
        ToolContext(projectRoot = path, sandbox = nebflow.core.sandbox.SandboxPolicy.off)
      )
      .unsafeRunSync()

  // ---- 探针 shim（直接通过 RgHelper.runRgWithPath 驱动，参数保持简单 ASCII）----

  private def writeProbe(root: java.nio.file.Path, scriptName: String, script: String): java.nio.file.Path =
    Files.createDirectories(root)
    val py = root.resolve(scriptName)
    Files.writeString(py, script, StandardCharsets.UTF_8)
    if isWindows then
      val w = root.resolve(scriptName.stripSuffix(".py") + ".cmd")
      Files.writeString(w, s"@python \"%~dp0$scriptName\" %*\r\n", StandardCharsets.US_ASCII)
      w
    else
      val w = root.resolve(scriptName.stripSuffix(".py") + ".sh")
      Files.writeString(
        w,
        s"#!/bin/sh\nexec /usr/bin/python3 \"$$(dirname \"$$0\")/$scriptName\" \"$$@\"\n",
        StandardCharsets.UTF_8
      )
      w.toFile.setExecutable(true)
      w

  private def runFixture(
    wrapper: java.nio.file.Path,
    args: List[String],
    workDir: String
  ): Either[ToolError, (String, String, Int, Boolean)] =
    val argv = if isWindows then List("/d", "/c", wrapper.toString) ++ args else args
    val executable = if isWindows then Some("cmd.exe") else Some(wrapper.toString)
    RgHelper.runRgWithPath(argv, workDir, None, truncateOnOverflow = false, executable)

  private def readPid(path: java.nio.file.Path): Long =
    Files.readString(path).trim.toLong

  private def waitGone(pid: Long, timeoutMs: Long): Boolean =
    def alive: Boolean =
      val h = ProcessHandle.of(pid)
      h.isPresent && h.get().isAlive
    TestWait.until(timeoutMs, 50L)(!alive)

  private def killOwn(pid: Long): Unit =
    val h = ProcessHandle.of(pid)
    if h.isPresent && h.get().isAlive then ProcessTree.killProcessTree(h.get()).unsafeRunSync()

  private def findRgChild(timeoutMs: Long): Option[ProcessHandle] =
    val deadline = System.currentTimeMillis + timeoutMs
    def find: Option[ProcessHandle] =
      val kids = ProcessHandle
        .current()
        .children()
        .toScala(List)
        .filter { ph =>
          val cmd = ph.info().command().orElse("").toLowerCase
          val args = ph
            .info()
            .arguments()
            .map((a: Array[String]) => a.mkString(" ").toLowerCase(java.util.Locale.ROOT))
            .orElse("")
          cmd.contains("rg") || args.contains("rg")
        }
      if kids.nonEmpty then Some(kids.head)
      else if System.currentTimeMillis >= deadline then None
      else
        TestWait.pause(10)
        find
    find

  // ---- 1. 参数保真：两个活体样本 ----

  test("argv fidelity (#5153 sample): pattern with embedded quotes matches, never hangs") {
    withFixture { root =>
      os.write(root / "page.html", "x = to=\"/hub\"\n", createFolders = true)
      val pattern =
        """["'`(]/hub|/hub["'`)]|/hub\?|/hub#|\[lang\]/hub|to="/hub"""
      val r = grepCall(pattern, root.toString)
      assert(r.isRight, s"Grep must not fail on a valid quoted pattern: $r")
      assert(r.toOption.get.contains("""to="/hub"""), s"expected match line, got: ${r.toOption.get.take(300)}")
    }
  }

  test("argv fidelity (#5214 sample): JSON selector pattern matches fixture, never hangs") {
    withFixture { root =>
      os.write(
        root / "data.json",
        """{"selector": "#panel-messages", "other": 1}
          |{"selector": "#mobile-dock"}""".stripMargin,
        createFolders = true
      )
      val pattern = """"selector":\s*"(#panel-messages|#mobile-dock|\.mobile-page|\.fm-sync)"""
      val r = grepCall(pattern, root.toString)
      assert(r.isRight, s"Grep must not fail on a valid quoted JSON pattern: $r")
      assert(r.toOption.get.contains("#panel-messages"), s"expected JSON match line, got: ${r.toOption.get.take(300)}")
    }
  }

  // ---- 2. 参数保真：全特殊字符矩阵 ----

  test("argv fidelity (pattern): quotes, spaces, | ^ &, parentheses, brackets, CJK, trailing backslash") {
    withFixture { root =>
      os.write(root / "special.txt", "TOKEN \"q\" | ^ & () [中文] tail\\\n", createFolders = true)
      val pattern = """TOKEN "q" \| \^ & \(\) \[中文\] tail\\"""
      val r = grepCall(pattern, root.toString)
      assert(r.isRight, s"special-char pattern failed: $r")
      assert(r.toOption.get.contains("tail\\"), s"expected literal special line, got: ${r.toOption.get.take(300)}")
    }
  }

  test("argv fidelity (path with trailing separator): path arg survives and matches") {
    withFixture { root =>
      os.write(root / "a.txt", "NEEDLE-ONE\n", createFolders = true)
      val pathWithTrailing = root.toString + (if isWindows then "\\" else "/")
      val r = grepCall("NEEDLE-ONE", pathWithTrailing)
      assert(r.isRight, s"trailing-separator path failed: $r")
      assert(r.toOption.get.contains("NEEDLE-ONE"), s"expected match, got: ${r.toOption.get.take(200)}")
    }
  }

  test("argv fidelity (glob and path specials): platform-legal chars match verbatim") {
    withFixture { root =>
      if isWindows then
        val dir = root / "dir 中文 ^&() space"
        val file = dir / "odd 中文 ^&() .txt"
        os.write(file, "GLOB-NEEDLE", createFolders = true)
        val r = globCall("*中文*^&()*", dir.toString)
        assert(r.isRight, s"glob specials failed: $r")
        assert(r.toOption.get.contains("odd 中文"), s"expected special file match, got: ${r.toOption.get.take(300)}")
        val g = grepCall("GLOB-NEEDLE", dir.toString)
        assert(g.isRight && g.toOption.get.contains("GLOB-NEEDLE"), s"grep in special dir failed: $g")
      else
        val dir = root / "dir \"q|^&()中文\\"
        val file = dir / "glob \"q\" | ^&() 中文.txt"
        os.write(file, "GLOB-NEEDLE", createFolders = true)
        val pattern = "*\"q\" | ^&() 中文.txt"
        val r = globCall(pattern, dir.toString)
        assert(r.isRight, s"POSIX glob specials failed: $r")
        assert(r.toOption.get.contains("\"q\""), s"expected POSIX special file match, got: ${r.toOption.get.take(300)}")
        val g = grepCall("GLOB-NEEDLE", dir.toString)
        assert(g.isRight && g.toOption.get.contains("GLOB-NEEDLE"), s"POSIX grep in special dir failed: $g")
    }
  }

  // ---- 3. 启动即关 stdin ----

  test("stdin is closed immediately after start (reader child sees EOF instead of hanging)") {
    val tmp = Files.createTempDirectory("nb-rg-stdin-probe")
    try
      val wrapper = writeProbe(
        tmp,
        "stdin_probe.py",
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
          |    print("stdin-closed")
          |    sys.stdout.flush()
          |    sys.exit(0)
          |else:
          |    print("stdin-open")
          |    sys.stdout.flush()
          |    os._exit(3)
          |""".stripMargin
      )
      val r = runFixture(wrapper, List("--probe"), tmp.toString)
      r match
        case Right((out, _, code, _)) =>
          assertEquals(code, 0, s"child saw open stdin (exit=$code out=$out); stdin must be closed right after start")
          assert(out.contains("stdin-closed"), s"unexpected probe output: $out")
        case Left(err) => fail(s"probe run failed: ${err.message}")
    finally os.remove.all(os.Path(tmp))
  }

  // ---- 4. 超时真正生效 + 杀进程树 ----

  test("timeout is effective across read+wait and kills the child tree within deadline") {
    val tmp = Files.createTempDirectory("nb-rg-timeout-probe")
    try
      val wrapper = writeProbe(
        tmp,
        "sleep_probe.py",
        """import os, sys, time
          |pidfile = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sleep_probe.pid")
          |with open(pidfile, "w") as f:
          |    f.write(str(os.getpid()))
          |time.sleep(4)
          |print("done")
          |""".stripMargin
      )
      val pidFile = tmp.resolve("sleep_probe.pid")
      val started = System.nanoTime()
      val result =
        withProp(TimeoutProp, "800") {
          runFixture(wrapper, List("--probe"), tmp.toString)
        }
      val elapsedMs = (System.nanoTime() - started) / 1_000_000L
      result match
        case Left(err) =>
          val msg = err.message
          assert(msg.contains("timed out"), s"timeout message expected: $msg")
          assert(msg.contains("limit"), s"elapsed/limit reading expected: $msg")
          assert(msg.contains("Narrow"), s"actionable narrowing advice expected: $msg")
          assert(elapsedMs < 3500L, s"timeout must fire near limit (800ms), took ${elapsedMs}ms")
          assert(Files.exists(pidFile), "probe pid file must exist (child actually ran)")
          val pid = readPid(pidFile)
          assert(waitGone(pid, 4000), s"hung child pid=$pid must be killed after timeout")
        case Right(res) =>
          fail(s"expected timeout Left, got Right($res) after ${elapsedMs}ms")
    finally os.remove.all(os.Path(tmp))
  }

  // ---- 5. 可行动错误文案 ----

  test("missing path error carries actionable advice") {
    withFixture { root =>
      val missing = (root / "does-not-exist").toString
      val r = grepCall("x", missing)
      assert(r.isLeft, s"missing path must error: $r")
      val msg = r.swap.toOption.get.message
      assert(msg.contains("does not exist"), s"must name the missing condition: $msg")
      assert(msg.contains("Glob") && msg.contains("Verify"), s"must tell the agent what to do: $msg")
    }
  }

  test("rg regex parse error carries an actionable hint") {
    withFixture { root =>
      os.write(root / "a.txt", "hello", createFolders = true)
      val r = grepCall("(unclosed", root.toString)
      assert(r.isLeft, s"invalid regex must error: $r")
      val msg = r.swap.toOption.get.message
      assert(msg.toLowerCase.contains("regex parse error"), s"original rg stderr must survive: $msg")
      assert(msg.contains("Hint:"), s"actionable hint expected: $msg")
    }
  }

  // ---- 6. 取消 / 会话重启回收 rg 子进程 ----

  private def bigSearchPath: String =
    if isWindows then "C:\\Windows"
    else List("/usr", "/var", "/opt").find(p => new File(p).isDirectory).getOrElse("/")

  private def slowGrepInput(path: String): JsonObject =
    JsonObject(
      "pattern" -> "zzz_no_such_token_9f7b11552_never_matches".asJson,
      "path" -> path.asJson,
      "output_mode" -> "files_with_matches".asJson
    )

  test("cancelling an in-flight Grep call kills its rg child within the timeout window") {
    val target = bigSearchPath
    val ctx = ToolContext(projectRoot = target, sandbox = nebflow.core.sandbox.SandboxPolicy.off)
    val completed = Deferred[IO, Either[Throwable, Either[ToolError, String]]].unsafeRunSync()
    val fiber = GrepTool.call(slowGrepInput(target), ctx).attempt.flatMap(completed.complete).start.unsafeRunSync()
    var childPid: Option[Long] = None
    var cancelFiber: Option[cats.effect.Fiber[IO, Throwable, Unit]] = None
    try
      val childOpt = findRgChild(5000)
      assert(childOpt.isDefined, s"expected a running rg child while scanning $target")
      val pid = childOpt.get.pid()
      childPid = Some(pid)
      cancelFiber = Some(fiber.cancel.start.unsafeRunSync())
      val gone = waitGone(pid, 10000)
      val resultNow = completed.tryGet.unsafeRunSync()
      assert(gone, s"cancelled Grep call left rg pid=$pid alive beyond 10s")
      assert(resultNow.isEmpty, s"cancelled call must not deliver a completed result: $resultNow")
    finally
      childPid.foreach(killOwn)
      cancelFiber.foreach(_.join.timeout(3.seconds).attempt.unsafeRunSync())
  }

  test("killSessionProcesses (restart/Stop path) reclaims an in-flight Grep rg child") {
    val sid = "rg-restart-spec-" + System.nanoTime()
    val session = ShellSession.forSession(sid).unsafeRunSync()
    val target = bigSearchPath
    val ctx = ToolContext(
      projectRoot = target,
      sessionId = Some(sid),
      sandbox = nebflow.core.sandbox.SandboxPolicy.off
    )
    val fiber = GrepTool.call(slowGrepInput(target), ctx).start.unsafeRunSync()
    var childPid: Option[Long] = None
    try
      val childOpt = findRgChild(5000)
      assert(childOpt.isDefined, s"expected a running rg child while scanning $target")
      val pid = childOpt.get.pid()
      childPid = Some(pid)
      val registered = TestWait.until(5000L, 10L) {
        session.activeProcessIds.unsafeRunSync().contains(pid)
      }
      assert(registered, s"rg pid=$pid must be registered in the session active processes before killSessionProcesses")
      ShellSession.killSessionProcesses(Some(sid)).unsafeRunSync()
      val gone = waitGone(pid, 8000)
      assert(gone, s"killSessionProcesses left rg pid=$pid alive beyond 8s")
    finally
      childPid.foreach(killOwn)
      fiber.cancel.start.unsafeRunSync()
      ShellSession.destroySession(sid).attempt.unsafeRunSync()
  }

end SearchProcessHangSpec
