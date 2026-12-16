package nebflow.gateway.nf

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.gateway.*
import org.http4s.{Request, Response, Status}

import java.nio.charset.StandardCharsets
import java.nio.file.Files

/**
 * 媒体压缩批 P2：好友/群附件本地镜像下载腿（`GET /api/friends/attachments/<id>` 的
 * 本地命中分支）改**流式 + 单段 Range** 后的合同真跑（零整件读入内存）。
 */
class MirrorAttachmentSpec extends CatsEffectSuite:

  private def hdr(r: org.http4s.Response[IO], name: String): String =
    r.headers.get(org.typelevel.ci.CIString(name)).map(_.head.value).getOrElse("")

  private def body(r: org.http4s.Response[IO]): Array[Byte] =
    r.body.compile.toVector.unsafeRunSync().toArray

  private def req(range: Option[String], extra: List[(String, String)] = Nil): Request[IO] =
    val base = Request[IO](org.http4s.Method.GET, org.http4s.Uri.unsafeFromString("/api/friends/attachments/a1"))
    val withRange = range.fold(base)(v => base.putHeaders(org.http4s.Header.Raw(org.typelevel.ci.CIString("Range"), v)))
    extra.foldLeft(withRange)((r, kv) => r.putHeaders(org.http4s.Header.Raw(org.typelevel.ci.CIString(kv._1), kv._2)))

  private def withMirror[A](bytes: Array[Byte])(test: os.Path => A): A =
    val tmp = Files.createTempDirectory("mirror-att")
    val f = tmp.resolve("att.bin")
    Files.write(f, bytes)
    try test(os.Path(f))
    finally
      Files.deleteIfExists(f)
      Files.deleteIfExists(tmp)

  test("P2: 本地镜像 200 整件流式 + ETag(size-mtime)/Accept-Ranges/X-Attachment-Sha256") {
    val payload = "MIRROR-ATTACHMENT-0123456789".getBytes(StandardCharsets.UTF_8)
    val expectedSha = java.security.MessageDigest
      .getInstance("SHA-256")
      .digest(payload)
      .map(b => f"${b & 0xff}%02x")
      .mkString
    withMirror(payload) { file =>
      val resp = SocialRoutes.serveMirrorAttachment(req(None), file).unsafeRunSync()
      println(
        s"[P2-mirror] 200 status=${resp.status} etag=${hdr(resp, "ETag")} sha=${hdr(resp, "X-Attachment-Sha256")}"
      )
      assertEquals(resp.status, org.http4s.Status.Ok)
      assertEquals(hdr(resp, "Accept-Ranges"), "bytes")
      assertEquals(hdr(resp, "X-Attachment-Sha256"), expectedSha)
      assertEquals(hdr(resp, "Cache-Control"), "private, max-age=300")
      assertEquals(hdr(resp, "ETag"), "\"" + payload.length + "-" + os.mtime(file) + "\"")
      assert(java.util.Arrays.equals(body(resp), payload), "整件字节一致")
    }
  }

  test("P2: 本地镜像单段 Range 206 / 超范围 416 / If-None-Match 304") {
    val payload = "0123456789ABCDEF".getBytes(StandardCharsets.UTF_8)
    withMirror(payload) { file =>
      val r206 = SocialRoutes.serveMirrorAttachment(req(Some("bytes=2-5")), file).unsafeRunSync()
      assertEquals(r206.status, org.http4s.Status.PartialContent)
      assertEquals(hdr(r206, "Content-Range"), "bytes 2-5/16")
      assertEquals(hdr(r206, "Content-Length"), "4")
      assertEquals(hdr(r206, "Accept-Ranges"), "bytes")
      assertEquals(new String(body(r206), StandardCharsets.UTF_8), "2345")

      val rSuffix = SocialRoutes.serveMirrorAttachment(req(Some("bytes=-4")), file).unsafeRunSync()
      assertEquals(rSuffix.status, org.http4s.Status.PartialContent)
      assertEquals(hdr(rSuffix, "Content-Range"), "bytes 12-15/16")
      assertEquals(new String(body(rSuffix), StandardCharsets.UTF_8), "CDEF")

      val r416 = SocialRoutes.serveMirrorAttachment(req(Some("bytes=99-120")), file).unsafeRunSync()
      assertEquals(r416.status, org.http4s.Status.RangeNotSatisfiable)
      assertEquals(hdr(r416, "Content-Range"), "bytes */16")

      val etag = "\"" + payload.length + "-" + os.mtime(file) + "\""
      val r304 = SocialRoutes.serveMirrorAttachment(req(None, List("If-None-Match" -> etag)), file).unsafeRunSync()
      assertEquals(r304.status, org.http4s.Status.NotModified)
      assertEquals(hdr(r304, "ETag"), etag)
      assertEquals(hdr(r304, "Cache-Control"), "private, max-age=300")

      // 带 Range 时不走 304（Range 优先）
      val rR =
        SocialRoutes.serveMirrorAttachment(req(Some("bytes=0-1"), List("If-None-Match" -> etag)), file).unsafeRunSync()
      assertEquals(rR.status, org.http4s.Status.PartialContent)
    }
  }
