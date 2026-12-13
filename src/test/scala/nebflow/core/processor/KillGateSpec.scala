package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.JsonObject
import munit.FunSuite
import nebflow.shared.killgate.KillPermit
import nebflow.shared.killgate.KillPermit.{Action, Cause}

/**
 * kill-gate P1 许可证与出口的**运行期断言**（design §2.2 L-4）。
 *
 * 编译器能保证「每个破坏性原语都收到了一张票」，但**保证不了这张票是这张、给这件事、没过
 * 期、没用过**——那是运行期语义，本 spec 就是它的正控/负控：
 *
 *  - 单次使用（复用 ⇒ `AlreadyUsed`）；
 *  - 绑定 `suspectId + action`（不匹配 ⇒ `ActionMismatch`/`SuspectMismatch`）；
 *  - 60s 失效（过期 ⇒ `Expired`）；
 *  - 严格模式（缺省）拒绝即抛；宽松模式拒绝 ⇒ 记 ERROR 并**跳过动作**（绝不带病动手）；
 *  - 端口未装配 ⇒ 零动作（fail-safe「只触发」）；
 *  - `request` 在判官腿未装配时一律 `Triggered`（P1 形态，P2 只替换判官分支）。
 *
 * 还有一条**封闭枚举**断言：`Cause` 只有三个成员（作者 2026-12-12 裁定，写死）。
 */
