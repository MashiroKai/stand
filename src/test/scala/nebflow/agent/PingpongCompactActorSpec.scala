package nebflow.agent

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import fs2.Stream
import io.circe.{Json, JsonObject}
import munit.FunSuite
import nebflow.actor.*
import nebflow.core.compact.{HistoryArchiver, TokenEstimator}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*

import scala.concurrent.duration.*

/**
 * #5110 pingpong-mode regression at actor level (incident session
 * bot-sess-bot-06ab32b5, 2026-12-17):
 *
 *   A1  pre-dispatch swap: an S that became ready during a long tool loop used
 *       to wait for the finishTurn/idle boundary, so the next dispatch hit the
 *       0.95 P0-2 hard guard first (emergencyClean + emergency card). Now
 *       pipeLlmCall swaps S in before maybeAutoCompact → no emergency, no
 *       compactComplete frame, and the user message is answered normally.
 *   A2  emergency path in a pingpong-gated session: the CompactComplete frame
 *       carries mode=pingpong (frontend suppresses the card), the cleaned
 *       request has no orphan tool_result (wire stays legal), and the session
 *       auto-continues to answer instead of idling on a 400.
 */
class PingpongCompactActorSpec extends FunSuite:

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

  private def enablePingpong(tmp: os.Path): Unit =
    os.write.over(
      tmp / "data" / nebflow.shared.Branding.configFileName,
      Json.obj("pingpong" -> Json.obj("enabled" -> Json.fromBoolean(true))).noSpaces,
      createFolders = true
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

  private def shadowReady(sid: String): IO[Unit] =
    def go(deadline: Long): IO[Unit] =
      PingpongStateFile.load(sid).flatMap {
        case Some(rec) if rec.phase == PingpongStateFile.SReady => IO.sleep(300.millis)
        case _ if System.currentTimeMillis() > deadline =>
          IO.raiseError(new RuntimeException("shadow fiber never reached s-ready"))
        case _ => IO.sleep(50.millis) *> go(deadline)
      }
    go(System.currentTimeMillis() + 10_000L)

  test("A1: S ready during a tool loop swaps in BEFORE the next dispatch — no hard guard, no card, user message answered") {
    val system = ActorSystem("pp-predispatch-swap-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      enablePingpong(tmp)
      val sid = "pp-actor-swap"
      val cw = 10000
      val threshold = CompactThreshold.threshold(cw) // 9000
      val hardLimit = (cw * 0.95).toInt // 9500
      val forkPre = nebflow.core.compact.PingpongConfig.forkPrePositionThreshold(threshold) // 8100
      // 33600 Latin chars ≈ 8400 tokens → above the ×0.9 fork pre-position line and
      // below the hard guard. The big Read result later pushes the estimate over
      // 9500 if the swap has not happened yet.
      val initialText = "s" + ("a" * 33600)
      val initial = List(Message(MessageRole.User, Left(initialText)))
      assert(TokenEstimator.estimate(initial) > forkPre && TokenEstimator.estimate(initial) <= threshold)

      val bigFile = tmp / "big-tool-result.txt"
      os.write.over(bigFile, "B" * 8000) // ≈ 2000 tokens

      val program = for
        rounds <- IO.ref(0)
        shadowCalls <- IO.ref(0)
        mainRequests <- IO.ref(List.empty[LlmRequest])
        frames <- IO.ref(List.empty[Json])
        llm = new LlmHandle[IO]:
          def send(req: LlmRequest): IO[LlmResponse] =
            shadowCalls.update(_ + 1) *>
              IO.pure(
                LlmResponse(
                  "<analysis>scratch</analysis>\n<summary>\nPINGPONG-LEDGER\n</summary>",
                  Nil,
                  None,
                  LlmMeta(req.sessionId, req.agentId, "mock", "mock-model", 1L)
                )
              )
          def sendStream(
            req: LlmRequest,
            onAttempt: Option[FallbackAttempt => IO[Unit]] = None
          ): Stream[IO, StreamChunk] =
            Stream.eval(mainRequests.update(_ :+ req) *> rounds.getAndUpdate(_ + 1)).flatMap {
              case 0 =>
                Stream.eval(shadowReady(sid)).drain ++
                  Stream(
                    StreamChunk.ToolCallChunk(
                      ToolCall("call-big", "Read", JsonObject("file_path" -> Json.fromString(bigFile.toString)))
                    ),
                    StreamChunk.Done(None, None)
                  )
              // Round 1 is the post-swap answer; later rounds are the root agent's
              // finish-turn mail reminders — answer them too so the run settles.
              case _ =>
                Stream(StreamChunk.TextDelta("ANSWER-AFTER-SWAP"), StreamChunk.Done(None, None))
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
            sessionName = Some("pp-swap"),
            initialMessages = initial,
            contextWindow = cw,
            expectsMail = true
          ),
          "pp-actor-swap"
        )
        _ <- ref ! AgentCommand.UserInput(text = "hello", source = None)
        msgs <- awaitMessages(resources, sid, "ANSWER-AFTER-SWAP")
        shadows <- shadowCalls.get
        reqs <- mainRequests.get
        captured <- frames.get
      yield
        val body = msgs.map(_.content.fold(identity, _ => "")).mkString("\n")
        assert(body.contains("ANSWER-AFTER-SWAP"), s"session must answer the user message:\n${body.take(800)}")
        assertEquals(shadows, 1, "shadow leg (send) must run once")
        assert(reqs.size >= 2, s"main leg must reach at least the tool round + answer round, got ${reqs.size}")
        assert(
          reqs(1).messages.headOption.exists(_.textContent.contains("mode=\"pingpong\"")),
          s"second main request must dispatch on the swapped-in pingpong summary: ${reqs(1).messages.headOption.map(_.textContent.take(120))}"
        )
        assert(
          msgs.headOption.exists(_.textContent.contains("mode=\"pingpong\"")),
          s"persisted history head must be the pingpong summary: ${msgs.headOption.map(_.textContent.take(120))}"
        )
        assert(
          !captured.exists(j => j.hcursor.get[String]("type").toOption.contains("compactComplete")),
          s"pingpong pre-dispatch swap must not emit a compactComplete card frame: ${captured.map(_.hcursor.get[String]("type").toOption)}"
        )
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      // async forkTurn persists can still be flushing right after the assertion;
      // temp cleanup is best-effort (never fail the test on a trailing write).
      scala.util.Try(os.remove.all(tmp))
    end try
  }

  test("A3: screenshot-heavy emergency clean truly shrinks the context and does NOT re-trigger on the next turn") {
    val system = ActorSystem("pp-emergency-no-repeat-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      enablePingpong(tmp)
      val sid = "pp-actor-no-repeat"
      val cw = 10000
      val hardLimit = (cw * 0.95).toInt // 9500
      // One large base64 image (transport bound ≈ 32.5k tokens) pushes the estimate
      // over the hard limit; the orphan tool_result is the #5110 pairing shape.
      val bigB64 = "A" * 130000
      val initial = List(
        Message(MessageRole.User, Left("hello")),
        Message(MessageRole.User, Right(List(ContentBlock.Image(bigB64, "image/png")))),
        Message(MessageRole.Assistant, Left("ok")),
        Message(MessageRole.User, Right(List(ContentBlock.ToolResult("ghost", "stale output", Some(false)))))
      )
      assert(TokenEstimator.estimate(initial) > hardLimit)

      val program = for
        calls <- IO.ref(0)
        frames <- IO.ref(List.empty[Json])
        llm = new LlmHandle[IO]:
          def send(req: LlmRequest): IO[LlmResponse] =
            IO.raiseError(new RuntimeException("shadow send must not run in this scenario"))
          def sendStream(
            req: LlmRequest,
            onAttempt: Option[FallbackAttempt => IO[Unit]] = None
          ): Stream[IO, StreamChunk] =
            Stream.eval(calls.getAndUpdate(_ + 1)).flatMap { _ =>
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
            sessionName = Some("pp-no-repeat"),
            initialMessages = initial,
            contextWindow = cw,
            expectsMail = true
          ),
          "pp-actor-no-repeat"
        )
        _ <- ref ! AgentCommand.UserInput(text = "first question", source = None)
        afterFirst <- awaitMessages(resources, sid, "ANSWER-FIRST")
        framesAfterFirst <- frames.get
        _ <- ref ! AgentCommand.UserInput(text = "second question", source = None)
        afterSecond <- awaitMessages(resources, sid, "ANSWER-SECOND")
        framesAfterSecond <- frames.get
      yield
        // ① cleaned context truly shrank: no image payload, no orphan tool_result,
        //    and the estimate is below the hard limit (so the guard cannot re-fire).
        val body1 = afterFirst.map(_.content.fold(identity, _ => "")).mkString("\n")
        assert(body1.contains("ANSWER-FIRST"), s"first turn must answer: ${body1.take(600)}")
        assert(
          !afterFirst.exists(m => m.content.toOption.exists(_.exists(_.isInstanceOf[ContentBlock.Image]))),
          s"no image payload may remain after the emergency clean: $afterFirst"
        )
        assert(
          !afterFirst.exists(_.content.toOption.exists(_.exists {
            case ContentBlock.ToolResult(id, _, _) => id == "ghost"
            case _ => false
          })),
          s"orphan tool_result must be gone: $afterFirst"
        )
        assert(
          TokenEstimator.estimate(afterFirst) < hardLimit,
          s"context estimate after clean must fall below hardLimit=$hardLimit, got ${TokenEstimator.estimate(afterFirst)}"
        )
        // ② not repeated: exactly one compactComplete frame across two turns.
        val c1 = framesAfterFirst.count(j => j.hcursor.get[String]("type").toOption.contains("compactComplete"))
        val c2 = framesAfterSecond.count(j => j.hcursor.get[String]("type").toOption.contains("compactComplete"))
        assertEquals(c1, 1, "first turn: exactly one (effective) emergency completion frame")
        assertEquals(c2, 1, s"second turn must NOT re-trigger emergency compact or emit another card (was $c2)")
        val body2 = afterSecond.map(_.content.fold(identity, _ => "")).mkString("\n")
        assert(body2.contains("ANSWER-SECOND"), s"second turn must answer: ${body2.take(600)}")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      // async forkTurn persists can still be flushing right after the assertion;
      // temp cleanup is best-effort (never fail the test on a trailing write).
      scala.util.Try(os.remove.all(tmp))
    end try
  }

  test("A2: pingpong-mode emergency path tags frame mode=pingpong, repairs orphan tool_result, and continues to answer") {
    val system = ActorSystem("pp-emergency-mode-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      enablePingpong(tmp)
      val sid = "pp-actor-emergency"
      val cw = 10000
      val hardLimit = (cw * 0.95).toInt // 9500
      // 40000 Latin chars ≈ 10000 tokens > hardLimit → P0-2 hard guard fires first.
      // The history also carries an orphan tool_result in the middle (the #5110
      // incident shape) which emergencyClean must strip.
      val initial = List(
        Message(MessageRole.User, Left("u" + ("c" * 40000))),
        Message(MessageRole.Assistant, Left("earlier reply")),
        Message(MessageRole.User, Right(List(ContentBlock.ToolResult("ghost", "stale output", Some(false)))))
      )
      assert(TokenEstimator.estimate(initial) > hardLimit)

      val program = for
        calls <- IO.ref(0)
        requests <- IO.ref(List.empty[LlmRequest])
        frames <- IO.ref(List.empty[Json])
        llm = new LlmHandle[IO]:
          def send(req: LlmRequest): IO[LlmResponse] =
            IO.raiseError(new RuntimeException("shadow send must not run when hard guard fires first"))
          def sendStream(
            req: LlmRequest,
            onAttempt: Option[FallbackAttempt => IO[Unit]] = None
          ): Stream[IO, StreamChunk] =
            Stream.eval(requests.update(_ :+ req) *> calls.getAndUpdate(_ + 1)).flatMap { _ =>
              Stream(StreamChunk.TextDelta("ANSWER-AFTER-EMERGENCY"), StreamChunk.Done(None, None))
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
            sessionName = Some("pp-emergency"),
            initialMessages = initial,
            contextWindow = cw,
            expectsMail = true
          ),
          "pp-actor-emergency"
        )
        _ <- ref ! AgentCommand.UserInput(text = "how is it going", source = None)
        msgs <- awaitMessages(resources, sid, "ANSWER-AFTER-EMERGENCY")
        reqs <- requests.get
        captured <- frames.get
      yield
        val body = msgs.map(_.content.fold(identity, _ => "")).mkString("\n")
        assert(body.contains("ANSWER-AFTER-EMERGENCY"), s"session must auto-continue after emergency clean:\n${body.take(800)}")
        assert(reqs.nonEmpty, "at least one LLM request must be dispatched after the emergency clean")
        val ghostRequest = reqs.find(_.messages.exists(_.content.toOption.exists(_.exists {
          case ContentBlock.ToolResult(id, _, _) => id == "ghost"
          case _ => false
        })))
        assert(ghostRequest.isEmpty, s"orphan tool_result must be dropped before every wire request: ${ghostRequest.map(_.messages)}")
        val compactFrames = captured.filter(j => j.hcursor.get[String]("type").toOption.contains("compactComplete"))
        assertEquals(compactFrames.size, 1, s"expected one compactComplete frame, got: ${captured.map(_.noSpaces)}")
        val frame = compactFrames.head
        assertEquals(frame.hcursor.get[String]("mode").toOption, Some("pingpong"), s"pingpong frame must carry mode: ${frame.noSpaces}")
        assertEquals(frame.hcursor.get[Boolean]("emergency").toOption, Some(true))
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      // async forkTurn persists can still be flushing right after the assertion;
      // temp cleanup is best-effort (never fail the test on a trailing write).
      scala.util.Try(os.remove.all(tmp))
    end try
  }

end PingpongCompactActorSpec
