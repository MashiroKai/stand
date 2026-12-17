package nebflow.agent

import cats.effect.std.Dispatcher
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import fs2.Stream
import munit.CatsEffectSuite
import nebflow.actor.{AgentCommand, AgentKind, AgentRecord, Behavior, Behaviors}
import nebflow.core.compact.{CompactUtils, HistoryArchiver}
import nebflow.core.delegate.{DelegateFreeze, DelegateRegistry}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*

import scala.concurrent.duration.*

/**
 * #5248 wake-leg integration anchor: every wake entry (mail/panel/self-heal/
 * route-refresh) funnels through [[DelegateWakeLeg.wake]], which repairs a
 * mechanically repairable format-rejected history (orphan tool_result / excess
 * images) and persists the repaired transcript BEFORE resuming. Unrepairable
 * format rejections keep the original history and take the normal path.
 */
class FormatRepairWakeSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 90.seconds

  private val originalRoot = PathUtil.dataRoot
  private var base: os.Path = os.pwd / "target" / "test-format-repair-wake"

  override def beforeAll(): Unit =
    base = os.temp.dir(prefix = "nb-format-repair-wake-")
    PathUtil.setDataRoot(base / "data")
    nebflow.core.LlmLogWriter.setEnabled(false)

  override def afterAll(): Unit =
    nebflow.core.LlmLogWriter.setEnabled(true)
    PathUtil.setDataRoot(originalRoot)
    try os.remove.all(base)
    catch case _: Throwable => ()

  private val echoLlm = new LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("send not expected"))
    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ) = Stream(StreamChunk.TextDelta("RESUMED"), StreamChunk.Done(None, None))

  private final case class Fx(
    resources: SharedResources,
    sessionStore: SessionStore,
    store: SubAgentTaskStore,
    system: nebflow.actor.ActorSystem,
    seat: os.Path,
    tmp: os.Path
  )

  private def withFx(name: String)(body: Fx => IO[Unit]): Unit =
    val tmp = base / name
    val seat = os.temp.dir(prefix = s"fmt-repair-seat-$name")
    val system = nebflow.actor.ActorSystem(s"fmt-repair-$name-${java.util.UUID.randomUUID().toString.take(6)}")
    val io =
      for
        dispatcher <- Dispatcher.parallel[IO].allocated.map(_._1)
        rateLimiter <- RateLimiter.create()
        tracker <- FileChangeTracker.create(os.pwd.toString)
        fileLocks <- FileLockManager.create
        thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
        modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
        voiceMuted <- Ref.of[IO, Boolean](false)
        sessionStore = SessionStore(tmp / "sessions", tmp / "tasks")
        store = new SubAgentTaskStore(tmp / "subagent-tasks")
        resources = SharedResources(
          llm = echoLlm,
          dispatcher = dispatcher,
          sessionStore = sessionStore,
          projectRoot = os.pwd,
          thinkingConfigRef = thinkingRef,
          rateLimiter = rateLimiter,
          fileChangeTracker = tracker,
          contextWindow = 100_000,
          agentLibrary = new AgentLibrary(tmp / "agents"),
          taskStore = FileTaskStore,
          historyArchiver = HistoryArchiver.fileSystem(tmp / "archives"),
          fileLockManager = fileLocks,
          sessionModelOverrides = modelOverrides,
          providerRegistry = null,
          healthMonitor = ProviderHealthMonitor(null),
          actorSystem = system,
          subAgentTaskStore = store,
          voiceMutedRef = voiceMuted
        )
        _ <- body(Fx(resources, sessionStore, store, system, seat, tmp))
      yield ()
    try io.unsafeRunSync()
    finally
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(seat)

  private def mkRecord(id: String, parent: String, seat: String) =
    DelegateRegistry.Record(
      id = id,
      executor = "nebflow",
      cwd = seat,
      project = None,
      taskId = None,
      parentSessionId = parent,
      title = s"format repair spec record $id",
      createdAt = System.currentTimeMillis() - 120_000L
    )

  private def mkCmdLoop(cmds: Ref[IO, List[AgentCommand]]): Behavior[AgentCommand] =
    def loop: Behavior[AgentCommand] =
      Behaviors.receiveMessage(cmd => cmds.update(_ :+ cmd).as(loop))
    loop

  /** 有界等待 stub actor 收到满足条件的命令（避免固定 sleep 的竞态）。 */
  private def awaitCommands(
    cmds: Ref[IO, List[AgentCommand]],
    timeoutMs: Long = 5000L
  )(pred: List[AgentCommand] => Boolean): IO[List[AgentCommand]] =
    def go(deadline: Long): IO[List[AgentCommand]] =
      cmds.get.flatMap { c =>
        if pred(c) then IO.pure(c)
        else if System.currentTimeMillis() >= deadline then
          IO.raiseError(new AssertionError(s"awaitCommands: condition not met within ${timeoutMs}ms: $c"))
        else IO.sleep(10.millis) *> go(deadline)
      }
    go(System.currentTimeMillis() + timeoutMs)

  private def mkTask(id: String, parent: String): SubAgentTask =
    SubAgentTask(
      taskId = id,
      parentSessionId = parent,
      agentName = "nebflow",
      prompt = "wire up the image pipeline",
      description = s"format-repair $id",
      status = "running",
      retryCount = 0,
      spawnedAt = System.currentTimeMillis() - 60_000L,
      completedAt = None,
      lastError = None,
      source = "delegate"
    )

  private def seedFrozen(
    fx: Fx,
    childId: String,
    transcript: List[Message],
    detail: String
  ): IO[Unit] =
    val parentId = s"format-repair-parent-$childId"
    val runId = s"run-format-repair-$childId"
    for
      _ <- fx.sessionStore.getOrCreateSession(parentId, "format repair spec parent", agentName = Some("Nebula"))
      _ <- fx.store.recordTask(mkTask(childId, parentId))
      _ <- fx.store.beginRun(mkTask(childId, parentId), runId, parentId, "nebflow")
      _ <- fx.sessionStore.saveMessagesForSession(childId, transcript)
      _ <- IO(DelegateRegistry.put(mkRecord(childId, parentId, fx.seat.toString)))
      ts <- DelegateFreeze.park(
        fx.resources,
        childId,
        parentId,
        DelegateFreeze.Reason.LlmFailure,
        detail,
        trigger = "failed-event",
        expectedRunId = Some(runId)
      )
      _ = assert(ts.isDefined, "park must take")
    yield ()

  private def toolUse(id: String): ContentBlock = ContentBlock.ToolUse(id, "Read", io.circe.JsonObject.empty)
  private def toolResult(id: String): ContentBlock = ContentBlock.ToolResult(id, "ok")
  private def img(n: Int): ContentBlock = ContentBlock.Image(s"data-$n", "image/png")

  test("wake repairs an orphan tool_result history before resuming (durable swap)") {
    withFx("orphan") { fx =>
      val id = "delegate-format-orphan"
      val transcript = List(
        Message(MessageRole.User, Left("brief"), timestamp = 1L),
        Message(MessageRole.Assistant, Right(List(toolUse("call_a"), toolUse("call_b"))), timestamp = 2L),
        Message(MessageRole.User, Right(List(toolResult("call_a"), toolResult("call_b"))), timestamp = 3L),
        Message(MessageRole.User, Right(List(ContentBlock.Text("note"), toolResult("call_orphan"))), timestamp = 4L),
        Message(MessageRole.Assistant, Left("working"), timestamp = 5L)
      )
      val detail =
        "trigger=failed-event; errorType=LlmFailed; family=format-rejected; raw: " +
          "messages.[3].tool_call_id: 'call_orphan' not found in the 'tool_calls' of messages.[1]"
      for
        _ <- seedFrozen(fx, id, transcript, detail)
        res <- DelegateWakeLeg.wake(fx.resources, None, id, "", "format-repair-spec")
        _ = assert(res.isRight, s"wake must succeed: $res")
        saved <- fx.sessionStore.loadMessagesForSession(id)
      yield
        assertEquals(CompactUtils.toolPairViolations(saved), Nil, s"orphan removed from persisted history: $saved")
        val ids =
          saved.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.ToolResult(i, _, _) => i }
        assert(!ids.contains("call_orphan"), s"orphan tool_result survived: $ids")
        assert(ids.contains("call_a") && ids.contains("call_b"), s"matched pair must survive: $ids")
    }
  }

  test("live wake replaces the in-memory transcript BEFORE injecting the resume input") {
    withFx("live") { fx =>
      val id = "delegate-format-live"
      val parentId = s"format-repair-parent-$id"
      val transcript = List(
        Message(MessageRole.User, Left("brief"), timestamp = 1L),
        Message(MessageRole.Assistant, Right(List(toolUse("call_a"), toolUse("call_b"))), timestamp = 2L),
        Message(MessageRole.User, Right(List(toolResult("call_a"), toolResult("call_b"))), timestamp = 3L),
        Message(MessageRole.User, Right(List(toolResult("call_orphan"))), timestamp = 4L)
      )
      val detail =
        "trigger=failed-event; errorType=LlmFailed; family=format-rejected; raw: " +
          "messages.[3].tool_call_id: 'call_orphan' not found in the 'tool_calls' of messages.[1]"
      for
        _ <- seedFrozen(fx, id, transcript, detail)
        cmds <- Ref.of[IO, List[AgentCommand]](Nil)
        liveRef <- fx.system.spawn(mkCmdLoop(cmds), s"fmt-live-child-$id")
        _ <- fx.resources.agentRegistry.update(
          _ + (id -> AgentRecord(id, liveRef, AgentKind.Delegate, parentId, None))
        )
        res <- DelegateWakeLeg.wake(fx.resources, None, id, "", "format-repair-spec")
        _ = assert(res.isRight, s"live wake must succeed: $res")
        got <- awaitCommands(cmds)(_.exists(_.isInstanceOf[AgentCommand.UserInput]))
      yield
        val idxReplace = got.indexWhere {
          case _: AgentCommand.ReplaceMessages => true
          case _ => false
        }
        val idxUser = got.indexWhere {
          case _: AgentCommand.UserInput => true
          case _ => false
        }
        assert(idxReplace >= 0, s"live wake must replace the in-memory transcript: $got")
        assert(idxUser > idxReplace, s"replace must be enqueued BEFORE the resume input: $got")
        val replaced = got(idxReplace).asInstanceOf[AgentCommand.ReplaceMessages].messages
        assertEquals(CompactUtils.toolPairViolations(replaced), Nil)
        assert(
          !replaced.exists(_.content.toOption.exists(_.exists {
            case ContentBlock.ToolResult("call_orphan", _, _) => true
            case _ => false
          })),
          s"repaired in-memory transcript must drop the orphan: $replaced"
        )
    }
  }

  test("wake strips oldest images down to M and persists the placeholder before resuming") {
    withFx("image") { fx =>
      val id = "delegate-format-image"
      val transcript = List(
        Message(MessageRole.User, Right(List(img(1), img(2), img(3), img(4))), timestamp = 1L),
        Message(MessageRole.Assistant, Left("seen"), timestamp = 2L),
        Message(MessageRole.User, Right(List(img(5), img(6), img(7), img(8), img(9), img(10), img(11))), timestamp = 3L)
      )
      val detail =
        "trigger=failed-event; errorType=LlmFailed; family=format-rejected; raw: " +
          "Invalid multimodal request: the request carries 11 image items, above this model's limit of 10"
      for
        _ <- seedFrozen(fx, id, transcript, detail)
        res <- DelegateWakeLeg.wake(fx.resources, None, id, "", "format-repair-spec")
        _ = assert(res.isRight, s"wake must succeed: $res")
        saved <- fx.sessionStore.loadMessagesForSession(id)
      yield
        val blocks = saved.flatMap(_.content.toOption.toList.flatten)
        assertEquals(blocks.count(_.isInstanceOf[ContentBlock.Image]), 10)
        assert(
          blocks.exists {
            case ContentBlock.Text(t) => t.contains("[image omitted to fit model limit (11→10)]")
            case _ => false
          },
          s"placeholder text must be persisted: $blocks"
        )
    }
  }

  test("unrepairable format-rejected wake leaves history untouched (normal path)") {
    withFx("no-auto") { fx =>
      val id = "delegate-format-noauto"
      val parentId = s"format-repair-parent-$id"
      val transcript = List(
        Message(MessageRole.User, Left("brief"), timestamp = 1L),
        Message(MessageRole.Assistant, Left("halfway"), timestamp = 2L)
      )
      val detail =
        "trigger=failed-event; errorType=LlmFailed; family=format-rejected; raw: " +
          "HTTP 400 invalid request: unknown parameter 'foo'"
      for
        _ <- seedFrozen(fx, id, transcript, detail)
        cmds <- Ref.of[IO, List[AgentCommand]](Nil)
        liveRef <- fx.system.spawn(mkCmdLoop(cmds), s"fmt-noauto-child-$id")
        _ <- fx.resources.agentRegistry.update(
          _ + (id -> AgentRecord(id, liveRef, AgentKind.Delegate, parentId, None))
        )
        res <- DelegateWakeLeg.wake(fx.resources, None, id, "", "format-repair-spec")
        _ = assert(res.isRight, s"wake still admitted on the normal path: $res")
        got <- awaitCommands(cmds)(_.exists(_.isInstanceOf[AgentCommand.UserInput]))
        saved <- fx.sessionStore.loadMessagesForSession(id)
      yield
        assert(
          !got.exists(_.isInstanceOf[AgentCommand.ReplaceMessages]),
          s"unrepairable history must not be rewritten in memory: $got"
        )
        assert(
          got.exists(_.isInstanceOf[AgentCommand.UserInput]),
          s"normal wake must still enqueue the resume input: $got"
        )
        assertEquals(saved.size, 2, s"unrepairable history must not be rewritten on disk: $saved")
        assertEquals(saved.head.content, Left("brief"))
        assertEquals(saved(1).content, Left("halfway"))
    }
  }
end FormatRepairWakeSpec
