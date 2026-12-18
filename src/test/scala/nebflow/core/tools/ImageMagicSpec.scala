package nebflow.core.tools

import munit.FunSuite

import java.awt.image.BufferedImage
import java.io.{ByteArrayInputStream, ByteArrayOutputStream}
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import javax.imageio.ImageIO

/**
 * #5432: magic-byte type detection and old-file mismatch correction.
 *
 * Covers the recognised signatures (PNG/JPEG/GIF/WebP/BMP), the unknown
 * fallback, file-header sniffing, and the file-read pipeline (prepareImage)
 * correcting a declared type that disagrees with the bytes. Wire validation
 * (validateImageBytes / validateWireImage) stays strict — pinned in
 * ImageDecodeSpec.
 */
class ImageMagicSpec extends FunSuite:

  private def imageBytes(format: String, w: Int = 8, h: Int = 8): Array[Byte] =
    val img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB)
    val baos = new ByteArrayOutputStream()
    ImageIO.write(img, format, baos)
    baos.toByteArray

  private def webpHeader: Array[Byte] =
    // minimal RIFF/WEBP container header; prepareImage only needs magic + declared RIFF size
    val bytes = new Array[Byte](24)
    "RIFF".getBytes(StandardCharsets.US_ASCII).copyToArray(bytes, 0)
    bytes(4) = 16 // declared size - 8 = 16 -> total 24
    "WEBP".getBytes(StandardCharsets.US_ASCII).copyToArray(bytes, 8)
    bytes

  test("sniffMime recognises PNG / JPEG / GIF / WebP / BMP magic bytes") {
    val png = imageBytes("png")
    val jpeg = imageBytes("jpeg")
    val gif = imageBytes("gif")
    assertEquals(ImageInject.sniffMime(png), Some("image/png"))
    assertEquals(ImageInject.sniffMime(jpeg), Some("image/jpeg"))
    assertEquals(ImageInject.sniffMime(gif), Some("image/gif"))
    assertEquals(ImageInject.sniffMime(webpHeader), Some("image/webp"))
    assertEquals(ImageInject.sniffMime(Array[Byte]('B', 'M', 0)), Some("image/bmp"))
  }

  test("sniffMime returns None for unknown/empty/non-image bytes") {
    assertEquals(ImageInject.sniffMime("hello world".getBytes(StandardCharsets.UTF_8)), None)
    assertEquals(ImageInject.sniffMime(Array.emptyByteArray), None)
    assertEquals(ImageInject.sniffMime(null), None)
  }

  test("sniffMimeFile reads the header from disk and returns None for missing files") {
    val tmp = Files.createTempFile("image-magic-", ".bin")
    try
      Files.write(tmp, imageBytes("jpeg"))
      assertEquals(ImageInject.sniffMimeFile(tmp), Some("image/jpeg"))
      Files.write(tmp, "plain text".getBytes(StandardCharsets.UTF_8))
      assertEquals(ImageInject.sniffMimeFile(tmp), None)
      assertEquals(ImageInject.sniffMimeFile(tmp.resolveSibling("missing-xyz.bin")), None)
    finally Files.deleteIfExists(tmp)
  }

  test("canonicalExtension and extensionMatchesMime use the single extension table") {
    assertEquals(ImageInject.canonicalExtension("image/jpeg"), "jpg")
    assertEquals(ImageInject.canonicalExtension("image/png"), "png")
    assert(ImageInject.extensionMatchesMime("jpeg", "image/jpeg"))
    assert(ImageInject.extensionMatchesMime(".jpg", "image/jpeg"))
    assert(!ImageInject.extensionMatchesMime("png", "image/jpeg"))
    assert(!ImageInject.extensionMatchesMime("", "image/jpeg"))
  }

  test("prepareImage corrects a JPEG declared as image/png (old-file mismatch) to image/jpeg") {
    val jpeg = imageBytes("jpeg")
    ImageInject.prepareImage(jpeg, "image/png", "legacy.png") match
      case ImageInject.Prepared(bytes, mime, _) =>
        assertEquals(mime, "image/jpeg")
        assert(bytes.sameElements(jpeg))
      case other => fail(s"expected Prepared(image/jpeg), got $other")
  }

  test("prepareImage corrects PNG declared as image/jpeg and WebP declared as image/jpeg") {
    val png = imageBytes("png")
    ImageInject.prepareImage(png, "image/jpeg", "legacy.jpg") match
      case ImageInject.Prepared(_, mime, _) => assertEquals(mime, "image/png")
      case other => fail(s"expected Prepared(image/png), got $other")

    val webp = webpHeader
    ImageInject.prepareImage(webp, "image/jpeg", "legacy.jpg") match
      case ImageInject.Prepared(_, mime, _) => assertEquals(mime, "image/webp")
      case other => fail(s"expected Prepared(image/webp), got $other")
  }
end ImageMagicSpec
