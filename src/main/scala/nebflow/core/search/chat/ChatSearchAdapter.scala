package nebflow.core.search.chat

import io.circe.Json
import io.circe.parser.decode
import nebflow.core.search.{SearchIndexAdapter, SearchIndexService}
import nebflow.shared.{UiMessage, *}

import java.time.{Instant, LocalDate, ZoneId}

/**
 * ChatSearchAdapter —— 聊天检索面 adapter（datalayer-spec 批 2026-10-30，C1）。
 *
 * 检索源 = `<dataRoot>/sessions/<sid>.ui.json`（只读真源，绝不写——§4.1 纪律 1；
 * 目录先例 stand-recall 头注同款）。文档抽取口径与前端 chatSearch.js
 * normalizeMessage + popMediaIndex.indexMedia **同源对齐**：
 *
 *   - message 片：user（injected=false）/ai/agent/ask 行的可检索文本
 *     （user 行附 📎 附件名——§6.1 口径）；injected=true 的 user 行是
 *     「agent 产生」注入行 → agent 类（messageKind 单一判别点同款）。
 *   - tool 行**不入索引**（聊天记录搜索优化批 2026-10-30 作者令①：搜索结果只搜
 *     对话——tool call/tool result 的 summary/input/content 噪声不进索引不进
 *     结果）；但 tool 行的 Pop 载荷仍按原口径产出 media/file/link 条目（工件
 *     面，非「对话检索」，三个分类 tab 的数据源不动）。
 *   - extra 投影：message 片 = {role: user|agent|ai, agent?}（前端 messageKind
 *     同款词汇——浮窗 (sid,ord) 直定位的 typeMatches 快路靠它对齐）；tool 片 =
 *     {tool: 净名}（已随 tool 行退索引，仅旧库残留行可能携带）；media/file/link
 *     片 = popMediaIndex 条目形状（id/sessionId/msgOrd/ts/type/source/name/ext/
 *     size/ref/thumbRef），前端网格**免重抽**（C4 验收面）。Pop 载荷用 circe
 *     宽松解析（含非法 JSON 的容忍——getOrElse 退化）。
 *
 * 时间锚：tool/ask/agent 行无 ts → 取向前最近一条带 ts 的行（popMediaIndex
 * 同款「回复锚」语义，media/file/link 条目仍消费）；行级 ts=0 且无前锚 ⇒ 0
 * （排未日期尾部）。
 *
 * **会话范围（会话搜索范围收窄批 2026-11-01，作者 17:29 令）**：本 adapter 只收
 * **主会话**（[[nebflow.shared.SessionScope]] 单点判据）；后台 agent 会话
 * （delegate/subtask/subagent/workflow/node/dispatcher/external/dag）不抽取、不
 * 指纹、不入库，详见 [[excludedSidPrefixes]]。
 */
