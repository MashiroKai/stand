package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.shared.killgate.KillPermit

/**
 * **等卡暂停的接线面**（O-12：转人工卡 → 暂停在飞子代理 → 人点「继续」解除）。
 *
 * 钉死的行为：
 *  - 卡挂出来（`Escalated(cardId)` 非空）⇒ 证据包 `children` 里的会话被暂停；
 *  - 人点「动手」（`onApprove`）⇒ 动作**恰好执行一次**，且本卡暂停被解除；
 *  - 人点「继续等」/没人点 ⇒ **保持暂停**（不自动恢复——没人决定就不动，裁定 O-3）；
 *  - 卡面未装配（`Escalated("")`）⇒ 不暂停任何人（否则等待永无人能解）。
 */
class KillGatePauseWiringSpec extends FunSuite:

  private val ladder = List(KillPermit.Action.CancelInflight, KillPermit.Action.TransportAbort)

  private def suspect(children: List[String]): KillGate.Suspect =
    KillGate.Suspect(
      suspectId = "p-1",
      sessionId = "p-1",
      kind = "Delegate",
      suspicion = KillGate.Suspicion.Stuck,
      requestedLadder = ladder,
      evidence = io.circe.JsonObject.fromIterable(
        List("children" -> io.circe.Json.fromString(children.mkString(",")))
      )
    )

  private def reset(): Unit =
    KillGate.clearJudge()
    KillGate.clearCard()
    KillGate.SegmentLedger.clear()
    nebflow.shared.killgate.JudgeVerdictLedger.clear()
    nebflow.shared.killgate.KillCardLedger.clear()
    KillGatePauses.clear()

  private val escalateJudge = new KillGateJudge.Face:
    def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
      IO.pure("""{"decision":"escalate_human","reason":"human should decide"}""")

  test("a card pauses the in-flight children; the human's 'act' executes once and releases the pause") {
    reset()
    val performed = new java.util.concurrent.atomic.AtomicInteger(0)
    val port = new KillGate.Port:
      def perform(action: KillPermit.Action, suspectId: String, permit: KillPermit.Permit): IO[Unit] =
        IO(performed.incrementAndGet()).void
    KillGate.setJudge(escalateJudge)
    KillGate.setCard(
      new KillGate.CardFace:
        def escalate(
          s: KillGate.Suspect,
          l: List[KillPermit.Action],
          reason: String,
          onApprove: (String, String) => IO[Unit]
        ): IO[String] =
          // 模拟「卡挂出来之后人立刻点了动手」：真实链路里 hub 记「已答卡」之后才交票
          // （C2 第 3 条），这里照实登记一次。
          IO(nebflow.shared.killgate.KillCardLedger.markAnswered("card-wire-1")) *>
            onApprove("card-wire-1", "user:kill-gate-card") *>
            IO.pure("card-wire-1")
    )
    val outcome = KillGate.request(suspect(List("child-w1", "child-w2")), ladder, Some(port)).unsafeRunSync()
    assertEquals(outcome, KillGate.Outcome.Escalated("card-wire-1"))
    assertEquals(performed.get(), 1, "exactly one action on approval (never two)")
    assert(
      !KillGatePauses.isPaused("child-w1"),
      s"approval releases this card's pause; paused=${KillGatePauses.pausedSessionIds} byCard=${KillGatePauses.pausedBy("kill-gate:p-1")}"
    )
    assert(!KillGatePauses.isPaused("child-w2"))
    reset()
  }

  test("negative control: a card nobody clicks keeps the children paused (no auto-resume, no action)") {
    reset()
    val performed = new java.util.concurrent.atomic.AtomicInteger(0)
    val port = new KillGate.Port:
      def perform(action: KillPermit.Action, suspectId: String, permit: KillPermit.Permit): IO[Unit] =
        IO(performed.incrementAndGet()).void
    KillGate.setJudge(escalateJudge)
    KillGate.setCard(
      new KillGate.CardFace:
        def escalate(
          s: KillGate.Suspect,
          l: List[KillPermit.Action],
          reason: String,
          onApprove: (String, String) => IO[Unit]
        ): IO[String] = IO.pure("card-wire-2") // 从不调用 onApprove
    )
    val outcome = KillGate.request(suspect(List("child-w3")), ladder, Some(port)).unsafeRunSync()
    assertEquals(outcome, KillGate.Outcome.Escalated("card-wire-2"))
    assertEquals(performed.get(), 0, "等卡 = 零动作")
    assert(KillGatePauses.isPaused("child-w3"), "nobody clicked ⇒ the child stays paused")
    reset()
  }

  test("negative control: without a card face nothing is paused (an unsolvable wait would hang forever)") {
    reset()
    KillGate.setJudge(escalateJudge)
    KillGate.clearCard()
    val outcome = KillGate.request(suspect(List("child-w4")), ladder, None).unsafeRunSync()
    assertEquals(outcome, KillGate.Outcome.Escalated(""))
    assert(!KillGatePauses.isPaused("child-w4"), "no card ⇒ no pause (nobody could ever click resume)")
    reset()
  }

  test("negative control: a judge pass pauses nobody (pass is zero action, zero human notification)") {
    reset()
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
          IO.pure("""{"decision":"pass","reason":"fine"}""")
    )
    assertEquals(KillGate.request(suspect(List("child-w5")), ladder, None).unsafeRunSync(), KillGate.Outcome.Allowed)
    assert(!KillGatePauses.isPaused("child-w5"))
    reset()
  }
