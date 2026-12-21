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
import nebflow.actor.{ActorPath, ActorRef, AgentCommand, InteractionHubCommand}
import nebflow.db.format.PendingRecord
import nebflow.db.{Db, DbConfig, PendingStream, ReadResult}
import nebflow.shared.UiMessage
import org.slf4j.LoggerFactory

import java.nio.file.Files
import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * 启动对账的死亡判定与误清护栏（fix3618 判据 + 作者 2026-12-21 10:10 裁定）：
 *   - 请求方会话死亡只由 requesterGone 判（delegate 任务行终态/查无）⇒ 过期关闭：
 *     关卡帧 + 回执行 + 待办销账 + **被丢弃条目清单日志**（id/kind/root/来源/年龄/原因）；
 *   - 正在被等待的（isPendingLive = true，或探测异常）⇒ **不得误清**（保留、不重放）；
 *   - 非 delegate 来源（bot-sess-/temp/root，注册表查无）⇒ **保留并重挂回 hub**
 *     （作者 2026-12-21 裁定，撤销 C/R5 的 staleSession 探针——boot 期惰性空注册表
 *     「查无」≠「已死」，实证 asknb-c73e88adf5dc48c2 挂起 13.4h 被误判过期关闭）；
 *     回答由 LateAskUserReply 投递（唤醒不了的来源落 SessionMailbox 持久邮箱）。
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

  /** 回执行（UiMessage）→ 可读文本（bootReconcile 的关闭回执恒为 System 型）。 */
  private def systemText(m: UiMessage): String = m match
    case s: UiMessage.System => s.content
    case other => other.toString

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

  test("dead requester (delegate terminal): legacy pending ask is expired once, with a dropped-entry list in the log") {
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
            requesterGone = _ => IO.pure(Some("task-row-terminal(status=cancelled)"))
          )
          .unsafeRunSync()
      })
      loaded <- ledger.load()
      fs <- frames.get
      rs <- receipts.get
      rt <- retired.get
    yield
      assertEquals(report.closed, 1)
      assertEquals(loaded, Nil, "dead-requester entry dropped from the ledger")
      assertEquals(fs.size, 1)
      assertEquals(fs.head.hcursor.downField("requestId").as[String].toOption, Some("ask-stale-1"))
      assertEquals(fs.head.hcursor.downField("reason").as[String].toOption, Some("expired-orphan"))
      assertEquals(rs.size, 1)
      assert(systemText(rs.head._2).contains("问题已关闭（引擎启动对账）"), "receipt carries the 2026-12-21 close wording")
      assert(!systemText(rs.head._2).contains("回答通道失效"), "receipt must not claim the answer channel is dead")
      assertEquals(rt, List("ask-stale-1"))
      val dropped = logs.filter(_.contains("Pending-ask cleanup dropped 1 stale entry(s)"))
      assertEquals(dropped.size, 1, s"expected one dropped-list log line, got:\n${logs.mkString("\n")}")
      val line = dropped.head
      assert(line.contains("ask-stale-1"), line)
      assert(line.contains("kind=AskUser"), line)
      assert(line.contains("root=root-1"), line)
      assert(line.contains("source=nebflow/temp-old-session"), line)
      assert(line.contains("reason=task-row-terminal"), line)
      assert(line.contains("ageHours="), line)
  }

  test("guard: an in-flight/awaited ask (isPendingLive=true) is never cleaned even if the requester looks dead") {
    val ledger = new PendingAskLedger(os.temp.dir() / "pending-asks.json")
    for
      frames <- IO.ref(List.empty[Json])
      _ <- ledger.record(askEntry("ask-live-1", "temp-old-session"))
      (report, logs) <- IO.blocking(capturedLogs {
        ledger
          .bootReconcile(
            broadcast = j => frames.update(_ :+ j),
            appendReceipt = (_, _) => IO.unit,
            requesterGone = _ => IO.pure(Some("task-row-terminal(status=cancelled)")),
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
      assert(
        !logs.exists(_.contains("Pending-ask cleanup dropped")),
        s"no dropped log expected:\n${logs.mkString("\n")}"
      )
  }

  test("guard: a failing isPendingLive probe is treated conservatively as still awaited (retained)") {
    val ledger = new PendingAskLedger(os.temp.dir() / "pending-asks.json")
    for
      frames <- IO.ref(List.empty[Json])
      _ <- ledger.record(askEntry("ask-probe-err", "temp-old-session"))
      report <- ledger.bootReconcile(
        broadcast = j => frames.update(_ :+ j),
        appendReceipt = (_, _) => IO.unit,
        requesterGone = _ => IO.pure(Some("task-row-terminal(status=cancelled)")),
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

  test("dead requester (delegate terminal): db pending ask is expired (no rehang) with dropped-entry list log") {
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
              requesterGone = _ => IO.pure(Some("task-row-terminal(status=cancelled)"))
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
        assert(!msgs.exists(_.isInstanceOf[InteractionHubCommand.Request]), "dead-requester ask must NOT be rehung")
        assertEquals(loaded, Nil)
        assertEquals(fs.size, 1)
        assertEquals(fs.head.hcursor.downField("requestId").as[String].toOption, Some("ask-db-stale"))
        assertEquals(fs.head.hcursor.downField("reason").as[String].toOption, Some("expired-orphan"))
        assertEquals(rs.size, 1)
        assert(systemText(rs.head._2).contains("问题已关闭（引擎启动对账）"), "db receipt carries the 2026-12-21 close wording")
        assert(!systemText(rs.head._2).contains("回答通道失效"), "db receipt must not claim the answer channel is dead")
        assertEquals(rt, List("ask-db-stale"))
        val dropped = logs.filter(_.contains("Pending-ask cleanup dropped 1 stale db entry(s)"))
        assertEquals(dropped.size, 1, s"expected db dropped-list log, got:\n${logs.mkString("\n")}")
        assert(dropped.head.contains("ask-db-stale") && dropped.head.contains("reason=task-row-terminal"), dropped.head)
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
          requesterGone = _ => IO.pure(Some("task-row-terminal(status=cancelled)")),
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

  // ── 作者 2026-12-21 裁定：非 delegate 来源跨重启保留并重挂（事件回归）──────
  //
  // 实证缺陷：asknb-c73e88adf5dc48c2（来源 PsCube/bot-sess-bot-a604e137）挂起 13.4h，
  // 引擎重启后被 C/R5 的 staleSession 探针（boot 期惰性空 agentRegistry 查无）误判
  // 过期关闭——作者问「引擎重启能不能让问题保留?可以继续作答？」。裁定：非 delegate
  // 来源一律保留并重挂回 hub（仍可作答）；唤醒不了的来源由 LateAskUserReply 落
  // SessionMailbox 持久邮箱。liveSessionProbe 已随本裁定删除。

  test("2026-12-21: bot-session ask survives restart — retained + rehung, no expiry receipt (incident regression)") {
    val ledger = new PendingAskLedger(os.temp.dir() / "pending-asks.json")
    // 生产判定面同款（PendingAskSessionGate.requesterGone）：bot-sess- 非 delegate
    // 形态 ⇒ 恒 None（保守保留）；boot 期注册表为空这一事实不参与判定。
    val productionGate = PendingAskSessionGate.requesterGone(new nebflow.core.SubAgentTaskStorePort:
      def recordTask(task: nebflow.shared.SubAgentTask): IO[Unit] = IO.unit
      def updateStatus(
        parentSessionId: String,
        taskId: String,
        status: String,
        retryCount: Option[Int],
        lastError: Option[String],
        completedAt: Option[Long]
      ): IO[Unit] = IO.unit
      def findRunningTasks: IO[List[nebflow.shared.SubAgentTask]] = IO.pure(Nil)
      def findByTaskId(taskId: String): IO[Option[nebflow.shared.SubAgentTask]] = IO.pure(None))
    for
      (sink, seen) <- captureSink()
      _ = ledger.attachReinstallSink(sink)
      frames <- IO.ref(List.empty[Json])
      receipts <- IO.ref(List.empty[(String, UiMessage)])
      _ <- ledger.record(askEntry("asknb-c73e88adf5dc48c2", "bot-sess-bot-a604e137"))
      report <- ledger.bootReconcile(
        broadcast = j => frames.update(_ :+ j),
        appendReceipt = (sid, m) => receipts.update(_ :+ (sid -> m)),
        requesterGone = productionGate
      )
      msgs <- seen
      loaded <- ledger.load()
      fs <- frames.get
      rs <- receipts.get
    yield
      assertEquals(report.closed, 0, "bot-session source must never be judged dead at boot")
      assertEquals(loaded.map(_.requestId), List("asknb-c73e88adf5dc48c2"), "entry retained in the ledger")
      assert(
        msgs.exists(_.isInstanceOf[InteractionHubCommand.Request]),
        "ask must be rehung into the hub as an answerable card"
      )
      assertEquals(fs, Nil, "no close frame for a non-delegate source")
      assertEquals(rs, Nil, "no expiry receipt for a non-delegate source")
  }

end PendingAskR5Spec
