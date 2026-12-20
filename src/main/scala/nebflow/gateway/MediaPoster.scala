package nebflow.gateway

import java.nio.file.Files
import java.security.MessageDigest

/**
 * 视频 **poster（持久封面）** 的内容寻址腿（媒体压缩批 P1，2026-12-16）。
 *
 * 设计稿 §2.3.1 / §3：
 *   · poster = 发送端/前端抓帧的 480px JPEG（q0.72，≤ [[MaxPosterBytes]] 64 KiB）；
 *   · 内容身份 `posterCid = sha256("<cid>:poster")` 前 32 hex（与 `thumbCid =
 *     sha256("<cid>:<w>")` 同族）；
 *   · 落盘 `<dataRoot>/cache/media-poster/<posterCid>.<ext>`；
 *   · 出口 `GET /api/nf-obj/<cid>/<name>?poster=1`：命中直发（强 ETag=`"<posterCid>"` +
 *     immutable + 304 复验），**无 poster 回 404**（前端降级到 videoCover 抓帧）；
 *   · 登记入口 `POST /api/nf-obj-poster`：已鉴权 + 路径 verdict + 仅图片字节 +
 *     64 KiB 帽 —— poster 只能由服务端从已允许路径的内容 cid 派生，不信客户端 cid。
 */
object MediaPoster:

  /** poster 字节硬上限：64 KiB（设计稿 §3 参数表）。 */
  val MaxPosterBytes: Int = 64 * 1024

  /** posterCid 位数（同 thumbCid）。 */
  val PosterCidHexChars: Int = 32

  /** 缓存清扫：30 天 + 500 条上限（poster 体积小、命中面更广）。 */
  private val SweepAgeMs: Long = 30L * 24 * 60 * 60 * 1000
  private val SweepCap: Int = 500

  /** poster 缓存根（测试可注入）。 */
  def defaultCacheDir: os.Path = nebflow.shared.PathUtil.dataRoot / "cache" / "media-poster"

  /** 与 thumbCid 同族：`sha256("<cid>:poster")` 前 32 hex。 */
  def posterCid(cid: String): String =
    val md = MessageDigest.getInstance("SHA-256")
    md.update(s"$cid:poster".getBytes("UTF-8"))
    md.digest().take(PosterCidHexChars / 2).map(b => "%02x".format(b & 0xff)).mkString

  /**
   * 校验并识别 poster 图片字节（仅接受 JPEG / PNG / WebP；其余 ⇒ Left(原因)）。
   * @return Right((bytes, ext))
   */
  def validateImageBytes(bytes: Array[Byte]): Either[String, (Array[Byte], String)] =
    if bytes == null || bytes.isEmpty then Left("empty-poster")
    else if bytes.length > MaxPosterBytes then Left("poster-too-large")
    else if bytes.length >= 3 && (bytes(0) & 0xff) == 0xff && (bytes(1) & 0xff) == 0xd8 && (bytes(2) & 0xff) == 0xff
    then Right((bytes, "jpg"))
    else if bytes.length >= 8 && (bytes(0) & 0xff) == 0x89 && bytes(1) == 'P' && bytes(2) == 'N' && bytes(3) == 'G'
    then Right((bytes, "png"))
    else if bytes.length >= 12 && bytes(0) == 'R' && bytes(1) == 'I' && bytes(2) == 'F' && bytes(3) == 'F' &&
      bytes(8) == 'W' && bytes(9) == 'E' && bytes(10) == 'B' && bytes(11) == 'P'
    then Right((bytes, "webp"))
    else Left("poster-not-image")

  /** 缓存命中：`<cacheDir>/<posterCid>.<ext>`。 */
  def cached(cacheDir: os.Path, posterCidValue: String): Option[(os.Path, String)] =
    try
      if !os.exists(cacheDir) then None
      else
        os.list(cacheDir).collectFirst {
          case p if p.last.startsWith(posterCidValue + ".") =>
            (p, p.last.drop(posterCidValue.length + 1))
        }
    catch case _: Throwable => None

  /** 落盘 + 顺手清扫（清理面永不拖垮主腿；同一 posterCid 幂等覆盖）。 */
  def store(cacheDir: os.Path, posterCidValue: String, bytes: Array[Byte], ext: String): os.Path =
    os.makeDir.all(cacheDir)
    val target = cacheDir / s"$posterCidValue.$ext"
    os.write.over(target, bytes)
    sweep(cacheDir)
    target

  private def sweep(cacheDir: os.Path): Unit =
    try
      if os.exists(cacheDir) then
        val entries = os.list(cacheDir).sortBy(f => os.mtime(f))
        val now = System.currentTimeMillis()
        entries.filter(f => os.mtime(f) < now - SweepAgeMs).foreach(os.remove.all)
        val excess = entries.size - SweepCap
        if excess > 0 then entries.take(excess).foreach(os.remove.all)
    catch case _: Throwable => ()

  /** poster 的 Content-Type（按扩展名）。 */
  def contentTypeFor(ext: String): String = ext match
    case "png" => "image/png"
    case "webp" => "image/webp"
    case _ => "image/jpeg"

end MediaPoster
