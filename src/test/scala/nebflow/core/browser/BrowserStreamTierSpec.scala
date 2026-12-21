package nebflow.core.browser

import io.circe.syntax.*
import munit.FunSuite

import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.util.Base64
import javax.imageio.{IIOImage, ImageIO, ImageWriteParam}
import javax.imageio.stream.MemoryCacheImageOutputStream

/**
 * bu-canvas-only-smooth 批（2026-12-21 作者令）：远端腿逐帧降采样 [[BrowserStreamTier]]。
 *
 * 钉四点：超预算帧缩档到 ≤maxDim（比例正确、metadata 逐字保留、产物可再解码）；
 * 预算内帧零代际损失（None = 原样直发）；坏输入不炸也不丢帧（None = 原样直发口径——
 * 降采样绝不能变成丢帧源）；远端档位常量在场。
 */
class BrowserStreamTierSpec extends FunSuite:

  /** 生成测试 JPEG 帧串（伪随机棋盘块，不可压缩 → 字节数可信）：`{"data":<b64>,"metadata":{…}}`。 */
  private def jpegFrameJson(
    w: Int,
    h: Int,
    quality: Float = 0.9f,
    metadata: io.circe.Json = io.circe.Json.obj()
  ): String =
    val img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB)
    val g = img.createGraphics()
    val rnd = new java.util.Random(42)
    try
      var y = 0
      while y < h do
        var x = 0
        while x < w do
          g.setColor(new java.awt.Color(rnd.nextInt(256), rnd.nextInt(256), rnd.nextInt(256)))
          g.fillRect(x, y, 8, 8)
          x += 8
        y += 8
    finally g.dispose()
    val writer = ImageIO.getImageWritersByFormatName("jpg").next()
    val param = writer.getDefaultWriteParam
    param.setCompressionMode(ImageWriteParam.MODE_EXPLICIT)
    param.setCompressionQuality(quality)
    val out = new java.io.ByteArrayOutputStream()
    val stream = new MemoryCacheImageOutputStream(out)
    try
      writer.setOutput(stream)
      writer.write(null, new IIOImage(img, null, null), param)
      stream.flush()
    finally
      stream.close()
      writer.dispose()
    s"""{"data":"${Base64.getEncoder.encodeToString(out.toByteArray)}","metadata":${metadata.noSpaces}}"""

  private def decodedDims(frameJson: String): (Int, Int) =
    val parsed = io.circe.parser.parse(frameJson).toOption.get
    val data = parsed.hcursor.get[String]("data").toOption.get
    val img = ImageIO.read(new ByteArrayInputStream(Base64.getDecoder.decode(data)))
    (img.getWidth, img.getHeight)

  test("超预算帧缩档：1400x900 → 720x463（720/1400 比例），metadata 逐字保留，产物可再解码") {
    val md = io.circe.Json
      .obj("deviceWidth" -> 1280.asJson, "deviceHeight" -> 800.asJson, "pageScaleFactor" -> 1.asJson)
    val frame = jpegFrameJson(1400, 900, metadata = md)
    val out = BrowserStreamTier.downsample(frame, BrowserStreamTier.RemoteMaxDim, BrowserStreamTier.RemoteQuality)
    assert(out.isDefined, "超预算帧必须变换")
    val parsed = io.circe.parser.parse(out.get).toOption.get
    assertEquals(parsed.hcursor.downField("metadata").focus, Some(md))
    val (w, h) = decodedDims(out.get)
    assertEquals(w, 720)
    assertEquals(h, 463)
  }

  test("预算内帧零代际损失：≤720 返回 None（调用方原样直发，不重编码）") {
    val frame = jpegFrameJson(640, 400)
    assertEquals(
      BrowserStreamTier.downsample(frame, BrowserStreamTier.RemoteMaxDim, BrowserStreamTier.RemoteQuality),
      None
    )
  }

  test("坏输入不炸也不丢帧：垃圾 JSON / 坏 base64 / 非 JPEG → None（原样直发口径）") {
    assertEquals(BrowserStreamTier.downsample("not-json", 720, 45), None)
    assertEquals(BrowserStreamTier.downsample("""{"data":"@@@not-base64@@@"}""", 720, 45), None)
    val notJpeg =
      s"""{"data":"${Base64.getEncoder.encodeToString("plain text".getBytes("UTF-8"))}","metadata":{}}"""
    assertEquals(BrowserStreamTier.downsample(notJpeg, 720, 45), None)
  }

  test("远端档位常量：720px / q45（作者令降采样预算钉住）") {
    assertEquals(BrowserStreamTier.RemoteMaxDim, 720)
    assertEquals(BrowserStreamTier.RemoteQuality, 45)
  }

end BrowserStreamTierSpec
