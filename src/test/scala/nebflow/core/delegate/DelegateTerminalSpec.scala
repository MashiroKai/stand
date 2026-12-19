package nebflow.core.delegate

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.actor.ActorSystem
import nebflow.agent.{SharedResources, SpecResources}
import nebflow.shared.{LlmHandle, LlmRequest, LlmResponse, PathUtil, StreamChunk}

import scala.concurrent.duration.*

class DelegateTerminalSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-delegate-terminal"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  nebflow.ForceRemove.removeAll(tempRoot)
  os.makeDir.all(tempRoot)

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  override def beforeEach(context: munit.BeforeEach): Unit =
    nebflow.ForceRemove.removeAll(tempRoot / "chains")
    nebflow.ForceRemove.removeAll(tempRoot / "delegates")
    nebflow.ForceRemove.removeAll(tempRoot / "subagent-tasks")

  private def mkResources(system: ActorSystem): IO[SharedResources] =
    SpecResources.mkResources(system, tempRoot, new SilentLlm)

  private class SilentLlm extends LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("send not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
    ): fs2.Stream[IO, StreamChunk] =
      fs2.Stream(StreamChunk.TextDelta("ok"), StreamChunk.Done(None, None))

  private def seedRecord(id: String): Unit =
    DelegateRegistry.put(
      DelegateRegistry.Record(
        id = id,
        executor = "nebflow",
        cwd = tempRoot.toString,
        project = None,
        taskId = Some("71"),
        parentSessionId = "nebula-root",
        title = "seeded",
        createdAt = 1L,
        branch = Some(s"delegate/$id"),
        baseBranch = Some("main"),
        projectWorkspace = Some(tempRoot.toString)
      )
    )

  test("terminal cleanup writes failed verdicts and never double-writes the completed leg") {
    val system = ActorSystem(s"dt-cleanup-${scala.util.Random.nextInt(100000)}")
    for
      res <- mkResources(system)
      _ = seedRecord("delegate-nebflow-fail")
      _ <- DelegateTerminal.onTerminalCleanup(res, "delegate-nebflow-fail", "nebula-root", "failed", "failed")
      before = ChainStore
        .listSync()
        .flatMap(_.entries)
        .count(e => e.kind == "terminal-verdict" && e.payload.hcursor.get[String]("source").toOption.contains("engine"))
      _ <- DelegateTerminal.onTerminalCleanup(res, "delegate-nebflow-fail", "nebula-root", "completed", "completed")
      after = ChainStore
        .listSync()
        .flatMap(_.entries)
        .count(e => e.kind == "terminal-verdict" && e.payload.hcursor.get[String]("source").toOption.contains("engine"))
      _ <- system.stopAll.handleErrorWith(_ => IO.unit)
    yield
      assertEquals(before, 1)
      assertEquals(after, before)
      assert(
        ChainStore
          .listSync()
          .flatMap(_.entries)
          .filter(e =>
            e.kind == "terminal-verdict" && e.payload.hcursor.get[String]("source").toOption.contains("engine")
          )
          .forall(_.payload.hcursor.get[String]("verdict").toOption.contains("failed"))
      )
  }

end DelegateTerminalSpec
