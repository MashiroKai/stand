package nebflow.shared

import io.circe.{Json, JsonObject, parser}

/**
 * Catalog v0 `uicard` schema validator and plain-markdown fallback converter.
 *
 * Used by text-only / non-Console channels (Mail, OutboundText for Feishu/Weixin, etc.)
 * to downgrade valid ```` ```uicard ```` blocks into readable Markdown:
 *   - `flow-h` / `flow-v` (<= 15 steps) -> ordered list (7–15 steps auto-render
 *     vertical on web; the text form is this same ordered list at every length)
 *   - `tree` (2 levels)                 -> indented list
 *   - `compare` (<= 4 points/col)       -> two-column table
 *   - `kv`                              -> two-column table
 *   - `chart` (bar/line, <=8 labels, <=3 series) -> category x series table
 *   - Unknown type / parse failure -> original fenced code block preserved verbatim.
 *
 * Degrade ladder (#5672, 2026-12-21; flow left the ladder 2026-12-21 author
 * order; mirrors web/js/uicard.js and PromptSections.uiCardSelectionSection):
 *   - Entry-level noise is tolerated instead of failing the whole card: scalar
 *     entries coerce to the title, untitled entries promote their body to the
 *     title, fully-empty placeholder entries (e.g. `{"t":"","s":"","icon":""}`)
 *     are dropped. chart stays strict (labels/values are position-aligned).
 *   - A shape-valid compare/chart payload slightly over a display cap downgrades
 *     to the same readable Markdown with an explicit degrade-note blockquote
 *     instead of staying a raw code block: compare 5–12 points/col, chart 9–20
 *     labels / 4–6 series. Flow no longer degrades: <=15 steps downgrade to the
 *     plain ordered list (the text form of the auto-vertical card); >15 steps
 *     (or values length mismatch) the original fenced code block is preserved
 *     verbatim.
 */
