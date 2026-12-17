package nebflow.agent

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import fs2.Stream
import io.circe.JsonObject
import munit.FunSuite
import nebflow.actor.*
import nebflow.core.compact.{CompactUtils, HistoryArchiver}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ImageLimitRetry, ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*

import scala.concurrent.duration.*

/** Task #5251 (a): main-loop actor path uses the wrapped LLM handle — an
 *  image-limit 400 strips the OLDEST image(s) request-side, retries, the turn
 *  answers, and the PERSISTED history keeps all original images untouched
 *  (request-body-only rule). Tool pairing stays legal.
 */
class ImageLimitRetryActorSpec extends FunSuite:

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

  private def imageData(msgs: List[Message]): List[String] =
    msgs.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.Image(d, _) => d }

  test("A-IMG: main-loop 400 strips oldest image request-side, retries, answers; persisted history unchanged") {
    ImageLimitRetry.clearLearned()
    val system = ActorSystem("image-limit-retry-actor-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      val sid = "img-retry-actor"
      val cw = 131072
      val initial = List(
        Message(MessageRole.User, Left("hello")),
        Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("t1", "Bash", JsonObject.empty)))),
        Message(MessageRole.User, Right(List(ContentBlock.ToolResult("t1", "RESULT-1", Some(false))))),
        Message(
          MessageRole.User,
          Right(
            List(ContentBlock.Text("pictures")) ++
              (1 to 4).toList.map(i => ContentBlock.Image(s"IMG$i", "image/png"))
          )
        )
      )
      val program = for
        seen <- IO.ref(List.empty[List[Message]])
        llm = new LlmHandle[IO]:
          def send(req: LlmRequest): IO[LlmResponse] =
            IO.raiseError(new RuntimeException("non-stream send must not run in this scenario"))
          def sendStream(
            req: LlmRequest,
            onAttempt: Option[FallbackAttempt => IO[Unit]] = None
          ): Stream[IO, StreamChunk] =
            Stream.eval(seen.update(_ :+ req.messages)).flatMap { _ =>
              val n = imageData(req.messages).size
              if n > 2 then
                val msg = s"Invalid multimodal request: $n image items, above limit of 2"
                val att = FallbackAttempt(
                  providerId = "stub",
                  model = "stub-model",
                  reason = Some(FailoverReason.Format),
                  permanence = Some(ErrorPermanence.Permanent),
                  durationMs = 1L,
                  retriesUsed = 0,
                  timestamp = "t",
                  message = Some(msg)
                )
                Stream.raiseError[IO](new FallbackExhaustedError(List(att)))
              else Stream(StreamChunk.TextDelta("ANSWER-IMG-RETRY"), StreamChunk.Done(None, None))
            }
        wrapped = ImageLimitRetry.wrapHandle(llm)
        resources <- mkResources(system, tmp, wrapped, cw)
        agentDef = AgentDef(name = MainBotIdentity.Name, description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = _ => IO.unit,
            depth = 0,
            parentRef = None,
            sessionId = Some(sid),
            sessionName = Some("img-retry"),
            initialMessages = initial,
            contextWindow = cw,
            expectsMail = false
          ),
          "img-retry-actor"
        )
        _ <- ref ! AgentCommand.UserInput(text = "describe the pictures", source = None)
        persisted <- awaitMessages(resources, sid, "ANSWER-IMG-RETRY")
        reqs <- seen.get
      yield
        val body = persisted.map(_.content.fold(identity, _ => "")).mkString("\n")
        assert(body.contains("ANSWER-IMG-RETRY"), s"turn must answer after image-limit retry: ${body.take(400)}")
        assertEquals(reqs.size, 2, s"one 400 + one stripped retry expected, got ${reqs.size}")
        assertEquals(imageData(reqs.head), List("IMG1", "IMG2", "IMG3", "IMG4"))
        assertEquals(imageData(reqs(1)), List("IMG3", "IMG4"), "oldest images must be stripped first")
        assert(reqs(1).exists(_.textContent.contains("pictures")), "text unchanged in retried request")
        // persisted history is untouched by the request-side strip: all 4 original images survive
        assertEquals(
          imageData(persisted),
          List("IMG1", "IMG2", "IMG3", "IMG4"),
          s"persisted history must keep the original images: $persisted"
        )
        assert(
          persisted.exists(_.content.toOption.exists(_.exists {
            case ContentBlock.ToolResult(_, c, _) => c == "RESULT-1"
            case _ => false
          })),
          "persisted tool_result unchanged"
        )
        assertEquals(CompactUtils.toolPairViolations(persisted), Nil, "persisted history must stay pair-legal")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      scala.util.Try(os.remove.all(tmp))
    end try
  }

end ImageLimitRetryActorSpec
