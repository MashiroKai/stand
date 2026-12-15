package nebflow.core.tools

import cats.effect.{IO, Ref}
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{ActorRef, ActorSystem, AgentCommand, Behavior, Behaviors}
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * #4936 — trailing `| tail -N` truncation + stall exemption.
 *
 * Fix contract:
 *  - `extractTailTruncation` only rewrites a SINGLE-PIPELINE command (no newline,
 *    `;`, `&&`, `||`); multi-statement commands keep `| tail -N` verbatim so
 *    earlier statements' output is never swallowed.
 *  - Exit code: single pipeline stripped ⇒ upstream command's exit code (kept
 *    semantics, e.g. `false | tail -n 1` ⇒ exit 1); multi-statement ⇒ bash
 *    semantics (real pipeline executes).
 *  - Stall exemption: an un-stripped trailing `| tail` pipeline (tail buffers
 *    until EOF ⇒ zero line growth) must not be judged stalled — uses the existing
 *    `isSleepLike` exemption point in ShellSession / BashTool activity bridge.
 *  - Background completion notification uses the same tailN decision.
 */
class BashTrailingTailSpec extends CatsEffectSuite:

  override def munitIOTimeout: Duration = 120.seconds

  private val tmpDir: os.Path =
    os.temp.dir(prefix = "bash-trailing-tail-spec-")

  private def ctx = ToolContext(projectRoot = tmpDir.toString)

  private def runBash(cmd: String): IO[String] =
    BashTool.call(JsonObject("command" -> cmd.asJson, "description" -> "tail-spec".asJson), ctx).map {
      case Right(out) => out
      case Left(e) => fail(s"bash failed: ${e.message}")
    }

  private def outLines(out: String): List[String] =
    out.linesIterator.map(_.trim).filter(_.nonEmpty).toList

  private val CeilingProp = "nebflow.shell.foregroundNoProgressTimeoutMs"
  private val SampleProp = "nebflow.shell.foregroundSampleIntervalMs"

  private def withProps(props: (String, String)*)(io: IO[Unit]): IO[Unit] =
    IO(props.foreach((k, v) => System.setProperty(k, v)))
      .flatMap(_ => io)
      .guarantee(IO(props.foreach((k, _) => System.clearProperty(k))))

  // ── pure rewrite decision ────────────────────────────────────────────────

  test("single-pipeline command is stripped + tailN extracted; multi-statement / multi-line / && / || are left verbatim") {
    assertEquals(BashTool.extractTailTruncation("seq 1 10 | tail -n 5"), ("seq 1 10", Some(5)))
    assertEquals(
      BashTool.extractTailTruncation("echo a; echo b; printf 'x\\ny\\n' | tail -n 1"),
      ("echo a; echo b; printf 'x\\ny\\n' | tail -n 1", None)
    )
    assertEquals(
      BashTool.extractTailTruncation("echo m1\necho m2\nprintf 'x\\ny\\n' | tail -n 1"),
      ("echo m1\necho m2\nprintf 'x\\ny\\n' | tail -n 1", None)
    )
    assertEquals(
      BashTool.extractTailTruncation("echo a && printf 'x\\n' | tail -n 1"),
      ("echo a && printf 'x\\n' | tail -n 1", None)
    )
    assertEquals(
      BashTool.extractTailTruncation("false || printf 'x\\n' | tail -n 1"),
      ("false || printf 'x\\n' | tail -n 1", None)
    )
  }

  // ── live tool behavior (foreground) ──────────────────────────────────────

  test("① single-line multi-statement (`echo a; echo b; ls | tail -n 1`) returns ALL lines") {
    runBash("echo a; echo b; printf 'x\\ny\\n' | tail -n 1").map { out =>
      val ls = outLines(out)
      assert(ls.contains("a"), s"earlier echo 'a' must survive: $out")
      assert(ls.contains("b"), s"earlier echo 'b' must survive: $out")
      assert(ls.contains("y"), s"tail's own last line must survive: $out")
    }
  }

  test("② multi-line command ending with `| tail -n 1` returns ALL earlier lines") {
    runBash("echo m1\necho m2\nprintf 'x\\ny\\n' | tail -n 1").map { out =>
      val ls = outLines(out)
      assert(ls.contains("m1"), s"line 1 must survive: $out")
      assert(ls.contains("m2"), s"line 2 must survive: $out")
      assert(ls.contains("y"), s"tail line must survive: $out")
    }
  }

  test("③ exit code: single-pipeline `false | tail -n 1` keeps the upstream exit code (stripped form ⇒ exit 1)") {
    runBash("false | tail -n 1").map { out =>
      assert(out.contains("(exit 1)"), s"stripped single pipeline returns upstream exit 1: $out")
      assert(!out.contains("(exit 0)"), s"must not report tail's 0: $out")
    }
  }

  test("④ tail followed by another statement is not truncated") {
    runBash("echo p1; printf 'x\\ny\\n' | tail -n 1; echo p2").map { out =>
      val ls = outLines(out)
      assert(ls.contains("p1"), s"p1 survives: $out")
      assert(ls.contains("y"), s"tail output survives: $out")
      assert(ls.contains("p2"), s"p2 survives: $out")
    }
  }

  test("⑤ single pipeline `seq 1 10 | tail -n 5` still returns only the last 5 lines") {
    runBash("seq 1 10 | tail -n 5").map { out =>
      val ls = outLines(out)
      List("6", "7", "8", "9", "10").foreach(n => assert(ls.contains(n), s"expected line $n in $out"))
      List("1", "2", "3", "4", "5").foreach(n => assert(!ls.contains(n), s"line $n must be truncated away: $out"))
    }
  }

  test("⑥ background completion notification keeps earlier statements' output (multi-statement ⇒ tailN=None)") {
    val tempRoot = os.pwd / "target" / "test-bash-trailing-tail"
    val originalRoot = PathUtil.dataRoot
    PathUtil.setDataRoot(tempRoot)
    os.remove.all(tempRoot / "bg-task-logs")
    os.makeDir.all(tempRoot)
    val cmd = "echo bg1; echo bg2; printf 'x\\ny\\n' | tail -n 1"
    val (_, tailN) = BashTool.extractTailTruncation(cmd)
    assertEquals(tailN, None, "multi-statement command must not get a Java tailN")
    val jobId = s"tailnotify-${java.util.UUID.randomUUID().toString.take(8)}"
    val sid = s"sid-tailnotify-${java.util.UUID.randomUUID().toString.take(8)}"
    val system = ActorSystem(s"bash-tail-notify-${scala.util.Random.nextInt(100000)}")
    (for
      record <- Ref.of[IO, List[AgentCommand]](Nil)
      target <- {
        def loop: Behavior[AgentCommand] =
          Behaviors.receiveMessage[AgentCommand](c => record.update(_ :+ c).as(loop))
        system.spawn(loop, s"target-$jobId")
      }
      _ <- BgTaskOutputStore.open(jobId, None)
      c = ToolContext(projectRoot = tmpDir.toString, sessionId = Some(sid), agentActorRef = Some(target))
      cb <- IO(
        BashTool
          .makeNotifyCallback(cmd, None, c, jobId, tailN)
          .getOrElse(fail("makeNotifyCallback must not vanish"))
      )
      _ <- cb(Right(ProcessResult("bg1\nbg2\ny\n", "", 0, tmpDir.toString))).attempt
      _ <- IO.sleep(300.millis)
      got <- record.get
      _ <- BgTaskRegistry.unregister(jobId).attempt
      _ <- IO(system.stopAll.handleErrorWith(_ => IO.unit))
    yield
      val ev = got.collectFirst {
        case e: AgentCommand.ExternalEvent if e.metadata("taskId").flatMap(_.asString).contains(jobId) => e
      }
      assert(ev.isDefined, s"completion notification event must be delivered, got=$got")
      val payload = ev.get.payload
      assert(payload.contains("bg1"), s"notification must keep earlier statement 'bg1': $payload")
      assert(payload.contains("bg2"), s"notification must keep earlier statement 'bg2': $payload")
      assert(payload.contains("y"), s"notification must keep command output: $payload")
    ).guarantee(IO(PathUtil.setDataRoot(originalRoot)).attempt.void)
  }

  // ── stall exemption (existing isSleepLike exemption point) ───────────────

  test("stall exemption: un-stripped trailing tail pipeline is not killed by foreground no-progress ceiling") {
    // ceiling 4s / sample 1s; silent 8s python feeding `| tail -n 1` (multi-statement
    // so the pipe is preserved verbatim => predicate isTrailingTailPipe=true).
    // Without the exemption this is killed at ~4s with [Command stalled].
    withProps(CeilingProp -> "4000", SampleProp -> "1000") {
      BashTool
        .call(
          JsonObject(
            "command" -> "echo tail-stall-start; python3 -c \"import time; time.sleep(8); print('tail-stall-done')\" | tail -n 1".asJson,
            "description" -> "tail-stall-exempt".asJson
          ),
          ctx
        )
        .map {
          case Right(out) =>
            val ls = outLines(out)
            assert(ls.contains("tail-stall-start"), s"earlier echo must survive: $out")
            assert(ls.contains("tail-stall-done"), s"command must complete past the ceiling: $out")
            assert(!out.contains("[Command stalled]"), s"must not be stalled-killed: $out")
          case Left(e) => fail(s"trailing tail pipeline must not be stall-killed: ${e.message}")
        }
    }
  }

end BashTrailingTailSpec
