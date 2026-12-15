package nebflow.gateway.ws

import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.SessionStore
import nebflow.core.eventtask.{EventTask, EventTaskKind, EventTaskSource, EventTaskStore, EventTriggerSpec}
import nebflow.core.task.FileTaskStore
import nebflow.gateway.{GatewaySessionStore, WebSocketRoutes}
import nebflow.llm.ModelCandidate
import nebflow.service.ConfigService
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * 自动任务（EventTask）WS 缺陷修复批（2026-12-15）回归。
 *
 *  · 缺陷 2：createEventTask / updateEventTask 接受过去的 triggerAt（scheduled 且非 cron）
 *    ⇒ 必须回 error 帧且不落盘；cron / conditional 现有语义不变。
 *  · 缺陷 3：暂停态编辑 triggerAt 到 t2 后 resume 仍用旧 t1
 *    ⇒ update 后 nextTriggerAt 同步为 t2，resume 后仍为 t2；未编辑的暂停任务 resume 保持现状。
 *
 * 驱动真实 `WebSocketRoutes.handleMessagePublic` + 真实 EventTaskStore（磁盘落盘读数）。
 */
class WsEventTaskTriggerFixesSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val root: os.Path = os.pwd / "target" / "test-ws-eventtask-trigger-fixes"
  private val originalRoot: os.Path = PathUtil.dataRoot

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  private final case class Harness(
    routes: WebSocketRoutes,
    sessions: SessionStore,
    tasks: EventTaskStore,
    frames: Ref[IO, List[Json]],
    sid: String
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
      sessions = SessionStore(dir / "sessions", dir / "tasks")
      tasks = new EventTaskStore(dir / "event-tasks")
      meta <- sessions.getOrCreateSession(s"ev-sess-$name", s"ev-sess-$name").map(_._1)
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
    yield Harness(routes, sessions, tasks, frames, meta.id)

  private def errorFrame(frames: List[Json], msgType: String): Option[Json] =
    frames.reverse.find { f =>
      val c = f.hcursor
      c.get[String]("type").toOption.contains("error") && c.get[String]("msgType").toOption.contains(msgType)
    }

  private def frame(frames: List[Json], typ: String): Option[Json] =
    frames.reverse.find(_.hcursor.get[String]("type").toOption.contains(typ))

  // ── 缺陷 2：过去 triggerAt 拒绝 ────────────────────────────────────────────

  test("缺陷2 createEventTask 拒绝 scheduled 非 cron 的过去 triggerAt，回 error 帧且不落盘"):
    for
      h <- newHarness("create-past")
      now <- IO(System.currentTimeMillis())
      _ <- h.send(
        Json.obj(
          "type" -> "createEventTask".asJson,
          "title" -> "过去时间任务".asJson,
          "content" -> "不应创建".asJson,
          "kind" -> "scheduled".asJson,
          "triggerAt" -> (now - 5_000L).asJson,
          "targetSessionId" -> h.sid.asJson
        )
      )
      frames <- h.frames.get
      stored <- h.tasks.listAll()
    yield
      val err = errorFrame(frames, "createEventTask")
      assert(err.isDefined, s"必须回 error 帧（msgType=createEventTask），实际帧：$frames")
      assert(
        err.get.hcursor.get[String]("message").toOption.exists(_.contains("future")),
        s"错误信息应说明时间必须在未来：${err.get.noSpaces}"
      )
      assert(frame(frames, "eventTaskCreated").isEmpty, "被拒请求不得回 eventTaskCreated")
      assertEquals(stored, Nil, "被拒请求不得落盘")

  test("缺陷2 updateEventTask 拒绝 scheduled 非 cron 的过去 triggerAt，回 error 帧且不落盘"):
    val t1 = System.currentTimeMillis() + 3_600_000L
    for
      h <- newHarness("update-past")
      now <- IO(System.currentTimeMillis())
      task = EventTask.create(
        title = "待编辑任务",
        content = "原内容",
        targetSessionId = h.sid,
        kind = EventTaskKind.Scheduled,
        triggerSpec = EventTriggerSpec.Scheduled(t1),
        source = EventTaskSource.System,
        now = now,
        id = "ev-update-past"
      )
      created <- h.tasks.create(task)
      _ <- h.send(
        Json.obj(
          "type" -> "updateEventTask".asJson,
          "id" -> created.id.asJson,
          "triggerAt" -> (now - 5_000L).asJson
        )
      )
      frames <- h.frames.get
      stored <- h.tasks.findById(created.id)
    yield
      val err = errorFrame(frames, "updateEventTask")
      assert(err.isDefined, s"必须回 error 帧（msgType=updateEventTask），实际帧：$frames")
      assert(
        err.get.hcursor.get[String]("message").toOption.exists(_.contains("future")),
        s"错误信息应说明时间必须在未来：${err.get.noSpaces}"
      )
      assert(frame(frames, "eventTaskUpdated").isEmpty, "被拒更新不得回 eventTaskUpdated")
      assertEquals(stored.map(_.triggerSpec), Some(EventTriggerSpec.Scheduled(t1)), "被拒更新不得落盘")
      assertEquals(stored.map(_.revision), Some(0L), "被拒更新不得推进 revision")

  test("缺陷2 cron 现有语义不变：scheduled+cron 带过去 triggerAt 仍按 cron 计算未来触发"):
    for
      h <- newHarness("cron-unchanged")
      now <- IO(System.currentTimeMillis())
      _ <- h.send(
        Json.obj(
          "type" -> "createEventTask".asJson,
          "title" -> "cron任务".asJson,
          "content" -> "每分钟".asJson,
          "kind" -> "scheduled".asJson,
          "cron" -> "* * * * *".asJson,
          "triggerAt" -> (now - 5_000L).asJson,
          "targetSessionId" -> h.sid.asJson
        )
      )
      frames <- h.frames.get
      stored <- h.tasks.listAll()
    yield
      assert(errorFrame(frames, "createEventTask").isEmpty, s"cron 不应被过去 triggerAt 拒绝：$frames")
      val created = frame(frames, "eventTaskCreated").getOrElse(fail(s"缺少 eventTaskCreated：$frames"))
      val taskJson = created.hcursor.downField("task")
      assertEquals(taskJson.downField("triggerSpec").downField("cron").as[String].toOption, Some("* * * * *"))
      assert(taskJson.downField("nextTriggerAt").as[Long].toOption.exists(_ > now), "cron 下次触发必须是未来")
      assertEquals(stored.map(_.cronExpression), List(Some("* * * * *")))

  test("缺陷2 conditional 现有语义不变：带过去 triggerAt 仍被接受并落到 nextCheckAt"):
    for
      h <- newHarness("conditional-unchanged")
      now <- IO(System.currentTimeMillis())
      past = now - 5_000L
      _ <- h.send(
        Json.obj(
          "type" -> "createEventTask".asJson,
          "title" -> "条件任务".asJson,
          "content" -> "条件满足触发".asJson,
          "kind" -> "conditional".asJson,
          "triggerAt" -> past.asJson,
          "probeParam" -> "true".asJson,
          "targetSessionId" -> h.sid.asJson
        )
      )
      frames <- h.frames.get
      stored <- h.tasks.listAll()
    yield
      assert(errorFrame(frames, "createEventTask").isEmpty, s"conditional 不应被过去 triggerAt 拒绝：$frames")
      assertEquals(
        stored.map(_.triggerSpec).collect { case c: EventTriggerSpec.Conditional => c.nextCheckAt },
        List(past)
      )

  // ── 缺陷 3：暂停态编辑触发时间后恢复 ──────────────────────────────────────

  test("缺陷3 暂停态 updateEventTask 改 triggerAt 到 t2 后 resume，nextTriggerAt=t2（旧 t1 不生效）"):
    for
      h <- newHarness("paused-edit")
      now <- IO(System.currentTimeMillis())
      t1 = now + 3_600_000L
      t2 = now + 7_200_000L
      _ <- h.send(
        Json.obj(
          "type" -> "createEventTask".asJson,
          "title" -> "暂停编辑任务".asJson,
          "content" -> "E2E_PAUSED_EDIT".asJson,
          "kind" -> "scheduled".asJson,
          "triggerAt" -> t1.asJson,
          "targetSessionId" -> h.sid.asJson
        )
      )
      created <- h.frames.get.map(frame(_, "eventTaskCreated").getOrElse(fail("缺少 eventTaskCreated")))
      id = created.hcursor.downField("task").downField("id").as[String].toOption.get
      _ <- h.send(Json.obj("type" -> "toggleEventTask".asJson, "id" -> id.asJson))
      paused <- h.frames.get.map(frame(_, "eventTaskUpdated").getOrElse(fail("缺少 pause eventTaskUpdated")))
      _ = assertEquals(
        paused.hcursor.downField("task").downField("status").as[String].toOption,
        Some("paused"),
        "前置：任务必须已暂停"
      )
      _ <- h.send(Json.obj("type" -> "updateEventTask".asJson, "id" -> id.asJson, "triggerAt" -> t2.asJson))
      edited <- h.frames.get.map(frame(_, "eventTaskUpdated").getOrElse(fail("缺少 update eventTaskUpdated")))
      _ = assertEquals(
        edited.hcursor.downField("task").downField("nextTriggerAt").as[Long].toOption,
        Some(t2),
        "暂停态编辑后 nextTriggerAt 应同步为新 triggerAt t2"
      )
      _ <- h.send(Json.obj("type" -> "toggleEventTask".asJson, "id" -> id.asJson))
      resumedFrames <- h.frames.get
      resumed = resumedFrames.reverse
        .find(f =>
          f.hcursor.get[String]("type").toOption.contains("eventTaskUpdated") &&
            f.hcursor.downField("task").downField("status").as[String].toOption.contains("running")
        )
        .getOrElse(fail(s"缺少 resume eventTaskUpdated：$resumedFrames"))
      stored <- h.tasks.findById(id)
    yield
      assertEquals(resumed.hcursor.downField("task").downField("nextTriggerAt").as[Long].toOption, Some(t2))
      assertEquals(
        resumed.hcursor.downField("task").downField("triggerSpec").downField("triggerAt").as[Long].toOption,
        Some(t2)
      )
      assert(stored.flatMap(_.nextTriggerAt).contains(t2), s"落盘 nextTriggerAt 必须是 t2，实际：${stored.map(_.nextTriggerAt)}")
      assert(stored.flatMap(_.nextTriggerAt).exists(_ != t1), "旧 t1 不得生效")

  test("缺陷3 未编辑的暂停任务 resume 行为保持现状：沿用原 nextTriggerAt"):
    for
      h <- newHarness("paused-resume-unchanged")
      now <- IO(System.currentTimeMillis())
      t1 = now + 3_600_000L
      _ <- h.send(
        Json.obj(
          "type" -> "createEventTask".asJson,
          "title" -> "暂停未编辑任务".asJson,
          "content" -> "E2E_PAUSED_UNEDITED".asJson,
          "kind" -> "scheduled".asJson,
          "triggerAt" -> t1.asJson,
          "targetSessionId" -> h.sid.asJson
        )
      )
      created <- h.frames.get.map(frame(_, "eventTaskCreated").getOrElse(fail("缺少 eventTaskCreated")))
      id = created.hcursor.downField("task").downField("id").as[String].toOption.get
      _ <- h.send(Json.obj("type" -> "toggleEventTask".asJson, "id" -> id.asJson))
      _ <- h.frames.get.map(_ => ())
      _ <- h.send(Json.obj("type" -> "toggleEventTask".asJson, "id" -> id.asJson))
      resumedFrames <- h.frames.get
      resumed = resumedFrames.reverse
        .find(f =>
          f.hcursor.get[String]("type").toOption.contains("eventTaskUpdated") &&
            f.hcursor.downField("task").downField("status").as[String].toOption.contains("running")
        )
        .getOrElse(fail(s"缺少 resume eventTaskUpdated：$resumedFrames"))
      stored <- h.tasks.findById(id)
    yield
      assertEquals(resumed.hcursor.downField("task").downField("nextTriggerAt").as[Long].toOption, Some(t1))
      assertEquals(stored.flatMap(_.nextTriggerAt), Some(t1))

end WsEventTaskTriggerFixesSpec
