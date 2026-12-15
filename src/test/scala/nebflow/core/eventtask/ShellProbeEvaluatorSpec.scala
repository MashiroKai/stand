package nebflow.core.eventtask

import cats.effect.IO
import munit.CatsEffectSuite
import nebflow.core.tools.ShellSession

import java.io.File

class ShellProbeEvaluatorSpec extends CatsEffectSuite:

  test("real shell probe path runs sh -c \"echo ok; exit 0\" and sh -c \"exit 1\""):
    for
      met <- ShellProbeEvaluator.evaluate("probe-ok", None, "sh -c \"echo ok; exit 0\"")
      unmet <- ShellProbeEvaluator.evaluate("probe-fail", None, "sh -c \"exit 1\"")
    yield
      assertEquals(met.verdict, ConditionVerdict.Met)
      assertEquals(met.output, Some("ok"))
      assertEquals(met.exitCode, Some(0))
      assertEquals(unmet.verdict, ConditionVerdict.Unmet)
      assertEquals(unmet.exitCode, Some(1))

  test("unresolvable shell returns Failed instead of Unmet"):
    for
      outcome <- ShellProbeEvaluator.evaluateWithLaunch(
        _ => Left("Git Bash not found"),
        "probe-missing",
        "sh -c \"exit 0\""
      )
    yield
      assert(outcome.verdict.isInstanceOf[ConditionVerdict.Failed], s"verdict=${outcome.verdict}")
      outcome.verdict match
        case ConditionVerdict.Failed(reason) => assert(reason.contains("Git Bash"), s"reason=$reason")
        case other => fail(s"expected Failed, got $other")
      assertNotEquals(outcome.verdict, ConditionVerdict.Unmet)

  test("shell startup IOException returns Failed instead of Unmet"):
    val missing = ShellSession.ShellLaunch(
      executable = "Z:\\stand-no-such-dir\\bash.exe",
      args = List("-c", "exit 0"),
      env = Map.empty,
      feedStdin = false
    )
    for
      outcome <- ShellProbeEvaluator.evaluateWithLaunch(
        _ => Right(missing),
        "probe-start-io",
        "sh -c \"exit 0\""
      )
    yield
      assert(outcome.verdict.isInstanceOf[ConditionVerdict.Failed], s"verdict=${outcome.verdict}")
      outcome.verdict match
        case ConditionVerdict.Failed(reason) => assert(reason.nonEmpty, "failure reason must be visible")
        case other => fail(s"expected Failed, got $other")

  test("real upstream-watch check.sh condition through probe path (read-only)"):
    val script = new File("D:/TokenWorks/tools/upstream-watch/check.sh")
    if !script.exists() then
      IO.println(s"[probe-real-case] skipped: script not found at ${script.getPath}")
    else
      val condition = "sh -c \"bash D:/TokenWorks/tools/upstream-watch/check.sh\""
      val started = System.nanoTime()
      ShellProbeEvaluator.evaluate("probe-upstream-watch", None, condition).map { outcome =>
        val elapsedMs = (System.nanoTime() - started) / 1_000_000L
        val code = outcome.exitCode.getOrElse(-1)
        println(
          s"[probe-real-case] condition=$condition exitCode=$code verdict=${outcome.verdict} elapsedMs=$elapsedMs " +
            s"output=${outcome.output.getOrElse("").replace("\n", "\\n")}"
        )
        assert(Set(0, 1).contains(code), s"unexpected exit code $code")
        assertEquals(outcome.verdict, if code == 0 then ConditionVerdict.Met else ConditionVerdict.Unmet)
      }