final class ChatSearchAdapter(sessionsDir: os.Path) extends SearchIndexAdapter:

  override val face: String = "chat"

  /**
   * 检索面会话范围（会话搜索范围收窄批 2026-11-01，作者 17:29 令「只搜主会话，
   * 后台 agent 产生的消息一条不出」）：后台 agent 会话族（delegate/subtask/
   * subagent/workflow/node/dispatcher/external/dag——判据单点 =
   * [[nebflow.shared.SessionScope]]）**不入索引**。
   *
   * 收口形态（不是前端事后剔除，是数据源层）：
   *   - `extractSession` ⇒ None（索引侧走「删旧行」分支 ⇒ 本批之前入库的后台
   *     会话文档随首次同步清零）；
   *   - `sessionFingerprint` / `sessionMtime` ⇒ None（`upToDate` 恒 false ⇒ 一定
   *     走到删旧分支，不被「指纹未变」快路卡住）；
   *   - 查询侧同前缀兜底见 [[SearchIndexService]] 的 `excludedSidPrefixes`。
   */
  override def excludedSidPrefixes: List[String] = SessionScope.BackgroundAgentPrefixes

  /** 检索面准入（主会话才入库；判据单点见 [[SessionScope]]）。 */
  private def inScope(sid: String): Boolean = SessionScope.isMainSession(sid)

  override def sessionIdsForReconcile: Option[List[String]] =
    Some(
      os.list(sessionsDir)
        .filter(_.last.endsWith(".ui.json"))
        .map(_.last.stripSuffix(".ui.json"))
        .filter(inScope)
        .toList
    )

  private def uiFile(sid: String): os.Path = sessionsDir / s"$sid.ui.json"

  def sessionMtime(sid: String): Option[Long] =
    if !inScope(sid) then None
    else
      val f = uiFile(sid)
      if os.exists(f) then Some(os.mtime(f)) else None

  override def sessionMtimeOpt(sid: String): Option[Long] =
    // 检索真源不止 `.ui.json`（检索全覆盖批 2026-11-07）：压缩前归档快照
    // `sessions/<sid>/compaction/<ts>-before.json` 也进索引 ⇒ 对账水位取两者较新者，
    // 否则「只新增了归档快照」的会话会被 upToDate 快路判成最新而漏更。
    if !inScope(sid) then None
    else Seq(sessionMtime(sid), archiveStamp(sid).map(_._1)).flatten.maxOption

  /**
   * 压缩前归档快照的指纹/水位（(mtime, size)）：回放窗口外的老消息唯一在盘来源。
   * 目录不存在 ⇒ None（绝大多数会话没有压缩过，零成本）。
   */
  private def archiveStamp(sid: String): Option[(Long, Long)] =
    archiveFile(sid).map(p => (os.mtime(p), os.size(p)))

  /**
   * 最新一份「压缩前」快照 = `sessions/<sid>/compaction/<ts>-before.json` 里 mtime 最大者。
   *
   * 语义（判据见 [[extractArchiveDocs]]）：每次压缩都留一份**当次压缩前**的 LLM
   * 侧全量消息，故最新那份覆盖「会话起点 → 最近一次压缩」的连续区间 —— 取它就把
   * 老段一次拿全，且不产生跨快照重复（旧的 before 是它自己的前缀）。
   */
  private def archiveFile(sid: String): Option[os.Path] =
    val d = sessionsDir / sid / "compaction"
    if !os.exists(d) then None
    else
      val files = os.list(d).filter(p => p.last.endsWith("-before.json"))
      if files.isEmpty then None else Some(files.maxBy(p => os.mtime(p)))

  /** 月桶键（§4.2）：文件 mtime 落桶；当月 = "current"（开口增量桶）。 */
  override def monthKey(sid: String): String =
    if !inScope(sid) then ""
    else
      sessionMtime(sid) match
        case None => ""
        case Some(ms) =>
          val now = LocalDate.now()
          val d = LocalDate.ofInstant(Instant.ofEpochMilli(ms), ZoneId.systemDefault())
          if d.getYear == now.getYear && d.getMonth == now.getMonth then "current"
          else f"${d.getYear}%04d${d.getMonthValue}%02d"

  /**
   * 会话指纹（对账键）：mtime + size。廉价且「漏重建方向安全」——mtime 前进
   * 必触发重建；时钟回拨最坏 = 本批次漏更，由下一次前进/惰性对账收敛（§4.3）。
   *
   * 检索面外的会话恒 None（见 [[excludedSidPrefixes]]）：指纹 None ⇒ 索引侧
   * `upToDate` 恒 false ⇒ 必走 `extractSession`（也恒 None）⇒ 旧行清零。
   */
  override def sessionFingerprint(sid: String): Option[String] =
    if !inScope(sid) then None
    else
      val f = uiFile(sid)
      if !os.exists(f) then None
      else
        // 归档快照也进指纹（检索全覆盖批）：归档新增/更新 ⇒ 指纹变 ⇒ 重建。
        val arch = archiveStamp(sid) match
          case Some((mt, sz)) => s"$mt:$sz"
          case None => "-"
        Some(s"v2:${os.mtime(f)}:${os.size(f)}:$arch")

  override def extractSession(sid: String, forceFull: Boolean): Option[List[SearchIndexService.IndexDoc]] =
    if !inScope(sid) then None
    else
      val f = uiFile(sid)
      if !os.exists(f) then None
      else
        // 2026-12-16 OOM 批：检索索引对账在 listening 后跑，大 .ui.json 不能整份
        // os.read + parse（298MB 单文件同族放大器）——逐元素流式解析，失败口径不变。
        val buf = List.newBuilder[UiMessage]
        val ok = JsonArrayStream.foreach(f) { j =>
          j.as[UiMessage] match
            case Right(msg) => buf += msg
            case Left(_) => throw new IllegalStateException("Invalid UI session JSON")
        }
        if !ok then throw new IllegalStateException("Invalid UI session JSON")
        val msgs = buf.result()
        if msgs.isEmpty then None
        else Some(extractDocs(sid, msgs) ++ extractArchiveDocs(sid, msgs))

  // ── 抽取（与 chatSearch.js/popMediaIndex.js 同源口径）────────────────────

  private def extractDocs(sid: String, msgs: List[UiMessage]): List[SearchIndexService.IndexDoc] =
    val docs = scala.collection.mutable.ListBuffer.empty[SearchIndexService.IndexDoc]
    var anchor = 0L
    msgs.zipWithIndex.foreach { case (m, ord) =>
      val rowTs = msgTs(m)
      if rowTs > 0 then anchor = rowTs
      val ts = if rowTs > 0 then rowTs else anchor
      m match
        case u: UiMessage.User =>
          val injected = u.injected
          if !injected then
            val attNames = u.attachments.flatMap(attName)
            val attText =
              if attNames.isEmpty then ""
              else "\n" + attNames.map(n => s"📎 $n").filter(_.trim.length > 2).mkString("\n")
            docs += SearchIndexService.IndexDoc(
              sid = sid,
              ord = ord,
              kind = "message",
              ts = u.timestamp,
              text = u.text + attText,
              extra = roleExtraFor("user", u.sender.getOrElse(""), u)
            )
          else
            docs += SearchIndexService.IndexDoc(
              sid = sid,
              ord = ord,
              kind = "message",
              ts = u.timestamp,
              text = u.text,
              extra = roleExtraFor("agent", u.sender.getOrElse(""), u)
            )
          end if
        case a: UiMessage.Ai =>
          docs += SearchIndexService.IndexDoc(
            sid = sid,
            ord = ord,
            kind = "message",
            ts = a.timestamp,
            text = a.text + a.thinking.fold("")(th => "\n" + th),
            extra = roleExtraFor("ai", "", a)
          )
        case g: UiMessage.Agent =>
          docs += SearchIndexService.IndexDoc(
            sid = sid,
            ord = ord,
            kind = "message",
            ts = ts,
            text = g.text,
            extra = roleExtraFor("ai", "", g)
          )
        case q: UiMessage.Ask =>
          docs += SearchIndexService.IndexDoc(
            sid = sid,
            ord = ord,
            kind = "message",
            ts = ts,
            text = List(q.question, q.answer).filter(_.nonEmpty).mkString("\n"),
            extra = roleExtra("ai")
          )
        // 聊天记录搜索优化批 2026-10-30 作者令①：tool call/result 行不入索引
        // （搜索结果只搜对话）。Pop 载荷/media 条目在下面 mediaEntriesOf 照产。
        case _: UiMessage.Tool => ()
        case _ => () // system/askUser/askPermission 不入索引（与前端口径一致）
      end match
      // media/file/link 条目（Pop 载荷 + user 附件——indexMedia 同源）
      mediaEntriesOf(sid, m, ord, ts).foreach { e =>
        docs += SearchIndexService.IndexDoc(
          sid = sid,
          ord = ord,
          kind = e.entryType,
          ts = e.ts,
          text = e.searchText,
          extra = e.json
        )
      }
    }
    docs.toList

  end extractDocs

  private def msgTs(m: UiMessage): Long = m match
    case u: UiMessage.User => u.timestamp
    case a: UiMessage.Ai => a.timestamp
    case _ => 0L

  /**
   * 压缩前归档段抽取（检索全覆盖批 2026-11-07，作者报障「搜索为什么不是搜全部的
   * 内容 …… 我要能查看」）。
   *
   * == 为什么需要这一腿 ==
   * 回放文件 `<sid>.ui.json` 只保留最新 `MaxStoredUiMessages` 条（裁剪点在
   * [[nebflow.core.SessionStore]] 的 trimUiMessages），被裁掉的老消息**从盘上
   * 回放面消失**；而压缩（pingpong/context-compact）把 LLM 侧老消息换成了摘要。
   * 唯一还在盘上的老消息来源 = 每次压缩落的 `compaction/<ts>-before.json`
   * （压缩前 LLM 侧全量快照）。不抽它，「压缩前 / 归档 / 旧分段」的内容永远搜不到。
   *
   * == 口径（与主腿的边界、去重、行号）==
   *   - 只抽 **ts 严格早于回放窗口起点** 的消息（cutoff = 回放里最早带时间戳的行）：
   *     回放窗口内的消息由主腿负责，归档段若整段无脑并入 ⇒ 同一条消息双命中；
   *   - 角色映射与主腿同口径：user ⇒ role=user，assistant ⇒ role=ai；tool/system
   *     不抽（2026-10-30 作者令①：关键词搜索只搜对话）；extra 追加
   *     `origin:"archive"`（前端据此把定位失败报成「压缩前归档」而不是「没找到」）；
   *   - 行号取**负值**：与回放行（ord ≥ 0）天然不撞键，前端 (sid,ord) 定位/键值
   *     不受影响；排序仍按 ts，负行号只作身份位；
   *   - Archive text is indexed in full so suffix matches remain searchable;
   *   - month_key 留空（''）：查询侧时间窗粗筛把 '' 当「未知/旧桶」保留，否则归档
   *     行会因会话桶月份与查询窗口不符而被粗筛误杀（SearchIndexService 同注）。
   */
  private def extractArchiveDocs(sid: String, replay: List[UiMessage]): List[SearchIndexService.IndexDoc] =
    val cutoff = replay.flatMap(m => Option(msgTs(m)).filter(_ > 0L)).minOption
    cutoff match
      case None => Nil // 回放无时间锚：无从判定「窗口外」，不冒险重复入库
      case Some(cut) =>
        archiveFile(sid) match
          case None => Nil
          case Some(f) =>
            // 归档快照同样可能很大：流式逐元素解析（口径与整份 parse 一致）。
            val out = scala.collection.mutable.ListBuffer.empty[SearchIndexService.IndexDoc]
            val ok = JsonArrayStream.foreach(f) { j =>
              val c = j.hcursor
              val ts = c.downField("timestamp").as[Long].toOption.getOrElse(0L)
              val role = c.downField("role").as[String].getOrElse("")
              val text = c.downField("content").as[String].getOrElse("")
              val mapped = role match
                case "user" => Some("user")
                case "assistant" => Some("ai")
                case _ => None // tool / system：不入对话检索
              mapped match
                case Some(r) if ts > 0L && ts < cut && text.trim.nonEmpty =>
                  out += SearchIndexService.IndexDoc(
                    sid = sid,
                    ord = -(out.size + 1),
                    kind = "message",
                    ts = ts,
                    text = text,
                    extra = archiveExtra(r, ChatMessageIdentity.mid(ts, role, text), text),
                    monthKey = Some("") // 旧桶行：查询侧粗筛恒保留
                  )
                case _ => ()
            }
            if !ok then throw new IllegalStateException("Invalid archive JSON")
            out.toList

    end match

  end extractArchiveDocs

  /**
   * 归档段角色投影（含 origin / replayable 标记——前端据此区分「归档命中」与回放
   * 命中，并对归档命中直接展示原文而不走定位腿）。归档段按定义在回放窗口之外
   * （`ts` 严格早于回放最早行），所以 `replayable` 恒 false；字段词汇与
   * `RecallEngine` 的消息命中逐字一致（前端单一判据）。
   *
   * 该判定**保留**（作者裁定 2026-12-12）：它不是「搜索期预判」，而是归档段的
   * 构造事实——归档快照按 `ts < 回放最早行` 抽取，天然没有原位。真正被移除的是
   * `RecallEngine` 侧「逐命中读 `.ui.json` 反推可回放性」的探针（批0 已撤回）。
   *
   * `mid` / `full` 与生产路径同源（批1）：命中行自带身份与完整原文，归档行也不例外。
   */
  private def archiveExtra(role: String, mid: String, text: String): String =
    io.circe.Json
      .obj(
        "role" -> io.circe.Json.fromString(role),
        "origin" -> io.circe.Json.fromString("archive"),
        "replayable" -> io.circe.Json.fromBoolean(false),
        "mid" -> io.circe.Json.fromString(mid)
      )
      .deepMerge(SearchIndexService.fullTextFields(text))
      .noSpaces

  /**
   * message 片的角色投影：前端 messageKind 同款词汇（user|agent|ai——
   *  浮窗 (sid,ord) 直定位的 typeMatches 快路靠它对齐；injected user ⇒
   *  agent，ai/agent/ask 三类 ⇒ ai）。
   */
  private def roleExtra(role: String, agent: String = ""): String =
    roleExtraJson(role, agent).noSpaces

  private def roleExtraJson(role: String, agent: String): io.circe.Json =
    val base = io.circe.Json.obj("role" -> io.circe.Json.fromString(role))
    if agent.nonEmpty then base.deepMerge(io.circe.Json.obj("agent" -> io.circe.Json.fromString(agent)))
    else base

  /**
   * message 片的 extra + **消息身份 `mid`**（聊天检索统一批1，2026-12-12）。
   *
   * `mid` 由 [[nebflow.shared.ChatMessageIdentity.midOf]] 从**回放面消息对象本身**
   * 算出（与前端 `data-mid` 同配方、同取值字段），而不是从本片拼接后的可检索文本
   * 算——后者掺了 📎 附件名与 thinking，会让两侧指纹必然不等。
   */
  private def roleExtraFor(role: String, agent: String, m: UiMessage): String =
    val midJson = ChatMessageIdentity
      .midOf(m)
      .fold(io.circe.Json.obj())(id => io.circe.Json.obj("mid" -> io.circe.Json.fromString(id)))
    roleExtraJson(role, agent).deepMerge(midJson).noSpaces

  private def attName(a: Json): Option[String] =
    a.hcursor.downField("name").as[String].toOption.filter(_.nonEmpty)

  // ── 媒体条目（popMediaIndex.indexMedia 的同源移植——返回形状直接作 extra）──

  private final case class MediaEntry(
    entryType: String, // media|file|link（doc.kind 用）
    ts: Long,
    searchText: String, // name + ext + ref（entryMatchesKeyword 同款字段面）
    json: String // popMediaIndex 条目形状（前端免重抽）
  )

  private def mediaEntriesOf(sid: String, m: UiMessage, ord: Int, ts: Long): List[MediaEntry] =
    m match
      case u: UiMessage.User =>
        u.attachments.flatMap { a =>
          val tpe = a.hcursor.downField("type").as[String].getOrElse("")
          val name = a.hcursor.downField("name").as[String].getOrElse("")
          val path = a.hcursor.downField("path").as[String].getOrElse("")
          if tpe == "ref" || tpe == "taskRef" then None
          else if tpe == "image" || tpe == "video" then
            Some(mkEntry(sid, ord, ts, "media", "user", name, path, a, itemType = tpe))
          else if name.nonEmpty || path.nonEmpty then
            Some(mkEntry(sid, ord, ts, "file", "user", name, path, a, itemType = "file"))
          else None
        }
      case t: UiMessage.Tool =>
        popItems(t.content).flatMap { item =>
          val url = item.hcursor.downField("url").as[String].toOption.filter(_.nonEmpty)
          val itemType = item.hcursor.downField("itemType").as[String].getOrElse("")
          if itemType == "url" || url.isDefined then
            val u = url.getOrElse("")
            Some(
              mkEntry(
                sid,
                ord,
                ts,
                "link",
                "agent",
                item.hcursor
                  .downField("title")
                  .as[String]
                  .orElse(item.hcursor.downField("name").as[String])
                  .getOrElse(baseName(u)),
                u,
                item,
                itemType = "link"
              )
            )
          else
            val path = item.hcursor.downField("path").as[String].getOrElse("")
            if path.isEmpty then None
            else
              val kind = item.hcursor.downField("kind").as[String].getOrElse("")
              val tpe = if kind == "image" || kind == "video" then "media" else "file"
              Some(
                mkEntry(
                  sid,
                  ord,
                  ts,
                  tpe,
                  "agent",
                  item.hcursor.downField("name").as[String].getOrElse(baseName(path)),
                  path,
                  item,
                  itemType = kind
                )
              )
            end if
          end if
        }
      case _ => Nil

  private def mkEntry(
    sid: String,
    ord: Int,
    ts: Long,
    entryType: String,
    source: String,
    name: String,
    ref: String,
    raw: Json,
    itemType: String
  ): MediaEntry =
    val ext = extOf(name)
    val size = raw.hcursor
      .downField("size")
      .as[Long]
      .toOption
      .orElse(raw.hcursor.downField("size").as[Int].toOption.map(_.toLong))
      .getOrElse(0L)
    // thumbRef：data URI 内联缩略图原样引用（引用非拷贝——popMediaIndex 同款纪律）
    val thumbRef = raw.hcursor
      .downField("preview")
      .as[String]
      .orElse(raw.hcursor.downField("src").as[String])
      .toOption
      .filter(_.startsWith("data:"))
      .getOrElse("")
    val entryJson = Json
      .obj(
        "id" -> Json.fromString(s"$sid:$ord"),
        "sessionId" -> Json.fromString(sid),
        "msgOrd" -> Json.fromInt(ord),
        "ts" -> Json.fromLong(ts),
        "type" -> Json.fromString(itemType),
        "source" -> Json.fromString(source),
        "name" -> Json.fromString(name),
        "ext" -> Json.fromString(ext),
        "size" -> Json.fromLong(size),
        "ref" -> Json.fromString(ref),
        "thumbRef" -> Json.fromString(thumbRef)
      )
      .noSpaces
    MediaEntry(
      entryType = entryType,
      ts = ts,
      searchText = Seq(name, ext, ref).filter(_.nonEmpty).mkString("\n"),
      json = entryJson
    )

  end mkEntry

  /**
   * Pop 载荷解析：___POP_JSON___ 标记 + 尾段 JSON 数组（tolerant——与
   *  popArtifacts.isPopPayload/parsePopPayload 同口径的宽松版；非 Pop 行 ⇒ Nil）。
   */
  private def popItems(content: String): List[Json] =
    if content == null || !content.startsWith("___") || !content.contains("_JSON___") then Nil
    else
      val idx = content.indexWhere(c => c == '[' || c == '{')
      if idx < 0 then Nil
      else decode[List[Json]](content.drop(idx)).getOrElse(Nil)

  private def extOf(name: String): String =
    val i = name.lastIndexOf('.')
    if i > 0 then name.substring(i + 1).toLowerCase else ""

  private def baseName(p: String): String =
    val i = p.lastIndexOf('/')
    if i >= 0 then p.substring(i + 1) else p

end ChatSearchAdapter
