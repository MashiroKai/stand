package nebflow.core.project

import io.circe.Json
import io.circe.parser.decode
import nebflow.core.GitWorktrees

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}

import scala.collection.mutable.ListBuffer
import scala.util.Try

/**
 * 交付配置面板的可选源（交付配置选择令 2026-12-15 · 批二）：本地分支名单 + 门禁候选清单。
 * 全部只读、fail-soft（缺文件 / 坏格式一律空列表，不阻断配置读取）。
 *  - 分支：GitWorktrees.branchTips（本地 refs/heads）；非本机项目为空。
 *  - 门禁 acceptCheck 候选（仓内没有统一登记 → 从既有来源推导，按 source 分组）：
 *    package.json scripts（npm run <name>）、Makefile targets（make <target>）、
 *    scripts/run-checks.mjs 的 CHECKS（按 argv 还原命令）、AGENTS.md / README.md 声明的门禁命令。
 */
object DeliveryConfigHints:

  final case class GateCandidate(source: String, label: String, command: String)

  private val NodeCheck = """nodeCheck\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]""".r
  private val CheckEntry = """(?s)\{\s*name:\s*['"]([^'"]+)['"][^}]*?argv:\s*\[([^\]]*)\]""".r
  private val ArgToken = """'([^']*)'|"([^"]*)"|([A-Za-z_][A-Za-z0-9_.]*)""".r
  private val Fence = """(?s)```[^\n]*\n(.*?)```""".r
  private val InlineCode = """`([^`\n]+)`""".r
  private val GatePrefix =
    """^(?:npm\s+(?:run|test|exec)\b|pnpm\s+|yarn\s+|bun\s+|make\s+|node\s+scripts/|python3?\s+|pytest\b|bash\s+scripts/|\./scripts/|sbt\s+|mvn\s+|gradle\s+|cargo\s+test\b|go\s+test\b)""".r
  private val GateWord = """(?i)(?:test|check|lint|gate|verify)""".r

  /** 本地分支名单；非本机项目 = 空（调用点判据单源 = ProjectStore.isLocalDevice）。 */
  def branchNamesFor(project: ProjectDef, workspace: Path): List[String] =
    if !ProjectStore.isLocalDevice(project) then Nil
    else branchNames(workspace)

  def branchNames(workspace: Path): List[String] =
    Try(GitWorktrees.branchTips(os.Path(workspace))).toOption.flatten.map(_.map(_._1)).getOrElse(Nil)

  /** 门禁候选；非本机项目 = 空。 */
  def gateCandidatesFor(project: ProjectDef, workspace: Path): List[GateCandidate] =
    if !ProjectStore.isLocalDevice(project) then Nil
    else gateCandidates(workspace)

  def gateCandidates(workspace: Path): List[GateCandidate] =
    (packageScripts(workspace) ++ makefileTargets(workspace) ++ runChecks(workspace) ++
      markdownCommands(workspace, "AGENTS.md") ++ markdownCommands(workspace, "README.md"))
      .distinctBy(c => (c.source, c.command))

  private def readText(path: Path): Option[String] =
    Try(if Files.isRegularFile(path) then Some(Files.readString(path, StandardCharsets.UTF_8)) else None)
      .toOption.flatten

  /** package.json 的 scripts → `npm run <name>`。 */
  private def packageScripts(workspace: Path): List[GateCandidate] =
    for
      raw <- readText(workspace.resolve("package.json")).toList
      json <- decode[Json](raw).toOption.toList
      obj <- json.hcursor.downField("scripts").focus.flatMap(_.asObject).toList
      name <- obj.keys.toList
      trimmed = name.trim
      if trimmed.nonEmpty && !trimmed.startsWith("_")
    yield GateCandidate("package.json", trimmed, s"npm run $trimmed")

  /** Makefile 的显式目标 → `make <target>`（跳过变量赋值与点号伪目标）。 */
  private def makefileTargets(workspace: Path): List[GateCandidate] =
    val file = List("Makefile", "makefile", "GNUmakefile").map(workspace.resolve).find(Files.isRegularFile(_))
    file.flatMap(readText).toList.flatMap { raw =>
      val names = ListBuffer[String]()
      for line <- raw.linesIterator do
        if line.nonEmpty && !line.head.isWhitespace && !line.startsWith("#") && !line.startsWith(".") then
          val colon = line.indexOf(':')
          if colon > 0 then
            val next = if colon + 1 < line.length then line.charAt(colon + 1) else ' '
            if next != '=' && next != ':' then
              val head = line.substring(0, colon).trim
              for token <- head.split("\\s+") do
                if token.matches("[A-Za-z0-9][A-Za-z0-9_.-]*") && !names.contains(token) then names += token
      names.toList.map(t => GateCandidate("Makefile", t, s"make $t"))
    }

  private def shellToken(token: String): String =
    if token.matches("[A-Za-z0-9_./:@%+=-]+") then token
    else "'" + token.replace("'", "'\\''") + "'"

  /** 还原 argv 字面量（process.execPath→node / PYTHON→python3）；动态片段跳过。 */
  private def parseArgv(raw: String): Option[String] =
    if raw.contains("...") || raw.contains("${") then None
    else
      val tokens = ListBuffer[String]()
      var ok = true
      for m <- ArgToken.findAllMatchIn(raw) if ok do
        val quoted = Option(m.group(1)).orElse(Option(m.group(2)))
        quoted match
          case Some(v) => tokens += v
          case None =>
            m.group(3) match
              case "process.execPath" => tokens += "node"
              case "PYTHON" => tokens += "python3"
              case _ => ok = false
      if ok && tokens.nonEmpty then Some(tokens.map(shellToken).mkString(" ")) else None

  /** scripts/run-checks.mjs 的 CHECKS → 每条 check 的实际命令（静态解析，零执行）。 */
  private def runChecks(workspace: Path): List[GateCandidate] =
    readText(workspace.resolve("scripts/run-checks.mjs")).toList.flatMap { raw =>
      val nodeMatches = NodeCheck.findAllMatchIn(raw).map { m =>
        (m.start, GateCandidate("run-checks.mjs", m.group(1), s"node scripts/${m.group(2)}.mjs"))
      }.toList
      val entryMatches = CheckEntry.findAllMatchIn(raw).flatMap { m =>
        parseArgv(m.group(2)).map { cmd =>
          (m.start, GateCandidate("run-checks.mjs", m.group(1), cmd))
        }
      }.toList
      (nodeMatches ++ entryMatches).sortBy(_._1).map(_._2).distinctBy(c => (c.label, c.command))
    }

  /** AGENTS.md / README.md 的代码块与行内代码里声明的门禁命令。 */
  private def markdownCommands(workspace: Path, fileName: String): List[GateCandidate] =
    readText(workspace.resolve(fileName)).toList.flatMap { raw =>
      val fenced = Fence.findAllMatchIn(raw).flatMap(m => m.group(1).linesIterator).map(_.trim)
      val inlineCmds = InlineCode.findAllMatchIn(raw).map(_.group(1).trim)
      (inlineCmds ++ fenced).map(normalizeCommand).filter(isGateCommand).toList.distinct
        .map(c => GateCandidate(fileName, c, c))
    }

  private def normalizeCommand(s: String): String =
    val t = s.trim
    if t.startsWith("$ ") then t.drop(2).trim else t

  private def isGateCommand(s: String): Boolean =
    s.nonEmpty && s.length <= 200 && !s.contains('\n') &&
      GatePrefix.findPrefixOf(s).isDefined && GateWord.findFirstIn(s).isDefined
