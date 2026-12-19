package nebflow.gateway.ws

import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.SessionStore
import nebflow.core.eventtask.{
  EventTask,
  EventTaskKind,
  EventTaskSource,
  EventTaskStatus,
  EventTaskStore,
  EventTriggerSpec
}
import nebflow.core.task.FileTaskStore
import nebflow.gateway.{GatewaySessionStore, WebSocketRoutes}
import nebflow.llm.ModelCandidate
import nebflow.service.ConfigService
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * #5168 自动任务按 Bot 隔离 —— WS 面回归。
 * listEventTasks 按请求者 Bot 过滤（sessionId 为准，伪造 botId 不越权）；
 * createEventTask 拒绝 botId/目标会话不一致并归属目标会话 Bot；
 * update / toggle / delete / fireNow 跨 Bot 被拒且原任务保持不变，本 Bot 正常。
 */
class WsEventTaskBotIsolationSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val root: os.Path = os.pwd / "target" / "test-ws-eventtask-bot-isolation"
  private val originalRoot: os.Path = PathUtil.dataRoot

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  private final case class Harness(
    routes: WebSocketRoutes,
    sessions: SessionStore,
    tasks: EventTaskStore,
    frames: Ref[IO, List[Json]]
  ):

    def send(frame: Json): IO[Unit] =
      routes.handleMessagePublic(frame.noSpaces, j => frames.update(_ :+ j))

  private def newHarness(name: String): IO[Harness] =
    val dir = root / name
    for
      _ <- IO.blocking {
        os.remove.all(dir)
        os.makeDir.all(dir)
        PathUtil.setDataRoot(dir / "data")
      }
      _ <- nebflow.core.eventtask.EventTaskTestSupport.writeBots(dir / "data")
      sessions = SessionStore(dir / "sessions", dir / "tasks")
      _ <- nebflow.core.eventtask.EventTaskTestSupport.createBotSessions(sessions)
      tasks = new EventTaskStore(dir / "event-tasks")
      resources = SharedResources(
        llm = null,
        dispatcher = null,
        sessionStore = sessions,
        projectRoot = os.pwd,
        thinkingConfigRef = Ref.unsafe[IO, ThinkingConfig](ThinkingConfig()),
        rateLimiter = null,
        fileChangeTracker = null,
        contextWindow = 100_000,
        agentLibrary = null,
        taskStore = FileTaskStore,
        historyArchiver = null,
        fileLockManager = null,
        sessionModelOverrides = Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
        providerRegistry = null,
        healthMonitor = null,
        actorSystem = null,
        voiceMutedRef = Ref.unsafe[IO, Boolean](false),
        friendService = None,
        eventTaskStore = tasks,
        eventTaskService = None
      )
      configRef <- Ref.of[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty)))
      routes = new WebSocketRoutes(
        wsb = null,
        sessionService = null,
        agentService = null,
        configService = ConfigService,
        configRef = configRef,
        rateLimiter = null,
        tokenRef = Ref.unsafe[IO, String]("test-token"),
        sessions = GatewaySessionStore.unsafeCreate(),
        fileChangeTracker = null,
        sessionStore = sessions,
        wsHub = null,
        mcpManager = null,
        sharedResources = resources
      )
      frames <- Ref.of[IO, List[Json]](Nil)
    yield Harness(routes, sessions, tasks, frames)

  private def errorFrame(frames: List[Json], msgType: String): Option[Json] =
    frames.reverse.find { f =>
      val c = f.hcursor
      c.get[String]("type").toOption.contains("error") && c.get[String]("msgType").toOption.contains(msgType)
    }

  private def frameOfType(frames: List[Json], typ: String): Option[Json] =
    frames.reverse.find(_.hcursor.get[String]("type").toOption.contains(typ))

  private def taskFrame(frames: List[Json], typ: String): Option[Json] =
    frameOfType(frames, typ).map(_.hcursor.downField("task").focus.getOrElse(Json.Null))

  private def mkTask(
    id: String,
    title: String,
    targetSid: String,
    botId: Option[String],
    now: Long
  ): EventTask =
    EventTask.create(
      title = title,
      content = title,
      targetSessionId = targetSid,
      kind = EventTaskKind.Scheduled,
      triggerSpec = EventTriggerSpec.Scheduled(now + 3_600_000L),
      source = EventTaskSource.System,
      now = now,
      id = id,
      botId = botId
    )

  test(
    "createEventTask attributes to target session's bot, rejects bot/session mismatch, and reroutes unknown target inside the bot"
  ):
    val now = System.currentTimeMillis()
    for
      h <- newHarness("create-scope")
      // owner matches target session -> created with owner bot-a
      _ <- h.send(
        Json.obj(
          "type" -> "createEventTask".asJson,
          "title" -> "Bot A task".asJson,
          "content" -> "Bot A task".asJson,
          "kind" -> "scheduled".asJson,
          "triggerAt" -> (now + 3_600_000L).asJson,
          "sessionId" -> "sess-a".asJson,
          "targetSessionId" -> "sess-a".asJson,
          "botId" -> "bot-a".asJson
        )
      )
      createdFrames <- h.frames.get
      // mismatch: botId=bot-a but target session belongs to bot-b -> rejected, nothing stored
      _ <- h.send(
        Json.obj(
          "type" -> "createEventTask".asJson,
          "title" -> "Forged".asJson,
          "content" -> "Forged".asJson,
          "kind" -> "scheduled".asJson,
          "triggerAt" -> (now + 3_600_000L).asJson,
          "sessionId" -> "sess-b".asJson,
          "targetSessionId" -> "sess-b".asJson,
          "botId" -> "bot-a".asJson
        )
      )
      mismatchFrames <- h.frames.get
      afterMismatch <- h.tasks.listAll()
      // unknown target + botId=bot-b -> resolves to bot-b's own session, owned by bot-b
      _ <- h.send(
        Json.obj(
          "type" -> "createEventTask".asJson,
          "title" -> "B rerouted".asJson,
          "content" -> "B rerouted".asJson,
          "kind" -> "scheduled".asJson,
          "triggerAt" -> (now + 3_600_000L).asJson,
          "sessionId" -> "missing-session".asJson,
          "targetSessionId" -> "missing-session".asJson,
          "botId" -> "bot-b".asJson
        )
      )
      reroutedFrames <- h.frames.get
      stored <- h.tasks.listAll()
    yield
      val created =
        taskFrame(createdFrames, "eventTaskCreated").getOrElse(fail(s"missing eventTaskCreated: $createdFrames"))
      assertEquals(created.hcursor.get[String]("botId").toOption, Some("bot-a"))
      assertEquals(created.hcursor.get[String]("targetSessionId").toOption, Some("sess-a"))
      val err = errorFrame(mismatchFrames, "createEventTask").getOrElse(fail(s"mismatch must error: $mismatchFrames"))
      assert(err.hcursor.get[String]("message").toOption.exists(_.contains("does not match")), err.noSpaces)
      assert(!afterMismatch.exists(_.title == "Forged"), "mismatched create must not be persisted")
      val rerouted =
        taskFrame(reroutedFrames, "eventTaskCreated").getOrElse(fail(s"missing rerouted create: $reroutedFrames"))
      assertEquals(rerouted.hcursor.get[String]("botId").toOption, Some("bot-b"))
      assertEquals(rerouted.hcursor.get[String]("targetSessionId").toOption, Some("sess-b"))
      assertEquals(stored.map(_.title).toSet, Set("Bot A task", "B rerouted"))

  test("listEventTasks is scoped to requester bot; sessionId authoritative over forged botId"):
    val now = System.currentTimeMillis()
    for
      h <- newHarness("list-scope")
      _ <- h.tasks.create(mkTask("t-a", "A task", "sess-a", Some("bot-a"), now))
      _ <- h.tasks.create(mkTask("t-b", "B task", "sess-b", Some("bot-b"), now))
      _ <- h.tasks.create(mkTask("t-d", "Default task", "sess-default", Some("bot-default"), now))
      // bot-a view with its own session
      _ <- h.send(
        Json.obj("type" -> "listEventTasks".asJson, "sessionId" -> "sess-a".asJson, "botId" -> "bot-a".asJson)
      )
      fA <- h.frames.get
      // forged botId=bot-b on a bot-a session -> session wins, still only bot-a tasks
      _ <- h.send(
        Json.obj("type" -> "listEventTasks".asJson, "sessionId" -> "sess-a".asJson, "botId" -> "bot-b".asJson)
      )
      fForged <- h.frames.get
      // bot-b view
      _ <- h.send(
        Json.obj("type" -> "listEventTasks".asJson, "sessionId" -> "sess-b".asJson, "botId" -> "bot-b".asJson)
      )
      fB <- h.frames.get
      // default bot view
      _ <- h.send(Json.obj("type" -> "listEventTasks".asJson, "sessionId" -> "sess-default".asJson))
      fD <- h.frames.get
    yield
      def ids(frames: List[Json]): List[String] =
        frameOfType(frames, "eventTaskList")
          .flatMap(_.hcursor.downField("tasks").as[List[Json]].toOption)
          .getOrElse(Nil)
          .flatMap(_.hcursor.get[String]("id").toOption)
      assertEquals(ids(fA), List("t-a"))
      assertEquals(
        frameOfType(fA, "eventTaskList").flatMap(_.hcursor.get[String]("botId").toOption),
        Some("bot-a")
      )
      assertEquals(ids(fForged), List("t-a"), "forged botId must not widen the session's scope")
      assertEquals(ids(fB), List("t-b"))
      assertEquals(ids(fD), List("t-d"))

  test("update / toggle / delete / fireNow across bots rejected and leave task untouched; owner succeeds"):
    val now = System.currentTimeMillis()
    for
      h <- newHarness("mutations-scope")
      _ <- h.tasks.create(mkTask("t-a", "A task", "sess-a", Some("bot-a"), now))
      // every mutation attempted by bot-b against bot-a's task
      _ <- h.send(
        Json.obj(
          "type" -> "updateEventTask".asJson,
          "id" -> "t-a".asJson,
          "title" -> "hijacked".asJson,
          "sessionId" -> "sess-b".asJson,
          "botId" -> "bot-b".asJson
        )
      )
      _ <- h.send(
        Json.obj(
          "type" -> "toggleEventTask".asJson,
          "id" -> "t-a".asJson,
          "sessionId" -> "sess-b".asJson,
          "botId" -> "bot-b".asJson
        )
      )
      _ <- h.send(
        Json.obj(
          "type" -> "deleteEventTask".asJson,
          "id" -> "t-a".asJson,
          "sessionId" -> "sess-b".asJson,
          "botId" -> "bot-b".asJson
        )
      )
      _ <- h.send(
        Json.obj(
          "type" -> "fireEventTaskNow".asJson,
          "id" -> "t-a".asJson,
          "sessionId" -> "sess-b".asJson,
          "botId" -> "bot-b".asJson
        )
      )
      crossFrames <- h.frames.get
      afterCross <- h.tasks.findById("t-a")
      // owner bot-a: update succeeds
      _ <- h.send(
        Json.obj(
          "type" -> "updateEventTask".asJson,
          "id" -> "t-a".asJson,
          "title" -> "renamed".asJson,
          "sessionId" -> "sess-a".asJson,
          "botId" -> "bot-a".asJson
        )
      )
      updateFrames <- h.frames.get
      // owner toggle pause -> resume
      _ <- h.send(
        Json.obj(
          "type" -> "toggleEventTask".asJson,
          "id" -> "t-a".asJson,
          "sessionId" -> "sess-a".asJson,
          "botId" -> "bot-a".asJson
        )
      )
      pauseFrames <- h.frames.get
      afterPause <- h.tasks.findById("t-a")
      _ <- h.send(
        Json.obj(
          "type" -> "toggleEventTask".asJson,
          "id" -> "t-a".asJson,
          "sessionId" -> "sess-a".asJson,
          "botId" -> "bot-a".asJson
        )
      )
      afterResume <- h.tasks.findById("t-a")
      // owner fireNow
      _ <- h.send(
        Json.obj(
          "type" -> "fireEventTaskNow".asJson,
          "id" -> "t-a".asJson,
          "sessionId" -> "sess-a".asJson,
          "botId" -> "bot-a".asJson
        )
      )
      fireFrames <- h.frames.get
      afterFire <- h.tasks.findById("t-a")
      // owner delete
      _ <- h.send(
        Json.obj(
          "type" -> "deleteEventTask".asJson,
          "id" -> "t-a".asJson,
          "sessionId" -> "sess-a".asJson,
          "botId" -> "bot-a".asJson
        )
      )
      deleteFrames <- h.frames.get
      afterDelete <- h.tasks.findById("t-a")
    yield
      assert(errorFrame(crossFrames, "updateEventTask").isDefined, s"cross-bot update must error: $crossFrames")
      assert(errorFrame(crossFrames, "toggleEventTask").isDefined, s"cross-bot toggle must error: $crossFrames")
      assert(errorFrame(crossFrames, "deleteEventTask").isDefined, s"cross-bot delete must error: $crossFrames")
      assert(errorFrame(crossFrames, "fireEventTaskNow").isDefined, s"cross-bot fire must error: $crossFrames")
      assertEquals(afterCross.map(_.title), Some("A task"), "cross-bot update must not change title")
      assertEquals(
        afterCross.map(_.status),
        Some(EventTaskStatus.Running),
        "cross-bot mutations must not change status"
      )
      assertEquals(afterCross.flatMap(_.lastFiredAt), None, "cross-bot fire must not stamp lastFiredAt")
      assertEquals(
        taskFrame(updateFrames, "eventTaskUpdated").flatMap(_.hcursor.get[String]("title").toOption),
        Some("renamed")
      )
      assertEquals(afterPause.map(_.status), Some(EventTaskStatus.Paused))
      assertEquals(afterResume.map(_.status), Some(EventTaskStatus.Running))
      assert(taskFrame(pauseFrames, "eventTaskUpdated").isDefined)
      assert(afterFire.flatMap(_.lastFiredAt).isDefined, "owner fireNow must stamp lastFiredAt")
      assert(taskFrame(fireFrames, "eventTaskUpdated").isDefined)
      assert(frameOfType(deleteFrames, "eventTaskDeleted").isDefined)
      assertEquals(afterDelete, None)
