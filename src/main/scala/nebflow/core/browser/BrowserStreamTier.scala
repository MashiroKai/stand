package nebflow.core.browser

import io.circe.Json
import io.circe.syntax.*

import java.awt.RenderingHints
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.util.Base64
import javax.imageio.{IIOImage, ImageIO, ImageWriteParam}
import javax.imageio.stream.MemoryCacheImageOutputStream

import scala.util.Try

/**
 * bu-canvas-only-smooth 批（2026-12-21 作者令）：远端腿逐帧降采样。
 *
 * 作者令：本机 BU 画面要流畅（全量），**非本机的 neblink 连接降采样保流量可控**。
 * 判据在路由层（`TunnelOriginMark.isMarked` ⇔ 经 NebLink 门户隧道 ⇔ 远端腿；本机/LAN
 * 直连不带 mark），本件只做**逐连接的帧变换**：单泵扇出的全量帧进隧道前缩档。
 *
 * 预算：远端腿 720px 最大边 + JPEG q45（配路由层 200ms 轮询 = ≤5fps）。
 * 帧已在预算内 ⇒ `None`（原样直发，零代际损失零 CPU）；解析/解码失败 ⇒ `None`
 * （原样直发——降采样绝不能变成丢帧源）。`metadata` 逐字保留：前端坐标换算与
 * 叠层定位全按显示比例（fraction × deviceWidth），与图像像素分辨率无关。
 *
 * CPU 画像：单帧 decode→scale→encode ≈ 10-30ms（1280px 源），只在远端腿、≤5fps
 * 下占用可忽略；`IO.blocking` 里跑，不碰 CDP listener 线程（泵扇出零 IO 纪律不破）。
 */
private[nebflow] object BrowserStreamTier:

  /** 远端腿档位：最大边 ≤720px、JPEG quality 45。 */
  val RemoteMaxDim: Int = 720
  val RemoteQuality: Int = 45

  /**
   * 单帧降采样。入帧与出帧同型：`{"data":"<base64 jpeg>","metadata":{…}}`。
   * 返回 `None` = 无需/无法变换（调用方原样发送原帧）。
   */
  def downsample(frameJson: String, maxDim: Int, quality: Int): Option[String] =
    val decoded = for
      parsed <- io.circe.parser.parse(frameJson).toOption
      data <- parsed.hcursor.get[String]("data").toOption
      raw <- Try(Base64.getDecoder.decode(data)).toOption
      src <- Try(ImageIO.read(new ByteArrayInputStream(raw))).toOption if src != null
    yield (parsed, src)
    decoded match
      case None => None
      case Some((parsed, src)) =>
        val w = src.getWidth
        val h = src.getHeight
        if w <= maxDim && h <= maxDim then None
        else
          val scale = math.min(maxDim.toDouble / w, maxDim.toDouble / h)
          val nw = math.max(1, math.round(w * scale).toInt)
          val nh = math.max(1, math.round(h * scale).toInt)
          Try {
            val dst = new BufferedImage(nw, nh, BufferedImage.TYPE_INT_RGB)
            val g = dst.createGraphics()
            try
              g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR)
              g.drawImage(src, 0, 0, nw, nh, null)
            finally g.dispose()
            encodeJpeg(dst, quality)
          }.toOption.flatMap { bytes =>
            val metadata = parsed.hcursor.downField("metadata").focus.getOrElse(Json.obj())
            Some(
              Json
                .obj("data" -> Base64.getEncoder.encodeToString(bytes).asJson, "metadata" -> metadata)
                .noSpaces
            )
          }

  /** JPEG 编码（显式 quality）；TYPE_INT_RGB（JPEG 无 alpha）。失败交上层 `Try` 兜底。 */
  private def encodeJpeg(img: BufferedImage, quality: Int): Array[Byte] =
    val writer = ImageIO.getImageWritersByFormatName("jpg").next()
    val param = writer.getDefaultWriteParam
    param.setCompressionMode(ImageWriteParam.MODE_EXPLICIT)
    param.setCompressionQuality(math.min(1.0f, math.max(0.05f, quality / 100f)))
    val out = new java.io.ByteArrayOutputStream()
    val stream = new MemoryCacheImageOutputStream(out)
    try
      writer.setOutput(stream)
      writer.write(null, new IIOImage(img, null, null), param)
      stream.flush()
    finally
      stream.close()
      writer.dispose()
    out.toByteArray
end BrowserStreamTier
