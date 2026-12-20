package nebflow.core.media

import io.circe.syntax.*
import io.circe.{Json, parser}
import nebflow.shared.{ChatMessageIdentity, JsonArrayStream}

import java.nio.file.{Files, Path, Paths}
import java.sql.DriverManager
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

import scala.collection.mutable

/**
 * 统一媒体索引构建引擎（方案 v3 §2.3）：按会话文件/事件发现全部用户可见会话，
 * 扫描主转录、compaction `*-before.json`（字节区间 + 流式 sha256）、`.ui.json`、
 * `uploads/<sid>/` 与 `social.db`，写入同一个 `memory.db` 的四张媒体表。
 *
 * 增量水位存 `media_sources.fp`（JSON：各来源文件指纹 / 归档已扫集合 / 水位时间）。
 * 后台执行会话前缀（delegate-/subtask-/...）与 Canvas Ask 历史归档不纳入。
 */
object MediaIndexEngine:

  final case class IndexStats(
    sessions: Int = 0,
    items: Int = 0,
    archives: Int = 0,
    social: Int = 0,
    durationMs: Long = 0L
  )

  private val BackgroundPrefixes: Seq[String] =
    Seq("delegate-", "subtask-", "subagent-", "workflow-", "node-", "dispatcher-", "external-", "dag-")

  private val PopSentinel = "___POP_JSON___"
  private val ArchiveRefCache = new ConcurrentHashMap[String, Boolean]()

  def isUserVisibleSession(sid: String): Boolean =
    sid != null && sid.nonEmpty && !BackgroundPrefixes.exists(sid.startsWith) && !sid.startsWith("ask-")

  private final case class FpState(
    main: String = "",
    ui: String = "",
    archives: Map[String, String] = Map.empty,
    uploads: Map[String, String] = Map.empty,
    mainMaxTs: Long = 0L,
    uiMaxTs: Long = 0L
  )

  private def fpToJson(fp: FpState): String =
    Json
      .obj(
        "main" -> fp.main.asJson,
        "ui" -> fp.ui.asJson,
        "archives" -> fp.archives.asJson,
        "uploads" -> fp.uploads.asJson,
        "mainMaxTs" -> fp.mainMaxTs.asJson,
        "uiMaxTs" -> fp.uiMaxTs.asJson
      )
      .noSpaces

  private def fpFromJson(raw: String): FpState =
    if raw == null || raw.isEmpty then FpState()
    else
      parser.parse(raw).toOption match
        case None => FpState()
        case Some(j) =>
          val c = j.hcursor
          FpState(
            main = c.downField("main").as[String].getOrElse(""),
            ui = c.downField("ui").as[String].getOrElse(""),
            archives = c.downField("archives").as[Map[String, String]].getOrElse(Map.empty),
            uploads = c.downField("uploads").as[Map[String, String]].getOrElse(Map.empty),
            mainMaxTs = c.downField("mainMaxTs").as[Long].getOrElse(0L),
            uiMaxTs = c.downField("uiMaxTs").as[Long].getOrElse(0L)
          )

  private final case class Draft(
    item: MediaIndexStore.ItemRow,
    mime: String = "",
    bytes: Long = 0L,
    locations: List[(String, String)] = Nil
  )

  private def statFp(p: os.Path): String =
    if os.isFile(p) then scala.util.Try(s"${os.mtime(p)}:${os.size(p)}").getOrElse("missing")
    else "missing"

  private def relToDataRoot(dataRoot: os.Path, p: os.Path): String =
    try
      val root = dataRoot.toNIO.toAbsolutePath.normalize()
      val abs = p.toNIO.toAbsolutePath.normalize()
      if abs.startsWith(root) then root.relativize(abs).toString.replace('\\', '/')
      else abs.toString.replace('\\', '/')
    catch case _: Throwable => p.toString.replace('\\', '/')

  private def archiveRef(fileRel: String, off: Long, len: Long, mediaType: String): String =
    Json
      .obj(
        "file" -> fileRel.asJson,
        "byteOffset" -> off.asJson,
        "byteLength" -> len.asJson,
        "mediaType" -> mediaType.asJson
      )
      .noSpaces

  private def uploadRef(dataRoot: os.Path, p: os.Path): String =
    relToDataRoot(dataRoot, p)

  // ── 会话清单与 metadata ──────────────────────────────────────────────────

  def loadSessionMeta(dataRoot: os.Path): Map[String, (String, Option[String])] =
    val idx = dataRoot / "sessions" / "_index.json"
    if !os.isFile(idx) then Map.empty
    else
      parser
        .parse(os.read(idx))
        .toOption
        .flatMap(_.hcursor.downField("sessions").as[List[Json]].toOption)
        .map { list =>
          list.flatMap { j =>
            j.hcursor.downField("id").as[String].toOption.map { id =>
              val name = j.hcursor.downField("name").as[String].getOrElse("")
              val kind = j.hcursor.downField("sessionKind").as[String].toOption.filter(_.trim.nonEmpty)
              id -> (name, kind)
            }
          }.toMap
        }
        .getOrElse(Map.empty)

  def listSessionIds(dataRoot: os.Path): List[String] =
    val sessionsDir = dataRoot / "sessions"
    val fromIndex = loadSessionMeta(dataRoot).keys.toList
    val fromDisk =
      if os.isDir(sessionsDir) then
        os.list(sessionsDir).toList.collect {
          case p
              if p.last.endsWith(".json") && !p.last.startsWith("_") &&
                !p.last.endsWith(".ui.json") && !p.last.endsWith(".meta.json") =>
            p.last.stripSuffix(".json")
        }
      else Nil
    (fromIndex ++ fromDisk).distinct.filter(isUserVisibleSession)

  private def scopeOf(sid: String, kind: Option[String]): String =
    kind.map(_.trim.toLowerCase(Locale.ROOT)) match
      case Some("temp") => "temp"
      case Some("bot") => "bot"
      case Some("ask") => "ask"
      case _ =>
        val low = sid.toLowerCase(Locale.ROOT)
        if low.startsWith("temp-") || low.startsWith("temp_") then "temp"
        else if low.startsWith("ask-") then "ask"
        else "bot"

  private def messageKey(role: String, ts: Long, text: String, messageId: String, ord: Int): String =
    val normRole = if role == "user" then "user" else "assistant"
    if text != null && text.nonEmpty then ChatMessageIdentity.mid(math.max(0L, ts), normRole, text)
    else if messageId != null && messageId.nonEmpty then messageId
    else s"ts:$ts:$normRole:$ord"

  private def mimeToExt(mime: String): String =
    val m = Option(mime).getOrElse("").toLowerCase(Locale.ROOT)
    if m.contains("jpeg") || m.contains("jpg") then "jpg"
    else if m.contains("png") then "png"
    else if m.contains("webp") then "webp"
    else if m.contains("gif") then "gif"
    else if m.contains("svg") then "svg"
    else if m.contains("bmp") then "bmp"
    else if m.contains("mp4") then "mp4"
    else if m.contains("webm") then "webm"
    else "png"

  private def normalizeRole(role: String): String =
    if role == "user" then "user"
    else if role == "assistant" || role == "ai" || role == "agent" then "assistant"
    else role

  // ── 路径 / 引用解析 ──────────────────────────────────────────────────────

  private sealed trait RefTarget
  private case class LocalTarget(path: Path) extends RefTarget
  private case class ExternalTarget(url: String) extends RefTarget
  private case object SkipTarget extends RefTarget

  private def classifyRef(dataRoot: os.Path, raw: String): RefTarget =
    val s = Option(raw).getOrElse("").trim
    if s.isEmpty then SkipTarget
    else if s.startsWith("data:") || s.startsWith("blob:") then SkipTarget
    else if s.startsWith("http://") || s.startsWith("https://") then ExternalTarget(s)
    else
      val marker = "/api/nf-file"
      val pathArg =
        if s.contains(marker) && s.contains("path=") then
          val q = s.substring(s.indexOf("path=") + 5).takeWhile(_ != '&')
          scala.util.Try(java.net.URLDecoder.decode(q, "UTF-8")).getOrElse(q)
        else s
      val cleaned = pathArg.stripPrefix("file:///")
      val candidates =
        if cleaned.startsWith("uploads/") then List(dataRoot.toNIO.resolve(cleaned))
        else if cleaned.startsWith("/uploads/") then List(dataRoot.toNIO.resolve(cleaned.stripPrefix("/")))
        else
          val direct =
            try Some(Paths.get(pathArg))
            catch case _: Throwable => None
          direct.toList ++ List(dataRoot.toNIO.resolve(cleaned.stripPrefix("/")))
      candidates.find(p => Files.isRegularFile(p)) match
        case Some(p) => LocalTarget(p)
        case None =>
          // 不存在时仍保留路径形态（作为 missing 行的 name；路径型不补不造）
          LocalTarget(candidates.headOption.getOrElse(Paths.get(pathArg)))

  private val MdImageRe = """!\[[^\]]*\]\(([^)\s]+)""".r
  private val HtmlImgRe = """(?i)<img[^>]*src\s*=\s*["']([^"']+)["']""".r

  def extractMarkdownImages(text: String): List[String] =
    if text == null || text.isEmpty then Nil
    else
      val out = mutable.ListBuffer.empty[String]
      MdImageRe.findAllMatchIn(text).foreach(m => out += m.group(1))
      HtmlImgRe.findAllMatchIn(text).foreach(m => out += m.group(1))
      out.toList.distinct

  private def displayNameOf(path: Path, name: String): String =
    if name != null && name.trim.nonEmpty then name.trim
    else Option(path.getFileName).map(_.toString).getOrElse("")

  private def addLocalOccurrence(
    dataRoot: os.Path,
    sid: String,
    scope: String,
    origin: String,
    role: String,
    mediaKind: String,
    pathRaw: String,
    nameRaw: String,
    mimeRaw: String,
    ts: Long,
    ord: Int,
    msgKey: String,
    overrideItemId: String,
    drafts: mutable.ArrayBuffer[Draft],
    copyNewBody: Boolean = false
  ): Unit =
    if mediaKind == "image" || mediaKind == "video" then
      val target = classifyRef(dataRoot, pathRaw)
      val providedMime = Option(mimeRaw).getOrElse("").trim
      target match
        case SkipTarget => ()
        case ExternalTarget(url) =>
          val pseudoSha = "ext:" + MediaIndexStore.sha256Hex(url).take(24)
          val nm = if nameRaw.nonEmpty then nameRaw else url.split('/').lastOption.getOrElse("external")
          val itemId =
            if overrideItemId.nonEmpty then overrideItemId else MediaIndexStore.itemIdFor(sid, msgKey, ord, pseudoSha)
          drafts += Draft(
            MediaIndexStore.ItemRow(
              itemId,
              sid,
              scope,
              origin,
              msgKey,
              ts,
              ord,
              role,
              nm,
              mediaKind,
              pseudoSha,
              "missing",
              "external"
            ),
            mime = "text/uri-list",
            bytes = 0L,
            locations = List(("external", url))
          )
        case LocalTarget(p) =>
          val exists = p != null && Files.isRegularFile(p)
          val nm = displayNameOf(p, nameRaw)
          if exists then
            val size = scala.util.Try(Files.size(p)).getOrElse(0L)
            val mime = if providedMime.nonEmpty then providedMime else MediaIngest.mimeOfExt(MediaIngest.extOf(nm))
            // 新消息正文本地图：复制到 uploads（≤5MB 图片）；历史消息不复制。
            val copied =
              if copyNewBody && mediaKind == "image" && size > 0L && size <= MediaIngest.MaxEmbedImageSize &&
                MediaIngest.isEmbeddableImage(nm)
              then MediaIngest.ingestImage(dataRoot, sid, p, origin, msgKey, ts, ord, role, nm)
              else None
            if copied.isEmpty then
              val sha = MediaIngest.sha256File(p)
              val itemId =
                if overrideItemId.nonEmpty then overrideItemId else MediaIndexStore.itemIdFor(sid, msgKey, ord, sha)
              val rel = uploadRef(dataRoot, os.Path(p))
              val locStorage = if origin == "social" then "social_mirror" else "upload"
              drafts += Draft(
                MediaIndexStore
                  .ItemRow(itemId, sid, scope, origin, msgKey, ts, ord, role, nm, mediaKind, sha, "ready", ""),
                mime = mime,
                bytes = size,
                locations = List((locStorage, rel))
              )
          else
            val nm2 = if nm.nonEmpty then nm else pathRaw.split("[/\\\\]").lastOption.getOrElse("unknown")
            val itemId =
              if overrideItemId.nonEmpty then overrideItemId else MediaIndexStore.itemIdFor(sid, msgKey, ord, "")
            drafts += Draft(
              MediaIndexStore
                .ItemRow(itemId, sid, scope, origin, msgKey, ts, ord, role, nm2, mediaKind, "", "missing", "not_found"),
              mime = providedMime,
              bytes = 0L,
              locations = Nil
            )

  // ── 会话索引 ─────────────────────────────────────────────────────────────

  def indexSession(
    dataRoot: os.Path,
    sid: String,
    force: Boolean = false,
    metaMap: Option[Map[String, (String, Option[String])]] = None
  ): IndexStats =
    val started = System.currentTimeMillis()
    if !isUserVisibleSession(sid) then IndexStats(durationMs = System.currentTimeMillis() - started)
    else
      val meta = metaMap.getOrElse(loadSessionMeta(dataRoot))
      val kindOpt = meta.get(sid).flatMap(_._2)
      val scope = scopeOf(sid, kindOpt)
      val sessionsDir = dataRoot / "sessions"
      val mainFile = sessionsDir / s"$sid.json"
      val uiFile = sessionsDir / s"$sid.ui.json"
      val compDir = sessionsDir / sid / "compaction"
      val archiveFiles: List[os.Path] =
        if os.isDir(compDir) then os.list(compDir).toList.filter(p => p.last.endsWith("-before.json")).sortBy(_.last)
        else Nil
      val uploadsDir = dataRoot / "uploads" / MediaIngest.sanitizeSid(sid)
      val uploadFiles: List[os.Path] =
        if os.isDir(uploadsDir) then
          os.list(uploadsDir)
            .toList
            .filter(p =>
              os.isFile(p) && {
                val e = MediaIngest.extOf(p.last)
                MediaIngest.EmbeddableImageExtensions.contains(e) || MediaIngest.VideoExtensions.contains(e)
              }
            )
            .sortBy(_.last)
        else Nil

      val curMain = statFp(mainFile)
      val curUi = statFp(uiFile)
      val curArchives = archiveFiles.map(p => p.last -> statFp(p)).toMap
      val curUploads = uploadFiles.map(p => p.last -> statFp(p)).toMap

      val prevRaw =
        MediaIndexStore.withRead(dataRoot) { conn => MediaIndexStore.getSourceFp(conn, "session:" + sid) }.flatten
      val prev = prevRaw.map(fpFromJson).getOrElse(FpState())
      val same = prevRaw.isDefined && prev.main == curMain && prev.ui == curUi &&
        prev.archives.keySet == curArchives.keySet && prev.archives == curArchives &&
        prev.uploads == curUploads
      if same && !force then IndexStats(durationMs = System.currentTimeMillis() - started)
      else
        val drafts = mutable.ArrayBuffer.empty[Draft]
        var newMainMaxTs = prev.mainMaxTs
        var newUiMaxTs = prev.uiMaxTs
        val newArchivesFp = mutable.Map.empty[String, String]
        // 已扫过的归档原样保留水位（增量：只扫新增/变化的快照）。
        prev.archives.foreach { case (k, v) => if curArchives.contains(k) then newArchivesFp += (k -> v) }
        val incremental = prevRaw.isDefined
        val prevWatermark = math.max(prev.mainMaxTs, prev.uiMaxTs)

        // 1) .ui.json（先扫，提供与 DOM 同源的 mid 身份）
        if os.isFile(uiFile) && (force || prev.ui != curUi) then
          var anchor = 0L
          JsonArrayStream.foreach(uiFile) { frame =>
            val c = frame.hcursor
            val ftype = c.downField("type").as[String].getOrElse("")
            val statedTs = c.downField("timestamp").as[Long].getOrElse(0L)
            val ts = if statedTs > 0L then statedTs else anchor
            if statedTs > 0L then anchor = statedTs
            if ts > newUiMaxTs then newUiMaxTs = ts
            ftype match
              case "user" =>
                val text = c.downField("text").as[String].getOrElse("")
                val atts = c.downField("attachments").as[List[Json]].getOrElse(Nil)
                val msgKeyBase =
                  if text.nonEmpty then ChatMessageIdentity.mid(math.max(0L, ts), "user", text)
                  else s"ts:$ts:user:0"
                atts.zipWithIndex.foreach { case (a, idx) =>
                  val ac = a.hcursor
                  val at = ac.downField("type").as[String].getOrElse("")
                  val path = ac.downField("path").as[String].getOrElse("").trim
                  val name = ac.downField("name").as[String].getOrElse("").trim
                  val mime = ac.downField("mime").as[String].orElse(ac.downField("mimeType").as[String]).getOrElse("")
                  val ext = MediaIngest.extOf(if name.nonEmpty then name else path)
                  val mk =
                    if at == "video" || MediaIngest.isVideoExt(ext) then "video"
                    else if at == "image" || MediaIngest.isEmbeddableImageExt(ext) || mime.startsWith("image/") then
                      "image"
                    else ""
                  if mk.nonEmpty && path.nonEmpty then
                    val msgKey = if text.nonEmpty then msgKeyBase else s"ts:$ts:user:$idx"
                    addLocalOccurrence(
                      dataRoot,
                      sid,
                      scope,
                      "user",
                      "user",
                      mk,
                      path,
                      name,
                      mime,
                      ts,
                      idx,
                      msgKey,
                      "",
                      drafts
                    )
                }
                if text.nonEmpty then
                  extractMarkdownImages(text).zipWithIndex.foreach { case (ref, bi) =>
                    val mk = if MediaIngest.isVideoExt(MediaIngest.extOf(ref)) then "video" else "image"
                    if MediaIngest.isEmbeddableImageExt(MediaIngest.extOf(ref)) || MediaIngest.isVideoExt(
                        MediaIngest.extOf(ref)
                      ) || ref.startsWith("http")
                    then
                      addLocalOccurrence(
                        dataRoot,
                        sid,
                        scope,
                        "body",
                        "user",
                        mk,
                        ref,
                        "",
                        "",
                        ts,
                        100 + bi,
                        msgKeyBase,
                        "",
                        drafts,
                        copyNewBody = incremental && ts > prevWatermark
                      )
                  }
              case "ai" | "agent" =>
                val text = c.downField("text").as[String].getOrElse("")
                if text.nonEmpty then
                  val msgKey = ChatMessageIdentity.mid(math.max(0L, ts), "assistant", text)
                  extractMarkdownImages(text).zipWithIndex.foreach { case (ref, bi) =>
                    val mk = if MediaIngest.isVideoExt(MediaIngest.extOf(ref)) then "video" else "image"
                    if MediaIngest.isEmbeddableImageExt(MediaIngest.extOf(ref)) || MediaIngest.isVideoExt(
                        MediaIngest.extOf(ref)
                      ) || ref.startsWith("http")
                    then
                      addLocalOccurrence(
                        dataRoot,
                        sid,
                        scope,
                        "body",
                        "assistant",
                        mk,
                        ref,
                        "",
                        "",
                        ts,
                        100 + bi,
                        msgKey,
                        "",
                        drafts,
                        copyNewBody = incremental && ts > prevWatermark
                      )
                  }
              case "tool" =>
                val label = c.downField("label").as[String].getOrElse("")
                val content = c.downField("content").as[String].getOrElse("")
                val input = c.downField("input").as[String].getOrElse("")
                processToolFrame(dataRoot, sid, scope, label, content, input, ts, drafts)
              case _ => ()
          }
        // 2) 主转录（字节区间图片 + tool_use / 正文图）
        if os.isFile(mainFile) && (force || prev.main != curMain) then
          val mainRel = relToDataRoot(dataRoot, mainFile)
          MediaArchiveScanner.scan(mainFile) { msg =>
            val role = normalizeRole(msg.role)
            if role == "user" || role == "assistant" then
              if msg.ts > newMainMaxTs then newMainMaxTs = msg.ts
              msg.images.zipWithIndex.foreach { case (img, idx) =>
                MediaArchiveScanner.sha256OfRange(mainFile.toNIO, img.byteOffset, img.byteLength).foreach {
                  case (sha, nbytes) =>
                    val ext = mimeToExt(img.mediaType)
                    val name = s"image-${sha.take(8)}.$ext"
                    val mk = messageKey(role, msg.ts, msg.text, msg.messageId, idx)
                    val id = MediaIndexStore.itemIdFor(sid, mk, idx, sha)
                    val ref = archiveRef(mainRel, img.byteOffset, img.byteLength, img.mediaType)
                    drafts += Draft(
                      MediaIndexStore
                        .ItemRow(id, sid, scope, "user", mk, msg.ts, idx, role, name, "image", sha, "ready", ""),
                      mime = img.mediaType,
                      bytes = nbytes,
                      locations = List(("archive", ref))
                    )
                }
              }
          }
          JsonArrayStream.foreach(mainFile) { m =>
            val role = normalizeRole(m.hcursor.downField("role").as[String].getOrElse(""))
            val ts = m.hcursor.downField("timestamp").as[Long].getOrElse(0L)
            if role == "user" || role == "assistant" then
              val content = m.hcursor.downField("content").focus.getOrElse(Json.Null)
              val text = extractTranscriptText(content)
              val messageId = m.hcursor.downField("messageId").as[String].getOrElse("")
              val msgKey = messageKey(role, ts, text, messageId, 0)
              if content.isArray then
                content.asArray.foreach(_.toList.zipWithIndex.foreach { case (blk, bi) =>
                  val bt = blk.hcursor.downField("type").as[String].getOrElse("")
                  if bt == "tool_use" then
                    val name = blk.hcursor.downField("name").as[String].getOrElse("")
                    val inp = blk.hcursor.downField("input").focus.getOrElse(Json.Null)
                    processToolInvocation(dataRoot, sid, scope, name, inp, ts, drafts)
                  else if bt == "tool_result" then
                    val rc = blk.hcursor.downField("content").as[String].getOrElse("")
                    val payload = extractPopPayload(rc)
                    if payload.nonEmpty then processPopItems(dataRoot, sid, scope, payload, ts, drafts)
                })
              if text.nonEmpty then
                extractMarkdownImages(text).zipWithIndex.foreach { case (ref, bi) =>
                  val ext = MediaIngest.extOf(ref)
                  if MediaIngest.isEmbeddableImageExt(ext) || MediaIngest.isVideoExt(ext) || ref.startsWith("http") then
                    val mk = if MediaIngest.isVideoExt(ext) then "video" else "image"
                    addLocalOccurrence(
                      dataRoot,
                      sid,
                      scope,
                      "body",
                      role,
                      mk,
                      ref,
                      "",
                      "",
                      ts,
                      100 + bi,
                      msgKey,
                      "",
                      drafts,
                      copyNewBody = incremental && ts > prevWatermark
                    )
                }
          }
        // 3) compaction 归档（只扫新增/变化快照；字节区间 + 流式 sha256）
        archiveFiles.foreach { af =>
          val name = af.last
          val curFp = curArchives.getOrElse(name, "missing")
          if force || prev.archives.get(name) != Some(curFp) then
            val rel = relToDataRoot(dataRoot, af)
            MediaArchiveScanner.scan(af) { msg =>
              val role = normalizeRole(msg.role)
              if role == "user" || role == "assistant" then
                msg.images.zipWithIndex.foreach { case (img, idx) =>
                  MediaArchiveScanner.sha256OfRange(af.toNIO, img.byteOffset, img.byteLength).foreach {
                    case (sha, nbytes) =>
                      val ext = mimeToExt(img.mediaType)
                      val fname = s"image-${sha.take(8)}.$ext"
                      val mk = messageKey(role, msg.ts, msg.text, msg.messageId, idx)
                      val id = MediaIndexStore.itemIdFor(sid, mk, idx, sha)
                      val ref = archiveRef(rel, img.byteOffset, img.byteLength, img.mediaType)
                      drafts += Draft(
                        MediaIndexStore
                          .ItemRow(id, sid, scope, "archive", mk, msg.ts, idx, role, fname, "image", sha, "ready", ""),
                        mime = img.mediaType,
                        bytes = nbytes,
                        locations = List(("archive", ref))
                      )
                  }
                }
            }
            newArchivesFp += (name -> curFp)
        }
        // 4) uploads/<sid>/ 未被引用的文件兜底索引（已登记 upload location 的跳过，
        //    避免对展示时已入库的 uploads/<sid>/<sha>.<ext> 再生成一条重复出现）。
        val referencedRefs = drafts.flatMap(_.locations.map(_._2)).toSet
        val existingUploadRefs: Set[String] =
          MediaIndexStore
            .withRead(dataRoot) { conn =>
              MediaIndexStore.queryAll(conn, "SELECT ref FROM media_locations WHERE storage='upload'")(_.getString(1))
            }
            .getOrElse(Nil)
            .filter(_ != null)
            .toSet
        uploadFiles.foreach { f =>
          val rel = uploadRef(dataRoot, f)
          if !referencedRefs.contains(rel) && !existingUploadRefs.contains(rel) then
            val ext = MediaIngest.extOf(f.last)
            val mk = if MediaIngest.isVideoExt(ext) then "video" else "image"
            val size = scala.util.Try(os.size(f)).getOrElse(0L)
            val sha =
              try MediaIngest.sha256File(f.toNIO)
              catch case _: Throwable => ""
            if sha.nonEmpty then
              val ts = scala.util.Try(os.mtime(f)).getOrElse(System.currentTimeMillis())
              val msgKey = s"upload:${f.last}"
              val id = MediaIndexStore.itemIdFor(sid, msgKey, 0, sha)
              drafts += Draft(
                MediaIndexStore.ItemRow(id, sid, scope, "user", msgKey, ts, 0, "user", f.last, mk, sha, "ready", ""),
                mime = MediaIngest.mimeOfExt(ext),
                bytes = size,
                locations = List(("upload", rel))
              )
        }

        // 5) 写入（一次事务）
        val written = MediaIndexStore.withWriteTx(dataRoot) { conn =>
          var n = 0
          drafts.foreach { d =>
            MediaIndexStore.writeOccurrence(conn, d.item, d.mime, d.bytes, d.locations)
            n += 1
          }
          val newFp = FpState(
            main = if os.isFile(mainFile) then curMain else prev.main,
            ui = if os.isFile(uiFile) then curUi else prev.ui,
            archives = newArchivesFp.toMap,
            uploads = curUploads,
            mainMaxTs = math.max(newMainMaxTs, prev.mainMaxTs),
            uiMaxTs = math.max(newUiMaxTs, prev.uiMaxTs)
          )
          MediaIndexStore.putSourceFp(conn, "session:" + sid, fpToJson(newFp))
          n
        }
        val archiveScanned = newArchivesFp.keySet.count(k => prev.archives.get(k) != newArchivesFp.get(k))
        IndexStats(
          sessions = 1,
          items = written,
          archives = archiveScanned,
          durationMs = System.currentTimeMillis() - started
        )
  end indexSession

  private def extractTranscriptText(content: Json): String =
    if content.isString then content.asString.getOrElse("")
    else if content.isArray then
      content.asArray
        .map(
          _.toList
            .flatMap { b =>
              if b.hcursor.downField("type").as[String].toOption.contains("text") then
                b.hcursor.downField("text").as[String].toOption
              else None
            }
            .mkString("\n")
        )
        .getOrElse("")
    else ""

  private def extractPopPayload(content: String): List[Json] =
    if content == null || !content.contains(PopSentinel) then Nil
    else
      val idx = content.indexOf(PopSentinel)
      val rest = content.substring(idx + PopSentinel.length).trim
      parser
        .parse(rest)
        .toOption
        .flatMap(_.hcursor.downField("items").as[List[Json]].toOption)
        .getOrElse(Nil)

  private def processPopItems(
    dataRoot: os.Path,
    sid: String,
    scope: String,
    items: List[Json],
    ts: Long,
    drafts: mutable.ArrayBuffer[Draft]
  ): Unit =
    items.zipWithIndex.foreach { case (item, idx) =>
      val ic = item.hcursor
      val kind = ic.downField("kind").as[String].getOrElse("")
      val path = ic.downField("path").as[String].orElse(ic.downField("filePath").as[String]).getOrElse("").trim
      val url = ic.downField("url").as[String].getOrElse("").trim
      val name = ic.downField("name").as[String].orElse(ic.downField("title").as[String]).getOrElse("").trim
      val mediaId = ic.downField("mediaId").as[String].orElse(ic.downField("itemId").as[String]).getOrElse("").trim
      val ext = MediaIngest.extOf(if path.nonEmpty then path else name)
      val mk = if kind == "video" || MediaIngest.isVideoExt(ext) then "video" else "image"
      val isMedia =
        kind == "image" || kind == "video" || MediaIngest.isEmbeddableImageExt(ext) || MediaIngest.isVideoExt(ext)
      if isMedia && path.nonEmpty then
        val msgKey = s"tool:$ts:Pop:$idx"
        addLocalOccurrence(
          dataRoot,
          sid,
          scope,
          "agent-pop",
          "assistant",
          mk,
          path,
          name,
          "",
          ts,
          idx,
          msgKey,
          mediaId,
          drafts
        )
      else if isMedia && url.startsWith("http") then
        val msgKey = s"tool:$ts:Pop:$idx"
        addLocalOccurrence(
          dataRoot,
          sid,
          scope,
          "agent-pop",
          "assistant",
          mk,
          url,
          name,
          "",
          ts,
          idx,
          msgKey,
          mediaId,
          drafts
        )
    }

  private val LocalImagePathRe =
    """(?i)((?:[A-Za-z]:[\\/]|/)[^\s"'<>]+?\.(?:png|jpe?g|gif|webp|bmp|svg))""".r

  private def processToolFrame(
    dataRoot: os.Path,
    sid: String,
    scope: String,
    label: String,
    content: String,
    input: String,
    ts: Long,
    drafts: mutable.ArrayBuffer[Draft]
  ): Unit =
    val lower = Option(label).getOrElse("").trim.toLowerCase(Locale.ROOT)
    if lower == "pop" then
      val items = extractPopPayload(content)
      if items.nonEmpty then processPopItems(dataRoot, sid, scope, items, ts, drafts)
      else
        // input 里可能只有 filePath（旧形态）
        parser.parse(input).toOption.foreach { j =>
          val inp = j.hcursor
          val path = inp.downField("filePath").as[String].orElse(inp.downField("path").as[String]).getOrElse("").trim
          val title = inp.downField("title").as[String].orElse(inp.downField("name").as[String]).getOrElse("").trim
          if path.nonEmpty && (MediaIngest.isEmbeddableImage(path) || MediaIngest.isVideo(path)) then
            val mk = if MediaIngest.isVideoExt(MediaIngest.extOf(path)) then "video" else "image"
            addLocalOccurrence(
              dataRoot,
              sid,
              scope,
              "agent-pop",
              "assistant",
              mk,
              path,
              title,
              "",
              ts,
              0,
              s"tool:$ts:Pop:0",
              "",
              drafts
            )
        }
    else if lower == "generateimage" then indexGeneratedRefs(dataRoot, sid, scope, content, input, ts, drafts)
    else if lower == "card" then indexCardRefs(dataRoot, sid, scope, content, input, ts, drafts)
    else if content.contains(PopSentinel) then
      val items = extractPopPayload(content)
      if items.nonEmpty then processPopItems(dataRoot, sid, scope, items, ts, drafts)

  private def indexGeneratedRefs(
    dataRoot: os.Path,
    sid: String,
    scope: String,
    content: String,
    input: String,
    ts: Long,
    drafts: mutable.ArrayBuffer[Draft]
  ): Unit =
    val text = Option(content).getOrElse("") + "\n" + Option(input).getOrElse("")
    val found = mutable.LinkedHashSet.empty[String]
    val mediaIds = scala.collection.mutable.LinkedHashMap.empty[String, String]
    LocalImagePathRe.findAllMatchIn(text).foreach(m => found += m.group(1))
    // JSON 字段 path（Pop 升级批载荷 items[] 优先：携带展示时入库的稳定 path + mediaId）
    parser.parse(content).toOption.foreach { j =>
      val c = j.hcursor
      c.downField("items")
        .as[List[Json]]
        .toOption
        .foreach(_.foreach { it =>
          val ic = it.hcursor
          val p = ic.downField("path").as[String].getOrElse("").trim
          val mid = ic.downField("mediaId").as[String].getOrElse("").trim
          if p.nonEmpty then
            found += p
            if mid.nonEmpty then mediaIds(p) = mid
        })
      c.downField("path").as[String].toOption.foreach {
        case p if p.nonEmpty => found += p
        case _ => ()
      }
      c.downField("result").as[String].toOption.foreach { r =>
        LocalImagePathRe.findAllMatchIn(r).foreach(m => found += m.group(1))
      }
    }
    found.toList.zipWithIndex.foreach { case (p, idx) =>
      val ext = MediaIngest.extOf(p)
      if MediaIngest.isEmbeddableImageExt(ext) || MediaIngest.isVideoExt(ext) then
        val mk = if MediaIngest.isVideoExt(ext) then "video" else "image"
        val overrideId = mediaIds.getOrElse(p, "")
        addLocalOccurrence(
          dataRoot,
          sid,
          scope,
          "generated",
          "assistant",
          mk,
          p,
          p.split("[/\\\\]").lastOption.getOrElse(""),
          "",
          ts,
          idx,
          s"tool:$ts:GenerateImage:$idx",
          overrideId,
          drafts
        )
    }

  private def indexCardRefs(
    dataRoot: os.Path,
    sid: String,
    scope: String,
    content: String,
    input: String,
    ts: Long,
    drafts: mutable.ArrayBuffer[Draft]
  ): Unit =
    val all = mutable.LinkedHashSet.empty[String]
    val raw = Option(input).getOrElse("") + "\n" + Option(content).getOrElse("")
    // nf-file 引用 path=<encoded>
    val nfRe = """path=([^&"'\s>]+)""".r
    nfRe.findAllMatchIn(raw).foreach { m =>
      val dec = scala.util.Try(java.net.URLDecoder.decode(m.group(1), "UTF-8")).getOrElse(m.group(1))
      if MediaIngest.isEmbeddableImage(dec) || MediaIngest.isVideo(dec) then all += dec
    }
    // JSON input 中的 path/src 字段
    parser
      .parse(input)
      .toOption
      .foreach(
        _.hcursor.downField("paths").as[List[String]].toOption.foreach(_.foreach(p => if p.nonEmpty then all += p))
      )
    all.toList.zipWithIndex.foreach { case (p, idx) =>
      val ext = MediaIngest.extOf(p)
      if MediaIngest.isEmbeddableImageExt(ext) || MediaIngest.isVideoExt(ext) then
        val mk = if MediaIngest.isVideoExt(ext) then "video" else "image"
        addLocalOccurrence(
          dataRoot,
          sid,
          scope,
          "card",
          "assistant",
          mk,
          p,
          p.split("[/\\\\]").lastOption.getOrElse(""),
          "",
          ts,
          idx,
          s"tool:$ts:Card:$idx",
          "",
          drafts
        )
    }

  private def processToolInvocation(
    dataRoot: os.Path,
    sid: String,
    scope: String,
    name: String,
    input: Json,
    ts: Long,
    drafts: mutable.ArrayBuffer[Draft]
  ): Unit =
    val lower = Option(name).getOrElse("").trim.toLowerCase(Locale.ROOT)
    if lower == "pop" then
      val c = input.hcursor
      val path = c.downField("filePath").as[String].orElse(c.downField("path").as[String]).getOrElse("").trim
      val title = c.downField("title").as[String].orElse(c.downField("name").as[String]).getOrElse("").trim
      if path.nonEmpty && (MediaIngest.isEmbeddableImage(path) || MediaIngest.isVideo(path)) then
        val mk = if MediaIngest.isVideoExt(MediaIngest.extOf(path)) then "video" else "image"
        addLocalOccurrence(
          dataRoot,
          sid,
          scope,
          "agent-pop",
          "assistant",
          mk,
          path,
          title,
          "",
          ts,
          0,
          s"tool:$ts:Pop:0",
          "",
          drafts
        )
      val items = c.downField("items").as[List[Json]].getOrElse(Nil)
      if items.nonEmpty then processPopItems(dataRoot, sid, scope, items, ts, drafts)
    else if lower == "generateimage" then
      val text = input.noSpaces
      indexGeneratedRefs(
        dataRoot,
        sid,
        scope,
        input.hcursor.downField("path").as[String].getOrElse(""),
        text,
        ts,
        drafts
      )
    else if lower == "card" then indexCardRefs(dataRoot, sid, scope, "", input.noSpaces, ts, drafts)

  /** 后台守护增量入口：扫全部会话（fp 未变跳过）+ social.db。 */
  def syncChanged(dataRoot: os.Path, force: Boolean = false): IndexStats =
    val started = System.currentTimeMillis()
    val meta = loadSessionMeta(dataRoot)
    var s = 0
    var items = 0
    var archives = 0
    val ids = listSessionIds(dataRoot)
    ids.foreach { sid =>
      val st = indexSession(dataRoot, sid, force, Some(meta))
      if st.sessions > 0 then
        s += st.sessions
        items += st.items
        archives += st.archives
    }
    val social = indexSocialAll(dataRoot, force)
    IndexStats(
      sessions = s,
      items = items,
      archives = archives,
      social = social,
      durationMs = System.currentTimeMillis() - started
    )

  // ── social.db（好友 / 群聊 / 设备）───────────────────────────────────────

  def listSocialConversations(dataRoot: os.Path): List[(String, String)] =
    val db = dataRoot / "social-db" / "social.db"
    if !os.isFile(db) then Nil
    else
      val cfg = new org.sqlite.SQLiteConfig()
      cfg.setReadOnly(true)
      val conn = DriverManager.getConnection("jdbc:sqlite:" + db.toString, cfg.toProperties)
      try
        val st = conn.createStatement()
        try
          val rs = st.executeQuery("SELECT conversation_id, kind FROM conversations")
          val b = List.newBuilder[(String, String)]
          try while rs.next() do b += ((rs.getString(1), Option(rs.getString(2)).getOrElse("friend")))
          finally rs.close()
          b.result()
        finally st.close()
      catch case _: Throwable => Nil
      finally
        try conn.close()
        catch case _: Throwable => ()

  def listSocialConversationIds(dataRoot: os.Path): List[String] = listSocialConversations(dataRoot).map(_._1)

  def indexSocialAll(dataRoot: os.Path, force: Boolean = false): Int =
    val convs = listSocialConversations(dataRoot)
    if convs.isEmpty then 0
    else
      val scopes = convs.map { case (id, kind) => id -> kind }.toMap
      convs.map(_._1).distinct.map(cid => indexSocialConversation(dataRoot, cid, force, scopes.get(cid))).sum

  def indexSocialConversation(
    dataRoot: os.Path,
    convId: String,
    force: Boolean = false,
    kindOpt: Option[String] = None
  ): Int =
    val db = dataRoot / "social-db" / "social.db"
    if !os.isFile(db) || convId == null || convId.trim.isEmpty then 0
    else
      val kind = kindOpt.getOrElse {
        listSocialConversations(dataRoot).collectFirst { case (id, k) if id == convId => k }.getOrElse("friend")
      }
      val scope = kind match
        case "group" => "group"
        case "device" => "device"
        case _ => "friend"
      val sessionKey = "social:" + convId
      val mediaRoot = dataRoot / "social-media"
      val convMediaDir = mediaRoot / MediaIngest.sanitizeSid(convId)
      val mirrorFiles: List[(String, String)] =
        if os.isDir(convMediaDir) then os.list(convMediaDir).toList.filter(os.isFile).map(p => p.last -> statFp(p))
        else Nil
      val mirrorFp = mirrorFiles.map { case (n, fp) => s"$n=$fp" }.sorted.mkString("|")

      val cfg = new org.sqlite.SQLiteConfig()
      cfg.setReadOnly(true)
      val conn = DriverManager.getConnection("jdbc:sqlite:" + db.toString, cfg.toProperties)
      try
        val maxId: Long =
          val ps = conn.prepareStatement("SELECT COALESCE(MAX(message_id), 0) FROM messages WHERE conversation_id = ?")
          try
            ps.setString(1, convId)
            val r2 = ps.executeQuery()
            try if r2.next() then r2.getLong(1) else 0L
            finally r2.close()
          finally ps.close()
        val fp = s"max:$maxId|mirrors:$mirrorFp"
        val prev = MediaIndexStore.withRead(dataRoot) { c => MediaIndexStore.getSourceFp(c, sessionKey) }.flatten
        if !force && prev.contains(fp) then 0
        else
          val drafts = mutable.ArrayBuffer.empty[Draft]
          val ps = conn.prepareStatement(
            """SELECT message_id, sender_id, created_at, attachments_json, media_path
              |FROM messages WHERE conversation_id = ? ORDER BY message_id ASC""".stripMargin
          )
          try
            ps.setString(1, convId)
            val rs = ps.executeQuery()
            try
              while rs.next() do
                val msgId = rs.getLong("message_id")
                val tsRaw = rs.getLong("created_at")
                val ts = if tsRaw > 0L && tsRaw < 100000000000L then tsRaw * 1000L else tsRaw
                val attRaw = Option(rs.getString("attachments_json")).getOrElse("")
                val mediaPathRaw = Option(rs.getString("media_path")).getOrElse("")
                val mediaPaths: Map[String, String] =
                  if mediaPathRaw.trim.isEmpty then Map.empty
                  else if mediaPathRaw.trim.startsWith("{") then
                    parser.parse(mediaPathRaw).toOption.flatMap(_.as[Map[String, String]].toOption).getOrElse(Map.empty)
                  else Map("default" -> mediaPathRaw.trim)
                val atts = parser.parse(attRaw).toOption.flatMap(_.asArray).map(_.toList).getOrElse(Nil)
                atts.zipWithIndex.foreach { case (att, idx) =>
                  val ac = att.hcursor
                  val attId = ac.downField("id").as[String].getOrElse("")
                  val name = ac.downField("name").as[String].getOrElse("").trim
                  val stateRaw = ac.downField("state").as[String].getOrElse("").trim.toLowerCase(Locale.ROOT)
                  val shaRaw = ac.downField("sha256").as[String].getOrElse("").trim
                  val previewMime = ac.downField("preview").downField("mime").as[String].getOrElse("")
                  val ext = MediaIngest.extOf(if name.nonEmpty then name else "")
                  val mediaKind =
                    if MediaIngest.isVideoExt(ext) || previewMime.startsWith("video/") then "video"
                    else if MediaIngest.isEmbeddableImageExt(ext) || previewMime.startsWith("image/") || ext.isEmpty
                    then "image"
                    else ""
                  if mediaKind.nonEmpty && attId.nonEmpty then
                    val mirrorCandidate: Option[Path] =
                      mediaPaths
                        .get(attId)
                        .orElse(mediaPaths.get("default"))
                        .flatMap { raw =>
                          val cleaned = raw.replace('\\', '/')
                          val direct =
                            try Some(Paths.get(raw))
                            catch case _: Throwable => None
                          val fromRoot = dataRoot.toNIO.resolve(cleaned)
                          List(direct, Some(fromRoot)).flatten.find(p => Files.isRegularFile(p))
                        }
                        .orElse {
                          val fallback = mediaRoot / MediaIngest.sanitizeSid(convId) /
                            s"${MediaIngest.sanitizeSid(attId)}-${name.split("[/\\\\]").lastOption.getOrElse(name)}"
                          if os.isFile(fallback) then Some(fallback.toNIO) else None
                        }
                    val msgKey = s"social:$convId:$msgId"
                    val itemBaseName = if name.nonEmpty then name else s"$attId"
                    def refJson(pathStr: String): String =
                      Json
                        .obj(
                          "conversationId" -> convId.asJson,
                          "attachmentId" -> attId.asJson,
                          "name" -> itemBaseName.asJson,
                          "path" -> pathStr.asJson
                        )
                        .noSpaces
                    mirrorCandidate match
                      case Some(mp) =>
                        val shaActual =
                          if shaRaw.nonEmpty then shaRaw
                          else
                            try MediaIngest.sha256File(mp)
                            catch case _: Throwable => ""
                        if shaActual.nonEmpty then
                          val size = scala.util.Try(Files.size(mp)).getOrElse(0L)
                          val mime =
                            if previewMime.nonEmpty && !previewMime.contains("webp") then previewMime
                            else MediaIngest.mimeOfExt(ext)
                          val relPath = relToDataRoot(dataRoot, os.Path(mp))
                          val id = MediaIndexStore.itemIdFor(sessionKey, msgKey, idx, shaActual)
                          drafts += Draft(
                            MediaIndexStore.ItemRow(
                              id,
                              sessionKey,
                              scope,
                              "social",
                              msgKey,
                              ts,
                              idx,
                              "",
                              itemBaseName,
                              mediaKind,
                              shaActual,
                              "ready",
                              ""
                            ),
                            mime = mime,
                            bytes = size,
                            locations = List(("social_mirror", refJson(relPath)))
                          )
                      case None =>
                        val expired = stateRaw == "expired" || stateRaw.contains("expired")
                        if expired then
                          val shaKey =
                            if shaRaw.nonEmpty then shaRaw
                            else "exp:" + MediaIndexStore.sha256Hex(convId + "\u0000" + attId).take(24)
                          val id = MediaIndexStore.itemIdFor(sessionKey, msgKey, idx, shaKey)
                          drafts += Draft(
                            MediaIndexStore.ItemRow(
                              id,
                              sessionKey,
                              scope,
                              "social",
                              msgKey,
                              ts,
                              idx,
                              "",
                              itemBaseName,
                              mediaKind,
                              shaKey,
                              "missing",
                              "expired"
                            ),
                            mime = MediaIngest.mimeOfExt(ext),
                            bytes = 0L,
                            locations = Nil
                          )
                        else
                          // 未镜像、未过期：查看器取字节时按需经上游取回并落 social-media（补记裁定 ②）。
                          val shaKey =
                            if shaRaw.nonEmpty then shaRaw
                            else "psha:" + MediaIndexStore.sha256Hex(convId + "\u0000" + attId).take(24)
                          val id = MediaIndexStore.itemIdFor(sessionKey, msgKey, idx, shaKey)
                          drafts += Draft(
                            MediaIndexStore.ItemRow(
                              id,
                              sessionKey,
                              scope,
                              "social",
                              msgKey,
                              ts,
                              idx,
                              "",
                              itemBaseName,
                              mediaKind,
                              shaKey,
                              "ready",
                              ""
                            ),
                            mime = MediaIngest.mimeOfExt(ext),
                            bytes = 0L,
                            locations = List(("social_mirror", refJson("")))
                          )
                }
            finally rs.close()
          finally ps.close()
          val n = MediaIndexStore.withWriteTx(dataRoot) { c =>
            var count = 0
            drafts.foreach { d =>
              // 外观行唯一化（上滑循环修复批 2026-12-20）：先删同 (msg_key, ord) 的
              // 旧键行（如 psha 占位行），再落本次行 —— 未镜像→已镜像换键后同一张图
              // 不得留两行（旧 psha 行不删 = /api/media 同图两行 = 查看器上滑重复）。
              MediaIndexStore.deleteSupersededAppearance(c, d.item)
              MediaIndexStore.writeOccurrence(c, d.item, d.mime, d.bytes, d.locations)
              count += 1
            }
            MediaIndexStore.putSourceFp(c, sessionKey, fp)
            count
          }
          n
      catch case _: Throwable => 0
      finally
        try conn.close()
        catch case _: Throwable => ()
  end indexSocialConversation
