package nebflow.core.eventtask

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.SessionStore
import nebflow.core.tools.{EventTaskTool, ScheduleTool, ToolContext}
import nebflow.shared.PathUtil

/**
 * #5168 自动任务按 Bot 隔离 —— 工具面回归。
 * 覆盖 Schedule / EventTask 的 list / get / create / pause / resume / cancel / edit：
 * 每个 action 在跨 Bot 访问时不可见或被拒，且同 Bot 操作正常；upsert(name) 不跨 Bot 覆盖。
 */
class EventTaskBotIsolationSpec extends CatsEffectSuite:

  private val root: os.Path = os.pwd / "target" / "test-event-task-bot-isolation-tools"
  private val originalRoot: os.Path = PathUtil.dataRoot

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  private final case class Env(
    store: EventTaskStore,
    sessions: SessionStore,
    sr: nebflow.core.AgentRuntimePort,
    dir: os.Path
  )

  private def newEnv(name: String): IO[Env] =
    val dir = root / name
    for
      _ <- IO.blocking {
        os.remove.all(dir)
        os.makeDir.all(dir)
        PathUtil.setDataRoot(dir / "data")
      }
      _ <- EventTaskTestSupport.writeBots(dir / "data")
      sessions = SessionStore(dir / "sessions", dir / "tasks")
      _ <- EventTaskTestSupport.createBotSessions(sessions)
      store = new EventTaskStore(dir / "event-tasks")
    yield Env(store, sessions, EventTaskTestSupport.stubRuntime(store, sessions), dir)

  private def ctxFor(env: Env, sessionId: String, botId: Option[String] = None): ToolContext =
    ToolContext(
      projectRoot = env.dir.toString,
      sessionId = Some(sessionId),
      botId = botId,
      sharedResources = Some(env.sr)
    )

  private def createTask(
    ctx: ToolContext,
    content: String,
    name: String,
    triggerAt: Long
  ): IO[Either[nebflow.core.tools.ToolError, String]] =
    EventTaskTool.call(
      io.circe.JsonObject(
        "action" -> Json.fromString("create"),
        "kind" -> Json.fromString("scheduled"),
        "content" -> Json.fromString(content),
        "name" -> Json.fromString(name),
        "triggerAt" -> Json.fromLong(triggerAt)
      ),
      ctx
    )

  test("create/list/get/edit/cancel/pause/resume are isolated per bot (tools)"):
    val now = System.currentTimeMillis()
    for
      env <- newEnv("tools-matrix")
      ctxA = ctxFor(env, "sess-a", Some("bot-a"))
      ctxB = ctxFor(env, "sess-b", Some("bot-b"))
      ctxDefault = ctxFor(env, "sess-default", Some("bot-default"))
      // Same name intentionally: upsert must stay inside the creating bot's scope.
      resA <- createTask(ctxA, "A task", "routine", now + 3_600_000L)
      resB <- createTask(ctxB, "B task", "routine", now + 3_600_000L)
      all <- env.store.listAll()
      taskA = all.find(_.content == "A task").getOrElse(fail("A task missing"))
      taskB = all.find(_.content == "B task").getOrElse(fail("B task missing"))
      _ = assertEquals(all.count(_.name.contains("routine")), 2, "same-name tasks in different bots must coexist")
      _ = assertEquals(taskA.botId, Some("bot-a"))
      _ = assertEquals(taskB.botId, Some("bot-b"))
      // list: each bot sees only its own task (both tool faces)
      listA <- ScheduleTool.call(io.circe.JsonObject("action" -> Json.fromString("list")), ctxA)
      listB <- EventTaskTool.call(io.circe.JsonObject("action" -> Json.fromString("list")), ctxB)
      listD <- EventTaskTool.call(io.circe.JsonObject("action" -> Json.fromString("list")), ctxDefault)
      // get: foreign id is not found (ScheduleTool)
      getAAsB <- ScheduleTool.call(
        io.circe.JsonObject("action" -> Json.fromString("get"), "id" -> Json.fromString(taskA.id)),
        ctxB
      )
      getAAsA <- ScheduleTool.call(
        io.circe.JsonObject("action" -> Json.fromString("get"), "id" -> Json.fromString(taskA.id)),
        ctxA
      )
      // edit: foreign id rejected and content unchanged
      editAsB <- ScheduleTool.call(
        io.circe.JsonObject(
          "action" -> Json.fromString("edit"),
          "id" -> Json.fromString(taskA.id),
          "content" -> Json.fromString("hijacked")
        ),
        ctxB
      )
      afterEdit <- env.store.findById(taskA.id)
      // cancel: foreign id rejected (ScheduleTool + EventTaskTool), task still alive
      cancelAsB <- ScheduleTool.call(
        io.circe.JsonObject("action" -> Json.fromString("cancel"), "id" -> Json.fromString(taskA.id)),
        ctxB
      )
      cancelEvAsB <- EventTaskTool.call(
        io.circe.JsonObject("action" -> Json.fromString("cancel"), "id" -> Json.fromString(taskA.id)),
        ctxB
      )
      afterCancelAsB <- env.store.findById(taskA.id)
      // pause: foreign rejected; owner succeeds
      pauseAsB <- EventTaskTool.call(
        io.circe.JsonObject("action" -> Json.fromString("pause"), "id" -> Json.fromString(taskA.id)),
        ctxB
      )
      pauseAsA <- EventTaskTool.call(
        io.circe.JsonObject("action" -> Json.fromString("pause"), "id" -> Json.fromString(taskA.id)),
        ctxA
      )
      afterPauseA <- env.store.findById(taskA.id)
      // resume: foreign rejected; owner succeeds
      resumeAsB <- EventTaskTool.call(
        io.circe.JsonObject("action" -> Json.fromString("resume"), "id" -> Json.fromString(taskA.id)),
        ctxB
      )
      afterResumeAsB <- env.store.findById(taskA.id)
      resumeAsA <- EventTaskTool.call(
        io.circe.JsonObject("action" -> Json.fromString("resume"), "id" -> Json.fromString(taskA.id)),
        ctxA
      )
      afterResumeA <- env.store.findById(taskA.id)
      // cancel: owner succeeds, foreign still cannot touch afterwards
      cancelAsA <- EventTaskTool.call(
        io.circe.JsonObject("action" -> Json.fromString("cancel"), "id" -> Json.fromString(taskA.id)),
        ctxA
      )
      afterCancelA <- env.store.findById(taskA.id)
      // legacy unattributed task (no botId) belongs to the default bot only
      legacy = taskA.copy(
        id = "legacy-default",
        botId = None,
        targetSessionId = "sess-default",
        title = "legacy",
        content = "legacy"
      )
      _ <- env.store.create(legacy)
      listDefaultAfter <- EventTaskTool.call(io.circe.JsonObject("action" -> Json.fromString("list")), ctxDefault)
      listAAfter <- EventTaskTool.call(io.circe.JsonObject("action" -> Json.fromString("list")), ctxA)
    yield
      assert(resA.isRight, resA.toString)
      assert(resB.isRight, resB.toString)
      assert(listA.toOption.exists(_.contains(s"[${taskA.id}]")), listA.toString)
      assert(!listA.toOption.exists(_.contains(s"[${taskB.id}]")), s"bot-a list leaked bot-b task: $listA")
      assert(listB.toOption.exists(_.contains(s"[${taskB.id}]")), listB.toString)
      assert(!listB.toOption.exists(_.contains(s"[${taskA.id}]")), s"bot-b list leaked bot-a task: $listB")
      assert(listD.toOption.contains("No event tasks."), s"default bot must not see bot-a/b tasks: $listD")
      assert(getAAsB.isLeft, s"cross-bot get must fail: $getAAsB")
      assert(getAAsA.exists(_.contains("A task")), getAAsA.toString)
      assert(editAsB.isLeft, s"cross-bot edit must fail: $editAsB")
      assertEquals(afterEdit.map(_.content), Some("A task"), "cross-bot edit must not change content")
      assert(cancelAsB.isLeft && cancelEvAsB.isLeft, s"cross-bot cancel must fail: $cancelAsB / $cancelEvAsB")
      assertEquals(afterCancelAsB.map(_.status), Some(EventTaskStatus.Running))
      assert(pauseAsB.isLeft, s"cross-bot pause must fail: $pauseAsB")
      assert(pauseAsA.isRight, s"owner pause must succeed: $pauseAsA")
      assertEquals(afterPauseA.map(_.status), Some(EventTaskStatus.Paused))
      assert(resumeAsB.isLeft, s"cross-bot resume must fail: $resumeAsB")
      assertEquals(afterResumeAsB.map(_.status), Some(EventTaskStatus.Paused), "foreign resume must leave paused state")
      assert(resumeAsA.isRight, s"owner resume must succeed: $resumeAsA")
      assertEquals(afterResumeA.map(_.status), Some(EventTaskStatus.Running))
      assert(cancelAsA.isRight, s"owner cancel must succeed: $cancelAsA")
      assertEquals(afterCancelA.map(_.status), Some(EventTaskStatus.Completed))
      assert(listDefaultAfter.toOption.exists(_.contains("[legacy-default]")), listDefaultAfter.toString)
      assert(listAAfter.toOption.exists(_.contains(s"[${taskA.id}]")), listAAfter.toString)
      assert(
        !listAAfter.toOption.exists(_.contains("[legacy-default]")),
        s"legacy default-bot task leaked to bot-a: $listAAfter"
      )
      assert(!listAAfter.toOption.exists(_.contains(s"[${taskB.id}]")), s"bot-a list leaked bot-b task: $listAAfter")
      assert(
        !listDefaultAfter.toOption.exists(_.contains(s"[${taskB.id}]")),
        s"default list leaked bot-b task: $listDefaultAfter"
      )

  test("tool scope resolves from the session when ctx.botId is absent (bot session meta fallback)"):
    val now = System.currentTimeMillis()
    for
      env <- newEnv("tools-session-fallback")
      // botId omitted on the ToolContext: SessionMeta.botId of sess-b must scope the call.
      ctxBBySession = ctxFor(env, "sess-b", None)
      _ <- createTask(ctxBBySession, "B by session", "sess-routine", now + 3_600_000L)
      tasks <- env.store.listAll()
      taskB = tasks.find(_.content == "B by session").getOrElse(fail("task missing"))
      listA <- EventTaskTool.call(
        io.circe.JsonObject("action" -> Json.fromString("list")),
        ctxFor(env, "sess-a", Some("bot-a"))
      )
      listB <- EventTaskTool.call(io.circe.JsonObject("action" -> Json.fromString("list")), ctxBBySession)
      cancelAsA <- EventTaskTool.call(
        io.circe.JsonObject("action" -> Json.fromString("cancel"), "id" -> Json.fromString(taskB.id)),
        ctxFor(env, "sess-a", Some("bot-a"))
      )
    yield
      assertEquals(taskB.botId, Some("bot-b"))
      assert(!listA.toOption.exists(_.contains(s"[${taskB.id}]")), s"session-derived task leaked: $listA")
      assert(listB.toOption.exists(_.contains(s"[${taskB.id}]")), s"session fallback scope failed: $listB")
      assert(cancelAsA.isLeft, s"cross-bot cancel via session scope must fail: $cancelAsA")