class KillGateSpec extends FunSuite:
  private val now = 1_000_000L

  private def permitOf(action: Action = Action.StopChild, suspect: String = "s-1"): KillPermit.Permit =
    KillPermit.detectorKill(suspect, action, "spec", now)

  test("a permit is single-use: the second consume is rejected") {
    val p = permitOf()
    assertEquals(p.consume(Action.StopChild, "s-1", now), Right(()))
    assertEquals(p.consume(Action.StopChild, "s-1", now), Left(KillPermit.Rejection.AlreadyUsed))
  }

  test("a permit is bound to its action (a StopChild permit cannot stop in-flight LLM work)") {
    val p = permitOf()
    assertEquals(p.consume(Action.CancelInflight, "s-1", now), Left(KillPermit.Rejection.ActionMismatch))
    // 校验失败不消耗：动作对上了仍然能用
    assertEquals(p.consume(Action.StopChild, "s-1", now), Right(()))
  }

  test("a permit is bound to its suspect id") {
    val p = permitOf()
    assertEquals(p.consume(Action.StopChild, "s-2", now), Left(KillPermit.Rejection.SuspectMismatch))
  }

  test("a permit expires 60s after issuance") {
    val p = permitOf()
    assertEquals(
      p.consume(Action.StopChild, "s-1", now + KillPermit.DefaultTtlMs + 1),
      Left(KillPermit.Rejection.Expired)
    )
    val q = permitOf()
    assertEquals(q.consume(Action.StopChild, "s-1", now + KillPermit.DefaultTtlMs), Right(()))
  }

  test("cause is a closed enum of exactly six lifecycle teardown causes (3 + rulings 2026-12-13 1/3 + ②)") {
    assertEquals(
      Cause.values.map(_.toString).toSet,
      Set(
        "SessionDeleted",
        "ParentSessionDeleted",
        "DispatcherTurnFinished",
        // 作者 2026-12-13 裁定（1/3）：两处确定性收尾归入 lifecycle，封闭枚举随之扩两员。
        "ScheduleWindowClosed",
        "ChildTerminalReap",
        // 作者 2026-12-13 裁定（②，P4 起点）：死体收殓/硬事实终态化——无嫌疑人可问的收尾。
        "DeadBodySettled"
      )
    )
  }

  test("deadBodySettled keeps the settle reason on the permit (it replaces the judge's verdict)") {
    val p = KillPermit.deadBodySettled("s-7", Action.FreezeSession, "error-family freeze: LlmTransient", now)
    assertEquals(p.source, KillPermit.Source.Lifecycle)
    assertEquals(p.id, "lifecycle-DeadBodySettled-FreezeSession-s-7")
    assert(p.auditFields.exists((k, v) => k == "reason" && v.contains("error-family freeze")), p.auditFields.toString)
  }

  test("human and lifecycle permits keep their authorizing party on the audit line") {
    val human = KillPermit.human("card-9", "kai", "s-1", Action.CancelSession, now)
    assertEquals(human.source, KillPermit.Source.Human)
    assert(human.auditFields.contains("source" -> "human"), human.auditFields.toString)
    assert(human.auditFields.exists((k, v) => k == "reason" && v.contains("card-9")), human.auditFields.toString)

    val teardown = KillPermit.retiredTeardown("s-1", now)
    assertEquals(teardown.source, KillPermit.Source.Lifecycle)
    assertEquals(teardown.action, Action.StopChild)
    assert(teardown.auditFields.contains("source" -> "lifecycle"), teardown.auditFields.toString)
  }

  test("execute in strict mode raises on a rejected permit and performs nothing") {
    val performed = new java.util.concurrent.atomic.AtomicInteger(0)
    val port = new KillGate.Port:
      def perform(action: Action, suspectId: String, permit: KillPermit.Permit): IO[Unit] =
        IO(performed.incrementAndGet()).void
    val p = permitOf()
    intercept[IllegalStateException] {
      KillGate.execute(p, Action.CancelInflight, "s-1", Some(port), now).unsafeRunSync()
    }
    assertEquals(performed.get(), 0, "a rejected permit must never reach the port")
  }

  test("execute in lenient mode logs and skips instead of acting (prod posture)") {
    val performed = new java.util.concurrent.atomic.AtomicInteger(0)
    val port = new KillGate.Port:
      def perform(action: Action, suspectId: String, permit: KillPermit.Permit): IO[Unit] =
        IO(performed.incrementAndGet()).void
    val p = permitOf()
    val prev = sys.props.get("nebflow.killgate.strict")
    sys.props.update("nebflow.killgate.strict", "false")
    try
      assertEquals(
        KillGate.execute(p, Action.CancelInflight, "s-1", Some(port), now).attempt.unsafeRunSync(),
        Right(())
      )
    finally
      prev match
        case Some(v) => sys.props.update("nebflow.killgate.strict", v)
        case None => sys.props.remove("nebflow.killgate.strict")
    assertEquals(performed.get(), 0, "lenient mode must skip the action, not perform it")
  }

  test("execute with a matching permit performs exactly one action and consumes the ticket") {
    val performed = new java.util.concurrent.atomic.AtomicInteger(0)
    val port = new KillGate.Port:
      def perform(action: Action, suspectId: String, permit: KillPermit.Permit): IO[Unit] =
        IO(performed.incrementAndGet()).void
    val p = permitOf()
    KillGate.execute(p, Action.StopChild, "s-1", Some(port), now).unsafeRunSync()
    assertEquals(performed.get(), 1)
    // 第二次用同一张票 ⇒ 拒绝（严格模式抛）
    intercept[IllegalStateException] {
      KillGate.execute(p, Action.StopChild, "s-1", Some(port), now).unsafeRunSync()
    }
    assertEquals(performed.get(), 1)
  }

  test("execute with no port assembled is a fail-safe: zero action, no error") {
    val p = permitOf()
    assertEquals(KillGate.execute(p, Action.StopChild, "s-1", None, now).unsafeRunSync(), ())
  }

  test("execute against a failing port logs kill-gate-exec result=failed and still rethrows (no swallowed kill)") {
    val port = new KillGate.Port:
      def perform(action: Action, suspectId: String, permit: KillPermit.Permit): IO[Unit] =
        IO.raiseError(new RuntimeException("port exploded"))
    val p = permitOf()
    val err = intercept[RuntimeException] {
      KillGate.execute(p, Action.StopChild, "s-1", Some(port), now).unsafeRunSync()
    }
    assertEquals(err.getMessage, "port exploded")
    // 票已被消费（动作确实尝试过），失败**不**回滚票——重复执行必须仍被 AlreadyUsed 拦住。
    assertEquals(p.consume(Action.StopChild, "s-1", now), Left(KillPermit.Rejection.AlreadyUsed))
  }

  test("request without a judge leg only triggers (zero action, zero notification)") {
    val suspect = KillGate.Suspect(
      suspectId = "s-1",
      sessionId = "s-1",
      kind = "Delegate",
      suspicion = KillGate.Suspicion.Stuck,
      requestedLadder = List(Action.CancelInflight, Action.StopChild),
      evidence = JsonObject.empty
    )
    assertEquals(KillGate.request(suspect, suspect.requestedLadder).unsafeRunSync(), KillGate.Outcome.Triggered)
  }
