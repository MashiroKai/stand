package nebflow.gateway.session

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.parser.decode
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.SessionStore
import nebflow.shared.{Message, MessageRole, PathUtil, SessionMeta, UiMessage}

import java.nio.file.{Files, Path}
import scala.jdk.CollectionConverters.*

/**
 * #5140 — soft-deleted conversations (archive panel "Recently deleted") +
 * 7-day TTL physical purge.
 */
class SessionDeleteTrashSpec extends CatsEffectSuite:

  private val tmp: Path = Files.createTempDirectory("session-delete-trash-test")

  private val previousRoot = PathUtil.dataRoot

  override def beforeAll(): Unit =
    PathUtil.setDataRoot(os.Path(tmp))

  override def afterAll(): Unit =
    PathUtil.setDataRoot(previousRoot)
    if Files.exists(tmp) then
      Files.walk(tmp).sorted(java.util.Comparator.reverseOrder()).iterator().asScala.foreach(Files.deleteIfExists)

  private val caseCounter = new java.util.concurrent.atomic.AtomicInteger(0)

  private def withStore(test: SessionStore => IO[Unit]): Unit =
    val caseDir = os.Path(tmp) / s"case-${caseCounter.incrementAndGet()}"
    PathUtil.setDataRoot(caseDir)
    val store = SessionStore(caseDir / "sessions", caseDir / "tasks")
    store.load.unsafeRunSync()
    test(store).unsafeRunSync()

  private def writeFile(path: Path, content: String): Unit =
    Files.createDirectories(path.getParent)
    Files.write(path, content.getBytes("UTF-8"))

  test("SessionMeta codec omits deletedAt when absent and round-trips when soft-deleted") {
    val active = SessionMeta("s-1", "Normal", 1000L, 2000L, hasUnread = false, sessionKind = Some("temp"))
    val activeJson = active.asJson
    assertEquals(activeJson.hcursor.downField("deletedAt").focus, None)

    val deleted = active.copy(deletedAt = Some(1700000000000L))
    val deletedJson = deleted.asJson
    assertEquals(deletedJson.hcursor.downField("deletedAt").as[Long], Right(1700000000000L))

    val decoded = decode[SessionMeta](deletedJson.noSpaces)
    assertEquals(decoded.map(_.deletedAt), Right(Some(1700000000000L)))

    // Legacy _index.json without `deletedAt` decodes as None (zero migration).
    val legacy =
      """{"id":"s-2","name":"Old","createdAt":1,"updatedAt":2,"hasUnread":false,"sessionKind":"temp"}"""
    assertEquals(decode[SessionMeta](legacy).map(_.deletedAt), Right(None))
  }

  test("default TTL is 7 days and is configurable via the system property") {
    assertEquals(SessionStore.DefaultDeletedTtlDays, 7)
    assertEquals(SessionStore.deletedTtlDays, 7)
    assertEquals(SessionStore.deletedTtlMs, 7L * 86_400_000L)
    System.setProperty(SessionStore.DeleteTtlSystemProperty, "3")
    try
      assertEquals(SessionStore.deletedTtlDays, 3)
      assertEquals(SessionStore.deletedTtlMs, 3L * 86_400_000L)
    finally System.clearProperty(SessionStore.DeleteTtlSystemProperty)
    assertEquals(SessionStore.deletedTtlDays, 7)
  }

  test("softDelete hides the session, keeps files on disk, clears archive state and persists across restart") {
    withStore { store =>
      val now = 1_765_000_000_000L
      for
        meta <- store.createSession("Trash Me", sessionKind = Some("temp"))
        _ <- store.saveMessagesForSession(
          meta.id,
          List(Message(MessageRole.User, Left("hello"), now))
        )
        _ <- store.flushPendingMessages
        _ <- store.appendUiMessages(meta.id, List(UiMessage.User(text = "hello", timestamp = 1L)))
        _ <- store.flushPendingUiWrites
        _ <- store.setSessionArchived(meta.id, archived = true, nowMs = now)
        _ <- store.flushIndex
        softOpt <- store.softDeleteSession(meta.id, nowMs = now + 100L)
        again <- store.softDeleteSession(meta.id, nowMs = now + 200L)
        unknown <- store.softDeleteSession("no-such-session", nowMs = now)
        list <- store.listSessions
        deletedList <- store.listDeletedSessions
        metaLookup <- store.getSessionMeta(meta.id)
        switchAttempt <- store.switchSession(meta.id).attempt
        sessionExists <- IO.blocking(os.exists(PathUtil.dataRoot / "sessions" / s"${meta.id}.json"))
        store2 <- IO(SessionStore(PathUtil.dataRoot / "sessions", PathUtil.dataRoot / "tasks"))
        _ <- store2.load
        listAfterRestart <- store2.listSessions
        deletedAfterRestart <- store2.listDeletedSessions
      yield
        assertEquals(softOpt.map(_.id), Some(meta.id))
        assertEquals(softOpt.flatMap(_.deletedAt), Some(now + 100L))
        assertEquals(softOpt.flatMap(_.archived), None)
        assertEquals(softOpt.flatMap(_.archivedAt), None)
        assertEquals(again, None)
        assertEquals(unknown, None)
        assert(!list.exists(_.id == meta.id), "soft-deleted session must not appear in listSessions")
        assertEquals(deletedList.map(_.id), List(meta.id))
        assertEquals(metaLookup, None)
        assert(switchAttempt.isLeft, "switchSession must reject a soft-deleted session")
        assert(sessionExists, "soft-delete must keep files on disk until the TTL purge")
        assert(!listAfterRestart.exists(_.id == meta.id), "soft-deleted session stays hidden after restart")
        assertEquals(deletedAfterRestart.map(_.id), List(meta.id))
        assertEquals(deletedAfterRestart.head.deletedAt, Some(now + 100L))
    }
  }

  test("listSessionsIncludeUnindexed does not resurrect soft-deleted sessions from their .ui.json") {
    withStore { store =>
      for
        meta <- store.createSession("Temp UI", sessionKind = Some("temp"))
        _ <- store.appendUiMessages(meta.id, List(UiMessage.User(text = "hello", timestamp = 1L)))
        _ <- store.flushPendingUiWrites
        _ <- store.softDeleteSession(meta.id)
        all <- store.listSessionsIncludeUnindexed
      yield
        assert(os.exists(PathUtil.dataRoot / "sessions" / s"${meta.id}.ui.json"))
        assert(!all.exists(_.id == meta.id), "deleted session must not be re-listed as an unindexed session")
    }
  }

  test("soft-deleting the active session re-homes activeId to another non-deleted session of the same agent") {
    withStore { store =>
      val now = 1_765_000_100_000L
      for
        a <- store.createSession("A", agentName = Some("Nebula"))
        _ <- IO.sleep(scala.concurrent.duration.FiniteDuration(10, java.util.concurrent.TimeUnit.MILLISECONDS))
        b <- store.createSession("B", agentName = Some("Nebula"))
        _ <- store.switchSession(a.id)
        _ <- store.softDeleteSession(a.id, nowMs = now)
        activeId <- store.getActiveId
        activeLookup <- store.getSessionMeta(b.id)
        activeMeta <- store.getActiveMeta
      yield
        assertEquals(activeId, b.id)
        assertEquals(activeLookup.map(_.id), Some(b.id))
        assertEquals(activeMeta.map(_.id), Some(b.id))
    }
  }

  test("restore returns the session to the normal list, persists, and rejects non-deleted/unknown ids") {
    withStore { store =>
      val now = 1_765_000_200_000L
      for
        meta <- store.createSession("Restore Me", sessionKind = Some("temp"))
        _ <- store.softDeleteSession(meta.id, nowMs = now)
        restored <- store.restoreSession(meta.id)
        restoreAgain <- store.restoreSession(meta.id)
        restoreUnknown <- store.restoreSession("no-such-session")
        list <- store.listSessions
        deletedList <- store.listDeletedSessions
        metaLookup <- store.getSessionMeta(meta.id)
        store2 <- IO(SessionStore(PathUtil.dataRoot / "sessions", PathUtil.dataRoot / "tasks"))
        _ <- store2.load
        listAfterRestart <- store2.listSessions
      yield
        assertEquals(restored.map(_.id), Some(meta.id))
        assertEquals(restored.flatMap(_.deletedAt), None)
        assertEquals(restoreAgain, None)
        assertEquals(restoreUnknown, None)
        assert(list.exists(_.id == meta.id), "restored session must reappear in listSessions")
        assertEquals(deletedList, Nil)
        assertEquals(metaLookup.map(_.id), Some(meta.id))
        assert(listAfterRestart.exists(_.id == meta.id), "restore must persist across restart")
    }
  }

  test("purgeExpiredDeleted enforces the TTL boundary and physically removes expired sessions without orphans") {
    withStore { store =>
      val now = 1_765_000_300_000L
      val ttl = SessionStore.deletedTtlMs
      for
        kept <- store.createSession("Kept", sessionKind = Some("temp"))
        _ <- store.saveMessagesForSession(
          kept.id,
          List(Message(MessageRole.User, Left("stay"), now))
        )
        expired <- store.createSession("Expired", sessionKind = Some("temp"))
        _ <- store.saveMessagesForSession(
          expired.id,
          List(Message(MessageRole.User, Left("bye"), now))
        )
        _ <- store.appendUiMessages(expired.id, List(UiMessage.User(text = "hello", timestamp = 2L)))
        _ <- store.flushPendingMessages
        _ <- store.flushPendingUiWrites
        _ <- IO.blocking {
          writeFile((PathUtil.dataRoot / "uploads" / expired.id / "a.png").toNIO, "img")
          writeFile((PathUtil.dataRoot / "tool-results" / expired.id / "call-1.txt").toNIO, "x" * 100)
          writeFile((PathUtil.dataRoot / "sessions" / expired.id / "msg-tokens.jsonl").toNIO, "{}\n")
          writeFile((PathUtil.dataRoot / "tasks" / expired.id / "t.json").toNIO, "{}")
        }
        // 1 ms before TTL: kept. Exactly at TTL: purged (`now - deletedAt >= ttl`).
        _ <- store.softDeleteSession(kept.id, nowMs = now - ttl + 1)
        _ <- store.softDeleteSession(expired.id, nowMs = now - ttl)
        purged <- store.purgeExpiredDeleted(nowMs = now)
        list <- store.listSessions
        deletedList <- store.listDeletedSessions
        filesGone <- IO.blocking {
          val s = PathUtil.dataRoot / "sessions"
          val gone =
            !os.exists(s / s"${expired.id}.json") &&
              !os.exists(s / s"${expired.id}.ui.json") &&
              !os.exists(s / s"${expired.id}.meta.json") &&
              !os.exists(PathUtil.dataRoot / "uploads" / expired.id) &&
              !os.exists(PathUtil.dataRoot / "tool-results" / expired.id) &&
              !os.exists(s / expired.id / "msg-tokens.jsonl") &&
              !os.exists(PathUtil.dataRoot / "tasks" / expired.id)
          val keptFiles = os.exists(s / s"${kept.id}.json")
          (gone, keptFiles)
        }
        // Purging again is a no-op
        purgedAgain <- store.purgeExpiredDeleted(nowMs = now)
      yield
        assertEquals(purged, List(expired.id))
        assertEquals(purgedAgain, Nil)
        assertEquals(deletedList.map(_.id), List(kept.id))
        assert(!list.exists(_.id == expired.id), "purged session must be removed from the index")
        assert(filesGone._1, "expired session files/dirs must be physically removed (no orphans)")
        assert(filesGone._2, "non-expired session files must be untouched")
    }
  }

  test("purgeExpiredDeleted clears a resident bot session's history but keeps its SessionMeta") {
    withStore { store =>
      val now = 1_765_000_400_000L
      val ttl = SessionStore.deletedTtlMs
      for
        botSess <- store.createSession("Resident Bot", sessionKind = Some("bot"))
        _ <- store.saveMessagesForSession(
          botSess.id,
          List(Message(MessageRole.User, Left("hi bot"), now))
        )
        _ <- store.appendUiMessages(botSess.id, List(UiMessage.User(text = "hi", timestamp = 3L)))
        _ <- store.flushPendingMessages
        _ <- store.flushPendingUiWrites
        _ <- IO.blocking {
          writeFile((PathUtil.dataRoot / "uploads" / botSess.id / "a.png").toNIO, "img")
        }
        _ <- store.softDeleteSession(botSess.id, nowMs = now - ttl)
        purged <- store.purgeExpiredDeleted(nowMs = now)
        meta <- store.getSessionMeta(botSess.id)
        deletedList <- store.listDeletedSessions
        filesGone <- IO.blocking {
          val s = PathUtil.dataRoot / "sessions"
          !os.exists(s / s"${botSess.id}.json") &&
            !os.exists(s / s"${botSess.id}.ui.json") &&
            !os.exists(PathUtil.dataRoot / "uploads" / botSess.id)
        }
      yield
        assertEquals(purged, List(botSess.id))
        assertEquals(meta.map(_.id), Some(botSess.id))
        assertEquals(meta.flatMap(_.deletedAt), None)
        assertEquals(meta.flatMap(_.sessionKind), Some("bot"))
        assertEquals(deletedList, Nil)
        assert(filesGone, "bot session history files must be cleared")
    }
  }

end SessionDeleteTrashSpec
