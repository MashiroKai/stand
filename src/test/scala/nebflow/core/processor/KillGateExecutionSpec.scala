package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.shared.killgate.KillCardLedger
import nebflow.shared.killgate.KillPermit
import nebflow.shared.killgate.KillPermit.Action

/**
 * kill-gate P2 / C5：**真实执行点**验票的接线测试（不是 KillGateSpec 那种单元层端口）。
 *
 * 这里钉的是「原语自己的实现里动手之前恰好消费一次票」：
 *  - `LlmRuntimePort.cancelInflightFor` / `transportAbortFor`：票被拒（换对象 / 复用 / 过期）
 *    ⇒ **动作不发生**（底层 runtime 计数不增）；严格模式抛错。
 *  - `BgTaskRegistry.reclaimSession`：同一口径（回收链在验票之后）。
 *  - `KillCardLedger`：带 cardId 的 human 票必须在台账里确为已答卡，否则拒绝执行（C2）。
 *
 * 负控都落在真实执行点上（C5 第 3 条），不是只在 `KillGate.execute` 的单元层。
 */
class KillGateExecutionSpec extends FunSuite:

  private final class CountingRuntime extends nebflow.core.LlmRuntime:
    val cancels = new java.util.concurrent.atomic.AtomicInteger(0)
    val aborts = new java.util.concurrent.atomic.AtomicInteger(0)
    def inflightFor(sessionId: String): IO[Int] = IO.pure(0)
    def inflightCount: IO[Int] = IO.pure(0)
    def cancelAllInflightSync(): Unit = ()

    def cancelInflightFor(sessionId: String, permit: KillPermit.Permit): IO[Int] =
      IO(cancels.incrementAndGet())

    def transportAbortFor(sessionId: String, permit: KillPermit.Permit): IO[Int] =
      IO(aborts.incrementAndGet())

  private def withRuntime[A](body: CountingRuntime => A): A =
    val runtime = new CountingRuntime
    nebflow.core.LlmRuntimePort.set(runtime)
    try body(runtime)
    // 还原生产注册面（**不是** clear）：端口是全局单例，clear 会让同 JVM 里后续 spec
    // 的 `inflightFor` 全读成 0（实测：看门狗类④ 被误判成类①，L3 误开火）。
    // 触碰 `LlmInterface` 对象即完成自我注册（interface.scala 的对象初始化点）。
    finally nebflow.core.LlmRuntimePort.set(nebflow.llm.LlmInterface)

  test("cancelInflightFor consumes the permit at the real execution point and cancels once") {
    withRuntime { runtime =>
      val p = KillPermit.detectorKill("s-1", Action.CancelInflight, "spec")
      assertEquals(nebflow.core.LlmRuntimePort.cancelInflightFor("s-1", p).unsafeRunSync(), 1)
      assertEquals(runtime.cancels.get(), 1)
    }
  }

  test("negative control: a permit for another session does not cancel anything (action must not happen)") {
    withRuntime { runtime =>
      val p = KillPermit.detectorKill("s-1", Action.CancelInflight, "spec")
      intercept[IllegalStateException] {
        nebflow.core.LlmRuntimePort.cancelInflightFor("s-2", p).unsafeRunSync()
      }
      assertEquals(runtime.cancels.get(), 0, "a rejected permit must not reach the runtime")
    }
  }

  test("negative control: reusing the same permit a second time cancels nothing") {
    withRuntime { runtime =>
      val p = KillPermit.detectorKill("s-1", Action.TransportAbort, "spec")
      nebflow.core.LlmRuntimePort.transportAbortFor("s-1", p).unsafeRunSync()
      assertEquals(runtime.aborts.get(), 1)
      intercept[IllegalStateException] {
        nebflow.core.LlmRuntimePort.transportAbortFor("s-1", p).unsafeRunSync()
      }
      assertEquals(runtime.aborts.get(), 1, "one permit = one action")
    }
  }

  test("negative control: an expired permit bypasses the runtime") {
    withRuntime { runtime =>
      val old = KillPermit.detectorKill("s-1", Action.TransportAbort, "spec", nowMs = 1L)
      intercept[IllegalStateException] {
        nebflow.core.LlmRuntimePort.transportAbortFor("s-1", old).unsafeRunSync()
      }
      assertEquals(runtime.aborts.get(), 0)
    }
  }

  test("BgTaskRegistry.reclaimSession verifies the permit before reclaiming (expired permit raises)") {
    val old = KillPermit.detectorKill("s-1", Action.StopChild, "spec", nowMs = 1L)
    intercept[IllegalStateException] {
      nebflow.core.tools.BgTaskRegistry
        .reclaimSession(Some("s-1"), _ => IO.unit, "root", old)
        .unsafeRunSync()
    }
  }

  test("C2: a human permit whose card is not an answered card is rejected") {
    KillCardLedger.clear()
    val p = KillPermit.human("card-77", "kai", "s-1", Action.CancelSession, System.currentTimeMillis())
    intercept[IllegalStateException] {
      KillGate.consume(p, Action.CancelSession, "s-1").unsafeRunSync()
    }
    // 人真的答过这张卡之后，同一张票（未过期、未消费）才能执行
    KillCardLedger.markAnswered("card-77")
    assertEquals(KillGate.checkAndConsume(p, Action.CancelSession, "s-1").unsafeRunSync(), true)
    KillCardLedger.clear()
  }

  test("C2: a user command (no card) carries a real actor but needs no card answer") {
    val p = KillPermit.humanCommand("ws:deleteSession:s-1", "s-1", Action.CancelSession, "deleted by user")
    assertEquals(p.cardId, None)
    assertEquals(KillGate.checkAndConsume(p, Action.CancelSession, "s-1").unsafeRunSync(), true)
    assert(p.auditFields.contains("clickedBy" -> "ws:deleteSession:s-1"), p.auditFields.toString)
  }

  test("R2: an agent-sourced permit is auditable as agent (initiator recorded, never human)") {
    val p = KillPermit.agent("session-abc", "s-1", Action.CancelSession, "agent_control cancel")
    assertEquals(p.source, KillPermit.Source.Agent)
    assert(p.auditFields.contains("source" -> "agent"), p.auditFields.toString)
    assert(p.auditFields.contains("initiator" -> "session-abc"), p.auditFields.toString)
    assertEquals(KillGate.checkAndConsume(p, Action.CancelSession, "s-1").unsafeRunSync(), true)
  }

  test("C3: Rejection carries the unknown-card reason for the audit trail") {
    assertEquals(KillPermit.Rejection.valueOf("UnknownCard"), KillPermit.Rejection.UnknownCard)
  }
