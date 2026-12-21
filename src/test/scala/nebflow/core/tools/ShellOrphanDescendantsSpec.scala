package nebflow.core.tools

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.shared.PathUtil

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.UUID
import java.util.concurrent.TimeUnit

import scala.concurrent.duration.*

/**
 * #5497（2026-12-19）Windows + Git Bash(MSYS) 子进程孤儿回归：
 *
 * 根因取证（本机实证，ledger #5497）：MSYS 的 `exec` 以「新建 Windows 进程 +
 * 旧 stub 退出」实现，于是 `grep.exe` / `sleep.exe` / `tail.exe` 的 Win32
 * `ParentProcessId` 指向已经死亡的中间进程；`taskkill /F /T` 与
 * `ProcessHandle.descendants()` 都沿 Win32 PPID 枚举 ⇒ 只能杀掉 bash 包装链，
 * 真正干活的子进程（含整条管道）全部存活并继续烧 CPU。
 *
 * 验收矩阵（三条真实路径 × 三种形态），每条断言「取消/收尾后 N 秒内按命令行
 * 枚举（Get-CimInstance Win32_Process / ps）零存活」：
 *   - 路径：显式取消 / 超时转后台后取消 / 会话结束（killSessionProcesses）
 *   - 形态：单进程（tail -f）/ 管道（tail -f | grep -v | grep -v）/ 转后台收编
 *
 * 外加隔离断言：同机无关进程（相同可执行文件、无关命令行）不被误杀。
 */
