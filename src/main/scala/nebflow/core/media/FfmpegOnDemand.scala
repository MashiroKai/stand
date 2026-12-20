package nebflow.core.media

import io.circe.Json
import io.circe.parser.parse
import io.circe.syntax.*
import nebflow.net.{ProxyResolver, SocketFaces}
import nebflow.shared.PathUtil

import java.io.{BufferedInputStream, InputStream}
import java.net.{InetAddress, URI}
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths, StandardCopyOption}
import java.security.MessageDigest
import java.util.concurrent.ThreadLocalRandom
import java.util.zip.{GZIPInputStream, ZipInputStream}

import scala.util.Try
import scala.util.control.NonFatal

/**
 * 720p 视频预览（`?vp=1`）的 ffmpeg 按需下载器 + 已下载缓存位（2026-12-16 作者拍板：不给发布包
 * 捆绑 ffmpeg，改「按需下载」，让新用户零配置也能用 720p 视频预览）。
 *
 * 缓存位沿用仓库既有 `<dataRoot>/cache/<name>` 约定：`<dataRoot>/cache/ffmpeg/`。
 *   · 可执行：`<cacheDir>/ffmpeg.exe`（Windows）/ `<cacheDir>/ffmpeg`（Unix）
 *   · 元数据：`<cacheDir>/ffmpeg.json`（version / source / sha256 / downloadedAt）
 *
 * 下载源（固定版本 + 固定 SHA-256，绝不指向 latest）：见 [[DefaultBuilds]]。
 * URL / 镜像 / SHA 可用 `stand.json` 的 `media.ffmpegDownloadUrl` /
 * `media.ffmpegDownloadMirror` / `media.ffmpegDownloadSha256` 或 env
 * `NEBFLOW_FFMPEG_DOWNLOAD_URL` / `NEBFLOW_FFMPEG_DOWNLOAD_MIRROR` /
 * `NEBFLOW_FFMPEG_DOWNLOAD_SHA256` 覆盖（离线镜像 / 私有构建）。
 *
 * 流程：单飞（并发只下一次）→ 临时文件下载（体积上限 + 超时）→ SHA-256 校验（不符拒绝并清理）→
 * 只提取 ffmpeg 单文件（zip 路径穿越防护）→ 原子 move 到缓存位 → Unix 加可执行位 → 写元数据。
 * 失败有冷却（默认 10 分钟），冷却内不再重试风暴，冷却过期后允许再次尝试（不会永久卡死）。
 */
