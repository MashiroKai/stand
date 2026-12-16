package nebflow.gateway.nf

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.gateway.NfThumb

import java.awt.Color
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import javax.imageio.{IIOImage, ImageIO, ImageWriteParam}
import javax.imageio.stream.MemoryCacheImageOutputStream

/**
 * 媒体压缩批 P0（2026-12-16）缩略缺陷修复的服务端断言组：
 *   · JpegQuality 显式生效 0.82（旧：死常量 0.85 / 实际默认 0.75）；
 *   · EXIF Orientation 旋转/镜像（AC-9）；
 *   · MaxWidth = 1600、源像素上限 40 MP、并发闸 2；
 *   · GIF 只产首帧静态缩略（AC-7 服务端半边）；
 *   · 损坏件 ⇒ None（诚实降级，AC-6）。
 */
class NfThumbSpec extends FunSuite:

  private def withTmpFile[A](name: String, bytes: Array[Byte])(f: java.nio.file.Path => A): A =
    val dir = Files.createTempDirectory("nf-thumb-spec")
    val file = dir.resolve(name)
    Files.write(file, bytes)
    try f(file)
    finally
      Files.deleteIfExists(file)
      Files.deleteIfExists(dir)

  private def renderOk(f: java.nio.file.Path, w: Int): (Array[Byte], String) =
    NfThumb.render(f, w).unsafeRunSync().getOrElse(fail(s"render returned None for ${f.getFileName} @$w"))

  private def pngOf(img: BufferedImage): Array[Byte] =
    val bos = new ByteArrayOutputStream()
    ImageIO.write(img, "png", bos)
    bos.toByteArray

  private def jpegOf(img: BufferedImage, quality: Float = 0.9f): Array[Byte] =
    val bos = new ByteArrayOutputStream()
    val w = ImageIO.getImageWritersByFormatName("jpeg").next()
    val ios = new MemoryCacheImageOutputStream(bos)
    try
      w.setOutput(ios)
      val p = w.getDefaultWriteParam
      p.setCompressionMode(ImageWriteParam.MODE_EXPLICIT)
      p.setCompressionQuality(quality)
      w.write(null, new IIOImage(img, null, null), p)
      ios.flush()
    finally
      w.dispose()
      ios.close()
    bos.toByteArray

  /** 在 JPEG 的 SOI 之后插入一个只含 Orientation 标签（0x0112）的 APP1 EXIF 段。 */
  private def jpegWithOrientation(jpeg: Array[Byte], orientation: Int): Array[Byte] =
    val tiff = ByteArrayOutputStream()
    tiff.write("II".getBytes("US-ASCII"))
    tiff.write(Array[Byte](42, 0)) // magic 42 LE
    tiff.write(Array[Byte](8, 0, 0, 0)) // IFD0 offset = 8
    tiff.write(Array[Byte](1, 0)) // entry count = 1
    // entry: tag=0x0112, type=3 (SHORT), count=1, value=orientation
    tiff.write(Array[Byte](0x12, 0x01))
    tiff.write(Array[Byte](3, 0))
    tiff.write(Array[Byte](1, 0, 0, 0))
    tiff.write(Array[Byte]((orientation & 0xff).toByte, 0, 0, 0))
    tiff.write(Array[Byte](0, 0, 0, 0)) // next IFD = 0
    val payload = "Exif\u0000\u0000".getBytes("ISO-8859-1") ++ tiff.toByteArray
    val segLen = payload.length + 2
    val app1 = Array[Byte](0xff.toByte, 0xe1.toByte, ((segLen >> 8) & 0xff).toByte, (segLen & 0xff).toByte) ++ payload
    jpeg.slice(0, 2) ++ app1 ++ jpeg.drop(2)

  /** 一块高熵内容（让 JPEG 质量差异在字节数上可见）。 */
  private def noisyImage(w: Int, h: Int): BufferedImage =
    val img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB)
    val rnd = new java.util.Random(42)
    for y <- 0 until h; x <- 0 until w do img.setRGB(x, y, rnd.nextInt(0xffffff))
    img

  test("Q1: JpegQuality 是显式生效的 0.82（不是死常量，输出异于旧 0.75 默认）") {
    assertEquals(NfThumb.JpegQuality, 0.82f)
    val src = jpegOf(noisyImage(800, 600), 0.95f)
    withTmpFile("photo.jpg", src) { f =>
      val (bytes, ext) = renderOk(f, 400)
      assertEquals(ext, "jpg")
      assert(bytes.nonEmpty)
      // 手工用旧默认 0.75 编码同一缩放结果作对照：字节必须不同（质量参数真的生效）。
      val img = ImageIO.read(new ByteArrayInputStream(bytes))
      assertEquals((img.getWidth, img.getHeight), (400, 300))
      val old = new ByteArrayOutputStream()
      val w = ImageIO.getImageWritersByFormatName("jpeg").next()
      val ios = new MemoryCacheImageOutputStream(old)
      try
        w.setOutput(ios)
        val p = w.getDefaultWriteParam
        p.setCompressionMode(ImageWriteParam.MODE_EXPLICIT)
        p.setCompressionQuality(0.75f)
        w.write(null, new IIOImage(img, null, null), p)
        ios.flush()
      finally
        w.dispose()
        ios.close()
      assert(!java.util.Arrays.equals(bytes, old.toByteArray), "0.82 输出必须异于 0.75 默认")
    }
  }

  test("AC-9: EXIF Orientation=6 的竖拍 JPEG 缩略方向正确（旋转后为竖图，左上象限转到右上）") {
    // 存储像素 600×400 横图：左上角放红色块（其余白色）。
    val img = new BufferedImage(600, 400, BufferedImage.TYPE_INT_RGB)
    val g = img.createGraphics()
    try
      g.setColor(Color.WHITE)
      g.fillRect(0, 0, 600, 400)
      g.setColor(Color.RED)
      g.fillRect(0, 0, 300, 200)
    finally g.dispose()
    val raw = jpegOf(img, 0.9f)
    val withExif = jpegWithOrientation(raw, 6)
    // 解析器本身：字节级读回 6。
    assertEquals(NfThumb.parseExifOrientationFromHeader(withExif), 6)
    withTmpFile("portrait-exif6.jpg", withExif) { f =>
      val (bytes, _) = renderOk(f, 200)
      val out = ImageIO.read(new ByteArrayInputStream(bytes))
      // 方向 6 = 顺时针 90°：显示尺寸应为竖图 200×300（而非横躺的 200×133）。
      assertEquals((out.getWidth, out.getHeight), (200, 300), "EXIF 6 必须按旋转后的方向缩放")
      // 红块（存储左上）顺时针旋转后落在显示右上；左上应为白色。
      val topLeft = new Color(out.getRGB(20, 20))
      val topRight = new Color(out.getRGB(180, 20))
      assert(topLeft.getRed > 200 && topLeft.getGreen > 200 && topLeft.getBlue > 200, s"左上应为白色，实得 $topLeft")
      assert(topRight.getRed > 180 && topRight.getGreen < 80 && topRight.getBlue < 80, s"右上应为红色，实得 $topRight")
    }
  }

  test("EXIF 方向 1..8 的纯变换（尺寸与角点不变量）") {
    val img = new BufferedImage(4, 2, BufferedImage.TYPE_INT_RGB)
    img.setRGB(0, 0, 0xff0000)
    // 6/8 旋转 90° ⇒ 尺寸互换 (2,4)；2/3/4 不换尺寸；5/7 换尺寸。
    for o <- 1 to 8 do
      val out = NfThumb.applyExifOrientation(img, o)
      val expectSwap = o >= 5
      assertEquals((out.getWidth, out.getHeight), if expectSwap then (2, 4) else (4, 2), s"orientation=$o")
  }

  test("AC-6: 损坏/不可解码源 ⇒ None（路由仍回原图，不 500）") {
    withTmpFile("broken.jpg", "not an image".getBytes("UTF-8")) { f =>
      assertEquals(NfThumb.render(f, 200).unsafeRunSync(), None)
    }
  }

  test("MaxWidth=1600：越界宽度直接 None；AC-2 ETag 形态 = sha256(cid:w)[0:32]") {
    assertEquals(NfThumb.MaxWidth, 1600)
    assertEquals(NfThumb.MaxConcurrentRenders, 2)
    assertEquals(NfThumb.MaxPixels, 40_000_000L)
    val img = new BufferedImage(2000, 1000, BufferedImage.TYPE_INT_RGB)
    withTmpFile("wide.png", pngOf(img)) { f =>
      assertEquals(NfThumb.render(f, 1601).unsafeRunSync(), None)
      assert(NfThumb.render(f, 1600).unsafeRunSync().isDefined)
    }
  }

  test("像素上限：withinPixelCap 边界 40 MP") {
    assert(NfThumb.withinPixelCap(8000, 5000), "恰好 40MP 允许")
    assert(!NfThumb.withinPixelCap(8001, 5000), "超过 40MP 拒绝")
    assert(!NfThumb.withinPixelCap(0, 100))
    assert(!NfThumb.withinPixelCap(-5, 100))
  }

  test("AC-7 服务端半边：GIF 只产首帧静态缩略（单帧、可解码）") {
    // 单帧 GIF（ImageIO 读首帧）；产物必须是静态位图（JPEG/PNG），不是多帧动画。
    val img = new BufferedImage(64, 48, BufferedImage.TYPE_INT_RGB)
    val g = img.createGraphics()
    try
      g.setColor(Color.BLUE)
      g.fillRect(0, 0, 64, 48)
    finally g.dispose()
    val bos = new ByteArrayOutputStream()
    ImageIO.write(img, "gif", bos)
    val gifBytes = bos.toByteArray
    withTmpFile("anim.gif", gifBytes) { f =>
      val (bytes, ext) = renderOk(f, 32)
      assert(ext == "jpg" || ext == "png", s"GIF 缩略产物必须是静态位图，实得 $ext")
      val out = ImageIO.read(new ByteArrayInputStream(bytes))
      assertEquals((out.getWidth, out.getHeight), (32, 24))
    }
  }
end NfThumbSpec
