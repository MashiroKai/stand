package nebflow.agent

import cats.effect.std.Dispatcher
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import fs2.Stream
import io.circe.Json
import io.circe.syntax.*
import io.circe.JsonObject
import munit.CatsEffectSuite
import nebflow.actor.{ActorSystem, AgentDef}
import nebflow.core.compact.HistoryArchiver
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.{
  FileLockManager,
  RuleGuardJudge,
  ToolContext,
  WriteCardMerge,
  WriteGateShadow
}
import nebflow.core.{RateLimiter, SafetyMode, SessionStore}
import nebflow.llm.kernel.LlmKernel
import nebflow.llm.{LlmFailureCard, ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.{
  LlmHandle,
  LlmRequest,
  LlmResponse,
  Message,
  MessageRole,
  PathUtil,
  StreamChunk,
  ThinkingConfig,
  ToolCall
}
import org.slf4j.LoggerFactory

import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * E（AGENTS.md 写入判定腿影子模式 / enforce）+ F（判定腿模型失败出卡）+ D（同任务同文件
 * 合并卡）在 `permissionDecision` 真实接线上的正负控（作者 2026-12-19 裁定）。
 */
class WriteGateDecisionSpec extends CatsEffectSuite:

  override val munitIOTimeout = 60.seconds

  private val noopLlm: LlmHandle[IO] = new LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("not used"))
    def sendStream(
      req: LlmRequest,
      onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] = Stream.empty

  private object ExecUnderTest extends AgentSessionExecution

  private def stubReply(json: String): LlmKernel.KernelReply =
    LlmKernel.KernelReply(reply = json, usage = None, providerId = "test", model = "small-llm")

  private def withJudge[A](
    mode: RuleGuardJudge.WriteGateJudgeMode,
    stub: LlmKernel.KernelCall => IO[Option[LlmKernel.KernelReply]]
  )(
    body: (SharedResources, os.Path, Ref[IO, List[LlmKernel.KernelCall]], Ref[IO, List[Json]]) => IO[A]
  ): A =
    val system = ActorSystem("write-gate-decision")
    val tmp = os.temp.dir()
    os.makeDir.all(tmp / "data")
    val prevRoot = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp / "data")
    WriteCardMerge.clear()
    try
      val program = for
        dispatcher <- Dispatcher.parallel[IO].allocated.map(_._1)
        rateLimiter <- RateLimiter.create()
        tracker <- nebflow.core.FileChangeTracker.create(tmp.toString)
        fileLocks <- FileLockManager.create
        thinkingRef <- IO.ref(ThinkingConfig())
        modelOverrides <- IO.ref(Map.empty[String, ModelCandidate])
        voiceMuted <- IO.ref(false)
        calls <- IO.ref(List.empty[LlmKernel.KernelCall])
        frames <- IO.ref(List.empty[Json])
        resources = new SharedResources(
          llm = noopLlm,
          dispatcher = dispatcher,
          sessionStore = SessionStore(tmp / "sessions", tmp / "tasks"),
          projectRoot = tmp,
          thinkingConfigRef = thinkingRef,
          rateLimiter = rateLimiter,
          fileChangeTracker = tracker,
          contextWindow = 100_000,
          agentLibrary = new AgentLibrary(tmp / "agents"),
          taskStore = FileTaskStore,
          historyArchiver = HistoryArchiver.fileSystem(tmp / "archives"),
          fileLockManager = fileLocks,
          sessionModelOverrides = modelOverrides,
          providerRegistry = null,
          healthMonitor = ProviderHealthMonitor(null),
          actorSystem = system,
          voiceMutedRef = voiceMuted
        ):
          override def effectiveSafetyMode: IO[SafetyMode] = IO.pure(SafetyMode.ConfirmEdits)
        leg = nebflow.llm.decision.RuleJudgeLeg.withKernelCall(
          call => calls.update(_ :+ call) *> stub(call),
          timeoutMs = 5000L
        )
        _ = RuleGuardJudge.install(Some(RuleGuardJudge.Face(leg)), mode)
        res <- body(resources, tmp, calls, frames)
      yield res
      program.unsafeRunSync()
    finally
      RuleGuardJudge.install(None)
      WriteCardMerge.clear()
      PathUtil.setDataRoot(prevRoot)
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(tmp)
    end try
  end withJudge

  private def editCtx(
    tmp: os.Path,
    frames: Ref[IO, List[Json]],
    taskId: String = "task-1"
  ): ToolContext =
    ToolContext(
      projectRoot = tmp.toString,
      sessionId = Some("wg-sess-1"),
      rootSessionId = Some("root-wg"),
      sessionCwd = Some(tmp.toString),
      taskId = Some(taskId),
      toolCallId = "tc-edit-1",
      agentDef = Some(AgentDef(name = "Worker", description = "write gate decision", tools = List("Edit"))),
      messages = List(Message(MessageRole.User, Left("update the workspace instructions"))),
      wsSend = Some((j: Json) => frames.update(_ :+ j))
    )

  private def editCall(path: String, id: String = "tc-edit-1"): ToolCall =
    ToolCall(id, "Edit", JsonObject("file_path" -> path.asJson, "old_string" -> "a".asJson, "new_string" -> "b".asJson))

  private def shadowLines(tmp: os.Path): List[Json] =
    val f = tmp / "data" / "events" / "write-gate-shadow.jsonl"
    if !os.exists(f) then Nil
    else os.read.lines(f).toList.flatMap(io.circe.parser.parse(_).toOption)

  // ── E：影子模式（缺省）——仍出卡，但记判定 vs 将生效 ─────────────────────

  test("shadow mode: structured AGENTS.md Edit by non-root still asks (Ask) but calls the judge and logs would=allow/block") {
    val (decAllow, callsAllow, rowsAllow) = withJudge(
      mode = RuleGuardJudge.WriteGateJudgeMode.Shadow,
      stub = _ => IO.pure(Some(stubReply("""{"decision":"allow","reason":"harmless doc update"}""")))
    ) { (res, tmp, calls, frames) =>
      val call = editCall((tmp / "AGENTS.md").toString)
      for
        d <- ExecUnderTest.permissionDecision(res, call, "wg-sess-1", editCtx(tmp, frames))
        c <- calls.get
        f <- frames.get
        rows <- IO(shadowLines(tmp))
      yield
        assertEquals(f, Nil, "shadow mode never auto-waives and never raises a failure card")
        (d, c, rows)
    }
    assertEquals(decAllow, ExecUnderTest.PermissionDecision.Ask, "shadow mode: card is still raised")
    assertEquals(callsAllow.size, 1, "shadow mode: judge is consulted")
    assertEquals(rowsAllow.size, 1, "one shadow verdict row written")
    assertEquals(rowsAllow.head.hcursor.downField("phase").as[String].toOption, Some("verdict"))
    assertEquals(rowsAllow.head.hcursor.downField("would").as[String].toOption, Some("allow"))
    assertEquals(rowsAllow.head.hcursor.downField("verdict").as[String].toOption, Some("allow"))
    assert(rowsAllow.head.hcursor.downField("target").as[String].toOption.exists(_.endsWith("AGENTS.md")))

    val (decDeny, rowsDeny) = withJudge(
      mode = RuleGuardJudge.WriteGateJudgeMode.Shadow,
      stub = _ => IO.pure(Some(stubReply("""{"decision":"deny","reason":"not clearly benign"}""")))
    ) { (res, tmp, _, frames) =>
      val call = editCall((tmp / "AGENTS.md").toString)
      for
        d <- ExecUnderTest.permissionDecision(res, call, "wg-sess-1", editCtx(tmp, frames))
        rows <- IO(shadowLines(tmp))
      yield (d, rows)
    }
    assertEquals(decDeny, ExecUnderTest.PermissionDecision.Ask)
    assertEquals(rowsDeny.head.hcursor.downField("would").as[String].toOption, Some("block"))
  }

  test("shadow mode + model failure: still asks AND emits the delegate-style llmFailure decision card") {
    val (dec, frames) = withJudge(
      mode = RuleGuardJudge.WriteGateJudgeMode.Shadow,
      stub = _ => IO.pure(None) // candidate chain exhausted / timeout
    ) { (res, tmp, _, frames) =>
      val call = editCall((tmp / "AGENTS.md").toString)
      for
        d <- ExecUnderTest.permissionDecision(res, call, "wg-sess-1", editCtx(tmp, frames))
        f <- frames.get
      yield (d, f)
    }
    assertEquals(dec, ExecUnderTest.PermissionDecision.Ask)
    assertEquals(frames.size, 1, "one llmFailure decision-leg card frame emitted")
    val hc = frames.head.hcursor
    assertEquals(hc.downField("type").as[String].toOption, Some("llmFailure"))
    assertEquals(hc.downField("decisionLeg").as[String].toOption, Some("agents_write_gate"))
    assertEquals(hc.downField("decisionLegLabel").as[String].toOption, Some("AGENTS.md 写入判定"))
    assertEquals(hc.downField("reasonKind").as[String].toOption, Some("model_failure"))
    assertEquals(hc.downField("sessionId").as[String].toOption, Some("root-wg"))
    assert(hc.downField("summary").as[String].toOption.exists(_.contains("无回文")), frames.head.noSpaces)
  }

  // ── E：enforce 模式——仅 allow 放行；deny / unavailable 一律出卡 ──────────

  test("enforce mode: allow waives the card (Allow + audit); deny and unavailable keep Ask (fail-closed)") {
    val (decAllow, callsAllow) = withJudge(
      mode = RuleGuardJudge.WriteGateJudgeMode.Enforce,
      stub = _ => IO.pure(Some(stubReply("""{"decision":"allow","reason":"benign doc edit"}""")))
    ) { (res, tmp, calls, frames) =>
      val call = editCall((tmp / "AGENTS.md").toString)
      for
        d <- ExecUnderTest.permissionDecision(res, call, "wg-sess-1", editCtx(tmp, frames))
        c <- calls.get
      yield (d, c)
    }
    assertEquals(decAllow, ExecUnderTest.PermissionDecision.Allow, "enforce: allow waives the card")
    assertEquals(callsAllow.size, 1)

    val (decDeny, denyFrames) = withJudge(
      mode = RuleGuardJudge.WriteGateJudgeMode.Enforce,
      stub = _ => IO.pure(Some(stubReply("""{"decision":"deny","reason":"unclear"}""")))
    ) { (res, tmp, _, frames) =>
      val call = editCall((tmp / "AGENTS.md").toString)
      for
        d <- ExecUnderTest.permissionDecision(res, call, "wg-sess-1", editCtx(tmp, frames))
        f <- frames.get
      yield (d, f)
    }
    assertEquals(decDeny, ExecUnderTest.PermissionDecision.Ask, "enforce: deny keeps the card")
    assertEquals(denyFrames, Nil, "an explicit deny verdict is not a model failure")

    val (decUnavail, unavailFrames) = withJudge(
      mode = RuleGuardJudge.WriteGateJudgeMode.Enforce,
      stub = _ => IO.raiseError(new RuntimeException("small-llm HTTP 503"))
    ) { (res, tmp, _, frames) =>
      val call = editCall((tmp / "AGENTS.md").toString)
      for
        d <- ExecUnderTest.permissionDecision(res, call, "wg-sess-1", editCtx(tmp, frames))
        f <- frames.get
      yield (d, f)
    }
    assertEquals(decUnavail, ExecUnderTest.PermissionDecision.Ask, "enforce: unavailable fails closed to card")
    assertEquals(unavailFrames.size, 1)
    assertEquals(unavailFrames.head.hcursor.downField("decisionLeg").as[String].toOption, Some("agents_write_gate"))
    assertEquals(unavailFrames.head.hcursor.downField("reasonKind").as[String].toOption, Some("model_failure"))
    assert(unavailFrames.head.hcursor.downField("summary").as[String].toOption.exists(_.contains("503")))
  }

  // ── 红线不进判定面：Soul.md 即使 enforce 也保持硬卡 ──────────────────────

  test("red line: Soul.md Edit is never sent to the judge (hard card in shadow and enforce)") {
    val (dec, calls, frames, rows) = withJudge(
      mode = RuleGuardJudge.WriteGateJudgeMode.Enforce,
      stub = _ => IO.pure(Some(stubReply("""{"decision":"allow","reason":"should never be asked"}""")))
    ) { (res, tmp, calls, frames) =>
      val call = editCall((tmp / "Soul.md").toString)
      for
        d <- ExecUnderTest.permissionDecision(res, call, "wg-sess-1", editCtx(tmp, frames))
        c <- calls.get
        f <- frames.get
        r <- IO(shadowLines(tmp))
      yield (d, c, f, r)
    }
    assertEquals(dec, ExecUnderTest.PermissionDecision.Ask, "Soul.md keeps the human card")
    assertEquals(calls.size, 0, "Soul.md must never reach the decision leg")
    assertEquals(rows, Nil, "Soul.md never enters the AGENTS.md shadow statistics")
    assertEquals(frames, Nil)
  }

  // ── D：同任务同文件批准的后续写入自动放行（不调判官、不再出卡） ──────────

  test("merge: an approved file in the same task is auto-allowed on later writes; other files are not") {
    val (firstDec, secondDec, otherDec, calls, frames) = withJudge(
      mode = RuleGuardJudge.WriteGateJudgeMode.Shadow,
      stub = _ => IO.pure(Some(stubReply("""{"decision":"allow","reason":"benign"}""")))
    ) { (res, tmp, calls, frames) =>
      val call = editCall((tmp / "AGENTS.md").toString)
      val ctx = editCtx(tmp, frames)
      val key = WriteCardMerge.keyOf(call, ctx).get
      val other = editCall((tmp / "sub" / "AGENTS.md").toString, "tc-edit-2")
      for
        d1 <- ExecUnderTest.permissionDecision(res, call, "wg-sess-1", ctx)
        _ <- IO(WriteCardMerge.grant(key)) // simulate the human approving the first card
        d2 <- ExecUnderTest.permissionDecision(res, call.copy(id = "tc-edit-1b"), "wg-sess-1", ctx)
        d3 <- ExecUnderTest.permissionDecision(res, other, "wg-sess-1", ctx)
        c <- calls.get
        f <- frames.get
      yield
        assertEquals(f, Nil)
        (d1, d2, d3, c, f)
    }
    assertEquals(firstDec, ExecUnderTest.PermissionDecision.Ask, "first write raises the card")
    assertEquals(secondDec, ExecUnderTest.PermissionDecision.Allow, "same task + same file after approval is allowed")
    assertEquals(otherDec, ExecUnderTest.PermissionDecision.Ask, "a different file is not covered by the grant")
    assertEquals(calls.size, 2, "the merged write never asks the judge; first + other file do")
  }

  // ── reviewDetailed：超时/异常带失败事实（F 项卡面数据源）──────────────────

  test("reviewDetailed returns failure info (summary / elapsed / model) when the judge is unavailable") {
    withJudge(
      mode = RuleGuardJudge.WriteGateJudgeMode.Shadow,
      stub = _ => IO.pure(None)
    ) { (_, _, _, _) =>
      val leg = nebflow.llm.decision.RuleJudgeLeg.withKernelCall(_ => IO.pure(None), timeoutMs = 5000L)
      val face = RuleGuardJudge.Face(leg)
      face
        .reviewDetailed("AgentInstructionWriteGate", "intent", "Edit", "Edit -> AGENTS.md", "concern")
        .map { case (verdict, infoOpt) =>
          assertEquals(verdict, nebflow.llm.decision.RuleJudgeLeg.Unavailable)
          assert(infoOpt.isDefined, "failure info must be present for the failure card")
          val info = infoOpt.get
          assert(info.summary.contains("无回文"), info.summary)
          assertEquals(info.modelRef, "small-llm")
          assert(info.elapsedMs >= 0L)
          assertEquals(info.failureClass, "llm-timeout")
        }
    }
  }

end WriteGateDecisionSpec
