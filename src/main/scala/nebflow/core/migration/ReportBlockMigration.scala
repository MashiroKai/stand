package nebflow.core.migration

import io.circe.Json
import nebflow.shared.{JsonArrayStream, NebflowLogger, PathUtil}

/**
 * `<report>` 块一次性迁移（retire-report-block PR B；design §7，作者裁定 2026-12-14 21:24 ⑥）。
 *
 * 报告块机制退役后，**运行期一行剥标记的代码都没有**（PR B 删了 `OutputBlock`、
 * `outputTag.js`、`utils.js` 的报告面）。历史转录里还留着旧的 `<report>…</report>`
 * 标记 ⇒ 若不管，用户打开旧会话会看到裸标签。本迁移**启动时跑一次**（每个数据根
 * 一次，幂等）：把落盘历史里 assistant 正文的标记摘掉。
 *
 * 口径（design §7 逐条）：
 *   1. 标记文件 `dataRoot/.migrations/report-block-retired.json`（version / timestamp /
 *      每源计数）。存在 ⇒ 什么都不做（幂等，二跑零写盘）。
 *   2. 源：引擎转录库（`sessions/<sid>.json` 里 `role == assistant` 的正文——纯文本
 *      `content` 串，或 `blocks` 数组里的 `text` 块）+ UI 历史（`sessions/<sid>.ui.json` 里
 *      `type == "ai"` 行的 `text`）。**已投递的台账 / 邮件 / 出件载荷不重写**（它们是
 *      历史记录，不是回放源）。`tool_use` 输入（任务书、Finish summary 等）不是显示面
 *      ——不碰。
 *   3. 摘除是**围栏感知**的：``` 围栏内、`>` 引用行、行内代码跨度里的字面量是正文，
 *      原样保留（掩码逻辑只活在本迁移里——旧 `OutputBlock.maskFences` 的原样搬运）。
 *   4. 写前：先干跑一遍并逐文件记日志（dry-run counts）；每个被碰的文件先复制到
 *      `dataRoot/.migrations/report-block-retired/backup/`；写是原子的（临时文件 + 重命名）。
 *   5. 迁移后重建召回索引（`RecallEngine.update(..., rebuild = true)`，即
 *      `stand recall --rebuild` 语义）——索引重建只在既有 memory-db 存在时做。
 *      2026-12-16 启动 OOM 批：重建移到 gateway listening 之后由 GatewayMain 后台触发
 *      （见 `reportBlockRecallRebuild`）——它本身要读全部索引内会话，不能挡在监听之前。
 *
 * 内存纪律（2026-12-16 启动 OOM 根因修复）：两个源都按**单行消息流式**处理
 * （[[JsonArrayStream]]）：先用字节级扫描跳过不含 `report>` 的文件，再逐元素解析 +
 * 改写，绝不把整份会话 JSON 读进内存，也不把多文件的改写串攒在列表里。峰值只与
 * 最大单行有关（实测最大会话 284MB / 单行 8.5MB）。
 *
 * 失败策略：不阻断启动（与 `SoulMigration` / `RetiredSidecarModelMigration` 同款纪律）；
 * 任何一源写失败 ⇒ 不写标记（下次启动重跑，幂等安全）。
 */
