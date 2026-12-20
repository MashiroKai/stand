package nebflow.gateway.session

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.SessionStore
import nebflow.shared.UiMessage

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.Arrays
import scala.jdk.CollectionConverters.*

/**
 * 批2（会话历史冷读）：`.ui.idx` 侧车随写同步维护、崩溃安全校验、无侧车尾向扫描
 * 与并发追加读取的定向回归。
 */
class UiHistoryColdReadBatch2Spec extends FunSuite:

  private def newStore(root: Path): SessionStore =
    val r = os.Path(root.toAbsolutePath.toString)
    SessionStore(r / "sessions", r / "tasks")

  private def sessionsDir(root: Path): Path =
    val d = root.resolve("sessions")
    Files.createDirectories(d)
    d

  private def withTempDir(fn: Path => Unit): Unit =
    val dir = Files.createTempDirectory("ui-coldread-b2-")
    try fn(dir)
    finally
      if Files.exists(dir) then
        val walk = Files.walk(dir)
        try walk.sorted(java.util.Comparator.reverseOrder()).iterator().asScala.foreach(Files.deleteIfExists)
        finally walk.close()

  private def writeRawUiFile(root: Path, sid: String, msgs: List[UiMessage]): Path =
    val p = sessionsDir(root).resolve(s"$sid.ui.json")
    Files.write(p, msgs.asJson.noSpaces.getBytes(StandardCharsets.UTF_8))
    p

  private def readHeader(p: Path): (Int, Int, Long, Long, Int, Long) =
    val raw = Files.readAllBytes(p)
    val bb = java.nio.ByteBuffer.wrap(raw)
    (bb.getInt(), bb.getInt(), bb.getLong(), bb.getLong(), bb.getInt(), bb.getLong())

  private def readUtf8(p: Path): String = new String(Files.readAllBytes(p), StandardCharsets.UTF_8)

  private val trickyMessages: List[UiMessage] =
    (0 until 40).toList.map { i =>
      val text =
        s"""msg-$i with "quotes" and 'single' and \\ backslash and [brackets] {braces} , comma ; 中文 ; line1\nline2 ; tab\tend"""
      if i % 4 == 1 then UiMessage.Ai(text, timestamp = 1700001000000L + i)
      else UiMessage.User(text, timestamp = 1700001000000L + i)
    }

  test("write path updates .ui.idx synchronously and keeps .ui.json bytes identical to asJson.noSpaces") {
    withTempDir { root =>
      val sid = "b2-write-sidecar"
      val store1 = newStore(root)
      store1.createSession("Write Sidecar").unsafeRunSync()
      val msgs = trickyMessages
      store1.appendUiMessages(sid, msgs).unsafeRunSync()
      store1.flushPendingUiWrites.unsafeRunSync()

      val uiPath = root.resolve("sessions").resolve(s"$sid.ui.json")
      val idxPath = root.resolve("sessions").resolve(s"$sid.ui.idx")
      assert(Files.exists(uiPath))
      assert(Files.exists(idxPath), ".ui.idx must exist synchronously after flush")
      assertEquals(readUtf8(uiPath), msgs.asJson.noSpaces, "streaming writer must stay byte-identical")
      val attrs = Files.readAttributes(uiPath, classOf[java.nio.file.attribute.BasicFileAttributes])
      val (magic, ver, fSize, fMtime, count, _) = readHeader(idxPath)
      assertEquals(magic, 0x4e464958)
      assertEquals(ver, 2)
      assertEquals(fSize, attrs.size())
      assertEquals(fMtime, attrs.lastModifiedTime().toMillis)
      assertEquals(count, msgs.size)

      // Fresh cold store reads through the sidecar and returns the exact tail page.
      val store2 = newStore(root)
      val (page, total, offset, hasMore) =
        store2.getHistoryPage(sid, limit = 10, beforeIndex = None).unsafeRunSync()
      assertEquals(total, msgs.size)
      assertEquals(offset, msgs.size - 10)
      assertEquals(hasMore, true)
      assertEquals(page, msgs.takeRight(10))

      // Next append+flush increments the sidecar in the same write (still valid header/size/mtime).
      val extra = List(UiMessage.User("appended-1", timestamp = 1700009999000L))
      store1.appendUiMessages(sid, extra).unsafeRunSync()
      store1.flushPendingUiWrites.unsafeRunSync()
      val attrs2 = Files.readAttributes(uiPath, classOf[java.nio.file.attribute.BasicFileAttributes])
      val (_, ver2, fSize2, fMtime2, count2, _) = readHeader(idxPath)
      assertEquals(ver2, 2)
      assertEquals(fSize2, attrs2.size())
      assertEquals(fMtime2, attrs2.lastModifiedTime().toMillis)
      assertEquals(count2, msgs.size + 1)
      assertEquals(readUtf8(uiPath), (msgs :+ extra.head).asJson.noSpaces)

      val store3 = newStore(root)
      val (page2, total2, offset2, _) =
        store3.getHistoryPage(sid, limit = 5, beforeIndex = None).unsafeRunSync()
      assertEquals(total2, msgs.size + 1)
      assertEquals(offset2, msgs.size + 1 - 5)
      assertEquals(page2.last, extra.head)
    }
  }

  test("legacy session without sidecar lazy-builds .ui.idx on first cold read and returns exact pages") {
    withTempDir { root =>
      val sid = "b2-legacy-noidx"
      val msgs = trickyMessages
      val uiPath = writeRawUiFile(root, sid, msgs)
      val idxPath = root.resolve("sessions").resolve(s"$sid.ui.idx")
      assert(!Files.exists(idxPath))

      val store = newStore(root)
      val (page, total, offset, hasMore) =
        store.getHistoryPage(sid, limit = 12, beforeIndex = None).unsafeRunSync()
      assertEquals(total, msgs.size)
      assertEquals(offset, msgs.size - 12)
      assertEquals(hasMore, true)
      assertEquals(page, msgs.takeRight(12))
      assert(Files.exists(idxPath), "first cold read must lazily build the sidecar")
      val attrs = Files.readAttributes(uiPath, classOf[java.nio.file.attribute.BasicFileAttributes])
      val (_, ver, fSize, fMtime, count, _) = readHeader(idxPath)
      assertEquals(ver, 2)
      assertEquals(fSize, attrs.size())
      assertEquals(fMtime, attrs.lastModifiedTime().toMillis)
      assertEquals(count, msgs.size)

      // Scroll-up page from a fresh store now uses the valid sidecar and matches the slice.
      val fresh = newStore(root)
      val (older, total2, off2, more2) =
        fresh.getHistoryPage(sid, limit = 7, beforeIndex = Some(offset)).unsafeRunSync()
      assertEquals(total2, msgs.size)
      assertEquals(off2, offset - 7)
      assert(more2)
      assertEquals(older, msgs.slice(offset - 7, offset))

      // And a byte-budgeted page through the same sidecar equals full-load slicing.
      val (capped, cappedTotal, cappedOff, _) =
        fresh.getHistoryPage(sid, limit = 12, beforeIndex = None, maxBytes = Some(2048)).unsafeRunSync()
      val allStore = newStore(root)
      val all = allStore.getUiMessages(sid, 0, 0).unsafeRunSync()._1
      val refSlice = all.takeRight(12)
      var bytes = 0
      var keepFrom = refSlice.size - 1
      var i = refSlice.size - 1
      var stop = false
      while i >= 0 && !stop do
        val sz = refSlice(i).asJson.noSpaces.getBytes(StandardCharsets.UTF_8).length
        if i == refSlice.size - 1 || bytes + sz <= 2048 then
          bytes += sz
          keepFrom = i
          i -= 1
        else stop = true
      assertEquals(cappedTotal, msgs.size)
      assertEquals(cappedOff, cappedTotal - 12 + keepFrom)
      assertEquals(capped, refSlice.drop(keepFrom))
    }
  }

  test("legacy session without sidecar lazy-builds .ui.idx on its first append+flush") {
    withTempDir { root =>
      val sid = "b2-legacy-first-append"
      val base = trickyMessages.take(10)
      val uiPath = writeRawUiFile(root, sid, base)
      val idxPath = root.resolve("sessions").resolve(s"$sid.ui.idx")
      assert(!Files.exists(idxPath))

      val writer = newStore(root)
      val extra = UiMessage.User("first-append-after-legacy", timestamp = 1700008888000L)
      writer.appendUiMessages(sid, List(extra)).unsafeRunSync()
      writer.flushPendingUiWrites.unsafeRunSync()

      assert(Files.exists(idxPath), "first append+flush must lazily build the sidecar")
      val attrs = Files.readAttributes(uiPath, classOf[java.nio.file.attribute.BasicFileAttributes])
      val (_, ver, fSize, fMtime, count, _) = readHeader(idxPath)
      assertEquals(ver, 2)
      assertEquals(fSize, attrs.size())
      assertEquals(fMtime, attrs.lastModifiedTime().toMillis)
      assertEquals(count, base.size + 1)
      assertEquals(readUtf8(uiPath), (base :+ extra).asJson.noSpaces)

      val fresh = newStore(root)
      val (page, total, offset, _) =
        fresh.getHistoryPage(sid, limit = 4, beforeIndex = None).unsafeRunSync()
      assertEquals(total, base.size + 1)
      assertEquals(offset, base.size + 1 - 4)
      assertEquals(page.last, extra)
    }
  }

  test("stale, corrupt, half-written and same-size/mtime-swapped sidecars are rejected; async heal restores") {
    withTempDir { root =>
      val sid = "b2-invalid-heal"
      val store1 = newStore(root)
      store1.createSession("Invalid Sidecar").unsafeRunSync()
      val msgsA = trickyMessages
      store1.appendUiMessages(sid, msgsA).unsafeRunSync()
      store1.flushPendingUiWrites.unsafeRunSync()
      val uiPath = root.resolve("sessions").resolve(s"$sid.ui.json")
      val idxPath = root.resolve("sessions").resolve(s"$sid.ui.idx")
      val attrsA = Files.readAttributes(uiPath, classOf[java.nio.file.attribute.BasicFileAttributes])

      // 1) Half-written sidecar (valid header size larger than actual bytes).
      val goodRaw = Files.readAllBytes(idxPath)
      Files.write(idxPath, Arrays.copyOf(goodRaw, goodRaw.length / 2))
      val sHalf = newStore(root)
      val (pHalf, tHalf, oHalf, _) =
        sHalf.getHistoryPage(sid, limit = 9, beforeIndex = None).unsafeRunSync()
      assertEquals(tHalf, msgsA.size)
      assertEquals(pHalf, msgsA.takeRight(9))
      assert(oHalf > 0)
      sHalf.awaitUiSidecarHealForTest(sid).unsafeRunSync()
      assert(Files.exists(idxPath) && Files.size(idxPath) == goodRaw.length.toLong, "async heal must rebuild idx")
      assertEquals(readHeader(idxPath)._2, 2)

      // 2) Garbage header.
      Files.write(idxPath, "CORRUPT-SIDECAR".getBytes(StandardCharsets.UTF_8))
      val sCorrupt = newStore(root)
      val (pCorrupt, tCorrupt, _, _) =
        sCorrupt.getHistoryPage(sid, limit = 11, beforeIndex = Some(20)).unsafeRunSync()
      assertEquals(tCorrupt, msgsA.size)
      assertEquals(pCorrupt, msgsA.slice(9, 20))
      sCorrupt.awaitUiSidecarHealForTest(sid).unsafeRunSync()
      assert(Files.size(idxPath) == goodRaw.length.toLong)

      // 3) Sidecar belongs to file A, but ui.json is replaced by same-length content B with
      //    the SAME mtime (worst-case size+mtime identity): v2 content hash must reject it.
      val msgsB = msgsA.map {
        case u: UiMessage.User => u.copy(text = u.text.replace("msg-", "MSG-"))
        case a: UiMessage.Ai => a.copy(text = a.text.replace("msg-", "MSG-"))
        case other => other
      }
      // Normalize length by replacing one char with same char count — above replace keeps length.
      val bytesB = msgsB.asJson.noSpaces.getBytes(StandardCharsets.UTF_8)
      assertEquals(bytesB.length.toLong, attrsA.size(), "fixture B must be exactly same byte length")
      Files.write(uiPath, bytesB)
      Files.setLastModifiedTime(uiPath, attrsA.lastModifiedTime())
      val attrsB = Files.readAttributes(uiPath, classOf[java.nio.file.attribute.BasicFileAttributes])
      assertEquals(attrsB.size(), attrsA.size())
      assertEquals(attrsB.lastModifiedTime().toMillis, attrsA.lastModifiedTime().toMillis())

      val sSwap = newStore(root)
      val (pSwap, tSwap, oSwap, _) =
        sSwap.getHistoryPage(sid, limit = 8, beforeIndex = None).unsafeRunSync()
      assertEquals(tSwap, msgsB.size)
      assertEquals(pSwap, msgsB.takeRight(8), "must return page B, never stale page A")
      assert(oSwap > 0)
      sSwap.awaitUiSidecarHealForTest(sid).unsafeRunSync()
      val headerAfter = readHeader(idxPath)
      assertEquals(headerAfter._3, attrsB.size())
      assertEquals(headerAfter._4, attrsB.lastModifiedTime().toMillis)
      // Healed index serves B correctly from a fresh cold store.
      val sAfter = newStore(root)
      val (pAfter, tAfter, _, _) =
        sAfter.getHistoryPage(sid, limit = 8, beforeIndex = None).unsafeRunSync()
      assertEquals(tAfter, msgsB.size)
      assertEquals(pAfter, msgsB.takeRight(8))
    }
  }

  test("tail-anchored scanner agrees with element order on whitespace/nested/escaped JSON and rejects malformed") {
    withTempDir { root =>
      val dir = sessionsDir(root)
      val store = newStore(root)
      def scan(raw: String): Option[(Array[Long], Array[Long], Int)] =
        val p = dir.resolve(s"scan-${System.nanoTime()}.json")
        val bytes = raw.getBytes(StandardCharsets.UTF_8)
        Files.write(p, bytes)
        val ch = java.nio.channels.FileChannel.open(p, java.nio.file.StandardOpenOption.READ)
        try store.scanJsonArrayAllRangesReverse(ch, bytes.length.toLong)
        finally ch.close()
      def slices(raw: String, res: (Array[Long], Array[Long], Int)): List[String] =
        val bytes = raw.getBytes(StandardCharsets.UTF_8)
        (0 until res._3).toList.map { i =>
          new String(bytes, res._1(i).toInt, (res._2(i) - res._1(i)).toInt, StandardCharsets.UTF_8)
        }

      assertEquals(scan("[]").map(_._3), Some(0))
      assertEquals(scan("  [ ] \n").map(_._3), Some(0))
      val nested = """  [ { "t": "a,b}][\"c", "n": { "x": [1, 2, {"y": "z"}] } } , {"t": "x}"}, {"t":"y"} ]  """
      val res = scan(nested).getOrElse(fail("nested scan must succeed"))
      assertEquals(res._3, 3)
      assertEquals(
        slices(nested, res),
        List(
          """{ "t": "a,b}][\"c", "n": { "x": [1, 2, {"y": "z"}] } }""",
          """{"t": "x}"}""",
          """{"t":"y"}"""
        )
      )
      // Escaped backslashes before a closing quote: quote is NOT escaped when backslash count is even.
      val escaped = """[{"t":"ends with backslash \\"},{"t":"中文 ✓"},"raw",null,12]"""
      val res2 = scan(escaped).getOrElse(fail("escaped scan must succeed"))
      assertEquals(res2._3, 5)
      assertEquals(
        slices(escaped, res2),
        List("""{"t":"ends with backslash \\"}""", """{"t":"中文 ✓"}""", "\"raw\"", "null", "12")
      )
      assert(scan("""{"not":"array"}""").isEmpty)
      assert(scan("""[{"a":1},""").isEmpty)
      assert(scan("""[{"a":1},""" + "]").isEmpty)
      assert(scan("""[{"a":1}]]""").isEmpty)
    }
  }

  test("concurrent append writer and cold readers never observe a torn or wrong page") {
    withTempDir { root =>
      val sid = "b2-concurrent"
      val writerStore = newStore(root)
      writerStore.load.unsafeRunSync()
      val base = (0 until 120).toList.map(i => UiMessage.User(s"m-$i", timestamp = 1700002000000L + i))
      writerStore.createSession("Concurrent Append").unsafeRunSync()
      writerStore.appendUiMessages(sid, base).unsafeRunSync()
      writerStore.flushPendingUiWrites.unsafeRunSync()

      val writes = 25
      val writer: IO[Unit] =
        (0 until writes).toList.traverse_ { k =>
          val msg = UiMessage.User(s"m-${base.size + k}", timestamp = 1700002000000L + base.size + k)
          writerStore.appendUiMessages(sid, List(msg)) *> writerStore.flushPendingUiWrites
        }
      val reader: IO[Unit] =
        (0 until 80).toList.traverse_ { n =>
          IO {
            val store = newStore(root)
            val (page, total, offset, hasMore) =
              store.getHistoryPage(sid, limit = 20, beforeIndex = None).unsafeRunSync()
            assert(total >= base.size && total <= base.size + writes, s"unexpected total $total")
            val expectedOffset = math.max(0, total - 20)
            assertEquals(offset, expectedOffset)
            assertEquals(hasMore, expectedOffset > 0)
            assertEquals(page.size, math.min(20, total))
            if page.nonEmpty then
              page.zipWithIndex.foreach { case (m, idx) =>
                val absIdx = offset + idx
                m match
                  case u: UiMessage.User =>
                    assertEquals(u.text, s"m-$absIdx", s"torn page at index $absIdx (n=$n, total=$total)")
                  case other => fail(s"unexpected message type $other")
              }
          }
        }
      (reader, writer).parTupled.unsafeRunSync()
    }
  }
