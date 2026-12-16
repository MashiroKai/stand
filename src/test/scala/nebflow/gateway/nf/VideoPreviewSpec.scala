package nebflow.gateway.nf

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.gateway.*
import org.http4s.{Method, Request, Status, Uri}

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths}

/**
 * 媒体压缩批 P2：视频 720p 预览码流（[[VideoPreview]]）的纯逻辑 + 回退/Range 合同真跑
 * （真实 ffmpeg 转码走人工证据；本 spec 用注入 `resolveBin`/`supportCheck` 钉住诚实回退腿）。
 */
class VideoPreviewSpec extends CatsEffectSuite:

  private def hdr(r: org.http4s.Response[IO], name: String): String =
    r.headers.get(org.typelevel.ci.CIString(name)).map(_.head.value).getOrElse("")

  private def body(r: org.http4s.Response[IO]): Array[Byte] =
    r.body.compile.toVector.unsafeRunSync().toArray

  private def entryFor(cid: String, file: Path, mtimeMs: Long = 1700000000000L): NfObjEntry =
    NfObjEntry(cid, file.toString, Files.size(file), mtimeMs, System.currentTimeMillis())

  private def rangeReq(range: String): Request[IO] =
    Request[IO](Method.GET, Uri.unsafeFromString("/api/nf-obj/x/clip.mp4?vp=1"))
      .putHeaders(org.http4s.Header.Raw(org.typelevel.ci.CIString("Range"), range))

  private def noRangeReq: Request[IO] =
    Request[IO](Method.GET, Uri.unsafeFromString("/api/nf-obj/x/clip.mp4?vp=1"))

  test("P2: parseFfmpegPath 只认 media.ffmpegPath 非空字符串，坏 JSON/空串 ⇒ None") {
    assertEquals(
      VideoPreview.parseFfmpegPath("""{"media":{"ffmpegPath":" D:\\ff\\ffmpeg.exe "}}"""),
      Some("D:\\ff\\ffmpeg.exe")
    )
    assertEquals(VideoPreview.parseFfmpegPath("""{"media":{}}"""), None)
    assertEquals(VideoPreview.parseFfmpegPath("""{"media":{"ffmpegPath":"   "}}"""), None)
    assertEquals(VideoPreview.parseFfmpegPath("not-json"), None)
    assertEquals(VideoPreview.parseFfmpegPath("""{"media":{"ffmpegPath":123}}"""), None)
  }

  test("P2: resolveFfmpeg 顺序 configured → env → Playwright → PATH，且只返回真实存在文件") {
    val tmp = Files.createTempDirectory("vp-resolve")
    val cfg = Files.write(tmp.resolve("cfg-ffmpeg"), Array[Byte](1))
    val envBin = Files.write(tmp.resolve("env-ffmpeg"), Array[Byte](1))
    val pathBin = Files.write(tmp.resolve("path-ffmpeg"), Array[Byte](1))
    val missing = tmp.resolve("does-not-exist")
    val noneEnv: String => Option[String] = _ => None
    val noPath: (String, String => Option[String], String) => Option[Path] = (_, _, _) => None
    val pathLookup: (String, String => Option[String], String) => Option[Path] =
      (name, _, _) => if name == "ffmpeg" then Some(pathBin) else None
    val envWithRecorder: String => Option[String] =
      k => if k == "NEBFLOW_RECORDER_FFMPEG" then Some(envBin.toString) else None

    val r1 = VideoPreview.resolveFfmpeg(Some(cfg), envWithRecorder, "mac", pathLookup)
    println(s"[P2-resolve] configured wins => $r1")
    assertEquals(r1, Some(cfg), "configured 优先于 env/PATH")
    val r2 = VideoPreview.resolveFfmpeg(Some(missing), envWithRecorder, "mac", pathLookup)
    assertEquals(r2, Some(envBin), "configured 不存在时落 env")
    val r3 = VideoPreview.resolveFfmpeg(Some(missing), noneEnv, "mac", pathLookup)
    assertEquals(r3, Some(pathBin), "env/Playwright 缺位时落 PATH")
    val r4 = VideoPreview.resolveFfmpeg(Some(missing), noneEnv, "mac", noPath)
    assertEquals(r4, None, "全缺 ⇒ None")
    val r5 = VideoPreview.resolveFfmpeg(None, noneEnv, "mac", noPath)
    assertEquals(r5, None)
  }

  test("P2: needsTranscode 阈值（>8MiB 或 长边>1280 或 时长>15s）") {
    val small = Some(VideoPreview.VideoInfo(5.0, 1280, 720))
    assert(!VideoPreview.needsTranscode(1024L, small))
    assert(!VideoPreview.needsTranscode(VideoPreview.TriggerBytes, small), "恰 8MiB 不触发")
    assert(VideoPreview.needsTranscode(VideoPreview.TriggerBytes + 1, small), ">8MiB 触发")
    assert(VideoPreview.needsTranscode(1024L, Some(VideoPreview.VideoInfo(5.0, 1920, 1080))), "长边>1280 触发")
    assert(VideoPreview.needsTranscode(1024L, Some(VideoPreview.VideoInfo(16.0, 640, 360))), "时长>15s 触发")
    assert(!VideoPreview.needsTranscode(1024L, None), "info=None 且 ≤8MiB ⇒ 不触发转码（直接原流）")
    assert(VideoPreview.needsTranscode(VideoPreview.TriggerBytes + 1, None), "info=None 但 >8MiB ⇒ 触发")
  }

  test("P2: vCid = sha256(\"<cid>:vp\")[0:32]；cached 布局 <cache>/<vCid>.mp4") {
    val cid = "a" * 32
    val expected = java.security.MessageDigest
      .getInstance("SHA-256")
      .digest(s"$cid:vp".getBytes(StandardCharsets.UTF_8))
      .take(16)
      .map(b => "%02x".format(b & 0xff))
      .mkString
    val vc = VideoPreview.vCid(cid)
    println(s"[P2-vCid] vcid=$vc")
    assertEquals(vc, expected)
    assertEquals(vc.length, 32)
    assert(vc.matches("^[0-9a-f]{32}$"))
    assert(VideoPreview.vCid("b" * 32) != vc)
    val cache = os.Path(Files.createTempDirectory("vp-cache"))
    os.write(cache / s"$vc.mp4", Array[Byte](1, 2, 3))
    assertEquals(VideoPreview.cached(cache, vc).map(_.last), Some(s"$vc.mp4"))
    assert(VideoPreview.cached(cache, "0" * 32).isEmpty)
    assertEquals(VideoPreview.defaultCacheDir.last, "video-preview")
  }

  test("P2: ?vp=1 缓存命中：200+immutable/vCid ETag、Range 206、非法 Range 416、304") {
    val cid = "1" * 32
    val vcid = VideoPreview.vCid(cid)
    val dir = Files.createTempDirectory("vp-hit")
    val cache = os.Path(dir.resolve("cache"))
    os.makeDir.all(cache)
    val preview = "PREVIEW-720P-BYTES".getBytes(StandardCharsets.UTF_8)
    os.write(cache / s"$vcid.mp4", preview)
    val srcFile = Files.write(dir.resolve("src.mp4"), Array[Byte](1, 2, 3))
    val entry = entryFor(cid, srcFile)
    val noBin: () => Option[Path] = () => None
    val noSupport: Path => Boolean = _ => false

    val r200 = VideoPreview.serve(noRangeReq, entry, "clip.mp4", cache, noBin, noSupport).unsafeRunSync()
    println(s"[P2-hit] status=${r200.status} etag=${hdr(r200, "ETag")} cc=${hdr(r200, "Cache-Control")}")
    assertEquals(r200.status, Status.Ok)
    assertEquals(hdr(r200, "ETag"), "\"" + vcid + "\"")
    assertEquals(hdr(r200, "Cache-Control"), "private, max-age=31536000, immutable")
    assertEquals(hdr(r200, "Content-Type"), "video/mp4")
    assertEquals(hdr(r200, "Accept-Ranges"), "bytes")
    assert(java.util.Arrays.equals(body(r200), preview))

    val r206 = VideoPreview.serve(rangeReq("bytes=0-6"), entry, "clip.mp4", cache, noBin, noSupport).unsafeRunSync()
    assertEquals(r206.status, Status.PartialContent)
    assertEquals(hdr(r206, "Content-Range"), s"bytes 0-6/${preview.length}")
    assertEquals(hdr(r206, "Content-Length"), "7")
    assertEquals(new String(body(r206), StandardCharsets.UTF_8), "PREVIEW")

    val r416 = VideoPreview.serve(rangeReq("bytes=999-"), entry, "clip.mp4", cache, noBin, noSupport).unsafeRunSync()
    assertEquals(r416.status, Status.RangeNotSatisfiable)
    assertEquals(hdr(r416, "Content-Range"), s"bytes */${preview.length}")

    val req304 = noRangeReq.putHeaders(
      org.http4s.Header.Raw(org.typelevel.ci.CIString("If-None-Match"), "\"" + vcid + "\"")
    )
    val r304 = VideoPreview.serve(req304, entry, "clip.mp4", cache, noBin, noSupport).unsafeRunSync()
    assertEquals(r304.status, Status.NotModified)
    assertEquals(hdr(r304, "ETag"), "\"" + vcid + "\"")
    assertEquals(hdr(r304, "Cache-Control"), "private, max-age=31536000, immutable")
  }

  test("P2: 缺 ffmpeg / 白名单外 / 能力不足 ⇒ 诚实回退原视频流（ETag=cid、max-age=300 非 immutable、Range 可 seek）") {
    val cid = "2" * 32
    val dir = Files.createTempDirectory("vp-fallback")
    val src = Files.write(dir.resolve("clip.mp4"), "0123456789ABCDEF".getBytes(StandardCharsets.UTF_8))
    val entry = entryFor(cid, src)
    val emptyCache = os.Path(Files.createTempDirectory("vp-empty"))
    val fakeBin = Files.write(dir.resolve("fake-ffmpeg"), Array[Byte](1))
    val noBin: () => Option[Path] = () => None
    val hasBin: () => Option[Path] = () => Some(fakeBin)
    val supports: Path => Boolean = _ => true
    val rejects: Path => Boolean = _ => false

    val rNoFfmpeg = VideoPreview.serve(noRangeReq, entry, "clip.mp4", emptyCache, noBin, supports).unsafeRunSync()
    println(
      s"[P2-fallback] noFfmpeg status=${rNoFfmpeg.status} etag=${hdr(rNoFfmpeg, "ETag")} cc=${hdr(rNoFfmpeg, "Cache-Control")}"
    )
    assertEquals(rNoFfmpeg.status, Status.Ok)
    assertEquals(hdr(rNoFfmpeg, "ETag"), "\"" + cid + "\"")
    assertEquals(hdr(rNoFfmpeg, "Cache-Control"), "private, max-age=300")
    assertEquals(hdr(rNoFfmpeg, "Accept-Ranges"), "bytes")
    assertEquals(new String(body(rNoFfmpeg), StandardCharsets.UTF_8), "0123456789ABCDEF")

    // 白名单外扩展名（.avi）+ 有完整 ffmpeg ⇒ 仍回退
    val rExt = VideoPreview.serve(noRangeReq, entry, "clip.avi", emptyCache, hasBin, supports).unsafeRunSync()
    assertEquals(rExt.status, Status.Ok)
    assertEquals(hdr(rExt, "ETag"), "\"" + cid + "\"")
    assertEquals(hdr(rExt, "Cache-Control"), "private, max-age=300")

    // 白名单内但能力探测不通过（缺 libx264/aac/mp4）⇒ 回退
    val rCap = VideoPreview.serve(noRangeReq, entry, "clip.mp4", emptyCache, hasBin, rejects).unsafeRunSync()
    assertEquals(rCap.status, Status.Ok)
    assertEquals(hdr(rCap, "ETag"), "\"" + cid + "\"")

    // Range 206（原视频流可 seek）
    val r206 = VideoPreview.serve(rangeReq("bytes=2-5"), entry, "clip.mp4", emptyCache, noBin, supports).unsafeRunSync()
    assertEquals(r206.status, Status.PartialContent)
    assertEquals(hdr(r206, "Content-Range"), "bytes 2-5/16")
    assertEquals(hdr(r206, "Content-Length"), "4")
    assertEquals(new String(body(r206), StandardCharsets.UTF_8), "2345")

    // 超范围 416
    val r416 =
      VideoPreview.serve(rangeReq("bytes=99-120"), entry, "clip.mp4", emptyCache, noBin, supports).unsafeRunSync()
    assertEquals(r416.status, Status.RangeNotSatisfiable)
    assertEquals(hdr(r416, "Content-Range"), "bytes */16")
  }

  test("P2: ensurePreview 失败（不可执行 bin）⇒ Left(ffmpeg-failed) 且不留 .part 残留") {
    val dir = Files.createTempDirectory("vp-ensure")
    val src = Files.write(dir.resolve("src.mp4"), Array[Byte](1, 2, 3, 4))
    val cache = os.Path(Files.createTempDirectory("vp-ensure-cache"))
    val vcid = VideoPreview.vCid("3" * 32)
    val badBin = dir.resolve("not-a-real-ffmpeg")
    val res = VideoPreview.ensurePreview(badBin, src, cache, vcid)
    println(s"[P2-ensure] result=$res")
    assert(res.isLeft, "坏 bin 必须诚实失败")
    assert(!os.exists(cache / s"$vcid.part.mp4"), "失败不留临时件")
    assert(!os.exists(cache / s"$vcid.mp4"), "失败不产缓存件")
  }
