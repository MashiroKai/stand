/* 从 AgentActor 迁出(行为保持重构,2026-09-25)。 */
package nebflow.agent

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.actor.*
import nebflow.core.compact.*
import nebflow.llm.ImageLimitRetry
import nebflow.prompts.PromptCatalog
import nebflow.shared.*

/**
 * 压缩/ask 收尾 handler 族:原 object AgentActor 内 handleCompactResponse /
 * handleCompactFailure / emitAbandonedCompaction / dropCompactionScratch /
 * handleAskComplete / isAskReminder / handleTriggerCompaction / handleEmptyResponse
 * 的实现整体迁入本件(方法体逐字未动)。AgentActor 侧保留同名委托 def(签名与
 * 默认参数原样),全部调用点零改动;idle / processing / pipeLlmCall / finishTurn /
 * startDirectCompaction / logAgentEvent 等留驻原处,经 import AgentActor.* 引用。
 */
private[agent] object AgentCompactionHandlers:
  import nebflow.agent.AgentActor.*

  // ============================================================
  // Compact response handlers
  // ============================================================

  private[agent] def handleCompactResponse(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    responseText: String
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    val sessionId = state.sessionId.getOrElse(ctx.self.path.name)
    val readPathsIO = state.readTracker
      .map(_.recentFiles(CompactConfig().postCompactMaxFiles).map(_.map(_.toString)))
      .getOrElse(IO.pure(Nil))
    val hookIO = CompactService.runPreCompactHook(
      state.messages,
      resources.hookEngine,
      resources.projectRoot,
      sessionId
    )
    val rootIO: IO[String] = state.folderId match
      case Some(fid) =>
        resources.sessionStore.resolveProjectRoot(Some(fid)).map(_.getOrElse(resources.projectRoot.toString))
      case None => IO.pure(resources.projectRoot.toString)
    for _ <- ctx.forkTurn(
        (readPathsIO, hookIO, rootIO)
          .mapN { (readPaths, hookResult, effectiveRoot) =>
            (readPaths, hookResult, effectiveRoot)
          }
          .flatMap { (readPaths, hookResult, effectiveRoot) =>
            hookResult match
              case Left(reason) =>
                ctx.self ! AgentCommand.CompactionComplete(Left(reason))
              case Right(_) =>
                FullCompact.parseResponseDetailed(responseText, state.messages, effectiveRoot, readPaths) match
                  case Left(err) =>
                    ctx.self ! AgentCommand.CompactionComplete(Left(err))
                  case Right(outcome) =>
                    // 2026-12-17 fix batch: post-compaction self-check — repair unpaired
                    // tool blocks (full scan, not head-only) before the compacted history
                    // lands/stays landed. No proactive image stripping here: per author
                    // ruling 2026-12-17 23:25 there is no declarative image cap; images
                    // are only stripped in reaction to an image-limit 400.
                    val pairFix = CompactUtils.repairToolPairsWithReport(outcome.messages)
                    if pairFix.repairs.nonEmpty then
                      logAgentEvent(
                        agentDef,
                        depth,
                        state.sessionId,
                        state.sessionName,
                        "compaction-post-repair",
                        s"pairRepairs=${pairFix.repairs.size} ${pairFix.repairs.take(6).mkString("; ")} " +
                          s"msgs=${outcome.messages.size}->${pairFix.messages.size}"
                      )
                    val postHookIO = CompactService
                      .runPostCompactHook(
                        state.messages.size,
                        pairFix.messages.size,
                        resources.hookEngine,
                        resources.projectRoot,
                        sessionId
                      )
                      .handleErrorWith(_ => IO.unit)
                    // 记忆轨已退役（memory-family-retirement 批，2026-09-29）：压缩双轨
                    // 第二轨随队列族一并删除 ⇒ 本 handler 只跑前置/后置 compaction hook，
                    // 随即装机。行为面收窄为「原轨恒 no-op 形态」：旧轨在 depth != 0 /
                    // 空队列 / 暂停态下本就 IO.unit ⇒ 该三段零行为漂移；有 pending 条目
                    // 时的消耗动作随队列机制停用而消失（如实登记：队列文件不再被消费，
                    // 见 retire 报告 §两特殊件处置）。
                    for
                      _ <- ctx.forkTurn(postHookIO)
                      _ <- ctx.self ! AgentCommand.CompactionComplete(Right(pairFix.messages))
                    yield ()
          }
          .handleErrorWith(e => ctx.self ! AgentCommand.CompactionComplete(Left(e.getMessage)))
      )
    yield processing(agentDef, resources, depth, parentRef, state)

  end handleCompactResponse

  // ============================================================
  // Compaction fallback ladder (author ruling 2026-12-16 00:32)
  //
  // L0 normal LLM compaction
  //   → on failure / context-overflow-class 400:
  // L1 slim re-runnable tool results (CompactableTools scope, request-side
  //    only) → retry LLM compaction
  // L2 still failing → CompactUtils.emergencyClean (strip → drop old pairs →
  //    keep last N, orphan-guarded) + LLM summary
  // L3 still failing → mechanical FullCompact.degradedSummary and continue the
  //    session (no silent failure); if even that cannot complete, the explicit
  //    CompactionTerminal failure text is emitted.
  // Every rung logs an observation event.
  // ============================================================

  private def ladderJob(
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    stage: Int,
    mode: String,
    overflowTriggered: Boolean = false
  ): CompactionJob =
    state.pendingCompaction match
      case Some(j) => j.copy(fallbackStage = stage)
      case None =>
        CompactionJob(
          s"compact-${java.util.UUID.randomUUID().toString.take(8)}",
          mode,
          None,
          replyTo,
          true,
          None,
          CompactionPhase.Compact,
          stage,
          overflowTriggered
        )

  private def resendCompactTurn(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    job: CompactionJob,
    messages: List[Message],
    replyTo: Option[ActorRef[AgentEvent]]
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    // 2026-12-17 fix batch: every compact-turn request goes through the full-scan
    // pairing invariant before dispatch (L1 slim may carry pre-existing orphans;
    // L2 emergency already sealed — idempotent either way).
    val pairFix = CompactUtils.repairToolPairsWithReport(messages)
    if pairFix.repairs.nonEmpty then
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "compaction-tool-pair-repair",
        s"stage=${job.fallbackStage} repairs=${pairFix.repairs.size}: ${pairFix.repairs.take(8).mkString("; ")}"
      )
    val reminder = CompactService.buildCompactReminder(depth, state.sessionId)
    val next = state
      .withPendingCompaction(Some(job))
      .withCompactionTextRetries(0)
      .withMessages(pairFix.messages :+ reminder)
    pipeLlmCall(agentDef, resources, depth, parentRef, next, replyTo)

  /**
   * Try the next rung of the compaction ladder based on the pending job's
   * `fallbackStage`. Returns Some(new behavior) when a rung was attempted,
   * None when the ladder is exhausted (stage >= 3 → caller emits terminal).
   */
  private[agent] def tryAdvanceCompactionLadder(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    err: String,
    replyToFallback: Option[ActorRef[AgentEvent]] = None,
    mode: String = "full",
    skipImageStrip: Boolean = false
  )(using ctx: ActorContext[AgentCommand]): IO[Option[Behavior[AgentCommand]]] =
    val stage = state.pendingCompaction.map(_.fallbackStage).getOrElse(0)
    val base0 = state.messages.filterNot(CompactService.isCompactReminder)
    val replyTo = state.pendingCompaction.flatMap(_.replyTo).orElse(replyToFallback)

    def advanceToL2(base: List[Message]): IO[Option[Behavior[AgentCommand]]] =
      val (cleaned, desc) = CompactUtils.emergencyClean(base, CompactConfig().emergencyKeepMessages)
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "compaction-l2-emergency",
        s"stage=L2 desc=$desc msgs=${base.size}->${cleaned.size} err=${err.take(120)}"
      )
      val job = ladderJob(state, replyTo, 2, mode)
      resendCompactTurn(agentDef, resources, depth, parentRef, state, job, cleaned, replyTo).map(Some(_))

    // 2026-12-17 image-limit fix (author ruling 23:25 — no declarative cap; the
    // limit is learned from the upstream error text `above limit of N`): every
    // ladder rung first strips the OLDEST images down to that error-stated cap.
    // Lossy emergency fallback only: when the error names the image-limit class
    // but not the number, use the conservative DefaultMaxImages. Non-image
    // errors leave images untouched. Pairing invariant repaired at resend.
    // Single-handler rule (task #5251): an error already exhausted by the
    // request-level generic guard must NOT strip images a second time here.
    val imageCapOpt =
      if skipImageStrip then None
      else
        ImageRequestLimit
          .parseLimitFromText(err)
          .orElse(
            if ImageRequestLimit.isMessage(err) then Some(ImageRequestLimit.DefaultMaxImages) else None
          )
    val imgStrip = imageCapOpt match
      case Some(cap) => CompactUtils.stripImagesToLimit(base0, cap)
      case None => CompactUtils.ImageLimitStripResult(base0, 0, 0, 0)
    if imgStrip.removedImages > 0 then
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "compaction-image-strip",
        s"stage=L$stage removed=${imgStrip.removedImages} remaining=${imgStrip.remainingImages} " +
          s"limit=${imageCapOpt.getOrElse(-1)} placeholderMsgs=${imgStrip.placeholderMessages} " +
          s"msgs=${base0.size}->${imgStrip.messages.size} err=${err.take(120)}"
      )
    val base = imgStrip.messages
    stage match
      case 0 =>
        CompactUtils.slimCompactableToolResults(base, keepRecent = 5) match
          case Some(slim) =>
            logAgentEvent(
              agentDef,
              depth,
              state.sessionId,
              state.sessionName,
              "compaction-l1-slim",
              s"stage=L1 replaced=${slim.replaced} freedChars=${slim.freedChars} msgs=${slim.messages.size} err=${err.take(120)}"
            )
            val job = ladderJob(state, replyTo, 1, mode)
            resendCompactTurn(agentDef, resources, depth, parentRef, state, job, slim.messages, replyTo).map(Some(_))
          case None =>
            logAgentEvent(
              agentDef,
              depth,
              state.sessionId,
              state.sessionName,
              "compaction-l1-slim-skipped",
              s"stage=L1 reason=no-compactable-tool-results msgs=${base.size} err=${err.take(120)}"
            )
            advanceToL2(base)
      case 1 => advanceToL2(base)
      case 2 =>
        val degraded = FullCompact.degradedSummary(
          base,
          reason = "compaction failure fallback: context overflow or oversized/undecodable history"
        )
        logAgentEvent(
          agentDef,
          depth,
          state.sessionId,
          state.sessionName,
          "compaction-l3-degraded",
          s"stage=L3 reason=window-or-bad-image err=${err.take(120)} chars=${degraded.length} msgs=${base.size}"
        )
        val job = ladderJob(state, replyTo, 3, mode)
        handleCompactResponse(
          agentDef,
          resources,
          depth,
          parentRef,
          state
            .withPendingCompaction(Some(job))
            .withCompactionTextRetries(0)
            .withMessages(base),
          degraded
        ).map(Some(_))
      case _ => IO.pure(None)
    end match
  end tryAdvanceCompactionLadder

  /**
   * Failure entry from a compact turn's LLM failure (including context-overflow
   * 400) or from any other compaction failure: advance the ladder first; only
   * when the ladder is exhausted emit the explicit terminal.
   */
  private[agent] def handleCompactFailure(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    err: String,
    skipImageStrip: Boolean = false
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    val ladderStage = state.pendingCompaction.map(_.fallbackStage).getOrElse(0)
    if ladderStage < 3 then
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "compaction-ladder-fail",
        s"stage=L$ladderStage err=${err.take(120)}"
      )
      tryAdvanceCompactionLadder(agentDef, resources, depth, parentRef, state, err, skipImageStrip = skipImageStrip)
        .flatMap {
          case Some(beh) => IO.pure(beh)
          case None => handleCompactTerminalFailure(agentDef, resources, depth, parentRef, state, err)
        }
    else handleCompactTerminalFailure(agentDef, resources, depth, parentRef, state, err)

  private[agent] def handleCompactTerminalFailure(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    err: String
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    val pending = state.pendingCompaction
    logAgentEvent(
      agentDef,
      depth,
      state.sessionId,
      state.sessionName,
      "compaction-l3-terminal",
      s"stage=L3 reason=window-or-bad-image err=${err.take(160)} msgs=${state.messages.size}"
    )
    val now = System.currentTimeMillis()
    logAgentEvent(agentDef, depth, state.sessionId, state.sessionName, "compaction-failed", s"err=$err")
    // P1（2026-12-12 作者令「确保失败轮可从 checkpoint 恢复」）：先摘掉压缩轮的临时
    // 输入（摘要指令 reminder）再落盘——失败轮的 checkpoint 必须是**可续跑的历史**，
    // 而不是停在「Stop your current task… 请给我摘要」这句指令上（旧行为把 reminder
    // 原样存进转录，恢复轮一上来就被要求总结而不是继续干活）。
    val failedState = dropCompactionScratch(state)
      .withPendingCompaction(None)
      .withCompactionFailures(state.compactionFailures + 1)
      .withLastCompactionFailureAt(now)
      .withCompactionTextRetries(0)
      // 2026-12-18 估算校准：压缩 job 失败即清本 job 的 usage 校准值（不跨 job 沿用）。
      .withLastCompactReportedInputTokens(None)
    for
      _ <- ctx.forkTurn(
        emitStreamIO(
          state.wsSend,
          AgentStreamEvent.CompactFailed(err, state.compactionFailures + 1, CompactConfig().circuitBreakerMax),
          isSubagent = depth > 0,
          state.sessionId
        ).handleErrorWith(_ => IO.unit)
      )
      _ <- pending
        .flatMap(_.replyDeferred)
        .fold(IO.unit)(d => d.complete(Left(err)).void.handleErrorWith(_ => IO.unit))
      result <- pending.flatMap(_.replyTo) match
        case Some(replyTo) =>
          finishTurn(
            agentDef,
            resources,
            depth,
            parentRef,
            failedState,
            Some(replyTo),
            // P0-2（2026-12-12）：终稿带 `compact_failed` 机读锚 ⇒ 监督者绝不把它当
            // 普通终稿结算 completed（见 [[CompactionTerminal]] / BackoffSupervisor）。
            CompactionTerminal.failureText(err),
            None,
            None,
            textAlreadyStreamed = false,
            None
          )
        case None =>
          if pending.exists(!_.resumeAfterCompact) then
            IO.pure(idle(agentDef, resources, depth, parentRef, failedState))
          else IO.pure(processing(agentDef, resources, depth, parentRef, failedState))
    yield result
    end for
  end handleCompactTerminalFailure

  /**
   * LlmFailed entry for the compaction ladder (author ruling 2026-12-16 00:32):
   *   - a compact turn's LLM failure (including context-overflow 400) advances
   *     the ladder via [[handleCompactFailure]];
   *   - a context-overflow 400 on a normal turn triggers compaction (L0, or the
   *     L1 slim rung directly when the circuit breaker is already open) instead
   *     of failing the turn.
   */
  private[agent] def handleCompactionLlmFailure(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    error: Throwable,
    processingFn: ProcessingFn
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    val err = Option(error.getMessage).getOrElse(error.getClass.getSimpleName)
    val overflow = ContextOverflow.isError(error)
    val imageLimit = ImageRequestLimit.isError(error) && !ImageLimitRetry.isExhausted(error)
    logAgentEvent(
      agentDef,
      depth,
      state.sessionId,
      state.sessionName,
      "compaction-overflow-entry",
      s"overflow=$overflow imageLimit=$imageLimit pending=${state.pendingCompaction.isDefined} " +
        s"stage=${state.pendingCompaction.map(_.fallbackStage).getOrElse(0)} msgs=${state.messages.size} err=${err.take(120)}"
    )
    if state.pendingCompaction.isDefined then
      handleCompactFailure(
        agentDef,
        resources,
        depth,
        parentRef,
        state,
        err,
        skipImageStrip = ImageLimitRetry.isExhausted(error)
      )
    else if imageLimit then
      // 2026-12-17 image-limit fix: first reaction = strip the OLDEST images to the
      // model cap and compact (ladder L1), instead of firing a full-history L0
      // request that would resend the same too-many-images payload and 400 again.
      val job = ladderJob(state, replyTo, 0, "full")
      val seeded = state.withPendingCompaction(Some(job))
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "compaction-image-limit-entry",
        s"first-reaction=image-strip+ladder msgs=${state.messages.size} err=${err.take(160)}"
      )
      tryAdvanceCompactionLadder(agentDef, resources, depth, parentRef, seeded, err, replyTo).flatMap {
        case Some(beh) => IO.pure(beh)
        case None => handleCompactTerminalFailure(agentDef, resources, depth, parentRef, state, err)
      }
    else if state.compactionFailures >= CompactConfig().circuitBreakerMax then
      // Breaker open: skip the full-history L0 request (would 400 again) and go
      // straight to the L1 slim rung.
      val job = ladderJob(state, replyTo, 0, "full", overflowTriggered = overflow)
      val seeded = state.withPendingCompaction(Some(job))
      tryAdvanceCompactionLadder(
        agentDef,
        resources,
        depth,
        parentRef,
        seeded,
        err,
        replyTo,
        skipImageStrip = ImageLimitRetry.isExhausted(error)
      ).flatMap {
        case Some(beh) => IO.pure(beh)
        case None => handleCompactTerminalFailure(agentDef, resources, depth, parentRef, state, err)
      }
    else
      startDirectCompaction(
        agentDef,
        resources,
        depth,
        parentRef,
        state,
        replyTo,
        processingFn,
        "full",
        overflowTriggered = true
      )

  // ============================================================
  // Empty summary text (thinking-only) — P0-1, 2026-12-12
  // ============================================================

  /**
   * Compact 相位返回**空正文**（thinking-only）的处置腿（P0-1，2026-12-12 作者令
   * 「摘要相位返回 thinking-only 时显式重试/降级，不让整轮直接失败」）。
   *
   * 落盘实证：`Context compaction failed: Compact phase returned no text (thinking-only
   * response)` 在长会话（298 msgs、9 次 resumed-in-place）里直接把整轮判死。空正文
   * 是**provider/思考模式的瞬时形态**（模型把摘要写进了 reasoning 块），不是会话的
   * 事实——因此按两段处置：
   *
   *   1. **显式重试**（`CompactConfig.summaryTextRetries`，默认 2）：重发压缩请求，
   *      并注入 [[PromptCatalog.Compact.TextRetryReminder]]（「上一次正文为空，这次把
   *      <summary> 写在正文里」）。头两行与 preamble 同签名 ⇒ 压缩放弃时一并摘除、
   *      不混进保留轮。工具相位不变（压缩轮恒 tools=Nil），不会退化成 mail-reminder 死循环。
   *   2. **机械降级**（预算耗尽）：[[nebflow.core.compact.FullCompact.degradedSummary]]
   *      直接从转录拼出尾部保真的保底摘要，交回正常压缩装配——**整轮继续跑**，
   *      不再失败。
   *
   * 仅当降级也走不通（如 hook 拒绝 / 解析异常）才落 [[handleCompactFailure]]。
   */
  private[agent] def handleCompactEmptyText(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    result: ConsumeResult
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    val max = math.max(0, CompactConfig().summaryTextRetries)
    val attempts = state.compactionTextRetries
    logAgentEvent(
      agentDef,
      depth,
      state.sessionId,
      state.sessionName,
      "compact-empty-text",
      s"attempt=$attempts/$max thinking=${result.thinking.map(_.length).getOrElse(0)} msgs=${state.messages.size}"
    )
    if attempts < max then
      val retryState = state
        .withCompactionTextRetries(attempts + 1)
        .withMessages(
          state.messages :+ Message(MessageRole.User, Left(PromptCatalog.Compact.TextRetryReminder))
        )
      for
        _ <- ctx.forkTurn(
          emitStreamIO(
            state.wsSend,
            AgentStreamEvent.RetryStatus(
              s"Compaction summary returned no text (thinking-only); retrying with a text-only reminder " +
                s"(${attempts + 1}/$max)..."
            ),
            isSubagent = depth > 0,
            state.sessionId
          ).handleErrorWith(_ => IO.unit)
        )
        next <- pipeLlmCall(agentDef, resources, depth, parentRef, retryState, replyTo)
      yield next
    else
      val degraded = FullCompact.degradedSummary(state.messages)
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "compaction-degraded",
        s"reason=thinking-only-empty-text attempts=$attempts chars=${degraded.length}"
      )
      handleCompactResponse(
        agentDef,
        resources,
        depth,
        parentRef,
        state.withCompactionTextRetries(0),
        degraded
      )
  end handleCompactEmptyText

  // ============================================================
  // Compaction abandon face (compactui 批 · 2026-09-15 作者实证)
  // ============================================================

  /**
   * 压缩作业被**放弃**（中断 / turn 提前结束）时的终局帧发射（决策见
   * [[CompactionAbandon.event]]，无作业 = no-op）。
   */
  private[agent] def emitAbandonedCompaction(state: AgentState, depth: Int)(using
    ctx: ActorContext[AgentCommand]
  ): IO[Unit] =
    CompactionAbandon.event(state) match
      case None => IO.unit
      case Some(ev) =>
        emitStreamIO(state.wsSend, ev, isSubagent = depth > 0, state.sessionId)
          .handleErrorWith(_ => IO.unit)

  /**
   * 放弃压缩作业时摘掉压缩轮的**临时输入**（摘要指令 reminder）。
   * 判据与理由见 [[CompactionAbandon.dropScratch]]。
   */
  private[agent] def dropCompactionScratch(state: AgentState): AgentState =
    CompactionAbandon.dropScratch(state)

  // ============================================================
  // Ask complete
  // ============================================================

  private[agent] def handleAskComplete(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    answerText: String,
    model: Option[String]
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    val question = state.askMode.getOrElse("")
    val sessionId = state.sessionId.getOrElse(ctx.self.path.name)
    logAgentEvent(
      agentDef,
      depth,
      state.sessionId,
      state.sessionName,
      "ask-complete",
      s"q=${question.take(40)} a=${answerText.take(40)}"
    )
    for
      _ <- ctx.forkTurn(
        (state
          .wsSend(
            Json.obj(
              "type" -> "askDone".asJson,
              "sessionId" -> sessionId.asJson,
              "durationMs" -> 0L.asJson,
              "model" -> model.getOrElse("").asJson
            )
          )
          .handleErrorWith(_ => IO.unit)) *>
          emitSessionBusy(state.wsSend, sessionId, busy = false)
      )
      _ <- ctx.forkTurn(
        resources.sessionStore
          // R1（footer 统一 · 作者裁定「带时间」，2026-09-14）：落盘真实时刻 ——
          // 原先不落 timestamp ⇒ 历史行的 footer 时间在刷新后消失（live 传 Date.now）。
          // 与 `askDone` 帧同一次落盘、同一 tick，故取当前时刻即可。
          .appendUiMessages(
            sessionId,
            List(UiMessage.Ask(question, answerText, Some(0L), model, System.currentTimeMillis()))
          )
          .handleErrorWith(e => logger.warn(s"Failed to persist ask UiMessage: ${e.getMessage}"))
      )
    yield
      val originalMessages = state.messages.takeWhile(m => !isAskReminder(m))
      val restoredMessages =
        if originalMessages.size == state.messages.size then state.messages.dropRight(1)
        else originalMessages
      idle(
        agentDef,
        resources,
        depth,
        parentRef,
        state.withAskMode(None).withMessages(restoredMessages).resetToIdle(restoredMessages)
      )

    end for

  end handleAskComplete

  private[agent] def isAskReminder(msg: Message): Boolean =
    msg.role == MessageRole.User && (msg.content match
      case Left(text) => text.contains("<system-reminder>") && text.contains("ephemeral follow-up question")
      case _ => false)

  // ============================================================
  // Trigger compaction
  // ============================================================

  private[agent] def handleTriggerCompaction(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    mode: String,
    replyDeferred: Option[cats.effect.Deferred[IO, Either[String, CompactionResult]]],
    resumeAfterCompact: Boolean = true,
    postCompactInstruction: Option[String] = None
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    val config = CompactConfig()
    // §E-11 双路径竞争（手动 /compact 与影子同时在飞）：单飞行互斥扩展——乒乓影子
    // 在飞（含其 S 待换入窗）时手动压缩一并拒绝，两入口同检（自动触发点同检见
    // maybeAutoCompact 的 shadowPending 分支）。非 pingpong 会话 shadowPending 恒
    // None ⇒ 本判定与原「Compaction already in progress」逐字不变（§G1）。
    if state.pendingCompaction.isDefined || state.pingpong.shadowPending.isDefined then
      val reason =
        if state.pendingCompaction.isDefined then "Compaction already in progress"
        else "Pingpong shadow compaction in progress"
      for
        _ <- replyDeferred.fold(IO.unit)(d => d.complete(Left(reason)).void.handleErrorWith(_ => IO.unit))
        _ <- ctx.forkTurn(
          emitStreamIO(
            state.wsSend,
            AgentStreamEvent.CompactFailed(reason, state.compactionFailures, config.circuitBreakerMax),
            isSubagent = depth > 0,
            state.sessionId
          ).handleErrorWith(_ => IO.unit)
        )
      yield idle(agentDef, resources, depth, parentRef, state)
    else
      val backoffOk =
        if state.compactionFailures == 0 then true
        else
          val elapsed = System.currentTimeMillis() - state.lastCompactionFailureAt
          config.isBackoffSatisfied(state.compactionFailures, elapsed)
      if !backoffOk then
        val err = s"Compaction retry backed off (${state.compactionFailures} failures)"
        replyDeferred.fold(IO.unit)(d => d.complete(Left(err)).void.handleErrorWith(_ => IO.unit)) *>
          IO.pure(idle(agentDef, resources, depth, parentRef, state))
      else if state.compactionFailures >= config.circuitBreakerMax then
        val err = s"Compaction circuit breaker open after ${state.compactionFailures} attempts"
        for
          _ <- replyDeferred.fold(IO.unit)(d => d.complete(Left(err)).void.handleErrorWith(_ => IO.unit))
          _ <- ctx.forkTurn(
            emitStreamIO(
              state.wsSend,
              AgentStreamEvent.CompactFailed(err, state.compactionFailures, config.circuitBreakerMax),
              isSubagent = depth > 0,
              state.sessionId
            ).handleErrorWith(_ => IO.unit)
          )
        yield idle(agentDef, resources, depth, parentRef, state)
      else
        startDirectCompaction(
          agentDef,
          resources,
          depth,
          parentRef,
          state,
          None,
          (ad, r, d, p, s) => processing(ad, r, d, p, s),
          mode,
          resumeAfterCompact,
          postCompactInstruction
        )
      end if
    end if
  end handleTriggerCompaction

  // ============================================================
  // Empty response handler
  // ============================================================

  private[agent] def handleEmptyResponse(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    result: ConsumeResult
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    val stopReason = result.stopReason.getOrElse("")
    val isContextError = stopReason.toLowerCase.contains("context") ||
      stopReason.toLowerCase.contains("exceeded") || stopReason.toLowerCase.contains("limit") ||
      stopReason.toLowerCase.contains("too long") || stopReason.toLowerCase.contains("too_long")
    val isMaxTokens = stopReason.equalsIgnoreCase("max_tokens") ||
      stopReason.equalsIgnoreCase("length")
    if isContextError then
      logAgentEvent(agentDef, depth, state.sessionId, state.sessionName, "context-exceeded", s"stopReason=$stopReason")
      val overflowCapExhausted =
        state.pendingCompaction.isEmpty &&
          state.overflowCompactionRounds >= CompactConfig().overflowCompactionMaxRounds
      if state.pendingCompaction.isDefined || state.compactionFailures >= CompactConfig().circuitBreakerMax ||
        overflowCapExhausted
      then
        val contextErrorMessage =
          if overflowCapExhausted then ContextOverflow.compactionCapExhaustedMessage(state.overflowCompactionRounds)
          else
            "Context window exceeded and compaction is unavailable — the history is likely too large " +
              "or contains undecodable images. The session can continue after trimming attachments " +
              "or sending a shorter message (it remains resumable from its checkpoint)."
        finishTurn(
          agentDef,
          resources,
          depth,
          parentRef,
          state,
          replyTo,
          // 作者令 2026-12-16 00:40：不得再把用户推向「新建会话」死路——给出可操作
          // 指引；本会话历史仍可从 checkpoint 继续（发送下一条消息或移除大附件即可）。
          // #5274：达到溢出压缩轮次上限时改给中英可行动文案（不出现 HTTP 码/类名）。
          contextErrorMessage,
          None,
          None,
          textAlreadyStreamed = false,
          result.model
        )
      else
        startDirectCompaction(
          agentDef,
          resources,
          depth,
          parentRef,
          state,
          replyTo,
          (ad, r, d, p, s) => processing(ad, r, d, p, s),
          "full",
          overflowTriggered = true
        )
      end if
    else if isMaxTokens then
      logAgentEvent(agentDef, depth, state.sessionId, state.sessionName, "max-tokens", s"stopReason=$stopReason")
      for
        _ <- ctx.forkTurn(
          state
            .wsSend(Json.obj("type" -> "maxTokens".asJson, "sessionId" -> state.sessionId.asJson))
            .handleErrorWith(_ => IO.unit)
        )
        result <- finishTurn(
          agentDef,
          resources,
          depth,
          parentRef,
          state,
          replyTo,
          // 四修①：空烧收尾文案单点（Defaults.MaxTokensStubText）——监督者空轮
          // 判据与终态确定性预检据同串识别本形态，禁字面量散落。
          Defaults.MaxTokensStubText,
          None,
          None,
          textAlreadyStreamed = false,
          result.model
        )
      yield result
      end for
    else
      val retryCount = state.emptyResponseRetries
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "empty-response",
        s"stopReason=$stopReason retry=$retryCount/$MaxEmptyResponseRetries " +
          s"usage=${result.usage.map(u => s"in=${u.inputTokens} out=${u.outputTokens}").getOrElse("none")}"
      )
      if retryCount < MaxEmptyResponseRetries then
        val stateForRetry = state.withEmptyResponseRetries(retryCount + 1)
        logger.info(s"Empty response, retrying (${retryCount + 1}/$MaxEmptyResponseRetries) stopReason=$stopReason")
        for
          _ <- ctx.forkTurn(
            emitStreamIO(
              state.wsSend,
              AgentStreamEvent.RetryStatus(
                s"Empty response from LLM, retrying (${retryCount + 1}/$MaxEmptyResponseRetries)..."
              ),
              isSubagent = depth > 0,
              state.sessionId
            ).handleErrorWith(_ => IO.unit)
          )
          result <- pipeLlmCall(agentDef, resources, depth, parentRef, stateForRetry, replyTo)
        yield result
      else
        val errMsg =
          if stopReason.nonEmpty then
            s"LLM returned empty response after $MaxEmptyResponseRetries retries (stopReason: $stopReason)"
          else s"LLM returned empty response with no content after $MaxEmptyResponseRetries retries"
        val failTargets = (replyTo.toList ++ state.execution.owedCompletion).distinct
        val agentError = AgentError(
          ctx.self.path.name,
          agentDef.name,
          depth,
          AgentErrorType.LlmFailed,
          errMsg,
          retryable = Some(false)
        )
        for
          _ <- state.sessionId.fold(IO.unit) { sid =>
            val doneEvent = AgentStreamEvent.Done(result.model)
            val doneJson = doneEvent.toJson(ctx.self.path.name, false, state.sessionId)
            ctx.forkTurn(
              (state
                .wsSend(
                  Json.obj("type" -> "error".asJson, "sessionId" -> state.sessionId.asJson, "message" -> errMsg.asJson)
                )
                .handleErrorWith(_ => IO.unit)) *>
                state.wsSend(doneJson).handleErrorWith(_ => IO.unit) *>
                emitSessionBusy(state.wsSend, sid, busy = false)
            )
          }
          _ <- failTargets.traverse_(_ ! AgentEvent.Failed(state.sessionId.getOrElse(""), agentError))
        yield idle(
          agentDef,
          resources,
          depth,
          parentRef,
          state.copy(execution = state.execution.copy(owedCompletion = Nil))
        )
      end if
    end if
  end handleEmptyResponse
end AgentCompactionHandlers
