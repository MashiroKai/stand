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
 * 2026-12-18 「自动压缩死循环」回归（三条不变量）:
 *
 *   现场条件：provider 不报 inputTokens + 历史有超大内容（保留尾部里 1.3M base64
 *   字符的截图 ≈ 325k tokens）+ 有排队用户输入（带 replyTo 的 UserInput）。
 *
 *   改前：压缩完成后若估算仍高于阈值（=40% 旧口径/保留尾部图片原样留下），续轮
 *   立即再次触发自动压缩（每轮一次 Compact LLM 调用），排队输入永不处理、没有
 *   正常回合。改后：有界压缩（≤ 小上限）、排队输入被处理、正常回合产出回复。
 *
 *   同一份历史两种 provider：不报 usage 与报 usage 的服务（后者压缩完成会清
 *   latestUsage，续轮仍走估算路径）都必须不再循环。
 */
class AutoCompactLivelockSpec extends FunSuite:

  private val compactSignature = nebflow.prompts.PromptCatalog.Compact.ReminderSignature

  private def isCompactRequest(req: LlmRequest): Boolean =
    req.messages.exists(
      _.content.fold(t => t.replace("\r", "").contains(compactSignature), _ => false)
    )

  private def allText(req: LlmRequest): String =
    req.messages
      .map(m => m.content.fold(identity, blocks => blocks.collect { case ContentBlock.Text(t) => t }.mkString("\n")))
      .mkString("\n")

  private val dummyRef: ActorRef[AgentEvent] = new ActorRef[AgentEvent]:
    def path: ActorPath = ActorPath("test", Nil)
    def !(msg: AgentEvent): IO[Unit] = IO.unit
    def ?[Reply](makeMsg: ActorRef[Reply] => AgentEvent, timeout: Option[FiniteDuration]): IO[Reply] =
      IO.raiseError(new UnsupportedOperationException("ask not expected in this test"))

  /** 现场复刻：超大工具结果（60k chars）+ 旧前缀 + 保留尾部超大图片（≈325k tokens）。 */
  private def livelockHistory(): List[Message] =
    List(
      Message(MessageRole.User, Left("task: review the repo")),
      Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("t1", "Bash", io.circe.JsonObject.empty, None)))),
      Message(MessageRole.User, Right(List(ContentBlock.ToolResult("t1", "T" * 60_000, None)))),
      Message(MessageRole.Assistant, Left("step 1 done")),
      Message(MessageRole.User, Left("continue with the screenshot review")),
      Message(MessageRole.Assistant, Left("working on it")),
      Message(MessageRole.User, Right(List(ContentBlock.Image("A" * 1_300_000, "image/png"))))
    )

  /**
   * provider 桩：compact 请求延迟 150ms（模拟线上 LLM 耗时，期间别的输入会被
   * 排队）后返回摘要；普通请求返回正常文本。`reportedUsage` 控制 provider 是否
   * 上报 inputTokens（两种 provider 场景共用这份历史）。
   */
  private class LivelockLlm(
    normalCalls: cats.effect.Ref[IO, Int],
    compactCalls: cats.effect.Ref[IO, Int],
    normalRequests: cats.effect.Ref[IO, List[LlmRequest]],
    reportedUsage: Option[TokenUsage]
  ) extends LlmHandle[IO]:

    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("send not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      if isCompactRequest(req) then
        Stream.eval(compactCalls.update(_ + 1)) >>
          Stream.eval(IO.sleep(150.millis)) >>
          Stream(StreamChunk.TextDelta("COMPACTED SUMMARY"), StreamChunk.Done(None, reportedUsage))
      else
        Stream.eval(normalCalls.update(_ + 1)) >>
          Stream.eval(normalRequests.update(_ :+ req)) >>
          Stream(StreamChunk.TextDelta("DONE-NORMAL"), StreamChunk.Done(None, reportedUsage))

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
      contextWindow = 1_000_000,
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

  private def waitUntil[A](deadlineMs: Long, interval: FiniteDuration = 50.millis)(
    check: IO[Option[A]]
  ): IO[Option[A]] =
    def go(deadline: Long): IO[Option[A]] =
      check.flatMap {
        case some @ Some(_) => IO.pure(some)
        case None =>
          if System.currentTimeMillis() > deadline then IO.pure(None)
          else IO.sleep(interval) *> go(deadline)
      }
    go(System.currentTimeMillis() + deadlineMs)

  private def runLivelockCase(reportedUsage: Option[TokenUsage], label: String): Unit =
    val system = ActorSystem(s"auto-compact-livelock-$label")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    val sid = s"livelock-$label"
    try
      val program = for
        normalCalls <- IO.ref(0)
        compactCalls <- IO.ref(0)
        normalRequests <- IO.ref(List.empty[LlmRequest])
        llm = new LivelockLlm(normalCalls, compactCalls, normalRequests, reportedUsage)
        resources <- mkResources(system, tmp, llm)
        agentDef = AgentDef(name = "standalone-agent", description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = _ => IO.unit,
            depth = 0,
            parentRef = None,
            sessionId = Some(sid),
            sessionName = Some("livelock"),
            initialMessages = livelockHistory(),
            contextWindow = 1_000_000,
            expectsMail = false
          ),
          sid
        )
        // 触发首个回合：估算（≈325k tokens）> 阈值（256k）⇒ 自动压缩。
        _ <- ref ! AgentCommand.UserInput(text = "kick-start", source = None)
        _ <- waitUntil(5000L)(compactCalls.get.map(n => Option.when(n >= 1)(n)))
        // 压缩在飞（150ms 窗口）期间排入一条带 replyTo 的用户输入（现场 remainingUser=1）。
        _ <- ref ! AgentCommand.UserInput(
          text = "QUEUED-USER-SUPPLEMENT",
          replyTo = Some(dummyRef),
          source = Some("mail")
        )
        normalSeen <- waitUntil(6000L) {
          normalRequests.get.map { reqs =>
            Option.when(reqs.exists(r => allText(r).contains("QUEUED-USER-SUPPLEMENT")))(reqs)
          }
        }
        // 再观察 500ms：确认没有残余的空转循环（计数器不再增长）。
        _ <- IO.sleep(500.millis)
        compacts <- compactCalls.get
        normals <- normalCalls.get
        reqs <- normalRequests.get
      yield
        assert(
          compacts >= 1,
          s"[$label] auto-compaction must still trigger once on an over-threshold history, got $compacts"
        )
        assert(
          compacts <= 3,
          s"[$label] auto-compaction must be bounded (no livelock loop), got $compacts compact LLM calls"
        )
        assert(
          normals >= 1,
          s"[$label] a normal turn must run after compaction (queued input not starved), got $normals normal calls"
        )
        assert(
          normalSeen.isDefined,
          s"[$label] queued user input QUEUED-USER-SUPPLEMENT must be processed in a normal request; " +
            s"normalCalls=$normals compactCalls=$compacts"
        )
        assert(
          reqs.exists(r => allText(r).contains("QUEUED-USER-SUPPLEMENT")),
          s"[$label] a normal LLM request must carry the queued user input text"
        )
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(tmp)
    end try
  end runLivelockCase

  test("livelock: provider that does NOT report inputTokens — bounded compaction, queued input processed") {
    runLivelockCase(None, "no-usage")
  }

  test("livelock: same history with a provider that DOES report usage — bounded compaction, queued input processed") {
    runLivelockCase(Some(TokenUsage(inputTokens = 15000, outputTokens = 100)), "with-usage")
  }

end AutoCompactLivelockSpec
