package nebflow.core.delegate

import munit.FunSuite

class DelegateStandbyCareAnswerSpec extends FunSuite:

  test("armDecision keeps backoff monotonic within one waiting period") {
    import DelegateStandbyCare.{ArmDecision, CareState, armDecision}
    assertEquals(armDecision(None, fiberLive = false, total = 6), ArmDecision.StartFresh)
    assertEquals(
      armDecision(Some(CareState(attempt = 2)), fiberLive = true, total = 6),
      ArmDecision.AnswerConsumed
    )
    assertEquals(
      armDecision(Some(CareState(attempt = 2)), fiberLive = false, total = 6),
      ArmDecision.ResumeAt(3)
    )
    assertEquals(
      armDecision(Some(CareState(attempt = 6, exhausted = true)), fiberLive = false, total = 6),
      ArmDecision.StaySilent
    )
    assertEquals(
      armDecision(Some(CareState(attempt = 6)), fiberLive = false, total = 6),
      ArmDecision.StaySilent
    )
    assertEquals(
      armDecision(
        Some(CareState(attempt = 2, kind = DelegateStandbyCare.KindIdleNudge)),
        fiberLive = false,
        total = 6,
        kind = DelegateStandbyCare.KindDeclared
      ),
      ArmDecision.ResumeAt(3)
    )
  }

  test("effectiveDelay enforces the answer floor from the second tier onward") {
    val delays = List(50L)
    assertEquals(DelegateStandbyCare.effectiveDelay(1, delays, 50L, floorMs = 600L, answers = 0), 50L)
    assertEquals(DelegateStandbyCare.effectiveDelay(1, delays, 50L, floorMs = 600L, answers = 1), 600L)
    assertEquals(DelegateStandbyCare.effectiveDelay(2, delays, 50L, floorMs = 600L, answers = 0), 600L)
    assertEquals(DelegateStandbyCare.effectiveDelay(2, delays, 50L, floorMs = 0L, answers = 1), 50L)
  }

end DelegateStandbyCareAnswerSpec
