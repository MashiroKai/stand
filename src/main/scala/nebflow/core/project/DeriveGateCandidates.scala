package nebflow.core.project

import io.circe.Json
import io.circe.parser.decode

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}

import scala.collection.mutable.ListBuffer
import scala.util.Try

/**
 * 约定名门禁推导（台账 #5608 定稿 §3.2，2026-12-20）：仓里没登记门禁时，从
 * package.json scripts / Makefile / CI 配置 / sbt / README·CONTRIBUTING 声明按
 * 约定名规则推导三档候选命令。
 *
 *  - 推导只产建议：未实测只登记 `derived-unverified`，不参与自动合入；
 *    实测跑绿（隔离 HEAD 工作树）后登记 `derived-verified`，执行链才按档消费。
 *  - 全部只读、fail-soft（缺文件 / 坏格式一律缺档，不抛错不猜）；缺档如实 None。
 *  - 确定性规则（同仓同况必出同候选），不引入模型。
 */
object DeriveGateCandidates:

  final case class TierCandidate(tier: String, label: String, command: Option[String]):
    def present: Boolean = command.exists(_.trim.nonEmpty)

  private val FmtWordRegex = """(?i)(lint|fmt|format|typecheck|type-check)""".r
  private val TestCmdRegex =
    """(?i)^\s*(npm (?:run )?test\b|npm test\b|yarn test\b|pnpm test\b|cargo test\b|sbt\s+(?:\S+\s+)*test|pytest\b|go test\b|make test\b|node --test\b|python3? -m pytest\b)""".r
  private val FullWordRegex = """(?i)\b(full|全量)\b""".r
  private val Fence = """(?s)```[^\n]*\n(.*?)```""".r
  private val InlineCode = """`([^`\n]+)`""".r

  /** 档位标签（面板与理由行共用）。 */
  def labelOf(tierId: String): String =
    GateTiering.Tier.fromId(tierId).map(_.label).getOrElse(tierId)

  /** 三档候选（每档至多一条，按来源优先序取第一）；present=false = 未识别出，如实缺档。 */
  def deriveCandidates(root: Path): Map[String, TierCandidate] =
    val pkg = packageScripts(root)
    val mk = makefileTargets(root)
    val md = markdownLines(root)
    val hasSbt = Files.isRegularFile(root.resolve("build.sbt"))
    val ciCmds = workflowRunCommands(root)

    def firstOf(cands: List[Option[String]]): Option[String] =
      cands.flatten.map(_.trim).filter(_.nonEmpty).headOption

    val fast = firstOf(List(pkg("fast"), mk("fast"), markdownMatch(md, fastLine)))
    val standard = firstOf(List(pkg("standard"), mk("standard"), markdownMatch(md, stdLine)))
    val full = firstOf(List(ciCmds, markdownMatch(md, fullLine), mk("full"), pkg("full")))
      .orElse(if hasSbt then Some("sbt test") else None)
    Map(
      "fast" -> TierCandidate("fast", labelOf("fast"), fast),
      "standard" -> TierCandidate("standard", labelOf("standard"), standard),
      "full" -> TierCandidate("full", labelOf("full"), full)
    )

  /** 执行链按档取命令（resolveGateCommand 消费）；缺档 = None → 回落默认脚本。 */
  def deriveTierCommand(root: Path, tier: GateTiering.Tier): Option[String] =
    deriveCandidates(root).get(tier.id).flatMap(_.command)

  // ── 来源一：package.json scripts ────────────────────────────────────────

  private def packageScripts(root: Path): Map[String, Option[String]] =
    val cmd = readText(root.resolve("package.json")).flatMap { raw =>
      decode[Json](raw).toOption.flatMap(_.hcursor.downField("scripts").focus.flatMap(_.asObject))
    }
    def script(pred: String => Boolean): Option[String] =
      cmd.flatMap { obj =>
        obj.keys.toList.filter(k => !k.startsWith("_") && pred(k.trim.toLowerCase)).sortBy(_.length).headOption
      }.map(k => s"npm run $k")
    Map(
      "fast" -> script(k => k.startsWith("lint") || k == "fmt" || k == "format" || k.startsWith("typecheck") || k == "type-check" || k == "check:static"),
      "standard" -> script(k => k == "test" || k.startsWith("test:")),
      "full" -> script(k => k == "build" || k == "verify")
    )

  // ── 来源二：Makefile 目标 ───────────────────────────────────────────────

  private def makefileTargets(root: Path): Map[String, Option[String]] =
    val file = List("Makefile", "makefile", "GNUmakefile").map(root.resolve).find(p => Files.isRegularFile(p))
    val names = file.flatMap(readText).toList.flatMap { raw =>
      val buf = ListBuffer[String]()
      for line <- raw.linesIterator do
        if line.nonEmpty && !line.head.isWhitespace && !line.startsWith("#") && !line.startsWith(".") then
          val colon = line.indexOf(':')
          if colon > 0 then
            val next = if colon + 1 < line.length then line.charAt(colon + 1) else ' '
            if next != '=' && next != ':' then
              for token <- line.substring(0, colon).trim.split("\\s+") do
                if token.matches("[A-Za-z0-9][A-Za-z0-9_.-]*") && !buf.contains(token) then buf += token
      buf.toList
    }
    def target(pred: String => Boolean): Option[String] = names.filter(pred).headOption.map(t => s"make $t")
    Map(
      "fast" -> target(t => t == "lint" || t == "fmt" || t == "format" || t == "typecheck"),
      "standard" -> target(t => t == "test" || t == "check"),
      "full" -> target(t => t == "build" || t == "all")
    )

  // ── 来源三：CI 配置（.github/workflows run: 行）─────────────────────────

  private def workflowRunCommands(root: Path): Option[String] =
    val dir = root.resolve(".github/workflows")
    if !Files.isDirectory(dir) then None
    else
      val files: List[Path] = Try {
        val stream = Files.list(dir)
        try
          val it = stream.iterator()
          val out = ListBuffer[Path]()
          while it.hasNext do out += it.next()
          out.toList
        finally stream.close()
      }.toOption.getOrElse(Nil)
      val runLines = files.sortBy(_.getFileName.toString).flatMap(p => readText(p).toList)
        .flatMap(_.linesIterator).map(_.trim).flatMap(stripRun)
      runLines.find(l => TestCmdRegex.findPrefixOf(l).isDefined)

  private def stripRun(line: String): Option[String] =
    val t = line.trim
    if t.startsWith("- run:") then Some(t.stripPrefix("- run:").trim)
    else if t.startsWith("run:") then Some(t.stripPrefix("run:").trim)
    else None

  // ── 来源四：README / CONTRIBUTING / AGENTS 声明（行级上下文）────────────

  private def markdownLines(root: Path): List[String] =
    List("CONTRIBUTING.md", "README.md", "AGENTS.md").flatMap { name =>
      readText(root.resolve(name)).toList.flatMap { raw =>
        val fenced = Fence.findAllMatchIn(raw).flatMap(m => m.group(1).linesIterator.map(_.trim))
        val inline = InlineCode.findAllMatchIn(raw).map(_.group(1).trim)
        (fenced ++ inline).toList
      }
    }.distinct

  private def markdownMatch(lines: List[String], rule: String => Boolean): Option[String] =
    lines.find(rule).map(extractCommand).flatMap(stripComment).filter(_.nonEmpty)

  /** 行级规则：lint/format 类声明 → 快速门。 */
  private def fastLine(line: String): Boolean =
    val l = line.toLowerCase
    !l.contains("test") && FmtWordRegex.findFirstIn(line).isDefined && hasToolPrefix(l)

  /** 行级规则：test 类声明且不提 full → 标准门（full 留给全量门）。 */
  private def stdLine(line: String): Boolean =
    val l = line.toLowerCase
    TestCmdRegex.findPrefixOf(extractCommand(line)).isDefined && FullWordRegex.findFirstIn(line).isEmpty

  /** 行级规则：test 类声明且提 full/全量（如 sbt test # full suite）→ 全量门。 */
  private def fullLine(line: String): Boolean =
    TestCmdRegex.findPrefixOf(extractCommand(line)).isDefined && FullWordRegex.findFirstIn(line).isDefined

  private def hasToolPrefix(l: String): Boolean =
    l.trim.startsWith("npm ") || l.trim.startsWith("pnpm ") || l.trim.startsWith("yarn ") ||
      l.trim.startsWith("make ") || l.trim.startsWith("cargo ") || l.trim.startsWith("sbt ") ||
      l.trim.startsWith("./gradlew") || l.trim.startsWith("mvn ")

  private def extractCommand(line: String): String =
    val t = line.trim
    if t.startsWith("$ ") then t.drop(2).trim else t

  private def stripComment(cmd: String): Option[String] =
    val s = cmd.trim
    if s.isEmpty then None
    else
      // 行尾注释（# 后带空格，避免误伤 npm run check:static 里的无空格 #——shell 传参不常见）
      val idx = s.indexOf(" #")
      val body = (if idx > 0 then s.substring(0, idx) else s).trim
      if body.isEmpty then None else Some(body)

  private def readText(path: Path): Option[String] =
    Try(if Files.isRegularFile(path) then Some(Files.readString(path, StandardCharsets.UTF_8)) else None)
      .toOption.flatten
end DeriveGateCandidates
