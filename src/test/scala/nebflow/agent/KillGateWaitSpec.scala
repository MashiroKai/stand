package nebflow.agent

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import scala.concurrent.duration.*

/**
 * **kill-gate 等卡 = 独立等待类型**（design §8.2.1，审稿 A；作者 2026-12-13 放行单第 2 项）。
 *
 * 钉死的不变式：
 *  - 缺省 `deadline = None` ⇒ **永不超时**，永远不自动放行/拒绝（裁定 O-3）；
 *  - `Some(ms)` ⇒ 到期**只提醒一次**（`StillWaiting`），之后继续无界等待；
 *  - 绝不复用权限等待的 600s deny 定时器（`permissionWaitTimeoutMs` 与本原语物理无关）。
 */
class KillGateWaitSpec extends FunSuite:

  private val propKey = "nebflow.killgate.wait.timeoutMs"
  private val envKey = "NEBFLOW_KILLGATE_WAIT_TIMEOUT_MS"

  private def withTimeoutProp[A](v: Option[String])(body: => A): A =
    val prev = sys.props.get(propKey)
    v match
      case Some(x) => sys.props(propKey) = x
      case None => sys.props.remove(propKey)
    try body
    finally
      prev match
        case Some(x) => sys.props(propKey) = x
        case None => sys.props.remove(propKey)

  test("default is unbounded: no deadline ⇒ the wait never times out and never decides on its own") {
    withTimeoutProp(None) {
      assertEquals(AgentCore.killGateWaitTimeoutMs, 0L)
      assertEquals(AgentCore.killGateWaitDeadline, None)

      val deferred = cats.effect.Deferred.unsafe[IO, Boolean]
      val remind = IO.unit
      // 负控：没有答案时，300ms 之后它**仍在等**（不返回 StillWaiting、更不 deny）。
      val probe = IO
        .race(
          AgentCore.awaitKillGateDecision(deferred, AgentCore.killGateWaitDeadline, remind),
          IO.sleep(300.millis)
        )
        .unsafeRunSync()
      assert(probe.isRight, "an unbounded kill-gate wait must not resolve by itself")

      // 正控：人真的答了 ⇒ 如实返回 Decided(true)。
      deferred.complete(true).unsafeRunSync()
      assertEquals(
        IO.race(
          AgentCore.awaitKillGateDecision(deferred, None, remind),
          IO.sleep(1.second)
        ).unsafeRunSync(),
        Left(AgentCore.KillGateWaitOutcome.Decided(true))
      )
    }
  }

  test("an explicit deadline only reminds: StillWaiting, then it keeps waiting (never auto-release)") {
    withTimeoutProp(Some("40")) {
      assertEquals(AgentCore.killGateWaitTimeoutMs, 40L)
      assertEquals(AgentCore.killGateWaitDeadline, Some(40L))

      val deferred = cats.effect.Deferred.unsafe[IO, Boolean]
      val reminders = new java.util.concurrent.atomic.AtomicInteger(0)
      val remind = IO(reminders.incrementAndGet()).void

      // 到期只提醒：StillWaiting(afterMs) 之后继续等（同一次调用里不再返回）。
      val outcome = IO
        .race(
          AgentCore.awaitKillGateDecision(deferred, Some(40L), remind),
          IO.sleep(300.millis)
        )
        .unsafeRunSync()
      assertEquals(outcome, Right(()), "StillWaiting must continue waiting instead of releasing the session")
      assertEquals(reminders.get(), 1, "exactly one reminder per deadline")

      // 迟到回答照常生效（提醒不是决策）。
      deferred.complete(false).unsafeRunSync()
      assertEquals(
        IO.race(AgentCore.awaitKillGateDecision(deferred, Some(40L), remind), IO.sleep(1.second)).unsafeRunSync(),
        Left(AgentCore.KillGateWaitOutcome.Decided(false)),
        "a late answer still decides; a reminder never does"
      )
    }
  }

  test("negative control: a zero/negative timeout value is treated as unbounded (defensive)") {
    withTimeoutProp(Some("0")) {
      assertEquals(AgentCore.killGateWaitTimeoutMs, 0L, "0 (the shipped default) must mean 'never'")
      assertEquals(AgentCore.killGateWaitDeadline, None)
    }
    withTimeoutProp(Some("-5")) {
      assertEquals(AgentCore.killGateWaitTimeoutMs, 0L, "negative is filtered out, not used as a deadline")
    }
  }
