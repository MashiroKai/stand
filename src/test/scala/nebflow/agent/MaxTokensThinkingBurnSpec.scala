package nebflow.agent

import cats.effect.IO
import cats.effect.{Ref}
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import fs2.Stream
import io.circe.{Json, JsonObject}
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.*
import nebflow.pilogic.*
import nebflow.pilogic.LoopTestKit.*
import nebflow.shared.*

import scala.concurrent.duration.*

/**
 * #5431 思考空烧修复——提交 A 的逐型现场测试：
 *
 *   1. `max_tokens` 映射成 `StopReason.Length` 后经 PiProviderPort 进入 LoopRuntime 的
 *      行为（纯思考空转 / 正文截断 / 工具参数截断 / 带完整工具调用同时到上限）；
 *   2. Actor 主链（AgentFinishTurn ladder）：纯思考 + 正文空 + 无工具 + `max_tokens`
 *      改走 handleEmptyResponse 的 isMaxTokens 链（maxTokens 帧 + MaxTokensStubText 收尾）；
 *   3. 正文截断（text 非空 + `max_tokens`）主链行为不变：正文保留、按普通 done 收尾。
 */
class MaxTokensThinkingBurnSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-5431-thinking-burn"
  private val originalRoot: os.Path = PathUtil.dataRoot

  override def afterAll(): Unit =
    nebflow.core.LlmLogWriter.setEnabled(true)
    PathUtil.setDataRoot(originalRoot)

  override def beforeEach(context: munit.BeforeEach): Unit =
    nebflow.core.LlmLogWriter.setEnabled(false)

  // ── 1. max_tokens 字符串 → Length → LoopRuntime 逐型 ────────────────────────

  /** 与 AgentStreamPipelines.aggregateChunks 同形的测试聚合（覆盖本组用例全部块型）。 */
  private def aggregate(chunks: List[StreamChunk]): ConsumeResult =
    val text = chunks.collect { case StreamChunk.TextDelta(d) => d }.mkString
    val thinking = chunks.collect { case StreamChunk.ThinkingDelta(d) => d }.mkString
    val toolCalls = chunks.collect { case StreamChunk.ToolCallChunk(tc) => tc }
    val stopReason = chunks.collectFirst { case StreamChunk.Done(sr, _, _, _) => sr }.flatten
    ConsumeResult(
      text = text,
      toolCalls = toolCalls,
      results = Nil,
      stopReason = stopReason,
      thinking = Option.when(thinking.nonEmpty)(thinking)
    )

  private def runPort(
    scripts: List[List[StreamChunk]],
    executor: ToolExecutor[IO]
  ): IO[(RunOutcome, Vector[LoopEvent], Vector[ProviderRequest])] =
    for
      ref <- Ref.of[IO, List[List[StreamChunk]]](scripts)
      port = new PiLoopWiring.PiProviderPort(
        () =>
          fs2.Stream
            .eval(ref.modify {
              case head :: tail => (tail, head)
              case Nil => (Nil, List.empty[StreamChunk])
            })
            .flatMap(chunks =>
              if chunks.nonEmpty then fs2.Stream.emits(chunks)
              else fs2.Stream.raiseError[IO](new RuntimeException("scripted provider exhausted"))
            ),
        aggregate
      )
      sinkRef <- Ref.of[IO, Vector[LoopEvent]](Vector.empty)
      reqsRef <- Ref.of[IO, Vector[ProviderRequest]](Vector.empty)
      // 包一层记录请求的 port（PiProviderPort 不记请求）
      recordingPort = new ProviderPort[IO]:
        def stream(req: ProviderRequest, signal: AbortSignal[IO]): IO[ProviderStream] =
          reqsRef.update(_ :+ req) *> port.stream(req, signal)
      out <- AgentLoop
        .make[IO]
        .run(
          seedOf(
            recordingPort,
            executor,
            recordingSink(sinkRef),
            context = LoopContext(Vector(LoopMessage(LoopMessageRole.User, Json.fromString("hi"))))
          )
        )
      evs <- sinkRef.get
      reqs <- reqsRef.get
    yield (out, evs, reqs)

  test("#5431 现场一（纯思考空转）：thinking + 正文空 + 无工具 + max_tokens ⇒ Length ⇒ TurnEnded(Truncated)"):
    val thinkingOnly = List(
      StreamChunk.ThinkingDelta("burned the whole output budget"),
      StreamChunk.Done(Some("max_tokens"), None)
    )
    RecordingExecutor.make().flatMap { rec =>
      runPort(List(thinkingOnly), rec.executor).flatMap { (out, evs, _) =>
        assertEquals(evs.collect { case LoopEvent.TurnEnded(_, _, _, o) => o }, Vector(TurnEndOutcome.Truncated))
        assert(out.isInstanceOf[RunOutcome.Completed])
        rec.calls.map(calls => assertEquals(calls, Vector.empty))
      }
    }

  test("#5431 现场二（正文截断）：text + max_tokens ⇒ Length（outcome Truncated，截断正文原样保留）"):
    val truncatedText = List(
      StreamChunk.TextDelta("partial answer"),
      StreamChunk.Done(Some("max_tokens"), None)
    )
    runPort(List(truncatedText), ToolExecutor.failing[IO]("no-executor")).map { (out, evs, _) =>
      out match
        case RunOutcome.Completed(msgs) =>
          assertEquals(msgs.size, 1)
          assert(msgs.head.content.noSpaces.contains("partial answer"))
        case other => fail(s"expected Completed, got $other")
      assertEquals(evs.collect { case LoopEvent.TurnEnded(_, _, _, o) => o }, Vector(TurnEndOutcome.Truncated))
    }

  test("#5431 现场三（工具参数截断）：ToolCallChunk(截断 args) + max_tokens ⇒ 整批不执行 + 截断错误结果"):
    val truncatedCall = List(
      StreamChunk.ToolCallChunk(
        nebflow.shared.ToolCall("c-trunc", "Write", JsonObject("__nebflow_raw_args__" -> Json.fromString("{\"file_path\":\"a.txt\"")))
      ),
      StreamChunk.Done(Some("max_tokens"), None)
    )
    val after = List(StreamChunk.TextDelta("after"), StreamChunk.Done(Some("end_turn"), None))
    RecordingExecutor.make().flatMap { rec =>
      runPort(List(truncatedCall, after), rec.executor).flatMap { (out, evs, reqs) =>
        rec.calls.map { calls =>
          assertEquals(calls, Vector.empty) // 截断调用绝不执行
          val turnEnded = evs.collect { case LoopEvent.TurnEnded(_, _, tr, o) => (tr, o) }
          assertEquals(turnEnded(0)._2, TurnEndOutcome.Truncated)
          assert(
            turnEnded(0)._1.exists(m => m.content.hcursor.get[String]("output").contains("tool call truncated by length"))
          )
          assert(
            reqs(1).messages.exists(m =>
              m.role == LoopMessageRole.ToolResult &&
                m.content.hcursor.get[String]("output").contains("tool call truncated by length")
            )
          )
          assert(out.isInstanceOf[RunOutcome.Completed])
        }
      }
    }

  test("#5431 现场四（带完整工具调用同时到上限）：完整 ToolCallChunk + max_tokens ⇒ 同样走 Length 整批拒执"):
    val completeCall = List(
      StreamChunk.ToolCallChunk(nebflow.shared.ToolCall("c-full", "Read", JsonObject("file_path" -> "a.txt".asJson))),
      StreamChunk.Done(Some("max_tokens"), None)
    )
    val after = List(StreamChunk.TextDelta("after"), StreamChunk.Done(Some("end_turn"), None))
    RecordingExecutor.make().flatMap { rec =>
      runPort(List(completeCall, after), rec.executor).flatMap { (out, evs, _) =>
        rec.calls.map { calls =>
          assertEquals(calls, Vector.empty) // 完整调用也不执行——到达输出上限即整批判截断（保守保护）
          val turnEnded = evs.collect { case LoopEvent.TurnEnded(_, _, tr, o) => (tr, o) }
          assertEquals(turnEnded(0)._2, TurnEndOutcome.Truncated)
          assert(
            turnEnded(0)._1.exists(m => m.content.hcursor.get[String]("output").contains("tool call truncated by length"))
          )
          assert(out.isInstanceOf[RunOutcome.Completed])
        }
      }
    }

  // ── 2. Actor 主链（生产路径）：max_tokens 空烧改走 maxTokens 链 ──────────────

  private class ScriptedLlm(streams: Ref[IO, List[Stream[IO, StreamChunk]]]) extends LlmHandle[IO]:
    val calls: Ref[IO, Int] = Ref.unsafe[IO, Int](0)
    def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("send not expected"))
    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.eval(calls.modify(n => (n + 1, n))).flatMap { n =>
        Stream.eval(streams.get).flatMap(_.lift(n).getOrElse(Stream.raiseError[IO](new RuntimeException(s"no stream #$n"))))
      }

  private def waitUntil(timeout: FiniteDuration, every: FiniteDuration = 25.millis)(cond: IO[Boolean]): IO[Unit] =
    def go(deadline: Long): IO[Unit] =
      cond.flatMap {
        case true => IO.unit
        case false =>
          if System.currentTimeMillis() >= deadline then
            IO.raiseError(new AssertionError(s"waitUntil: condition not met within $timeout"))
          else IO.sleep(every) >> go(deadline)
      }
    go(System.currentTimeMillis() + timeout.toMillis)

  private def setupEnv(name: String, llm: LlmHandle[IO]): IO[(ActorSystem, os.Path, SharedResources)] =
    val dir = tempRoot / name
    os.remove.all(dir)
    os.makeDir.all(dir)
    val dataDir = dir / "data"
    PathUtil.setDataRoot(dataDir)
    val system = ActorSystem(s"mt-5431-$name-${scala.util.Random.nextInt(100000)}")
    for
      resources <- SpecResources.mkResources(system, dir / "res", llm)
      _ <- IO.blocking {
        os.write.over(
          PathUtil.configJsonWritePath(dataDir),
          """{"safety":{"defaultMode":"auto-all"}}""",
          createFolders = true
        )
      }
    yield (system, dir, resources)

  private val agentDef = AgentDef(name = "Tester", description = "test", tools = List("Read"), systemPrompt = "")

  private def runRootTurn(name: String, llm: LlmHandle[IO], sid: String)(testBody: (ActorSystem, SharedResources, Ref[IO, Vector[Json]]) => IO[Unit]): IO[Unit] =
    for
      (system, _, resources) <- setupEnv(name, llm)
      frames <- Ref.of[IO, Vector[Json]](Vector.empty)
      _ <- resources.sessionStore.getOrCreateSession(sid, "session")
      ref <- system.spawn(
        AgentActor(
          agentDef = agentDef,
          resources = resources,
          wsSend = (j: Json) => frames.update(_ :+ j),
          depth = 0,
          parentRef = None,
          sessionId = Some(sid),
          sessionName = Some("session"),
          safetyMode = "auto-all",
          freezeExempt = true
        ),
        sid
      )
      _ <- ref ! AgentCommand.UserInput("do the task", None, Some("msg-5431"))
      _ <- testBody(system, resources, frames)
      _ <- system.stopAll
    yield ()

  test("#5431 Actor 现场一：纯思考 + 正文空 + max_tokens ⇒ 推 maxTokens 帧 + MaxTokensStubText 收尾（不再静默空闲）"):
    val llm = new ScriptedLlm(
      Ref.unsafe[IO, List[Stream[IO, StreamChunk]]](
        List(
          Stream(
            StreamChunk.ThinkingDelta("burned the whole output budget"),
            StreamChunk.Done(Some("max_tokens"), None)
          )
        )
      )
    )
    val sid = "task5431-actor-mat"
    runRootTurn("actor-max-tokens", llm, sid) { (_, resources, frames) =>
      waitUntil(60.seconds)(
        frames.get.map(fs => fs.exists(f => f.hcursor.get[String]("type").contains("done")))
      ) *>
        waitUntil(60.seconds)(
          resources.sessionStore
            .loadMessagesForSession(sid)
            .map(msgs => msgs.exists(_.content.fold(identity, _.mkString).contains(Defaults.MaxTokensStubText)))
        ) *>
        IO.sleep(150.millis) *>
        frames.get.flatMap { fs =>
          val types = fs.flatMap(_.hcursor.get[String]("type").toOption)
          assert(types.contains("maxTokens"), s"expected visible maxTokens frame, got $types")
          assert(
            fs.exists(f =>
              f.hcursor.get[String]("type").contains("maxTokens") &&
                f.hcursor.get[String]("sessionId").contains(sid)
            ),
            s"maxTokens frame must carry sessionId=$sid: ${fs.filter(_.noSpaces.contains("maxTokens"))}"
          )
          assert(types.contains("done"), s"expected done frame, got $types")
          assert(
            fs.exists(f =>
              f.hcursor.get[String]("type").contains("sessionBusy") &&
                f.hcursor.get[Boolean]("busy").contains(false)
            ),
            s"expected sessionBusy(false) to clear busy, got ${fs.filter(_.noSpaces.contains("sessionBusy"))}"
          )
          llm.calls.get.map(calls => assertEquals(calls, 1))
        }
    }

  test("#5431 Actor 现场二：正文截断（text 非空 + max_tokens）行为不变——正文保留、无 maxTokens 帧"):
    val llm = new ScriptedLlm(
      Ref.unsafe[IO, List[Stream[IO, StreamChunk]]](
        List(Stream(StreamChunk.TextDelta("partial answer"), StreamChunk.Done(Some("max_tokens"), None)))
      )
    )
    val sid = "task5431-actor-text"
    runRootTurn("actor-text-truncated", llm, sid) { (_, resources, frames) =>
      waitUntil(60.seconds)(
        frames.get.map(fs => fs.exists(f => f.hcursor.get[String]("type").contains("done")))
      ) *>
        waitUntil(60.seconds)(
          resources.sessionStore
            .loadMessagesForSession(sid)
            .map(msgs => msgs.exists(_.content.fold(identity, _.mkString).contains("partial answer")))
        ) *>
        IO.sleep(150.millis) *>
        frames.get.flatMap { fs =>
          val types = fs.flatMap(_.hcursor.get[String]("type").toOption)
          assert(!types.contains("maxTokens"), s"text truncation keeps normal finish (no maxTokens frame): $types")
          assert(types.contains("done"), s"expected done frame, got $types")
          assert(
            fs.exists(f =>
              f.hcursor.get[String]("type").contains("sessionBusy") &&
                f.hcursor.get[Boolean]("busy").contains(false)
            )
          )
          llm.calls.get.map(calls => assertEquals(calls, 1))
        }
    }