object UiCardFallback:

  // Flow card cap: web renders 7–15 steps as the auto-vertical card; the text
  // form is the same ordered list at every length. >15 steps → code block.
  private val MaxFlowSteps = 15
  private val MaxComparePoints = 4
  private val MaxChartPoints = 8
  private val MaxChartSeries = 3
  private val DegradeMaxComparePoints = 12
  private val DegradeMaxChartPoints = 20
  private val DegradeMaxChartSeries = 6

  def downgrade(text: String): String =
    if text == null then text
    else
      val afterUiCard =
        if !text.contains("```") then text
        else downgradeUiCards(text)
      downgradeLinks(afterUiCard)

  private def downgradeUiCards(text: String): String =
    val lines = text.split("\n", -1)
    val out = new StringBuilder(text.length)
    var i = 0
    while i < lines.length do
      val line = lines(i)
      val trimmed = line.trim
      val tickCount = leadingBackticks(trimmed)
      if tickCount >= 3 && trimmed.substring(tickCount).trim.equalsIgnoreCase("uicard") then
        val bodyLines = scala.collection.mutable.ListBuffer.empty[String]
        var j = i + 1
        var closed = false
        while j < lines.length && !closed do
          val closeTrimmed = lines(j).trim
          val closeTicks = leadingBackticks(closeTrimmed)
          if closeTicks >= tickCount && closeTrimmed.substring(closeTicks).trim.isEmpty then closed = true
          else
            bodyLines += lines(j)
            j += 1
        if closed then
          val rawJson = bodyLines.mkString("\n")
          val replacement = toFallbackMarkdown(rawJson)
            .orElse(toFallbackMarkdownLenient(rawJson))
            .getOrElse {
              lines.slice(i, j + 1).mkString("\n")
            }
          if out.nonEmpty then out.append('\n')
          out.append(replacement)
          i = j + 1
        else
          if out.nonEmpty then out.append('\n')
          out.append(line)
          i += 1
      else
        if out.nonEmpty then out.append('\n')
        out.append(line)
        i += 1
    end while
    out.toString

  def toFallbackMarkdown(rawJson: String): Option[String] =
    parser.parse(rawJson).toOption.flatMap(_.asObject).flatMap(renderObject(_))

  // Degrade ladder (#5672): shape-valid but over a display cap → same readable
  // Markdown + explicit degrade-note blockquote, instead of the raw code block.
  def toFallbackMarkdownLenient(rawJson: String): Option[String] =
    parser.parse(rawJson).toOption.flatMap(_.asObject).flatMap(renderObject(_, lenient = true))

  private def leadingBackticks(s: String): Int =
    var n = 0
    while n < s.length && s.charAt(n) == '`' do n += 1
    n

  private def nonEmptyStr(obj: JsonObject, key: String): Option[String] =
    obj(key).flatMap(_.asString).map(_.trim).filter(_.nonEmpty)

  private def scalarStr(json: Json): Option[String] =
    if json.isString then json.asString.map(_.trim).filter(_.nonEmpty)
    else if json.isNumber || json.isBoolean then Some(json.noSpaces)
    else None

  private def escapeCell(s: String): String =
    s.replace("|", "\\|").replace("\r", "").replace("\n", " ")

  // Entry-level tolerance (#5672; mirrors web/js/uicard.js _entryTexts):
  //   - scalar entry (string/number/boolean) → coerced to the title;
  //   - entry with no title and no body (empty placeholder / null / array) → dropped;
  //   - entry with a body but no title → body promoted to the title.
  private def entryParts(json: Json): Option[(String, Option[String], Option[String])] =
    json.asObject
      .flatMap { o =>
        val t = nonEmptyStr(o, "t")
        val s = nonEmptyStr(o, "s")
        if t.isEmpty && s.isEmpty then None
        else Some((t.getOrElse(s.get), if t.isDefined then s else None, nonEmptyStr(o, "icon")))
      }
      .orElse(scalarStr(json).map(t => (t, None, None)))

  private def renderObject(obj: JsonObject, lenient: Boolean = false): Option[String] =
    val cardType = nonEmptyStr(obj, "type")
    val title = nonEmptyStr(obj, "title")
    val cap = nonEmptyStr(obj, "cap")
    val bodyOpt: Option[(String, Option[String])] = cardType.flatMap {
      case "flow-h" | "flow-v" => renderFlow(obj).map(b => (b, None))
      case "tree" => renderTree(obj).map(b => (b, None))
      case "compare" => renderCompare(obj, lenient)
      case "kv" => renderKv(obj).map(b => (b, None))
      case "chart" => renderChart(obj, lenient)
      case _ => None
    }
    bodyOpt.map { (body, degradeNote) =>
      val sb = new StringBuilder
      title.foreach(t => sb.append("**").append(t).append("**\n\n"))
      sb.append(body)
      degradeNote.foreach(n => sb.append("\n\n> ").append(n))
      cap.foreach(c => sb.append("\n\n> ").append(c))
      sb.toString
    }

  // Flow left the degrade ladder (2026-12-21): <=15 steps → the plain ordered
  // list (the text form of the auto-vertical card); >15 steps → None so the
  // raw code block is preserved, matching web/js/uicard.js.
  private def renderFlow(obj: JsonObject): Option[String] =
    obj("steps").flatMap(_.asArray).flatMap { steps =>
      val cleaned = steps.toList.flatMap(entryParts(_).toList)
      if cleaned.isEmpty || cleaned.size > MaxFlowSteps then None
      else
        Some(
          cleaned.zipWithIndex
            .map { case ((t, sOpt, _), idx) =>
              sOpt match
                case Some(s) => s"${idx + 1}. **$t** — $s"
                case None => s"${idx + 1}. **$t**"
            }
            .mkString("\n")
        )
    }

  private def renderTree(obj: JsonObject): Option[String] =
    obj("root").flatMap(_.asObject).flatMap { rootObj =>
      nonEmptyStr(rootObj, "t").flatMap { rootT =>
        obj("children").flatMap(_.asArray).flatMap { children =>
          // v0: strictly 2 levels — a nested `children` key is a structure
          // violation (hard fail), unlike entry-level noise which is dropped.
          if children.exists(c => c.asObject.exists(_.contains("children"))) then None
          else
            val parsedChildren = children.toList.flatMap(entryParts(_).toList)
            val header = s"- **$rootT**"
            val rows = parsedChildren.map { (t, sOpt, _) =>
              sOpt match
                case Some(s) => s"  - $t — $s"
                case None => s"  - $t"
            }
            Some((header :: rows).mkString("\n"))
        }
      }
    }

  private def pointText(p: Json): Option[String] =
    scalarStr(p).orElse {
      p.asObject.flatMap { po =>
        val t = nonEmptyStr(po, "t")
        val s = nonEmptyStr(po, "s")
        if t.isEmpty && s.isEmpty then None
        else
          Some {
            val base = t.getOrElse(s.get)
            if t.isDefined && s.isDefined then s"$base (${s.get})" else base
          }
      }
    }

  private def parseColumn(colJson: Json, lenient: Boolean): Option[(String, List[String])] =
    for
      cObj <- colJson.asObject
      t <- nonEmptyStr(cObj, "t")
      pts <- cObj("points").flatMap(_.asArray)
      cap = if lenient then DegradeMaxComparePoints else MaxComparePoints
      if pts.size <= cap
    yield (t, pts.toList.flatMap(pointText(_).toList))

  private def renderCompare(obj: JsonObject, lenient: Boolean): Option[(String, Option[String])] =
    for
      leftJson <- obj("left")
      rightJson <- obj("right")
      (lt, lPts) <- parseColumn(leftJson, lenient)
      (rt, rPts) <- parseColumn(rightJson, lenient)
    yield
      val rows = lPts.size.max(rPts.size)
      val header = s"| ${escapeCell(lt)} | ${escapeCell(rt)} |"
      val sep = "|---|---|"
      val body = (0 until rows).map { i =>
        val l = if i < lPts.size then escapeCell(lPts(i)) else ""
        val r = if i < rPts.size then escapeCell(rPts(i)) else ""
        s"| $l | $r |"
      }
      val note =
        if lenient && lPts.size.max(rPts.size) > MaxComparePoints then
          Some(s"卡片降级显示：对比每列 ${lPts.size.max(rPts.size)} 点 > $MaxComparePoints 点上限，已改为表格")
        else None
      ((header :: sep :: body.toList).mkString("\n"), note)

  private def renderKv(obj: JsonObject): Option[String] =
    obj("items").flatMap(_.asArray).flatMap { items =>
      val parsed = items.toList.flatMap { itemJson =>
        itemJson.asObject.flatMap { iObj =>
          for
            k <- nonEmptyStr(iObj, "k")
            v <- iObj("v").flatMap(scalarStr)
          yield (k, v, nonEmptyStr(iObj, "s"))
        }
      }
      if parsed.isEmpty then None
      else
        val header = "| Key | Value |"
        val sep = "|---|---|"
        val rows = parsed.map { (k, v, sOpt) =>
          val valCell = sOpt.fold(v)(s => s"$v ($s)")
          s"| ${escapeCell(k)} | ${escapeCell(valCell)} |"
        }
        Some((header :: sep :: rows).mkString("\n"))
    }

  private final case class ChartSeries(label: Option[String], values: List[Double])

  private def chartLabels(obj: JsonObject, cap: Int): Option[List[String]] =
    obj("labels").flatMap(_.asArray).flatMap { arr =>
      if arr.isEmpty || arr.size > cap then None
      else traverseOpt(arr.toList)(scalarStr)
    }

  private def parseNumberArray(json: Json, expectedLen: Int): Option[List[Double]] =
    json.asArray.flatMap { arr =>
      if arr.size != expectedLen then None
      else
        traverseOpt(arr.toList) { v =>
          v.asNumber.map(_.toDouble).filter(d => !d.isNaN && !d.isInfinite)
        }
    }

  private def formatChartValue(d: Double, unit: String): String =
    val abs = math.abs(d)
    val num =
      if abs >= 1e6 then
        val scaled = BigDecimal.valueOf(d / 1e6).setScale(1, BigDecimal.RoundingMode.HALF_UP)
        val stripped = scaled.underlying.stripTrailingZeros
        val plain = if stripped.compareTo(java.math.BigDecimal.ZERO) == 0 then "0" else stripped.toPlainString
        plain + "M"
      else
        val scaled = BigDecimal.valueOf(d).setScale(2, BigDecimal.RoundingMode.HALF_UP)
        val stripped = scaled.underlying.stripTrailingZeros
        if stripped.compareTo(java.math.BigDecimal.ZERO) == 0 then "0" else stripped.toPlainString
    if unit.nonEmpty then num + unit else num

  private def renderChart(obj: JsonObject, lenient: Boolean): Option[(String, Option[String])] =
    val labelCap = if lenient then DegradeMaxChartPoints else MaxChartPoints
    val seriesCap = if lenient then DegradeMaxChartSeries else MaxChartSeries
    val kindOpt = nonEmptyStr(obj, "kind").filter(k => k == "bar" || k == "line")
    val hasSeries = obj("series").isDefined
    val hasValues = obj("values").isDefined
    val seriesOpt: Option[List[ChartSeries]] =
      if hasSeries == hasValues then None
      else if hasValues then
        for
          labels <- chartLabels(obj, labelCap)
          values <- obj("values").flatMap(parseNumberArray(_, labels.size))
        yield List(ChartSeries(None, values))
      else
        for
          labels <- chartLabels(obj, labelCap)
          arr <- obj("series").flatMap(_.asArray)
          if arr.nonEmpty && arr.size <= seriesCap
          series <- traverseOpt(arr.toList) { sr =>
            for
              sObj <- sr.asObject
              values <- sObj("values").flatMap(parseNumberArray(_, labels.size))
            yield ChartSeries(nonEmptyStr(sObj, "label"), values)
          }
        yield series
    for
      _ <- kindOpt
      labels <- chartLabels(obj, labelCap)
      series <- seriesOpt
      if series.nonEmpty && series.size <= seriesCap
    yield
      val unit = nonEmptyStr(obj, "unit").getOrElse("")
      val single = series.size == 1
      val head = "类别" :: series.zipWithIndex.map { case (sr, i) =>
        sr.label.getOrElse(if single then "值" else s"系列 ${i + 1}")
      }
      val sep = "|" + head.map(_ => "---").mkString("|") + "|"
      val rows = labels.zipWithIndex.map { case (lab, i) =>
        val cells = lab :: series.map(sr => formatChartValue(sr.values(i), unit))
        "| " + cells.map(escapeCell).mkString(" | ") + " |"
      }
      val notes =
        (if labels.size > MaxChartPoints then Some(s"类目 ${labels.size} 个 > $MaxChartPoints 个上限") else None) ::
          (if series.size > MaxChartSeries then Some(s"系列 ${series.size} 个 > $MaxChartSeries 个上限") else None) :: Nil
      val note =
        if lenient && notes.exists(_.isDefined) then
          Some(s"卡片降级显示：${notes.flatten.mkString("，")}，已改为表格")
        else None
      ((("| " + head.map(escapeCell).mkString(" | ") + " |") :: sep :: rows).mkString("\n"), note)

  private def traverseOpt[A, B](xs: List[A])(f: A => Option[B]): Option[List[B]] =
    val buf = scala.collection.mutable.ListBuffer.empty[B]
    var ok = true
    val it = xs.iterator
    while it.hasNext && ok do
      f(it.next()) match
        case Some(b) => buf += b
        case None => ok = false
    if ok then Some(buf.toList) else None

  // ── Link Layer v0.1 text-channel downgrade ─────────────────────────────
  //   - chip (inline bare URL)       -> [title](url)
  //   - LinkCard (standalone URL)    -> **title**\nurl
  //   - source cluster (Sources:...) -> markdown list (- [title](url))

  private val ReBareUrl = """https?://[^\s<>()\[\]"']+""".r
  private val ReStandaloneUrlLine = """^[ \t]*(https?://[^\s<>()\[\]"']+)[ \t]*$""".r
  private val ReSourcesHeader = """^[ \t]*(?:\*\*|#{1,3}[ \t]+)?(?:Sources|参考来源|来源)[ \t]*[:：]?(?:\*\*)?[ \t]*$""".r
  private val ReSourcesListLine = """^[ \t]*(?:(\d+)\.|[-*])[ \t]+(https?://[^\s<>()\[\]"']+)[ \t]*$""".r

  def downgradeLinks(text: String, titlesByUrl: Map[String, String] = Map.empty): String =
    if text == null || !text.contains("http") then text
    else
      val lines = text.split("\n", -1)
      val out = new StringBuilder(text.length)
      var inFence = false
      var fenceTicks = 0
      var inSources = false
      var i = 0
      while i < lines.length do
        val line = lines(i)
        val trimmed = line.trim
        val ticks = leadingBackticks(trimmed)
        if !inFence && ticks >= 3 then
          inFence = true
          fenceTicks = ticks
          inSources = false
          appendLine(out, line)
        else if inFence then
          if ticks >= fenceTicks && trimmed.substring(ticks).trim.isEmpty then
            inFence = false
            fenceTicks = 0
          appendLine(out, line)
        else if ReSourcesHeader.pattern.matcher(line).matches() then
          inSources = true
          appendLine(out, line)
        else if inSources then
          line match
            case ReSourcesListLine(num, url) =>
              val label = linkLabel(url, titlesByUrl)
              val prefix = if num != null && num.nonEmpty then s"$num." else "-"
              appendLine(out, s"$prefix [$label]($url)")
            case ReStandaloneUrlLine(url) =>
              val label = linkLabel(url, titlesByUrl)
              appendLine(out, s"- [$label]($url)")
            case _ if trimmed.isEmpty =>
              inSources = false
              appendLine(out, line)
            case _ =>
              inSources = false
              appendLine(out, downgradeInlineBareUrls(line, titlesByUrl))
        else
          line match
            case ReStandaloneUrlLine(url) =>
              val label = linkLabel(url, titlesByUrl)
              appendLine(out, s"**$label**\n$url")
            case _ =>
              appendLine(out, downgradeInlineBareUrls(line, titlesByUrl))
        i += 1
      end while
      out.toString

  private def appendLine(sb: StringBuilder, line: String): Unit =
    if sb.nonEmpty then sb.append('\n')
    sb.append(line)

  private def linkLabel(rawUrl: String, titlesByUrl: Map[String, String]): String =
    val clean = trimTrailingPunct(rawUrl)
    titlesByUrl.get(clean).orElse(titlesByUrl.get(rawUrl)).filter(_.nonEmpty).getOrElse(extractDomain(clean))

  private def extractDomain(rawUrl: String): String =
    try
      val u = new java.net.URI(rawUrl.trim)
      val host = Option(u.getHost).getOrElse("").toLowerCase(java.util.Locale.ROOT)
      if host.startsWith("www.") && host.length > 4 then host.substring(4) else if host.nonEmpty then host else rawUrl
    catch case _: Throwable => rawUrl

  private def trimTrailingPunct(url: String): String =
    var end = url.length
    while end > 0 && ".,;:!?)」。，；：！？".indexOf(url.charAt(end - 1)) >= 0 do end -= 1
    url.substring(0, end)

  private def downgradeInlineBareUrls(line: String, titlesByUrl: Map[String, String]): String =
    if !line.contains("http") then line
    else
      // Split by inline code spans so code content stays literal
      val parts = line.split("(`[^`]*`)", -1)
      val sb = new StringBuilder(line.length)
      var idx = 0
      var pos = 0
      val codePat = "`[^`]*`".r
      val matches = codePat.findAllMatchIn(line).toList
      for m <- matches do
        sb.append(replaceBareUrlsOutsideMarkdownLinks(line.substring(pos, m.start), titlesByUrl))
        sb.append(m.matched)
        pos = m.end
      sb.append(replaceBareUrlsOutsideMarkdownLinks(line.substring(pos), titlesByUrl))
      sb.toString

  private def replaceBareUrlsOutsideMarkdownLinks(seg: String, titlesByUrl: Map[String, String]): String =
    if !seg.contains("http") then seg
    else
      val sb = new StringBuilder(seg.length)
      var last = 0
      for m <- ReBareUrl.findAllMatchIn(seg) do
        val start = m.start
        val before = seg.substring(0, start)
        val insideMdLink = before.endsWith("](") || before.endsWith("<")
        sb.append(seg.substring(last, start))
        if insideMdLink then sb.append(m.matched)
        else
          val clean = trimTrailingPunct(m.matched)
          val trail = m.matched.substring(clean.length)
          val label = linkLabel(clean, titlesByUrl)
          sb.append(s"[$label]($clean)").append(trail)
        last = m.end
      sb.append(seg.substring(last))
      sb.toString
