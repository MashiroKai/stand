package nebflow.cli

import cats.effect.{ExitCode, IO}
import cats.syntax.all.*
import nebflow.core.eventtask.ProbeTemplates
import nebflow.shared.PathUtil

/** `stand probe` — 探针模板库统一入口（list / show / run / guide；台账 #5527）。
  *
  * 纯本机命令：脚本来自打包资源 `probes/<name>.sh`，参数与引擎侧 `probe:` 条件共用
  * [[ProbeTemplates]]（同一份 tokenizer / --timeout / 环境变量），退出码透传 0/1/2。
  */
object ProbeCommand extends RawCliCommand:
  def name = "probe"
  def description = "探针模板库（事件触发条件用）：list / show / run / guide"
  def examples: List[String] = List(
    "stand probe list",
    "stand probe show http-health",
    "stand probe run file-present /tmp/done",
    "stand probe run port-listening 127.0.0.1 8080 --timeout 10",
    "stand probe guide"
  )

  private final class SimpleSub(val name: String, val description: String) extends CliSubcommand:
    val params: List[CliParam] = Nil
    def run(ctx: CliContext): IO[CliResult] = IO.pure(CliResult.Error(s"use `stand probe $name`", 1))

  def subcommands: List[CliSubcommand] =
    List(
      SimpleSub("list", "列出全部探针模板"),
      SimpleSub("show", "查看模板用法与契约"),
      SimpleSub("run", "执行探针模板（透传退出码 0/1/2）"),
      SimpleSub("guide", "打印 Bot 用法指引")
    )

  private val ContractLines: List[String] = List(
    "Contract:",
    "  exit 0 = condition true; 1 = false; 2 = template/argument/environment error (only 0 counts as true).",
    "  stdout last line = human-readable reason; diagnostics on stderr.",
    s"  timeout default ${ProbeTemplates.DefaultTimeoutSecs}s, configurable via --timeout <secs> (${ProbeTemplates.MinTimeoutSecs}..${ProbeTemplates.MaxTimeoutSecs}); timeout = unmet + visible audit.",
    "  cursor files live in <dataRoot>/event-tasks/probe-cursors/ (STAND_PROBE_CURSOR_DIR)."
  )

  private val Usage: String =
    """Usage:
      |  stand probe list
      |  stand probe show <template>
      |  stand probe run <template> [args...] [--timeout <secs>] [--data-root <path>] [--cursor-dir <path>]
      |  stand probe guide
      |""".stripMargin

  def runRaw(args: List[String]): IO[ExitCode] =
    args match
      case Nil => printUsage.as(ExitCode.Error)
      case "--help" :: _ | "-h" :: _ => printUsage.as(ExitCode.Success)
      case "list" :: _ => list()
      case "show" :: rest =>
        rest.filterNot(a => a.startsWith("-")) match
          case name :: _ => show(name)
          case Nil => IO.println(Usage).as(ExitCode.Error)
      case "guide" :: _ => guide()
      case "run" :: rest => run(rest)
      case other :: _ =>
        IO.println(s"Unknown probe subcommand: $other\n$Usage").as(ExitCode.Error)

  private def printUsage: IO[Unit] = IO.println(Usage)

  private def list(): IO[ExitCode] =
    IO.println(
      ProbeTemplates.catalog
        .map(t => s"${t.name.padTo(20, ' ')} ${t.usage}\n${" " * 21}${t.summary}")
        .mkString("\n")
    ).as(ExitCode.Success)

  private def show(templateName: String): IO[ExitCode] =
    ProbeTemplates.find(templateName) match
      case None =>
        IO.println(s"Unknown probe template: $templateName (run `stand probe list`)").as(ExitCode.Error)
      case Some(info) =>
        val lines =
          List(
            s"${info.name} — ${info.summary}",
            s"Usage: probe:${info.name} ${info.usage.stripPrefix(info.name + " ")}"
          ) ++ ContractLines.map("  " + _)
        IO.println(lines.mkString("\n")).as(ExitCode.Success)

  private def guide(): IO[ExitCode] =
    IO.blocking {
      val fromClasspath = Option(getClass.getClassLoader.getResourceAsStream("probes/GUIDE.md")).map { is =>
        try new String(is.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8)
        finally is.close()
      }
      fromClasspath.orElse {
        val candidates = List(
          sys.env.get("STAND_PROBES_DIR").map(d => os.Path(d) / "GUIDE.md"),
          Some(os.pwd / "src" / "main" / "resources" / "probes" / "GUIDE.md")
        ).flatten
        candidates.find(os.isFile).map(p => os.read(p))
      }
    }.flatMap {
      case Some(text) => IO.println(text).as(ExitCode.Success)
      case None => IO.println("GUIDE.md resource missing (probes/GUIDE.md)").as(ExitCode.Error)
    }

  private def run(rawArgs: List[String]): IO[ExitCode] =
    // 拆出 CLI 专属旗标；其余参数（含 --timeout）原样交给模板参数解析器（同一份实现）。
    val dataRootOpt = takeFlagValue(rawArgs, "--data-root")
    val cursorDirOpt = takeFlagValue(rawArgs, "--cursor-dir")
    val rest1 = dataRootOpt.remaining
    val rest2 = cursorDirOpt.remaining
    rest2 match
      case Nil =>
        IO.println(s"probe run requires a template name\n$Usage").as(ExitCode.Error)
      case rawName :: rawTemplateArgs =>
        val templateName = rawName
        val args = rawTemplateArgs
        ProbeTemplates.parseRunArgs(args) match
          case Left(err) =>
            IO.println(s"probe error: $err").as(ExitCode(2))
          case Right((timeoutSecs, templateArgs)) =>
            val dataRoot = dataRootOpt.value.map(os.Path(_)).getOrElse(PathUtil.dataRoot)
            val env = cursorDirOpt.value match
              case Some(dir) =>
                ProbeTemplates.defaultEnv(dataRoot) + ("STAND_PROBE_CURSOR_DIR" -> dir.replace('\\', '/'))
              case None => ProbeTemplates.defaultEnv(dataRoot)
            ProbeTemplates
              .run(
                name = templateName,
                args = templateArgs,
                timeoutSecs = timeoutSecs,
                scriptsDir = dataRoot / "event-tasks" / "probe-scripts",
                env = env
              )
              .flatMap {
                case Left(err) =>
                  IO.println(s"probe error: $err").as(ExitCode(2))
                case Right(res) =>
                  val out = IO.println(res.stdout.stripSuffix("\n")).whenA(res.stdout.nonEmpty)
                  val err = IO.println(res.stderr.stripSuffix("\n")).whenA(res.stderr.nonEmpty)
                  val timedOutMsg =
                    IO.println(s"probe timed out after ${timeoutSecs}s").whenA(res.timedOut)
                  out *> err *> timedOutMsg *> IO.pure(
                    if res.timedOut then ExitCode(2)
                    else ExitCode(res.exitCode)
                  )
              }
    end match
  end run

  private final case class FlagResult(value: Option[String], remaining: List[String])

  private def takeFlagValue(args: List[String], flag: String): FlagResult =
    val out = scala.collection.mutable.ListBuffer.empty[String]
    var value: Option[String] = None
    var i = 0
    while i < args.length do
      val a = args(i)
      if a == flag then
        if i + 1 < args.length then
          value = Some(args(i + 1))
          i += 2
        else i += 1
      else if a.startsWith(flag + "=") then
        value = Some(a.stripPrefix(flag + "="))
        i += 1
      else
        out += a
        i += 1
    FlagResult(value, out.toList)
end ProbeCommand
