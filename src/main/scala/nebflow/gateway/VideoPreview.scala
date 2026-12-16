package nebflow.gateway

import cats.effect.IO
import io.circe.parser.parse
import nebflow.core.browser.BrowserRecording
import org.http4s.*
import org.http4s.headers.`Content-Type`

import java.nio.file.{Files, Path, Paths, StandardCopyOption}
import java.util.concurrent.ConcurrentHashMap

/**
 * 视频 720p 低码率预览码流腿（媒体压缩批 P2，2026-12-16 · 作者拍板 Q3 做）。
 *
 * 出口：`GET /api/nf-obj/<cid>/<name>?vp=1`
 *   · 产物 `<dataRoot>/cache/video-preview/<vCid>.mp4`，`vCid = sha256("<cid>:vp")[0:32]`；
 *   · 命中：强 ETag=`"<vCid>"` + `private, max-age=31536000, immutable` + **单段 Range**
 *     （206/Content-Range/Accept-Ranges，`<video>` seek 必需）；
 *   · 未命中：懒转码（并发 1、墙钟 300s、CRF 30 / 720 长边 / AAC 96k / faststart）；
 *   · 诚实回退（绝不让 ?vp=1 变成失败面）：未触发（≤8 MiB 且 长边 ≤1280 且 时长 ≤15s）、
 *     扩展名不在白名单、缺 ffmpeg / ffmpeg 无 libx264+aac+mp4（例如 Playwright 精简构建）、
 *     探测/转码失败/超时 ⇒ **原视频流**（带 Range + `private, max-age=300`）。
 *
 * ffmpeg 解析（复用 BrowserRecording 的解析顺序 + 新增 `media.ffmpegPath` 配置）：
 *   1. `nebflow.json` 的 `media.ffmpegPath`（显式配置永远赢）；
 *   2. env `NEBFLOW_RECORDER_FFMPEG`（BrowserRecording 既有环境键）；
 *   3. Playwright 浏览器缓存里的 `ffmpeg-*`；
 *   4. PATH 的 `ffmpeg` / `ffmpeg.exe`。
 * 解析到之后还要过**能力探测**（`-encoders` 含 libx264 + aac、`-muxers` 含 mp4）——
 * Playwright 精简构建会被诚实判为不可用而回退原视频。
 */
