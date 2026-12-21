package nebflow.core.eventtask

import cats.effect.IO
import munit.CatsEffectSuite
import nebflow.actor.AgentCommand
import nebflow.core.SessionStorePort
import nebflow.shared.{SessionMeta, UiMessage}

import scala.collection.mutable.ListBuffer
import scala.concurrent.duration.*

/**
 * Regression pin (#5679, P0 boot-fatal): EventTaskService.start() must assemble its
 * daemon loops (prune/reconcile boot + main poll loop + spool watcher fiber) without
 * blowing the stack.
 *
 * #5527 (9b50c5c4f) introduced spoolLoop as
 * `def loop = (IO.sleep(...) *> scanSpool()) *> loop` — `*>` evaluates its right operand
 * strictly, so the self-reference recursed infinitely while BUILDING the IO description:
 * deterministic StackOverflowError ~4-6s into every daemon boot (crash frames
 * `EventTaskService.loop$2(236)→loop$2(238)` ×1000+). None of the other EventTask specs
 * call start(), which is why the full gate (13793 green) missed it.
 *
 * Fix family (repo precedent, all `IO.defer` on the recursion leg):
 * PerceptionService.sweepLoop/spoolLoop, PerceptionDaemonMain.watchdogLoop,
 * MemoryRecallDaemon.spawn, ProjectActor.ttlScanner, TaskStuckWatcher.run — pinned the
 * same way in PerceptionCoreSpec.
 */
class EventTaskServiceStartSpec extends CatsEffectSuite:

  private val tempRoot: os.Path = os.pwd / "target" / "test-event-task-service-start"

  private def fakeSessionStore: SessionStorePort =
    new SessionStorePort:
      def getSessionMeta(id: String): IO[Option[SessionMeta]] =
        IO.pure(Some(SessionMeta(id, id, 0L, 0L, false)))
      def getActiveId: IO[String] = IO.pure("s1")
      def appendUiMessages(sessionId: String, msgs: List[UiMessage]): IO[Unit] = IO.unit
      def getFolderName(folderId: String): Option[String] = None
      def flushPendingUiWrites: IO[Unit] = IO.unit
      def flushPendingMessages: IO[Unit] = IO.unit
      def getUiMessages(sessionId: String, offset: Int, limit: Int): IO[(List[UiMessage], Int)] =
        IO.pure((Nil, 0))

  test("regression: start() 装配不炸栈且双循环可推进（spoolLoop 裸 *> 自引用，boot 必经点）"):
    val ticks = new java.util.concurrent.atomic.AtomicInteger(0)
    for
      _ <- IO.blocking {
        if os.exists(tempRoot) then os.remove.all(tempRoot)
        val base = tempRoot / "event-tasks"
        os.makeDir.all(base / "event-spool")
        os.makeDir.all(tempRoot / "human-todos")
        os.write.over(base / "event-spool" / "poke-unknown.json", "{\"type\":\"unknown-probe-poke\"}")
      }
      svc = new EventTaskService(
        dispatcher = null,
        store = new EventTaskStore(tempRoot / "event-tasks"),
        routeToAgent = (_, _) => IO.unit,
        broadcast = _ => IO.unit,
        sessionStore = fakeSessionStore,
        clock = () => 1_764_672_000_000L,
        bootAtMs = 1_764_672_000_000L,
        timerHook = Some(_ => IO(ticks.incrementAndGet()).void *> IO.sleep(20.millis))
      )
      // 旧版（#5527）：下一行「值构造期」即 StackOverflowError，任何 IO 都尚未运行 ——
      // `*>` 右操作数是急切的方法调用，`def loop = (...) *> loop` 构造一个迭代需同步
      // 递归构造全部未来迭代；boot 必经点 start() 装配当场爆栈（loop$2 236→238
      // ×1000+，PerceptionCoreSpec 回归钉同型）。
      assembled: Either[Throwable, IO[Unit]] =
        try Right(svc.start())
        catch case e: Throwable => Left(e)
      outcome <-
        assembled match
          case Left(e) =>
            IO(fail(s"start() assembly threw: ${e.getClass.getName}: ${e.getMessage}"))
          case Right(started) => started.timeout(2500.millis).attempt
      _ <-
        outcome match
          case Left(_: java.util.concurrent.TimeoutException) =>
            for
              _ <- IO(assert(ticks.get >= 5, s"main poll loop must tick while alive; ticked=${ticks.get}"))
              _ <- IO.blocking(
                assert(
                  !os.exists(tempRoot / "event-tasks" / "event-spool" / "poke-unknown.json"),
                  "spool watcher must consume the poke file (scanSpool round completed)"
                )
              )
            yield ()
          case Left(other) =>
            IO(fail(s"start() failed while running: ${other.getClass.getName}: ${other.getMessage}"))
          case Right(_) =>
            IO(fail("start() completed — the daemon poll loop must run forever"))
    yield ()
end EventTaskServiceStartSpec