object ReportBlockMigration:

  private val logger = NebflowLogger.forName("nebflow.report.migration")

  val Version = 1
  val MarkerFile = "report-block-retired.json"
  val BackupDir = "report-block-retired"

  private val MaskChar = '\u0000'
  private val TagRe = "</?report>".r
  // 只筛 `report`（不含 `>`）：`>` 或 `<` 被 JSON unicode 转义（如 `\u003e`）时原文仍含
  // `report`，而 `</?report>` 的两种写法都必然含它——预筛不会漏掉旧实现能命中的文件。
  private val TagNeedle = "report".getBytes(java.nio.charset.StandardCharsets.US_ASCII)

  /** Migration result (read by boot log + spec assertions). */
  enum Outcome:
    /** Marker present ⇒ nothing ran, zero writes. */
    case AlreadyMigrated

    /** Ran; `filesTouched` files rewritten, `hits` marker pairs/lone tags removed. */
    case Done(filesTouched: Int, hits: Int)

    /** No marker and nothing to strip ⇒ zero writes (marker NOT written: a later run may find data). */
    case NothingToDo

    /** Backup or write failed ⇒ no marker written; next boot retries. */
    case Failed(reason: String)

  end Outcome

  /** Boot face: reads [[PathUtil.dataRoot]]; never throws. */
  def runAtBoot(): Outcome =
    try
      val out = run(PathUtil.dataRoot)
      out match
        case Outcome.Done(f, h) => logger.infoSync(s"report-block migration done: files=$f hits=$h")
        case Outcome.AlreadyMigrated => logger.infoSync("report-block migration: marker present — skipped")
        case Outcome.NothingToDo => logger.infoSync("report-block migration: no markers found — nothing written")
        case Outcome.Failed(r) => logger.warnSync(s"report-block migration failed: $r")
      out
    catch
      case e: Exception =>
        logger.warnSync(s"report-block migration failed: ${e.getMessage}")
        Outcome.Failed(String.valueOf(e.getMessage))

  private def markerPath(dataRoot: os.Path): os.Path = dataRoot / ".migrations" / MarkerFile
  private def backupRoot(dataRoot: os.Path): os.Path = dataRoot / ".migrations" / BackupDir / "backup"

  /** Sources: engine transcripts + UI histories (see the object doc, item 2). */
  private def sources(dataRoot: os.Path): (List[os.Path], List[os.Path]) =
    val dir = dataRoot / "sessions"
    if !os.exists(dir) then (Nil, Nil)
    else
      val all = os.list(dir).filter(os.isFile).toList
      val ui = all.filter(p => p.last.endsWith(".ui.json"))
      val transcripts = all.filter { p =>
        val n = p.last
        n.endsWith(".json") && !n.endsWith(".ui.json") && !n.endsWith(".meta.json") && n != "_index.json"
      }
      (transcripts.sorted, ui.sorted)

  /** Run over a data root. Idempotent; a second call returns AlreadyMigrated with zero writes. */
  def run(dataRoot: os.Path): Outcome =
    if os.exists(markerPath(dataRoot)) then Outcome.AlreadyMigrated
    else
      try
        val (transcripts, uis) = sources(dataRoot)
        // 预筛：不含 `report>` 字节的文件不可能命中任何 `</?report>` 标记，整份跳过。
        val tCandidates = transcripts.filter(p => JsonArrayStream.containsBytes(p, TagNeedle))
        val uCandidates = uis.filter(p => JsonArrayStream.containsBytes(p, TagNeedle))
        logger.infoSync(
          s"report-block migration: scan ${transcripts.size} transcript(s) + ${uis.size} ui history file(s); " +
            s"raw candidates ${tCandidates.size} + ${uCandidates.size}"
        )
        // 1. dry-run pass: compute every transformation first, log per-file counts.
        //    流式计数：不保留任何改写后的文本，内存只与单行大小有关。
        def dryRun(p: os.Path, isUi: Boolean): Int =
          var hits = 0
          val ok = JsonArrayStream.foreach(p) { item =>
            val (_, h) = if isUi then stripUiItem(item) else stripTranscriptItem(item)
            hits += h
          }
          if ok then hits else 0
        def plan(candidates: List[os.Path], isUi: Boolean): List[(os.Path, Boolean, Int)] =
          candidates.flatMap { p =>
            val hits = dryRun(p, isUi)
            if hits > 0 then
              logger.infoSync(s"report-block dry-run ${p.last}: hits=$hits")
              Some((p, isUi, hits))
            else None
          }
        val plans = plan(tCandidates, isUi = false) ++ plan(uCandidates, isUi = true)
        if plans.isEmpty then Outcome.NothingToDo
        else
          val backup = backupRoot(dataRoot)
          os.makeDir.all(backup)
          var touched = 0
          var totalHits = 0
          var touchedTranscripts = 0
          var touchedUis = 0
          plans.foreach { case (file, isUi, _) =>
            val hits = applyStreaming(file, isUi, backup)
            if hits > 0 then
              touched += 1
              totalHits += hits
              if isUi then touchedUis += 1 else touchedTranscripts += 1
          }
          if touched == 0 then Outcome.NothingToDo
          else
            val marker =
              s"""{"version":$Version,"timestamp":${System
                  .currentTimeMillis()},"files":$touched,"hits":$totalHits,"sources":{"transcripts":$touchedTranscripts,"ui":$touchedUis}}"""
            val mp = markerPath(dataRoot)
            os.makeDir.all(mp / os.up)
            val mtmp = os.Path(mp.toString + ".tmp")
            os.write.over(mtmp, marker, createFolders = true)
            os.move(mtmp, mp, replaceExisting = true)
            Outcome.Done(touched, totalHits)
      catch
        case e: Exception =>
          logger.warnSync(s"report-block migration aborted: ${e.getMessage}")
          Outcome.Failed(String.valueOf(e.getMessage))

  end run

  /**
   * 流式改写单个文件：读端按数组元素逐行解析，写端逐行落到临时文件；完整走完且
   * `hits > 0` 才备份原文件并原子替换。语法错误 / 非数组 / 零命中 ⇒ 删临时文件，原
   * 文件零改动（等价于旧 `parse(...).getOrElse(Json.Null)` 的 0 命中语义）。
   */
  private def applyStreaming(file: os.Path, isUi: Boolean, backup: os.Path): Int =
    val tmp = os.Path(file.toString + ".tmp-migration")
    var writer: java.io.BufferedWriter = null
    var committed = false
    try
      writer = new java.io.BufferedWriter(
        new java.io.OutputStreamWriter(
          java.nio.file.Files.newOutputStream(
            tmp.toNIO,
            java.nio.file.StandardOpenOption.CREATE,
            java.nio.file.StandardOpenOption.TRUNCATE_EXISTING,
            java.nio.file.StandardOpenOption.WRITE
          ),
          java.nio.charset.StandardCharsets.UTF_8
        ),
        64 * 1024
      )
      var hits = 0
      var first = true
      writer.write('['.toInt)
      val ok = JsonArrayStream.foreach(file) { item =>
        val (newItem, h) = if isUi then stripUiItem(item) else stripTranscriptItem(item)
        hits += h
        if !first then writer.write(','.toInt)
        first = false
        writer.write(newItem.noSpaces)
      }
      if !ok then
        writer.close()
        writer = null
        java.nio.file.Files.deleteIfExists(tmp.toNIO)
        0
      else
        writer.write(']'.toInt)
        writer.close()
        writer = null
        if hits == 0 then
          java.nio.file.Files.deleteIfExists(tmp.toNIO)
          0
        else
          val dest = backup / file.last
          os.makeDir.all(dest / os.up)
          os.copy.over(file, dest, replaceExisting = true)
          os.move(tmp, file, replaceExisting = true)
          committed = true
          hits
    finally
      if writer != null then
        try writer.close()
        catch case _: Throwable => ()
      if !committed then
        try java.nio.file.Files.deleteIfExists(tmp.toNIO)
        catch case _: Throwable => ()

  // ── fence-aware strip ─────────────────────────────────────────────────

  /**
   * Marker-free copy of `text` + removed-tag count. A literal marker inside a
   * ``` fence, a `>` blockquote line or an inline code span is CONTENT and stays
   * verbatim (the mask is length-preserving so offsets index the original).
   * Balance is NOT required: a legacy half-block (`<report>未完`) goes out
   * marker-free too.
   */
  private[migration] def stripReportTags(text: String): (String, Int) =
    if text == null || !text.contains("report>") then (text, 0)
    else
      val masked = maskFences(text)
      val tags = TagRe.findAllMatchIn(masked).toList
      if tags.isEmpty then (text, 0)
      else
        val sb = new StringBuilder(text.length)
        var last = 0
        for m <- tags do
          sb.append(text.substring(last, m.start))
          last = m.end
        sb.append(text.substring(last))
        (sb.toString, tags.size)

  /** Same-length copy of `text` with fenced/blockquote/inline-code regions masked. */
  private def maskFences(text: String): String =
    val sb = new StringBuilder(text.length)
    var fence = 0
    val lines = text.split("\n", -1)
    for (line, index) <- lines.zipWithIndex do
      val t = line.trim
      val ticks = t.takeWhile(_ == '`').length
      if fence > 0 then
        appendMask(sb, line)
        if ticks >= fence && t.drop(ticks).trim.isEmpty then fence = 0
      else if t.startsWith(">") then appendMask(sb, line)
      else if ticks >= 3 then
        appendMask(sb, line)
        fence = ticks
      else
        var i = 0
        while i < line.length do
          if line(i) == '`' then
            val start = i
            while i < line.length && line(i) == '`' do i += 1
            val delimiter = line.substring(start, i)
            val end = line.indexOf(delimiter, i)
            if end >= 0 then
              appendMask(sb, line.substring(start, end + delimiter.length))
              i = end + delimiter.length
            else sb.append(delimiter)
          else
            sb.append(line(i))
            i += 1
      end if
      if index < lines.length - 1 then sb.append('\n')
    end for
    sb.toString

  private def appendMask(sb: StringBuilder, line: String): Unit =
    var j = 0
    while j < line.length do
      sb.append(MaskChar)
      j += 1

  // ── JSON passes ───────────────────────────────────────────────────────

  private def stripTranscriptItem(item: Json): (Json, Int) =
    val isAssistant = item.hcursor.downField("role").as[String].toOption.contains("assistant")
    if !isAssistant then (item, 0)
    else
      val content = item.hcursor.downField("content")
      content.focus match
        case Some(Json.Null) | None => (item, 0)
        case Some(c) if c.isString =>
          val (s, h) = stripReportTags(c.asString.getOrElse(""))
          if h == 0 then (item, 0) else (item.mapObject(_.add("content", Json.fromString(s))), h)
        case Some(c) if c.isArray =>
          var blockHits = 0
          val blocks = c.asArray.get.map { b =>
            val isText = b.hcursor.downField("type").as[String].toOption.contains("text")
            if !isText then b
            else
              b.hcursor.downField("text").as[String].toOption match
                case None => b
                case Some(t) =>
                  val (s, h0) = stripReportTags(t)
                  blockHits += h0
                  if h0 == 0 then b else b.mapObject(_.add("text", Json.fromString(s)))
          }
          if blockHits == 0 then (item, 0)
          else (item.mapObject(_.add("content", Json.fromValues(blocks))), blockHits)
        case Some(_) => (item, 0)

  private def stripUiItem(item: Json): (Json, Int) =
    val isAi = item.hcursor.downField("type").as[String].toOption.contains("ai")
    if !isAi then (item, 0)
    else
      item.hcursor.downField("text").as[String].toOption match
        case None => (item, 0)
        case Some(t) =>
          val (s, h) = stripReportTags(t)
          if h == 0 then (item, 0) else (item.mapObject(_.add("text", Json.fromString(s))), h)

  /** Strip assistant text in an engine transcript (JSON array of Message). */
  private[migration] def stripInTranscript(json: Json): (Json, Int) =
    json.asArray match
      case None => (json, 0)
      case Some(items) =>
        var hits = 0
        val out = items.map { item =>
          val (newItem, h) = stripTranscriptItem(item)
          hits += h
          newItem
        }
        if hits == 0 then (json, 0) else (Json.fromValues(out), hits)

  /** Strip `text` of every `ai` row in a UI history (JSON array of UiMessage). */
  private[migration] def stripInUi(json: Json): (Json, Int) =
    json.asArray match
      case None => (json, 0)
      case Some(items) =>
        var hits = 0
        val out = items.map { item =>
          val (newItem, h) = stripUiItem(item)
          hits += h
          newItem
        }
        if hits == 0 then (json, 0) else (Json.fromValues(out), hits)

end ReportBlockMigration
