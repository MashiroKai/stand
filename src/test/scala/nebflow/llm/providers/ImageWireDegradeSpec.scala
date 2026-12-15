package nebflow.llm.providers

import munit.FunSuite
import nebflow.shared.*

import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.util.Base64
import javax.imageio.ImageIO

/**
 * Send-side self-heal (author ruling 2026-12-16 00:40): historical sessions
 * keep their bad image blocks untouched on disk, but request assembly must
 * degrade any undecodable / truncated / mime-mismatched image to a text
 * placeholder. This reproduces the 03da7d3f corruption shapes:
 *   msg 29 [4]  WebP disguised as image/jpeg
 *   msg 57 [1]  JPEG missing EOI (c0139)
 *   msg 57 [3]  PNG truncated (simulated by dropping the IEND chunk)
 */
class ImageWireDegradeSpec extends FunSuite:

  private def fixtureB64(name: String): String =
    val in = getClass.getResourceAsStream(s"/image-fixtures/$name")
    assert(in != null, s"missing test fixture $name")
    try Base64.getEncoder.encodeToString(in.readAllBytes())
    finally in.close()

  private def goodPngB64(): String =
    val img = new BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB)
    val baos = new ByteArrayOutputStream()
    ImageIO.write(img, "png", baos)
    Base64.getEncoder.encodeToString(baos.toByteArray)

  private def goodPngBytes(): Array[Byte] =
    val img = new BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB)
    val baos = new ByteArrayOutputStream()
    ImageIO.write(img, "png", baos)
    baos.toByteArray

  private val openAi = new OpenAiAdapter("https://api.example.com/v1", "k", null)
  private val anthropic = new AnthropicAdapter("https://api.example.com/v1", "k", null)

  test("OpenAiAdapter degrades truncated JPEG / disguised WebP to text placeholders and keeps valid images") {
    val good = goodPngB64()
    val truncated = fixtureB64("c0139_truncated.jpg")
    val webp = fixtureB64("wa4_webp_disguised_as_jpeg.jpg")
    val truncPng = Base64.getEncoder.encodeToString(goodPngBytes().dropRight(5))
    val msgs = List(
      Message(
        MessageRole.User,
        Right(
          List(
            ContentBlock.Text("look at these"),
            ContentBlock.Image(good, "image/png"),
            ContentBlock.Image(truncated, "image/jpeg"),
            ContentBlock.Image(webp, "image/jpeg"),
            ContentBlock.Image(truncPng, "image/png")
          )
        )
      )
    )
    val wire = openAi.toOpenAiMessages(msgs)
    val body = wire.map(_.noSpaces).mkString("\n")
    assert(body.contains(s"data:image/png;base64,$good"), s"valid image must still be sent as image_url: $body")
    assert(body.contains("[image omitted:"), s"bad images must degrade to placeholders: $body")
    assert(!body.contains(truncated), "truncated JPEG data must NOT appear on the wire")
    assert(!body.contains(webp), "disguised WebP data must NOT appear on the wire")
    assert(!body.contains(truncPng), "truncated PNG data must NOT appear on the wire")
    // placeholder count = 3 bad images; exactly one valid image_url remains
    assertEquals(body.split("\\[image omitted:", -1).length - 1, 3)
    assertEquals(body.split("\"type\":\"image_url\"", -1).length - 1, 1)
  }

  test("AnthropicAdapter degrades bad images and keeps valid ones as structured image blocks") {
    val good = goodPngB64()
    val truncated = fixtureB64("c0139_truncated.jpg")
    val msgs = List(
      Message(
        MessageRole.User,
        Right(
          List(
            ContentBlock.Text("img"),
            ContentBlock.Image(good, "image/png"),
            ContentBlock.Image(truncated, "image/jpeg")
          )
        )
      )
    )
    val wire = anthropic.toAnthropicMessages(msgs).map(_.noSpaces).mkString("\n")
    assert(wire.contains("\"type\":\"image\""), wire)
    assert(wire.contains("[image omitted:"), wire)
    assert(!wire.contains(truncated), "truncated JPEG must not be serialised")
  }

  test("bad-image-only message still produces a valid request (placeholder text, no empty content)") {
    val truncated = fixtureB64("c0139_truncated.jpg")
    val msgs = List(
      Message(MessageRole.User, Right(List(ContentBlock.Image(truncated, "image/jpeg"))))
    )
    val wire = openAi.toOpenAiMessages(msgs)
    assertEquals(wire.size, 1)
    val body = wire.head.noSpaces
    assert(body.contains("[image omitted:"), body)
    assert(!body.contains("image_url"), body)
  }
end ImageWireDegradeSpec
