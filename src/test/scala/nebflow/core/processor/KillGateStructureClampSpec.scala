package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.shared.killgate.KillPermit

/**
 * **门禁入口的结构动作集裁剪**（P3 第 5 项，批一裁定；D1 2026-12-17：canvas 文档
 * 会话 `ask-*` 归入 temp，受保护形态 = `bot` / `temp`）：受保护会话禁
 * `freeze` / `restart`（看门狗触发）/ 机器 `cancel`，越级降级留痕。
 *
 * 钉死：门禁是唯一的裁剪点（检测器只提嫌疑与候选阶梯），越级动作在这里被摘掉；
 * 阶梯被摘空 ⇒ **零动作**（连判官都不问）。
 */
class KillGateStructureClampSpec extends FunSuite:

  private def suspect(sessionKind: String, ladder: List[KillPermit.Action]): KillGate.Suspect =
    KillGate.Suspect(
      suspectId = "p-clamp",
      sessionId = "p-clamp",
      kind = "Root",
      suspicion = KillGate.Suspicion.Stuck,
      requestedLadder = ladder,
      evidence = io.circe.JsonObject.fromIterable(
        List(SessionStructure.EvidenceField -> io.circe.Json.fromString(sessionKind))
      )
    )

  private def reset(): Unit =
    KillGate.clearJudge()
    KillGate.clearCard()
    KillGate.SegmentLedger.clear()
    nebflow.shared.killgate.JudgeVerdictLedger.clear()
    nebflow.shared.killgate.KillCardLedger.clear()
    KillGatePauses.clear()

  private val passingJudge = new KillGateJudge.Face:
    def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
      IO.pure("""{"decision":"act","action":"CancelInflight","reason":"act on the first leg"}""")

  test("bot session: FreezeSession / SuspendAndResume / CancelSession are dropped before the judge") {
    reset()
    val asked = new java.util.concurrent.atomic.AtomicInteger(0)
    val performed = new java.util.concurrent.atomic.AtomicInteger(0)
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
          IO(asked.incrementAndGet()) *> IO.pure(
            s"""{"decision":"act","action":"${l.head}","reason":"first kept leg"}"""
          )
    )
    val port = new KillGate.Port:
      def perform(a: KillPermit.Action, sid: String, p: KillPermit.Permit): IO[Unit] =
        IO(performed.incrementAndGet()).void
    val ladder = List(
      KillPermit.Action.FreezeSession,
      KillPermit.Action.CancelInflight,
      KillPermit.Action.CancelSession
    )
    val out = KillGate.request(suspect("bot", ladder), ladder, Some(port)).unsafeRunSync()
    assertEquals(asked.get(), 1)
    assertEquals(
      out,
      KillGate.Outcome.Acted(
        KillPermit.Action.CancelInflight,
        out match
          case KillGate.Outcome.Acted(_, id) => id
          case _ => ""
      )
    )
    assertEquals(performed.get(), 1)
    reset()
  }

  test("negative control: a root session keeps the whole ladder (freeze stays available)") {
    reset()
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
          IO.pure(s"""{"decision":"act","action":"${l.head}","reason":"freeze first"}""")
    )
    val performed = new java.util.concurrent.atomic.AtomicInteger(0)
    val port = new KillGate.Port:
      def perform(a: KillPermit.Action, sid: String, p: KillPermit.Permit): IO[Unit] =
        IO(performed.incrementAndGet()).void
    val ladder = List(KillPermit.Action.FreezeSession, KillPermit.Action.CancelInflight)
    val out = KillGate.request(suspect("root", ladder), ladder, Some(port)).unsafeRunSync()
    assert(out.isInstanceOf[KillGate.Outcome.Acted], s"root freeze must be authorized, got $out")
    assertEquals(performed.get(), 1)
    reset()
  }

  test("a ladder clamped to empty is zero action and never asks the judge") {
    reset()
    val asked = new java.util.concurrent.atomic.AtomicInteger(0)
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[KillPermit.Action], timeoutMs: Long): IO[String] =
          IO(asked.incrementAndGet()).as("""{"decision":"act","action":"FreezeSession","reason":"x"}""")
    )
    val ladder = List(KillPermit.Action.FreezeSession, KillPermit.Action.CancelSession)
    val out = KillGate.request(suspect("temp", ladder), ladder, None).unsafeRunSync()
    assertEquals(out, KillGate.Outcome.Allowed)
    assertEquals(asked.get(), 0, "no judge call when no action is left to request")
    reset()
  }

  test("temp session keeps the light legs (in-flight cancel / transport abort / reclaim)") {
    reset()
    assertEquals(
      SessionStructure.clamp(
        SessionStructure.Kind.Temp,
        List(
          KillPermit.Action.CancelInflight,
          KillPermit.Action.TransportAbort,
          KillPermit.Action.ReclaimProcesses,
          KillPermit.Action.FreezeSession
        )
      ),
      (
        List(
          KillPermit.Action.CancelInflight,
          KillPermit.Action.TransportAbort,
          KillPermit.Action.ReclaimProcesses
        ),
        List(KillPermit.Action.FreezeSession)
      )
    )
    reset()
  }

end KillGateStructureClampSpec
