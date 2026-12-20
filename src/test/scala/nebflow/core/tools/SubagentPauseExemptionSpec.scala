package nebflow.core.tools

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import scala.concurrent.duration.*
import nebflow.core.processor.KillGatePauses

/**
 * **「暂停不判死」口径之一**：子代理被 kill-gate 卡暂停时，120s 活性窗不成立
 * （作者裁定 O-12 / design §8.2.2；2026-12-13 放行单第 1 项）。
 *
 * 正控：暂停中的子代理零帧、活性窗到期 ⇒ **不判死**、不 Stop、不补 failed 面板帧；
 * 负控：同一条件下去掉暂停 ⇒ 照旧判死（`subagent-never-started`）。
 */
class SubagentPauseExemptionSpec extends FunSuite:

  private val budgetKey = "nebflow.subagent.startBudgetMs"
  private val pauseStore = "nebflow.killgate.pauseStore"

  private def withFastBudget[A](ms: Long)(body: => A): A =
    val prevB = sys.props.get(budgetKey)
    val prevS = sys.props.get(pauseStore)
    val dir = os.temp.dir(prefix = "subagent-pause")
    sys.props(budgetKey) = ms.toString
    sys.props(pauseStore) = (dir / "pauses.json").toString
    KillGatePauses.clear()
    try body
    finally
      KillGatePauses.clear()
      prevB.fold(sys.props.remove(budgetKey))(v => sys.props(budgetKey) = v)
      prevS.fold(sys.props.remove(pauseStore))(v => sys.props(pauseStore) = v)

  private def harness(childId: String) =
    val started = cats.effect.Deferred.unsafe[IO, Unit]
    val done = cats.effect.Deferred.unsafe[IO, Option[String]]
    val stops = new java.util.concurrent.atomic.AtomicInteger(0)
    val panelDone = new java.util.concurrent.atomic.AtomicInteger(0)
    val result = SubagentPrimitives.awaitResult(
      started,
      done,
      childId,
      stopChild = _ => IO(stops.incrementAndGet()).void,
      emitPanelDone = IO(panelDone.incrementAndGet()).void
    )
    (started, done, stops, panelDone, result)

  test("negative control first: an UNPAUSED child that never emits a frame is judged dead at the window") {
    withFastBudget(120) {
      val (_, _, stops, panelDone, result) = harness("child-not-paused")
      val out = result.unsafeRunSync()
      assert(out.isLeft, "an unpaused silent child must be judged dead")
      assert(out.swap.toOption.exists(_.message.contains(SubagentPrimitives.NeverStartedToken)))
      assertEquals(stops.get(), 1, "the dead child is stopped exactly once")
      assertEquals(panelDone.get(), 1, "and its panel row gets the terminal frame")
    }
  }

  test("O-12 positive control: a PAUSED child is never judged dead — it waits for the human's resume") {
    withFastBudget(120) {
      val (started, done, stops, panelDone, result) = harness("child-paused")
      KillGatePauses.pause(List("child-paused"), "card-p")
      val fiber = result.start.unsafeRunSync()
      // 活性窗（120ms）已过：暂停中的子代理必须还在等，不得判死。
      // 真信号：与 400ms 截止竞速——若被误判死，fiber 会先完成；超时则证明仍在等待。
      val beforeResume = IO.race(fiber.joinWithNever, IO.sleep(400.millis)).unsafeRunSync()
      assert(beforeResume.isRight, s"paused child must stay waiting past the liveness window, got $beforeResume")
      assertEquals(stops.get(), 0, "a paused child must not be stopped (pause is not a kill)")
      assertEquals(panelDone.get(), 0, "and no false 'never started' terminal frame")

      // 人点「继续」之后照常继续：允许它正常出帧并走完成腿。
      KillGatePauses.resume("card-p").unsafeRunSync()
      started.complete(()).unsafeRunSync()
      done.complete(Some("final text")).unsafeRunSync()
      val out = IO.race(fiber.joinWithNever, IO.sleep(2.seconds)).unsafeRunSync()
      assertEquals(out, Left(Right("final text")), "after resume the ordinary completion path applies")
      assertEquals(stops.get(), 0)
    }
  }
