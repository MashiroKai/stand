package nebflow.gateway.session

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import io.circe.{Json, parser}
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.SessionStore
import nebflow.core.compact.HistoryArchiver
import nebflow.core.history.HistorySegments
import nebflow.core.tools.FileLockManager
import nebflow.gateway.*
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor, ProviderRegistry}
import nebflow.shared.*
import org.http4s.*
import org.http4s.server.Router
import org.typelevel.ci.CIString

import java.nio.file.Files

import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * 裁定 ⑥ / #5317 B2 验收：主窗口分段历史归档 + 全局序号透明分页。
 *
 * 覆盖：
 *  1. `HistorySegments.BatchWriter` 段切分（2,000 条 / 32 MB 软上限）；
 *  2. 裁前写顺序（段 → manifest → `.ui.json`）与归档内容原样；
 *  3. 崩溃恢复去重（manifest 已前移而 `.ui.json` 未重写 / manifest 丢失重建）；
 *  4. `lostBefore` 精确计数、上线前未知形态（null + lostBeforeUnknown）、lostCount；
 *  5. 跨段 / 跨窗口边界页、页字节裁剪、全量上翻不丢不重不乱序；
 *  6. `cursor_stale` 只在结构性变更（trimVersion）出现，头部裁移不失效游标；
 *  7. WS `getHistory` / REST `/sessions/{id}/history` 响应字段兼容（旧字段保留 + 新字段增量）；
 *  8. `locateUiMessageIndex` / `locateUiMessageIndexByMid` 命中归档段 / 活跃窗口 / 缺失；
 *  9. ≥4000 条合成会话副本 50 条/页从最新翻到 ordinal 0 的端到端读数。
 */
class SessionHistoryArchiveSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 300.seconds

  private def withTempStore[A](body: (SessionStore, os.Path, os.Path) => IO[A]): A =
    val tmp = Files.createTempDirectory("session-history-archive-spec")
    val sessionsDir = os.Path(tmp.resolve("sessions"))
    val tasksDir = os.Path(tmp.resolve("tasks"))
    try body(SessionStore(sessionsDir, tasksDir), sessionsDir, tasksDir).unsafeRunSync()
    finally
      if Files.exists(tmp) then
        Files.walk(tmp).sorted(java.util.Comparator.reverseOrder()).iterator().asScala.foreach(Files.deleteIfExists)

  private def freshStore(sessionsDir: os.Path, tasksDir: os.Path): SessionStore =
    val s = SessionStore(sessionsDir, tasksDir)
    s.load.unsafeRunSync()
    s

  private def um(i: Int): UiMessage = UiMessage.User(s"m-$i", timestamp = 1700000000000L + i * 10L)

  private def collectBackward(
    store: SessionStore,
    sid: String,
    pageSize: Int
  ): (List[UiMessage], List[(Int, Int, Int)], List[(Int, Int)]) =
    // returns (ascending messages, pages (offset, returned, total), crossBoundaryRanges)
    var before: Option[Int] = None
    var pagesRev = List.empty[(Int, Int, Int)]
    var chunksRev = List.empty[List[UiMessage]]
    var done = false
    while !done do
      val r = store.getHistoryPageWithMeta(sid, pageSize, before).unsafeRunSync()
      pagesRev = (r.offset, r.messages.size, r.total) :: pagesRev
      chunksRev = r.messages :: chunksRev
      if r.hasMore && r.offset > 0 && r.messages.nonEmpty then before = Some(r.offset)
      else done = true
    val pages = pagesRev.reverse
    val all = chunksRev.flatten
    (all, pages, List.empty)

  // ── 1. segment splitting ──────────────────────────────────────────────────

  test("BatchWriter splits segments at the 2,000-message and 32 MB soft caps"):
    val tmp = Files.createTempDirectory("history-seg-split")
    val sessionsDir = os.Path(tmp.resolve("sessions"))
    try
      val sid = "seg-split"
      val w = new HistorySegments.BatchWriter(sessionsDir, sid, HistorySegments.Manifest())
      (0 until 2001).foreach(i => w.add(um(i)))
      val head = UiMessage.User("next-window", timestamp = 1700000000000L + 2001L * 10L)
      val m = w.finish(Some(head))
      assertEquals(m.archivedCount, 2001)
      assertEquals(m.segments.map(_.count), List(2000, 1))
      assertEquals(m.segments.map(_.startOrdinal), List(0, 2000))
      assertEquals(m.windowBaseOrdinal, 2001)
      assert(m.segments.forall(_.bytes > 0L), "segment byte sizes recorded")
      assert(m.windowHeadKey.isDefined, "window head key recorded from kept head")
      assert(os.exists(HistorySegments.segFile(sessionsDir, sid, 0)))
      assert(os.exists(HistorySegments.segIdxFile(sessionsDir, sid, 0)))
      assert(os.exists(HistorySegments.segFile(sessionsDir, sid, 1)))
      assert(os.exists(HistorySegments.manifestFile(sessionsDir, sid)))
      // read across the segment boundary
      val slice = HistorySegments.readArchiveRange(sessionsDir, sid, m, 1995, 2001).toOption.get
      assertEquals(slice.map(_.asInstanceOf[UiMessage.User].text), (1995 until 2001).map(i => s"m-$i").toList)
      // manifest round-trips
      val read = HistorySegments.readManifest(sessionsDir, sid).get
      assertEquals(read.archivedCount, 2001)
      assertEquals(read.segments.size, 2)

      // 32 MB byte cap: 2 MB tool messages → 16 fit (<32 MiB), the 17th starts seg 1.
      val big = "x" * 2_000_000
      val w2 = new HistorySegments.BatchWriter(sessionsDir, "seg-big", HistorySegments.Manifest())
      (0 until 17).foreach(i => w2.add(UiMessage.Tool(s"tool-$i", "sum", big)))
      val m2 = w2.finish(None)
      assertEquals(m2.segments.map(_.count), List(16, 1), "32 MB soft cap seals the segment before the 17th row")
      assert(m2.segments.head.bytes <= HistorySegments.SegmentMaxBytes, "sealed segment stays within the byte cap")
      assertEquals(m2.archivedCount, 17)
    finally os.remove.all(os.Path(tmp))

  // ── 2. pre-trim ordering + content exact ──────────────────────────────────

  test("pre-trim archive: segments and manifest are durable before .ui.json is trimmed; pages cross cleanly"):
    withTempStore { (store, sessionsDir, tasksDir) =>
      val sid = freshStore(sessionsDir, tasksDir).createSession("pre-trim").unsafeRunSync().id
      val s = SessionStore(sessionsDir, tasksDir)
      for
        _ <- s.appendUiMessages(sid, (1 to 1600).map(um).toList)
        _ <- s.flushPendingUiWrites
        m0 <- IO.blocking(HistorySegments.readManifest(sessionsDir, sid).get)
        _ = assertEquals(m0.archivedCount, 0)
        _ = assert(m0.windowHeadKey.isDefined, "initial manifest written on first flush")
        _ <- s.appendUiMessages(sid, (1601 to 1700).map(um).toList)
        _ <- s.flushPendingUiWrites
        m1 <- IO.blocking(HistorySegments.readManifest(sessionsDir, sid).get)
        uiFirst <- IO.blocking {
          val f = sessionsDir / s"$sid.ui.json"
          val msgs = parser.decode[List[Json]](os.read(f)).toOption.getOrElse(Nil)
          msgs.size -> msgs.headOption.flatMap(_.hcursor.get[String]("text").toOption)
        }
        arch <- IO.blocking(HistorySegments.readArchiveRange(sessionsDir, sid, m1, 0, 100).toOption.get)
        pageLatest <- s.getHistoryPage(sid, limit = 50, beforeIndex = None)
        pageArchive <- s.getHistoryPage(sid, limit = 50, beforeIndex = Some(100))
        pageCross <- s.getHistoryPage(sid, limit = 40, beforeIndex = Some(120))
        meta <- s.getHistoryPageWithMeta(sid, 1, None)
      yield
        assertEquals(m1.archivedCount, 100)
        assertEquals(m1.windowBaseOrdinal, 100)
        assertEquals(m1.segments.map(_.count).sum, 100)
        assertEquals(uiFirst._1, 1600, "active .ui.json stays capped at MaxStoredUiMessages")
        assertEquals(uiFirst._2, Some("m-101"), "window starts at ordinal 100 → message 101")
        assertEquals(arch.map(_.asInstanceOf[UiMessage.User].text), (1 to 100).map(i => s"m-$i").toList)
        assertEquals(pageLatest._2, 1700)
        assertEquals(pageLatest._3, 1650)
        assertEquals(pageLatest._1.map(_.asInstanceOf[UiMessage.User].text).head, "m-1651")
        assertEquals(pageLatest._1.last.asInstanceOf[UiMessage.User].text, "m-1700")
        assertEquals(pageArchive._2, 1700)
        assertEquals(pageArchive._3, 50)
        assertEquals(
          pageArchive._1.map(_.asInstanceOf[UiMessage.User].text),
          (51 to 100).map(i => s"m-$i").toList
        )
        assertEquals(pageCross._3, 80)
        assertEquals(
          pageCross._1.map(_.asInstanceOf[UiMessage.User].text),
          (81 to 120).map(i => s"m-$i").toList,
          "page crossing archivedCount stitches archive tail + window head in order"
        )
        assertEquals(meta.archivedCount, 100)
        assertEquals(meta.lostBefore, Some(0))
        assertEquals(meta.lostBeforeUnknown, false)
        assertEquals(meta.windowBaseOrdinal, 100)
        assertEquals(meta.archiveDegraded, false)
      end for
    }

  // ── 3. crash recovery dedup ───────────────────────────────────────────────

  test("crash recovery deduplicates an already-archived window prefix (manifest advanced, .ui.json not rewritten)"):
    withTempStore { (store0, sessionsDir, tasksDir) =>
      val sid = freshStore(sessionsDir, tasksDir).createSession("crash-recover").unsafeRunSync().id
      val s = SessionStore(sessionsDir, tasksDir)
      val msgs = (1 to 1600).map(um).toList
      for
        _ <- s.appendUiMessages(sid, msgs)
        _ <- s.flushPendingUiWrites
        base <- IO.blocking(HistorySegments.readManifest(sessionsDir, sid).get)
        // Simulate crash after manifest update but before .ui.json rewrite:
        // archive rows 1..50 as dropped, leaving .ui.json still holding 1..1600.
        _ <- IO.blocking {
          HistorySegments.commitDropped(sessionsDir, sid, base, msgs.take(50), msgs.drop(50).headOption)
        }
        // Fresh store cold-reads the uncleaned window and reconciles.
        s2 = freshStore(sessionsDir, tasksDir)
        meta <- s2.getHistoryPageWithMeta(sid, 50, None)
        (win, winTotal) <- s2.getUiMessages(sid, 0, 5000)
        (all, pages, _) = collectBackward(s2, sid, 100)
        // Orphan/manifest-loss rebuild: delete manifest, keep segment; reconcile again.
        s3 = freshStore(sessionsDir, tasksDir)
        _ <- IO.blocking(os.remove(HistorySegments.manifestFile(sessionsDir, sid)))
        (all3, _, _) = collectBackward(s3, sid, 100)
        rebuilt <- IO.blocking(HistorySegments.readManifest(sessionsDir, sid).get)
      yield
        assertEquals(meta.total, 1600, "reconciled total has no duplicates")
        assertEquals(meta.archivedCount, 50)
        assertEquals(winTotal, 1550, "in-memory window drops the 50 already-archived rows")
        assertEquals(win.head.asInstanceOf[UiMessage.User].text, "m-51")
        assertEquals(all.size, 1600)
        assertEquals(all.map(_.asInstanceOf[UiMessage.User].text), (1 to 1600).map(i => s"m-$i").toList)
        assertEquals(all.distinct.size, 1600, "no duplicates after recovery")
        assertEquals(pages.size, 16)
        assertEquals(all3.size, 1600)
        assertEquals(all3.map(_.asInstanceOf[UiMessage.User].text), (1 to 1600).map(i => s"m-$i").toList)
        assertEquals(rebuilt.archivedCount, 50, "manifest rebuilt from existing segment files")
      end for
    }

  // ── 4. lostBefore accounting & unknown shape ──────────────────────────────

  test(
    "lostBefore is exact for new sessions, unknown (null + lostBeforeUnknown) for pre-B2 trimmed sessions, and honors lostCount"
  ):
    withTempStore { (store0, sessionsDir, tasksDir) =>
      val s = SessionStore(sessionsDir, tasksDir)
      val sidNew = s.createSession("new-exact").unsafeRunSync().id
      val legacy1600 = "legacy-full"
      val legacySmall = "legacy-small"
      val lost7 = "lost-seven"
      for
        _ <- s.appendUiMessages(sidNew, (1 to 1700).map(um).toList)
        _ <- s.flushPendingUiWrites
        newMeta <- s.getHistoryPageWithMeta(sidNew, 50, None)
        // legacy session written directly before B2: 1600 rows, no manifest
        _ <- IO.blocking {
          val dir = sessionsDir / s"$legacy1600.ui.json"
          os.write.over(dir, (1 to 1600).map(um).toList.asJson.noSpaces)
          os.write.over(sessionsDir / s"$legacySmall.ui.json", (1 to 100).map(um).toList.asJson.noSpaces)
        }
        legacyFull <- s.getHistoryPageWithMeta(legacy1600, 50, None)
        legacySmallMeta <- s.getHistoryPageWithMeta(legacySmall, 50, None)
        // Appending to a capped legacy session materializes a manifest preserving unknown
        _ <- s.appendUiMessages(legacy1600, List(um(1601)))
        _ <- s.flushPendingUiWrites
        legacyAfter <- s.getHistoryPageWithMeta(legacy1600, 50, None)
        legacyManifest <- IO.blocking(HistorySegments.readManifest(sessionsDir, legacy1600).get)
        // manifest with explicit lostCount (hard-protection loss accounting)
        _ <- IO.blocking {
          os.write.over(sessionsDir / s"$lost7.ui.json", (1 to 10).map(um).toList.asJson.noSpaces)
          HistorySegments.writeManifest(
            sessionsDir,
            lost7,
            HistorySegments.Manifest(lostCount = 7L, lostUnknown = false, windowBaseOrdinal = 0)
          )
        }
        lost7Meta <- s.getHistoryPageWithMeta(lost7, 50, None)
      yield
        assertEquals(newMeta.lostBefore, Some(0), "new session has exact 0 loss")
        assertEquals(newMeta.lostBeforeUnknown, false)
        assertEquals(legacyFull.lostBefore, None, "legacy capped window: exact count unknowable")
        assertEquals(legacyFull.lostBeforeUnknown, true)
        assertEquals(legacySmallMeta.lostBefore, Some(0), "legacy window below cap was never trimmed")
        assertEquals(legacySmallMeta.lostBeforeUnknown, false)
        assertEquals(legacyAfter.lostBeforeUnknown, true, "legacy unknown survives manifest materialization")
        assertEquals(legacyAfter.lostBefore, None)
        assertEquals(legacyManifest.lostUnknown, true)
        assertEquals(legacyAfter.archivedCount, 1)
        assertEquals(lost7Meta.lostBefore, Some(7))
        assertEquals(lost7Meta.lostBeforeUnknown, false)
        assertEquals(lost7Meta.total, 10)
      end for
    }

  // ── 5. cross-segment / boundary pages + byte trimming ─────────────────────

  test("pages cross segment and archive/window boundaries and reflect byte trimming"):
    withTempStore { (store0, sessionsDir, tasksDir) =>
      val s = SessionStore(sessionsDir, tasksDir)
      val sid = s.createSession("boundary").unsafeRunSync().id
      for
        _ <- s.appendUiMessages(sid, (1 to 1600).map(um).toList)
        _ <- s.flushPendingUiWrites
        _ <- s.appendUiMessages(sid, (1601 to 4200).map(um).toList)
        _ <- s.flushPendingUiWrites
        manifest <- IO.blocking(HistorySegments.readManifest(sessionsDir, sid).get)
        crossSeg <- s.getHistoryPageWithMeta(sid, 40, Some(2020)) // [1980,2020) spans seg0/seg1
        crossWin <- s.getHistoryPageWithMeta(sid, 40, Some(2620)) // [2580,2620) spans archive/window
        // byte cap: force sparse page near boundary
        byteCap <- s.getHistoryPageWithMeta(sid, 50, Some(110), Some(500))
        (all, _, _) = collectBackward(s, sid, 50)
      yield
        assertEquals(manifest.segments.map(_.count), List(2000, 600))
        assertEquals(manifest.segments.map(_.startOrdinal), List(0, 2000))
        assertEquals(manifest.archivedCount, 2600)
        assertEquals(manifest.windowBaseOrdinal, 2600)
        assertEquals(crossSeg.archivedCount, 2600)
        assertEquals(crossSeg.offset, 1980)
        assertEquals(
          crossSeg.messages.map(_.asInstanceOf[UiMessage.User].text),
          (1981 to 2020).map(i => s"m-$i").toList,
          "archive-only page spanning segment boundary keeps order"
        )
        assertEquals(crossWin.offset, 2580)
        assertEquals(
          crossWin.messages.map(_.asInstanceOf[UiMessage.User].text),
          (2581 to 2620).map(i => s"m-$i").toList,
          "archive tail + window head stitched in time order"
        )
        assert(byteCap.messages.size < 50, "byte cap trimmed the page")
        assert(
          byteCap.messages.forall(m => m.asInstanceOf[UiMessage.User].text.startsWith("m-")),
          "trimmed page contains decoded messages"
        )
        assertEquals(
          byteCap.messages.last.asInstanceOf[UiMessage.User].text,
          "m-110",
          "newest row of requested range is kept"
        )
        assert(byteCap.offset > 60, s"offset advances past dropped rows, got ${byteCap.offset}")
        assertEquals(byteCap.total, 4200)
        assert(byteCap.hasMore, "offset > 0 → hasMore stays true")
        assertEquals(all.size, 4200)
        assertEquals(all.map(_.asInstanceOf[UiMessage.User].text), (1 to 4200).map(i => s"m-$i").toList)
        assertEquals(all.distinct.size, 4200)
      end for
    }

  // ── 6. cursor_stale only on structural change ─────────────────────────────

  test("head trim keeps the older-page cursor valid; cursor_stale only on structural trimVersion bump"):
    withTempStore { (store0, sessionsDir, tasksDir) =>
      val s = SessionStore(sessionsDir, tasksDir)
      val sid = s.createSession("cursor").unsafeRunSync().id
      for
        _ <- s.appendUiMessages(sid, (1 to 1600).map(um).toList)
        _ <- s.flushPendingUiWrites
        init <- WsSessionChatHandlers.fetchHistoryPageFrame(
          s,
          sid,
          50,
          None,
          WsSessionChatHandlers.DefaultHistoryMaxBytes,
          None,
          Some("init")
        )
        initOffset = init.hcursor.get[Int]("offset").toOption.get
        tv = init.hcursor.get[Long]("trimVersion").toOption.get
        _ = assertEquals(initOffset, 1550)
        // rollover trim: append past cap + flush → archive advances, trimVersion unchanged
        _ <- s.appendUiMessages(sid, (1601 to 1620).map(um).toList)
        _ <- s.flushPendingUiWrites
        tvAfter <- s.uiHistoryVersions(sid).map(_._2)
        older <- WsSessionChatHandlers.fetchHistoryPageFrame(
          s,
          sid,
          50,
          Some(initOffset),
          WsSessionChatHandlers.DefaultHistoryMaxBytes,
          None,
          Some("older"),
          Some(tv)
        )
        // unchanged negotiation keeps new meta fields
        fp = older.hcursor.downField("pageFingerprint").focus.get
        unchanged <- WsSessionChatHandlers.fetchHistoryPageFrame(
          s,
          sid,
          50,
          Some(initOffset),
          WsSessionChatHandlers.DefaultHistoryMaxBytes,
          Some(fp),
          Some("unchanged"),
          Some(tvAfter)
        )
        // structural change: recall deletes last user row → bumpTrimVersion → cursor_stale
        sid2 = s.createSession("cursor-struct").unsafeRunSync().id
        _ <- s.appendUiMessages(sid2, List(UiMessage.User("u1"), UiMessage.User("u2")))
        _ <- s.flushPendingUiWrites
        tv2 <- s.uiHistoryVersions(sid2).map(_._2)
        _ <- s.deleteLastUserMessage(sid2)
        tv2After <- s.uiHistoryVersions(sid2).map(_._2)
        stale <- WsSessionChatHandlers.fetchHistoryPageFrame(
          s,
          sid2,
          50,
          Some(1),
          WsSessionChatHandlers.DefaultHistoryMaxBytes,
          None,
          Some("stale"),
          Some(tv2)
        )
      yield
        assertEquals(tvAfter, tv, "head trim must not bump trimVersion")
        assertEquals(older.hcursor.get[String]("type").toOption, Some("historyPage"))
        assertEquals(older.hcursor.get[String]("status").toOption, Some("ok"))
        assertEquals(older.hcursor.get[Int]("total").toOption, Some(1620))
        assertEquals(older.hcursor.get[Int]("offset").toOption, Some(1500))
        assertEquals(
          older.hcursor.downField("messages").as[List[Json]].toOption.get.head.hcursor.get[String]("text").toOption,
          Some("m-1501"),
          "global ordinals are stable across head trim"
        )
        assertEquals(unchanged.hcursor.get[Boolean]("unchanged").toOption, Some(true))
        assertEquals(unchanged.hcursor.get[Int]("archivedCount").toOption, Some(20))
        assertEquals(unchanged.hcursor.get[Boolean]("lostBeforeUnknown").toOption, Some(false))
        assert(tv2After > tv2, "recall bumps trimVersion")
        assertEquals(stale.hcursor.get[String]("type").toOption, Some("historyPageError"))
        assertEquals(stale.hcursor.get[String]("errorCode").toOption, Some("cursor_stale"))
      end for
    }

  // ── 7. WS + REST field compatibility ──────────────────────────────────────

  test("WS getHistory and REST /history keep old fields and add archive metadata (old clients ignore new fields)"):
    withTempStore { (store0, sessionsDir, tasksDir) =>
      val s = SessionStore(sessionsDir, tasksDir)
      val sid = s.createSession("protocol-fields").unsafeRunSync().id
      for
        _ <- s.appendUiMessages(sid, (1 to 1700).map(um).toList)
        _ <- s.flushPendingUiWrites
        ws <- WsSessionChatHandlers.fetchHistoryPageFrame(
          s,
          sid,
          50,
          None,
          WsSessionChatHandlers.DefaultHistoryMaxBytes,
          None,
          Some("ws-req")
        )
        _ =
          assertEquals(ws.hcursor.get[String]("type").toOption, Some("historyPage"))
          assertEquals(ws.hcursor.get[String]("status").toOption, Some("ok"))
          // old fields
          assertEquals(ws.hcursor.get[Int]("total").toOption, Some(1700))
          assertEquals(ws.hcursor.get[Int]("offset").toOption, Some(1650))
          assertEquals(ws.hcursor.get[Boolean]("hasMore").toOption, Some(true))
          assert(ws.hcursor.get[Long]("windowVersion").toOption.isDefined)
          assert(ws.hcursor.get[Long]("trimVersion").toOption.isDefined)
          assert(ws.hcursor.downField("pageFingerprint").focus.exists(!_.isNull))
          assertEquals(ws.hcursor.downField("messages").as[List[Json]].toOption.map(_.size), Some(50))
          // new fields
          assertEquals(ws.hcursor.get[Int]("archivedCount").toOption, Some(100))
          assertEquals(ws.hcursor.get[Int]("lostBefore").toOption, Some(0))
          assertEquals(ws.hcursor.get[Boolean]("lostBeforeUnknown").toOption, Some(false))
          assertEquals(ws.hcursor.get[Int]("windowBaseOrdinal").toOption, Some(100))
          assertEquals(ws.hcursor.get[Boolean]("archiveDegraded").toOption, Some(false))
        // legacy unknown shape over WS
        _ <- IO.blocking {
          os.write.over(sessionsDir / "legacy-ws.ui.json", (1 to 1600).map(um).toList.asJson.noSpaces)
        }
        wsLegacy <- WsSessionChatHandlers.fetchHistoryPageFrame(
          s,
          "legacy-ws",
          50,
          None,
          WsSessionChatHandlers.DefaultHistoryMaxBytes,
          None,
          Some("ws-legacy")
        )
        _ =
          assert(wsLegacy.hcursor.downField("lostBefore").focus.exists(_.isNull), "unknown loss count is JSON null")
          assertEquals(wsLegacy.hcursor.get[Boolean]("lostBeforeUnknown").toOption, Some(true))
        // REST route over the real HttpRoutes with a temp store
        restRoot = Files.createTempDirectory("session-archive-rest")
        restSessions = os.Path(restRoot.resolve("sessions"))
        restStore = SessionStore(restSessions, os.Path(restRoot.resolve("tasks")))
        restSid <- restStore.createSession("rest-fields").map(_.id)
        _ <- restStore.appendUiMessages(restSid, (1 to 1700).map(um).toList)
        _ <- restStore.flushPendingUiWrites
        app = restApp(restStore)
        resp1 <- app.run(restReq(s"/api/sessions/$restSid/history?latest=true&limit=50"))
        resp2 <- app.run(restReq(s"/api/sessions/$restSid/history?offset=50&limit=100"))
        body1 <- resp1.bodyText.compile.string
        body2 <- resp2.bodyText.compile.string
        j1 = parser.parse(body1).toOption.getOrElse(Json.Null)
        j2 = parser.parse(body2).toOption.getOrElse(Json.Null)
        _ <- IO {
          assertEquals(resp1.status, Status.Ok)
          assertEquals(j1.hcursor.get[Int]("total").toOption, Some(1700))
          assertEquals(j1.hcursor.get[Int]("offset").toOption, Some(1650))
          assertEquals(j1.hcursor.get[Boolean]("latestApplied").toOption, Some(true))
          assert(j1.hcursor.get[Boolean]("hasMore").toOption.isDefined)
          assert(j1.hcursor.get[Boolean]("truncated").toOption.isDefined)
          assert(j1.hcursor.get[Int]("byteCap").toOption.isDefined)
          assertEquals(j1.hcursor.get[Int]("archivedCount").toOption, Some(100))
          assertEquals(j1.hcursor.get[Int]("lostBefore").toOption, Some(0))
          assertEquals(j1.hcursor.get[Boolean]("lostBeforeUnknown").toOption, Some(false))
          assertEquals(j1.hcursor.get[Int]("windowBaseOrdinal").toOption, Some(100))
          assertEquals(j1.hcursor.get[Boolean]("archiveDegraded").toOption, Some(false))
          assertEquals(resp2.status, Status.Ok)
          assertEquals(j2.hcursor.get[Int]("total").toOption, Some(1700))
          assertEquals(j2.hcursor.get[Int]("offset").toOption, Some(50))
          assertEquals(j2.hcursor.get[Boolean]("hasMore").toOption, Some(true))
          assertEquals(j2.hcursor.get[Int]("archivedCount").toOption, Some(100))
          val msgs2 = j2.hcursor.downField("messages").as[List[Json]].toOption.getOrElse(Nil)
          assertEquals(msgs2.size, 100)
          assertEquals(
            msgs2.head.hcursor.get[String]("text").toOption,
            Some("m-51"),
            "REST offset is a global ordinal crossing the archive/window boundary"
          )
        }
        _ <- IO.blocking {
          if Files.exists(restRoot) then
            Files
              .walk(restRoot)
              .sorted(java.util.Comparator.reverseOrder())
              .iterator()
              .asScala
              .foreach(Files.deleteIfExists)
        }
      yield ()
      end for
    }

  // ── 8. locate* across archive / window / missing ──────────────────────────

  test(
    "locateUiMessageIndex and locateUiMessageIndexByMid resolve archive, active window, and missing in global ordinals"
  ):
    withTempStore { (store0, sessionsDir, tasksDir) =>
      val s = SessionStore(sessionsDir, tasksDir)
      val sid = s.createSession("locate-archive").unsafeRunSync().id
      val msgs: List[UiMessage] = (0 until 1700).toList.map { i =>
        if i % 2 == 0 then UiMessage.User(s"prompt-$i-needle-${i * 7}", timestamp = 1700000100000L + i * 100L)
        else UiMessage.Ai(s"reply-$i-body-${i * 11}", timestamp = 1700000100000L + i * 100L)
      }
      for
        _ <- s.appendUiMessages(sid, msgs.take(1600))
        _ <- s.flushPendingUiWrites
        _ <- s.appendUiMessages(sid, msgs.drop(1600))
        _ <- s.flushPendingUiWrites
        meta <- s.getHistoryPageWithMeta(sid, 1, None)
        // archived ordinal 42 (inside segment 0)
        archText <- s.locateUiMessageIndex(
          sid,
          Some(1700000100000L + 42 * 100L),
          Some("user"),
          Some("prompt-42-needle")
        )
        archMidInput = nebflow.shared.ChatMessageIdentity.midOf(msgs(42)).get
        archMid <- s.locateUiMessageIndexByMid(sid, archMidInput)
        // active window ordinal 1201 (odd → Ai; window starts at global 100)
        winText <- s.locateUiMessageIndex(
          sid,
          Some(1700000100000L + 1201 * 100L),
          Some("assistant"),
          Some("reply-1201-body")
        )
        winMidInput = nebflow.shared.ChatMessageIdentity.midOf(msgs(1201)).get
        winMid <- s.locateUiMessageIndexByMid(sid, winMidInput)
        // missing both legs
        missingText <- s.locateUiMessageIndex(sid, None, None, Some("nonexistent-needle-xyz"))
        missingMid <- s.locateUiMessageIndexByMid(sid, "1700000000000:user:deadbeefdeadbeef")
      yield
        assertEquals(meta.archivedCount, 100)
        assertEquals(archText, Some((42, 1700)), "archived message resolves to its global ordinal")
        assert(archMid.exists { case (idx, total, canonical) => idx == 42 && total == 1700 && canonical.nonEmpty })
        assertEquals(winText, Some((1201, 1700)), "window message keeps global ordinal (archivedCount + local)")
        assert(winMid.exists { case (idx, total, canonical) => idx == 1201 && total == 1700 && canonical.nonEmpty })
        assertEquals(missingText, None)
        assertEquals(missingMid, None)
      end for
    }

  // ── 9. end-to-end ≥4000 messages, 50/page down to ordinal 0 ───────────────

  test("E2E: >=4000-message session page-walks from latest to ordinal 0 without loss, duplicates, or reordering"):
    // 证据跑覆盖口：JVM 系统属性显式注入（默认不设 = 一次性临时目录，密闭）。
    // 曾用环境变量，按 test-hermetic 纪律改为属性（无外部调用方依赖旧变量名，全库仅此处引用）。
    val e2eDirOpt = sys.props.get("session.archive.e2e.dir").map(os.Path(_))
    val evidenceDirOpt = sys.props.get("session.archive.evidence.dir").map(os.Path(_))
    val base = e2eDirOpt.getOrElse(os.Path(Files.createTempDirectory("session-archive-e2e")))
    val sessionsDir = base / "sessions"
    val tasksDir = base / "tasks"
    os.makeDir.all(sessionsDir)
    os.makeDir.all(tasksDir)
    // clean previous run fixture
    sessionsDir.toIO.listFiles().foreach(f => os.remove.all(os.Path(f.toPath)))
    val s = SessionStore(sessionsDir, tasksDir)
    val total = 4200
    val sid = s.createSession("e2e-4200").unsafeRunSync().id
    val fixture = (1 to total).map(um).toList
    val io = for
      _ <- s.appendUiMessages(sid, fixture.take(1600))
      _ <- s.flushPendingUiWrites
      // one big overflow transaction → 2 segments (2000 + 600), window 1600
      _ <- s.appendUiMessages(sid, fixture.drop(1600))
      _ <- s.flushPendingUiWrites
      manifest <- IO.blocking(HistorySegments.readManifest(sessionsDir, sid).get)
      _ = assertEquals(manifest.archivedCount, 2600)
      _ = assertEquals(manifest.segments.map(_.count), List(2000, 600))
      // Walk with a fresh cold store to measure realistic cold reads too.
      cold = freshStore(sessionsDir, tasksDir)
      t0 <- IO(System.nanoTime())
      (all, pages, _) = collectBackward(cold, sid, 50)
      elapsedMs = (System.nanoTime() - t0) / 1000000L
      // Explicit cross-boundary pages (archive/window 2600, segment boundary 2000)
      crossWin <- cold.getHistoryPageWithMeta(sid, 50, Some(2620))
      crossSeg <- cold.getHistoryPageWithMeta(sid, 50, Some(2020))
      _ = assertEquals(
        crossWin.messages.map(_.asInstanceOf[UiMessage.User].text),
        (2571 to 2620).map(i => s"m-$i").toList
      )
      _ = assertEquals(
        crossSeg.messages.map(_.asInstanceOf[UiMessage.User].text),
        (1971 to 2020).map(i => s"m-$i").toList
      )
      _ =
        assertEquals(all.size, total, "walk collected every message exactly once")
        assertEquals(all.map(_.asInstanceOf[UiMessage.User].text), (1 to total).map(i => s"m-$i").toList)
        assertEquals(all.distinct.size, total)
        assertEquals(pages.size, 84, "4200 / 50 = 84 pages")
        assert(pages.head._1 == 4150 && pages.head._2 == 50)
        assert(pages.last._1 == 0 && pages.last._2 == 50)
      readout =
        s"E2E_ARCHIVE_READOUT total=$total pages=${pages.size} pageSize=50 " +
          s"archivedCount=${manifest.archivedCount} segments=${manifest.segments.map(_.count).mkString("+")} " +
          s"crossBoundaryExplicitPages=2 (archive/window offset=2580, segment offset=1980) " +
          s"elapsedMs=$elapsedMs coldStart=true"
      _ <- IO(println(readout))
      _ <- IO {
        evidenceDirOpt.foreach { dir =>
          os.makeDir.all(dir)
          os.write.over(dir / "e2e-readout.txt", readout + "\n")
        }
        e2eDirOpt.foreach { _ =>
          os.write.over(base / "fixture-note.txt", s"sessionId=$sid total=$total fixture=1..$total\n" + readout + "\n")
        }
      }
    yield ()
    io.unsafeRunSync()

  // ── REST test harness (temp store, no production data root touched) ────────

  private val TestToken = "history-archive-spec-token"

  private val NullBackend =
    null.asInstanceOf[sttp.client4.StreamBackend[IO, sttp.capabilities.fs2.Fs2Streams[IO]]]

  private def restApp(store: SessionStore): HttpApp[IO] =
    val tmpDir = os.temp.dir(prefix = "archive-rest-harness-")
    val res =
      SharedResources(
        llm = null,
        dispatcher = null,
        sessionStore = store,
        projectRoot = os.pwd,
        thinkingConfigRef = cats.effect.Ref.unsafe[IO, ThinkingConfig](ThinkingConfig()),
        rateLimiter = null,
        fileChangeTracker = null,
        contextWindow = 100_000,
        agentLibrary = null,
        taskStore = nebflow.core.task.FileTaskStore,
        historyArchiver = HistoryArchiver.fileSystem(tmpDir / "archives"),
        fileLockManager = FileLockManager.create.unsafeRunSync(),
        sessionModelOverrides = cats.effect.Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
        providerRegistry = new ProviderRegistry(
          cats.effect.Ref
            .unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
          NullBackend
        ),
        healthMonitor = ProviderHealthMonitor(null),
        actorSystem = null,
        voiceMutedRef = cats.effect.Ref.unsafe[IO, Boolean](false),
        friendService = None
      )
    val routes = new RestApiRoutes(
      tokenRef = cats.effect.Ref.unsafe[IO, String](TestToken),
      configRef = cats.effect.Ref.unsafe[IO, NebflowServiceConfig](
        NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
      ),
      sharedResources = res,
      sessionStore = store,
      wsRoutes = null
    )
    Router("/api" -> routes.routes).orNotFound

  private def restReq(path: String): Request[IO] =
    Request[IO](Method.GET, Uri.unsafeFromString(path))
      .putHeaders(Header.Raw(CIString("Authorization"), s"Bearer $TestToken"))

end SessionHistoryArchiveSpec
