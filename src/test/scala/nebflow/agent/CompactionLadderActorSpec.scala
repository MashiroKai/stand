package nebflow.agent

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import fs2.Stream
import io.circe.Json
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

  /**
   * #5274 bounded overflow loop fixture: every request (normal or compact)
   * fails with a context-overflow 400-class error.
   */
  private class AlwaysOverflowLlm(
    normalCalls: cats.effect.Ref[IO, Int],
    compactCalls: cats.effect.Ref[IO, Int],
    allCalls: cats.effect.Ref[IO, Int]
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
      Stream.eval(allCalls.update(_ + 1)) >>
        Stream.eval(if isCompact(req) then compactCalls.update(_ + 1) else normalCalls.update(_ + 1)) >>
        Stream.raiseError[IO](new RuntimeException(overflowMsg))

  /**
   * #5274 reset-on-success fixture: normal call #1 overflows, the compact call
   * succeeds, normal call #2 succeeds (resets the counter), normal call #3
   * overflows again (must start a fresh ladder, proving the reset), normal
   * call #4 succeeds.
   */
  private class ResetOnSuccessLlm(
    normalCalls: cats.effect.Ref[IO, Int],
    compactCalls: cats.effect.Ref[IO, Int]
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
      if isCompact(req) then
        Stream.eval(compactCalls.update(_ + 1)) >>
          Stream(StreamChunk.TextDelta("COMPACTED SUMMARY"), StreamChunk.Done(None, None))
      else
        Stream.eval(normalCalls.update(_ + 1)) >>
          Stream.eval(normalCalls.get).flatMap {
            case 1 | 3 => Stream.raiseError[IO](new RuntimeException(overflowMsg))
            case 2 => Stream(StreamChunk.TextDelta("DONE-FIRST"), StreamChunk.Done(None, None))
            case _ => Stream(StreamChunk.TextDelta("DONE-SECOND"), StreamChunk.Done(None, None))
          }

  private def awaitErrorFrame(events: cats.effect.Ref[IO, List[Json]], timeoutMs: Long): IO[List[Json]] =
    def go(deadline: Long): IO[List[Json]] =
      events.get.flatMap { evs =>
        if evs.exists(_.hcursor.downField("type").as[String].contains("error")) then IO.pure(evs)
        else if System.currentTimeMillis() > deadline then IO.pure(evs)
        else IO.sleep(100.millis) *> go(deadline)
      }
    go(timeoutMs)

  private def errorMessageOf(events: List[Json]): Option[String] =
    events
      .find(_.hcursor.downField("type").as[String].contains("error"))
      .flatMap(_.hcursor.downField("message").as[String].toOption)

  private def hasEvent(events: List[Json], tpe: String): Boolean =
    events.exists(_.hcursor.downField("type").as[String].contains(tpe))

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

  test(
    "AlwaysOverflowLlm: overflow compaction loop is bounded — one complete ladder, then fatal error frame, no frozen, no new requests"
  ) {
    val system = ActorSystem("overflow-loop-cap-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      val program = for
        normalCalls <- IO.ref(0)
        compactCalls <- IO.ref(0)
        allCalls <- IO.ref(0)
        events <- IO.ref(List.empty[Json])
        llm = new AlwaysOverflowLlm(normalCalls, compactCalls, allCalls)
        resources <- mkResources(system, tmp, llm)
        agentDef = AgentDef(name = "standalone-agent", description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = json => events.update(_ :+ json),
            depth = 0,
            parentRef = None,
            sessionId = Some("cap-agent"),
            sessionName = Some("cap"),
            initialMessages = toolHistory(10),
            expectsMail = false
          ),
          "cap-agent"
        )
        _ <- ref ! AgentCommand.UserInput(text = "hello", source = None)
        evs <- awaitErrorFrame(events, System.currentTimeMillis() + 20_000L)
        normal1 <- normalCalls.get
        compact1 <- compactCalls.get
        total1 <- allCalls.get
        _ <- IO.sleep(800.millis)
        total2 <- allCalls.get
      yield
        // One complete ladder = L0 compact + L1 slim compact + L2 emergency compact;
        // L3 is the mechanical degraded summary (no LLM call).
        assertEquals(
          compact1,
          3,
          "exactly one complete ladder may run; if CompactionComplete(Right) cleared the counter a second ladder (6 compacts) would run"
        )
        assertEquals(normal1, 2, "one initial overflow + at most one re-overflow after the complete ladder")
        assertEquals(
          total1,
          1 + 3 + 1,
          "bounded total = 1 initial overflow + 3 in-ladder LLM calls + at most 1 post-ladder overflow"
        )
        assert(hasEvent(evs, "error"), s"must emit a terminal error frame, got $evs")
        val msg = errorMessageOf(evs).getOrElse("")
        assert(msg.contains("上下文超出模型上限"), s"error frame must carry the actionable zh text: $msg")
        assert(
          msg.contains("已完整压缩 1 轮"),
          s"error frame must state how many full compaction rounds ran: $msg"
        )
        assert(msg.contains("start a new session"), s"error frame must carry the actionable en text: $msg")
        assert(
          !msg.contains("400") && !msg.contains("HttpError") && !msg.toLowerCase.contains("contextwindowexceedederror"),
          s"error frame must not leak HTTP status or internal class names: $msg"
        )
        assert(!hasEvent(evs, "frozen"), "context overflow must not freeze the agent")
        assertEquals(total2, total1, "no new LLM requests may arrive in the observation window")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(tmp)
    end try
  }

  test("before==after: a no-shrink L3 compaction still counts the round and is bounded") {
    val system = ActorSystem("overflow-loop-cap-before-after-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      val program = for
        normalCalls <- IO.ref(0)
        compactCalls <- IO.ref(0)
        allCalls <- IO.ref(0)
        events <- IO.ref(List.empty[Json])
        llm = new AlwaysOverflowLlm(normalCalls, compactCalls, allCalls)
        resources <- mkResources(system, tmp, llm)
        agentDef = AgentDef(name = "standalone-agent", description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = json => events.update(_ :+ json),
            depth = 0,
            parentRef = None,
            sessionId = Some("before-after-agent"),
            sessionName = Some("before-after"),
            initialMessages = Nil,
            expectsMail = false
          ),
          "before-after-agent"
        )
        _ <- ref ! AgentCommand.UserInput(text = "hello", source = None)
        evs <- awaitErrorFrame(events, System.currentTimeMillis() + 20_000L)
        normal1 <- normalCalls.get
        compact1 <- compactCalls.get
        total1 <- allCalls.get
        _ <- awaitSessionText(resources, "before-after-agent", "<context-compact")
        postMsgs <- resources.sessionStore.loadMessagesForSession("before-after-agent")
        _ <- IO.sleep(500.millis)
        total2 <- allCalls.get
      yield
        // Single-message history: L1 slim is skipped (no compactable tool results),
        // so the ladder is L0 compact fail + L2 compact fail + L3 mechanical.
        assertEquals(compact1, 2, "L0 + L2 compact calls; L1 slim skipped for a tool-less history")
        assertEquals(normal1, 2, "initial overflow + one re-overflow that hits the cap")
        assertEquals(total1, 1 + 2 + 1, "bounded total for this shape")
        assertEquals(
          postMsgs.size,
          1,
          s"L3 replaced 1 message with 1 summary message (before==after) — cap must still bound the loop, got $postMsgs"
        )
        assert(hasEvent(evs, "error"), "must end with the fatal error frame")
        assert(!hasEvent(evs, "frozen"), "must not freeze")
        assertEquals(total2, total1, "no new LLM requests in the observation window")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(tmp)
    end try
  }

  test(
    "overflow round counter is cleared by a successful normal model reply — a later overflow starts a fresh ladder"
  ) {
    val system = ActorSystem("overflow-loop-cap-reset-test")
    val tmp = os.temp.dir()
    val prevRoot = PathUtil.dataRoot
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tmp / "data")
    try
      val program = for
        normalCalls <- IO.ref(0)
        compactCalls <- IO.ref(0)
        events <- IO.ref(List.empty[Json])
        llm = new ResetOnSuccessLlm(normalCalls, compactCalls)
        resources <- mkResources(system, tmp, llm)
        agentDef = AgentDef(name = "standalone-agent", description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = json => events.update(_ :+ json),
            depth = 0,
            parentRef = None,
            sessionId = Some("reset-agent"),
            sessionName = Some("reset"),
            initialMessages = toolHistory(10),
            expectsMail = false
          ),
          "reset-agent"
        )
        _ <- ref ! AgentCommand.UserInput(text = "first", source = None)
        _ <- awaitSessionText(resources, "reset-agent", "DONE-FIRST")
        _ <- IO.sleep(400.millis)
        _ <- ref ! AgentCommand.UserInput(text = "second", source = None)
        body <- awaitSessionText(resources, "reset-agent", "DONE-SECOND")
        compacts <- compactCalls.get
        normals <- normalCalls.get
        evs <- events.get
      yield
        assert(
          body.contains("DONE-SECOND"),
          s"a second overflow after a successful normal reply must trigger a fresh ladder: ${body.take(600)}"
        )
        assertEquals(compacts, 2, "one successful compact per overflow cycle (counter reset allowed the second)")
        assertEquals(normals, 4, "call1 overflow → call2 success → call3 overflow → call4 success")
        assert(!hasEvent(evs, "error"), "no fatal error may be emitted when the counter was reset by success")
        assert(!hasEvent(evs, "frozen"), "must not freeze")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(tmp)
    end try
  }

  test("compressible overflow: full L0→L1→L2→L3 ladder then a successful normal turn recovers (regression guard)") {
    val system = ActorSystem("overflow-loop-cap-recover-test")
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
        events <- IO.ref(List.empty[Json])
        llm = new LadderLlm(
          normalCalls,
          compactCalls,
          compactMessages,
          normalFailFirst = true,
          compactFailCount = 99
        )
        resources <- mkResources(system, tmp, llm)
        agentDef = AgentDef(name = "standalone-agent", description = "test", tools = List("Read"), systemPrompt = "")
        ref <- system.spawn(
          AgentActor(
            agentDef = agentDef,
            resources = resources,
            wsSend = json => events.update(_ :+ json),
            depth = 0,
            parentRef = None,
            sessionId = Some("recover-agent"),
            sessionName = Some("recover"),
            initialMessages = toolHistory(10),
            expectsMail = false
          ),
          "recover-agent"
        )
        _ <- ref ! AgentCommand.UserInput(text = "hello", source = None)
        body <- awaitSessionText(resources, "recover-agent", "DONE")
        compacts <- compactCalls.get
        normals <- normalCalls.get
        evs <- events.get
      yield
        assert(body.contains("DEGRADED SUMMARY"), s"L3 must still produce the degraded summary: ${body.take(600)}")
        assert(body.contains("DONE"), s"the normal turn after L3 must succeed: ${body.take(600)}")
        assertEquals(compacts, 3, "L0, L1 and L2 compact attempts each exactly once")
        assertEquals(normals, 2, "one overflow + one successful resumed normal turn")
        assert(!hasEvent(evs, "error"), "a recovered overflow must not emit an error frame")
        assert(!hasEvent(evs, "frozen"), "a recovered overflow must not freeze")
        assert(!body.contains(CompactionTerminal.Marker), "must not end with a compaction terminal")
      program.unsafeRunSync()
    finally
      nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(tmp)
    end try
  }
end CompactionLadderActorSpec
