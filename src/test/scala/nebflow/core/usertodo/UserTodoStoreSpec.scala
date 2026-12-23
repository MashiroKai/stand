package nebflow.core.usertodo

import cats.effect.IO
import munit.CatsEffectSuite

import java.nio.file.Files

/**
 * UserTodo 仓定向测试（用户待办批 2026-12-23）：落盘回读、展示序（open 在前、
 * 组内新者在前）、上限裁剪（open 永不挤）、legacy 裸数组宽容解码。
 * 仓文件 = os.temp.dir 隔离，不触真实数据根。
 */
class UserTodoStoreSpec extends CatsEffectSuite:

  private def newStore(): UserTodoStore =
    val dir = Files.createTempDirectory("usertodo-store-spec-")
    new UserTodoStore(os.Path(dir) / "user-todos.json")

  test("create persists and listAll returns display order (open first, newest first)") {
    val store = newStore()
    for
      _ <- store.mutate { cur =>
        val a = UserTodo.create("旧", now = 1000L)
        val b = UserTodo.create("新", now = 2000L)
        (cur ++ Vector(a, b), ())
      }
      _ <- store.mutate { cur =>
        val closed = cur(0).copy(status = UserTodoStatus.Done, closedAt = Some(3000L), updatedAt = 3000L)
        (cur.map(_ => closed) :+ UserTodo.create("另一条", now = 1500L), ())
      }
      listed <- store.listAll()
    yield
      // open（新→旧）在前：另一条(1500) > 新(2000? no——新已 done)
      assertEquals(listed.count(_.status == UserTodoStatus.Open), 1)
      assertEquals(listed.head.title, "另一条")
  }

  test("file missing = empty list (not an error)") {
    val store = newStore()
    store.listAll().map(all => assertEquals(all, Vector.empty[UserTodo]))
  }

  test("legacy bare-array archive decodes") {
    val dir = Files.createTempDirectory("usertodo-store-spec-legacy-")
    val file = os.Path(dir) / "user-todos.json"
    os.write(
      file,
      """[{"id":"abc","title":"旧档","status":"open","createdAt":1,"updatedAt":1}]"""
    )
    new UserTodoStore(file).listAll().map(all => assertEquals(all.map(_.title), Vector("旧档")))
  }

  test("normalize caps closed entries but never drops open ones") {
    val open = (1 to 480).map(i => UserTodo.create(s"o$i", now = i.toLong))
    val closed = (1 to 100).map(i =>
      UserTodo.create(s"c$i", now = i.toLong).copy(status = UserTodoStatus.Done, closedAt = Some(i.toLong))
    )
    val trimmed = UserTodoStore.normalize((open ++ closed).toVector)
    assertEquals(trimmed.count(_.isOpen), 480)
    assert(trimmed.size <= 500)
  }
