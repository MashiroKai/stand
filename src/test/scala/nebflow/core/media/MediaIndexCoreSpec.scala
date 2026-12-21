package nebflow.core.media

import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.RecallEngine
import nebflow.shared.PathUtil

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.Base64

/**
 * 媒体查看器统一索引核心（#5276 / 方案 v3 P2）验收：
 *  - 四表 schema 幂等 + media_schema_version 升级只重建媒体四表；`RecallEngine.update(rebuild=true)`
 *    后媒体表仍在（rebuild 不触碰媒体表）；
 *  - 去重 / 跨来源合并 / 工具出现折叠 / missing 不占位 / 分页游标 / 会话清理 / 孤儿清理；
 *  - 归档字节区间流式扫描 + seek 解码一致（含中文/JSON 转义/多图）；
 *  - 内存 LRU 64MiB 淘汰；
 *  - 会话索引：空库、.ui.json / 主转录 / compaction 归档 / uploads 兜底、新消息正文图复制、
 *    旧消息不复制、外链仅登记、"大归档"形状。
 */
class MediaIndexCoreSpec extends munit.FunSuite:

  private def withRoot(fn: os.Path => Unit): Unit =
    val dir = os.temp.dir(prefix = "media-core-spec-")
    try fn(dir)
    finally
      try os.remove.all(dir)
      catch case _: Throwable => () // Windows SQLite WAL 句柄短暂滞留时容忍残留临时目录

  private def pathOf(root: os.Path, rel: String): os.Path =
    rel.split("/").foldLeft(root)(_ / _)

  private def pngBytes(tag: Int): Array[Byte] =
    val head = Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    head ++ s"fake-png-payload-$tag-".getBytes(StandardCharsets.UTF_8) ++ Array.fill(64)((tag & 0xff).toByte)

  private def item(
    sid: String,
    msgKey: String,
    ts: Long,
    sha: String,
    origin: String = "user",
    role: String = "user",
    ord: Int = 0,
    state: String = "ready",
    missingReason: String = "",
    scope: String = "bot",
    kind: String = "image",
    itemId: String = ""
  ): MediaIndexStore.ItemRow =
    MediaIndexStore.ItemRow(
      itemId = if itemId.nonEmpty then itemId else MediaIndexStore.itemIdFor(sid, msgKey, ord, sha),
      sessionKey = sid,
      scope = scope,
      origin = origin,
      msgKey = msgKey,
      ts = ts,
      ord = ord,
      role = role,
      name = s"img-$ord.png",
      mediaKind = kind,
      sha256 = sha,
      state = state,
      missingReason = missingReason
    )

  test("schema is idempotent and version bump rebuilds only the media tables"):
    withRoot { root =>
      MediaIndexStore.ensureSchema(root)
      MediaIndexStore.ensureSchema(root)
      val sha = MediaIndexStore.sha256Hex(pngBytes(1))
      MediaIndexStore.withWriteTx(root) { conn =>
        MediaIndexStore.writeOccurrence(
          conn,
          item("s1", "mk1", 1000L, sha),
          "image/png",
          100L,
          List(("upload", "uploads/s1/a.png"))
        )
      }
      // 非媒体表（象征既有 recall 数据）不能被媒体 schema 重建波及。
      val conn = java.sql.DriverManager.getConnection("jdbc:sqlite:" + MediaIndexStore.dbPathOf(root).toString)
      try
        val st = conn.createStatement()
        try st.execute("CREATE TABLE IF NOT EXISTS legacy_keep(x TEXT)")
        finally st.close()
      finally conn.close()
      // 模拟版本号不匹配（旧版本）→ 只 DROP 媒体四表并重建。
      val conn2 = java.sql.DriverManager.getConnection("jdbc:sqlite:" + MediaIndexStore.dbPathOf(root).toString)
      try
        val ps = conn2.prepareStatement("UPDATE meta SET value='0' WHERE key='media_schema_version'")
        try ps.executeUpdate()
        finally ps.close()
      finally conn2.close()
      MediaIndexStore.ensureSchema(root)
      val (itemsAfter, haveLegacy, version) = MediaIndexStore
        .withRead(root) { c =>
          val n = MediaIndexStore.queryOne(c, "SELECT COUNT(*) FROM media_items")(_.getInt(1)).getOrElse(-1)
          val legacy = MediaIndexStore
            .queryOne(c, "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='legacy_keep'")(
              _.getInt(1)
            )
            .getOrElse(0)
          val v = MediaIndexStore.queryOne(c, "SELECT value FROM meta WHERE key='media_schema_version'")(_.getString(1))
          (n, legacy, v)
        }
        .get
      assertEquals(itemsAfter, 0, "版本不匹配只重建媒体表")
      assertEquals(haveLegacy, 1, "非媒体表保持原样")
      assertEquals(version, Some(MediaIndexStore.SchemaVersion.toString))
    }

  test("RecallEngine.update(rebuild=true) does not drop the media tables"):
    withRoot { root =>
      MediaIndexStore.ensureSchema(root)
      val sha = MediaIndexStore.sha256Hex(pngBytes(2))
      MediaIndexStore.withWriteTx(root) { conn =>
        MediaIndexStore.writeOccurrence(
          conn,
          item("s-rebuild", "mk", 1000L, sha),
          "image/png",
          10L,
          List(("upload", "uploads/s-rebuild/x.png"))
        )
      }
      os.makeDir.all(root / "sessions")
      os.write.over(root / "sessions" / "_index.json", """{"sessions":[],"folders":[],"activeId":""}""")
      RecallEngine.update(root, source = "spec", rebuild = true)
      val count = MediaIndexStore
        .withRead(root) { conn =>
          MediaIndexStore.queryOne(conn, "SELECT COUNT(*) FROM media_items")(_.getInt(1)).getOrElse(-1)
        }
        .get
      assertEquals(count, 1, "rebuild 后媒体出现行仍在")
    }

  test("dedupe: same sha shares one asset across sessions/occurrences; merge / tool fold / missing excluded"):
    withRoot { root =>
      MediaIndexStore.ensureSchema(root)
      val sha = MediaIndexStore.sha256Hex(pngBytes(3))
      MediaIndexStore.withWriteTx(root) { conn =>
        // 同 sha 跨会话两条出现 → 1 asset、2 items、2 locations
        MediaIndexStore.writeOccurrence(
          conn,
          item("s1", "m1", 1000L, sha),
          "image/png",
          77L,
          List(("upload", "uploads/s1/a.png"))
        )
        MediaIndexStore.writeOccurrence(
          conn,
          item("s2", "m1", 1000L, sha),
          "image/png",
          77L,
          List(("upload", "uploads/s2/a.png"))
        )
        // 跨来源合并：同会话 + 同 role + 同 sha + |Δts|≤2000
        MediaIndexStore.writeOccurrence(
          conn,
          item("s3", "u1", 10000L, sha, origin = "user", role = "user"),
          "image/png",
          77L,
          List(("upload", "uploads/s3/a.png"))
        )
        val mergedId = MediaIndexStore.writeOccurrence(
          conn,
          item("s3", "archive-key", 11200L, sha, origin = "archive", role = "user"),
          "image/png",
          77L,
          List(("archive", "sessions/s3/compaction/x-before.json"))
        )
        // 工具出现折叠（card/generated 同一出现：入库 ts 与转录 ts 相差一个工具往返）
        MediaIndexStore.writeOccurrence(
          conn,
          item("s3", "tool:1000:Card:0", 1000L, sha, origin = "card", role = "assistant"),
          "image/png",
          77L,
          List(("upload", "uploads/s3/c.png"))
        )
        val folded = MediaIndexStore.upsertItem(
          conn,
          item("s3", "tool:5000:Card:0", 5000L, sha, origin = "card", role = "assistant")
        )
        // missing 行不占位
        MediaIndexStore.writeOccurrence(
          conn,
          item("s3", "missing-key", 12000L, "deadbeef", state = "missing", missingReason = "not_found")
        )
        (mergedId, folded)
      }
      MediaIndexStore.withRead(root) { conn =>
        val assets =
          MediaIndexStore.queryOne(conn, "SELECT COUNT(*) FROM media_assets WHERE sha256=?", Seq(sha))(_.getInt(1)).get
        assertEquals(assets, 1, "同 sha 共享 1 个 asset")
        val locs = MediaIndexStore.locationsFor(conn, sha).map(_.storage).sorted
        assertEquals(locs, List("archive", "upload", "upload", "upload", "upload"), "所有出现位置的 location 都补齐")
        val page = MediaIndexStore.listPage(conn, "s1", "bot", None, 50)
        assertEquals(page.items.map(_.msgKey), List("m1"))
        assert(page.items.forall(_.state == "ready"))
        // s3: 应只有 3 条 ready（user 合并 1 + archive 合并 1 → 同一条；card 折叠 1；missing 不计）
        val page3 = MediaIndexStore.listPage(conn, "s3", "bot", None, 50)
        assertEquals(page3.items.size, 2, s"合并后 ready 出现数应为 2，实际 ${page3.items.map(_.msgKey)}")
        assert(page3.items.forall(_.state == "ready"))
      }
    }

  test("listPage keyset ordering (ts DESC, ord DESC), hasMore and nextCursor round-trip"):
    withRoot { root =>
      MediaIndexStore.ensureSchema(root)
      MediaIndexStore.withWriteTx(root) { conn =>
        val rows = List(
          item("sp", "k1", 1000L, "s1" + "a" * 60, ord = 0),
          item("sp", "k1", 1000L, "s2" + "a" * 60, ord = 1),
          item("sp", "k2", 2000L, "s3" + "a" * 60, ord = 0),
          item("sp", "k3", 2000L, "s4" + "a" * 60, ord = 1),
          item("sp", "k4", 3000L, "s5" + "a" * 60, ord = 0)
        )
        rows.foreach(r =>
          MediaIndexStore.writeOccurrence(
            conn,
            r,
            "image/png",
            1L,
            List(("upload", s"uploads/sp/${r.sha256.take(4)}.png"))
          )
        )
      }
      MediaIndexStore.withRead(root) { conn =>
        val p1 = MediaIndexStore.listPage(conn, "sp", "bot", None, 2)
        assertEquals(p1.items.map(_.ts), List(3000L, 2000L))
        assertEquals(p1.items.map(_.ord), List(0, 1))
        assert(p1.hasMore)
        val cursor = MediaIndexStore.decodeCursor(p1.nextCursor).getOrElse(fail("cursor must decode"))
        // 上滑循环修复批（2026-12-20）：游标升为 (ts, ord, item_id) 三元。
        assertEquals(cursor._1, 2000L)
        assertEquals(cursor._2, 1)
        assertEquals(cursor._3, p1.items.last.itemId)
        val p2 = MediaIndexStore.listPage(conn, "sp", "bot", Some(cursor), 2)
        assertEquals(p2.items.map(_.msgKey), List("k2", "k1"))
        assert(p2.hasMore)
        val p3 = MediaIndexStore.listPage(conn, "sp", "bot", MediaIndexStore.decodeCursor(p2.nextCursor), 2)
        assertEquals(p3.items.map(_.ts), List(1000L))
        assertEquals(p3.items.map(_.ord), List(0))
        assert(!p3.hasMore)
        assertEquals(p3.nextCursor, "")
      }
    }

  test("listPage keyset with (ts, ord) ties traverses every tied row exactly once (no skip)"):
    withRoot { root =>
      MediaIndexStore.ensureSchema(root)
      MediaIndexStore.withWriteTx(root) { conn =>
        // 同秒不同消息（同 ts 同 ord=0）+ 同消息换键副本（同 ts 同 ord 不同 item_id）：
        // 两元 keyset 的严格 `<` 会把并列行整块跳过；三元（+item_id）必须每行恰好可达一次。
        val rows = List(
          item("tie", "m1", 1000L, "s1" + "a" * 60, ord = 0),
          item("tie", "m2", 1000L, "s2" + "a" * 60, ord = 0),
          item("tie", "m3", 1000L, "s3" + "a" * 60, ord = 0),
          item("tie", "m4", 2000L, "s4" + "a" * 60, ord = 0)
        )
        rows.foreach(r =>
          MediaIndexStore.writeOccurrence(
            conn,
            r,
            "image/png",
            1L,
            List(("upload", s"uploads/tie/${r.sha256.take(4)}.png"))
          )
        )
      }
      MediaIndexStore.withRead(root) { conn =>
        // 逐页走完，页大小故意与并列块错位（2）。
        val seen = scala.collection.mutable.ListBuffer.empty[String]
        var cursor: Option[(Long, Int, String)] = None
        var pages = 0
        var more = true
        while more && pages < 10 do
          val page = MediaIndexStore.listPage(conn, "tie", "bot", cursor, 2)
          seen ++= page.items.map(_.itemId)
          pages += 1
          more = page.hasMore
          cursor = MediaIndexStore.decodeCursor(page.nextCursor)
        assertEquals(seen.size, 4, "并列行每行恰好可达一次（无跳过、无重复）")
        assertEquals(seen.distinct.size, 4)
        assertEquals(pages, 2)
      }
    }

  test("deleteSupersededAppearance keeps only the current row per (session, msg_key, ord)"):
    withRoot { root =>
      MediaIndexStore.ensureSchema(root)
      MediaIndexStore.withWriteTx(root) { conn =>
        // 社交换键形态：psha 占位行在前，镜像落盘后真实 sha 行换 item_id 重落。
        val stale = item(
          "soc",
          "social:c1:13",
          1000L,
          "psha:deadbeef",
          origin = "social",
          scope = "friend",
          itemId = "mi_stale_13"
        )
        val fresh = item(
          "soc",
          "social:c1:13",
          1000L,
          "real:beefdead",
          origin = "social",
          scope = "friend",
          itemId = "mi_fresh_13"
        )
        MediaIndexStore.writeOccurrence(conn, stale, "image/png", 1L, Nil)
        MediaIndexStore.writeOccurrence(conn, fresh, "image/png", 1L, Nil)
        assertEquals(
          MediaIndexStore
            .queryAll(
              conn,
              "SELECT item_id FROM media_items WHERE session_key='soc' AND msg_key='social:c1:13' AND ord=0"
            )(rs => rs.getString(1))
            .sorted,
          List("mi_fresh_13", "mi_stale_13"),
          "前置：换键先后两行并存（缺陷形态）"
        )
        assertEquals(MediaIndexStore.deleteSupersededAppearance(conn, fresh), 1)
        val left = MediaIndexStore
          .queryAll(
            conn,
            "SELECT item_id FROM media_items WHERE session_key='soc' AND msg_key='social:c1:13' AND ord=0"
          )(rs => rs.getString(1))
        assertEquals(left, List("mi_fresh_13"), "同外观位只保留当前行")
        // 同 msgKey 不同 ord 不受波及。
        val other = item(
          "soc",
          "social:c1:13",
          1000L,
          "real:ord1",
          origin = "social",
          scope = "friend",
          ord = 1,
          itemId = "mi_fresh_13_ord1"
        )
        MediaIndexStore.writeOccurrence(conn, other, "image/png", 1L, Nil)
        assertEquals(MediaIndexStore.deleteSupersededAppearance(conn, fresh), 0, "不同 ord 的行不受影响")
      }
    }

  test("deleteSessionMedia removes items/locations/source and orphan assets; cleanupOrphans keeps referenced"):
    withRoot { root =>
      MediaIndexStore.ensureSchema(root)
      val shaA = MediaIndexStore.sha256Hex("A")
      val shaB = MediaIndexStore.sha256Hex("B")
      MediaIndexStore.withWriteTx(root) { conn =>
        MediaIndexStore.writeOccurrence(
          conn,
          item("sx", "m1", 1000L, shaA),
          "image/png",
          1L,
          List(("upload", "u/a.png"))
        )
        MediaIndexStore.writeOccurrence(
          conn,
          item("sy", "m1", 1000L, shaB),
          "image/png",
          1L,
          List(("upload", "u/b.png"))
        )
        MediaIndexStore.putSourceFp(conn, "session:sx", "fp-x")
        MediaIndexStore.putSourceFp(conn, "session:sy", "fp-y")
      }
      val deleted = MediaIndexStore.withWriteTx(root) { conn => MediaIndexStore.deleteSessionMedia(conn, "sx") }
      assertEquals(deleted, 1)
      MediaIndexStore.withRead(root) { conn =>
        assertEquals(
          MediaIndexStore.queryOne(conn, "SELECT COUNT(*) FROM media_items WHERE session_key='sx'")(_.getInt(1)).get,
          0
        )
        assertEquals(
          MediaIndexStore
            .queryOne(conn, "SELECT COUNT(*) FROM media_locations WHERE session_key='sx'")(_.getInt(1))
            .get,
          0
        )
        assertEquals(MediaIndexStore.getSourceFp(conn, "session:sx"), None)
        assertEquals(
          MediaIndexStore
            .queryOne(conn, "SELECT COUNT(*) FROM media_assets WHERE sha256=?", Seq(shaA))(_.getInt(1))
            .get,
          0
        )
        assertEquals(
          MediaIndexStore
            .queryOne(conn, "SELECT COUNT(*) FROM media_assets WHERE sha256=?", Seq(shaB))(_.getInt(1))
            .get,
          1
        )
      }
      // 手工塞一条孤儿 asset/location → cleanupOrphans 清掉，已引用 shaB 保留
      MediaIndexStore.withWriteTx(root) { conn =>
        MediaIndexStore.upsertAsset(conn, "orphan-sha", "image", "image/png", 1L)
        MediaIndexStore.upsertLocation(conn, "orphan-sha", "upload", "u/orphan.png", "sz")
        val cleaned = MediaIndexStore.cleanupOrphans(conn)
        assert(cleaned >= 2)
      }
      MediaIndexStore.withRead(root) { conn =>
        assertEquals(
          MediaIndexStore
            .queryOne(conn, "SELECT COUNT(*) FROM media_assets WHERE sha256='orphan-sha'")(_.getInt(1))
            .get,
          0
        )
        assertEquals(
          MediaIndexStore
            .queryOne(conn, "SELECT COUNT(*) FROM media_assets WHERE sha256=?", Seq(shaB))(_.getInt(1))
            .get,
          1
        )
      }
    }

  // ── 归档字节区间扫描 ──────────────────────────────────────────────────────

  private def b64(bytes: Array[Byte]): String = Base64.getEncoder.encodeToString(bytes)

  test("archive scanner: UTF-8/escaped JSON + multi-image offsets decode to identical bytes"):
    withRoot { root =>
      val img1 = pngBytes(11)
      val img2 = pngBytes(22) ++ Array.fill(300)(0x7a.toByte)
      val json =
        s"""[
           |  {"role":"user","timestamp":1700000000000,"content":[
           |    {"type":"text","text":"中文文本 \\"引号\\" \\n 换行"},
           |    {"type":"image","data":"${b64(img1)}","mediaType":"image/png"},
           |    {"type":"image","data":"${b64(img2)}","media_type":"image/jpeg"}
           |  ]},
           |  {"role":"assistant","timestamp":1700000001000,"content":"emoji 😀 and \\u4e2d text"}
           |]""".stripMargin
      val file = root / "archive.json"
      os.write.over(file, json.getBytes(StandardCharsets.UTF_8))
      val scanned = scala.collection.mutable.ListBuffer.empty[MediaArchiveScanner.MessageScan]
      val ok = MediaArchiveScanner.scan(file) { m => scanned += m }
      assert(ok)
      assertEquals(scanned.size, 2)
      val first = scanned.head
      assertEquals(first.text, "中文文本 \"引号\" \n 换行")
      assertEquals(first.images.size, 2)
      assertEquals(first.images(0).mediaType, "image/png")
      assertEquals(first.images(1).mediaType, "image/jpeg")
      // 偏移/长度切出的原始区间必须恰好等于 base64 字面量
      val allBytes = Files.readAllBytes(file.toNIO)
      def slice(ref: MediaArchiveScanner.ImageRef): String =
        new String(allBytes, ref.byteOffset.toInt, ref.byteLength.toInt, StandardCharsets.UTF_8)
      assertEquals(slice(first.images(0)), b64(img1))
      assertEquals(slice(first.images(1)), b64(img2))
      // 流式 sha256 + seek 解码字节一致
      val (sha1, len1) =
        MediaArchiveScanner.sha256OfRange(file.toNIO, first.images(0).byteOffset, first.images(0).byteLength).get
      assertEquals(len1, img1.length.toLong)
      assertEquals(sha1, MediaIndexStore.sha256Hex(img1))
      val back2 =
        MediaArchiveScanner.decodeRangeToBytes(file.toNIO, first.images(1).byteOffset, first.images(1).byteLength).get
      assert(java.util.Arrays.equals(back2, img2), "seek 解码字节必须与原图一致")
      // 损坏/越界区间 → None（available:false 的来源）
      assertEquals(MediaArchiveScanner.decodeRangeToBytes(file.toNIO, allBytes.length.toLong + 10L, 100L), None)
    }

  test("memory LRU caps at 64 MiB and evicts least-recently-used"):
    MediaByteCache.clearForTest()
    try
      val one = Array.fill[Byte](1024 * 1024)(1)
      (0 until 65).foreach(i => MediaByteCache.put(s"k-$i", one.clone()))
      assert(MediaByteCache.bytes <= MediaByteCache.MaxBytes, s"LRU bytes=${MediaByteCache.bytes}")
      assert(MediaByteCache.size <= 64, s"LRU size=${MediaByteCache.size}")
      assertEquals(MediaByteCache.get("k-0"), None, "最旧项被淘汰")
      assert(MediaByteCache.get("k-64").isDefined, "最新项保留")
      // 命中刷新访问序：访问 k-1 后再插一个应淘汰 k-2 而不是 k-1
      assert(MediaByteCache.get("k-1").isDefined)
      MediaByteCache.put("k-65", one.clone())
      assert(MediaByteCache.get("k-1").isDefined, "被访问过的项不应先于未访问项淘汰")
    finally MediaByteCache.clearForTest()

  // ── 会话索引 ─────────────────────────────────────────────────────────────

  test("indexSession on empty root yields no items and does not throw"):
    withRoot { root =>
      val st = MediaIndexEngine.indexSession(root, "no-such-session")
      assertEquals(st.items, 0)
      MediaIndexStore.withRead(root) { conn =>
        assertEquals(MediaIndexStore.queryOne(conn, "SELECT COUNT(*) FROM media_items")(_.getInt(1)).getOrElse(0), 0)
      }
    }

  test("indexSession indexes .ui.json attachments, main transcript images, archive offsets, uploads fallback"):
    withRoot { root =>
      val sid = "bot-index-1"
      val sessions = root / "sessions"
      os.makeDir.all(sessions / sid / "compaction")
      os.makeDir.all(root / "uploads" / sid)
      // .ui.json：用户上传图（真实文件在 uploads）+ 正文图
      val upBytes = pngBytes(31)
      val upFile = root / "uploads" / sid / "up.png"
      os.write.over(upFile, upBytes)
      val fbFile = root / "uploads" / sid / "fallback.png"
      os.write.over(fbFile, pngBytes(32))
      // 主转录：1 条用户图（base64）+ 1 条旧正文图（本地文件存在，不复制）
      val mainImg = pngBytes(33)
      val bodyImgFile = root / "outside-body.png"
      os.write.over(bodyImgFile, pngBytes(34))
      val mainJson = Json.arr(
        Json.obj(
          "role" -> "user".asJson,
          "content" -> Json.arr(
            Json.obj("type" -> "text".asJson, "text" -> "看这张".asJson),
            Json.obj("type" -> "image".asJson, "data" -> b64(mainImg).asJson, "mediaType" -> "image/png".asJson)
          ),
          "timestamp" -> 1700000000000L.asJson,
          "messageId" -> "m-main-1".asJson
        ),
        Json.obj(
          "role" -> "assistant".asJson,
          "content" -> s"旧正文图 ![old](${bodyImgFile.toString})".asJson,
          "timestamp" -> 1700000001000L.asJson,
          "messageId" -> "m-main-2".asJson
        )
      )
      os.write.over(sessions / s"$sid.json", mainJson.noSpaces)
      // .ui.json：用户附件（path 指向真实 uploads 文件）
      val uiJson = Json.arr(
        Json.obj(
          "type" -> "user".asJson,
          "text" -> "带附件".asJson,
          "attachments" -> Json.arr(
            Json.obj(
              "type" -> "image".asJson,
              "name" -> "up.png".asJson,
              "path" -> upFile.toString.asJson,
              "mime" -> "image/png".asJson
            )
          ),
          "timestamp" -> 1700000002000L.asJson
        )
      )
      os.write.over(sessions / s"$sid.ui.json", uiJson.noSpaces)
      // compaction 归档：1 图（base64），带中文正文
      val arcImg = pngBytes(35)
      val arcJson =
        s"""[{"role":"user","timestamp":1699999000000,"content":[
           |  {"type":"text","text":"归档中文"},
           |  {"type":"image","data":"${b64(arcImg)}","mediaType":"image/png"}
           |]}]""".stripMargin
      os.write.over(sessions / sid / "compaction" / "20261218-120000-before.json", arcJson)

      val st = MediaIndexEngine.indexSession(root, sid, force = true)
      assert(st.items > 0)
      MediaIndexStore.withRead(root) { conn =>
        // 1) 归档字节区间可解码回原图
        val rows = MediaIndexStore.queryAll(
          conn,
          "SELECT item_id, origin, sha256 FROM media_items WHERE session_key=? AND state='ready'",
          Seq(sid)
        ) { rs =>
          (rs.getString(1), rs.getString(2), rs.getString(3))
        }
        val shas = rows.map(_._3).toSet
        assert(shas.contains(MediaIndexStore.sha256Hex(mainImg)), "主转录 base64 图入索引")
        assert(shas.contains(MediaIndexStore.sha256Hex(arcImg)), "归档图入索引")
        assert(shas.contains(MediaIndexStore.sha256Hex(upBytes)), "上载附件入索引")
        assert(shas.contains(MediaIndexStore.sha256Hex(pngBytes(32))), "uploads 未被引用文件兜底入索引")
        // 旧正文图：路径型索引（在盘 ready），但**不复制**到 uploads
        assert(shas.contains(MediaIndexStore.sha256Hex(pngBytes(34))), s"旧正文图路径型索引; shas=$shas")
        val copied = root / "uploads" / sid / s"${MediaIndexStore.sha256Hex(pngBytes(34))}.png"
        assert(!os.exists(copied), "历史正文图不复制到 uploads")
        // 归档 location ref 带 byteOffset/byteLength，可读
        val arcRow = rows.find(_._3 == MediaIndexStore.sha256Hex(arcImg)).get
        val loc = MediaIndexStore.locationsFor(conn, arcRow._3).find(_.storage == "archive").get
        val j = io.circe.parser.parse(loc.ref).toOption.get.hcursor
        val off = j.downField("byteOffset").as[Long].toOption.get
        val len = j.downField("byteLength").as[Long].toOption.get
        val decoded = MediaArchiveScanner
          .decodeRangeToBytes(pathOf(root, j.downField("file").as[String].toOption.get).toNIO, off, len)
          .get
        assert(java.util.Arrays.equals(decoded, arcImg))
      }
      // 第二次索引：无变化时跳过（sessions=0）
      val st2 = MediaIndexEngine.indexSession(root, sid)
      assertEquals(st2.sessions, 0, "指纹未变跳过")

      // 追加新消息（ts > 水位）：正文新图复制到 uploads；外链仅登记 missing
      val newBodyFile = root / "new-body.png"
      os.write.over(newBodyFile, pngBytes(36))
      val append = Json.arr(
        Json.obj(
          "role" -> "assistant".asJson,
          "content" -> s"新正文 ![n](${newBodyFile.toString}) 外链 ![e](https://example.invalid/a.png)".asJson,
          "timestamp" -> 1700005555000L.asJson,
          "messageId" -> "m-new-1".asJson
        )
      )
      val oldArr = io.circe.parser.parse(os.read(sessions / s"$sid.json")).toOption.get.asArray.get
      os.write.over(sessions / s"$sid.json", Json.arr((oldArr ++ append.asArray.get)*).noSpaces)
      MediaIndexEngine.indexSession(root, sid)
      val newSha = MediaIndexStore.sha256Hex(pngBytes(36))
      assert(os.exists(root / "uploads" / sid / s"$newSha.png"), "新消息正文图复制到 uploads/<sid>/<sha>.<ext>")
      MediaIndexStore.withRead(root) { conn =>
        val extRow = MediaIndexStore.queryOne(
          conn,
          "SELECT origin, state, missing_reason FROM media_items WHERE session_key=? AND media_kind='image' AND name LIKE ?",
          Seq(sid, "a.png")
        ) { rs => (rs.getString(1), rs.getString(2), rs.getString(3)) }
        // 外链只登记 external（缺失/不可直接服务）且不计入 uploads
        assert(extRow.nonEmpty)
        val locExt = MediaIndexStore
          .queryOne(conn, "SELECT COUNT(*) FROM media_locations WHERE storage='external' AND session_key=?", Seq(sid))(
            _.getInt(1)
          )
          .get
        assert(locExt >= 1, "外链仅登记 external location")
      }
    }

  test("indexSession large archive shape: many images in one snapshot are indexed with exact offsets"):
    withRoot { root =>
      val sid = "temp-large-archive"
      val comp = root / "sessions" / sid / "compaction"
      os.makeDir.all(comp)
      val n = 24
      val blobs = (0 until n).map(i => pngBytes(100 + i) ++ Array.fill(2048)((i & 0xff).toByte))
      val msgs = blobs.zipWithIndex.map { case (bytes, i) =>
        Json.obj(
          "role" -> "user".asJson,
          "content" -> Json.arr(
            Json.obj("type" -> "image".asJson, "data" -> b64(bytes).asJson, "mediaType" -> "image/png".asJson)
          ),
          "timestamp" -> (1700000000000L + i * 1000L).asJson
        )
      }
      os.write.over(comp / "20261218-130000-before.json", Json.arr(msgs*).noSpaces)
      val st = MediaIndexEngine.indexSession(root, sid, force = true)
      assert(st.items >= n)
      MediaIndexStore.withRead(root) { conn =>
        val page = MediaIndexStore.listPage(conn, sid, "temp", None, 100)
        assertEquals(page.items.size, n)
        // 每条 archive location 都能解码回原图的 sha
        page.items.foreach { it =>
          val loc = MediaIndexStore.locationsFor(conn, it.sha256).find(_.storage == "archive").get
          val j = io.circe.parser.parse(loc.ref).toOption.get.hcursor
          val p = pathOf(root, j.downField("file").as[String].toOption.get)
          val off = j.downField("byteOffset").as[Long].toOption.get
          val len = j.downField("byteLength").as[Long].toOption.get
          val dec = MediaArchiveScanner.decodeRangeToBytes(p.toNIO, off, len).get
          assertEquals(MediaIndexStore.sha256Hex(dec), it.sha256)
        }
      }
    }