object VideoPreview:

  /** 配置块键（`nebflow.json` → `media.ffmpegPath`）。 */
  val ConfigKey = "media"
  val FfmpegPathKey = "ffmpegPath"

  /** 预览码流产物的缓存根（测试可注入）。 */
  def defaultCacheDir: os.Path = nebflow.shared.PathUtil.dataRoot / "cache" / "video-preview"

  /** 转码触发阈值（设计稿 §3 参数表）。 */
  val TriggerBytes: Long = 8L * 1024 * 1024
  val TriggerLongEdge: Int = 1280
  val TriggerDurationS: Double = 15.0

  /** 转码参数 / 预算。 */
  val MaxLongEdge: Int = 720
  val Crf: Int = 30
  val AudioBitrate: String = "96k"
  val TimeoutMs: Long = 300_000L

  /** 输入白名单扩展名（其余扩展名不转，回退原件）。 */
  val AllowedInputExts: Set[String] = Set("mp4", "mov", "webm", "ogv")

  /** vCid 位数（同 thumbCid / posterCid 族）。 */
  val VCidHexChars: Int = 32

  private val Immutable = "private, max-age=31536000, immutable"
  private val FallbackCacheControl = "private, max-age=300"

  /** 转码并发闸 = 1（后台队列语义：同一时刻只转一条）。 */
  private val transcodeGate = new java.util.concurrent.Semaphore(1)

  /** 能力探测缓存（binary 路径 → (mtimeMs, ok)）。 */
  private final case class CapEntry(mtimeMs: Long, ok: Boolean)
  private val capCache = new ConcurrentHashMap[String, CapEntry]()

  /** `vCid = sha256("<cid>:vp")` 前 32 hex。 */
  def vCid(cid: String): String =
    val md = java.security.MessageDigest.getInstance("SHA-256")
    md.update(s"$cid:vp".getBytes("UTF-8"))
    md.digest().take(VCidHexChars / 2).map(b => "%02x".format(b & 0xff)).mkString

  /** 命中面：`<cacheDir>/<vCid>.mp4`。 */
  def cached(cacheDir: os.Path, vCidValue: String): Option[os.Path] =
    val p = cacheDir / s"$vCidValue.mp4"
    if os.exists(p) && os.isFile(p) && os.size(p) > 0L then Some(p) else None

  // ── ffmpeg 解析 + 能力探测 ──────────────────────────────────────────────

  /** 纯解析：`media.ffmpegPath`（nebflow.json 文本）。 */
  def parseFfmpegPath(configJson: String): Option[String] =
    parse(configJson).toOption
      .flatMap(_.hcursor.downField(ConfigKey).downField(FfmpegPathKey).as[String].toOption)
      .map(_.trim)
      .filter(_.nonEmpty)

  /** 读数据根的配置（失败/缺席 ⇒ None，绝不抛）。 */
  def configuredFfmpegPath(): Option[Path] =
    try
      val cfg = nebflow.shared.PathUtil.configJsonReadPath(nebflow.shared.PathUtil.dataRoot)
      if os.exists(cfg) then parseFfmpegPath(os.read(cfg)).map(Paths.get(_)).filter(Files.isRegularFile(_))
      else None
    catch case _: Throwable => None

  /** PATH 查找（带 PATHEXT 风格后缀）。 */
  private def onPath(name: String, env: String => Option[String], osName: String): Option[Path] =
    val exts = if osName.toLowerCase.contains("win") then List(".exe", ".cmd", ".bat", "") else List("")
    val sep = java.io.File.pathSeparatorChar
    env("PATH").toList
      .flatMap(_.split(sep).toList)
      .iterator
      .flatMap(dir => exts.iterator.map(e => Paths.get(dir, name + e)))
      .find(p => Files.isRegularFile(p))

  /**
   * 解析顺序：`media.ffmpegPath` 配置 → env `NEBFLOW_RECORDER_FFMPEG` → Playwright 缓存 →
   * PATH。只返回**真实存在**的可执行文件（"ffmpeg" 名义存在不可检时由能力探测兜底拒绝）。
   */
  def resolveFfmpeg(
    configured: => Option[Path] = configuredFfmpegPath(),
    env: String => Option[String] = sys.env.get,
    osName: String = System.getProperty("os.name", ""),
    onPathLookup: (String, String => Option[String], String) => Option[Path] = onPath
  ): Option[Path] =
    val fromEnvOrPlaywright = BrowserRecording.ffmpegExecutable(env, osName).toList
    val candidates = configured.toList ++ fromEnvOrPlaywright ++ onPathLookup("ffmpeg", env, osName).toList
    candidates.iterator
      .filter(p => Files.isRegularFile(p))
      .find(p => true)

  /** 能力探测：ffmpeg 是否具备 libx264 编码器 + aac 编码器 + mp4 muxer。带 mtime 缓存。 */
  def supportsFullTranscode(bin: Path): Boolean =
    try
      val key = bin.toAbsolutePath.toString
      val mtime = Files.getLastModifiedTime(bin).toMillis
      Option(capCache.get(key)) match
        case Some(e) if e.mtimeMs == mtime => e.ok
        case _ =>
          val ok = probeEncoders(bin)
          capCache.put(key, CapEntry(mtime, ok))
          ok
    catch case _: Throwable => false

  private def probeEncoders(bin: Path): Boolean =
    val enc = runCapture(Seq(bin.toString, "-hide_banner", "-encoders"))
    val mux = runCapture(Seq(bin.toString, "-hide_banner", "-muxers"))
    val hasX264 = enc.exists(l => l.contains("libx264"))
    val hasAac = enc.exists(l => l.split("\\s+").contains("aac"))
    val hasMp4 = mux.exists(l => l.split("\\s+").contains("mp4"))
    hasX264 && hasAac && hasMp4

  private def runCapture(args: Seq[String]): List[String] =
    try
      val r = os.proc(args).call(check = false, mergeErrIntoOut = true, timeout = 15000L)
      r.out.text().linesIterator.toList
    catch case _: Throwable => Nil

  /** ffprobe 探测（同级目录优先，否则 PATH）；失败 ⇒ None。 */
  private[gateway] final case class VideoInfo(durationS: Double, width: Int, height: Int)

  private def ffprobeOf(bin: Path): Option[Path] =
    val name = if System.getProperty("os.name", "").toLowerCase.contains("win") then "ffprobe.exe" else "ffprobe"
    val sibling = bin.toAbsolutePath.getParent.resolve(name)
    if Files.isRegularFile(sibling) then Some(sibling)
    else onPath("ffprobe", k => sys.env.get(k), System.getProperty("os.name", ""))

  def probe(bin: Path, src: Path): Option[VideoInfo] =
    ffprobeOf(bin).flatMap { ffprobe =>
      try
        val r = os
          .proc(
            ffprobe.toString,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height:format=duration",
            "-of",
            "json",
            src.toString
          )
          .call(check = false, mergeErrIntoOut = true, timeout = 20000L)
        if r.exitCode != 0 then None
        else
          val txt = r.out.text()
          parse(txt).toOption.flatMap { j =>
            val stream = j.hcursor.downField("streams").downArray
            val w = stream.downField("width").as[Int].toOption
            val h = stream.downField("height").as[Int].toOption
            val dur = j.hcursor
              .downField("format")
              .downField("duration")
              .as[String]
              .toOption
              .flatMap(_.toDoubleOption)
              .orElse(j.hcursor.downField("format").downField("duration").as[Double].toOption)
            for ww <- w; hh <- h; dd <- dur yield VideoInfo(dd, ww, hh)
          }
      catch case _: Throwable => None
    }

  /** 触发判据（纯函数）：>8 MiB 或 长边 >1280 或 时长 >15s。 */
  def needsTranscode(sizeBytes: Long, info: Option[VideoInfo]): Boolean =
    sizeBytes > TriggerBytes ||
      info.exists(i => math.max(i.width, i.height) > TriggerLongEdge || i.durationS > TriggerDurationS)

  /** 扩展名白名单（按 URL name）。 */
  private def extOf(name: String): String =
    val dot = name.lastIndexOf('.')
    if dot >= 0 then name.substring(dot + 1).toLowerCase else ""

  /** 转码命令（纯函数，单测钉形）。 */
  private def transcodeCommand(bin: Path, src: Path, out: Path): Seq[String] =
    val scale =
      "scale='if(gte(iw,ih),trunc(min(720,iw)/2)*2,-2)':'if(gte(iw,ih),-2,trunc(min(720,ih)/2)*2)'"
    Seq(
      bin.toString,
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      src.toString,
      "-vf",
      scale,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      Crf.toString,
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      AudioBitrate,
      "-movflags",
      "+faststart",
      "-f",
      "mp4",
      out.toString
    )

  /**
   * 懒转码：命中已缓存 ⇒ 直接返回；否则在并发闸（1）内跑 ffmpeg（墙钟 300s），
   * 成功原子 move 进缓存。任何失败 ⇒ Left(原因)（调用方回退原视频流）。
   */
  def ensurePreview(bin: Path, src: Path, cacheDir: os.Path, vCidValue: String): Either[String, os.Path] =
    cached(cacheDir, vCidValue) match
      case Some(hit) => Right(hit)
      case None =>
        val acquired = transcodeGate.tryAcquire()
        if !acquired then Left("transcode-busy")
        else
          try
            cached(cacheDir, vCidValue) match
              case Some(hit) => Right(hit)
              case None =>
                os.makeDir.all(cacheDir)
                val tmp = cacheDir / s"$vCidValue.part.mp4"
                try
                  val r = os
                    .proc(transcodeCommand(bin, src, tmp.toNIO))
                    .call(
                      check = false,
                      mergeErrIntoOut = true,
                      timeout = TimeoutMs
                    )
                  if r.exitCode != 0 || !os.exists(tmp) || os.size(tmp) == 0L then
                    try os.remove(tmp)
                    catch case _: Throwable => ()
                    Left(s"ffmpeg-rc-${r.exitCode}")
                  else
                    val target = cacheDir / s"$vCidValue.mp4"
                    Files.move(tmp.toNIO, target.toNIO, StandardCopyOption.REPLACE_EXISTING)
                    Right(target)
                catch
                  case _: Throwable =>
                    try os.remove(tmp)
                    catch case _: Throwable => ()
                    Left("ffmpeg-failed")
          finally transcodeGate.release()

  // ── HTTP 腿 ────────────────────────────────────────────────────────────

  /**
   * `?vp=1` 入口：命中/懒转码成功 ⇒ 预览码流（Range + immutable）；否则原视频流。
   *  `resolveBin` / `supportCheck` 可注入（单测钉 fallback 分支；生产走默认）。
   */
  def serve(
    req: Request[IO],
    entry: NfObjEntry,
    name: String,
    cacheDir: os.Path,
    resolveBin: () => Option[Path] = () => resolveFfmpeg(),
    supportCheck: Path => Boolean = supportsFullTranscode
  ): IO[Response[IO]] =
    val vcid = vCid(entry.cid)
    cached(cacheDir, vcid) match
      case Some(file) =>
        serveFile(req, file.toNIO, "\"" + vcid + "\"", Immutable, "video/mp4", entry.mtimeMs)
      case None =>
        if !AllowedInputExts.contains(extOf(name)) then serveFallback(req, entry, name)
        else
          val resolved = resolveBin()
          resolved.filter(supportCheck) match
            case None => serveFallback(req, entry, name)
            case Some(bin) =>
              IO.blocking {
                val src = Paths.get(entry.realPath)
                val info = probe(bin, src)
                if !needsTranscode(entry.size, info) then Left("no-transcode-needed")
                else ensurePreview(bin, src, cacheDir, vcid)
              }.flatMap {
                case Right(file) =>
                  serveFile(req, file.toNIO, "\"" + vcid + "\"", Immutable, "video/mp4", entry.mtimeMs)
                case Left(_) => serveFallback(req, entry, name)
              }

  /** 回退：原视频流（带 Range；`private, max-age=300` 非 immutable —— 装好 ffmpeg 后可升级）。 */
  private def serveFallback(req: Request[IO], entry: NfObjEntry, name: String): IO[Response[IO]] =
    val ct =
      val dot = name.lastIndexOf('.')
      if dot < 0 then "application/octet-stream"
      else
        MediaType
          .forExtension(name.substring(dot + 1).toLowerCase)
          .map(mt => s"${mt.mainType}/${mt.subType}")
          .getOrElse("application/octet-stream")
    serveFile(req, Paths.get(entry.realPath), "\"" + entry.cid + "\"", FallbackCacheControl, ct, entry.mtimeMs)

  /** 单段 Range 文件服务（与 `/api/nf-file` 的 Range 语义同形）。 */
  private def serveFile(
    req: Request[IO],
    file: Path,
    etag: String,
    cacheControl: String,
    contentType: String,
    mtimeMs: Long
  ): IO[Response[IO]] =
    val lm = Header.Raw(
      org.typelevel.ci.CIString("Last-Modified"),
      java.time.format.DateTimeFormatter
        .ofPattern("EEE, dd MMM yyyy HH:mm:ss 'GMT'", java.util.Locale.US)
        .withZone(java.time.ZoneOffset.UTC)
        .format(java.time.Instant.ofEpochMilli(mtimeMs))
    )
    if NfFileRoutes.etagMatches(req, etag) then
      IO.pure(
        Response[IO](Status.NotModified).putHeaders(
          Header.Raw(org.typelevel.ci.CIString("ETag"), etag),
          Header.Raw(org.typelevel.ci.CIString("Cache-Control"), cacheControl),
          lm
        )
      )
    else
      IO.blocking(Files.size(file)).attempt.flatMap {
        case Left(_) => IO.pure(Response[IO](Status.NotFound))
        case Right(size) =>
          val fsPath = fs2.io.file.Path(file.toString)
          val range = NfFileRoutes.requestedRange(req)
          val syntaxOk = range.flatMap(NfFileRoutes.parseByteRange(_, Long.MaxValue))
          if range.isDefined && syntaxOk.isDefined then
            NfFileRoutes.parseByteRange(range.get, size) match
              case Some((start, end)) =>
                val len = end - start + 1
                IO.pure(
                  Response[IO](Status.PartialContent)
                    .putHeaders(
                      org.http4s.headers.`Content-Range`(
                        org.http4s.RangeUnit.Bytes,
                        org.http4s.headers.Range.SubRange(start, end),
                        Some(size)
                      ),
                      org.http4s.headers.`Accept-Ranges`.bytes,
                      Header.Raw(org.typelevel.ci.CIString("ETag"), etag),
                      Header.Raw(org.typelevel.ci.CIString("Cache-Control"), cacheControl),
                      lm,
                      Header.Raw(org.typelevel.ci.CIString("Content-Length"), len.toString),
                      Header.Raw(org.typelevel.ci.CIString("Content-Type"), contentType)
                    )
                    .withBodyStream(fs2.io.file.Files[IO].readRange(fsPath, 64 * 1024, start, end + 1))
                )
              case None =>
                IO.pure(
                  Response[IO](Status.RangeNotSatisfiable)
                    .putHeaders(
                      Header.Raw(org.typelevel.ci.CIString("Content-Range"), s"bytes */$size"),
                      org.http4s.headers.`Accept-Ranges`.bytes,
                      Header.Raw(org.typelevel.ci.CIString("Cache-Control"), "no-store")
                    )
                )
          else
            IO.pure(
              Response[IO](Status.Ok)
                .putHeaders(
                  org.http4s.headers.`Accept-Ranges`.bytes,
                  Header.Raw(org.typelevel.ci.CIString("ETag"), etag),
                  Header.Raw(org.typelevel.ci.CIString("Cache-Control"), cacheControl),
                  lm,
                  Header.Raw(org.typelevel.ci.CIString("Content-Length"), size.toString),
                  Header.Raw(org.typelevel.ci.CIString("Content-Type"), contentType)
                )
                .withBodyStream(fs2.io.file.Files[IO].readAll(fsPath, 64 * 1024, fs2.io.file.Flags.Read))
            )
      }

end VideoPreview
