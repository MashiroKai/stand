package nebflow.agent

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import fs2.Stream
import io.circe.{Json, JsonObject}
import munit.FunSuite
import nebflow.actor.*
import nebflow.core.compact.{CompactUtils, HistoryArchiver, TokenEstimator}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*

import scala.concurrent.duration.*

/**
 * 2026-12-17 fix batch actor-level pins:
 *
 *   Z1  zero-reduction emergency clean (message count unchanged e.g. 3→3): the
 *       P0-2 hard guard still strips the huge tool result (estimate drops below
 *       the threshold) but emits NO `compactComplete` completion card, and both
 *       turns answer normally.
 *   Z2  image-limit 400 (`Invalid multimodal request: 11 image items, above
 *       limit of 10`): first reaction is the compaction ladder with the OLDEST
 *       images stripped to the cap (L1 slim request carries <= cap images and
 *       the slimmed tool-result marker), then the session continues to answer;
 *       the final history is pair-legal.
 */
class EmergencyCompactFixActorSpec extends FunSuite:

  private def mkResources(
    system: ActorSystem,
    tmp: os.Path,
    llm: LlmHandle[IO],
    contextWindow: Int
  ): IO[SharedResources] =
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
      contextWindow = contextWindow,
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

  private def awaitMessages(resources: SharedResources, sid: String, needle: String): IO[List[Message]] =
    def go(deadline: Long): IO[List[Message]] =
      resources.sessionStore.loadMessagesForSession(sid).flatMap { msgs =>
        val body = msgs.map(_.content.fold(identity, _ => "")).mkString("\n")
        if body.contains(needle) then IO.pure(msgs)
        else if System.currentTimeMillis() > deadline then IO.pure(msgs)
        else IO.sleep(100.millis) *> go(deadline)
      }
    go(System.currentTimeMillis() + 20_000L)

  test("Z1: zero-reduction emergency clean emits no compactComplete card and both turns answer") {
    val system = ActorSystem("emergency-zero-reduction-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      val sid = "emergency-zero-reduction"
      val cw = 10000
      val hardLimit = (cw * 0.95).toInt // 9500
      // 3 messages; the huge Bash tool result (~10000 tokens) triggers the hard
      // guard, but phase-1 strips it to a placeholder WITHOUT removing any message
      // (3→3 zero reduction), so no 「上下文已压缩」 card may be emitted.
      val initial = List(
        Message(MessageRole.User, Left("hi")),
        Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("call_big_out", "Bash", JsonObject.empty)))),
        Message(
          MessageRole.User,
          Right(List(ContentBlock.ToolResult("call_big_out", "x" * 40000, Some(false))))
        )
      )
      assert(TokenEstimator.estimate(initial) > hardLimit)

      val program = for
        requests <- IO.ref(List.empty[LlmRequest])
        frames <- IO.ref(List.empty[Json])
        llm = new LlmHandle[IO]:
          def send(req: LlmRequest): IO[LlmResponse] =
            IO.raiseError(new RuntimeException("send must not run in this scenario"))
          def sendStream(
            req: LlmRequest,
            onAttempt: Option[FallbackAttempt => IO[Unit]] = None
          ): Stream[IO, StreamChunk] =
            Stream.eval(requests.update(_ :+ req)).flatMap { _ =>
              val isSecond = req.messages.exists(_.textContent.contains("second question"))
              val answer = if isSecond then "ANSWER-SECOND" else "ANSWER-FIRST"
              Stream(StreamChunk.TextDelta(answer), StreamChunk.Done(None, None))
            }
        resources <- mkResources(system, tmp, llm, cw)
        agentDef = AgentDef(name = MainBotIdentity.Name, description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = json => frames.update(_ :+ json),
            depth = 0,
            parentRef = None,
            sessionId = Some(sid),
            sessionName = Some("zero-reduction"),
            initialMessages = initial,
            contextWindow = cw,
            expectsMail = true
          ),
          "emergency-zero-reduction"
        )
        _ <- ref ! AgentCommand.UserInput(text = "first question", source = None)
        afterFirst <- awaitMessages(resources, sid, "ANSWER-FIRST")
        framesAfterFirst <- frames.get
        _ <- ref ! AgentCommand.UserInput(text = "second question", source = None)
        afterSecond <- awaitMessages(resources, sid, "ANSWER-SECOND")
        framesAfterSecond <- frames.get
        reqs <- requests.get
      yield
        val body1 = afterFirst.map(_.content.fold(identity, _ => "")).mkString("\n")
        assert(body1.contains("ANSWER-FIRST"), s"first turn must answer: ${body1.take(600)}")
        val body2 = afterSecond.map(_.content.fold(identity, _ => "")).mkString("\n")
        assert(body2.contains("ANSWER-SECOND"), s"second turn must answer: ${body2.take(600)}")
        // The emergency clean really ran: some wire request carries the placeholder.
        val hasPlaceholder = reqs.exists(_.messages.exists(_.content.toOption.exists(_.exists {
          case ContentBlock.ToolResult(_, c, _) => c == "[Output removed to free context space]"
          case _ => false
        })))
        assert(hasPlaceholder, s"hard guard must strip the huge tool result before dispatch: ${reqs.map(_.messages)}")
        assert(
          !afterFirst.exists(_.content.toOption.exists(_.exists {
            case ContentBlock.ToolResult(_, c, _) => c.contains("x" * 1000)
            case _ => false
          })),
          s"huge tool result must not survive the clean: $afterFirst"
        )
        val c1 = framesAfterFirst.count(j => j.hcursor.get[String]("type").toOption.contains("compactComplete"))
        val c2 = framesAfterSecond.count(j => j.hcursor.get[String]("type").toOption.contains("compactComplete"))
        assertEquals(
          c1,
          0,
          s"zero-reduction clean must NOT emit a compactComplete card: ${framesAfterFirst.map(_.noSpaces)}"
        )
        assertEquals(c2, 0, s"second turn must also stay card-free (was $c2)")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      scala.util.Try(os.remove.all(tmp))
    end try
  }

  test("Z2: image-limit 400 strips the oldest images first (L1 slim request <= cap) and the session answers") {
    val system = ActorSystem("emergency-image-limit-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      val sid = "emergency-image-limit"
      val cw = 131072
      val imageLimitMsg = "Invalid multimodal request: 11 image items, above limit of 10"
      // 6 Bash pairs (so L1 slim finds >5 compactable results and really runs) +
      // 11 separate image-only user messages (the incident's image count).
      val toolPairs = (1 to 6).toList.flatMap { i =>
        List(
          Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse(s"t$i", "Bash", JsonObject.empty)))),
          Message(
            MessageRole.User,
            Right(List(ContentBlock.ToolResult(s"t$i", s"RESULT-$i-" + "x" * 200, Some(false))))
          )
        )
      }
      val images =
        (0 until 11).toList.map(i => Message(MessageRole.User, Right(List(ContentBlock.Image(s"img$i", "image/png")))))
      val initial = Message(MessageRole.User, Left("hello")) :: toolPairs ++ images

      val program = for
        normalCalls <- IO.ref(0)
        compactRequests <- IO.ref(List.empty[List[Message]])
        llm = new LlmHandle[IO]:
          def send(req: LlmRequest): IO[LlmResponse] =
            IO.raiseError(new RuntimeException("send not expected"))
          def sendStream(
            req: LlmRequest,
            onAttempt: Option[FallbackAttempt => IO[Unit]] = None
          ): Stream[IO, StreamChunk] =
            val isCompact = req.messages.exists(
              _.content.fold(_.contains(nebflow.prompts.PromptCatalog.Compact.ReminderSignature), _ => false)
            )
            if isCompact then
              Stream.eval(compactRequests.update(_ :+ req.messages)).drain ++
                Stream(StreamChunk.TextDelta("COMPACTED SUMMARY"), StreamChunk.Done(None, None))
            else
              Stream.eval(normalCalls.getAndUpdate(_ + 1)).flatMap { n =>
                if n == 0 then Stream.raiseError[IO](new RuntimeException(imageLimitMsg))
                else Stream(StreamChunk.TextDelta("ANSWER-AFTER-IMAGE-LIMIT"), StreamChunk.Done(None, None))
              }
        resources <- mkResources(system, tmp, llm, cw)
        agentDef = AgentDef(name = MainBotIdentity.Name, description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = _ => IO.unit,
            depth = 0,
            parentRef = None,
            sessionId = Some(sid),
            sessionName = Some("image-limit"),
            initialMessages = initial,
            contextWindow = cw,
            expectsMail = true
          ),
          "emergency-image-limit"
        )
        _ <- ref ! AgentCommand.UserInput(text = "look at these images", source = None)
        msgs <- awaitMessages(resources, sid, "ANSWER-AFTER-IMAGE-LIMIT")
        compacts <- compactRequests.get
      yield
        val body = msgs.map(_.content.fold(identity, _ => "")).mkString("\n")
        assert(
          body.contains("ANSWER-AFTER-IMAGE-LIMIT"),
          s"session must continue after image-cap compaction: ${body.take(600)}"
        )
        assert(compacts.nonEmpty, "image-limit error must enter the compaction ladder")
        val firstCompact = compacts.head
        val imageData = firstCompact.flatMap(_.content.toOption.toList.flatten).collect {
          case ContentBlock.Image(d, _) => d
        }
        assert(
          imageData.size <= 10,
          s"L1 compact request must carry at most the cap (10) images, got ${imageData.size}"
        )
        assert(imageData.nonEmpty, s"the cap is 10 (error-stated) so newest images remain: $imageData")
        assert(!imageData.contains("img0"), s"the OLDEST image must be stripped first: $imageData")
        assert(imageData.contains("img10"), s"the newest image must survive: $imageData")
        val compactBody = firstCompact
          .flatMap(_.content.toOption.toList.flatten)
          .collect { case ContentBlock.ToolResult(_, c, _) =>
            c
          }
          .mkString("\n")
        assert(compactBody.contains("slimmed"), s"first reaction must be the L1 slim rung: ${compactBody.take(200)}")
        assertEquals(CompactUtils.toolPairViolations(msgs), Nil, s"final history must be pair-legal: $msgs")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      scala.util.Try(os.remove.all(tmp))
    end try
  }

end EmergencyCompactFixActorSpec
