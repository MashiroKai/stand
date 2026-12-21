package nebflow.core.eventtask

import cats.effect.IO
import nebflow.core.tools.ShellSession
import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

import scala.util.control.NonFatal

/** Metadata for one built-in probe template (script lives in `src/main/resources/probes/<name>.sh`). */
final case class ProbeTemplateInfo(name: String, summary: String, usage: String)

/** Result of executing one probe template script. */
final case class ProbeTemplateResult(
  template: String,
  args: List[String],
  exitCode: Int,
  stdout: String,
  stderr: String,
  timedOut: Boolean,
  elapsedMs: Long
):

  /** Contract: the LAST non-empty stdout line is the human-readable reason. */
  def lastStdoutLine: String =
    stdout.linesIterator.map(_.trim).filter(_.nonEmpty).toList.lastOption.getOrElse("")

  def diagnostics: String =
    val s = stderr.trim
    if s.isEmpty then ""
    else if s.length > 600 then s.take(600) + "…"
    else s

/**
 * Probe template library registry + runner (ledger #5527).
 *
 * Single source of truth: the `.sh` files under `src/main/resources/probes/` (packaged into
 * the jar at `probes/<name>.sh`, so installed binaries and the repo share one copy).
 * Contract (every template):
 *   - exit 0 = condition true; 1 = false; 2 = template/argument error (never treated as true);
 *   - stdout last line = human-readable reason (goes verbatim into the evidence snapshot);
 *   - diagnostics on stderr;
 *   - timeout default 60s, configurable via `--timeout <secs>` (1..600);
 *   - cursor files live in the bot scheduling data dir (`STAND_PROBE_CURSOR_DIR`), never in
 *     the repository or the monitored directory;
 *   - bash 3.2-compatible on both Windows (Git Bash/MSYS) and macOS.
 */
