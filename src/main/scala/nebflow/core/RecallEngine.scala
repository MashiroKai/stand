package nebflow.core

import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.search.SearchIndexService
import nebflow.shared.{ChatMessageIdentity, JsonArrayStream, SessionScope}

import java.security.MessageDigest
import java.sql.{Connection, DriverManager, PreparedStatement, ResultSet}
import java.time.format.DateTimeFormatter
import java.time.{Instant, LocalDate, LocalDateTime, ZoneId}

import scala.util.matching.Regex

/**
 * `stand recall` 原生引擎（工具 CLI 原生化批 2026-12-01，作者令：
 * 「stand recall 像这个里面的工具，我都是要做成 cli 的而不是现在这样的
 * python 脚本」）。
 *
 * == 迁移口径 ==
 *
 * python 孪生 `stand recall` 的检索库语义在本对象逐字段移植：
 *   - 库 schema / 写入路径 / FTS5 bigram 影子列 / bm25+近因衰减排序 / 输出
 *     （--json 键序、human 文本形态）与脚本完全兼容——同一 `memory.db` 双向
 *     可读（spec 以 python sqlite3 子进程读 JVM 写出的库为兼容证明）；
 *   - 引擎自身零 python 依赖（xerial sqlite-jdbc，仓库既有依赖与 FTS5 先例
 *     SearchIndexService、只读打开先例 TermDb）；
 *   - 语料分类规则（EXCLUDE_*、SKIP_*、INJECTED_SOURCES、渠道壳解包、派发工件
 *     判据）与脚本逐条同源；迁移完成前 python 脚本仍是开发仓对照实现，
 *     头部已注明被 `stand recall` 取代。
 *
 * == 消费面 ==
 *
 *   - `nebflow.cli.RecallCommand`（`stand recall` 子命令）；
 *   - MemoryRecallDaemon 自动入库（--source auto 同语义）；
 *   - MessageRecordSearchTool / ConversationSearchTool / AskLiveSources.recallHits
 *     进程内检索（外部脚本查找故障面整体退场，legacy systemprop 兼容一版）。
 *
 * == 与脚本的已记偏差（均不破库兼容）==
 *
 *   - rebuild 的 DROP 段落进同一事务（脚本 executescript 隐式 COMMIT）：崩溃
 *     时本实现回滚到重建前完整库，脚本会留下半空库——更安全的方向；
 *   - 非法时间串报 RecallError（脚本整段 traceback）；JSON 数值走 HALF_UP
 *     取整（python round 为银行家舍入，仅在浮点恰半时不同，消费面为 JSON 数值）。
 */
final class RecallError(message: String) extends RuntimeException(message)