class ShellOrphanDescendantsSpec extends CatsEffectSuite:

  override def munitIOTimeout: Duration = 180.seconds

  private val isWindows = System.getProperty("os.name", "").toLowerCase.contains("windows")

  private def withDataRoot[A](body: IO[A]): IO[A] =
    val prev = PathUtil.dataRoot
    val tmp = Files.createTempDirectory("stand-orphan-spec-data-")
    PathUtil.setDataRoot(os.Path(tmp))
    body.guarantee(
      IO {
        PathUtil.setDataRoot(prev)
        os.remove.all(os.Path(tmp))
      }.attempt.void
    )

  /** Run a helper command and capture stdout (small output). */
  private def capture(args: Seq[String], env: Map[String, String], timeoutMs: Long): IO[String] =
    IO.blocking {
      val pb = new ProcessBuilder(args*)
      pb.redirectErrorStream(true)
      env.foreach { case (k, v) => pb.environment().put(k, v) }
      val proc = pb.start()
      val done = proc.waitFor(timeoutMs, TimeUnit.MILLISECONDS)
      if !done then proc.destroyForcibly()
      val bytes = proc.getInputStream.readAllBytes()
      proc.getInputStream.close()
      new String(bytes, StandardCharsets.UTF_8)
    }

  /**
   * 按**命令行**枚举存活进程（不看 ppid）。Windows 用 Get-CimInstance
   * Win32_Process（marker 经环境变量传入，避免枚举进程自身的命令行命中）。
   */
  private def liveByMarker(marker: String): IO[List[String]] =
    if isWindows then
      val ps =
        """$m=$env:STAND_ORPHAN_SPEC_MARKER; """ +
          """Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($m) -and $_.ProcessId -ne $PID } | """ +
          """ForEach-Object { [string]$_.ProcessId + '|' + $_.CommandLine }"""
      capture(
        Seq("powershell", "-NoProfile", "-NonInteractive", "-Command", ps),
        Map("STAND_ORPHAN_SPEC_MARKER" -> marker),
        15000L
      ).map(
        _.linesIterator.map(_.trim).filter(l => l.nonEmpty && l.headOption.exists(_.isDigit) && l.contains('|')).toList
      )
    else
      capture(Seq("ps", "-A", "-o", "pid=,args="), Map.empty, 5000L)
        .map(_.linesIterator.map(_.trim).filter(l => l.nonEmpty && l.contains(marker)).toList)

  private def livePids(lines: List[String]): List[Long] =
    lines.flatMap { l =>
      val head = if isWindows then l.takeWhile(_ != '|') else l.takeWhile(_.isDigit)
      head.trim.toLongOption
    }

  private def waitUntil(marker: String, minCount: Int, deadlineMs: Long, what: String): IO[List[String]] =
    def loop(remainingMs: Long): IO[List[String]] =
      liveByMarker(marker).flatMap { lines =>
        if lines.size >= minCount then IO.pure(lines)
        else if remainingMs <= 0 then IO.pure(lines)
        else IO.sleep(250.millis) *> loop(remainingMs - 250)
      }
    loop(deadlineMs).flatMap { lines =>
      if lines.size >= minCount then IO.pure(lines)
      else IO(fail(s"timed out waiting for $what (marker=$marker): got ${lines.size} matching lines: $lines"))
    }

  /** 取消/收尾后断言：N 秒内按命令行枚举零存活。 */
  private def assertGone(marker: String, withinSec: Int = 10): IO[Unit] =
    val deadlineMs = withinSec.toLong * 1000L
    def loop(remainingMs: Long): IO[Unit] =
      liveByMarker(marker).flatMap { lines =>
        if lines.isEmpty then IO.unit
        else if remainingMs <= 0 then
          IO(fail(s"orphan processes still alive after ${withinSec}s (marker=$marker):\n${lines.mkString("\n")}"))
        else IO.sleep(250.millis) *> loop(remainingMs - 250)
      }
    loop(deadlineMs)

  /** 测试失败兜底：只杀本次 marker 命中的自建进程（绝不按进程名）。 */
  private def cleanupMarker(marker: String): IO[Unit] =
    liveByMarker(marker)
      .map(livePids)
      .flatMap { pids =>
        IO.blocking {
          pids.foreach { pid =>
            val opt = ProcessHandle.of(pid)
            if opt.isPresent then opt.get().destroyForcibly()
          }
        }
      }
      .handleError(_ => ())
      .attempt
      .void

  private def jobIdOf(receipt: String): IO[String] =
    IO {
      """Job ID: (\w+)""".r.findFirstMatchIn(receipt).map(_.group(1)).getOrElse {
        fail(s"no Job ID in receipt: $receipt")
      }
    }

  private val JobReceiptRe = """Job ID: (\w+)""".r

  /** Own file whose path carries the marker (tail -f command line carries it). */
  private def markerFile(marker: String): IO[Path] =
    IO.blocking {
      val dir = Files.createTempDirectory(s"stand-orphan-spec-$marker-")
      val f = dir.resolve(s"$marker.log")
      Files.writeString(f, "started\n")
      f
    }

  private def shellPath(f: Path): String =
    val raw = f.toAbsolutePath.toString
    if isWindows then raw.replace('\\', '/') else raw

  private def singleCmd(marker: String, file: Path): String =
    s"tail -f '${shellPath(file)}'"

  private def pipelineCmd(marker: String, file: Path): String =
    s"tail -f '${shellPath(file)}' | grep -v zzorphanA-$marker | grep -v zzorphanB-$marker"

  private def newMarker(tag: String): String =
    s"zzorph${tag}${UUID.randomUUID().toString.replace("-", "").take(10)}"

  private def ctxFor(sid: String, root: Path): ToolContext =
    ToolContext(
      projectRoot = root.toString,
      sessionId = Some(sid),
      bashConfig = nebflow.shared.BashResilienceConfig(backgroundWaitMinimumMs = 1L)
    )

  private def bash(input: JsonObject, ctx: ToolContext): IO[String] =
    BashTool.call(input, ctx).map {
      case Right(out) => out
      case Left(e) => fail(s"BashTool.call failed: ${e.message}")
    }

  // ------------------------------------------------------------------
  // 路径 1：显式取消（cancel_background_job / cancelBackgroundJob）
  // ------------------------------------------------------------------

  test("explicit cancel × single process: tail -f, BashTool background + cancel") {
    withDataRoot {
      val sid = "orphan-explicit-single"
      val marker = newMarker("es")
      val root = Files.createTempDirectory("stand-orphan-root-")
      val ctx = ctxFor(sid, root)
      (for
        file <- markerFile(marker)
        jobId <- bash(
          JsonObject(
            "command" -> singleCmd(marker, file).asJson,
            "run_in_background" -> true.asJson,
            "description" -> "orphan single".asJson
          ),
          ctx
        ).flatMap(jobIdOf)
        _ <- waitUntil(marker, 1, 15000, "single process visible")
        _ <- BashTool.call(
          JsonObject("background_job_id" -> jobId.asJson, "cancel_background_job" -> true.asJson),
          ctx
        )
        _ <- assertGone(marker)
      yield ()).guarantee(
        cleanupMarker(marker) *>
          BgTaskRegistry.unregisterSession(Some(sid)).attempt.void *>
          ShellSession.killSessionProcesses(Some(sid)).attempt.void *>
          ShellSession.destroySession(sid).attempt.void *>
          IO.blocking(os.remove.all(os.Path(root))).attempt.void
      )
    }
  }

  test("explicit cancel × pipeline: tail | grep -v | grep -v, BashTool background + cancel") {
    withDataRoot {
      val sid = "orphan-explicit-pipe"
      val marker = newMarker("ep")
      val root = Files.createTempDirectory("stand-orphan-root-")
      val ctx = ctxFor(sid, root)
      (for
        file <- markerFile(marker)
        jobId <- bash(
          JsonObject(
            "command" -> pipelineCmd(marker, file).asJson,
            "run_in_background" -> true.asJson,
            "description" -> "orphan pipeline".asJson
          ),
          ctx
        ).flatMap(jobIdOf)
        _ <- waitUntil(marker, 3, 15000, "pipeline members visible")
        _ <- BashTool.call(
          JsonObject("background_job_id" -> jobId.asJson, "cancel_background_job" -> true.asJson),
          ctx
        )
        _ <- assertGone(marker)
      yield ()).guarantee(
        cleanupMarker(marker) *>
          BgTaskRegistry.unregisterSession(Some(sid)).attempt.void *>
          ShellSession.killSessionProcesses(Some(sid)).attempt.void *>
          ShellSession.destroySession(sid).attempt.void *>
          IO.blocking(os.remove.all(os.Path(root))).attempt.void
      )
    }
  }

  test("explicit cancel × adopted-as-background: foreground execute + adoptAsBackgroundJob + cancelBackgroundJob") {
    withDataRoot {
      val sid = "orphan-explicit-adopt"
      val marker = newMarker("ea")
      val root = Files.createTempDirectory("stand-orphan-root-")
      val jobId = "orphan-adopt-1"
      (for
        file <- markerFile(marker)
        cmd = pipelineCmd(marker, file)
        shell <- ShellSession.forSession(sid)
        health <- IO(new JobHealth())
        fiber <- shell.execute(cmd, 365.days, Some(health)).attempt.start
        _ <- waitUntil(marker, 3, 15000, "adopted pipeline members visible")
        _ <- shell.adoptAsBackgroundJob(jobId, fiber, health, cmd, description = Some("orphan adopt"))
        _ <- shell.cancelBackgroundJob(jobId)
        _ <- assertGone(marker)
        _ <- fiber.cancel.attempt.void
        _ <- fiber.join.timeout(5.seconds).attempt.void
      yield ()).guarantee(
        cleanupMarker(marker) *>
          ShellSession.killSessionProcesses(Some(sid)).attempt.void *>
          ShellSession.destroySession(sid).attempt.void *>
          IO.blocking(os.remove.all(os.Path(root))).attempt.void
      )
    }
  }

  // ------------------------------------------------------------------
  // 路径 2：前台超时自动转后台 → 后台取消
  // ------------------------------------------------------------------

  test("timeout→background then cancel × single process") {
    withDataRoot {
      val sid = "orphan-timeout-single"
      val marker = newMarker("ts")
      val root = Files.createTempDirectory("stand-orphan-root-")
      val ctx = ctxFor(sid, root)
      (for
        file <- markerFile(marker)
        receipt <- bash(
          JsonObject(
            "command" -> singleCmd(marker, file).asJson,
            "timeout" -> 1500.asJson,
            "description" -> "orphan timeout single".asJson
          ),
          ctx
        )
        _ <- IO(assert(receipt.contains("[Background job started]"), s"expected auto-bg receipt, got: $receipt"))
        jobId <- IO.fromEither(
          JobReceiptRe.findFirstMatchIn(receipt).map(_.group(1)).toRight(new RuntimeException(s"no Job ID: $receipt"))
        )
        _ <- waitUntil(marker, 1, 15000, "auto-bg single visible")
        _ <- BashTool.call(
          JsonObject("background_job_id" -> jobId.asJson, "cancel_background_job" -> true.asJson),
          ctx
        )
        _ <- assertGone(marker)
      yield ()).guarantee(
        cleanupMarker(marker) *>
          BgTaskRegistry.unregisterSession(Some(sid)).attempt.void *>
          ShellSession.killSessionProcesses(Some(sid)).attempt.void *>
          ShellSession.destroySession(sid).attempt.void *>
          IO.blocking(os.remove.all(os.Path(root))).attempt.void
      )
    }
  }

  test("timeout→background then cancel × pipeline") {
    withDataRoot {
      val sid = "orphan-timeout-pipe"
      val marker = newMarker("tp")
      val root = Files.createTempDirectory("stand-orphan-root-")
      val ctx = ctxFor(sid, root)
      (for
        file <- markerFile(marker)
        receipt <- bash(
          JsonObject(
            "command" -> pipelineCmd(marker, file).asJson,
            "timeout" -> 1500.asJson,
            "description" -> "orphan timeout pipeline".asJson
          ),
          ctx
        )
        _ <- IO(assert(receipt.contains("[Background job started]"), s"expected auto-bg receipt, got: $receipt"))
        jobId <- IO.fromEither(
          JobReceiptRe.findFirstMatchIn(receipt).map(_.group(1)).toRight(new RuntimeException(s"no Job ID: $receipt"))
        )
        _ <- waitUntil(marker, 3, 15000, "auto-bg pipeline visible")
        _ <- BashTool.call(
          JsonObject("background_job_id" -> jobId.asJson, "cancel_background_job" -> true.asJson),
          ctx
        )
        _ <- assertGone(marker)
      yield ()).guarantee(
        cleanupMarker(marker) *>
          BgTaskRegistry.unregisterSession(Some(sid)).attempt.void *>
          ShellSession.killSessionProcesses(Some(sid)).attempt.void *>
          ShellSession.destroySession(sid).attempt.void *>
          IO.blocking(os.remove.all(os.Path(root))).attempt.void
      )
    }
  }

  // ------------------------------------------------------------------
  // 路径 3：会话结束（killSessionProcesses / destroySession）
  // ------------------------------------------------------------------

  test("session finish × single process (background job + foreground active)") {
    withDataRoot {
      val sid = "orphan-session-single"
      val markerBg = newMarker("ssb")
      val markerFg = newMarker("ssf")
      val root = Files.createTempDirectory("stand-orphan-root-")
      val ctx = ctxFor(sid, root)
      (for
        fileBg <- markerFile(markerBg)
        fileFg <- markerFile(markerFg)
        _ <- bash(
          JsonObject(
            "command" -> singleCmd(markerBg, fileBg).asJson,
            "run_in_background" -> true.asJson,
            "description" -> "orphan session bg".asJson
          ),
          ctx
        )
        _ <- waitUntil(markerBg, 1, 15000, "bg single visible")
        shell <- ShellSession.forSession(sid)
        health <- IO(new JobHealth())
        fiber <- shell.execute(singleCmd(markerFg, fileFg), 365.days, Some(health)).attempt.start
        _ <- waitUntil(markerFg, 1, 15000, "fg single visible")
        _ <- ShellSession.killSessionProcesses(Some(sid))
        _ <- assertGone(markerBg)
        _ <- assertGone(markerFg)
        _ <- fiber.join.timeout(5.seconds).attempt.void
      yield ()).guarantee(
        cleanupMarker(markerBg) *>
          cleanupMarker(markerFg) *>
          BgTaskRegistry.unregisterSession(Some(sid)).attempt.void *>
          ShellSession.killSessionProcesses(Some(sid)).attempt.void *>
          ShellSession.destroySession(sid).attempt.void *>
          IO.blocking(os.remove.all(os.Path(root))).attempt.void
      )
    }
  }

  test("session finish × pipeline (background job)") {
    withDataRoot {
      val sid = "orphan-session-pipe"
      val marker = newMarker("sp")
      val root = Files.createTempDirectory("stand-orphan-root-")
      val ctx = ctxFor(sid, root)
      (for
        file <- markerFile(marker)
        _ <- bash(
          JsonObject(
            "command" -> pipelineCmd(marker, file).asJson,
            "run_in_background" -> true.asJson,
            "description" -> "orphan session pipe".asJson
          ),
          ctx
        )
        _ <- waitUntil(marker, 3, 15000, "bg pipeline visible")
        _ <- ShellSession.killSessionProcesses(Some(sid))
        _ <- assertGone(marker)
      yield ()).guarantee(
        cleanupMarker(marker) *>
          BgTaskRegistry.unregisterSession(Some(sid)).attempt.void *>
          ShellSession.killSessionProcesses(Some(sid)).attempt.void *>
          ShellSession.destroySession(sid).attempt.void *>
          IO.blocking(os.remove.all(os.Path(root))).attempt.void
      )
    }
  }

  test("session finish × adopted-as-background: foreground execute + adopt + killSessionProcesses") {
    withDataRoot {
      val sid = "orphan-session-adopt"
      val marker = newMarker("sa")
      val root = Files.createTempDirectory("stand-orphan-root-")
      val jobId = "orphan-session-adopt-1"
      (for
        file <- markerFile(marker)
        cmd = pipelineCmd(marker, file)
        shell <- ShellSession.forSession(sid)
        health <- IO(new JobHealth())
        fiber <- shell.execute(cmd, 365.days, Some(health)).attempt.start
        _ <- waitUntil(marker, 3, 15000, "session adopted members visible")
        _ <- shell.adoptAsBackgroundJob(jobId, fiber, health, cmd, description = Some("orphan session adopt"))
        _ <- ShellSession.killSessionProcesses(Some(sid))
        _ <- assertGone(marker)
        _ <- fiber.cancel.attempt.void
        _ <- fiber.join.timeout(5.seconds).attempt.void
      yield ()).guarantee(
        cleanupMarker(marker) *>
          ShellSession.killSessionProcesses(Some(sid)).attempt.void *>
          ShellSession.destroySession(sid).attempt.void *>
          IO.blocking(os.remove.all(os.Path(root))).attempt.void
      )
    }
  }

  // ------------------------------------------------------------------
  // 隔离：无关进程（同一可执行文件 tail.exe）绝不被误杀
  // ------------------------------------------------------------------

  test("isolation: cancel/session finish leaves an unrelated process with the same executable alive") {
    withDataRoot {
      val sid = "orphan-isolation"
      val marker = newMarker("io")
      val controlMarker = newMarker("ctl")
      val root = Files.createTempDirectory("stand-orphan-root-")
      val ctx = ctxFor(sid, root)
      (for
        file <- markerFile(marker)
        controlFile <- markerFile(controlMarker)
        // 控制进程：独立于本会话直接起（同一 tail 可执行文件，不同命令行 marker）
        control <- IO.blocking {
          val cmd = s"tail -f '${shellPath(controlFile)}'"
          ShellSession.shellLaunch(cmd) match
            case Right(launch) =>
              val pb = new ProcessBuilder((launch.executable :: launch.args)*)
              launch.env.foreach { case (k, v) => pb.environment().put(k, v) }
              pb.redirectErrorStream(true)
              val p = pb.start()
              if launch.feedStdin then
                p.getOutputStream.write(cmd.getBytes(StandardCharsets.UTF_8))
                p.getOutputStream.close()
              p
            case Left(err) => throw new RuntimeException(s"cannot launch control command: $err")
        }
        _ <- waitUntil(controlMarker, 1, 15000, "control process visible")
        jobId <- bash(
          JsonObject(
            "command" -> pipelineCmd(marker, file).asJson,
            "run_in_background" -> true.asJson,
            "description" -> "orphan isolation".asJson
          ),
          ctx
        ).flatMap(jobIdOf)
        _ <- waitUntil(marker, 3, 15000, "pipeline visible")
        _ <- BashTool.call(
          JsonObject("background_job_id" -> jobId.asJson, "cancel_background_job" -> true.asJson),
          ctx
        )
        _ <- assertGone(marker)
        ctlAfter <- waitUntil(controlMarker, 1, 5000, "control process still alive")
        _ <- IO(assert(ctlAfter.nonEmpty, s"unrelated control process must survive; marker=$controlMarker"))
      yield ()).guarantee(
        cleanupMarker(marker) *>
          cleanupMarker(controlMarker) *>
          BgTaskRegistry.unregisterSession(Some(sid)).attempt.void *>
          ShellSession.killSessionProcesses(Some(sid)).attempt.void *>
          ShellSession.destroySession(sid).attempt.void *>
          IO.blocking(os.remove.all(os.Path(root))).attempt.void
      )
    }
  }

end ShellOrphanDescendantsSpec