object FfmpegOnDemand:

  /** 已下载缓存根（与 video-preview / media-poster / nf-thumb 同族约定）。 */
  def defaultCacheDir: os.Path = PathUtil.dataRoot / "cache" / "ffmpeg"

  /** 元数据文件名。 */
  val MetadataFileName: String = "ffmpeg.json"

  /** 默认失败冷却（10 分钟）。 */
  val DefaultCooldownMs: Long = 10 * 60 * 1000L

  /** 默认整体下载超时（10 分钟）。 */
  val DefaultTimeoutMs: Long = 10 * 60 * 1000L

  /** 默认压缩包体积上限（330 MiB；覆盖 BtbN win64-gpl zip 的 ~206 MB）。 */
  val DefaultMaxArchiveBytes: Long = 330L * 1024 * 1024

  /** 默认解压后单文件体积上限（330 MiB）。 */
  val DefaultMaxExtractedBytes: Long = 330L * 1024 * 1024

  /** 归档格式（两种都是 JDK 内置可直接解的；Linux 的 BtbN tar.xz 不引入外部 xz 依赖）。 */
  enum ArchiveFormat:
    case Gzip, Zip

  /** 固定版本的可寻址构建。`sizeBytes` 仅作参考/元数据，强校验以 sha256 为准。 */
  final case class Build(
    platform: String,
    url: String,
    sha256: String,
    format: ArchiveFormat,
    sizeBytes: Long,
    version: String
  )

  /**
   * 固定版本构建表（2026-12-16 钉死）。
   *
   * Windows/Linux/macOS x64 与 arm64 取自 eugeneware/ffmpeg-static tag `b6.1.1`（GitHub
   * release 资产自带 sha256 digest；gzip 单文件流，解压即 ffmpeg 二进制；Windows x64 实测
   * 含 libx264 + aac + mp4 muxer）。Windows arm64 无该资产，取 BtbN/FFmpeg-Builds 固定
   * autobuild tag `autobuild-2026-12-16-13-58` 的 winarm64-gpl zip（同样自带 sha256 digest）。
   */
  val DefaultBuilds: Map[String, Build] = Map(
    "windows-x64" -> Build(
      "windows-x64",
      "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-win32-x64.gz",
      "8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77",
      ArchiveFormat.Gzip,
      29581307L,
      "b6.1.1"
    ),
    "windows-arm64" -> Build(
      "windows-arm64",
      "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-16-13-58/ffmpeg-N-130073-g2a475454f8-winarm64-gpl.zip",
      "a692b4a2dceed4a4ca2b4df36dae8255fe6de9916bfafbf7dad34cd13f242de8",
      ArchiveFormat.Zip,
      146282913L,
      "N-130073-g2a475454f8"
    ),
    "linux-x64" -> Build(
      "linux-x64",
      "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-x64.gz",
      "bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa",
      ArchiveFormat.Gzip,
      29354986L,
      "b6.1.1"
    ),
    "linux-arm64" -> Build(
      "linux-arm64",
      "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-arm64.gz",
      "754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0",
      ArchiveFormat.Gzip,
      25568691L,
      "b6.1.1"
    ),
    "macos-x64" -> Build(
      "macos-x64",
      "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-x64.gz",
      "929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106",
      ArchiveFormat.Gzip,
      25296431L,
      "b6.1.1"
    ),
    "macos-arm64" -> Build(
      "macos-arm64",
      "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-arm64.gz",
      "8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa",
      ArchiveFormat.Gzip,
      19246198L,
      "b6.1.1"
    )
  )

  /** 平台键（windows/linux/macos × x64/arm64）；未覆盖架构 ⇒ None。 */
  def platformKey(osName: String, osArch: String): Option[String] =
    val n = Option(osName).getOrElse("").toLowerCase
    val a = Option(osArch).getOrElse("").toLowerCase
    val arch = a match
      case "amd64" | "x86_64" | "x64" => "x64"
      case "aarch64" | "arm64" => "arm64"
      case other => other
    if n.contains("win") then
      arch match
        case "x64" => Some("windows-x64")
        case "arm64" => Some("windows-arm64")
        case _ => None
    else if n.contains("mac") || n.contains("darwin") then
      arch match
        case "x64" => Some("macos-x64")
        case "arm64" => Some("macos-arm64")
        case _ => None
    else if n.contains("linux") then
      arch match
        case "x64" => Some("linux-x64")
        case "arm64" => Some("linux-arm64")
        case _ => None
    else None

  def buildFor(osName: String, osArch: String, builds: Map[String, Build] = DefaultBuilds): Option[Build] =
    platformKey(osName, osArch).flatMap(builds.get)

  def binaryFileName(osName: String): String =
    if Option(osName).getOrElse("").toLowerCase.contains("win") then "ffmpeg.exe" else "ffmpeg"

  /** 已下载缓存位（只认真实存在且非空的文件）。 */
  def installedBinary(cacheDir: os.Path, osName: String): Option[Path] =
    val p = (cacheDir / binaryFileName(osName)).toNIO
    if Files.isRegularFile(p) && Try(Files.size(p)).toOption.exists(_ > 0L) then Some(p) else None

  // ── 配置覆盖 ────────────────────────────────────────────────────────────

  /** 下载源覆盖（`media.*`）。 */
  final case class EndpointConfig(
    url: Option[String] = None,
    mirror: Option[String] = None,
    sha256: Option[String] = None
  )

  private def strField(json: Json, key: String): Option[String] =
    json.hcursor.downField("media").downField(key).as[String].toOption.map(_.trim).filter(_.nonEmpty)

  /** 纯解析：`media.ffmpegDownloadUrl` / `media.ffmpegDownloadMirror` / `media.ffmpegDownloadSha256`。 */
  def parseDownloadConfig(configJson: String): EndpointConfig =
    if configJson == null || configJson.trim.isEmpty then EndpointConfig()
    else
      parse(configJson).toOption match
        case None => EndpointConfig()
        case Some(j) =>
          EndpointConfig(
            url = strField(j, "ffmpegDownloadUrl"),
            mirror = strField(j, "ffmpegDownloadMirror"),
            sha256 = strField(j, "ffmpegDownloadSha256").map(_.toLowerCase)
          )

  def readConfigJsonText(): String =
    try
      val cfg = PathUtil.configJsonReadPath(PathUtil.dataRoot)
      if os.exists(cfg) then os.read(cfg) else ""
    catch case _: Throwable => ""

  /** 实际下载目标（URL 列表 + SHA-256 + 归档格式 + 二进制名）。 */
  final case class ResolvedTarget(
    urls: List[String],
    sha256: String,
    format: ArchiveFormat,
    version: String,
    platform: String,
    binaryName: String
  )

  private def inferFormat(url: String, fallback: ArchiveFormat): ArchiveFormat =
    val lower = Option(url).getOrElse("").toLowerCase.takeWhile(c => c != '?' && c != '#')
    if lower.endsWith(".zip") then ArchiveFormat.Zip
    else if lower.endsWith(".gz") then ArchiveFormat.Gzip
    else fallback

  /**
   * 合并固定构建 + 配置覆盖 + env 覆盖。URL/SHA 任一缺失（含不支持的平台且无显式覆盖）⇒
   * Left(reason)。镜像只在主 URL 失败后尝试；覆盖 URL 的归档格式按扩展名推断（.zip / .gz）。
   */
  def resolveTarget(
    build: Option[Build],
    cfg: EndpointConfig,
    env: String => Option[String],
    osName: String
  ): Either[String, ResolvedTarget] =
    def envVal(k: String): Option[String] = env(k).map(_.trim).filter(_.nonEmpty)
    val envUrl = envVal("NEBFLOW_FFMPEG_DOWNLOAD_URL")
    val envMirror = envVal("NEBFLOW_FFMPEG_DOWNLOAD_MIRROR")
    val envSha = envVal("NEBFLOW_FFMPEG_DOWNLOAD_SHA256").map(_.toLowerCase)
    val primary = envUrl.orElse(cfg.url).orElse(build.map(_.url))
    val sha = envSha.orElse(cfg.sha256).orElse(build.map(_.sha256)).map(_.toLowerCase)
    (primary, sha) match
      case (Some(u), Some(s)) =>
        val base = build.getOrElse(Build("custom", u, s, ArchiveFormat.Gzip, 0L, "custom"))
        val isOverride = !build.exists(_.url == u)
        val format = if isOverride then inferFormat(u, base.format) else base.format
        val mirror = envMirror.orElse(cfg.mirror).filter(m => m.nonEmpty && m != u)
        Right(
          ResolvedTarget(
            urls = (List(u) ++ mirror.toList).distinct,
            sha256 = s,
            format = format,
            version = base.version,
            platform = base.platform,
            binaryName = binaryFileName(osName)
          )
        )
      case _ => Left("platform-unsupported")

  // ── 状态 / 单飞下载器 ────────────────────────────────────────────────────

  /** 按需下载状态（`?vp=1` 据此回 503 JSON reason）。 */
  sealed trait Availability

  object Availability:
    case object Downloading extends Availability
    final case class Unavailable(reason: String) extends Availability
    final case class Ready(path: Path) extends Availability

  private sealed trait Phase

  private object Phase:
    case object Idle extends Phase
    case object Downloading extends Phase
    final case class Failed(reason: String, atMs: Long) extends Phase

  /** 默认后台执行器：守护线程跑下载（不阻塞请求线程，也不阻止进程退出）。 */
  def defaultRunner(thunk: => Unit): Unit =
    val t = new Thread(() => thunk, "ffmpeg-on-demand-download")
    t.setDaemon(true)
    t.start()

  private enum AttemptOutcome:
    case Done
    case Redirect(to: URI)
    case Retry(reason: String)
    case Terminal(reason: String)

  /**
   * 默认取件：`file://` 夹具直接流式拷贝；http(s) 走 socket 级单跳客户端（经
   * [[SocketFaces.dialJudged]] 统一出站层，TLS 仍按域名做 SNI/证书校验），按解析出的
   * 每个地址依次尝试连接（CDN 多 A 记录里某些地址不可达时换下一个，不把整次下载卡死在
   * 第一个地址上），逐跳处理 3xx 重定向（上限 5 跳），支持 Content-Length / chunked /
   * 读到 EOF，全流程体积上限 + 总超时。
   */
  def defaultFetch(
    url: String,
    dest: Path,
    timeoutMs: Long,
    maxBytes: Long
  ): Either[String, Unit] =
    val deadline = System.nanoTime() + timeoutMs * 1_000_000L
    try
      val uri = URI.create(url)
      val scheme = Option(uri.getScheme).map(_.toLowerCase).getOrElse("")
      scheme match
        case "file" =>
          val src = Paths.get(uri)
          val size = Files.size(src)
          if size > maxBytes then Left("download-too-large")
          else
            val in = new BufferedInputStream(Files.newInputStream(src))
            try copyBounded(in, dest, maxBytes, deadline, Some(size))
            finally in.close()
        case "http" | "https" => fetchHttp(uri, dest, timeoutMs, maxBytes, deadline, hopsLeft = 5)
        case _ => Left("unsupported-url")
    catch
      case _: java.net.SocketTimeoutException => Left("download-timeout")
      case _: java.net.UnknownHostException => Left("offline")
      case _: java.net.ConnectException => Left("offline")
      case e: java.io.IOException if Option(e.getMessage).exists(m => m.toLowerCase.contains("timed out")) =>
        Left("download-timeout")
      case NonFatal(_) => Left("download-failed")

  private def upgradeTls(base: java.net.Socket, host: String, port: Int, readTimeoutMs: Int): java.net.Socket =
    val ssl = SocketFaces.startTls(base, host, port, readTimeoutMs)
    val params = ssl.getSSLParameters
    params.setEndpointIdentificationAlgorithm("HTTPS")
    try params.setServerNames(java.util.List.of(new javax.net.ssl.SNIHostName(host)))
    catch case _: Throwable => ()
    ssl.setSSLParameters(params)
    ssl.startHandshake()
    ssl

  private def fetchHttp(
    uri: URI,
    dest: Path,
    timeoutMs: Long,
    maxBytes: Long,
    deadline: Long,
    hopsLeft: Int
  ): Either[String, Unit] =
    val scheme = Option(uri.getScheme).map(_.toLowerCase).getOrElse("")
    val host = Option(uri.getHost).getOrElse("").stripPrefix("[").stripSuffix("]")
    if host.isEmpty then Left("url-malformed")
    else
      val port = if uri.getPort > 0 then uri.getPort else if scheme == "https" then 443 else 80
      // 尊重统一出站代理层（显式配置/环境变量/系统代理/JVM 属性，含绕过表）；无代理 ⇒ 直连。
      // 回环地址（本机镜像/单测 stub）恒直连，不送代理。
      val isLoopback =
        host == "localhost" || host == "127.0.0.1" || host == "::1" || host.startsWith("127.")
      val proxy =
        if isLoopback then None
        else
          try ProxyResolver.shared.resolveFor(host)
          catch case _: Throwable => None
      val targets: List[(InetAddress, Int, Boolean)] =
        proxy match
          case Some(ep) =>
            val proxyAddrs =
              try InetAddress.getAllByName(ep.host).toList
              catch case _: Throwable => Nil
            proxyAddrs.map(a => (a, ep.port, true))
          case None =>
            val hostAddrs =
              try InetAddress.getAllByName(host).toList
              catch case _: Throwable => Nil
            hostAddrs.map(a => (a, port, false))
      if targets.isEmpty then Left("offline")
      else
        val remainingMs = math.max(0L, (deadline - System.nanoTime()) / 1_000_000L)
        if remainingMs <= 0 then Left("download-timeout")
        else
          val connectTimeoutMs = math.min(6000L, remainingMs).max(1L).toInt
          val readTimeoutMs = math.min(60_000L, remainingMs).max(1L).toInt
          var lastReason = "connect-failed"
          var outcome: Option[Either[String, Unit]] = None
          val it = targets.iterator
          while it.hasNext && outcome.isEmpty do
            val (addr, dialPort, viaProxy) = it.next()
            val remNow = math.max(0L, (deadline - System.nanoTime()) / 1_000_000L)
            if remNow <= 0 then lastReason = "download-timeout"
            else
              val connMs = math.min(connectTimeoutMs.toLong, remNow).max(1L).toInt
              val readMs = math.min(readTimeoutMs.toLong, remNow).max(1L).toInt
              val conn: Either[String, java.net.Socket] =
                try
                  if viaProxy then
                    val proxyHost = proxy.map(_.host).getOrElse("")
                    val plain = SocketFaces.dialJudged("http", proxyHost, addr, dialPort, connMs, readMs)
                    if scheme == "https" then
                      val authority = if host.contains(":") then s"[$host]:$port" else s"$host:$port"
                      val out = plain.getOutputStream
                      val connectReq =
                        s"CONNECT $authority HTTP/1.1\r\nHost: $authority\r\nProxy-Connection: keep-alive\r\n\r\n"
                      out.write(connectReq.getBytes(StandardCharsets.US_ASCII))
                      out.flush()
                      readHead(plain.getInputStream) match
                        case Right((200, _)) =>
                          try Right(upgradeTls(plain, host, port, readMs))
                          catch
                            case NonFatal(e) =>
                              Try(plain.close())
                              throw e
                        case Right((st, _)) =>
                          Try(plain.close())
                          Left(s"proxy-http-$st")
                        case Left(r) =>
                          Try(plain.close())
                          Left(r)
                    else Right(plain)
                  else Right(SocketFaces.dialJudged(scheme, host, addr, dialPort, connMs, readMs))
                catch
                  case _: java.net.SocketTimeoutException => Left("download-timeout")
                  case _: java.net.UnknownHostException => Left("offline")
                  case _: java.net.ConnectException => Left("offline")
                  case NonFatal(_) => Left("download-failed")
              conn match
                case Left(reason) => lastReason = reason
                case Right(sock) =>
                  try
                    attemptHttp(
                      sock,
                      uri,
                      scheme,
                      host,
                      port,
                      dest,
                      maxBytes,
                      deadline,
                      hopsLeft,
                      absoluteForm = viaProxy && scheme == "http"
                    ) match
                      case AttemptOutcome.Done => outcome = Some(Right(()))
                      case AttemptOutcome.Redirect(to) =>
                        Try(sock.close())
                        outcome = Some(fetchHttp(to, dest, timeoutMs, maxBytes, deadline, hopsLeft - 1))
                      case AttemptOutcome.Terminal(reason) => outcome = Some(Left(reason))
                      case AttemptOutcome.Retry(reason) => lastReason = reason
                  finally Try(sock.close())
          outcome.getOrElse(Left(lastReason))

  private def attemptHttp(
    sock: java.net.Socket,
    uri: URI,
    scheme: String,
    host: String,
    port: Int,
    dest: Path,
    maxBytes: Long,
    deadline: Long,
    hopsLeft: Int,
    absoluteForm: Boolean
  ): AttemptOutcome =
    val defaultPort = if scheme == "https" then 443 else 80
    val hostForHeader = if host.contains(":") then s"[$host]" else host
    val hostHeader = if port == defaultPort then hostForHeader else s"$hostForHeader:$port"
    val path0 = Option(uri.getRawPath).filter(_.nonEmpty).getOrElse("/")
    val path = path0 + Option(uri.getRawQuery).filter(_.nonEmpty).map("?" + _).getOrElse("")
    val target = if absoluteForm then uri.toString else path
    val req =
      s"GET $target HTTP/1.1\r\nHost: $hostHeader\r\nUser-Agent: stand-ffmpeg-on-demand\r\n" +
        "Accept: */*\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n"
    try
      val out = sock.getOutputStream
      out.write(req.getBytes(StandardCharsets.US_ASCII))
      out.flush()
      val in = new BufferedInputStream(sock.getInputStream)
      readHead(in) match
        case Left(reason) => AttemptOutcome.Retry(reason)
        case Right((status, headers)) =>
          if status == 301 || status == 302 || status == 303 || status == 307 || status == 308 then
            headers.get("location").flatMap(loc => Try(uri.resolve(loc.trim)).toOption) match
              case Some(to) if hopsLeft > 0 => AttemptOutcome.Redirect(to)
              case Some(_) => AttemptOutcome.Terminal("too-many-redirects")
              case None => AttemptOutcome.Terminal("bad-redirect")
          else if status / 100 == 2 then
            val te = headers.getOrElse("transfer-encoding", "").toLowerCase
            val declared = headers.get("content-length").flatMap(_.toLongOption)
            declared match
              case Some(n) if n > maxBytes => AttemptOutcome.Terminal("download-too-large")
              case _ =>
                val res =
                  if te.contains("chunked") then copyChunked(in, dest, maxBytes, deadline)
                  else copyBounded(in, dest, maxBytes, deadline, declared)
                res match
                  case Right(_) => AttemptOutcome.Done
                  case Left("download-too-large") => AttemptOutcome.Terminal("download-too-large")
                  case Left("download-incomplete") => AttemptOutcome.Terminal("download-incomplete")
                  case Left(other) => AttemptOutcome.Retry(other)
          else AttemptOutcome.Terminal(s"http-$status")
    catch
      case _: java.net.SocketTimeoutException => AttemptOutcome.Retry("download-timeout")
      case NonFatal(_) => AttemptOutcome.Retry("download-failed")

  private def readLineBounded(in: InputStream, budget: Array[Int]): Option[String] =
    val sb = new StringBuilder
    var b = in.read()
    var overflow = false
    while b != -1 && b != '\n' && !overflow do
      if b != '\r' then sb.append(b.toChar)
      budget(0) -= 1
      if budget(0) < 0 then overflow = true
      b = in.read()
    if b == -1 || overflow then None else Some(sb.toString)

  private def readHead(in: InputStream): Either[String, (Int, Map[String, String])] =
    val budget = Array(64 * 1024)
    readLineBounded(in, budget) match
      case None => Left("bad-response")
      case Some(statusLine) =>
        val parts = statusLine.split(" ", 3)
        val statusOpt = if parts.length >= 2 then Try(parts(1).toInt).toOption else None
        statusOpt match
          case None => Left("bad-response")
          case Some(status) =>
            val headers = scala.collection.mutable.Map.empty[String, String]
            var line = readLineBounded(in, budget)
            while line.exists(_.nonEmpty) do
              val raw = line.get
              val idx = raw.indexOf(':')
              if idx > 0 then headers.update(raw.substring(0, idx).trim.toLowerCase, raw.substring(idx + 1).trim)
              line = readLineBounded(in, budget)
            if line.isEmpty then Left("bad-response")
            else Right((status, headers.toMap))

  private def copyChunked(
    in: InputStream,
    dest: Path,
    maxBytes: Long,
    deadline: Long
  ): Either[String, Unit] =
    val buf = new Array[Byte](64 * 1024)
    val budget = Array(64 * 1024)
    var total = 0L
    var result: Either[String, Unit] = Right(())
    val out = Files.newOutputStream(dest)
    try
      var done = false
      while !done && result.isRight do
        readLineBounded(in, budget) match
          case None => result = Left("download-incomplete")
          case Some(line) =>
            val hex = line.trim.split(";", 2)(0).trim
            Try(java.lang.Long.parseLong(hex, 16)).toOption match
              case None => result = Left("download-incomplete")
              case Some(0L) =>
                var trailer = readLineBounded(in, budget)
                while trailer.exists(_.nonEmpty) do trailer = readLineBounded(in, budget)
                done = true
              case Some(chunkSize) =>
                var remaining = chunkSize
                while remaining > 0 && result.isRight do
                  if System.nanoTime() > deadline then result = Left("download-timeout")
                  else
                    val want = math.min(buf.length.toLong, remaining).toInt
                    val n = in.read(buf, 0, want)
                    if n < 0 then result = Left("download-incomplete")
                    else if n > 0 then
                      total += n
                      if total > maxBytes then result = Left("download-too-large")
                      else
                        out.write(buf, 0, n)
                        remaining -= n
                if result.isRight then
                  // chunk 数据后的 CRLF
                  val crlf = readLineBounded(in, budget)
                  if crlf.isEmpty then result = Left("download-incomplete")
    finally out.close()
    if result.isRight then Right(())
    else
      val _ = Try(Files.deleteIfExists(dest))
      result

  private def copyBounded(
    in: InputStream,
    dest: Path,
    maxBytes: Long,
    deadlineNanos: Long,
    declaredSize: Option[Long]
  ): Either[String, Unit] =
    val buf = new Array[Byte](64 * 1024)
    var total = 0L
    var result: Either[String, Unit] = Right(())
    val out = Files.newOutputStream(dest)
    try
      var n = in.read(buf)
      while n >= 0 && result.isRight do
        if n > 0 then
          if System.nanoTime() > deadlineNanos then result = Left("download-timeout")
          else
            total += n
            if total > maxBytes then result = Left("download-too-large")
            else out.write(buf, 0, n)
        n = if result.isRight then in.read(buf) else -1
    finally out.close()
    if result.isRight then
      declaredSize match
        case Some(expected) if expected >= 0 && total != expected => Left("download-incomplete")
        case _ => Right(())
    else
      Try(Files.deleteIfExists(dest))
      result

  def sha256Hex(path: Path): String =
    val md = MessageDigest.getInstance("SHA-256")
    val in = Files.newInputStream(path)
    val buf = new Array[Byte](64 * 1024)
    try
      var n = in.read(buf)
      while n >= 0 do
        if n > 0 then md.update(buf, 0, n)
        n = in.read(buf)
    finally in.close()
    md.digest().map(b => "%02x".format(b & 0xff)).mkString

  // ── 归档解压（只取 ffmpeg 单文件 + zip 路径穿越防护）─────────────────────

  /** zip 条目名安全判据：拒绝绝对路径、盘符、`..` 段、NUL（正/反斜杠都按分隔符看）。 */
  def isUnsafeArchiveEntry(name: String): Boolean =
    if name == null then true
    else
      val norm = name.replace('\\', '/')
      norm.startsWith("/") ||
      norm.matches("^[A-Za-z]:.*") ||
      norm.indexOf('\u0000') >= 0 ||
      norm.split("/", -1).exists(_ == "..")

  private def baseNameOf(entryName: String): String =
    val norm = entryName.replace('\\', '/')
    val idx = norm.lastIndexOf('/')
    if idx >= 0 then norm.substring(idx + 1) else norm

  private def copyEntryBounded(zin: InputStream, dest: Path, maxBytes: Long): Either[String, Unit] =
    val buf = new Array[Byte](64 * 1024)
    var total = 0L
    var result: Either[String, Unit] = Right(())
    val out = Files.newOutputStream(dest)
    try
      var n = zin.read(buf)
      while n >= 0 && result.isRight do
        if n > 0 then
          total += n
          if total > maxBytes then result = Left("extracted-too-large")
          else out.write(buf, 0, n)
        n = if result.isRight then zin.read(buf) else -1
    finally out.close()
    if result.isRight then Right(())
    else
      Try(Files.deleteIfExists(dest))
      result

  /**
   * 解压归档，只写出名为 `binaryName` 的单文件到 `dest`。
   *  · gzip：单流直接解压；
   *  · zip：扫描全部条目（任何不安全条目名 ⇒ 整包拒绝 `unsafe-archive-entry`），
   *    跳过目录与非 ffmpeg 条目，只提取第一个 basename == `binaryName` 的条目。
   * 大小上限 `maxBytes`（超限 ⇒ `extracted-too-large` 并清理 dest）。
   */
  def extractArchive(
    archive: Path,
    format: ArchiveFormat,
    dest: Path,
    binaryName: String,
    maxBytes: Long
  ): Either[String, Unit] =
    val _ = Try(Files.deleteIfExists(dest))
    format match
      case ArchiveFormat.Gzip =>
        val in = new GZIPInputStream(new BufferedInputStream(Files.newInputStream(archive)))
        try copyEntryBounded(in, dest, maxBytes)
        finally in.close()
      case ArchiveFormat.Zip =>
        val zis = new ZipInputStream(new BufferedInputStream(Files.newInputStream(archive)))
        var found = false
        var result: Either[String, Unit] = Right(())
        try
          var entry = zis.getNextEntry
          while entry != null && result.isRight do
            val name = entry.getName
            if isUnsafeArchiveEntry(name) then result = Left("unsafe-archive-entry")
            else if !entry.isDirectory && baseNameOf(name).equalsIgnoreCase(binaryName) && !found then
              result = copyEntryBounded(zis, dest, maxBytes)
              if result.isRight then found = true
            entry = if result.isRight then zis.getNextEntry else null
        finally zis.close()
        if result.isRight && !found then Left("ffmpeg-not-found-in-archive") else result

  private def atomicMove(src: Path, dst: Path): Unit =
    try Files.move(src, dst, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    catch
      case _: java.nio.file.AtomicMoveNotSupportedException =>
        Files.move(src, dst, StandardCopyOption.REPLACE_EXISTING)

  private def writeMetadata(
    cacheDir: os.Path,
    target: ResolvedTarget,
    sourceUrl: String,
    bytes: Long,
    nowMs: Long
  ): Unit =
    val meta = Json.obj(
      "version" -> target.version.asJson,
      "platform" -> target.platform.asJson,
      "source" -> sourceUrl.asJson,
      "sha256" -> target.sha256.asJson,
      "format" -> target.format.toString.toLowerCase.asJson,
      "bytes" -> bytes.asJson,
      "downloadedAt" -> nowMs.asJson
    )
    val tmp = (cacheDir / s".$MetadataFileName.${System.nanoTime()}.tmp").toNIO
    val dst = (cacheDir / MetadataFileName).toNIO
    try
      Files.writeString(tmp, meta.noSpaces)
      atomicMove(tmp, dst)
    finally Try(Files.deleteIfExists(tmp))

  private final class DownloadAbort(val reason: String) extends RuntimeException(reason, null, false, false)

  /**
   * 单飞按需下载器实例（一个 cacheDir + 平台 + 配置一个实例；状态进程内共享）。
   * 所有依赖可注入（fetch / probe / clock / runner），单测用同步 runner + 可变时钟即可钉死
   * 成功、校验失败、单飞、冷却、解压安全等分支而零网络/零真实数据根写入。
   */
  final class Downloader(
    val cacheDir: os.Path,
    osName: String = System.getProperty("os.name", ""),
    osArch: String = System.getProperty("os.arch", ""),
    timeoutMs: Long = DefaultTimeoutMs,
    maxArchiveBytes: Long = DefaultMaxArchiveBytes,
    maxExtractedBytes: Long = DefaultMaxExtractedBytes,
    cooldownMs: Long = DefaultCooldownMs,
    buildOverride: Option[Build] = None,
    configJson: () => String = () => readConfigJsonText(),
    env: String => Option[String] = sys.env.get,
    fetch: (String, Path, Long, Long) => Either[String, Unit] = defaultFetch,
    probe: Path => Boolean = FfmpegCapability.supportsFullTranscode,
    nowMs: () => Long = () => System.currentTimeMillis(),
    runner: (=> Unit) => Unit = defaultRunner
  ):
    private val lock = new AnyRef
    private var phase: Phase = Phase.Idle
    private val isWindows = osName.toLowerCase.contains("win")

    /** 已下载缓存位文件（存在且能力探测通过才 Ready；坏文件 ⇒ 当未安装并触发重下覆盖）。 */
    def installed: Option[Path] =
      installedBinary(cacheDir, osName).filter(p =>
        try probe(p)
        catch case NonFatal(_) => false
      )

    /** 只读状态（不触发下载）。 */
    def availability: Availability =
      lock.synchronized {
        installed match
          case Some(p) => Availability.Ready(p)
          case None =>
            phase match
              case Phase.Downloading => Availability.Downloading
              case Phase.Failed(reason, _) => Availability.Unavailable(reason)
              case Phase.Idle => Availability.Unavailable("not-downloaded")
      }

    /** 诊断用 JSON（状态/原因；不触发下载）。 */
    def statusJson: Json =
      lock.synchronized {
        installed match
          case Some(p) => Json.obj("state" -> "ready".asJson, "path" -> p.toString.asJson)
          case None =>
            phase match
              case Phase.Downloading => Json.obj("state" -> "downloading".asJson)
              case Phase.Failed(reason, at) =>
                Json.obj("state" -> "unavailable".asJson, "reason" -> reason.asJson, "failedAt" -> at.asJson)
              case Phase.Idle => Json.obj("state" -> "not-downloaded".asJson)
      }

    /**
     * 保证 ffmpeg 可用：已下载 ⇒ Ready；正在下载 ⇒ Downloading（不重复起）；失败冷却内 ⇒
     * Unavailable(原因)（不重试风暴）；否则启动一次单飞下载并立即返回 Downloading
     * （同步 runner 的测试里可能直接返回 Ready/Unavailable）。冷却过期后允许再次尝试。
     */
    def ensure(): Availability =
      lock.synchronized {
        installed match
          case Some(p) => Availability.Ready(p)
          case None =>
            val now = nowMs()
            phase match
              case Phase.Downloading => Availability.Downloading
              case Phase.Failed(reason, at) if now - at < cooldownMs => Availability.Unavailable(reason)
              case _ =>
                resolveTargetFor() match
                  case Left(reason) =>
                    phase = Phase.Failed(reason, now)
                    Availability.Unavailable(reason)
                  case Right(target) =>
                    phase = Phase.Downloading
                    var started = false
                    try
                      runner(runDownload(target))
                      started = true
                    catch
                      case NonFatal(_) =>
                        phase = Phase.Failed("download-start-failed", now)
                    if !started then Availability.Unavailable("download-start-failed")
                    else
                      installed match
                        case Some(p) => Availability.Ready(p)
                        case None =>
                          phase match
                            case Phase.Failed(reason, _) => Availability.Unavailable(reason)
                            case Phase.Downloading => Availability.Downloading
                            case Phase.Idle => Availability.Unavailable("not-downloaded")
      }

    private def resolveTargetFor(): Either[String, ResolvedTarget] =
      val cfg = parseDownloadConfig(configJson())
      val build = buildOverride.orElse(buildFor(osName, osArch))
      resolveTarget(build, cfg, env, osName)

    private def completeFailure(reason: String): Unit =
      lock.synchronized {
        phase = Phase.Failed(reason, nowMs())
      }

    private def completeSuccess(): Unit =
      lock.synchronized {
        phase = Phase.Idle
      }

    private def tryFetch(urls: List[String], dest: Path): Either[String, String] =
      var lastError: Either[String, String] = Left("no-url")
      val it = urls.iterator
      while it.hasNext && lastError.isLeft do
        val url = it.next()
        Try(Files.deleteIfExists(dest))
        fetch(url, dest, timeoutMs, maxArchiveBytes) match
          case Right(_) => lastError = Right(url)
          case Left(reason) => lastError = Left(reason)
      lastError

    private def runDownload(target: ResolvedTarget): Unit =
      val nonce = s"${System.nanoTime()}-${ThreadLocalRandom.current().nextInt(1000000)}"
      val archiveTmp = (cacheDir / s".download-$nonce.part").toNIO
      val extractTmp = (cacheDir / (if isWindows then s".extract-$nonce.part.exe" else s".extract-$nonce.part")).toNIO
      try
        os.makeDir.all(cacheDir)
        try
          val usedUrl = tryFetch(target.urls, archiveTmp) match
            case Left(reason) => throw DownloadAbort(reason)
            case Right(u) => u
          val actual = Try(sha256Hex(archiveTmp)).getOrElse("")
          if !actual.equalsIgnoreCase(target.sha256) then throw DownloadAbort("sha256-mismatch")
          extractArchive(archiveTmp, target.format, extractTmp, target.binaryName, maxExtractedBytes) match
            case Left(reason) => throw DownloadAbort(reason)
            case Right(_) => ()
          // Unix 的可执行位必须在 move 前（也在 probe 前）给到，否则能力探测会 Permission denied；
          // Windows 依赖 .exe 后缀（extractTmp 以 .exe 结尾）。
          if !isWindows then extractTmp.toFile.setExecutable(true, false)
          val capable =
            try probe(extractTmp)
            catch case NonFatal(_) => false
          if !capable then throw DownloadAbort("capability-missing")
          val dst = (cacheDir / target.binaryName).toNIO
          atomicMove(extractTmp, dst)
          val bytes = Try(Files.size(dst)).getOrElse(0L)
          try writeMetadata(cacheDir, target, usedUrl, bytes, nowMs())
          catch case NonFatal(_) => ()
          completeSuccess()
        catch
          case a: DownloadAbort => completeFailure(a.reason)
          case NonFatal(_) => completeFailure("download-failed")
      catch case NonFatal(_) => completeFailure("download-failed")
      finally
        Try(Files.deleteIfExists(archiveTmp))
        Try(Files.deleteIfExists(extractTmp))

  /** 默认单例（按 cacheDir 去重；`PathUtil.setDataRoot` 换根后自动取新实例）。 */
  private val defaultInstances = new java.util.concurrent.ConcurrentHashMap[String, Downloader]()

  def defaultDownloader: Downloader =
    val dir = defaultCacheDir
    defaultInstances.computeIfAbsent(dir.toString, _ => new Downloader(dir))

  /**
   * `?vp=1` 在解析链找不到可用 ffmpeg 时调用：默认实例的 ensure()（单飞启动/加入下载）。
   * 下载完成校验与 VideoPreview 共用 [[FfmpegCapability.supportsFullTranscode]]。
   */
  def ensureAvailable(): Availability = defaultDownloader.ensure()

end FfmpegOnDemand

/**
 * ffmpeg 能力探测（视频预览必需：libx264 编码器 + aac 编码器 + mp4 muxer）。
 * 带 `(binary 绝对路径, mtimeMs)` 缓存（同一二进制只探测一次；文件被替换后重探）。
 * 视频预览与按需下载完成校验共用此单点，避免两套判据漂移。
 */
object FfmpegCapability:

  private final case class CapEntry(mtimeMs: Long, ok: Boolean)
  private val capCache = new java.util.concurrent.ConcurrentHashMap[String, CapEntry]()

  def supportsFullTranscode(bin: Path): Boolean =
    try
      val key = bin.toAbsolutePath.toString
      val mtime = Files.getLastModifiedTime(bin).toMillis
      Option(capCache.get(key)) match
        case Some(e) if e.mtimeMs == mtime => e.ok
        case _ =>
          val ok = probe(bin)
          capCache.put(key, CapEntry(mtime, ok))
          ok
    catch case _: Throwable => false

  private def probe(bin: Path): Boolean =
    val enc = runCapture(Seq(bin.toString, "-hide_banner", "-encoders"))
    val mux = runCapture(Seq(bin.toString, "-hide_banner", "-muxers"))
    val hasX264 = enc.exists(l => l.contains("libx264"))
    val hasAac = enc.exists(l => l.split("\\s+").contains("aac"))
    val hasMp4 = mux.exists(_.split("\\s+").contains("mp4"))
    hasX264 && hasAac && hasMp4

  private def runCapture(args: Seq[String]): List[String] =
    try
      val r = os.proc(args).call(check = false, mergeErrIntoOut = true, timeout = 15000L)
      r.out.text().linesIterator.toList
    catch case _: Throwable => Nil

end FfmpegCapability
