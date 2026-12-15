package nebflow.core.tools

import munit.FunSuite
import nebflow.shared.ContentBlock

import java.awt.image.BufferedImage
import java.io.{ByteArrayInputStream, ByteArrayOutputStream}
import java.nio.file.{Files, Paths}
import javax.imageio.ImageIO

/**
 * Root-fix regressions for the temp-session `image decode error` 400 and
 * session poisoning (author ruling 2026-12-16 00:32/00:40).
 *
 * Fixtures (copied read-only from the real session 03da7d3f-4c4a-4e80-84bb-d6b886f0f13a):
 *   - c0139_truncated.jpg — JPEG missing its EOI marker (41340 bytes)
 *   - wa4_webp_disguised_as_jpeg.jpg — actual WebP bytes with .jpg extension (51876 bytes)
 */
class ImageDecodeSpec extends FunSuite:

  private def resourceBytes(name: String): Array[Byte] =
    val in = getClass.getResourceAsStream(s"/image-fixtures/$name")
    assert(in != null, s"missing test fixture $name")
    try in.readAllBytes()
    finally in.close()

  private def pngBytes(w: Int = 16, h: Int = 16): Array[Byte] =
    val img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB)
    val baos = new ByteArrayOutputStream()
    ImageIO.write(img, "png", baos)
    baos.toByteArray

  private def jpegBytes(w: Int = 16, h: Int = 16): Array[Byte] =
    val img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB)
    val baos = new ByteArrayOutputStream()
    ImageIO.write(img, "jpeg", baos)
    baos.toByteArray

  test("c0139 truncated JPEG is rejected (missing EOI, even though JDK ImageIO decodes it leniently)") {
    val bytes = resourceBytes("c0139_truncated.jpg")
    val res = ImageInject.validateImageBytes(bytes, "image/jpeg", "c0139.jpg")
    assert(res.isLeft, s"must reject truncated JPEG, got $res")
    assert(res.swap.exists(_.contains("EOI")), res.toString)
    ImageInject.prepareImage(bytes, "image/jpeg", "c0139.jpg") match
      case ImageInject.Invalid(detail) => assert(detail.contains("EOI"), detail)
      case other => fail(s"expected Invalid, got $other")
  }

  test("wa4 WebP disguised as .jpg is rejected on mime mismatch (sniffed as image/webp)") {
    val bytes = resourceBytes("wa4_webp_disguised_as_jpeg.jpg")
    assertEquals(ImageInject.sniffMime(bytes), Some("image/webp"))
    val res = ImageInject.validateImageBytes(bytes, "image/jpeg", "wa4.jpeg")
    assert(res.isLeft, s"must reject mime mismatch, got $res")
    assert(res.swap.exists(_.contains("image/webp")), res.toString)
    // The real mime passes structural validation (RIFF/WEBP).
    assertEquals(ImageInject.validateImageBytes(bytes, "image/webp", "wa4.webp"), Right("image/webp"))
  }

  test("truncated PNG (missing IEND) is rejected; valid PNG passes") {
    val good = pngBytes()
    assertEquals(ImageInject.validateImageBytes(good, "image/png", "ok.png"), Right("image/png"))
    val truncated = good.dropRight(12)
    val res = ImageInject.validateImageBytes(truncated, "image/png", "trunc.png")
    assert(res.isLeft, s"must reject truncated PNG, got $res")
    assert(res.swap.exists(_.contains("IEND")), res.toString)
  }

  test("truncated GIF (missing 0x3B trailer) is rejected") {
    val img = new BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB)
    val baos = new ByteArrayOutputStream()
    ImageIO.write(img, "gif", baos)
    val good = baos.toByteArray
    assertEquals(ImageInject.validateImageBytes(good, "image/gif", "ok.gif"), Right("image/gif"))
    assert(ImageInject.validateImageBytes(good.dropRight(1), "image/gif", "t.gif").isLeft)
  }

  test("valid JPEG passes prepareImage and keeps image/jpeg") {
    val bytes = jpegBytes()
    ImageInject.prepareImage(bytes, "image/jpeg", "photo.jpg") match
      case ImageInject.Prepared(_, mime, _) => assertEquals(mime, "image/jpeg")
      case other => fail(s"expected Prepared, got $other")
  }

  test("validateWireImage rejects bad base64, truncated and mime-mismatched images") {
    assert(ImageInject.validateWireImage("not-base64!!!", "image/png").isLeft)
    val goodB64 = java.util.Base64.getEncoder.encodeToString(pngBytes())
    assertEquals(ImageInject.validateWireImage(goodB64, "image/png"), Right("image/png"))
    val truncB64 =
      java.util.Base64.getEncoder.encodeToString(resourceBytes("c0139_truncated.jpg"))
    assert(ImageInject.validateWireImage(truncB64, "image/jpeg").isLeft)
    val webpB64 =
      java.util.Base64.getEncoder.encodeToString(resourceBytes("wa4_webp_disguised_as_jpeg.jpg"))
    assert(ImageInject.validateWireImage(webpB64, "image/jpeg").isLeft)
  }

  test("wireImageBlock returns Image for valid data and a Text placeholder + reason for bad data") {
    val goodB64 = java.util.Base64.getEncoder.encodeToString(pngBytes())
    val (okBlock, okWarn) = ImageInject.wireImageBlock(goodB64, "image/png", "ok.png")
    assert(okBlock.isInstanceOf[ContentBlock.Image])
    assert(okWarn.isEmpty)
    val bad = java.util.Base64.getEncoder.encodeToString(resourceBytes("c0139_truncated.jpg"))
    val (badBlock, badWarn) = ImageInject.wireImageBlock(bad, "image/jpeg", "c0139.jpg")
    assert(badBlock.isInstanceOf[ContentBlock.Text])
    assert(badBlock.asInstanceOf[ContentBlock.Text].text.contains("图片不可用"))
    assert(badWarn.exists(_.contains("EOI")))
  }

  test("ReadTool rejects the truncated fixture file with a readable error (never injects it)") {
    val tmp = Files.createTempFile("c0139-", ".jpg")
    try
      Files.write(tmp, resourceBytes("c0139_truncated.jpg"))
      val input = io.circe.JsonObject("file_path" -> io.circe.Json.fromString(tmp.toString))
      val ctx = ToolContext(projectRoot = Option(tmp.getParent).map(_.toString).getOrElse("."))
      val res = ReadTool
        .call(input, ctx)
        .unsafeRunSync()(using
          cats.effect.unsafe.implicits.global
        )
      assert(res.isLeft, s"ReadTool must reject truncated image, got $res")
      assert(res.swap.exists(_.message.contains("EOI")), res.toString)
    finally Files.deleteIfExists(tmp)
  }
end ImageDecodeSpec
