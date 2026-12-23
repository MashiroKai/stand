package nebflow.core.tools

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.usertodo.{UserTodoHooks, UserTodoStore}

import java.util.concurrent.atomic.AtomicReference

/**
 * UserTodo 工具定向测试（用户待办批 2026-12-23）：动作面（create/list/get/update/
 * complete/cancel）、必填与自愈错误、来源注入（bot 名 + 会话）、dueAt 归一、
 * 广播帧单点。仓文件 = os.temp.dir 隔离（EventTaskE2ESpec 同款夹具），经
 * `storeOverride` 测试缝注入，不触真实数据根。
 */
class UserTodoToolSpec extends CatsEffectSuite:

  private def tmpStore(): (os.Path, UserTodoStore) =
    val dir = os.temp.dir(prefix = "usertodo-tool-spec-")
    (dir, new UserTodoStore(dir / "user-todos.json"))

  private def ctx(session: String = "sess-todo-1", bot: String = "Nebula"): ToolContext =
    ToolContext(projectRoot = "/tmp", sessionId = Some(session), sessionName = Some(bot))

  private def mkInput(fields: (String, Json)*): io.circe.JsonObject =
    io.circe.JsonObject.fromIterable(fields)

  test("create without title fails with self-healing error") {
    val (dir, store) = tmpStore()
    UserTodoTool.storeOverride = Some(store)
    UserTodoTool.call(mkInput("action" -> "create".asJson), ctx()).map {
      case Left(err) => assert(err.message.contains("title"))
      case other => fail(s"expected Left, got $other")
    }
  }

  test("create stamps source (bot + session) and broadcasts changed frame") {
    val (dir, store) = tmpStore()
    UserTodoTool.storeOverride = Some(store)
    val frame = new AtomicReference[Option[Json]](None)
    UserTodoHooks.register(j => IO { frame.set(Some(j)); () })
    val input = mkInput(
      "title" -> "轮换 GitHub token".asJson,
      "detail" -> "旧 token 明天过期".asJson,
      "dueAt" -> Json.fromLong(1_800_000_000_000L)
    )
    for
      res <- UserTodoTool.call(input, ctx())
      all <- store.listAll()
    yield
      assert(res.toOption.exists(_.startsWith("Todo created")))
      assertEquals(all.size, 1)
      val todo = all.head
      assertEquals(todo.title, "轮换 GitHub token")
      assertEquals(todo.sourceBot, Some("Nebula"))
      assertEquals(todo.sourceSession, Some("sess-todo-1"))
      assertEquals(todo.dueAt, Some(1_800_000_000_000L))
      val f = frame.get()
      assert(f.isDefined, "broadcast frame should be emitted")
      assertEquals(f.get.hcursor.downField("type").as[String].toOption, Some("userTodosChanged"))
      // 全局钩子复位（munit 单类内串行；防泄漏到同 JVM 的其他 spec）。
      UserTodoHooks.register(_ => IO.unit)
      UserTodoTool.storeOverride = None
  }

  test("dueAt in seconds is normalized to ms; garbage string rejected with guidance") {
    val (dir, store) = tmpStore()
    UserTodoTool.storeOverride = Some(store)
    for
      res1 <- UserTodoTool.call(mkInput("title" -> "a".asJson, "dueAt" -> Json.fromLong(1_800_000_000L)), ctx())
      res2 <- UserTodoTool.call(mkInput("title" -> "b".asJson, "dueAt" -> "tomorrow".asJson), ctx())
      all <- store.listAll()
    yield
      assert(res1.isRight)
      assertEquals(all.find(_.title == "a").flatMap(_.dueAt), Some(1_800_000_000_000L))
      assert(res2.left.toOption.exists(_.message.contains("epoch ms")))
      assertEquals(all.count(_.title == "b"), 0)
  }

  test("complete / cancel transitions and list filter output") {
    val (dir, store) = tmpStore()
    UserTodoTool.storeOverride = Some(store)
    for
      created <- UserTodoTool.call(mkInput("title" -> "确认发布 beta.3".asJson), ctx())
      _ <- UserTodoTool.call(mkInput("title" -> "无用条目".asJson), ctx())
      all0 <- store.listAll()
      // displayOrder：open 新→旧 —— 按题选 id，不依赖 head 顺序。
      targetId = all0.find(_.title == "确认发布 beta.3").map(_.id).getOrElse(fail("seed missing"))
      otherId = all0.find(_.title == "无用条目").map(_.id).getOrElse(fail("seed missing"))
      done <- UserTodoTool.call(mkInput("action" -> "complete".asJson, "id" -> targetId.asJson), ctx())
      doneList <- UserTodoTool.call(mkInput("action" -> "list".asJson, "status" -> "done".asJson), ctx())
      cancelled <- UserTodoTool.call(mkInput("action" -> "cancel".asJson, "id" -> otherId.asJson), ctx())
      openList <- UserTodoTool.call(mkInput("action" -> "list".asJson), ctx())
    yield
      assert(done.toOption.exists(_.startsWith("Done")))
      assert(doneList.toOption.exists(_.contains("确认发布 beta.3")))
      assert(cancelled.toOption.exists(_.startsWith("Cancelled")))
      assert(openList.toOption.exists(_.contains("No matching todos.")))
      assertEquals(UserTodoTool.summarizeResult(mkInput("action" -> "complete".asJson), done.toOption.get), "completed")
  }

  test("update patches fields and reopening a done todo flips it back to open") {
    val (dir, store) = tmpStore()
    UserTodoTool.storeOverride = Some(store)
    for
      _ <- UserTodoTool.call(mkInput("title" -> "原题".asJson, "detail" -> "旧详情".asJson), ctx())
      all0 <- store.listAll()
      id = all0.head.id
      _ <- UserTodoTool.call(mkInput("action" -> "complete".asJson, "id" -> id.asJson), ctx())
      upd <- UserTodoTool.call(
        mkInput("action" -> "update".asJson, "id" -> id.asJson, "title" -> "新题".asJson, "detail" -> "".asJson),
        ctx()
      )
      all1 <- store.listAll()
    yield
      assert(upd.toOption.exists(_.startsWith("Updated")))
      val t = all1.find(_.id == id).get
      assertEquals(t.title, "新题")
      assertEquals(t.status.wire, "open") // update 打在 done 上 = 重新打开
      assertEquals(t.detail, None)
  }

  test("unknown action and unknown status fail with enumerable guidance") {
    val (dir, store) = tmpStore()
    UserTodoTool.storeOverride = Some(store)
    for
      res1 <- UserTodoTool.call(mkInput("action" -> "nope".asJson), ctx())
      res2 <- UserTodoTool.call(mkInput("action" -> "list".asJson, "status" -> "later".asJson), ctx())
    yield
      assert(res1.left.toOption.exists(_.message.contains("Unknown action")))
      assert(res2.left.toOption.exists(_.message.contains("Unknown status")))
  }
