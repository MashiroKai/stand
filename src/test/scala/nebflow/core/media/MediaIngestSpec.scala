package nebflow.core.media

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.{Json, JsonObject}
import io.circe.syntax.*
import munit.FunSuite
import nebflow.actor.AgentDef
import nebflow.core.tools.{CardTool, PopTool, ToolContext}
import nebflow.shared.PathUtil

import java.util.Base64

/**
 * 媒体查看器 P4 展示时入库（方案 v3 §3.3）：
 *  - Pop 本地图片 → `uploads/<sid>/<sha>.<ext>` 稳定 path + mediaId + origin=agent-pop；
 *    非图片 / >5MB 图片 / 无会话 id → 原展示不变；
 *  - Card 引用本地图片 → 入库 origin=card、scope=temp；>5MB 不入库；data URI 渲染保留。
 *  （GenerateImage 稳定 path + 台账见 GenerateImageToolSpec T1。）
 */
class MediaIngestSpec extends FunSuite:

  // FileRefs 端点判据窄端口（生产在 GatewayMain 装配；spec 自接线）。
  nebflow.core.FilePolicyPort.install(nebflow.gateway.NfFilePolicy)

  private val originalRoot = PathUtil.dataRoot

  private def withRoot[A](f: os.Path => A): A =
    val root = os.temp.dir(prefix = "media-ingest-spec-")
    PathUtil.setDataRoot(root)
    try f(root)
    finally
      PathUtil.setDataRoot(originalRoot)
      try os.remove.all(root)
      catch case _: Throwable => ()

  private val PngBytes: Array[Byte] = Base64.getDecoder.decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
  )

  private val nebulaDef = AgentDef(name = "Nebula", description = "", tools = Nil)

  private def popCtx(sid: Option[String]): ToolContext =
    ToolContext(
      sessionId = sid,
      sessionStore = None,
      agentDef = Some(nebulaDef),
      agentLibrary = None,
      agentActorRef = None,
      actorSystem = None,
      sharedResources = None,
      depth = 0,
      messages = Nil,
      wsSend = Some((_: Json) => IO.unit),
      projectRoot = ""
    )

  private def cardCtx(sid: Option[String]): ToolContext =
    ToolContext(
      sessionId = sid,
      sessionStore = None,
      agentDef = Some(nebulaDef),
      agentLibrary = None,
      agentActorRef = None,
      actorSystem = None,
      sharedResources = None,
      depth = 0,
      messages = Nil,
      wsSend = Some((_: Json) => IO.unit),
      projectRoot = ""
    )

  private def payloadOf(raw: String): Json =
    assert(raw.startsWith(PopTool.Sentinel), s"expected Pop sentinel: ${raw.take(60)}")
    io.circe.parser.parse(raw.substring(PopTool.Sentinel.length)).toOption.get

  private def cardPayloadOf(raw: String): Json =
    assert(raw.startsWith("___CARD_HTML___"), s"expected Card sentinel: ${raw.take(60)}")
    io.circe.parser.parse(raw.substring("___CARD_HTML___".length)).toOption.get

  test("Pop local image is copied to uploads/<sid>/<sha>.png with stable path, mediaId and indexed occurrence"):
    withRoot { root =>
      val srcDir = os.temp.dir(prefix = "pop-ingest-src-")
      val src = srcDir / "shot.png"
      os.write.over(src, PngBytes)
      val sid = "bot-ingest-1"
      val result = PopTool.call(JsonObject("filePath" -> src.toString.asJson), popCtx(Some(sid))).unsafeRunSync()
      val raw = result.toOption.getOrElse(fail(s"Pop failed: $result"))
      val item = payloadOf(raw).hcursor.downField("items").downArray
      val sha = MediaIndexStore.sha256Hex(PngBytes)
      val stable = root / "uploads" / sid / s"$sha.png"
      val path = item.get[String]("path").toOption.get
      assertEquals(path, stable.toString, "stable path matches uploads/<sid>/<sha>.png")
      assert(
        path.replace('\\', '/').endsWith(s"uploads/$sid/$sha.png"),
        s"path must be stable upload path, got $path"
      )
      assert(os.isFile(stable), s"stable file must exist: $stable")
      assertEquals(os.read.bytes(stable).toList, PngBytes.toList)
      val mediaId = item.get[String]("mediaId").toOption
      assert(mediaId.exists(_.startsWith("mi_")), s"mediaId expected, got $mediaId")
      assert(item.get[String]("src").toOption.exists(_.startsWith("data:image/png;base64,")), "src data URI retained")
      MediaIndexStore.withRead(root) { conn =>
        val row = MediaIndexStore.getItem(conn, mediaId.get).get
        assertEquals(row.origin, "agent-pop")
        assertEquals(row.sessionKey, sid)
        assertEquals(row.scope, "bot")
        assertEquals(row.state, "ready")
        assertEquals(row.sha256, sha)
        assertEquals(row.mediaKind, "image")
        assert(row.msgKey.startsWith("tool:") && row.msgKey.endsWith(":Pop:0"), row.msgKey)
        val locs = MediaIndexStore.locationsFor(conn, sha)
        assert(locs.exists(l => l.storage == "upload" && l.ref == s"uploads/$sid/$sha.png"), locs.toString)
        val asset = MediaIndexStore.assetFor(conn, sha).get
        assertEquals(asset.bytes, PngBytes.length.toLong)
        assertEquals(asset.mime, "image/png")
      }
      os.remove.all(srcDir)
    }

  test("Pop non-image file and >5MB image are NOT ingested and keep original display"):
    withRoot { root =>
      val srcDir = os.temp.dir(prefix = "pop-ingest-src2-")
      val pdf = srcDir / "report.pdf"
      os.write.over(pdf, Array.fill[Byte](64)(0x41))
      val big = srcDir / "huge.png"
      os.write.over(big, Array.fill[Byte](MediaIngest.MaxEmbedImageSize.toInt + 1)(0x42))
      val sid = "bot-ingest-2"
      val r1 = PopTool.call(JsonObject("filePath" -> pdf.toString.asJson), popCtx(Some(sid))).unsafeRunSync()
      val it1 = payloadOf(r1.toOption.get).hcursor.downField("items").downArray
      assertEquals(it1.get[String]("kind").toOption, Some("file"))
      assertEquals(it1.get[String]("path").toOption.map(_.replace('\\', '/')), Some(pdf.toString.replace('\\', '/')))
      assertEquals(it1.get[String]("mediaId").toOption, None)
      val r2 = PopTool.call(JsonObject("filePath" -> big.toString.asJson), popCtx(Some(sid))).unsafeRunSync()
      val it2 = payloadOf(r2.toOption.get).hcursor.downField("items").downArray
      assertEquals(it2.get[String]("kind").toOption, Some("image"))
      assertEquals(it2.get[String]("path").toOption.map(_.replace('\\', '/')), Some(big.toString.replace('\\', '/')))
      assertEquals(it2.get[String]("mediaId").toOption, None)
      assert(!os.exists(root / "uploads" / sid), "no uploads dir / files created for skipped items")
      MediaIndexStore.withRead(root) { conn =>
        val n =
          MediaIndexStore.queryAll(conn, "SELECT COUNT(*) FROM media_items WHERE session_key=?", Seq(sid))(_.getInt(1))
        assertEquals(n, List(0), "no media_items written")
      }
      os.remove.all(srcDir)
    }

  test("Pop without a session id keeps original display and writes nothing"):
    withRoot { root =>
      val srcDir = os.temp.dir(prefix = "pop-ingest-src3-")
      val src = srcDir / "no-session.png"
      os.write.over(src, PngBytes)
      val r = PopTool.call(JsonObject("filePath" -> src.toString.asJson), popCtx(None)).unsafeRunSync()
      assert(r.isRight, s"Pop must still succeed: $r")
      val it = payloadOf(r.toOption.get).hcursor.downField("items").downArray
      assertEquals(it.get[String]("path").toOption.map(_.replace('\\', '/')), Some(src.toString.replace('\\', '/')))
      assertEquals(it.get[String]("mediaId").toOption, None)
      assert(!os.exists(root / "uploads"), "no uploads created without sid")
      os.remove.all(srcDir)
    }

  test("Card local image is copied to uploads and indexed as origin=card (scope=temp); >5MB not ingested"):
    withRoot { root =>
      val srcDir = os.temp.dir(prefix = "card-ingest-src-")
      val img = srcDir / "chart.png"
      os.write.over(img, PngBytes)
      val sid = "temp-card-1"
      val html = s"""<html><body><h1>Chart</h1><img src="${img.toString.replace('\\', '/')}"></body></html>"""
      val r = CardTool
        .call(JsonObject("html" -> html.asJson, "title" -> "Chart Card".asJson), cardCtx(Some(sid)))
        .unsafeRunSync()
      val raw = r.toOption.getOrElse(fail(s"Card failed: $r"))
      val payload = cardPayloadOf(raw)
      assertEquals(payload.hcursor.get[Boolean]("rendered").toOption, Some(true))
      val outHtml = payload.hcursor.get[String]("html").toOption.get
      assert(outHtml.contains("data:image/png;base64,"), "small image renders inline as data URI")
      val sha = MediaIndexStore.sha256Hex(PngBytes)
      val stable = root / "uploads" / sid / s"$sha.png"
      assert(os.isFile(stable), s"Card ingest must copy image to stable uploads path: $stable")
      MediaIndexStore.withRead(root) { conn =>
        val rows = MediaIndexStore.queryAll(
          conn,
          "SELECT item_id, origin, scope, msg_key FROM media_items WHERE session_key=?",
          Seq(sid)
        ) { rs => (rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4)) }
        assertEquals(rows.size, 1)
        val (_, origin, scope, msgKey) = rows.head
        assertEquals(origin, "card")
        assertEquals(scope, "temp")
        assert(msgKey.startsWith("tool:") && msgKey.endsWith(":Card:0"), msgKey)
      }
      // >5MB image: not ingested
      val bigDir = os.temp.dir(prefix = "card-ingest-big-")
      val big = bigDir / "big.png"
      os.write.over(big, Array.fill[Byte](MediaIngest.MaxEmbedImageSize.toInt + 1)(0x43))
      val sid2 = "temp-card-2"
      val html2 = s"""<img src="${big.toString.replace('\\', '/')}">"""
      val r2 = CardTool.call(JsonObject("html" -> html2.asJson), cardCtx(Some(sid2))).unsafeRunSync()
      assert(r2.isRight, s"Card must still render response for oversized image: $r2")
      assert(!os.exists(root / "uploads" / sid2), "oversized image must not be ingested")
      MediaIndexStore.withRead(root) { conn =>
        val n =
          MediaIndexStore.queryAll(conn, "SELECT COUNT(*) FROM media_items WHERE session_key=?", Seq(sid2))(_.getInt(1))
        assertEquals(n, List(0))
      }
      os.remove.all(srcDir)
      os.remove.all(bigDir)
    }
