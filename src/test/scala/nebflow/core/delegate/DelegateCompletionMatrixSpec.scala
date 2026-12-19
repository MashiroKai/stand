package nebflow.core.delegate

import munit.FunSuite

class DelegateCompletionMatrixSpec extends FunSuite:

  test("legacy audit labels retain the three state rows") {
    import DelegateCompletionMatrix.*
    assertEquals(describe(SessionState.Idle), "idle×complete ⇒ InjectReminder (system reminder, backoff)")
    assertEquals(describe(SessionState.Standby), "standby×complete ⇒ QueueSilently (zero nudge, zero wake)")
    assertEquals(describe(SessionState.Finish), "finish×complete ⇒ ReportToParent (terminal delivery, no reminder)")
  }

end DelegateCompletionMatrixSpec
