package nebflow.agent

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import fs2.Stream
import munit.FunSuite
import nebflow.actor.*
import nebflow.core.compact.{CompactConfig, HistoryArchiver}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*

import scala.concurrent.duration.*

/**
 * Compaction fallback ladder wiring tests (author rulings 2026-12-16 00:32/00:42):
 *
 *   1. L0 → L1 → L2 → L3 descent on repeated compact-turn failures:
 *      - L1 request carries slimmed old re-runnable tool results;
 *      - L2 request carries emergencyClean placeholders;
 *      - L3 mechanical degraded summary lets the session CONTINUE (no silent death).
 *   2. A context-overflow 400 (litellm.ContextWindowExceededError) on a normal
 *      turn triggers compaction instead of failing the turn.
 */
class CompactionLadderActorSpec extends FunSuite:

  private val overflowMsg =
    "litellm.ContextWindowExceededError: litellm.BadRequestError: ContextWindowExceededError: " +
      "This model's maximum context length is 131072 tokens"

  private def toolHistory(n: Int): List[Message] =
    (1 to n).toList.flatMap { i =>
      List(
        Message(
          MessageRole.Assistant,
          Right(List(ContentBlock.ToolUse(s"t$i", "Bash", io.circe.JsonObject.empty, None)))
        ),
        Message(MessageRole.User, Right(List(ContentBlock.ToolResult(s"t$i", s"RESULT-$i-" + "x" * 2000, None))))
      )
    }

  private class LadderLlm(
    normalCalls: cats.effect.Ref[IO, Int],
    compactCalls: cats.effect.Ref[IO, Int],
    compactMessages: cats.effect.Ref[IO, List[List[Message]]],
    normalFailFirst: Boolean,
    compactFailCount: Int,
    compactSucceedFrom: Int = 999
  ) extends LlmHandle[IO]:

    private def isCompact(req: LlmRequest): Boolean =
      req.messages.exists(
        _.content.fold(_.contains(nebflow.prompts.PromptCatalog.Compact.ReminderSignature), _ => false)
      )

    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("send not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      val compact = isCompact(req)
      if compact then
        Stream.eval(compactCalls.update(_ + 1)) >>
          Stream.eval(compactMessages.update(_ :+ req.messages)) >>
          Stream.eval(compactCalls.get).flatMap { n =>
            if n <= compactFailCount then Stream.raiseError[IO](new RuntimeException(overflowMsg))
            else if n >= compactSucceedFrom then
              Stream(StreamChunk.TextDelta("COMPACTED SUMMARY"), StreamChunk.Done(None, None))
            else Stream.raiseError[IO](new RuntimeException(overflowMsg))
          }
      else
        Stream.eval(normalCalls.update(_ + 1)) >>
          Stream.eval(normalCalls.get).flatMap { n =>
            if normalFailFirst && n == 1 then Stream.raiseError[IO](new RuntimeException(overflowMsg))
            else Stream(StreamChunk.TextDelta("DONE"), StreamChunk.Done(None, None))
          }

  private def mkResources(system: ActorSystem, tmp: os.Path, llm: LlmHandle[IO]): IO[SharedResources] =
    for
      dispatcher <- Dispatcher.parallel[IO].allocated.map(_._1)
      rateLimiter <- RateLimiter.create()
      tracker <- FileChangeTracker.create(os.pwd.toString)
      fileLocks <- FileLockManager.create
      thinkingRef <- IO.ref(ThinkingConfig())
      modelOverrides <- IO.ref(Map.empty[String, ModelCandidate])
      voiceMuted <- IO.ref(false)
    yield SharedResources(
      llm = llm,
      dispatcher = dispatcher,
      sessionStore = SessionStore(tmp / "sessions", tmp / "tasks"),
      projectRoot = os.pwd,
      thinkingConfigRef = thinkingRef,
      rateLimiter = rateLimiter,
      fileChangeTracker = tracker,
      contextWindow = 131072,
      agentLibrary = new AgentLibrary(tmp / "agents"),
      taskStore = FileTaskStore,
      historyArchiver = HistoryArchiver.fileSystem(tmp / "archives"),
      fileLockManager = fileLocks,
      sessionModelOverrides = modelOverrides,
      providerRegistry = null,
      healthMonitor = ProviderHealthMonitor(null),
      actorSystem = system,
      subAgentTaskStore = new SubAgentTaskStore(tmp / "subagent-tasks"),
      voiceMutedRef = voiceMuted
    )

  private def awaitSessionText(resources: SharedResources, sid: String, needle: String): IO[String] =
    def go(deadline: Long): IO[String] =
      resources.sessionStore
        .loadMessagesForSession(sid)
        .map(_.map(_.content.fold(identity, _ => "")).mkString("\n"))
        .flatMap { body =>
          if body.contains(needle) then IO.pure(body)
          else if System.currentTimeMillis() > deadline then IO.pure(body)
          else IO.sleep(100.millis) *> go(deadline)
        }
    go(System.currentTimeMillis() + 20_000L)

  test("L0→L1→L2→L3: compact failures descend the ladder and the session continues on the degraded summary") {
    val system = ActorSystem("ladder-descent-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      val program = for
        normalCalls <- IO.ref(0)
        compactCalls <- IO.ref(0)
        compactMessages <- IO.ref(List.empty[List[Message]])
        llm = new LadderLlm(normalCalls, compactCalls, compactMessages, normalFailFirst = false, compactFailCount = 3)
        resources <- mkResources(system, tmp, llm)
        agentDef = AgentDef(name = "standalone-agent", description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = _ => IO.unit,
            depth = 0,
            parentRef = None,
            sessionId = Some("ladder-agent"),
            sessionName = Some("ladder"),
            initialMessages = toolHistory(10),
            expectsMail = true
          ),
          "ladder-agent"
        )
        _ <- ref ! AgentCommand.TriggerCompaction("full", None, None)
        body <- awaitSessionText(resources, "ladder-agent", "DEGRADED SUMMARY")
        compacts <- compactCalls.get
        msgs <- compactMessages.get
      yield
        assertEquals(compacts, 3, "L0, L1 and L2 compact LLM calls must each be attempted once before L3")
        assertEquals(msgs.size, 3)
        // L1 (2nd compact request) carries slimmed old tool results.
        val l1Body = msgs(1)
          .flatMap(m => m.content.toOption.toList.flatten)
          .collect { case ContentBlock.ToolResult(_, c, _) =>
            c
          }
          .mkString("\n")
        assert(l1Body.contains("slimmed"), s"L1 input must carry slimmed tool results: ${l1Body.take(200)}")
        // L2 (3rd compact request) carries emergencyClean placeholders.
        val l2Body = msgs(2)
          .flatMap(m => m.content.toOption.toList.flatten)
          .collect { case ContentBlock.ToolResult(_, c, _) =>
            c
          }
          .mkString("\n")
        assert(
          l2Body.contains("Output removed to free context space"),
          s"L2 input must be emergency-cleaned: ${l2Body.take(200)}"
        )
        assert(
          body.contains("DEGRADED SUMMARY"),
          s"L3 must continue with a mechanical degraded summary:\n${body.take(600)}"
        )
        assert(!body.contains(CompactionTerminal.Marker), "L3 degraded continuation must not be a compaction terminal")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(tmp)
    end try
  }

  test("context-overflow 400 on a normal turn triggers compaction (L0) instead of failing the turn") {
    val system = ActorSystem("ladder-overflow-entry-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      val program = for
        normalCalls <- IO.ref(0)
        compactCalls <- IO.ref(0)
        compactMessages <- IO.ref(List.empty[List[Message]])
        // Normal turn #1 fails with the litellm context-overflow message; compact
        // L0 fails once, L1 succeeds (compactSucceedFrom = 2).
        llm = new LadderLlm(
          normalCalls,
          compactCalls,
          compactMessages,
          normalFailFirst = true,
          compactFailCount = 1,
          compactSucceedFrom = 2
        )
        resources <- mkResources(system, tmp, llm)
        agentDef = AgentDef(name = "standalone-agent", description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = _ => IO.unit,
            depth = 0,
            parentRef = None,
            sessionId = Some("overflow-agent"),
            sessionName = Some("overflow"),
            initialMessages = toolHistory(10),
            expectsMail = true
          ),
          "overflow-agent"
        )
        _ <- ref ! AgentCommand.UserInput(text = "hello", source = None)
        body <- awaitSessionText(resources, "overflow-agent", "COMPACTED SUMMARY")
        compacts <- compactCalls.get
      yield
        assert(compacts >= 2, s"overflow must trigger compaction (L0 then L1), got $compacts compact calls")
        assert(
          body.contains("COMPACTED SUMMARY"),
          s"session must recover with the compacted summary:\n${body.take(600)}"
        )
        assert(!body.contains(CompactionTerminal.Marker), "overflow recovery must not end in a compaction terminal")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(tmp)
    end try
  }
end CompactionLadderActorSpec
