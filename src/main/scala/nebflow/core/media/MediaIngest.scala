package nebflow.core.media

import io.circe.parser

import java.nio.file.{Files, Path, Paths, StandardCopyOption}
import java.util.Locale

/**
 * 展示时入库（方案 v3 §3.3 / P4）：把展示给作者的本地图片复制到
 * `<dataRoot>/uploads/<sid>/<sha256>.<ext>`（内容寻址），登记
 * `media_items / media_assets / media_locations`，返回稳定路径与 mediaId。
 *
 * 门限与 FileRefs 内联闸同口径：单图 ≤ 5MB、仅图片扩展名（png/jpg/jpeg/gif/
 * webp/svg/bmp）；非图片不处理、>5MB 不复制、失败不改原展示（调用方 best-effort）。
 */
object MediaIngest:

  val MaxEmbedImageSize: Long = 5L * 1024 * 1024

  val EmbeddableImageExtensions: Set[String] =
    Set("png", "jpg", "jpeg", "gif", "webp", "svg", "bmp")
  val VideoExtensions: Set[String] = Set("mp4", "webm", "mov", "m4v", "ogv")
  val AudioExtensions: Set[String] = Set("mp3", "wav", "ogg", "m4a", "aac", "flac", "opus")

  final case class Ingested(
    sha256: String,
    stablePath: String,
    relPath: String,
    itemId: String,
    mediaKind: String,
    bytes: Long,
    name: String
  )

  def extOf(nameOrPath: String): String =
    val base = Option(nameOrPath).getOrElse("").split("[/\\\\?#]").lastOption.getOrElse("")
    val i = base.lastIndexOf('.')
    if i < 0 || i == base.length - 1 then "" else base.substring(i + 1).toLowerCase(Locale.ROOT)

  def isEmbeddableImage(nameOrPath: String): Boolean = EmbeddableImageExtensions.contains(extOf(nameOrPath))
  def isVideo(nameOrPath: String): Boolean = VideoExtensions.contains(extOf(nameOrPath))
  def isAudio(nameOrPath: String): Boolean = AudioExtensions.contains(extOf(nameOrPath))

  /** 扩展名直判（调用方已算出 ext 时用；上三者传的是 path/name）。 */
  def isEmbeddableImageExt(ext: String): Boolean =
    EmbeddableImageExtensions.contains(Option(ext).getOrElse("").toLowerCase(Locale.ROOT))
  def isVideoExt(ext: String): Boolean = VideoExtensions.contains(Option(ext).getOrElse("").toLowerCase(Locale.ROOT))
  def isAudioExt(ext: String): Boolean = AudioExtensions.contains(Option(ext).getOrElse("").toLowerCase(Locale.ROOT))

  def mimeOfExt(ext: String): String = ext.toLowerCase(Locale.ROOT) match
    case "png" => "image/png"
    case "jpg" | "jpeg" => "image/jpeg"
    case "gif" => "image/gif"
    case "webp" => "image/webp"
    case "svg" => "image/svg+xml"
    case "bmp" => "image/bmp"
    case "mp4" => "video/mp4"
    case "webm" => "video/webm"
    case "mov" => "video/quicktime"
    case "m4v" => "video/x-m4v"
    case "ogv" => "video/ogg"
    case "mp3" => "audio/mpeg"
    case "wav" => "audio/wav"
    case "ogg" => "audio/ogg"
    case _ => "application/octet-stream"

  def sanitizeSid(sid: String): String =
    val s = Option(sid).getOrElse("").trim.replaceAll("[^A-Za-z0-9._-]", "_")
    if s.isEmpty || s == "." || s == ".." then "unknown" else s

  def resolveLocalPath(dataRoot: os.Path, rawPath: String): Option[Path] =
    val p = Option(rawPath).getOrElse("").trim
    if p.isEmpty then None
    else
      val cleaned = p.replace('\\', '/')
      val candidates =
        if cleaned.startsWith("file:///") then List(Paths.get(cleaned.stripPrefix("file:///")))
        else
          val direct =
            try Some(Paths.get(p))
            catch case _: Throwable => None
          direct.toList ++ List(dataRoot.toNIO.resolve(cleaned))
      candidates.find(c => Files.isRegularFile(c))

  /** 文件 sha256（流式，用于已有本地文件）。 */
  def sha256File(path: Path): String =
    val md = java.security.MessageDigest.getInstance("SHA-256")
    val in = Files.newInputStream(path)
    try
      val buf = new Array[Byte](64 * 1024)
      var n = in.read(buf)
      while n >= 0 do
        if n > 0 then md.update(buf, 0, n)
        n = in.read(buf)
    finally in.close()
    md.digest().map(b => f"${b & 0xff}%02x").mkString

  /** 会话 scope（bot / temp / ask）——Bot/Temp/Ask 用户可见会话统一视为可展示会话。 */
  def displayScopeOf(dataRoot: os.Path, sid: String): String =
    val id = Option(sid).getOrElse("")
    if id.startsWith("ask-") then "ask"
    else
      val fromIndex =
        scala.util
          .Try {
            val idx = dataRoot / "sessions" / "_index.json"
            if os.isFile(idx) then
              parser
                .parse(os.read(idx))
                .toOption
                .flatMap(_.hcursor.downField("sessions").as[List[io.circe.Json]].toOption)
                .flatMap { list =>
                  list
                    .find(j => j.hcursor.downField("id").as[String].toOption.contains(id))
                    .flatMap(_.hcursor.downField("sessionKind").as[String].toOption)
                }
            else None
          }
          .toOption
          .flatten
      fromIndex.map(_.trim.toLowerCase(Locale.ROOT)) match
        case Some("temp") => "temp"
        case Some("ask") => "ask"
        case Some("bot") => "bot"
        case _ =>
          val low = id.toLowerCase(Locale.ROOT)
          if low.startsWith("temp-") || low.startsWith("temp_") then "temp" else "bot"

  /**
   * 展示时入库：复制图片到 `uploads/<sid>/<sha256>.<ext>` 并登记。
   * 失败返回 None（调用方保留原展示）。
   */
  def ingestImage(
    dataRoot: os.Path,
    sid: String,
    srcPath: Path,
    origin: String,
    msgKey: String,
    ts: Long,
    ord: Int = 0,
    role: String = "assistant",
    name: String = ""
  ): Option[Ingested] =
    try
      if sid == null || sid.trim.isEmpty then None
      else if srcPath == null || !Files.isRegularFile(srcPath) then None
      else
        val ext = extOf(srcPath.getFileName.toString)
        val size = Files.size(srcPath)
        if !EmbeddableImageExtensions.contains(ext) || size <= 0L || size > MaxEmbedImageSize then None
        else
          val bytes = Files.readAllBytes(srcPath)
          val sha = MediaIndexStore.sha256Hex(bytes)
          val safeSid = sanitizeSid(sid)
          val destDir = dataRoot / "uploads" / safeSid
          os.makeDir.all(destDir)
          val dest = destDir / s"$sha.$ext"
          if !os.isFile(dest) then
            val tmp = destDir / s".$sha.$ext.tmp"
            Files.write(tmp.toNIO, bytes)
            try Files.move(tmp.toNIO, dest.toNIO, StandardCopyOption.REPLACE_EXISTING)
            catch
              case _: Throwable =>
                if !os.isFile(dest) then os.write.over(dest, bytes)
                try os.remove(tmp)
                catch case _: Throwable => ()
          val relPath = s"uploads/$safeSid/$sha.$ext"
          val mime = mimeOfExt(ext)
          val displayName =
            if name != null && name.trim.nonEmpty then name.trim
            else Option(srcPath.getFileName).map(_.toString).getOrElse(s"$sha.$ext")
          val mk = if msgKey != null && msgKey.nonEmpty then msgKey else s"uploads:$sha"
          val itemId = MediaIndexStore.itemIdFor(sid, mk, ord, sha)
          val scope = displayScopeOf(dataRoot, sid)
          MediaIndexStore.withWriteTx(dataRoot) { conn =>
            val item = MediaIndexStore.ItemRow(
              itemId = itemId,
              sessionKey = sid,
              scope = scope,
              origin = origin,
              msgKey = mk,
              ts = if ts > 0L then ts else System.currentTimeMillis(),
              ord = ord,
              role = role,
              name = displayName,
              mediaKind = "image",
              sha256 = sha,
              state = "ready",
              missingReason = ""
            )
            MediaIndexStore.writeOccurrence(
              conn,
              item,
              mime = mime,
              bytes = size,
              locations = List(("upload", relPath))
            )
          }
          Some(Ingested(sha, dest.toString, relPath, itemId, "image", size, displayName))
    catch case _: Throwable => None

  /** GenerateImage 入库（原 imagegen/ 文件保留不删，副本进 uploads）。 */
  def ingestGeneratedImage(
    dataRoot: os.Path,
    sid: String,
    srcPath: Path,
    name: String,
    ts: Long = 0L
  ): Option[Ingested] =
    ingestImage(
      dataRoot,
      sid,
      srcPath,
      origin = "generated",
      msgKey = s"tool:${if ts > 0L then ts else System.currentTimeMillis()}:GenerateImage:0",
      ts = if ts > 0L then ts else System.currentTimeMillis(),
      ord = 0,
      role = "assistant",
      name = name
    )

  /** Card 引用图入库（origin=card）。 */
  def copyImageForCard(
    dataRoot: os.Path,
    sid: String,
    srcPath: Path,
    ts: Long,
    ord: Int,
    name: String = ""
  ): Option[Ingested] =
    ingestImage(
      dataRoot,
      sid,
      srcPath,
      origin = "card",
      msgKey = s"tool:$ts:Card:$ord",
      ts = ts,
      ord = ord,
      role = "assistant",
      name = name
    )