object ProbeTemplates:

  private val logger = NebflowLogger.forName("stand.eventtask.probe-templates")

  val DefaultTimeoutSecs: Long = 60L
  val MinTimeoutSecs: Long = 1L
  val MaxTimeoutSecs: Long = 600L

  val catalog: List[ProbeTemplateInfo] = List(
    ProbeTemplateInfo(
      "branch-contains",
      "分支已包含某提交",
      "branch-contains <repo> <branch> <commit>"
    ),
    ProbeTemplateInfo(
      "worktree-clean",
      "工作树干净（无未提交变更）",
      "worktree-clean <repo>"
    ),
    ProbeTemplateInfo(
      "task-status",
      "任务到达某状态或阶段（只读任务台账；台账损坏 fail-closed）",
      "task-status <taskId> <status=VALUE|phase=VALUE|change>"
    ),
    ProbeTemplateInfo(
      "port-listening",
      "端口在监听",
      "port-listening <host> <port>"
    ),
    ProbeTemplateInfo(
      "http-health",
      "HTTP 健康接口（状态码 + 可选 JSON 字段 / 文本包含）",
      "http-health <url> [--expect-status 200|2xx] [--field key=value] [--contains text]"
    ),
    ProbeTemplateInfo(
      "process-alive",
      "进程存活（按 PID 或进程名）",
      "process-alive <pid> | process-alive --name <pattern>"
    ),
    ProbeTemplateInfo(
      "log-pattern-count",
      "日志里某模式的新增条数（带游标，处理轮转）",
      "log-pattern-count <logfile> <pattern> [--min N] [--cursor KEY]"
    ),
    ProbeTemplateInfo(
      "file-present",
      "文件出现或变更（--changed 走游标）",
      "file-present <path> [--changed]"
    )
  )

  def find(name: String): Option[ProbeTemplateInfo] = catalog.find(_.name == name)

  /** Tokenize a condition argument string (single/double quotes + backslash escapes). */
  def tokenize(raw: String): List[String] =
    val out = scala.collection.mutable.ListBuffer.empty[String]
    val cur = new StringBuilder
    var quote: Char = 0
    var escaping = false
    var hasToken = false
    var i = 0
    while i < raw.length do
      val ch = raw.charAt(i)
      if escaping then
        cur.append(ch); escaping = false; hasToken = true
      else if quote != 0 then
        if ch == quote then quote = 0
        else if ch == '\\' && quote == '"' then escaping = true
        else cur.append(ch)
        hasToken = true
      else
        ch match
          case '\'' | '"' => quote = ch; hasToken = true
          case '\\' => escaping = true; hasToken = true
          case c if c.isWhitespace =>
            if hasToken then
              out += cur.toString; cur.clear(); hasToken = false
          case c =>
            cur.append(c); hasToken = true
      i += 1
    if hasToken then out += cur.toString
    out.toList

  /**
   * Extract `--timeout <secs>` / `--timeout=<secs>` from template args (engine-enforced
   * process timeout), returning (timeoutSecs, remainingArgs).
   */
  def parseRunArgs(args: List[String]): Either[String, (Long, List[String])] =
    var timeout = DefaultTimeoutSecs
    val rest = scala.collection.mutable.ListBuffer.empty[String]
    var i = 0
    var error: Option[String] = None
    while i < args.length && error.isEmpty do
      val a = args(i)
      if a == "--timeout" then
        if i + 1 >= args.length then error = Some("--timeout requires a value in seconds")
        else
          parseTimeout(args(i + 1)) match
            case Some(t) => timeout = t; i += 2
            case None => error = Some(s"invalid --timeout value: ${args(i + 1)} (expected 1..$MaxTimeoutSecs)")
      else if a.startsWith("--timeout=") then
        parseTimeout(a.stripPrefix("--timeout=")) match
          case Some(t) => timeout = t; i += 1
          case None =>
            error = Some(s"invalid --timeout value: ${a.stripPrefix("--timeout=")} (expected 1..$MaxTimeoutSecs)")
      else
        rest += a; i += 1
    error.toLeft((timeout, rest.toList))

  private def parseTimeout(raw: String): Option[Long] =
    raw.trim.toLongOption.filter(t => t >= MinTimeoutSecs && t <= MaxTimeoutSecs)

  /** Environment passed to every template: data root + the bot scheduling cursor dir. */
  def defaultEnv(dataRoot: os.Path): Map[String, String] =
    Map(
      "STAND_DATA_ROOT" -> forwardSlashes(dataRoot.toString),
      "STAND_PROBE_CURSOR_DIR" -> forwardSlashes((dataRoot / "event-tasks" / "probe-cursors").toString)
    )

  private def forwardSlashes(s: String): String = s.replace('\\', '/')

  private def scriptBytes(name: String): Option[Array[Byte]] =
    val res = s"probes/$name.sh"
    val fromClasspath =
      Option(getClass.getClassLoader.getResourceAsStream(res)).map { is =>
        try is.readAllBytes()
        finally is.close()
      }
    fromClasspath.orElse {
      val candidates = List(
        sys.env.get("STAND_PROBES_DIR").map(d => os.Path(d) / s"$name.sh"),
        Some(os.pwd / "src" / "main" / "resources" / "probes" / s"$name.sh")
      ).flatten
      candidates.find(os.isFile).map(p => os.read.bytes(p))
    }

  /** Materialize the template script into `dir` (single source stays the packaged resource). */
  def materialize(name: String, dir: os.Path): IO[Either[String, os.Path]] = IO.blocking {
    if find(name).isEmpty then Left(s"unknown probe template: $name (run `stand probe list`)")
    else
      scriptBytes(name) match
        case None => Left(s"probe template resource missing: probes/$name.sh")
        case Some(bytes) =>
          try
            os.makeDir.all(dir)
            val target = dir / s"$name.sh"
            val same = os.isFile(target) && {
              val existing = os.read.bytes(target)
              java.util.Arrays.equals(existing, bytes)
            }
            if !same then
              val tmp = dir / s".$name.sh.tmp-${System.nanoTime()}"
              os.write.over(tmp, bytes)
              os.move(tmp, target, replaceExisting = true, createFolders = true)
            Right(target)
          catch case NonFatal(e) => Left(s"cannot materialize probe template $name: ${e.getMessage}")
  }

  /** Run one template script; Left = template lookup / launch failure. */
  def run(
    name: String,
    args: List[String],
    timeoutSecs: Long,
    scriptsDir: os.Path,
    env: Map[String, String],
    resolveLaunch: String => Either[String, ShellSession.ShellLaunch] = ShellSession.shellLaunch
  ): IO[Either[String, ProbeTemplateResult]] =
    materialize(name, scriptsDir).flatMap {
      case Left(err) => IO.pure(Left(err))
      case Right(scriptPath) =>
        val invocation =
          (List("bash", forwardSlashes(scriptPath.toString)) ++ args).map(shellQuote).mkString(" ")
        resolveLaunch(invocation) match
          case Left(err) => IO.pure(Left(err))
          case Right(launch) =>
            IO.blocking(runProcess(name, args, invocation, launch, env, timeoutSecs))
              .handleErrorWith { e =>
                val msg = Option(e.getMessage).filter(_.trim.nonEmpty).getOrElse(e.getClass.getSimpleName)
                logger.warn(s"probe template $name launch error: $msg")
                IO.pure(Left(s"probe template $name launch error: $msg"))
              }
    }

  private def shellQuote(s: String): String =
    "'" + s.replace("'", "'\\''") + "'"

  private def runProcess(
    name: String,
    args: List[String],
    command: String,
    launch: ShellSession.ShellLaunch,
    env: Map[String, String],
    timeoutSecs: Long
  ): Either[String, ProbeTemplateResult] =
    val startedAt = System.nanoTime()
    var p: Process = null
    try
      val pb = new ProcessBuilder((launch.executable :: launch.args)*)
      (launch.env ++ env).foreach { case (k, v) => pb.environment().put(k, v) }
      if launch.feedStdin then pb.redirectInput(ProcessBuilder.Redirect.PIPE)
      p = pb.start()
      if launch.feedStdin then
        val osIn = p.getOutputStream
        try osIn.write(command.getBytes(StandardCharsets.UTF_8))
        finally osIn.close()
      val stdoutRef = new AtomicReference[String]("")
      val stderrRef = new AtomicReference[String]("")
      val outThread = new Thread(
        new Runnable:
          def run(): Unit =
            try stdoutRef.set(new String(p.getInputStream.readAllBytes(), StandardCharsets.UTF_8))
            catch case _: java.io.IOException => ()
      )
      val errThread = new Thread(
        new Runnable:
          def run(): Unit =
            try stderrRef.set(new String(p.getErrorStream.readAllBytes(), StandardCharsets.UTF_8))
            catch case _: java.io.IOException => ()
      )
      outThread.setDaemon(true); outThread.setName(s"probe-$name-stdout")
      errThread.setDaemon(true); errThread.setName(s"probe-$name-stderr")
      outThread.start(); errThread.start()
      val finished = p.waitFor(timeoutSecs, TimeUnit.SECONDS)
      val timedOut = !finished
      if timedOut then p.destroyForcibly()
      try outThread.join(2000L)
      catch case _: InterruptedException => Thread.currentThread().interrupt()
      try errThread.join(2000L)
      catch case _: InterruptedException => Thread.currentThread().interrupt()
      val code = if timedOut then -1 else p.exitValue()
      val elapsed = (System.nanoTime() - startedAt) / 1_000_000L
      Right(
        ProbeTemplateResult(
          template = name,
          args = args,
          exitCode = code,
          stdout = stdoutRef.get(),
          stderr = stderrRef.get(),
          timedOut = timedOut,
          elapsedMs = elapsed
        )
      )
    catch
      case NonFatal(e) =>
        if p != null then p.destroyForcibly()
        Left(s"probe template $name start failed: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}")

end ProbeTemplates
