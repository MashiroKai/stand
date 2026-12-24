package nebflow.core

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.shared.{FileChangesProjection, UiMessage}

import java.nio.charset.StandardCharsets

/**
 * 台账 #5496：重 `fileChanges` 落盘即外置（旁路 `sessions/<sid>.fc/<key>.json`）。
 * Covers: offload round-trip, deterministic idempotency, crash-after-sidecar,
 * legacy-row migration on next write, startup shrink migration + no-op,
 * fork copies sidecars, delete removes sidecars.
 */
class FileChangesOffloadSpec extends CatsEffectSuite:

  private val Marker = "UNIQUE-DIFF-MARKER-5496"

  private def heavyPayload(
    nodeId: String = "delegate-stand-abc12345",
    generatedAt: Long = 1797607707300L,
    diffSize: Int = 64 * 1024
  ): Json =
    Json.obj(
      "aggregate" -> Json.obj(
        "added" -> 12.asJson,
        "removed" -> 3.asJson,
        "partial" -> false.asJson,
        "partialReasons" -> Json.arr()
      ),
      "nodeId" -> nodeId.asJson,
      "generatedAt" -> generatedAt.asJson,
      "root" -> "D:\\stand\\stand".asJson,
      "files" -> Json.arr(
        Json.obj(
          "path" -> "src/Main.scala".asJson,
          "changeType" -> "modified".asJson,
          "added" -> 2.asJson,
          "removed" -> 1.asJson,
          "source" -> "git".asJson,
          "diffText" -> (s"diff --git a/src/Main.scala\n@@ -1,2 +1,2 @@\n-$Marker\n+changed\n" + ("x" * diffSize)).asJson
        ),
        Json.obj(
          "path" -> "README.md".asJson,
          "changeType" -> "added".asJson,
          "added" -> 5.asJson,
          "removed" -> 0.asJson,
          "source" -> "git".asJson,
          "diffText" -> "@@ -0,0 +1,5 @@\n+hello".asJson
        )
      )
    )

  private def receiptRow(payload: Json, ts: Long = 300L): UiMessage.User =
    UiMessage.User(
      "DELEGATE · stand · COMPLETED",
      injected = true,
      timestamp = ts,
      source = Some("delegate"),
      eventType = Some("completed"),
      fileChanges = Some(payload)
    )

  private def withStore(test: (os.Path, SessionStore) => IO[Unit]): Unit =
    val tmp = java.nio.file.Files.createTempDirectory("nebflow-fc-offload")
    val sessionsDir = os.Path(tmp.resolve("sessions"))
    val tasksDir = os.Path(tmp.resolve("tasks"))
    os.makeDir.all(sessionsDir)
    try test(sessionsDir, SessionStore(sessionsDir, tasksDir)).unsafeRunSync()
    finally os.remove.all(os.Path(tmp))

  private def decodeRow(raw: String): UiMessage.User =
    io.circe.parser
      .parse(raw)
      .toOption
      .get
      .asArray
      .get
      .head
      .as[UiMessage]
      .toOption
      .get
      .asInstanceOf[UiMessage.User]

  test("append offloads heavy fileChanges to sidecar; disk row is lightweight + fcRef; on-demand returns full"):
    withStore { (sessionsDir, store) =>
      val sid = "fc-offload-roundtrip"
      // 2026-12-24 对齐写盘 sanitize（recovered-session-open-perf 批）：diffText 超
      // 50K 帽会在落盘前被截断——本测试钉的是 offload roundtrip（sidecar 字节不差、
      // 按需读回全量），造数压在帽下（30K）避开截断路径，钉意不变。
      val full = heavyPayload(diffSize = 30_000)
      val row = receiptRow(full)
      val sidecarDir = FileChangesOffload.sidecarDir(sessionsDir, sid)
      for
        _ <- store.createSession("rt")
        _ <- store.appendUiMessages(sid, List(row))
        _ <- store.flushPendingUiWrites
        raw <- IO(os.read(sessionsDir / s"$sid.ui.json"))
        sidecars <- IO(os.list(sidecarDir).map(_.last).sorted.toList)
        (page, total, _, _) <- store.getHistoryPage(sid, 10, None)
        found <- store.findFileChanges(sid, Some("delegate-stand-abc12345"), Some(1797607707300L), Some(300L))
      yield
        assert(!raw.contains(Marker), "heavy diffText must not remain inline in .ui.json")
        assert(raw.contains("\"fcRef\""), "offloaded row must carry fcRef")
        assert(raw.contains("\"diffOmitted\":true"), "lightweight summary keeps projection shape")
        val stored = decodeRow(raw)
        assertEquals(stored.fileChanges, Some(FileChangesProjection.toLightweightSummary(full)))
        val ref = stored.fcRef.get
        val key = FileChangesOffload.refKey(ref).get
        assertEquals(sidecars, List(s"$key.json"))
        assertEquals(ref.hcursor.get[Int]("files").toOption, Some(2))
        assertEquals(
          ref.hcursor.get[Int]("bytes").toOption,
          Some(full.noSpaces.getBytes(StandardCharsets.UTF_8).length)
        )
        assertEquals(
          io.circe.parser.parse(os.read(FileChangesOffload.sidecarFile(sessionsDir, sid, key))).toOption,
          Some(full)
        )
        assertEquals(found, Some(full))
        assertEquals(total, 1)
        assertEquals(page.head.asInstanceOf[UiMessage.User].fcRef, Some(ref))
    }

  test("offload key is deterministic and repeated normalize does not rewrite the sidecar"):
    withStore { (sessionsDir, store) =>
      val sid = "fc-idempotent"
      val full = heavyPayload()
      val row = receiptRow(full)
      val key = FileChangesOffload.keyOf(full.noSpaces)
      val sidecar = FileChangesOffload.sidecarFile(sessionsDir, sid, key)
      for
        first <- FileChangesOffload.normalize(sessionsDir, sid, List(row))
        existsFirst <- IO(os.exists(sidecar))
        mtime1 <- IO(os.mtime(sidecar))
        second <- FileChangesOffload.normalize(sessionsDir, sid, first._1)
        mtime2 <- IO(os.mtime(sidecar))
        other <- FileChangesOffload.normalize(sessionsDir, "other-sid", List(row))
        otherSidecar = FileChangesOffload.sidecarFile(sessionsDir, "other-sid", key)
        otherExists <- IO(os.exists(otherSidecar))
      yield
        assert(first._2, "first pass offloads")
        assert(existsFirst)
        assert(!second._2, "second pass is a no-op")
        assertEquals(mtime2, mtime1, "existing sidecar is reused, not rewritten")
        val ref1 = first._1.head.asInstanceOf[UiMessage.User].fcRef.get
        val ref2 = second._1.head.asInstanceOf[UiMessage.User].fcRef.get
        val refOther = other._1.head.asInstanceOf[UiMessage.User].fcRef.get
        assertEquals(FileChangesOffload.refKey(ref1), Some(key))
        assertEquals(ref2, ref1)
        assertEquals(FileChangesOffload.refKey(refOther), Some(key), "key is content-addressed, session-independent")
        assert(otherExists)
    }

  test("crash after sidecar durable before main rewrite recovers on next write (no data loss)"):
    withStore { (sessionsDir, store) =>
      val sid = "fc-crash"
      val full = heavyPayload()
      val row = receiptRow(full)
      val ui = sessionsDir / s"$sid.ui.json"
      os.write.over(ui, List[UiMessage](row).asJson.noSpaces)
      val before = os.read(ui)
      val key = FileChangesOffload.keyOf(full.noSpaces)
      val sidecar = FileChangesOffload.sidecarFile(sessionsDir, sid, key)
      for
        _ <- FileChangesOffload.normalize(sessionsDir, sid, List(row))
        mtime1 <- IO(os.mtime(sidecar))
        afterCrash <- IO(os.read(ui))
        _ <- IO(assertEquals(afterCrash, before, "main file untouched after simulated crash"))
        _ <- store.appendUiMessages(sid, List(UiMessage.Ai("next", timestamp = 400L)))
        _ <- store.flushPendingUiWrites
        after <- IO(os.read(ui))
        mtime2 <- IO(os.mtime(sidecar))
        found <- store.findFileChanges(sid, Some("delegate-stand-abc12345"), None, Some(300L))
      yield
        assert(!after.contains(Marker))
        assert(after.contains("\"fcRef\""))
        assertEquals(mtime2, mtime1, "existing sidecar reused, not rewritten")
        assertEquals(found, Some(full))
    }

  test("legacy inline row stays readable and is externalized on the next persist"):
    withStore { (sessionsDir, store) =>
      val sid = "fc-legacy"
      val full = heavyPayload()
      val row = receiptRow(full)
      val ui = sessionsDir / s"$sid.ui.json"
      os.write.over(ui, List[UiMessage](row).asJson.noSpaces)
      val before = os.read(ui)
      for
        (loaded, total) <- store.getUiMessages(sid, 0, 10)
        foundBefore <- store.findFileChanges(sid, Some("delegate-stand-abc12345"), None, Some(300L))
        mainAfterRead <- IO(os.read(ui))
        _ <- store.appendUiMessages(sid, List(UiMessage.Ai("after", timestamp = 500L)))
        _ <- store.flushPendingUiWrites
        after <- IO(os.read(ui))
        foundAfter <- store.findFileChanges(sid, Some("delegate-stand-abc12345"), None, Some(300L))
      yield
        assertEquals(total, 1)
        assert(loaded.head.asInstanceOf[UiMessage.User].fcRef.isDefined, "load normalizes cache to storage form")
        assertEquals(foundBefore, Some(full))
        assertEquals(mainAfterRead, before, "read alone must not rewrite the main file")
        assert(!after.contains(Marker), "next persist externalizes inline heavy fields")
        assert(after.contains("\"fcRef\""))
        assertEquals(foundAfter, Some(full))
    }

  test("startup shrink externalizes legacy heavy fields and is a byte/mtime no-op on the second pass"):
    withStore { (sessionsDir, store) =>
      val sid = "fc-shrink"
      // 2026-12-24 对齐写盘 sanitize（recovered-session-open-perf 批）：diffText 超
      // 50K 帽在落盘前被截断——600K 旧造数会把 sidecar 也截成 50K，破坏 byte-identical
      // 与全量读回钉；造数压帽下（30K），filler(600K) 仍保文件超 512K 触发两遍 shrink。
      val full = heavyPayload(diffSize = 30_000)
      val row = receiptRow(full)
      val filler = UiMessage.Ai("f" * 600_000, timestamp = 2L)
      val ui = sessionsDir / s"$sid.ui.json"
      os.write.over(ui, List[UiMessage](row, filler).asJson.noSpaces)
      val beforeSize = os.size(ui)
      assert(beforeSize > 512L * 1024L)
      for
        _ <- store.shrinkOversizedUiFilesForTest
        firstSize <- IO(os.size(ui))
        firstBytes <- IO(os.read(ui))
        firstMtime <- IO(os.mtime(ui))
        _ <- IO {
          assert(firstSize < beforeSize, "shrink rewrote the oversized file")
          assert(!firstBytes.contains(Marker), "inline heavy diff externalized")
          assert(firstBytes.contains("\"fcRef\""))
          assert(firstSize > 512L * 1024L, "filler keeps the file oversized so the second pass scans it")
        }
        _ <- store.shrinkOversizedUiFilesForTest
        secondBytes <- IO(os.read(ui))
        secondMtime <- IO(os.mtime(ui))
        found <- store.findFileChanges(sid, Some("delegate-stand-abc12345"), None, Some(300L))
      yield
        assertEquals(secondBytes, firstBytes, "second shrink pass must be byte-identical")
        assertEquals(secondMtime, firstMtime, "second shrink pass must not rewrite the file")
        assertEquals(found, Some(full))
    }

  test("warm-cache shrink is a no-op when nothing is trimmed, sanitized or offloaded"):
    withStore { (sessionsDir, store) =>
      val sid = "warm-noop"
      val ui = sessionsDir / s"$sid.ui.json"
      os.write.over(ui, List[UiMessage](UiMessage.Ai("z" * 600_000, timestamp = 1L)).asJson.noSpaces)
      for
        _ <- store.getUiMessages(sid, 0, 10) // populate warm cache
        beforeBytes <- IO(os.read(ui))
        beforeMtime <- IO(os.mtime(ui))
        _ <- store.shrinkOversizedUiFilesForTest
        afterBytes <- IO(os.read(ui))
        afterMtime <- IO(os.mtime(ui))
      yield
        assertEquals(afterBytes, beforeBytes)
        assertEquals(afterMtime, beforeMtime)
    }

  test("fork copies referenced sidecars and deleteSession removes only the deleted session's sidecars"):
    withStore { (sessionsDir, store) =>
      // 2026-12-24 对齐写盘 sanitize：造数压 diffText 帽下（30K），sidecar 保 full 原文
      val full = heavyPayload(diffSize = 30_000)
      val row = receiptRow(full)
      for
        meta <- store.createSession("source")
        _ <- store.appendUiMessages(meta.id, List(row))
        _ <- store.flushPendingUiWrites
        fork <- store.forkSession(meta.id, "forked")
        srcDir = FileChangesOffload.sidecarDir(sessionsDir, meta.id)
        forkDir = FileChangesOffload.sidecarDir(sessionsDir, fork.id)
        srcKeys <- IO(os.list(srcDir).map(_.last).sorted.toList)
        forkKeys <- IO(os.list(forkDir).map(_.last).sorted.toList)
        foundFork <- store.findFileChanges(fork.id, Some("delegate-stand-abc12345"), Some(1797607707300L), Some(300L))
        _ <- store.deleteSession(meta.id)
        srcExists <- IO(os.exists(srcDir))
        forkStill <- store.findFileChanges(fork.id, Some("delegate-stand-abc12345"), Some(1797607707300L), Some(300L))
      yield
        assert(srcKeys.nonEmpty)
        assertEquals(forkKeys, srcKeys, "fork copies every referenced sidecar")
        assertEquals(foundFork, Some(full))
        assert(!srcExists, "deleteSession must remove <sid>.fc/")
        assertEquals(forkStill, Some(full))
    }

  test("SessionRetentionPolicy recognizes <sid>.fc directories as part of the session"):
    assertEquals(nebflow.core.migration.SessionRetentionPolicy.sessionIdFromEntryName("abc123.fc"), Some("abc123"))
    assertEquals(nebflow.core.migration.SessionRetentionPolicy.sessionIdFromEntryName("abc123.ui.json"), Some("abc123"))

end FileChangesOffloadSpec