object RecallEngine:

  val SchemaVersion: Int = 1

  /** 近因衰减 τ（天，python 孪生 --tau 默认值）。 */
  val DefaultTau: Double = 30.0

  private val PoolMin = 200
  private val PoolMax = 2000

  // ── 检索参数与命中形态 ──────────────────────────────────────────────────

  final case class SearchOpts(
    n: Int = 10,
    context: Int = 1,
    role: Option[String] = None,
    since: Option[String] = None,
    until: Option[String] = None,
    sessionIdPrefix: Option[String] = None,
    tau: Double = DefaultTau,
    noRecency: Boolean = false,
    readonly: Boolean = false
  )

  final case class Neighbor(delta: Int, role: String, ts: Long, text: String)
  final case class Attachment(kind: String, path: String)

  /** 富命中：bm25 原始分 + 近因注记 + 邻句/附件（脚本 print_hits 解出面）。 */
  final case class Hit(
    id: Long,
    sessionId: String,
    ts: Long,
    role: String,
    text: String,
    sessionName: String,
    kind: String,
    score: Double,
    rel: Double,
    ageDays: Double,
    scoreFinal: Double,
    neighbors: List[Neighbor] = Nil,
    attachments: List[Attachment] = Nil
  )

  final case class UpdateStats(
    sessions: Int,
    messages: Int,
    attachments: Int,
    excluded: Int,
    byKind: Map[String, Int],
    totalMessages: Long,
    totalAttachments: Long
  )

  def dbPathOf(dataRoot: os.Path): os.Path = dataRoot / "memory-db" / "memory.db"
  def manifestPathOf(dataRoot: os.Path): os.Path = dataRoot / "memory-db" / "index-manifest.json"

  // ── 语料分类规则（python 孪生逐条同源）────────────────────────────────

  private val ExcludeIdPrefixes: Seq[String] = Seq("external-")
  private val ExcludeNamePrefixes: Seq[String] = Seq("Recovered Session", "=== Flow", "📬 Mail from")

  private val SkipTextPrefixes: Seq[String] =
    Seq("<system-reminder>", "<context-compact", "[Request interrupted", "<context-compa")
  private val InjectedSources: Set[String] = Set("mail", "delegate", "subtask", "flow", "skill", "tool")

  /** python `re.match` 语义：串首锚定（无 MULTILINE 的 `^` 只命中串首）。 */
  private val TaskDispatchPattern = java.util.regex.Pattern.compile(
    "^(You are |You're |你是|## |\\[TASK\\]|\\[RESULT\\]|\\[INTERRUPT\\]|" +
      "\\[chain:|\\[Background task|Start working|Test run|Test:|Quick test|Consolidation|" +
      "Inventory the |Analyze the |Read these |Compare the |Create the file |Here is the |" +
      "EntityBuilder|代码分析完成|物理分析完成|请修复以下|请分析 Team|对 Nebflow 项目当前|" +
      "审查本次架构重构|【新 bug|B6-A9|请为 ~/|<task-board>|Fix the |用户要求|测试通信)"
  )

  private val AttachRe: Regex = "\\[(用户附加文件|用户附加图片):\\s*([^\\]]+)\\]".r

  /**
   * 引用附件行前缀（`ConsoleQuoteResolver.structured` 逐行产出，检索盲区批
   * 2026-12-05）：正文里形如
   * `[引用附件 · file · <name> · 本机可读绝对路径: <path>（客户端声明…） · 原始媒体未随引用注入]`，
   * 跨设备引用则是 `[引用附件 · image · <name> · 本机不可用或跨设备；请重新提供原图 · …]`。
   * 这两行此前**只落在正文文本里**、从不进 attachments 表 ⇒ 文件/媒体检索腿
   * （`queryChatAttachments`）与命中附挂（`attachmentsFor`）都看不见它们，
   * 作者「今天发的文件搜不到」即此。
   */
  private val QuoteAttachPrefix = "[引用附件"

  /** 引用行内的本机路径标记（客户端声明；缺省 = 跨设备/不可用，此时按 name 记账）。 */
  private val QuoteAttachPathMarker = "本机可读绝对路径"

  private def parseQuoteAttachBody(body: String): Option[(String, String, String)] =
    val fields = body.split("·").toList.map(_.trim).filter(_.nonEmpty)
    for kind <- fields.headOption; name <- fields.lift(1) if name.nonEmpty
    yield
      val declared = kind.toLowerCase
      val markerIdx = body.indexOf(QuoteAttachPathMarker)
      val pathOpt =
        if markerIdx < 0 then None
        else
          val rest = body
            .substring(markerIdx + QuoteAttachPathMarker.length)
            .dropWhile(c => c == ':' || c == '：' || c.isWhitespace)
          val cut = rest.indexWhere(c => c == '（' || c == '(')
          val p = (if cut >= 0 then rest.substring(0, cut) else rest).trim
          if p.nonEmpty then Some(p) else None
      val ref = pathOpt.getOrElse(name)
      (inferMediaKind(ref, declared), ref, baseNameOf(name))

  private def quoteAttachmentsOfText(t: String, ts: Long, source: String = "user"): List[AttachmentRow] =
    if !t.contains(QuoteAttachPrefix) then Nil
    else
      t.linesIterator.toList.flatMap { line =>
        val i = line.indexOf(QuoteAttachPrefix)
        if i < 0 then Nil
        else
          val seg = line.substring(i + QuoteAttachPrefix.length)
          val close = seg.indexOf(']')
          val body = if close >= 0 then seg.substring(0, close) else seg
          parseQuoteAttachBody(body).toList.map { case (kind, ref, name) =>
            AttachmentRow(ts, kind, ref, source, name)
          }
      }

  /** 渠道传输壳（作者微信/飞书/网页控制台原话的引擎包裹层）。 */
  private val ChannelShellTagRe: Regex = "</?system-reminder>".r
  private val ChannelMetaLineRe: Regex = "(?m)^[ \\t]*以下消息来自[^\\n]*\\n?".r
  private val ChannelEmptyBulletRe: Regex = "(?m)^[ \\t]*\\d+\\.[ \\t]*(?=\\n|$)".r

  /** 规则外人工裁定（id → (收录?, 理由)）；manifest 透明落盘。当前为空。 */
  private val Overrides: Map[String, (Boolean, String)] = Map.empty

  // ── 会话元数据与消息抽取 ────────────────────────────────────────────────

  private val writeLock = new Object

  /**
   * 全量 `update`/`rebuild` 之间互斥（2026-12-16 启动 OOM 批）：整次 update 按批
   * 抽 payload（锁外）+ 每批落库（`writeLock` 内），批间会让出 `writeLock` 给增量
   * 通知；两场 update 不能交错执行（否则 DROP/重建/计数会互相踩）。`writeLock`
   * 仍只守「一次 DB 写段」，本锁只串行 update 家族。
   */
  private val updateLock = new Object

  /** update 每批会话数（锁外抽取一批 payload → 锁内落库；峰值内存与批大小成正比）。 */
  private val UpdateBatchSize = 8

  /**
   * 记忆召回/`stand recall` 语料：主会话三态 + 人工裁定（画布问答/桥接会话**不**入，
   * 已由 [[nebflow.core.ChatSearchHistorySpec]] 钉死；聊天检索腿见 [[ChatSearchKindsSql]]）。
   */
  private val RecallKindsSql: String = "('main-current','main-compacted','main-legacy','override')"

  private val ChatSearchKindsSql: String =
    "('main-current','main-compacted','main-legacy','override','chat-bridge','canvas-ask','bot','temp')"

  final case class SessionMeta(
    id: String,
    name: String,
    agentName: Option[String],
    createdAt: Long,
    updatedAt: Long,
    hasBridges: Boolean = false,
    sessionKind: Option[String] = None
  )
  final case class Classified(meta: SessionMeta, kind: Option[String], reason: String)
  final case class MessageRow(role: String, ts: Long, text: String)

  final case class AttachmentRow(
    ts: Long,
    kind: String,
    path: String,
    source: String = "user",
    name: String = ""
  )

  private def loadIndex(dataRoot: os.Path): List[SessionMeta] =
    val p = dataRoot / "sessions" / "_index.json"
    if !os.exists(p) then throw RecallError(s"sessions/_index.json not found under $dataRoot")
    io.circe.parser.parse(os.read(p)) match
      case Left(e) => throw RecallError(s"sessions/_index.json unreadable: $e")
      case Right(json) =>
        json.hcursor.downField("sessions").as[List[Json]].getOrElse(Nil).map { s =>
          val bridges = s.hcursor.downField("bridges").as[Map[String, Json]].toOption.exists(_.nonEmpty)
          val skind = s.hcursor
            .downField("sessionKind")
            .as[Json]
            .toOption
            .flatMap(_.asString)
            .map(_.trim.toLowerCase)
            .filter(_.nonEmpty)
          SessionMeta(
            id = s.hcursor.downField("id").as[String].getOrElse(""),
            name = s.hcursor.downField("name").as[String].getOrElse(""),
            // python s.get("agentName")：缺/ null → None（team/子 agent 排除面）
            agentName = s.hcursor.downField("agentName").as[Json].toOption.flatMap(_.asString),
            createdAt = s.hcursor.downField("createdAt").as[Long].getOrElse(0L),
            updatedAt = s.hcursor.downField("updatedAt").as[Long].getOrElse(0L),
            hasBridges = bridges,
            sessionKind = skind
          )
        }

  def classifySessions(indexSessions: List[SessionMeta], dataRoot: os.Path): List[Classified] =
    indexSessions.map { s =>
      val sid = s.id
      val name = s.name
      Overrides.get(sid) match
        case Some((inc, why)) => Classified(s, if inc then Some("override") else None, why)
        case None =>
          if !SessionScope.isMainSession(sid) then Classified(s, None, s"后台/节点会话排除（$sid）")
          else if s.sessionKind.contains("bot") || sid.startsWith("bot-sess-") then Classified(s, Some("bot"), "Bot 会话")
          else if s.sessionKind.contains("temp") then Classified(s, Some("temp"), "临时会话")
          else if s.agentName.contains("Nebula") then Classified(s, Some("main-current"), "agentName=Nebula（当前根会话）")
          else if s.agentName.isDefined then Classified(s, None, s"agentName=${s.agentName.get}（team/子 agent 会话）")
          else if ExcludeIdPrefixes.exists(sid.startsWith) then Classified(s, None, "外部执行器会话")
          else if s.hasBridges then Classified(s, Some("chat-bridge"), "Bot 桥接会话")
          else
            ExcludeNamePrefixes.find(name.startsWith) match
              case Some(p) => Classified(s, None, s"排除名前缀「$p」")
              case None =>
                if name.startsWith("<context-compact") then
                  Classified(s, Some("main-compacted"), "主会话压缩续篇（采样验证为主 agent 对话）")
                else
                  firstRealUserText(sid, dataRoot) match
                    case None => Classified(s, None, "无真实用户文本（工具结果/思考碎片或空会话）")
                    case Some(first) =>
                      val m = TaskDispatchPattern.matcher(first.strip())
                      if m.find() then Classified(s, None, s"派发/节点/广播工件（首用户文本命中「${m.group(0).take(12)}…」）")
                      else Classified(s, Some("main-legacy"), "多会话时代用户↔主 agent 聊天")
    }

  /** 首条真实用户文本（跳 system-reminder / context-compact / 注入 / 纯工具结果；不剥壳，脚本同）。 */
  private def firstRealUserText(sid: String, dataRoot: os.Path): Option[String] =
    val path = dataRoot / "sessions" / s"$sid.json"
    if !os.exists(path) then None
    else
      var found: Option[String] = None
      val ok = JsonArrayStream.foreach(path) { m =>
        // python 真值语义：source 空串不算注入；与原 collectFirst 一致——只取首条命中行，
        // 其后由外层 filter 判空/判 skip 前缀。
        if found.isEmpty && msgRole(m).contains("user") && !msgSource(m).exists(_.nonEmpty) then
          found = Some(textOf(msgContent(m)))
      }
      // 坏档（非数组 / 语法错误）按原 readSessionFile ⇒ Nil 口径处理。
      if !ok then None
      else found.filter(t => t.nonEmpty && !SkipTextPrefixes.exists(t.startsWith))

  private def msgRole(m: Json): Option[String] = m.hcursor.downField("role").as[Json].toOption.flatMap(_.asString)
  private def msgSource(m: Json): Option[String] = m.hcursor.downField("source").as[Json].toOption.flatMap(_.asString)
  private def msgContent(m: Json): Json = m.hcursor.downField("content").as[Json].toOption.getOrElse(Json.Null)

  /** python text_of：str 原样；list → type=="text" 块的 text 以 \n 连接；其余 ""。 */
  private def textOf(content: Json): String =
    if content.isString then content.asString.getOrElse("")
    else if content.isArray then
      content.asArray
        .fold(Nil)(_.toList)
        .filter(b => b.hcursor.downField("type").as[Json].toOption.flatMap(_.asString).contains("text"))
        .map(b => b.hcursor.downField("text").as[Json].toOption.flatMap(_.asString).getOrElse(""))
        .mkString("\n")
    else ""

  /**
   * 渠道壳解包（2026-10-27 盲区修复孪生）：仅当壳内含「以下消息来自」渠道帧才
   * 解包：剥壳标 → 去元数据行 → 去空编号残壳，保留作者正文；余文为空 → None
   * （排除）。非壳文本原样 Some。
   */
  private def unwrapChannelShell(t: String): Option[String] =
    if t.isEmpty || !t.stripLeading().startsWith("<system-reminder>") || !t.contains("以下消息来自") then Some(t)
    else
      var body = ChannelShellTagRe.replaceAllIn(t, "")
      body = ChannelMetaLineRe.replaceAllIn(body, "")
      body = ChannelEmptyBulletRe.replaceAllIn(body, "")
      val stripped = body.strip
      if stripped.isEmpty then None else Some(stripped)

  private def imageBlocks(content: Json): List[String] =
    if !content.isArray then Nil
    else
      content.asArray
        .fold(Nil)(_.toList)
        .filter(b => b.hcursor.downField("type").as[Json].toOption.flatMap(_.asString).contains("image"))
        .map(b => b.hcursor.downField("mediaType").as[Json].toOption.flatMap(_.asString).getOrElse("?"))

  private def baseNameOf(p: String): String =
    val norm = p.replace('\\', '/')
    val i = norm.lastIndexOf('/')
    if i >= 0 then norm.substring(i + 1) else norm

  private def extOf(name: String): String =
    val i = name.lastIndexOf('.')
    if i > 0 then name.substring(i + 1).toLowerCase else ""

  private def inferMediaKind(path: String, explicitKind: String = ""): String =
    val k = explicitKind.trim.toLowerCase
    if k == "image" || k == "video" || k == "link" then k
    else if k == "media" then
      val ext = extOf(path)
      if Set("mp4", "webm", "mov", "m4v", "ogv").contains(ext) then "video" else "image"
    else
      val ext = extOf(path)
      if Set("png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "heic").contains(ext) then "image"
      else if Set("mp4", "webm", "mov", "m4v", "ogv").contains(ext) then "video"
      else "file"

  private val LinkRe: Regex = """https?://[^\s<>"'\])`]+""".r

  private def linksOfText(t: String, ts: Long, source: String): List[AttachmentRow] =
    if t == null || (!t.contains("http://") && !t.contains("https://")) then Nil
    else
      LinkRe
        .findAllIn(t)
        .map(_.replaceAll("""[.,;:!?，。；：！？]+$""", ""))
        .filter(_.nonEmpty)
        .toList
        .distinct
        .map(u => AttachmentRow(ts = ts, kind = "link", path = u, source = source, name = u))

  private def attachmentsOfText(t: String, ts: Long, source: String = "user"): List[AttachmentRow] =
    AttachRe.findAllMatchIn(t).toList.map { m =>
      val p = m.group(2).strip
      AttachmentRow(
        ts = ts,
        kind = if m.group(1) == "用户附加文件" then "file" else "image",
        path = p,
        source = source,
        name = baseNameOf(p)
      )
    }

  private def extractPopItemsFromJsonStr(raw: String, ts: Long): List[AttachmentRow] =
    if raw == null || !raw.startsWith("___") || !raw.contains("_JSON___") then Nil
    else
      val idx = raw.indexWhere(c => c == '[' || c == '{')
      if idx < 0 then Nil
      else
        io.circe.parser.decode[List[Json]](raw.drop(idx)).getOrElse(Nil).flatMap { item =>
          val ic = item.hcursor
          val itemType = ic.downField("itemType").as[String].getOrElse("")
          val url = ic.downField("url").as[String].getOrElse("").trim
          val path = ic.downField("path").as[String].getOrElse("").trim
          val title = ic.downField("title").as[String].orElse(ic.downField("name").as[String]).getOrElse("").trim
          if itemType == "url" || url.nonEmpty then
            val ref = if url.nonEmpty then url else path
            if ref.nonEmpty then Some(AttachmentRow(ts, "link", ref, "agent", if title.nonEmpty then title else ref))
            else None
          else if path.nonEmpty then
            val k = ic.downField("kind").as[String].getOrElse("")
            val mk = inferMediaKind(path, k)
            Some(AttachmentRow(ts, mk, path, "agent", if title.nonEmpty then title else baseNameOf(path)))
          else None
        }

  private def extractPopToolUse(input: Json, ts: Long): List[AttachmentRow] =
    val c = input.hcursor
    val out = List.newBuilder[AttachmentRow]
    val title = c.downField("title").as[String].orElse(c.downField("name").as[String]).getOrElse("").trim
    val filePath = c.downField("filePath").as[String].orElse(c.downField("path").as[String]).getOrElse("").trim
    if filePath.nonEmpty then
      val k = c.downField("kind").as[String].getOrElse("")
      out += AttachmentRow(
        ts,
        inferMediaKind(filePath, k),
        filePath,
        "agent",
        if title.nonEmpty then title else baseNameOf(filePath)
      )
    val url = c.downField("url").as[String].getOrElse("").trim
    if url.nonEmpty then out += AttachmentRow(ts, "link", url, "agent", if title.nonEmpty then title else url)
    c.downField("items").as[List[Json]].getOrElse(Nil).foreach { item =>
      val ic = item.hcursor
      val it = ic.downField("itemType").as[String].getOrElse("")
      val u = ic.downField("url").as[String].getOrElse("").trim
      val p = ic.downField("path").as[String].orElse(ic.downField("filePath").as[String]).getOrElse("").trim
      val t = ic.downField("title").as[String].orElse(ic.downField("name").as[String]).getOrElse("").trim
      if it == "url" || u.nonEmpty then
        val ref = if u.nonEmpty then u else p
        if ref.nonEmpty then out += AttachmentRow(ts, "link", ref, "agent", if t.nonEmpty then t else ref)
      else if p.nonEmpty then
        val k = ic.downField("kind").as[String].getOrElse("")
        out += AttachmentRow(ts, inferMediaKind(p, k), p, "agent", if t.nonEmpty then t else baseNameOf(p))
    }
    out.result()

  /** 单条消息 → (rows, attachments)；工具结果/thinking/注入全排除（脚本孪生），但补采 Pop/Card 历史卡片。 */
  private def extractOneMessage(
    m: Json,
    rows: scala.collection.mutable.ListBuffer[MessageRow],
    atts: scala.collection.mutable.ListBuffer[AttachmentRow]
  ): Unit =
    val role = msgRole(m).getOrElse("")
    val ts = m.hcursor.downField("timestamp").as[Long].getOrElse(0L)
    val content = msgContent(m)
    if role == "user" then
      val src = msgSource(m)
      if content.isArray then
        content.asArray.fold(Nil)(_.toList).foreach { b =>
          if b.hcursor.downField("type").as[String].toOption.contains("tool_result") then
            val rc = b.hcursor.downField("content").as[String].getOrElse("")
            atts ++= extractPopItemsFromJsonStr(rc, ts)
        }
      if !src.exists(InjectedSources.contains) then
        // 引用附件登记独立于文本收录（skip 前缀/壳剥不影响）：控制台引用行是
        // 文件/媒体检索腿唯一的落点（检索盲区批 2026-12-05）。
        val rawText = textOf(content)
        atts ++= quoteAttachmentsOfText(rawText, ts, "user")
        unwrapChannelShell(rawText) match
          case None =>
            imageBlocks(content).foreach(mt =>
              atts += AttachmentRow(ts, "image-inline", s"<inline $mt>", "user", s"<inline $mt>")
            )
          case Some(t) =>
            if t.isEmpty || SkipTextPrefixes.exists(t.startsWith) then
              // 纯附件/图片块消息也可能落在 skip 前缀外——附件登记独立于文本收录
              imageBlocks(content).foreach(mt =>
                atts += AttachmentRow(ts, "image-inline", s"<inline $mt>", "user", s"<inline $mt>")
              )
            else
              val realAtts = attachmentsOfText(t, ts, "user")
              atts ++= realAtts
              atts ++= linksOfText(t, ts, "user")
              // 历史消息检索图片修复批（2026-12-21 作者报障「图片都是碎片」）：
              // 同一条消息里 `[用户附加图片: <路径>]` 文本已被 attachmentsOfText
              // 登记为**带真实字节路径**的 image 行；图片块再写一份 `<inline …>`
              // 占位行 = 同一张图双登记（网格里真图卡 + 无字节黑占位卡并存，即
              // 「碎片」）。占位行只为**没有**真实路径登记的图片块兜底（转录里
              // 独存的图，如无附件落盘的渠道入站图），有真实登记的按数量对销。
              val realImages = realAtts.count(_.kind == "image")
              imageBlocks(content)
                .drop(realImages)
                .foreach(mt => atts += AttachmentRow(ts, "image-inline", s"<inline $mt>", "user", s"<inline $mt>"))
              rows += MessageRow("user", ts, t)
    else if role == "assistant" then
      if content.isArray then
        content.asArray.fold(Nil)(_.toList).foreach { b =>
          val bt = b.hcursor.downField("type").as[String].getOrElse("")
          val bname = b.hcursor.downField("name").as[String].getOrElse("")
          if bt == "tool_use" && (bname == "Pop" || bname == "Card") then
            val inp = b.hcursor.downField("input").as[Json].getOrElse(Json.Null)
            atts ++= extractPopToolUse(inp, ts)
        }
      val t = textOf(content)
      if t.strip.nonEmpty then
        rows += MessageRow("assistant", ts, t)
        atts ++= attachmentsOfText(t, ts, "agent")
        atts ++= linksOfText(t, ts, "agent")
    // role == system / 其他：不收

  /**
   * 单帧 UI 消息 → 附件（.ui.json 全量扫描与 db append 流增量共用单点）。
   * 返回更新后的时间锚（供无 ts 的 tool 行沿用「回复锚」）。
   */
  private def extractUiAttachmentsFromFrame(
    m: Json,
    anchor: Long,
    out: scala.collection.mutable.ListBuffer[AttachmentRow]
  ): Long =
    val c = m.hcursor
    val mtype = c.downField("type").as[String].getOrElse("")
    val ts = c.downField("timestamp").as[Long].getOrElse(0L)
    val newAnchor = if ts > 0L then ts else anchor
    val effTs = newAnchor
    if mtype == "user" then
      val src = if c.downField("injected").as[Boolean].getOrElse(false) then "agent" else "user"
      c.downField("attachments").as[List[Json]].getOrElse(Nil).foreach { att =>
        val ac = att.hcursor
        val at = ac.downField("type").as[String].getOrElse("")
        if at != "ref" && at != "taskRef" then
          val path = ac.downField("path").as[String].getOrElse("").trim
          val name = ac.downField("name").as[String].getOrElse("").trim
          val ref = if path.nonEmpty then path else name
          if ref.nonEmpty then
            val k = if at == "image" || at == "video" then at else "file"
            out += AttachmentRow(effTs, k, ref, src, if name.nonEmpty then name else baseNameOf(ref))
      }
    else if mtype == "tool" then
      val content = c.downField("content").as[String].getOrElse("")
      val popAtts = extractPopItemsFromJsonStr(content, effTs)
      if popAtts.nonEmpty then out ++= popAtts
      else
        val label = c.downField("label").as[String].getOrElse("")
        if label == "Pop" || label == "Card" then
          val inpStr = c.downField("input").as[String].getOrElse("")
          io.circe.parser.parse(inpStr).toOption.foreach(j => out ++= extractPopToolUse(j, effTs))
    newAnchor

  /**
   * 从 .ui.json 补采用户附件与 Tool Pop 卡片（保证当前实况卡片 100% 在库）。
   * 流式逐行（[[JsonArrayStream]]）——大 UI 历史（实测 284MB）不再整份进内存。
   * 坏档（非数组 / 语法错误）按原 readSessionFile ⇒ Nil 口径整份丢弃（临时缓冲隔离）。
   */
  private def scanUiFileFull(uiPath: os.Path, out: scala.collection.mutable.ListBuffer[AttachmentRow]): Boolean =
    if !os.isFile(uiPath) then true
    else
      val tmp = scala.collection.mutable.ListBuffer.empty[AttachmentRow]
      var anchor = 0L
      val ok = JsonArrayStream.foreach(uiPath) { m =>
        anchor = extractUiAttachmentsFromFrame(m, anchor, tmp)
      }
      if ok then out ++= tmp
      ok

  // ── bigram 影子列与 FTS 查询构造（python cjk_bigram_text/fts_query 孪生）──

  private val CjkRanges: Seq[(Int, Int)] = Seq(
    (0x4e00, 0x9fff), // CJK 统一表意文字
    (0x3400, 0x4dbf), // 扩展 A
    (0x3040, 0x30ff), // 平假名/片假名
    (0xac00, 0xd7af), // 谚文
    (0xf900, 0xfaff) // 兼容表意文字
  )

  private def isCjk(ch: Char): Boolean =
    val o = ch.toInt
    CjkRanges.exists((lo, hi) => lo <= o && o <= hi)

  private def isAsciiAlnum(ch: Char): Boolean =
    (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')

  /**
   * xerj CJK bigram 分词仿真：CJK 连续串 → 交叠 bigram；其余逐字符交还
   * unicode61 二次切分。索引与查询两侧必须用同一变换（口径单点）。
   */
  private def cjkBigramText(text: String): String =
    val out = scala.collection.mutable.ArrayBuffer.empty[String]
    val run = new StringBuilder
    def flush(): Unit =
      if run.nonEmpty then
        if run.length == 1 then out += run.toString
        else for i <- 0 until run.length - 1 do out += (run.charAt(i).toString + run.charAt(i + 1).toString)
        run.clear()
    text.foreach { ch =>
      if isCjk(ch) then run += ch
      else
        flush()
        out += ch.toString
    }
    flush()
    out.mkString(" ")

  /** 查询侧切分：("cjk"|"ascii", payload)。 */
  private def cjkRuns(query: String): List[(String, String)] =
    val runs = List.newBuilder[(String, String)]
    val run = new StringBuilder
    val buf = new StringBuilder
    def flushAscii(): Unit = if buf.nonEmpty then
      runs += (("ascii", buf.toString)); buf.clear()
    def flushCjk(): Unit = if run.nonEmpty then
      runs += (("cjk", run.toString)); run.clear()
    query.foreach { ch =>
      if ch.isWhitespace then
        flushAscii(); flushCjk()
      else if isCjk(ch) then
        flushAscii(); run += ch
      else
        flushCjk(); buf += ch
    }
    flushAscii()
    flushCjk()
    runs.result()

  /**
   * FTS5 MATCH 表达式（渐进放宽 AND → OR；单字 CJK 无谓词 → LIKE 兜底）。
   * 返回 (andExpr, orExpr, likePattern)——python fts_query 孪生。
   */
  private def ftsQuery(query: String): (String, String, String) =
    val parts = List.newBuilder[String]
    val singleChars = List.newBuilder[String]
    cjkRuns(query).foreach {
      case ("cjk", payload) =>
        if payload.length == 1 then singleChars += payload
        else
          val toks = (0 until payload.length - 1).map(i => payload.substring(i, i + 2))
          parts += "\"" + toks.mkString(" ") + "\""
      case ("ascii", payload) =>
        // ASCII → 单字符 phrase（盲区修复 2026-10-27 孪生）：索引侧对非 CJK 逐
        // 字符交还；非 alnum 字符在 unicode61 下不成 token，两侧同弃。
        val tok = payload.filter(isAsciiAlnum)
        if tok.nonEmpty then parts += "\"" + tok.map(_.toString).mkString(" ") + "\""
      case _ => ()
    }
    val ps = parts.result()
    val andExpr = ps.mkString(" ")
    val orExpr = if ps.length > 1 then ps.mkString(" OR ") else ""
    val sc = singleChars.result()
    val likePattern = if sc.nonEmpty && ps.isEmpty then "%" + sc.mkString("%") + "%" else ""
    (andExpr, orExpr, likePattern)

  // ── JDBC 底座（xerial；TermDb 只读 / SearchIndexService FTS5 同款惯例）──

  private val DdlStatements: Seq[String] = Seq(
    "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)",
    "CREATE TABLE IF NOT EXISTS sessions(" +
      "session_id TEXT PRIMARY KEY, name TEXT, kind TEXT, reason TEXT, " +
      "agent_name TEXT, created_at INTEGER, updated_at INTEGER, " +
      "msg_count INTEGER DEFAULT 0, first_ts INTEGER, last_ts INTEGER)",
    "CREATE TABLE IF NOT EXISTS messages(" +
      "id INTEGER PRIMARY KEY, " +
      "session_id TEXT NOT NULL REFERENCES sessions(session_id), " +
      "ts INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, " +
      "idx_text TEXT NOT NULL, hash TEXT NOT NULL, " +
      "UNIQUE(session_id, ts, role, hash))",
    "CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, ts, id)",
    "CREATE TABLE IF NOT EXISTS attachments(" +
      "id INTEGER PRIMARY KEY, " +
      "session_id TEXT NOT NULL, message_id INTEGER, ts INTEGER, " +
      "kind TEXT NOT NULL, path TEXT NOT NULL, " +
      "source TEXT DEFAULT 'user', name TEXT DEFAULT '', " +
      "UNIQUE(session_id, ts, kind, path))",
    "CREATE INDEX IF NOT EXISTS idx_attachments_kind_ts ON attachments(kind, ts DESC, id DESC)",
    "CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts DESC, id DESC)",
    "CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(" +
      "idx_text, content='messages', content_rowid='id', " +
      "tokenize='unicode61 remove_diacritics 2')",
    // 增量抽取水位（2026-12-17 检索提速批）：每会话一行，记录已处理的主转录指纹、
    // 最后一个压缩快照名、UI 附件全量扫描指纹与 append-only UI 流游标。派生缓存，
    // 可随删重建；旧库缺行时按 sessions.updated_at 做迁移推断（见 extractPayload）。
    "CREATE TABLE IF NOT EXISTS session_ingest(" +
      "session_id TEXT PRIMARY KEY, main_fp TEXT, main_cursor TEXT, compaction_last TEXT, ui_fp TEXT, ui_cursor TEXT)"
  )

  private def runDdl(conn: Connection): Unit =
    val st = conn.createStatement()
    try
      DdlStatements.foreach(s => st.execute(s))
      val cols = scala.collection.mutable.Set.empty[String]
      val rs = st.executeQuery("PRAGMA table_info(attachments)")
      try while rs.next() do cols += rs.getString("name")
      finally rs.close()
      if !cols.contains("source") then st.execute("ALTER TABLE attachments ADD COLUMN source TEXT DEFAULT 'user'")
      if !cols.contains("name") then st.execute("ALTER TABLE attachments ADD COLUMN name TEXT DEFAULT ''")
    finally st.close()

  /** journal 模式 = WAL（python 孪生 DDL 首行；**必须在事务开启前**——xerial 探针实证：事务内报 "cannot change into wal mode"）。 */
  private def setJournalWal(conn: Connection): Unit =
    val st = conn.createStatement()
    try
      val rs = st.executeQuery("PRAGMA journal_mode=WAL")
      try rs.next()
      finally rs.close()
    finally st.close()

  private def openDb(dataRoot: os.Path, readonly: Boolean): Connection =
    val db = dbPathOf(dataRoot)
    if readonly then
      if !os.isFile(db) then throw RecallError(s"read-only history index does not exist: $db")
      val cfg = new org.sqlite.SQLiteConfig()
      cfg.setReadOnly(true)
      val conn = DriverManager.getConnection("jdbc:sqlite:" + db.toString, cfg.toProperties)
      setBusyTimeout(conn)
      conn
    else
      os.makeDir.all(dataRoot / "memory-db")
      val conn = DriverManager.getConnection("jdbc:sqlite:" + db.toString)
      setJournalWal(conn)
      conn.setAutoCommit(false)
      runDdl(conn)
      setBusyTimeout(conn)
      conn

  private def setBusyTimeout(conn: Connection): Unit =
    val st = conn.createStatement()
    try st.execute("PRAGMA busy_timeout=10000")
    finally st.close()

  private def setParam(ps: PreparedStatement, idx: Int, v: Any): Unit = v match
    case null => ps.setObject(idx, null)
    case s: String => ps.setString(idx, s)
    case l: Long => ps.setLong(idx, l)
    case i: Int => ps.setLong(idx, i.toLong)
    case d: Double => ps.setDouble(idx, d)
    case other => ps.setObject(idx, other)

  private def execUpdate(conn: Connection, sql: String, params: Seq[Any] = Nil): Int =
    val ps = conn.prepareStatement(sql)
    try
      params.zipWithIndex.foreach((p, i) => setParam(ps, i + 1, p))
      ps.executeUpdate()
    finally ps.close()

  private def queryOne[A](conn: Connection, sql: String, params: Seq[Any] = Nil)(f: ResultSet => A): Option[A] =
    val ps = conn.prepareStatement(sql)
    try
      params.zipWithIndex.foreach((p, i) => setParam(ps, i + 1, p))
      val rs = ps.executeQuery()
      try if rs.next() then Some(f(rs)) else None
      finally rs.close()
    finally ps.close()

  private def queryAll[A](conn: Connection, sql: String, params: Seq[Any] = Nil)(f: ResultSet => A): List[A] =
    val ps = conn.prepareStatement(sql)
    try
      params.zipWithIndex.foreach((p, i) => setParam(ps, i + 1, p))
      val rs = ps.executeQuery()
      val b = List.newBuilder[A]
      try while rs.next() do b += f(rs)
      finally rs.close()
      b.result()
    finally ps.close()

  private def execDdl(conn: Connection, sql: String): Unit =
    val st = conn.createStatement()
    try st.execute(sql)
    finally st.close()

  // ── 索引（--update / --rebuild 共用主体，脚本 reindex 孪生）────────────

  private def discoverCanvasAskSessions(knownIds: Set[String], dataRoot: os.Path): List[SessionMeta] =
    val sessionsDir = dataRoot / "sessions"
    if !os.isDir(sessionsDir) then Nil
    else
      os.list(sessionsDir)
        .toList
        .collect {
          case p if p.last.startsWith("ask-") && p.last.endsWith(".json") && !p.last.endsWith(".ui.json") =>
            p.last.stripSuffix(".json")
          case p if p.last.startsWith("ask-") && p.last.endsWith(".ui.json") =>
            p.last.stripSuffix(".ui.json")
        }
        .distinct
        .filterNot(knownIds.contains)
        .filter(SessionScope.isMainSession)
        .map { sid =>
          val p =
            if os.isFile(sessionsDir / s"$sid.json") then sessionsDir / s"$sid.json"
            else sessionsDir / s"$sid.ui.json"
          val mt = scala.util.Try(os.mtime(p)).getOrElse(0L)
          SessionMeta(sid, "画布问答", None, mt, mt)
        }

  private final case class FileStat(mtime: Long, size: Long, fp: String)

  private def statOf(p: os.Path): Option[FileStat] =
    if !os.isFile(p) then None
    else
      scala.util.Try {
        val mt = os.mtime(p)
        val sz = os.size(p)
        FileStat(mt, sz, s"$mt:$sz")
      }.toOption

  private final case class IngestState(
    mainFp: Option[String] = None,
    mainCursor: Option[String] = None,
    compactionLast: Option[String] = None,
    uiFp: Option[String] = None,
    uiCursor: Option[String] = None
  )

  private final case class IngestHint(
    existing: Boolean = false,
    hasState: Boolean = false,
    updatedAt: Long = 0L,
    maxTs: Long = 0L,
    state: IngestState = IngestState()
  )

  /**
   * 单会话的**落盘面抽取结果**（纯磁盘读 + 解析，零 DB 写）。
   *
   * 抽取必须在 [[writeLock]] **外**完成（2026-12-14 召回锁争用批）：锁内的慢读点
   * 实测就在读会话 JSON / 压缩快照，生产线程快照里它当持锁者时 48 个通知纤维
   * BLOCKED 在同一把锁上。2026-12-17 检索提速批起改为**增量抽取**：`session_ingest`
   * 水位记主转录指纹 / 压缩快照末名 / UI 流游标，只读新增来源；排查基线里活跃会话
   * 每次落盘重读 347 份压缩快照（697.5MB）+ 57MB UI 文件（单次 6–7s 的根因）。
   */
  private final case class SessionPayload(
    rows: List[MessageRow],
    atts: List[AttachmentRow],
    diskMtime: Long,
    ingest: IngestState
  )

  /** 读每会话的抽取水位 + 现有会话水位（锁外只读连接；失败回落空表=全量抽取）。 */
  private def loadIngestHints(dataRoot: os.Path, sids: Seq[String]): Map[String, IngestHint] =
    val wanted = sids.distinct
    if wanted.isEmpty || !os.isFile(dbPathOf(dataRoot)) then Map.empty
    else
      scala.util
        .Try {
          withConnection(dataRoot, SearchOpts(readonly = true)) { conn =>
            val out = scala.collection.mutable.Map.empty[String, IngestHint]
            wanted.grouped(400).foreach { chunk =>
              val params: Seq[Any] = chunk.map(id => id: Any)
              val ph = chunk.map(_ => "?").mkString(",")
              // session_ingest 是 2026-12-17 新增表：旧库首次入库时表还不存在（DDL 在写入段才
              // 创建），此时仍要读 sessions/MAX(ts) 以便走旧库迁移水位（不重读旧压缩/ui）。
              val ingestSql =
                s"SELECT session_id, main_fp, main_cursor, compaction_last, ui_fp, ui_cursor FROM session_ingest " +
                  s"WHERE session_id IN ($ph)"
              scala.util
                .Try {
                  queryAll(conn, ingestSql, params) { rs =>
                    def opt(i: Int): Option[String] = Option(rs.getString(i)).filter(_.nonEmpty)
                    rs.getString(1) -> IngestState(opt(2), opt(3), opt(4), opt(5), opt(6))
                  }
                }
                .toOption
                .getOrElse(Nil)
                .foreach { case (sid, st) =>
                  out(sid) = IngestHint(hasState = true, state = st)
                }
              val sessSql = s"SELECT session_id, updated_at FROM sessions WHERE session_id IN ($ph)"
              queryAll(conn, sessSql, params) { rs => rs.getString(1) -> rs.getLong(2) }.foreach { case (sid, upd) =>
                val prev = out.getOrElse(sid, IngestHint())
                out(sid) = prev.copy(existing = true, updatedAt = upd)
              }
              val maxSql =
                s"SELECT session_id, MAX(ts) FROM messages WHERE session_id IN ($ph) GROUP BY session_id"
              queryAll(conn, maxSql, params) { rs => rs.getString(1) -> rs.getLong(2) }.foreach { case (sid, mt) =>
                out.get(sid).foreach(h => out(sid) = h.copy(maxTs = mt))
              }
            }
            out.toMap
          }
        }
        .getOrElse(Map.empty)

  // ── UI 附件增量源（db append-only 流；无流时回落 .ui.json 全量扫描）──────────

  private final case class UiCursor(shard: Int, offset: Long, anchor: Long)

  private def parseUiCursor(raw: String): Option[UiCursor] =
    raw.split(":", 3) match
      case Array(a, b, c) =>
        for sh <- a.toIntOption; off <- b.toLongOption; an <- c.toLongOption yield UiCursor(sh, off, an)
      case _ => None
  private def renderUiCursor(c: UiCursor): String = s"${c.shard}:${c.offset}:${c.anchor}"

  private def listUiStreamShards(dataRoot: os.Path, sid: String): List[(Int, os.Path)] =
    val dir = dataRoot / "db" / "sessions" / sid
    if !os.isDir(dir) then Nil
    else
      os.list(dir)
        .toList
        .flatMap { p =>
          val n = p.last
          if n.startsWith("ui.") && n.endsWith(".jsonl") then
            n.stripPrefix("ui.").stripSuffix(".jsonl").toIntOption.map(sh => sh -> p)
          else None
        }
        .sortBy(_._1)

  private def readFileFrom(path: os.Path, offset: Long): Array[Byte] =
    val raf = new java.io.RandomAccessFile(path.toNIO.toFile, "r")
    try
      val len = raf.length()
      val start = math.max(0L, math.min(offset, len))
      val remaining = len - start
      if remaining <= 0L || remaining > Int.MaxValue then Array.emptyByteArray
      else
        raf.seek(start)
        val buf = new Array[Byte](remaining.toInt)
        raf.readFully(buf)
        buf
    finally raf.close()

  /** 从游标（分片号 + 字节偏移 + 时间锚）读 append-only UI 流增量；只消费完整行。 */
  private def readUiStream(
    dataRoot: os.Path,
    sid: String,
    start: UiCursor,
    out: scala.collection.mutable.ListBuffer[AttachmentRow]
  ): (UiCursor, Int) =
    val shards = listUiStreamShards(dataRoot, sid)
    var curShard = start.shard
    var curOffset = start.offset
    var anchor = start.anchor
    var frames = 0
    shards.filter(_._1 >= start.shard).foreach { case (n, path) =>
      val size = scala.util.Try(os.size(path)).getOrElse(0L)
      val from = if n == start.shard then math.max(0L, math.min(start.offset, size)) else 0L
      val bytes = readFileFrom(path, from)
      var lineStart = 0
      var i = 0
      while i < bytes.length do
        if bytes(i) == '\n'.toByte then
          val line = new String(bytes, lineStart, i - lineStart, java.nio.charset.StandardCharsets.UTF_8)
          if line.trim.nonEmpty then
            io.circe.parser.parse(line).toOption.foreach { env =>
              val kind = env.hcursor.downField("kind").as[String].toOption.getOrElse("")
              if kind.isEmpty || kind == "message.append" then
                env.hcursor.downField("payload").focus.foreach { payload =>
                  anchor = extractUiAttachmentsFromFrame(payload, anchor, out)
                  frames += 1
                }
            }
          lineStart = i + 1
        i += 1
      curShard = n
      curOffset = from + lineStart.toLong
    }
    (UiCursor(curShard, curOffset, anchor), frames)

  private def extractUiAttachments(
    dataRoot: os.Path,
    sid: String,
    prev: IngestState,
    hint: IngestHint,
    uiStat: Option[FileStat],
    out: scala.collection.mutable.ListBuffer[AttachmentRow]
  ): (Option[String], Option[String]) =
    val uiFpNow = uiStat.map(_.fp)
    val uiPath = dataRoot / "sessions" / s"$sid.ui.json"
    val shards = listUiStreamShards(dataRoot, sid)
    val legacyMigration = hint.existing && !hint.hasState && prev.uiCursor.isEmpty && prev.uiFp.isEmpty
    if shards.isEmpty then
      // 旧部署/测试：无 db append 流 ⇒ .ui.json 指纹变化才全量扫描（unchanged 零 IO）。
      val changed = uiStat.isDefined && prev.uiFp != uiFpNow
      val migrationSkip = legacyMigration && uiStat.exists(_.mtime <= hint.updatedAt)
      if changed && !migrationSkip then scanUiFileFull(uiPath, out)
      (uiFpNow, None)
    else
      val last = shards.last
      def lastSize = scala.util.Try(os.size(last._2)).getOrElse(0L)
      def seedEnd: (Option[String], Option[String]) =
        (uiFpNow, Some(renderUiCursor(UiCursor(last._1, lastSize, hint.maxTs))))
      prev.uiCursor.flatMap(parseUiCursor) match
        case Some(cur) =>
          val (cur2, frames) = readUiStream(dataRoot, sid, cur, out)
          val latestMtime = scala.util.Try(os.mtime(last._2)).getOrElse(0L)
          val streamBehind = uiStat.exists(s => s.mtime > latestMtime + 5000L)
          if frames == 0 && streamBehind && prev.uiFp != uiFpNow then scanUiFileFull(uiPath, out)
          (uiFpNow, Some(renderUiCursor(cur2)))
        case None if legacyMigration =>
          // 旧库迁移（有会话行但无 session_ingest 行）：旧库已全量扫过历史 .ui.json，
          // 未变直接落在流尾（零重读）；已变只补读 updated_at 之后写过的分片。
          val streamChanged = shards.exists { case (_, p) =>
            scala.util.Try(os.mtime(p)).getOrElse(0L) > hint.updatedAt
          }
          val uiChanged = uiStat.exists(_.mtime > hint.updatedAt) || streamChanged
          if !uiChanged then seedEnd
          else
            val cutoff = hint.updatedAt - 1000L
            val startShard =
              shards.find { case (_, p) => scala.util.Try(os.mtime(p)).getOrElse(0L) > cutoff }.getOrElse(last)
            val (cur2, frames) = readUiStream(dataRoot, sid, UiCursor(startShard._1, 0L, hint.maxTs), out)
            if frames > 0 then (uiFpNow, Some(renderUiCursor(cur2)))
            else
              scanUiFileFull(uiPath, out)
              seedEnd
        case None if hint.hasState =>
          // 已有水位但此前无流（或游标未建立）：从首个分片补读增量帧。
          val (cur2, _) = readUiStream(dataRoot, sid, UiCursor(shards.head._1, 0L, hint.maxTs), out)
          (uiFpNow, Some(renderUiCursor(cur2)))
        case None =>
          // 全新会话：.ui.json 全量扫描为准，随后游标落在流尾（后续只读增量帧）。
          if os.isFile(uiPath) then scanUiFileFull(uiPath, out)
          else readUiStream(dataRoot, sid, UiCursor(shards.head._1, 0L, hint.maxTs), out)
          seedEnd

  // ── 主转录字节级增量扫描（2026-12-17 提速批：活跃会话每落一条消息都重写整个
  // `sid.json`；旧实现每次通知整份 circe 逐元素重解析，实测 4k 条≈1.9s。这里记录
  // 已处理前缀「字节长 + SHA-256」，指纹变化时校验前缀并按字节游标只解析新增尾部
  // 元素，前缀不符（压缩重写等）自动回退全量扫描；坏档语义不变（整份丢弃）。）────

  private final class MalformedByte extends RuntimeException(null, null, false, false)

  private final class ByteCursor(in: java.io.InputStream, startPos: Long):
    private val buf = new Array[Byte](64 * 1024)
    private var idx = 0
    private var len = 0
    private var pushed = -2
    var pos: Long = startPos

    def read(): Int =
      if pushed != -2 then
        val c = pushed
        pushed = -2
        pos += 1
        c
      else if idx < len then
        val c = buf(idx) & 0xff
        idx += 1
        pos += 1
        c
      else
        len = in.read(buf)
        idx = 0
        if len <= 0 then
          len = 0
          -1
        else
          val c = buf(0) & 0xff
          idx = 1
          pos += 1
          c

    def unread(c: Int): Unit =
      if c != -1 then
        pushed = c
        pos -= 1

  private def isWsByte(c: Int): Boolean = c == 32 || c == 10 || c == 13 || c == 9

  private def skipWsBytes(cur: ByteCursor): Unit =
    var c = cur.read()
    while isWsByte(c) do c = cur.read()
    cur.unread(c)

  private def readElementBytes(cur: ByteCursor, c0: Int): Array[Byte] =
    val out = new java.io.ByteArrayOutputStream()
    def copyString(): Unit =
      out.write(34) // '"'
      var esc = false
      var done = false
      while !done do
        val ch = cur.read()
        if ch == -1 then throw new MalformedByte
        out.write(ch)
        if esc then esc = false
        else if ch == 92 then esc = true // '\\'
        else if ch == 34 then done = true // '"'
    if c0 == 34 then copyString()
    else if c0 == 123 || c0 == 91 then // '{' | '['
      out.write(c0)
      var depth = 1
      while depth > 0 do
        val ch = cur.read()
        if ch == -1 then throw new MalformedByte
        if ch == 34 then copyString()
        else
          out.write(ch)
          if ch == 123 || ch == 91 then depth += 1
          else if ch == 125 || ch == 93 then depth -= 1
    else
      var ch = c0
      while ch != -1 && !isWsByte(ch) && ch != 44 && ch != 93 do
        out.write(ch)
        ch = cur.read()
      cur.unread(ch)
    out.toByteArray

  private final case class MainCursor(bytes: Long, hash: String)

  private def parseMainCursor(raw: String): Option[MainCursor] =
    raw.split(":", 2) match
      case Array(b, h) if h.nonEmpty => b.toLongOption.filter(_ > 0L).map(MainCursor(_, h))
      case _ => None

  private def prefixHash(path: os.Path, len: Long): Option[String] =
    if len <= 0L then None
    else
      scala.util.Try {
        val in = java.nio.file.Files.newInputStream(path.toNIO)
        try
          val md = MessageDigest.getInstance("SHA-256")
          val buf = new Array[Byte](65536)
          var rem = len
          while rem > 0L do
            val want = math.min(buf.length.toLong, rem).toInt
            val n = in.read(buf, 0, want)
            if n <= 0 then throw new java.io.IOException("short read")
            md.update(buf, 0, n)
            rem -= n
          md.digest().map(b => f"${b & 0xff}%02x").mkString
        finally in.close()
      }.toOption

  private final case class MainFullScan(
    ok: Boolean,
    cursor: Option[String],
    rows: List[MessageRow],
    atts: List[AttachmentRow]
  )

  private def readMainFull(mainPath: os.Path): MainFullScan =
    val tmpRows = scala.collection.mutable.ListBuffer.empty[MessageRow]
    val tmpAtts = scala.collection.mutable.ListBuffer.empty[AttachmentRow]
    var in: java.io.InputStream = null
    try
      in = java.nio.file.Files.newInputStream(mainPath.toNIO)
      val cur = new ByteCursor(in, 0L)
      var c = cur.read()
      if c == 0xef then
        val b2 = cur.read()
        val b3 = cur.read()
        if b2 == 0xbb && b3 == 0xbf then c = cur.read() else throw new MalformedByte
      while isWsByte(c) do c = cur.read()
      if c != 91 then throw new MalformedByte // '['
      var done = false
      var allowClose = true
      var lastEnd = -1L
      var count = 0
      while !done do
        skipWsBytes(cur)
        val nxt = cur.read()
        if nxt == -1 || nxt == 44 then throw new MalformedByte // EOF or leading comma
        else if nxt == 93 then // ']'
          if !allowClose then throw new MalformedByte
          done = true
        else
          cur.unread(nxt)
          val first = cur.read()
          val raw = readElementBytes(cur, first)
          val j = io.circe.parser.parse(new String(raw, java.nio.charset.StandardCharsets.UTF_8)) match
            case Right(j) => j
            case Left(_) => throw new MalformedByte
          extractOneMessage(j, tmpRows, tmpAtts)
          lastEnd = cur.pos
          count += 1
          skipWsBytes(cur)
          val sep = cur.read()
          if sep == 44 then allowClose = false
          else if sep == 93 then done = true
          else throw new MalformedByte
      skipWsBytes(cur)
      if cur.read() != -1 then throw new MalformedByte
      val cursor =
        if count > 0 && lastEnd > 0 then prefixHash(mainPath, lastEnd).map(h => s"$lastEnd:$h")
        else None
      MainFullScan(true, cursor, tmpRows.toList, tmpAtts.toList)
    catch
      case _: MalformedByte => MainFullScan(false, None, Nil, Nil)
      case scala.util.control.NonFatal(_) => MainFullScan(false, None, Nil, Nil)
    finally
      if in != null then
        try in.close()
        catch case _: Throwable => ()

  /** 前缀校验通过后只解析新增尾部元素；None = 回退全量扫描（压缩重写/结构异常）。 */
  private def readMainTail(
    mainPath: os.Path,
    pc: MainCursor,
    size: Long
  ): Option[(Option[String], List[MessageRow], List[AttachmentRow])] =
    if pc.bytes <= 0L || pc.bytes > size then None
    else
      prefixHash(mainPath, pc.bytes) match
        case Some(h) if h == pc.hash =>
          var ch: java.nio.channels.FileChannel = null
          var in: java.io.InputStream = null
          try
            ch = java.nio.channels.FileChannel.open(mainPath.toNIO, java.nio.file.StandardOpenOption.READ)
            ch.position(pc.bytes)
            in = java.nio.channels.Channels.newInputStream(ch)
            val cur = new ByteCursor(in, pc.bytes)
            skipWsBytes(cur)
            val nxt = cur.read()
            if nxt == 93 then // ']' —— 前缀之后无新元素
              skipWsBytes(cur)
              if cur.read() == -1 then Some((Some(s"${pc.bytes}:${pc.hash}"), Nil, Nil)) else None
            else if nxt == 44 then // ','
              val tmpRows = scala.collection.mutable.ListBuffer.empty[MessageRow]
              val tmpAtts = scala.collection.mutable.ListBuffer.empty[AttachmentRow]
              var done = false
              var lastEnd = -1L
              while !done do
                skipWsBytes(cur)
                val c0 = cur.read()
                if c0 == -1 || c0 == 93 then throw new MalformedByte // trailing comma / EOF
                else
                  cur.unread(c0)
                  val first = cur.read()
                  val raw = readElementBytes(cur, first)
                  val j = io.circe.parser.parse(new String(raw, java.nio.charset.StandardCharsets.UTF_8)) match
                    case Right(j) => j
                    case Left(_) => throw new MalformedByte
                  extractOneMessage(j, tmpRows, tmpAtts)
                  lastEnd = cur.pos
                  skipWsBytes(cur)
                  val sep = cur.read()
                  if sep == 44 then ()
                  else if sep == 93 then done = true
                  else throw new MalformedByte
              skipWsBytes(cur)
              if cur.read() != -1 then throw new MalformedByte
              val newCur =
                if lastEnd > 0 then prefixHash(mainPath, lastEnd).map(h => s"$lastEnd:$h")
                else None
              Some((newCur, tmpRows.toList, tmpAtts.toList))
            else None
          catch case scala.util.control.NonFatal(_) => None
          finally
            if in != null then
              try in.close()
              catch case _: Throwable => ()
            if ch != null then
              try ch.close()
              catch case _: Throwable => ()
        case _ => None

  private def extractPayload(
    dataRoot: os.Path,
    sid: String,
    hint: IngestHint = IngestHint()
  ): SessionPayload =
    val baseRows = scala.collection.mutable.ListBuffer.empty[MessageRow]
    val baseAtts = scala.collection.mutable.ListBuffer.empty[AttachmentRow]
    val prev = hint.state
    val sessionsDir = dataRoot / "sessions"
    val mainPath = sessionsDir / s"$sid.json"
    val mainStat = statOf(mainPath)
    val mainFp = mainStat.map(_.fp)
    // 主转录指纹（mtime:size）变化才读；无历史水位（旧库迁移）时首读一次建立指纹。
    val shouldReadMain = mainStat.isDefined && prev.mainFp != mainFp
    val newMainCursor =
      if shouldReadMain then
        val stat = mainStat.get
        val tailRes = prev.mainCursor
          .flatMap(parseMainCursor)
          .flatMap(pc => readMainTail(mainPath, pc, stat.size))
        tailRes match
          case Some((curOpt, r, a)) =>
            baseRows ++= r
            baseAtts ++= a
            curOpt.orElse(prev.mainCursor)
          case None =>
            val full = readMainFull(mainPath)
            if full.ok then
              baseRows ++= full.rows
              baseAtts ++= full.atts
            full.cursor
      else prev.mainCursor
    val compDir = sessionsDir / sid / "compaction"
    val compNames =
      if os.isDir(compDir) then os.list(compDir).toList.map(_.last).filter(_.endsWith("-before.json")).sorted
      else Nil
    val compToRead = prev.compactionLast match
      case Some(last) => compNames.filter(_ > last)
      case None if hint.hasState => compNames
      case None if hint.existing =>
        compNames.filter(n => statOf(compDir / n).exists(_.mtime > hint.updatedAt))
      case None => compNames
    compToRead.foreach { name =>
      val tmpRows = scala.collection.mutable.ListBuffer.empty[MessageRow]
      val tmpAtts = scala.collection.mutable.ListBuffer.empty[AttachmentRow]
      val ok = JsonArrayStream.foreach(compDir / name) { m => extractOneMessage(m, tmpRows, tmpAtts) }
      if ok then
        baseRows ++= tmpRows
        baseAtts ++= tmpAtts
    }
    val newCompactionLast = compNames.lastOption.orElse(prev.compactionLast)
    val uiPath = sessionsDir / s"$sid.ui.json"
    val uiStat = statOf(uiPath)
    val (uiFp, uiCursor) = extractUiAttachments(dataRoot, sid, prev, hint, uiStat, baseAtts)
    val atts = baseAtts.toList.distinctBy(a => (a.ts, a.kind, a.path))
    val compMtime =
      if os.isDir(compDir) then scala.util.Try(os.mtime(compDir)).getOrElse(0L) else 0L
    val uiShardMtime = listUiStreamShards(dataRoot, sid).lastOption
      .map { case (_, p) => scala.util.Try(os.mtime(p)).getOrElse(0L) }
      .getOrElse(0L)
    val diskMtime = List(
      mainStat.map(_.mtime).getOrElse(0L),
      uiStat.map(_.mtime).getOrElse(0L),
      compMtime,
      uiShardMtime
    ).max
    SessionPayload(
      baseRows.toList,
      atts,
      diskMtime,
      IngestState(mainFp, newMainCursor, newCompactionLast, uiFp, uiCursor)
    )
  end extractPayload

  private def persistIngest(conn: Connection, sid: String, ingest: IngestState): Unit =
    execUpdate(
      conn,
      "INSERT INTO session_ingest(session_id,main_fp,main_cursor,compaction_last,ui_fp,ui_cursor) " +
        "VALUES(?,?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET main_fp=excluded.main_fp, " +
        "main_cursor=excluded.main_cursor, compaction_last=excluded.compaction_last, " +
        "ui_fp=excluded.ui_fp, ui_cursor=excluded.ui_cursor",
      Seq(
        sid,
        ingest.mainFp.orNull,
        ingest.mainCursor.orNull,
        ingest.compactionLast.orNull,
        ingest.uiFp.orNull,
        ingest.uiCursor.orNull
      )
    )

  /** 抽取结果落库（**必须在 [[writeLock]] 内**：单写者 + 单一事务不变）。 */
  private def writeOneSession(
    conn: Connection,
    s: SessionMeta,
    kind: String,
    reason: String,
    payload: SessionPayload,
    incrementalFts: Boolean
  ): (Int, Int) =
    val rows = payload.rows
    val atts = payload.atts
    val effectiveUpdatedAt = math.max(s.updatedAt, payload.diskMtime)
    if rows.isEmpty && atts.isEmpty then
      persistIngest(conn, s.id, payload.ingest)
      execUpdate(
        conn,
        "UPDATE sessions SET updated_at = MAX(updated_at, ?) WHERE session_id = ?",
        Seq(java.lang.Long.valueOf(effectiveUpdatedAt), s.id)
      )
      (0, 0)
    else
      val firstTs = if rows.nonEmpty then rows.map(_.ts).min else atts.map(_.ts).min
      val lastTs = if rows.nonEmpty then rows.map(_.ts).max else atts.map(_.ts).max
      execUpdate(
        conn,
        "INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?) " +
          "ON CONFLICT(session_id) DO UPDATE SET name=excluded.name, kind=excluded.kind, " +
          "reason=excluded.reason, agent_name=excluded.agent_name, created_at=excluded.created_at, " +
          "updated_at=MAX(sessions.updated_at, excluded.updated_at), " +
          "first_ts=CASE WHEN sessions.first_ts IS NULL THEN excluded.first_ts " +
          "WHEN excluded.first_ts IS NULL THEN sessions.first_ts ELSE MIN(sessions.first_ts, excluded.first_ts) END, " +
          "last_ts=CASE WHEN sessions.last_ts IS NULL THEN excluded.last_ts " +
          "WHEN excluded.last_ts IS NULL THEN sessions.last_ts ELSE MAX(sessions.last_ts, excluded.last_ts) END",
        Seq(
          s.id,
          s.name,
          kind,
          reason,
          s.agentName.orNull,
          java.lang.Long.valueOf(s.createdAt),
          java.lang.Long.valueOf(effectiveUpdatedAt),
          java.lang.Long.valueOf(rows.length.toLong),
          java.lang.Long.valueOf(firstTs),
          java.lang.Long.valueOf(lastTs)
        )
      )
      persistIngest(conn, s.id, payload.ingest)
      val existingMaxTs =
        queryOne(conn, "SELECT COALESCE(MAX(ts), -1) m FROM messages WHERE session_id=?", Seq(s.id))(_.getLong("m"))
          .getOrElse(-1L)
      val existingAttMaxTs =
        queryOne(conn, "SELECT COALESCE(MAX(ts), -1) m FROM attachments WHERE session_id=?", Seq(s.id))(_.getLong("m"))
          .getOrElse(-1L)
      val deltaRows = if existingMaxTs < 0L then rows else rows.filter(_.ts >= existingMaxTs)
      val deltaAtts = if existingAttMaxTs < 0L then atts else atts.filter(_.ts >= existingAttMaxTs)
      var nNew = 0
      deltaRows.foreach { case MessageRow(role, ts, text) =>
        val idxText = cjkBigramText(text)
        val hash = sha116(text)
        val ins = execUpdate(
          conn,
          "INSERT OR IGNORE INTO messages(session_id,ts,role,text,idx_text,hash) VALUES(?,?,?,?,?,?)",
          Seq(s.id, java.lang.Long.valueOf(ts), role, text, idxText, hash)
        )
        if ins > 0 then
          nNew += ins
          if incrementalFts then
            queryOne(
              conn,
              "SELECT id FROM messages WHERE session_id=? AND ts=? AND role=? AND hash=?",
              Seq(s.id, java.lang.Long.valueOf(ts), role, hash)
            )(_.getLong("id")).foreach { rowId =>
              execUpdate(
                conn,
                "INSERT INTO messages_fts(rowid, idx_text) VALUES(?, ?)",
                Seq(java.lang.Long.valueOf(rowId), idxText)
              )
            }
      }
      deltaAtts.foreach { case AttachmentRow(ts, akind, apath, asource, aname) =>
        val mid = queryOne(
          conn,
          "SELECT id FROM messages WHERE session_id=? AND ts=? AND role='user' ORDER BY id LIMIT 1",
          Seq(s.id, java.lang.Long.valueOf(ts))
        )(_.getLong("id"))
        execUpdate(
          conn,
          "INSERT OR IGNORE INTO attachments(session_id,message_id,ts,kind,path,source,name) VALUES(?,?,?,?,?,?,?)",
          Seq(s.id, mid.map(java.lang.Long.valueOf).orNull, java.lang.Long.valueOf(ts), akind, apath, asource, aname)
        )
      }
      if nNew > 0 || existingMaxTs < 0L then
        val cnt =
          queryOne(conn, "SELECT COUNT(*) c FROM messages WHERE session_id=?", Seq(s.id))(_.getLong("c")).getOrElse(0L)
        execUpdate(conn, "UPDATE sessions SET msg_count=? WHERE session_id=?", Seq(java.lang.Long.valueOf(cnt), s.id))
      (nNew, atts.length)

  /**
   * 锁外：为一批 sid 生成入库计划（`_index.json` 一次读、各会话文件抽取完成，零 DB 写）。
   * 排除面与分类规则逐条沿用既有口径（`upsertSession` 单会话语义不变）。
   */
  private def planUpserts(
    dataRoot: os.Path,
    sids: Seq[String]
  ): List[(SessionMeta, String, String, SessionPayload)] =
    val wanted =
      sids.distinct.filter(sid => SessionScope.isMainSession(sid) && !ExcludeIdPrefixes.exists(sid.startsWith))
    if wanted.isEmpty || !os.isFile(dbPathOf(dataRoot)) then Nil
    else
      val hints = loadIngestHints(dataRoot, wanted)
      val idxSessions = scala.util.Try(loadIndex(dataRoot)).getOrElse(Nil)
      val byId = idxSessions.iterator.map(m => m.id -> m).toMap
      wanted.flatMap { sid =>
        val hint = hints.getOrElse(sid, IngestHint())
        byId.get(sid) match
          case Some(meta) =>
            classifySessions(List(meta), dataRoot).headOption.flatMap { c =>
              c.kind.map(k => (meta, k, c.reason, extractPayload(dataRoot, meta.id, hint)))
            }
          case None if sid.startsWith("ask-") =>
            val p = dataRoot / "sessions" / s"$sid.json"
            val mt = scala.util.Try(os.mtime(p)).getOrElse(System.currentTimeMillis())
            Some(
              (
                SessionMeta(sid, "画布问答", None, mt, mt),
                "canvas-ask",
                "画布问答会话",
                extractPayload(dataRoot, sid, hint)
              )
            )
          case None => None
      }.toList

  def upsertSession(dataRoot: os.Path, sid: String): Unit = upsertSessions(dataRoot, Seq(sid))

  /**
   * 批量增量入库（2026-12-14 召回锁争用批）：锁外抽取全部会话，锁内**一次加锁 + 一次开库
   * 连接**写完整批。
   *
   * 为什么批量而不是逐个：单次 upsert 的锁内成本主要是开库（DDL/PRAGMA）与提交，实测
   * ≈17ms；48 个会话同时落盘时逐个走锁 = 48 次排队 ≈0.8s（并发通知压测：max 788ms）。
   * 合批后同一批只换一次锁 ⇒ 别的读者（UI 历史加载腿 `queryChatSearch`）最多等一批。
   * 每个会话仍各自提交（一个会话失败不影响同批其它会话，与原逐个写入的失败面一致）。
   */
  def upsertSessions(dataRoot: os.Path, sids: Seq[String]): Unit =
    val planned = planUpserts(dataRoot, sids)
    if planned.nonEmpty then
      writeLock.synchronized {
        val conn = openDb(dataRoot, readonly = false)
        try
          var firstError: Option[Throwable] = None
          planned.foreach { case (meta, kind, reason, payload) =>
            try
              writeOneSession(conn, meta, kind, reason, payload, incrementalFts = true)
              conn.commit()
            catch
              case e: Throwable =>
                try conn.rollback()
                catch case _: Throwable => ()
                if firstError.isEmpty then firstError = Some(e)
          }
          firstError.foreach(e => throw e)
        finally conn.close()
      }

  def update(dataRoot: os.Path, source: String = "manual", rebuild: Boolean = false): UpdateStats =
    os.makeDir.all(dataRoot / "memory-db")
    updateLock.synchronized {
      // 2026-12-16 启动 OOM 批：全量入库不再「先把全部会话 payload 抽进一个
      // List 再落库」（实测 997 个索引会话 / 1.7GB 文本 + 284MB ui 历史 ⇒ 堆顶到
      // 数 GB）。改按批抽 + 批内落库：磁盘读仍在 writeLock **外**（保持 2026-12-14
      // 锁争用批的成果），每批只保留 UpdateBatchSize 个会话的 payload，批间让出
      // writeLock 给增量通知；update 家族之间由 updateLock 串行。
      val classified = classifySessions(loadIndex(dataRoot), dataRoot)
      val knownIds = classified.map(_.meta.id).toSet
      val canvasAsks = discoverCanvasAskSessions(knownIds, dataRoot)
      val ingestHints =
        if rebuild then Map.empty[String, IngestHint]
        else
          loadIngestHints(
            dataRoot,
            classified.flatMap(c => c.kind.map(_ => c.meta.id)) ++ canvasAsks.map(_.id)
          )
      var nSessions = 0
      var nMessages = 0
      var nAttachments = 0
      var nExcluded = 0
      val byKind = scala.collection.mutable.Map.empty[String, Int]
      val manifest = List.newBuilder[Json]
      val conn = DriverManager.getConnection("jdbc:sqlite:" + dbPathOf(dataRoot).toString)
      try
        setJournalWal(conn)
        conn.setAutoCommit(false)
        // 建表 /（rebuild 时）DROP 在独立锁段提交：此后每批只做自己的写事务。
        writeLock.synchronized {
          try
            // 脚本 open_db 语义：每次打开即建表（幂等 IF NOT EXISTS）——--update 与
            // --rebuild 都走同一份 DDL。
            runDdl(conn)
            if rebuild then
              execDdl(conn, "DROP TABLE IF EXISTS messages_fts")
              execDdl(conn, "DROP TABLE IF EXISTS attachments")
              execDdl(conn, "DROP TABLE IF EXISTS messages")
              execDdl(conn, "DROP TABLE IF EXISTS session_ingest")
              execDdl(conn, "DROP TABLE IF EXISTS sessions")
              runDdl(conn)
            conn.commit()
          catch
            case e: Throwable =>
              try conn.rollback()
              catch case _: Throwable => ()
              throw e
        }

        def inWriteLock(body: => Unit): Unit =
          writeLock.synchronized {
            try
              body
              conn.commit()
            catch
              case e: Throwable =>
                try conn.rollback()
                catch case _: Throwable => ()
                throw e
          }
        def inWriteLockReturn[A](body: => A): A =
          writeLock.synchronized {
            try
              val out = body
              conn.commit()
              out
            catch
              case e: Throwable =>
                try conn.rollback()
                catch case _: Throwable => ()
                throw e
          }

        // ── 会话分批：锁外抽取（仅 kind=Some 才需要 payload），锁内落库 ──
        classified.grouped(UpdateBatchSize).foreach { batch =>
          val pending = batch.map(c =>
            (
              c,
              c.kind.map(k => (k, extractPayload(dataRoot, c.meta.id, ingestHints.getOrElse(c.meta.id, IngestHint()))))
            )
          )
          def record(c: Classified, payloadOpt: Option[(String, SessionPayload)]): Unit =
            val Classified(s, kind, reason) = c
            val base = JsonObject(
              "id" -> Json.fromString(s.id),
              "name" -> Json.fromString(s.name.take(80)),
              "kind" -> kind.asJson,
              "reason" -> Json.fromString(reason)
            )
            kind match
              case None =>
                nExcluded += 1
                manifest += Json.fromJsonObject(base)
              case Some(_) =>
                val (k, payload) = payloadOpt.get
                val (nNew, nAtt) = writeOneSession(conn, s, k, reason, payload, incrementalFts = true)
                if nNew == 0 && nAtt == 0 && queryOne(
                    conn,
                    "SELECT COUNT(*) c FROM messages WHERE session_id=?",
                    Seq(s.id)
                  )(_.getLong("c")).getOrElse(0L) == 0L
                then
                  nExcluded += 1
                  manifest += Json.fromJsonObject(base.add("note", Json.fromString("0 条可收录消息（空/纯工件）")))
                else
                  nSessions += 1
                  nMessages += nNew
                  nAttachments += nAtt
                  byKind(k) = byKind.getOrElse(k, 0) + 1
                  manifest += Json.fromJsonObject(base.add("indexed_messages", Json.fromInt(nNew)))
          if pending.exists(_._2.isDefined) then
            inWriteLock {
              pending.foreach { case (c, p) => record(c, p) }
            }
          else pending.foreach { case (c, p) => record(c, p) }
        }

        // ── 画布问答会话：同批语义 ──
        canvasAsks.grouped(UpdateBatchSize).foreach { batch =>
          val payloads = batch.map(s => (s, extractPayload(dataRoot, s.id, ingestHints.getOrElse(s.id, IngestHint()))))
          inWriteLock {
            payloads.foreach { case (s, payload) =>
              val (nNew, nAtt) =
                writeOneSession(conn, s, "canvas-ask", "画布问答会话", payload, incrementalFts = true)
              if nNew > 0 || nAtt > 0 then byKind("canvas-ask") = byKind.getOrElse("canvas-ask", 0) + 1
            }
          }
        }

        val (stats, manifestJson) = inWriteLockReturn {
          val nowIso = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss"))
          execUpdate(conn, "INSERT OR REPLACE INTO meta VALUES('schema_version',?)", Seq(String.valueOf(SchemaVersion)))
          execUpdate(conn, "INSERT OR REPLACE INTO meta VALUES('last_update',?)", Seq(nowIso))
          execUpdate(conn, "INSERT OR REPLACE INTO meta VALUES('last_update_source',?)", Seq(source))
          // external-content FTS5 同步：新消息已在写入路径逐行进 FTS（incrementalFts=true）；
          // 仅在计数不一致（旧库漂移/外部改动）时全量重建，避免每次 update 重导全表。
          val ftsBroken = queryOne(
            conn,
            "SELECT (SELECT COUNT(*) FROM messages) - (SELECT COUNT(*) FROM messages_fts) d"
          )(_.getLong("d")).getOrElse(0L) != 0L
          if rebuild || ftsBroken then execDdl(conn, "INSERT INTO messages_fts(messages_fts) VALUES('rebuild')")
          val totalMessages = queryOne(conn, "SELECT COUNT(*) c FROM messages")(_.getLong("c")).getOrElse(0L)
          val totalAttachments = queryOne(conn, "SELECT COUNT(*) c FROM attachments")(_.getLong("c")).getOrElse(0L)
          val statsJson = Json.obj(
            "sessions" -> Json.fromInt(nSessions),
            "messages" -> Json.fromInt(nMessages),
            "attachments" -> Json.fromInt(nAttachments),
            "excluded" -> Json.fromInt(nExcluded),
            "by_kind" -> Json.obj(byKind.toSeq.map { case (k, v) => k -> Json.fromInt(v) }*)
          )
          val mf = Json.obj(
            "schema_version" -> Json.fromInt(SchemaVersion),
            "last_update_source" -> Json.fromString(source),
            "stats" -> statsJson,
            "sessions" -> Json.fromValues(manifest.result())
          )
          (
            UpdateStats(nSessions, nMessages, nAttachments, nExcluded, byKind.toMap, totalMessages, totalAttachments),
            mf
          )
        }
        // manifest 落盘同样出临界区（内容只由 stats 决定，原子写 + 覆盖与原先一致）。
        os.write.over(manifestPathOf(dataRoot), manifestJson.spaces2)
        stats
      finally conn.close()
    }

  // ── 检索（脚本 search/fts_search/like_search/neighbors/attachments_for 孪生）──

  private final case class PreHit(
    id: Long,
    sessionId: String,
    ts: Long,
    role: String,
    text: String,
    sessionName: String,
    kind: String,
    score: Double
  )

  private def recencyOn(opts: SearchOpts): Boolean =
    !opts.noRecency && opts.tau > 0 && opts.since.isEmpty && opts.until.isEmpty

  private def filtersSql(opts: SearchOpts): (String, Seq[Any]) =
    val sql = new StringBuilder
    val params = List.newBuilder[Any]
    opts.role.foreach { r =>
      sql.append(" AND m.role=?"); params += r
    }
    opts.sessionIdPrefix.foreach { s =>
      sql.append(" AND m.session_id LIKE ?"); params += (s + "%")
    }
    opts.since.foreach { s =>
      sql.append(" AND m.ts>=?"); params += java.lang.Long.valueOf(parseTimeMs(s))
    }
    opts.until.foreach { u =>
      sql.append(" AND m.ts<=?"); params += java.lang.Long.valueOf(parseTimeMs(u))
    }
    (sql.result(), params.result())

  private def ftsSearch(conn: Connection, opts: SearchOpts, matchExpr: String, limit: Int): List[PreHit] =
    val (extra, eparams) = filtersSql(opts)
    val sql =
      "SELECT m.id, m.session_id, m.ts, m.role, m.text, s.name sname, s.kind, bm25(messages_fts) score " +
        "FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid " +
        s"JOIN sessions s ON s.session_id=m.session_id WHERE s.kind IN $RecallKindsSql AND messages_fts MATCH ?" +
        extra + " ORDER BY score, m.ts DESC LIMIT ?"
    queryAll(conn, sql, Seq(matchExpr) ++ eparams ++ Seq(java.lang.Long.valueOf(limit.toLong)))(preHitOf)

  private def likeSearch(conn: Connection, opts: SearchOpts, likePattern: String, limit: Int): List[PreHit] =
    val (extra, eparams) = filtersSql(opts)
    val sql =
      "SELECT m.id, m.session_id, m.ts, m.role, m.text, s.name sname, s.kind, 0.0 score " +
        s"FROM messages m JOIN sessions s ON s.session_id=m.session_id WHERE s.kind IN $RecallKindsSql AND m.text LIKE ?" +
        extra + " ORDER BY m.ts DESC LIMIT ?"
    queryAll(conn, sql, Seq(likePattern) ++ eparams ++ Seq(java.lang.Long.valueOf(limit.toLong)))(preHitOf)

  private def preHitOf(rs: ResultSet): PreHit = PreHit(
    id = rs.getLong("id"),
    sessionId = rs.getString("session_id"),
    ts = rs.getLong("ts"),
    role = rs.getString("role"),
    text = rs.getString("text"),
    sessionName = rs.getString("sname"),
    kind = rs.getString("kind"),
    score = rs.getDouble("score")
  )

  /**
   * 命中前后邻句（delta 距命中步数）。走 idx_messages_session(session_id, ts, id)
   * 键集范围查（各一侧一次索引扫描 LIMIT n），不再对整个会话做 ROW_NUMBER 窗口排序。
   */
  private def neighbors(conn: Connection, sessionId: String, hitId: Long, n: Int): List[Neighbor] =
    if n <= 0 then Nil
    else
      queryOne(
        conn,
        "SELECT ts FROM messages WHERE session_id=? AND id=?",
        Seq(sessionId, java.lang.Long.valueOf(hitId))
      )(_.getLong("ts")) match
        case None => Nil
        case Some(hitTs) =>
          val lim = java.lang.Long.valueOf(n.toLong)
          val prev = queryAll(
            conn,
            "SELECT role, ts, text FROM messages WHERE session_id=? AND (ts < ? OR (ts = ? AND id < ?)) " +
              "ORDER BY ts DESC, id DESC LIMIT ?",
            Seq(
              sessionId,
              java.lang.Long.valueOf(hitTs),
              java.lang.Long.valueOf(hitTs),
              java.lang.Long.valueOf(hitId),
              lim
            )
          )(rs => (rs.getString("role"), rs.getLong("ts"), rs.getString("text")))
          val next = queryAll(
            conn,
            "SELECT role, ts, text FROM messages WHERE session_id=? AND (ts > ? OR (ts = ? AND id > ?)) " +
              "ORDER BY ts ASC, id ASC LIMIT ?",
            Seq(
              sessionId,
              java.lang.Long.valueOf(hitTs),
              java.lang.Long.valueOf(hitTs),
              java.lang.Long.valueOf(hitId),
              lim
            )
          )(rs => (rs.getString("role"), rs.getLong("ts"), rs.getString("text")))
          val out = List.newBuilder[Neighbor]
          for d <- 1 to n do
            prev.lift(d - 1).foreach { case (role, ts, text) => out += Neighbor(-d, role, ts, text) }
            next.lift(d - 1).foreach { case (role, ts, text) => out += Neighbor(d, role, ts, text) }
          out.result()

  private def attachmentsFor(conn: Connection, sessionId: String, ts: Long, windowMs: Long = 1000): List[Attachment] =
    queryAll(
      conn,
      "SELECT kind, path FROM attachments WHERE session_id=? AND ts BETWEEN ? AND ?",
      Seq(sessionId, java.lang.Long.valueOf(ts - windowMs), java.lang.Long.valueOf(ts + windowMs))
    )(rs => Attachment(rs.getString("kind"), rs.getString("path")))

  def search(dataRoot: os.Path, query: String, opts: SearchOpts = SearchOpts()): List[Hit] =
    withConnection(dataRoot, opts) { conn =>
      val (andExpr, orExpr, likePattern) = ftsQuery(query)
      val pool = math.min(math.max(opts.n * 20, PoolMin), PoolMax)
      // 渐进放宽（AND 全词 → OR 放宽 → BM25 排序）；iterator 惰性，命中即止
      var hits: List[PreHit] =
        Seq(andExpr, orExpr).iterator
          .filter(_.nonEmpty)
          .map(ftsSearch(conn, opts, _, pool))
          .find(_.nonEmpty)
          .getOrElse(Nil)
      if hits.isEmpty && likePattern.nonEmpty then hits = likeSearch(conn, opts, likePattern, pool)
      val on = recencyOn(opts)
      val nowMs = System.currentTimeMillis()
      val annotated = hits.map { h =>
        val ageDays = math.max(0.0, (nowMs - h.ts) / 86400000.0)
        val rel = 0.0 - h.score // bm25 越负匹配越强 → 转正相关（0.0- 免 IEEE 负零）
        val fin = if on then rel * math.exp(-ageDays / opts.tau) else rel
        (h, rel, ageDays, fin)
      }
      // python annotate_hits：衰减开启才重排（-score_final, -ts——并列时新者优先），
      // 关闭时保持 SQL 序（时间窗本身即排序意图）
      val ordered =
        if on then annotated.sortBy { case (h, _, _, fin) => (-fin, -h.ts) } else annotated
      ordered.take(opts.n).map { case (h, rel, ageDays, fin) =>
        Hit(
          h.id,
          h.sessionId,
          h.ts,
          h.role,
          h.text,
          h.sessionName,
          h.kind,
          h.score,
          rel,
          ageDays,
          fin,
          neighbors(conn, h.sessionId, h.id, opts.context),
          attachmentsFor(conn, h.sessionId, h.ts)
        )
      }
    }
  end search

  // ── 聊天记录检索查询（复用 memory.db 全文与附件索引）────────────────────

  private def sha256Hex(s: String): String =
    val d = MessageDigest.getInstance("SHA-256").digest(s.getBytes(java.nio.charset.StandardCharsets.UTF_8))
    d.map(b => f"${b & 0xff}%02x").mkString

  /** 单会话磁盘面最新时间戳（主转录 / UI 文件 / 压缩目录 / UI append 流末片）。 */
  private def sessionDiskMtime(dataRoot: os.Path, sid: String): Long =
    val sessionsDir = dataRoot / "sessions"
    val jsonPath = sessionsDir / s"$sid.json"
    val uiPath = sessionsDir / s"$sid.ui.json"
    val compDir = sessionsDir / sid / "compaction"
    val base = List(jsonPath, uiPath).filter(os.isFile).map(os.mtime).foldLeft(0L)(math.max)
    val comp = if os.isDir(compDir) then scala.util.Try(os.mtime(compDir)).getOrElse(0L) else 0L
    val shard = listUiStreamShards(dataRoot, sid).lastOption
      .map { case (_, p) => scala.util.Try(os.mtime(p)).getOrElse(0L) }
      .getOrElse(0L)
    Seq(base, comp, shard).max

  private def dbGeneration(conn: Connection): String =
    val lastUpd = queryOne(conn, "SELECT value FROM meta WHERE key='last_update'")(_.getString("value")).getOrElse("")
    // MAX(id) 走主键索引 O(log n)，替代每次检索都 COUNT(*) 全表计数；消息/附件任一新增都会变。
    val (maxMsg, maxAtt) = queryOne(
      conn,
      "SELECT (SELECT COALESCE(MAX(id),0) FROM messages) m, (SELECT COALESCE(MAX(id),0) FROM attachments) a"
    )(rs => (rs.getLong("m"), rs.getLong("a"))).getOrElse((0L, 0L))
    sha256Hex(s"memory-db:$lastUpd:$maxMsg:$maxAtt").take(32)

  def queryChatSearch(
    dataRoot: os.Path,
    q: String,
    kinds: List[String] = Nil,
    sid: Option[String] = None,
    since: Option[Long] = None,
    until: Option[Long] = None,
    limit: Int = 50,
    cursor: Option[SearchIndexService.Cursor] = None
  ): Either[String, SearchIndexService.QueryResult] =
    val db = dbPathOf(dataRoot)
    if !os.isFile(db) then Left("memory-db not initialized")
    else
      try
        var syncFailed = false
        sid.map(_.trim).filter(_.nonEmpty).foreach { targetSid =>
          if SessionScope.isMainSession(targetSid) && !ExcludeIdPrefixes.exists(targetSid.startsWith) then
            val diskMtime = sessionDiskMtime(dataRoot, targetSid)
            if diskMtime > 0L then
              val needsSync = withConnection(dataRoot, SearchOpts(readonly = true)) { conn =>
                queryOne(
                  conn,
                  s"SELECT kind, updated_at FROM sessions WHERE session_id=? AND kind IN $ChatSearchKindsSql",
                  Seq(targetSid)
                )(rs => rs.getLong("updated_at")) match
                  case None => true
                  case Some(dbUpd) => diskMtime > dbUpd
              }
              if needsSync then
                scala.util.Try(upsertSession(dataRoot, targetSid)) match
                  case scala.util.Failure(_) => syncFailed = true
                  case scala.util.Success(_) => ()
        }
        withConnection(dataRoot, SearchOpts(readonly = true)) { conn =>
          // Ensure schema migration if opening older DB? Read-only won't alter, so handle missing source/name gracefully.
          val hasAttMeta =
            queryAll(conn, "PRAGMA table_info(attachments)")(_.getString("name")).toSet
          val hasSourceCol = hasAttMeta.contains("source")
          val hasNameCol = hasAttMeta.contains("name")
          val gen = dbGeneration(conn)
          val watermark = queryOne(
            conn,
            s"SELECT COALESCE(MAX(updated_at), 0) w FROM sessions WHERE kind IN $ChatSearchKindsSql",
            Nil
          )(_.getLong("w")).getOrElse(0L)
          val globalUncovered =
            if sid.exists(_.trim.nonEmpty) then false
            else
              val sessDir = dataRoot / "sessions"
              if !os.isDir(sessDir) then false
              else
                val dbCount = queryOne(
                  conn,
                  s"SELECT COUNT(*) c FROM sessions WHERE kind IN $ChatSearchKindsSql",
                  Nil
                )(_.getLong("c")).getOrElse(0L)
                dbCount == 0L && os.list(sessDir).exists { p =>
                  val name = p.last
                  (name.endsWith(".ui.json") || name.endsWith(".json")) &&
                  !name.startsWith("_") &&
                  !ExcludeIdPrefixes.exists(name.startsWith)
                }
          val isDegraded = syncFailed || globalUncovered
          val effLimit = math.max(1, math.min(200, limit))
          val trimmedQ = Option(q).map(_.trim).getOrElse("")
          val isMediaQuery = kinds.exists(k => k == "file" || k == "media" || k == "link")

          val (hits, total, nextCur) =
            if isMediaQuery then
              queryChatAttachments(
                conn,
                kinds,
                sid,
                since,
                until,
                trimmedQ,
                effLimit,
                cursor,
                gen,
                hasSourceCol,
                hasNameCol
              )
            else queryChatMessages(conn, sid, since, until, trimmedQ, effLimit, cursor, gen)

          val etagSeed =
            s"$gen|$watermark|$isDegraded|${trimmedQ}|${kinds.mkString(",")}|${sid.getOrElse("")}|${since.getOrElse(0L)}|${until.getOrElse(0L)}|${cursor.map(c => s"${c.stableId}:${c.rowId.getOrElse(-1L)}").getOrElse("")}|$effLimit"
          val etag = "\"" + sha256Hex(etagSeed).take(24) + "\""
          Right(
            SearchIndexService.QueryResult(
              hits = hits,
              total = total,
              etag = etag,
              degraded = isDegraded,
              indexGeneration = gen,
              nextCursor = nextCur,
              generationChanged = cursor.exists(_.generation != gen)
            )
          )
        }
      catch case e: Throwable => Left(s"memory-db query failed: ${e.getMessage}")

  private def queryChatMessages(
    conn: Connection,
    sid: Option[String],
    since: Option[Long],
    until: Option[Long],
    q: String,
    limit: Int,
    cursor: Option[SearchIndexService.Cursor],
    gen: String
  ): (List[SearchIndexService.Hit], Int, Option[SearchIndexService.Cursor]) =
    val where = new StringBuilder(s"s.kind IN $ChatSearchKindsSql")
    val params = List.newBuilder[Any]
    sid.filter(_.nonEmpty).foreach { s =>
      where.append(" AND m.session_id=?"); params += s
    }
    since.foreach { v =>
      where.append(" AND m.ts>=?"); params += java.lang.Long.valueOf(v)
    }
    until.foreach { v =>
      where.append(" AND m.ts<=?"); params += java.lang.Long.valueOf(v)
    }

    val useFts = q.nonEmpty
    val (andExpr, orExpr, likePat) = if useFts then ftsQuery(q) else ("", "", "")
    val matchExpr = if andExpr.nonEmpty then andExpr else orExpr

    val (fromSql, matchWhere, matchParams) =
      if !useFts then ("FROM messages m JOIN sessions s ON s.session_id=m.session_id", "", Nil)
      else if matchExpr.nonEmpty then
        (
          "FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid JOIN sessions s ON s.session_id=m.session_id",
          " AND messages_fts MATCH ?",
          Seq(matchExpr)
        )
      else if likePat.nonEmpty then
        ("FROM messages m JOIN sessions s ON s.session_id=m.session_id", " AND m.text LIKE ?", Seq(likePat))
      else ("FROM messages m JOIN sessions s ON s.session_id=m.session_id", " AND 1=0", Nil)

    val activeCursor = cursor.filter(_.generation == gen)
    val (cursorWhere, cursorParams, hasExactRowCursor) = activeCursor match
      case Some(c) if c.rowId.isDefined =>
        val rid = c.rowId.get
        (
          " AND (m.ts < ? OR (m.ts = ? AND m.id < ?))",
          Seq(java.lang.Long.valueOf(c.ts), java.lang.Long.valueOf(c.ts), java.lang.Long.valueOf(rid)),
          true
        )
      case Some(c) =>
        (" AND m.ts <= ?", Seq(java.lang.Long.valueOf(c.ts)), false)
      case None => ("", Nil, false)

    val baseParams = params.result() ++ matchParams
    val countSql = s"SELECT COUNT(*) c $fromSql WHERE ${where.result()}$matchWhere"
    val total = queryOne(conn, countSql, baseParams)(_.getLong("c")).getOrElse(0L).toInt

    val fetchSql =
      s"SELECT m.id, m.session_id, m.ts, m.role, m.text, s.first_ts " +
        s"$fromSql WHERE ${where.result()}$matchWhere$cursorWhere " +
        "ORDER BY m.ts DESC, m.id DESC LIMIT ?"
    val fetchCap = limit + (if activeCursor.isDefined && !hasExactRowCursor then 50 else 1)
    val rawRows = queryAll(conn, fetchSql, baseParams ++ cursorParams ++ Seq(java.lang.Long.valueOf(fetchCap.toLong))) {
      rs =>
        val id = rs.getLong("id")
        val rSid = rs.getString("session_id")
        val ts = rs.getLong("ts")
        val role = rs.getString("role")
        val text = rs.getString("text")
        val stableId = sha256Hex(s"msg:$rSid:$id")
        val uiRole = if role == "assistant" then "ai" else role
        // 命中身份与完整原文（聊天检索统一批1）：`mid` 是**可定位的**消息身份
        // （与回放面/DOM 同配方，见 ChatMessageIdentity），`full` 是未压平的原文——
        // 定位腿判 found=false 时前端就地展开它，绝不弹「未能定位」失败 toast
        // （批0 的 `replayable` 预判已撤回：那份判定归定位腿，不归搜索腿）。
        val extra = Json
          .obj(
            "role" -> Json.fromString(uiRole),
            "origin" -> Json.fromString("memory-db"),
            "mid" -> Json.fromString(ChatMessageIdentity.mid(ts, role, text))
          )
          .deepMerge(SearchIndexService.fullTextFields(text))
          .noSpaces
        (
          SearchIndexService.Hit(
            sid = rSid,
            ord = (id % Int.MaxValue).toInt,
            kind = "message",
            ts = ts,
            snippet = trim(text, 100),
            extra = extra,
            stableId = stableId,
            occurrenceCount = 1
          ),
          id
        )
    }.filter { case (h, _) => SessionScope.isMainSession(h.sid) }

    val afterCursor =
      if hasExactRowCursor then rawRows
      else
        activeCursor match
          case None => rawRows
          case Some(c) =>
            rawRows.dropWhile { case (h, _) => h.ts > c.ts || (h.ts == c.ts && h.stableId >= c.stableId) }

    val pageWithIds = afterCursor.take(limit)
    val page = pageWithIds.map(_._1)
    val nextCur =
      if afterCursor.length > limit then
        pageWithIds.lastOption.map { case (h, rid) => SearchIndexService.Cursor(h.ts, h.stableId, gen, Some(rid)) }
      else None
    (page, total, nextCur)

  private def queryChatAttachments(
    conn: Connection,
    kinds: List[String],
    sid: Option[String],
    since: Option[Long],
    until: Option[Long],
    q: String,
    limit: Int,
    cursor: Option[SearchIndexService.Cursor],
    gen: String,
    hasSourceCol: Boolean,
    hasNameCol: Boolean
  ): (List[SearchIndexService.Hit], Int, Option[SearchIndexService.Cursor]) =
    val dbKinds = kinds.flatMap {
      case "file" => Seq("file")
      case "media" => Seq("image", "video", "image-inline")
      case "link" => Seq("link")
      case _ => Nil
    }.distinct
    if dbKinds.isEmpty then (Nil, 0, None)
    else
      val kindPlaceholders = dbKinds.map(_ => "?").mkString(",")
      val where = new StringBuilder(s"s.kind IN $ChatSearchKindsSql AND a.kind IN ($kindPlaceholders)")
      val params = List.newBuilder[Any]
      dbKinds.foreach(params += _)
      // 历史消息检索图片修复批（2026-12-21 作者报障「图片都是碎片」）：存量库里
      // `image-inline` 占位行与真实字节行（同会话、同消息时间戳 ±2s 的 image/video
      // 行）并存 = 同一张图的**重复登记**（写侧历史双记；写侧已停增量，存量行随
      // 各会话下次重建收敛）。查询侧对掉占位行 ⇒ 真图卡（uploads 路径缩略链）独自
      // 上屏、黑占位碎片消失。只动查询谓词，不改写任何索引数据；COUNT 与取数共用
      // 同一 where，total 口径一致。
      if dbKinds.contains("image-inline") then
        where.append(
          " AND (a.kind <> 'image-inline' OR NOT EXISTS (" +
            "SELECT 1 FROM attachments b WHERE b.session_id = a.session_id" +
            " AND b.kind IN ('image','video')" +
            " AND b.ts BETWEEN a.ts - 2000 AND a.ts + 2000))"
        )
      sid.filter(_.nonEmpty).foreach { s =>
        where.append(" AND a.session_id=?"); params += s
      }
      since.foreach { v =>
        where.append(" AND a.ts>=?"); params += java.lang.Long.valueOf(v)
      }
      until.foreach { v =>
        where.append(" AND a.ts<=?"); params += java.lang.Long.valueOf(v)
      }
      if q.nonEmpty then
        val pat = s"%${q.toLowerCase}%"
        if hasNameCol then
          where.append(" AND (LOWER(a.name) LIKE ? OR LOWER(a.path) LIKE ?)")
          params += pat; params += pat
        else
          where.append(" AND LOWER(a.path) LIKE ?")
          params += pat

      val baseParams = params.result()
      val countSql =
        s"SELECT COUNT(*) c FROM attachments a JOIN sessions s ON s.session_id=a.session_id WHERE ${where.result()}"
      val total = queryOne(conn, countSql, baseParams)(_.getLong("c")).getOrElse(0L).toInt

      val activeCursor = cursor.filter(_.generation == gen)
      val (cursorWhere, cursorParams, hasExactRowCursor) = activeCursor match
        case Some(c) if c.rowId.isDefined =>
          val rid = c.rowId.get
          (
            " AND (a.ts < ? OR (a.ts = ? AND a.id < ?))",
            Seq(java.lang.Long.valueOf(c.ts), java.lang.Long.valueOf(c.ts), java.lang.Long.valueOf(rid)),
            true
          )
        case Some(c) =>
          (" AND a.ts <= ?", Seq(java.lang.Long.valueOf(c.ts)), false)
        case None => ("", Nil, false)

      val srcSelect = if hasSourceCol then "a.source" else "'user' AS source"
      val nameSelect = if hasNameCol then "a.name" else "'' AS name"
      val fetchSql =
        s"SELECT a.id, a.session_id, a.ts, a.kind, a.path, $srcSelect, $nameSelect " +
          s"FROM attachments a JOIN sessions s ON s.session_id=a.session_id " +
          s"WHERE ${where.result()}$cursorWhere ORDER BY a.ts DESC, a.id DESC LIMIT ?"
      val fetchCap = limit + (if activeCursor.isDefined && !hasExactRowCursor then 50 else 1)
      val rawRows =
        queryAll(conn, fetchSql, baseParams ++ cursorParams ++ Seq(java.lang.Long.valueOf(fetchCap.toLong))) { rs =>
          val id = rs.getLong("id")
          val rSid = rs.getString("session_id")
          val ts = rs.getLong("ts")
          val akind = rs.getString("kind")
          val path = rs.getString("path")
          val src = Option(rs.getString("source")).filter(_.nonEmpty).getOrElse("user")
          val rawName = Option(rs.getString("name")).filter(_.nonEmpty).getOrElse(baseNameOf(path))
          val stableId = sha256Hex(s"att:$rSid:$id")
          val hitKind = akind match
            case "image" | "video" | "image-inline" => "media"
            case "link" => "link"
            case _ => "file"
          val itemType = akind match
            case "image-inline" => "image"
            case other => other
          val extra = Json
            .obj(
              "id" -> Json.fromString(stableId),
              "sessionId" -> Json.fromString(rSid),
              "msgOrd" -> Json.fromInt((id % Int.MaxValue).toInt),
              "ts" -> Json.fromLong(ts),
              "type" -> Json.fromString(itemType),
              "source" -> Json.fromString(src),
              "name" -> Json.fromString(rawName),
              "ext" -> Json.fromString(extOf(rawName)),
              "size" -> Json.fromLong(0L),
              "ref" -> Json.fromString(path),
              "thumbRef" -> Json.fromString("")
            )
            .noSpaces
          (
            SearchIndexService.Hit(
              sid = rSid,
              ord = (id % Int.MaxValue).toInt,
              kind = hitKind,
              ts = ts,
              snippet = rawName,
              extra = extra,
              stableId = stableId,
              occurrenceCount = 1
            ),
            id
          )
        }.filter { case (h, _) => SessionScope.isMainSession(h.sid) }

      val afterCursor =
        if hasExactRowCursor then rawRows
        else
          activeCursor match
            case None => rawRows
            case Some(c) =>
              rawRows.dropWhile { case (h, _) => h.ts > c.ts || (h.ts == c.ts && h.stableId >= c.stableId) }

      val pageWithIds = afterCursor.take(limit)
      val page = pageWithIds.map(_._1)
      val nextCur =
        if afterCursor.length > limit then
          pageWithIds.lastOption.map { case (h, rid) => SearchIndexService.Cursor(h.ts, h.stableId, gen, Some(rid)) }
        else None
      (page, total, nextCur)

  // ── 输出（--json 键序 / human 文本形态，python print_hits 孪生）────────

  /**
   * --json 形状（message_record_search 契约面）：数组元素键序 =
   * score, rel, age_days, score_final, ts, role, session_id, session_name,
   * kind, text, neighbors, attachments；邻句键 = delta, role, ts, text；
   * 附件键 = kind, path。
   */
  def renderJson(hits: List[Hit]): Json =
    Json.fromValues(hits.map { h =>
      Json.obj(
        "score" -> roundTo(h.score, 4),
        "rel" -> roundTo(h.rel, 4),
        "age_days" -> roundTo(h.ageDays, 2),
        "score_final" -> roundTo(h.scoreFinal, 4),
        "ts" -> Json.fromLong(h.ts),
        "role" -> Json.fromString(h.role),
        "session_id" -> Json.fromString(h.sessionId),
        "session_name" -> Json.fromString(h.sessionName),
        "kind" -> Json.fromString(h.kind),
        "text" -> Json.fromString(h.text),
        "neighbors" -> Json.fromValues(h.neighbors.map { nb =>
          Json.obj(
            "delta" -> Json.fromInt(nb.delta),
            "role" -> Json.fromString(nb.role),
            "ts" -> Json.fromLong(nb.ts),
            "text" -> Json.fromString(nb.text)
          )
        }),
        "attachments" -> Json.fromValues(h.attachments.map { a =>
          Json.obj("kind" -> Json.fromString(a.kind), "path" -> Json.fromString(a.path))
        })
      )
    })

  /** human 文本形态（python print_hits 孪生：命中行/邻句箭头/附件/近因汇总行）。 */
  def renderText(hits: List[Hit], opts: SearchOpts): List[String] =
    if hits.isEmpty then List("(no hits)")
    else
      val on = recencyOn(opts)
      val out = List.newBuilder[String]
      hits.zipWithIndex.foreach { case (h, i) =>
        val tag =
          if on then f"[${h.scoreFinal}%.3f · lex ${h.rel}%.3f · ${h.ageDays}%.1fd]"
          else f"[${h.rel}%.3f]"
        out += s"#${i + 1} $tag ${fmtTs(h.ts)} · ${h.role} · ${h.kind}「${trim(h.sessionName, 48)}」 (${h.sessionId.take(8)})"
        out += s"   ${h.role}: ${trim(h.text, 300)}"
        h.neighbors.foreach { nb =>
          val arrow = if nb.delta > 0 then "→" else "←"
          val d = math.abs(nb.delta)
          out += s"   $arrow${if d == 1 then "" else d.toString} ${nb.role}: ${trim(nb.text, 160)}"
        }
        h.attachments.foreach(a => out += s"   📎 [${a.kind}] ${a.path}")
        out += ""
      }
      val ages = hits.map(_.ageDays)
      val avg = ages.sum / ages.length
      val tauDisp = if on then opts.tau.toString else "off"
      out += f"— avg hit age: $avg%.1fd (median ${median(ages)}%.1fd, n=${ages.length}, tau=$tauDisp)"
      out.result()
  end renderText

  private def withConnection[A](dataRoot: os.Path, opts: SearchOpts)(f: Connection => A): A =
    val conn = openDb(dataRoot, opts.readonly)
    try f(conn)
    finally conn.close()

  // ── 内部工具 ────────────────────────────────────────────────────────────

  private[core] def parseTimeMs(s: String): Long =
    val t = s.trim
    try
      LocalDateTime
        .parse(t, DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"))
        .atZone(ZoneId.systemDefault())
        .toInstant
        .toEpochMilli
    catch
      case _: Throwable =>
        try
          LocalDate
            .parse(t, DateTimeFormatter.ofPattern("yyyy-MM-dd"))
            .atStartOfDay(ZoneId.systemDefault())
            .toInstant
            .toEpochMilli
        catch
          case _: Throwable =>
            try java.lang.Long.parseLong(t)
            catch case _: Throwable => throw RecallError(s"invalid time: $s (use YYYY-MM-DD[ HH:MM] or epoch ms)")

  private def trim(t: String, width: Int): String =
    if t == null then ""
    else
      val flat = t.replaceAll("\\s+", " ").trim
      if flat.length <= width then flat else flat.take(width) + "…"

  private def fmtTs(ms: Long): String =
    if ms == 0 then "?"
    else
      LocalDateTime
        .ofInstant(Instant.ofEpochMilli(ms), ZoneId.systemDefault())
        .format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"))

  private def sha116(text: String): String =
    val d = MessageDigest.getInstance("SHA-1").digest(text.getBytes(java.nio.charset.StandardCharsets.UTF_8))
    d.map(b => f"${b & 0xff}%02x").mkString.take(16)

  private def median(vals: Seq[Double]): Double =
    val s = vals.sorted
    val n = s.length
    if n == 0 then 0.0
    else if n % 2 == 1 then s(n / 2)
    else (s(n / 2 - 1) + s(n / 2)) / 2.0

  /** JSON 数值取整（HALF_UP + 去尾零；python round 为银行家舍入，差异仅在浮点恰半）。 */
  private def roundTo(x: Double, scale: Int): Json =
    val bd = java.math.BigDecimal.valueOf(x).setScale(scale, java.math.RoundingMode.HALF_UP).stripTrailingZeros
    Json.fromBigDecimal(BigDecimal(bd))

end RecallEngine
