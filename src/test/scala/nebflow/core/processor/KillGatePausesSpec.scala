package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import scala.concurrent.duration.*

/**
 * **O-12 等卡暂停台账**的接线测试（作者裁定 2026-12-13「先补齐 P2 留空 4 项」第 1/2 项）。
 *
 * 正控：暂停后 `awaitResumed` 真的停住，人点「继续」（resume）才放行；
 * 负控：没暂停的会话零等待、解除一张卡不能顶掉另一张卡、落盘/重建形态可核。
 */
class KillGatePausesSpec extends FunSuite:

  private val storeKey = "nebflow.killgate.pauseStore"

  private def withStore(body: os.Path => Unit): Unit =
    val dir = os.temp.dir(prefix = "kg-pauses")
    val store = dir / "kill-gate-pauses.json"
    val prev = sys.props.get(storeKey)
    sys.props(storeKey) = store.toString
    try
      KillGatePauses.clear()
      body(store)
    finally
      KillGatePauses.clear()
      prev match
        case Some(v) => sys.props(storeKey) = v
        case None => sys.props.remove(storeKey)

  test("pause blocks the next LLM dispatch and resume frees exactly that card's sessions") {
    withStore { _ =>
      val added = KillGatePauses.pause(List("child-a", "child-b"), "card-1")
      assertEquals(added.sorted, List("child-a", "child-b"))
      assert(KillGatePauses.isPaused("child-a"))
      assertEquals(KillGatePauses.pausedBy("card-1").sorted, List("child-a", "child-b"))

      // 负控：暂停中的会话，awaitResumed 必须**停住**（1 秒内不返回）。
      val blocked = IO.race(KillGatePauses.awaitResumed("child-a"), IO.sleep(300.millis)).unsafeRunSync()
      assert(blocked.isRight, "a paused session must NOT pass the dispatch stop point until resumed")

      // 正控：人点「继续」⇒ 闸打开、台账清空。
      val freed = KillGatePauses.resume("card-1").unsafeRunSync()
      assertEquals(freed.sorted, List("child-a", "child-b"))
      assert(!KillGatePauses.isPaused("child-a"))
      assertEquals(
        IO.race(KillGatePauses.awaitResumed("child-a"), IO.sleep(1.second)).unsafeRunSync(),
        Left(()),
        "after resume the dispatch stop point must pass immediately"
      )
    }
  }

  test("negative control: two cards on one session are counted — the first resume does not release it") {
    withStore { _ =>
      KillGatePauses.pause(List("child-x"), "card-A")
      KillGatePauses.pause(List("child-x"), "card-B")
      assertEquals(KillGatePauses.resume("card-A").unsafeRunSync(), Nil, "card-A alone must not free the session")
      assert(KillGatePauses.isPaused("child-x"), "still held by card-B")
      assertEquals(KillGatePauses.resume("card-B").unsafeRunSync(), List("child-x"), "the last card releases it")
      assert(!KillGatePauses.isPaused("child-x"))
    }
  }

  test("negative control: an empty card id pauses nobody (no card = nobody to click resume)") {
    withStore { _ =>
      assertEquals(KillGatePauses.pause(List("s1"), ""), Nil)
      assert(!KillGatePauses.isPaused("s1"))
      assert(KillGatePauses.pausedSessionIds.isEmpty)
    }
  }

  test("restart keeps the paused state: the pause set is persisted and rebuilt by restore") {
    withStore { store =>
      KillGatePauses.pause(List("child-r1", "child-r2"), "card-R")
      assert(os.exists(store), "the pause ledger must be on disk (a restart must not silently resume anyone)")
      val json = io.circe.parser.parse(os.read(store)).toOption.flatMap(_.asObject)
      assertEquals(json.flatMap(_("child-r1")).flatMap(_.asString), Some("card-R"))
      assertEquals(json.flatMap(_("child-r2")).flatMap(_.asString), Some("card-R"))

      // 模拟进程重启（内存清零、盘上仍在）⇒ boot 重建必须恢复原暂停态。
      KillGatePauses.forgetMemoryForTest()
      assert(!KillGatePauses.isPaused("child-r1"), "sanity: memory is empty after the simulated restart")
      val rebuilt = KillGatePauses.restoreFromDisk()
      assertEquals(rebuilt.sorted, List("child-r1", "child-r2"), "both paused sessions come back from disk")
      assertEquals(KillGatePauses.pausedBy("card-R").sorted, List("child-r1", "child-r2"))
      assertEquals(
        IO.race(KillGatePauses.awaitResumed("child-r1"), IO.sleep(200.millis)).unsafeRunSync().isRight,
        true,
        "a rebuilt session is STILL paused after the restart (it does not auto-resume)"
      )
    }
  }

  test("drop frees a session when it tears down (no leaked waiter)") {
    withStore { _ =>
      KillGatePauses.pause(List("child-d"), "card-D")
      KillGatePauses.drop("child-d").unsafeRunSync()
      assert(!KillGatePauses.isPaused("child-d"))
      assertEquals(IO.race(KillGatePauses.awaitResumed("child-d"), IO.sleep(1.second)).unsafeRunSync(), Left(()))
    }
  }
