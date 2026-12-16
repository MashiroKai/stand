package nebflow.gateway.nf

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import io.circe.parser.parse
import munit.CatsEffectSuite
import nebflow.gateway.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.{Authorization, `Content-Type`}
import org.http4s.{AuthScheme, Credentials, MediaType, Method, Request, Status, Uri}

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.Base64

import scala.jdk.CollectionConverters.*

/**
 * 媒体压缩批 P1：视频持久 poster（[[MediaPoster]] + `POST /api/nf-obj-poster` +
 * `GET /api/nf-obj/<cid>/<name>?poster=1`）的合同真跑。
 */
class MediaPosterSpec extends CatsEffectSuite:

  private val gatewayToken = "test-gateway-token"
  private val TokenRef = cats.effect.Ref.unsafe[IO, String](gatewayToken)
  private val Sessions = GatewaySessionStore.unsafeCreate()
  private val store = NfTicketStore.unsafeCreate(1800)
  private val objects = NfObjStore.unsafeCreate()

  private val policy = NfFilePolicy.NfPathPolicy(
    java.nio.file.Paths.get("/nonexistent-nebflow-data-root"),
    java.nio.file.Paths.get("/nonexistent-nebflow-workspace"),
    Set.empty
  )

  private val JpegBytes = Array[Byte](0xff.toByte, 0xd8.toByte, 0xff.toByte, 0xe0.toByte, 1, 2, 3, 4, 5, 6, 7, 8)
  private val PngBytes = Array[Byte](0x89.toByte, 'P'.toByte, 'N'.toByte, 'G'.toByte, 13, 10, 26, 10, 0, 0, 0, 0)
  private val WebpBytes = "RIFFxxxxWEBP".getBytes(StandardCharsets.US_ASCII)

  private def bearer(r: Request[IO]): Request[IO] =
    r.putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, gatewayToken)))

  private def enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8")

  private def header(r: org.http4s.Response[IO], name: String): String =
    r.headers.get(org.typelevel.ci.CIString(name)).map(_.head.value).getOrElse("")

  private def bodyBytes(r: org.http4s.Response[IO]): Array[Byte] =
    r.body.compile.toVector.unsafeRunSync().toArray

  private def mint(path: String): (String, Option[String]) =
    val req = SpecRequests
      .withRemote(
        bearer(Request[IO](Method.POST, Uri.unsafeFromString("/api/nf-ticket"))),
        Some(SpecRequests.LoopbackV4)
      )
      .withEntity(Json.obj("sessionId" -> Json.fromString("spec"), "paths" -> Json.arr(Json.fromString(path))))
      .putHeaders(`Content-Type`(MediaType.application.json))
    val resp = NfFileRoutes
      .nfTicketRoutes(TokenRef, store, policy, Sessions, objects = objects)(req)
      .value
      .unsafeRunSync()
      .get
    assertEquals(resp.status, Status.Ok)
    val json = parse(resp.bodyText.compile.string.unsafeRunSync()).toOption.get
    val entry = json.hcursor.downField("tickets").downField(path)
    (entry.downField("t").as[String].getOrElse(""), entry.downField("cid").as[String].toOption)

  private def postPoster(
    path: String,
    dataB64: String,
    posterCacheDir: os.Path,
    withAuth: Boolean = true
  ): org.http4s.Response[IO] =
    val base0 = Request[IO](Method.POST, Uri.unsafeFromString("/api/nf-obj-poster"))
    val base = SpecRequests
      .withRemote(if withAuth then bearer(base0) else base0, Some(SpecRequests.LoopbackV4))
      .withEntity(Json.obj("path" -> path.asJson, "data" -> dataB64.asJson))
      .putHeaders(`Content-Type`(MediaType.application.json))
    NfFileRoutes
      .nfObjPosterRoutes(TokenRef, objects, Sessions, policy, posterCacheDir = posterCacheDir)(base)
      .value
      .unsafeRunSync()
      .get

  private def objGet(
    cid: String,
    name: String,
    query: String,
    posterCacheDir: os.Path,
    extra: Request[IO] => Request[IO] = identity
  ): org.http4s.Response[IO] =
    val base = Request[IO](Method.GET, Uri.unsafeFromString(s"/api/nf-obj/$cid/$name?$query"))
    NfFileRoutes
      .nfObjRoutes(
        TokenRef,
        objects,
        Sessions,
        thumbCacheDir = os.Path(Files.createTempDirectory("mp-thumb")),
        posterCacheDir = posterCacheDir,
        videoPreviewCacheDir = os.Path(Files.createTempDirectory("mp-vp"))
      )(extra(bearer(base)))
      .value
      .unsafeRunSync()
      .get

  private def withSeed[A](name: String, bytes: Array[Byte])(test: (Path, os.Path) => A): A =
    val tmp = Files.createTempDirectory("mp-seed")
    val file = tmp.resolve(name)
    Files.write(file, bytes)
    val cache = os.Path(Files.createTempDirectory("mp-cache"))
    try test(file, cache)
    finally
      Files
        .walk(tmp)
        .sorted(java.util.Comparator.reverseOrder())
        .iterator()
        .asScala
        .foreach(Files.deleteIfExists)

  test("P1: posterCid = sha256(\"<cid>:poster\")[0:32]，32 hex 且随 cid 变化") {
    val cid = "a" * 32
    val expected = java.security.MessageDigest
      .getInstance("SHA-256")
      .digest(s"$cid:poster".getBytes(StandardCharsets.UTF_8))
      .take(16)
      .map(b => "%02x".format(b & 0xff))
      .mkString
    val pc = MediaPoster.posterCid(cid)
    println(s"[P1-Poster] pc=$pc placeholderCheck=$expected")
    assertEquals(pc, expected)
    assertEquals(pc.length, 32)
    assert(pc.matches("^[0-9a-f]{32}$"))
    assert(MediaPoster.posterCid("b" * 32) != pc)
  }

  test("P1: validateImageBytes 只收 JPEG/PNG/WebP，超 64KiB/空/非图拒绝") {
    assertEquals(MediaPoster.validateImageBytes(JpegBytes).map(_._2), Right("jpg"))
    assertEquals(MediaPoster.validateImageBytes(PngBytes).map(_._2), Right("png"))
    assertEquals(MediaPoster.validateImageBytes(WebpBytes).map(_._2), Right("webp"))
    assertEquals(MediaPoster.validateImageBytes(Array.emptyByteArray), Left("empty-poster"))
    assertEquals(
      MediaPoster.validateImageBytes("hello world".getBytes(StandardCharsets.UTF_8)),
      Left("poster-not-image")
    )
    val tooBig = JpegBytes ++ Array.fill[Byte](MediaPoster.MaxPosterBytes)(0x41)
    assertEquals(MediaPoster.validateImageBytes(tooBig), Left("poster-too-large"))
    val boundary = JpegBytes ++ Array.fill[Byte](MediaPoster.MaxPosterBytes - JpegBytes.length)(0x41)
    assertEquals(boundary.length, MediaPoster.MaxPosterBytes)
    assert(MediaPoster.validateImageBytes(boundary).isRight, "恰好 64KiB 必须接受")
  }

  test("P1: POST /api/nf-obj-poster 鉴权/成功落盘/返回派发 cid；GET ?poster=1 200+ETag+immutable+304；无 poster 404") {
    withSeed("clip.mp4", "FAKE-VIDEO-BYTES".getBytes(StandardCharsets.UTF_8)) { (f, cache) =>
      val posterDir = cache / "poster"
      val (_, cidOpt) = mint(f.toString)
      val cid = cidOpt.getOrElse(sys.error("no cid"))
      val pc = MediaPoster.posterCid(cid)

      // 未鉴权 ⇒ 403（不落盘）
      val noAuth = postPoster(f.toString, Base64.getEncoder.encodeToString(JpegBytes), posterDir, withAuth = false)
      assertEquals(noAuth.status, Status.Forbidden)
      assert(!os.exists(posterDir) || os.list(posterDir).isEmpty, "未鉴权不得落盘")

      // 成功登记
      val ok = postPoster(f.toString, Base64.getEncoder.encodeToString(JpegBytes), posterDir)
      assertEquals(ok.status, Status.Ok)
      val json = parse(ok.bodyText.compile.string.unsafeRunSync()).toOption.get
      assertEquals(json.hcursor.downField("cid").as[String].toOption, Some(cid))
      assertEquals(json.hcursor.downField("posterCid").as[String].toOption, Some(pc))
      assert(MediaPoster.cached(posterDir, pc).isDefined, "poster 必须落盘")

      // ?poster=1 正答
      val resp = objGet(cid, "clip.mp4", "poster=1", posterDir)
      assertEquals(resp.status, Status.Ok)
      assertEquals(header(resp, "ETag"), "\"" + pc + "\"")
      assertEquals(header(resp, "Cache-Control"), "private, max-age=31536000, immutable")
      assertEquals(header(resp, "Content-Type"), "image/jpeg")
      assertEquals(header(resp, "X-Nf-Poster"), "1")
      assert(java.util.Arrays.equals(bodyBytes(resp), JpegBytes), "poster 字节一致")

      // 条件请求 304
      val notMod = objGet(
        cid,
        "clip.mp4",
        "poster=1",
        posterDir,
        _.putHeaders(
          org.http4s.Header.Raw(org.typelevel.ci.CIString("If-None-Match"), "\"" + pc + "\"")
        )
      )
      assertEquals(notMod.status, Status.NotModified)
      assertEquals(header(notMod, "ETag"), "\"" + pc + "\"")
      assertEquals(header(notMod, "Cache-Control"), "private, max-age=31536000, immutable")

      // 无 poster 的 cid ⇒ 404（前端回退抓帧）
      val f2 = Files.write(f.getParent.resolve("clip2.mp4"), "OTHER-VIDEO".getBytes(StandardCharsets.UTF_8))
      val cid2 = mint(f2.toString)._2.getOrElse(sys.error("no cid2"))
      val missing = objGet(cid2, "clip2.mp4", "poster=1", posterDir)
      assertEquals(missing.status, Status.NotFound)
    }
  }

  test("P1: POST /api/nf-obj-poster 拒绝超 64KiB（413）、非图（400）、缺字段（400）") {
    withSeed("clip.mp4", "FAKE-VIDEO".getBytes(StandardCharsets.UTF_8)) { (f, cache) =>
      val posterDir = cache / "poster"
      val tooBig = JpegBytes ++ Array.fill[Byte](MediaPoster.MaxPosterBytes)(0x41)
      val r413 = postPoster(f.toString, Base64.getEncoder.encodeToString(tooBig), posterDir)
      assertEquals(r413.status, Status.PayloadTooLarge)
      val r400 = postPoster(
        f.toString,
        Base64.getEncoder.encodeToString("plain-text".getBytes(StandardCharsets.UTF_8)),
        posterDir
      )
      assertEquals(r400.status, Status.BadRequest)
      val rEmpty = postPoster("", "", posterDir)
      assertEquals(rEmpty.status, Status.BadRequest)
    }
  }

  test("P1: MediaPoster.store 幂等覆盖 + 30 天/500 条清扫") {
    val dir = os.Path(Files.createTempDirectory("mp-sweep"))
    val pc = MediaPoster.posterCid("c" * 32)
    val p = MediaPoster.store(dir, pc, JpegBytes, "jpg")
    assertEquals(p.last, s"$pc.jpg")
    MediaPoster.store(dir, pc, PngBytes, "jpg")
    assertEquals(os.list(dir).size, 1, "同一 posterCid 幂等一份")
    val old = dir / (MediaPoster.posterCid("d" * 32) + ".jpg")
    os.write.over(old, PngBytes)
    Files.setLastModifiedTime(
      old.toNIO,
      java.nio.file.attribute.FileTime.fromMillis(System.currentTimeMillis() - 31L * 24 * 3600 * 1000)
    )
    MediaPoster.store(dir, MediaPoster.posterCid("e" * 32), JpegBytes, "jpg")
    assert(!os.exists(old), "31 天前的 poster 应被清扫")
  }
