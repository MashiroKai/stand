package nebflow.agent

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import io.circe.Json
import io.circe.syntax.*
import io.circe.JsonObject
import munit.CatsEffectSuite
import nebflow.actor.{ActorPath, AgentRecord, ActorRef, AgentCommand, AgentKind, InteractionHubCommand}
import nebflow.db.format.PendingRecord
import nebflow.db.{Db, DbConfig, PendingStream, ReadResult}
import nebflow.shared.UiMessage
import org.slf4j.LoggerFactory

import java.nio.file.Files
import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * C（R5，作者 2026-12-19 裁定）：历史 pending 提问的**过期与不重放**。
 *   - 来源会话已不在（staleSession = Some）⇒ 一次性清理：广播门关卡帧 + 回执行 +
 *     待办销账 + **被丢弃条目清单日志**（id/kind/root/来源/年龄/原因）；
 *   - 正在被等待的（isPendingLive = true，或探测异常）⇒ **不得误清**（保留、不重放）；
 *   - 判据外（staleSession = None）⇒ 保守保留（既有行为零变化，既有 spec 覆盖）。
 */
class PendingAskR5Spec extends CatsEffectSuite:

  private val loggerName = "stand.agent.interaction"

  private def capturedLogs[A](body: => A): (A, List[String]) =
    val lg = LoggerFactory.getLogger(loggerName).asInstanceOf[LogbackLogger]
    val app = new ListAppender[ILoggingEvent]()
    app.start()
    lg.addAppender(app)
    try (body, app.list.asScala.toList.map(_.getFormattedMessage))
    finally lg.detachAppender(app)

  private def askEntry(
    rid: String,
    source: String,
    kind: String = "AskUser",
    root: String = "root-1"
  ): PendingAskLedger.Entry =
    PendingAskLedger.Entry(
      requestId = rid,
      kind = kind,
      rootSessionId = root,
      sourceSession = source,
      sourceAgent = "nebflow",
      firstQuestion = s"question $rid",
      createdAt = System.currentTimeMillis() - 30 * 3600000L
    )

  private def openDbAt(): IO[(java.nio.file.Path, nebflow.db.DbHandle)] =
    IO.blocking(Files.createTempDirectory("pending-db-r5")).flatMap { root =>
      Db.open(DbConfig(dataRoot = root)).map(h => (root, h))
    }

  private def captureSink(): IO[(ActorRef[InteractionHubCommand], IO[List[InteractionHubCommand]])] =
    IO.ref(Vector.empty[InteractionHubCommand]).map { seen =>
      val sink = new ActorRef[InteractionHubCommand]:
        def path = ActorPath("test", "sink")
        def !(msg: InteractionHubCommand): IO[Unit] = seen.update(_ :+ msg)
        def ?[R](
          makeMsg: ActorRef[R] => InteractionHubCommand,
          timeout: Option[FiniteDuration]
        ): IO[R] = IO.raiseError(new UnsupportedOperationException("not used"))
      (sink, seen.get.map(_.toList))
    }

  // ── legacy（文件台账）面 ────────────────────────────────────────────────

  test("stale source session: legacy pending ask is expired once, with a dropped-entry list in the log") {
    val ledger = new PendingAskLedger(os.temp.dir() / "pending-asks.json")
    for
      frames <- IO.ref(List.empty[Json])
      receipts <- IO.ref(List.empty[(String, UiMessage)])
      retired <- IO.ref(List.empty[String])
      _ <- ledger.record(askEntry("ask-stale-1", "temp-old-session"))
      (report, logs) <- IO.blocking(capturedLogs {
        ledger
          .bootReconcile(
            broadcast = j => frames.update(_ :+ j),
            appendReceipt = (sid, m) => receipts.update(_ :+ (sid -> m)),
            retireAskTodo = rid => retired.update(_ :+ rid),
            staleSession = sid =>
              if sid == "temp-old-session" then IO.pure(Some("source-session-not-live(not-found)")) else IO.pure(None)
          )
          .unsafeRunSync()
      })
      loaded <- ledger.load()
      fs <- frames.get
      rs <- receipts.get
      rt <- retired.get
    yield
      assertEquals(report.closed, 1)
      assertEquals(loaded, Nil, "stale entry dropped from the ledger")
      assertEquals(fs.size, 1)
      assertEquals(fs.head.hcursor.downField("requestId").as[String].toOption, Some("ask-stale-1"))
      assertEquals(fs.head.hcursor.downField("reason").as[String].toOption, Some("expired-orphan"))
      assertEquals(rs.size, 1)
      assertEquals(rt, List("ask-stale-1"))
      val dropped = logs.filter(_.contains("Pending-ask cleanup dropped 1 stale entry(s)"))
      assertEquals(dropped.size, 1, s"expected one dropped-list log line, got:\n${logs.mkString("\n")}")
      val line = dropped.head
      assert(line.contains("ask-stale-1"), line)
      assert(line.contains("kind=AskUser"), line)
      assert(line.contains("root=root-1"), line)
      assert(line.contains("source=nebflow/temp-old-session"), line)
      assert(line.contains("reason=source-session-not-live"), line)
      assert(line.contains("ageHours="), line)
  }

  test("guard: an in-flight/awaited ask (isPendingLive=true) is never cleaned even if the source looks stale") {
    val ledger = new PendingAskLedger(os.temp.dir() / "pending-asks.json")
    for
      frames <- IO.ref(List.empty[Json])
      _ <- ledger.record(askEntry("ask-live-1", "temp-old-session"))
      (report, logs) <- IO.blocking(capturedLogs {
        ledger
          .bootReconcile(
            broadcast = j => frames.update(_ :+ j),
            appendReceipt = (_, _) => IO.unit,
            staleSession = _ => IO.pure(Some("source-session-not-live(not-found)")),
            isPendingLive = rid => IO.pure(rid == "ask-live-1")
          )
          .unsafeRunSync()
      })
      loaded <- ledger.load()
      fs <- frames.get
    yield
      assertEquals(report.closed, 0, "live wait must not be counted as closed")
      assertEquals(loaded.map(_.requestId), List("ask-live-1"), "entry retained")
      assertEquals(fs, Nil, "no close frame broadcast")
      assert(!logs.exists(_.contains("Pending-ask cleanup dropped")), s"no dropped log expected:\n${logs.mkString("\n")}")
  }

  test("guard: a failing isPendingLive probe is treated conservatively as still awaited (retained)") {
    val ledger = new PendingAskLedger(os.temp.dir() / "pending-asks.json")
    for
      frames <- IO.ref(List.empty[Json])
      _ <- ledger.record(askEntry("ask-probe-err", "temp-old-session"))
      report <- ledger.bootReconcile(
        broadcast = j => frames.update(_ :+ j),
        appendReceipt = (_, _) => IO.unit,
        staleSession = _ => IO.pure(Some("source-session-not-live(not-found)")),
        isPendingLive = _ => IO.raiseError(new RuntimeException("probe down"))
      )
      loaded <- ledger.load()
      fs <- frames.get
    yield
      assertEquals(report.closed, 0)
      assertEquals(loaded.map(_.requestId), List("ask-probe-err"))
      assertEquals(fs, Nil)
  }

  // ── db 面（D-8 重水合腿）────────────────────────────────────────────────

  test("stale source session: db pending ask is expired (no rehang) with dropped-entry list log") {
    openDbAt().flatMap { case (_, db) =>
      val ledger = new PendingAskLedger(os.temp.dir() / "pending-asks.json", db = Some(db))
      for
        (sink, seen) <- captureSink()
        _ = ledger.attachReinstallSink(sink)
        frames <- IO.ref(List.empty[Json])
        receipts <- IO.ref(List.empty[(String, UiMessage)])
        retired <- IO.ref(List.empty[String])
        _ <- ledger.record(askEntry("ask-db-stale", "temp-db-old"))
        (report, logs) <- IO.blocking(capturedLogs {
          ledger
            .bootReconcile(
              broadcast = j => frames.update(_ :+ j),
              appendReceipt = (sid, m) => receipts.update(_ :+ (sid -> m)),
              retireAskTodo = rid => retired.update(_ :+ rid),
              staleSession = sid =>
                if sid == "temp-db-old" then IO.pure(Some("source-session-not-live(not-found)")) else IO.pure(None)
            )
            .unsafeRunSync()
        })
        msgs <- seen
        loaded <- ledger.load()
        fs <- frames.get
        rs <- receipts.get
        rt <- retired.get
      yield
        assertEquals(report.dbAskExpired, 1)
        assert(!msgs.exists(_.isInstanceOf[InteractionHubCommand.Request]), "stale ask must NOT be rehung")
        assertEquals(loaded, Nil)
        assertEquals(fs.size, 1)
        assertEquals(fs.head.hcursor.downField("requestId").as[String].toOption, Some("ask-db-stale"))
        assertEquals(fs.head.hcursor.downField("reason").as[String].toOption, Some("expired-orphan"))
        assertEquals(rs.size, 1)
        assertEquals(rt, List("ask-db-stale"))
        val dropped = logs.filter(_.contains("Pending-ask cleanup dropped 1 stale db entry(s)"))
        assertEquals(dropped.size, 1, s"expected db dropped-list log, got:\n${logs.mkString("\n")}")
        assert(dropped.head.contains("ask-db-stale") && dropped.head.contains("reason=source-session-not-live"), dropped.head)
      }
    }

  test("guard: db pending ask that is still awaited (isPendingLive=true) is retained, not expired or rehung") {
    openDbAt().flatMap { case (_, db) =>
      val ledger = new PendingAskLedger(os.temp.dir() / "pending-asks.json", db = Some(db))
      for
        (sink, seen) <- captureSink()
        _ = ledger.attachReinstallSink(sink)
        frames <- IO.ref(List.empty[Json])
        _ <- ledger.record(askEntry("ask-db-live", "temp-db-old"))
        report <- ledger.bootReconcile(
          broadcast = j => frames.update(_ :+ j),
          appendReceipt = (_, _) => IO.unit,
          staleSession = _ => IO.pure(Some("source-session-not-live(not-found)")),
          isPendingLive = rid => IO.pure(rid == "ask-db-live")
        )
        msgs <- seen
        loaded <- ledger.load()
        fs <- frames.get
      yield
        assertEquals(report.dbAskExpired, 0)
        assert(!msgs.exists(_.isInstanceOf[InteractionHubCommand.Request]), "awaited ask must not be replayed")
        assertEquals(loaded.map(_.requestId), List("ask-db-live"), "entry retained in the ledger")
        assertEquals(fs, Nil, "no close frame")
      }
    }

  // ── liveSessionProbe（生产 stale 判据）─────────────────────────────────

  private def record(sid: String, status: nebflow.actor.AgentStatus): AgentRecord =
    AgentRecord(
      sessionId = sid,
      ref = null,
      kind = AgentKind.Delegate,
      rootSessionId = sid,
      status = status
    )

  test("liveSessionProbe: delegate prefix skipped, live statuses kept, missing/idle flagged, probe error conservative") {
    val reg = IO
      .ref(
        Map(
          "sess-processing" -> record("sess-processing", nebflow.actor.AgentStatus.Processing),
          "sess-waiting" -> record("sess-waiting", nebflow.actor.AgentStatus.WaitingForUser),
          "sess-idle" -> record("sess-idle", nebflow.actor.AgentStatus.Idle)
        )
      )
      .unsafeRunSync()
    val resources = new nebflow.core.AgentRegistryPort:
      def processingSessionIds: IO[List[String]] = IO.pure(Nil)
      def agentRegistry: cats.effect.Ref[IO, Map[String, AgentRecord]] = reg
    val probe = PendingAskSessionGate.liveSessionProbe(resources)
    for
      delegate <- probe("delegate-abc")
      proc <- probe("sess-processing")
      wait <- probe("sess-waiting")
      idle <- probe("sess-idle")
      missing <- probe("temp-gone")
      empty <- probe("")
    yield
      assertEquals(delegate, None, "delegate ids are judged by requesterGone, not here")
      assertEquals(proc, None)
      assertEquals(wait, None)
      assert(idle.exists(_.contains("status=idle")), idle.toString)
      assert(missing.exists(_.contains("not-found")), missing.toString)
      assert(empty.isDefined)
  }

end PendingAskR5Spec
