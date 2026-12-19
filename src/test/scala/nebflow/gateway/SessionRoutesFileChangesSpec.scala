package nebflow.gateway

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.{FileChangesOffload, SessionStore}
import nebflow.shared.{FileChangesProjection, UiMessage}

/**
 * 台账 #5496：按需 file-changes 接口对「行内内联」与「fcRef 旁路」两种形态
 * 返回同一形状的全量 payload；WS historyPage 出向在迁移前后逐字节一致。
 */
class SessionRoutesFileChangesSpec extends CatsEffectSuite:

  private val Marker = "UNIQUE-DIFF-MARKER-5496"

  private def heavyPayload: Json =
    Json.obj(
      "aggregate" -> Json.obj("added" -> 7.asJson, "removed" -> 1.asJson, "partial" -> false.asJson),
      "nodeId" -> "delegate-stand-abc12345".asJson,
      "generatedAt" -> 1797607707300L.asJson,
      "root" -> "D:\\stand\\stand".asJson,
      "files" -> Json.arr(
        Json.obj(
          "path" -> "src/Main.scala".asJson,
          "changeType" -> "modified".asJson,
          "added" -> 2.asJson,
          "removed" -> 1.asJson,
          "source" -> "git".asJson,
          "diffText" -> (s"diff --git a/src/Main.scala\n-$Marker\n+changed\n" + ("x" * 4096)).asJson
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
    val tmp = java.nio.file.Files.createTempDirectory("nebflow-routes-fc")
    val sessionsDir = os.Path(tmp.resolve("sessions"))
    val tasksDir = os.Path(tmp.resolve("tasks"))
    os.makeDir.all(sessionsDir)
    try test(sessionsDir, SessionStore(sessionsDir, tasksDir)).unsafeRunSync()
    finally os.remove.all(os.Path(tmp))

  test("on-demand file-changes returns the same full payload for inline legacy and offloaded fcRef rows"):
    withStore { (sessionsDir, store) =>
      val sid = "routes-fc-forms"
      val full = heavyPayload
      val row = receiptRow(full)
      os.write.over(sessionsDir / s"$sid.ui.json", List[UiMessage](row).asJson.noSpaces)
      val nodeId = Some("delegate-stand-abc12345")
      val generatedAt = Some(1797607707300L)
      val ts = Some(300L)
      for
        before <- SessionRoutes.queryFileChanges(store, sid, None, nodeId, generatedAt, ts)
        beforeFile <- SessionRoutes.queryFileChanges(store, sid, Some("src/Main.scala"), nodeId, generatedAt, ts)
        // Trigger legacy-row migration via the next write path.
        _ <- store.appendUiMessages(sid, List(UiMessage.Ai("next", timestamp = 400L)))
        _ <- store.flushPendingUiWrites
        raw <- IO(os.read(sessionsDir / s"$sid.ui.json"))
        _ <- IO {
          assert(!raw.contains(Marker), "main file is migrated to lightweight + fcRef")
          assert(raw.contains("\"fcRef\""))
        }
        after <- SessionRoutes.queryFileChanges(store, sid, None, nodeId, generatedAt, ts)
        afterFile <- SessionRoutes.queryFileChanges(store, sid, Some("src/Main.scala"), nodeId, generatedAt, ts)
      yield
        assert(before.isRight && beforeFile.isRight)
        assertEquals(after, before, "full fileChanges response is identical across inline and fcRef forms")
        assertEquals(afterFile, beforeFile, "per-path response is identical across inline and fcRef forms")
        val fullOut = before.toOption.get.hcursor.downField("fileChanges").focus
        assertEquals(fullOut, Some(full))
        val fileOut = beforeFile.toOption.get.hcursor.downField("file").focus
        assertEquals(fileOut, full.hcursor.downField("files").downArray.focus)
    }

  test("on-demand file-changes returns found:false when an fcRef sidecar is missing (unsynced device)"):
    withStore { (sessionsDir, store) =>
      val sid = "routes-fc-missing-sidecar"
      val full = heavyPayload
      val summary = FileChangesProjection.toLightweightSummary(full)
      val row = receiptRow(summary).copy(fcRef =
        Some(Json.obj("key" -> "0123456789abcdef0123456789abcdef".asJson, "files" -> 1.asJson, "bytes" -> 123.asJson))
      )
      os.write.over(sessionsDir / s"$sid.ui.json", List[UiMessage](row).asJson.noSpaces)
      for
        res <- SessionRoutes.queryFileChanges(store, sid, None, None, None, Some(300L))
      yield
        assert(res.isLeft, "missing sidecar must not fabricate a payload from the lightweight summary")
        assertEquals(res.left.toOption.get.hcursor.get[Boolean]("found").toOption, Some(false))
    }

  test("WS historyPage outbound is byte-identical before and after sidecar offload migration"):
    withStore { (sessionsDir, store) =>
      val sid = "history-page-bytes"
      val full = heavyPayload
      val rows: List[UiMessage] =
        List(UiMessage.Ai("hello", timestamp = 100L), receiptRow(full, 300L), UiMessage.Ai("bye", timestamp = 400L))
      os.write.over(sessionsDir / s"$sid.ui.json", rows.asJson.noSpaces)
      for
        (pageBefore, _, offsetBefore, _) <- store.getHistoryPage(sid, 10, None)
        (jsonBefore, _, _) = WsSessionChatHandlers.compactHistoryMessagesForWs(pageBefore, offsetBefore)
        migrated <- FileChangesOffload.normalize(sessionsDir, sid, rows)
        _ <- IO(os.write.over(sessionsDir / s"$sid.ui.json", migrated._1.asJson.noSpaces))
        fresh = SessionStore(sessionsDir, sessionsDir / os.up / "tasks")
        (pageAfter, _, offsetAfter, _) <- fresh.getHistoryPage(sid, 10, None)
        (jsonAfter, _, _) = WsSessionChatHandlers.compactHistoryMessagesForWs(pageAfter, offsetAfter)
      yield
        assertEquals(offsetAfter, offsetBefore)
        assertEquals(jsonAfter.map(_.noSpaces), jsonBefore.map(_.noSpaces))
        assert(!jsonAfter.map(_.noSpaces).mkString.contains("\"fcRef\""), "fcRef is disk-only, never on the wire")
    }

end SessionRoutesFileChangesSpec
