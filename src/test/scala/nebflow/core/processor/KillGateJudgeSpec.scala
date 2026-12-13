package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import munit.FunSuite
import nebflow.shared.killgate.{JudgeVerdictLedger, KillPermit}
import nebflow.shared.killgate.KillPermit.Action

/**
 * kill-gate P2 判官腿的接线测试（design §3.2–§3.4，验收意见 C3）。
 *
 * 正控 + 负控成对存在：判官恒 `pass` ⇒ 引擎**一次都不该动**；恒 `act` ⇒ 必须签发一张
 * 能用的判官票；恒不可用 ⇒ 必须转人工且**零动作**；同段第二拍 ⇒ **不调判官**（去重）。
 * 判官台账（C3）与卡面（C2）的错配各一条负控。
 */
class KillGateJudgeSpec extends FunSuite:

  private val ladder = List(Action.CancelInflight, Action.TransportAbort, Action.StopChild)

  private def suspect(evidence: (String, String)*): KillGate.Suspect =
    KillGate.Suspect(
      suspectId = "s-1",
      sessionId = "s-1",
      kind = "Delegate",
      suspicion = KillGate.Suspicion.Stuck,
      requestedLadder = ladder,
      evidence = io.circe.JsonObject.fromIterable(
        evidence.toList.map((k, v) => k -> Json.fromString(v))
      )
    )

  private def resetGate(): Unit =
    KillGate.clearJudge()
    KillGate.clearCard()
    KillGate.SegmentLedger.clear()
    JudgeVerdictLedger.clear()

  override def beforeEach(context: munit.BeforeEach): Unit = resetGate()

  // 同一 JVM 里后续 spec 的看门狗拍会读全局装配面：本 spec 用完必须还原（否则残留桩让
  // 别人的看门狗「零动作」，表现为莫名其妙的比较失败）。
  override def afterAll(): Unit = resetGate()

  // ── 判词解析（严格单行 JSON）──
  test("parse: pass / act / escalate / undecided / bad JSON") {
    assertEquals(
      KillGateJudge.parseVerdict("""{"decision":"pass","reason":"normal wait"}""", ladder).decision,
      KillGateJudge.Decision.Pass
    )
    val act = KillGateJudge.parseVerdict(
      """{"decision":"act","action":"TransportAbort","reason":"half-open"}""",
      ladder
    )
    assertEquals(act.decision, KillGateJudge.Decision.Act)
    assertEquals(act.action, Some(Action.TransportAbort))
    assert(!act.overreach)

    assertEquals(
      KillGateJudge.parseVerdict("""{"decision":"escalate_human","reason":"unsure"}""", ladder).decision,
      KillGateJudge.Decision.Escalate
    )
    assertEquals(
      KillGateJudge.parseVerdict("""{"decision":"undecided"}""", ladder).decision,
      KillGateJudge.Decision.Escalate
    )
    assertEquals(KillGateJudge.parseVerdict("not json at all", ladder).decision, KillGateJudge.Decision.Escalate)
    assertEquals(KillGateJudge.parseVerdict("", ladder).decision, KillGateJudge.Decision.Escalate)
    // 多话：只认第一行
    val multiline = KillGateJudge.parseVerdict(
      """{"decision":"pass","reason":"ok"}
        |this is extra chatter""".stripMargin,
      ladder
    )
    assertEquals(multiline.decision, KillGateJudge.Decision.Pass)
  }

  test("parse: an over-reaching act is clamped down to the ladder and flagged (judge-overreach)") {
    val v = KillGateJudge.parseVerdict(
      """{"decision":"act","action":"TerminalizeNode","reason":"gone"}""",
      ladder
    )
    assertEquals(v.decision, KillGateJudge.Decision.Act)
    assertEquals(v.action, Some(Action.StopChild), "must be clamped to the last ladder step at or below the request")
    assert(v.overreach)
  }

  test("parse: act without a usable action escalates instead of guessing") {
    assertEquals(
      KillGateJudge.parseVerdict("""{"decision":"act","reason":"why not"}""", ladder).decision,
      KillGateJudge.Decision.Escalate
    )
  }

  // ── request：三种判词 × 失败形态 ──
  test("judge pass means zero action and zero notification (Allowed)") {
    val calls = new java.util.concurrent.atomic.AtomicInteger(0)
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO(calls.incrementAndGet()).as("""{"decision":"pass","reason":"normal wait"}""")
    )
    val out = KillGate.request(suspect("toolName" -> "Bash"), ladder).unsafeRunSync()
    assertEquals(out, KillGate.Outcome.Allowed)
    assertEquals(calls.get(), 1)
  }

  test("judge act without a port hands back a judge permit that the verdict ledger authorizes") {
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO.pure("""{"decision":"act","action":"CancelInflight","reason":"hung"}""")
    )
    KillGate.request(suspect("toolName" -> "Bash"), ladder).unsafeRunSync() match
      case KillGate.Outcome.Authorized(action, permit) =>
        assertEquals(action, Action.CancelInflight)
        assertEquals(permit.source, KillPermit.Source.Judge)
        assert(permit.verdictId.isDefined)
        assert(JudgeVerdictLedger.authorizes(permit.verdictId.get, "s-1", Action.CancelInflight))
        // 执行处按这张票消费
        assertEquals(KillGate.checkAndConsume(permit, Action.CancelInflight, "s-1").unsafeRunSync(), true)
      case other => fail(s"expected Authorized, got $other")
  }

  test("judge act with a port executes exactly one action through the gate (Acted)") {
    val performed = new java.util.concurrent.atomic.AtomicInteger(0)
    val port = new KillGate.Port:
      def perform(action: Action, suspectId: String, permit: KillPermit.Permit): IO[Unit] =
        IO(performed.incrementAndGet()).void
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO.pure("""{"decision":"act","action":"StopChild","reason":"done"}""")
    )
    KillGate.request(suspect("toolName" -> "Bash"), ladder, Some(port)).unsafeRunSync() match
      case KillGate.Outcome.Acted(action, _) =>
        assertEquals(action, Action.StopChild)
        assertEquals(performed.get(), 1)
      case other => fail(s"expected Acted, got $other")
  }

  test("negative control: an unavailable judge escalates with ZERO action") {
    val performed = new java.util.concurrent.atomic.AtomicInteger(0)
    val port = new KillGate.Port:
      def perform(action: Action, suspectId: String, permit: KillPermit.Permit): IO[Unit] =
        IO(performed.incrementAndGet()).void
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO.raiseError(new RuntimeException("small-llm 429"))
    )
    assertEquals(
      KillGate.request(suspect("toolName" -> "Bash"), ladder, Some(port)).unsafeRunSync(),
      KillGate.Outcome.Escalated("")
    )
    assertEquals(performed.get(), 0, "a failed judge must never kill anything")
  }

  test("dedup: the same segment asks the judge exactly once and the second hit never calls it") {
    val calls = new java.util.concurrent.atomic.AtomicInteger(0)
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO(calls.incrementAndGet()).as("""{"decision":"pass","reason":"normal"}""")
    )
    val s = suspect("toolName" -> "Bash", "turnStartedAt" -> "1700")
    assertEquals(KillGate.request(s, ladder).unsafeRunSync(), KillGate.Outcome.Allowed)
    KillGate.request(s, ladder).unsafeRunSync() match
      case KillGate.Outcome.Deduplicated(key, prior) =>
        assert(key.contains("tool|Bash"), key)
        assertEquals(prior, "pass")
      case other => fail(s"expected Deduplicated, got $other")
    assertEquals(calls.get(), 1, "the second hit in the same segment must not call the judge")
  }

  test("dedup: a new tool call in the same session is a new segment (judge asked again)") {
    val calls = new java.util.concurrent.atomic.AtomicInteger(0)
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO(calls.incrementAndGet()).as("""{"decision":"pass","reason":"normal"}""")
    )
    KillGate.request(suspect("toolName" -> "Bash", "turnStartedAt" -> "1"), ladder).unsafeRunSync()
    KillGate.request(suspect("toolName" -> "Read", "turnStartedAt" -> "1"), ladder).unsafeRunSync()
    assertEquals(calls.get(), 2)
  }

  test("no judge leg assembled is the fail-safe: Triggered, zero action") {
    assertEquals(KillGate.request(suspect(), ladder).unsafeRunSync(), KillGate.Outcome.Triggered)
  }

  test("R1: session kick semantics — judge absent + escalateWhenJudgeAbsent ⇒ Escalated (never zero action)") {
    // 作者裁定 R1「判官不可用按 O-13 出卡」：会话踢是用户可感知的动作，判官腿没装配
    // 不许静默零动作。卡面也没装配时仍 Escalated("")（escalate 自己落审计行）。
    assertEquals(
      KillGate.request(suspect(), ladder, escalateWhenJudgeAbsent = true).unsafeRunSync(),
      KillGate.Outcome.Escalated("")
    )
  }

  test("escalation goes through the card face when it is assembled (cardId is returned)") {
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO.pure("""{"decision":"escalate_human","reason":"unsure"}""")
    )
    KillGate.setCard(
      new KillGate.CardFace:
        def escalate(
          s: KillGate.Suspect,
          l: List[Action],
          reason: String,
          onApprove: (String, String) => IO[Unit]
        ): IO[String] =
          IO.pure("card-42")
    )
    assertEquals(KillGate.request(suspect(), ladder).unsafeRunSync(), KillGate.Outcome.Escalated("card-42"))
  }

  test("C3 negative control: a judge permit whose verdict is not on the ledger is rejected") {
    val orphan = KillPermit.judge("verdict-not-recorded", "s-1", Action.StopChild, "small-llm", "x", 0L)
    intercept[IllegalStateException] {
      KillGate.consume(orphan, Action.StopChild, "s-1").unsafeRunSync()
    }
  }

  test("C3 negative control: a verdict minted for another action cannot authorize this one") {
    JudgeVerdictLedger.record("v-1", "s-1", Some(Action.CancelInflight), "act", "small-llm")
    val permit = KillPermit.judge("v-1", "s-1", Action.StopChild, "small-llm", "x", 0L)
    intercept[IllegalStateException] {
      KillGate.consume(permit, Action.StopChild, "s-1").unsafeRunSync()
    }
  }
