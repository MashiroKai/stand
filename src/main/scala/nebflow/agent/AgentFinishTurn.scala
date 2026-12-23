/* 从 AgentActor 迁出(行为保持重构,2026-09-25)。 */
package nebflow.agent

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.actor.*
import nebflow.core.*
import nebflow.core.tools.FinishTool
import nebflow.shared.given
import nebflow.shared.{NebflowLogger, *}

/**
 * turn 收尾族:原 object AgentActor 内 handleLlmCompleteBranch / finishTurn /
 * finishTurnCont / fullyIdle / emitDequeuedWs
 * 的实现整体迁入本件(方法体逐字未动)。AgentActor 侧保留同名委托 def(签名与
 * 默认参数原样),全部调用点零改动;pipeLlmCall / pipeToolExecutions 留守
 * AgentActor,经 import AgentActor.* 引用。
 */
private[agent] object AgentFinishTurn:

  /**
   * 助手终轮内容的唯一装配点（2026-11-22 修复批，空白块产生源）。
   * 空白正文（`""` / `"  \n"`）**不落 text 块**：落盘的空白 text 块在每次历史回放时
   * 被 Anthropic 以 400 `text content blocks must contain non-whitespace text` 拒收。
   * 无正文 ⇒ 只留 thinking 块（或无块）；有正文 ⇒ 原样保留。请求侧
   * [[nebflow.llm.providers.AnthropicAdapter.dropBlankText]] 为兜底。
   */
  private[agent] def assistantContentOf(
    thinking: Option[String],
    thinkingSignature: Option[String],
    text: String
  ): Either[String, List[ContentBlock]] =
    (thinking, text.isBlank) match
      case (None, true) => Right(Nil)
      case (None, false) => Left(text)
      case (Some(t), true) => Right(List(ContentBlock.Thinking(t, thinkingSignature)))
      case (Some(t), false) => Right(List(ContentBlock.Thinking(t, thinkingSignature), ContentBlock.Text(text)))
  import nebflow.agent.AgentActor.*

  // ============================================================
  // LlmComplete branch selector
  // ============================================================

  private[agent] def handleLlmCompleteBranch(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    result: ConsumeResult,
    pending: List[AgentCommand]
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    // 执行面判据（design §1 单点谓词）：本会话是否把结果交给监督者而不是人。
    // 一次求值供本方法的回合边界分支使用（与工具面 `buildAllowedToolSet` 的追加
    // 判据同一份实现）。Temp / ask 身份从 session store / 会话前缀解析——#5138：
    // 昔此处漏传 tempSession/askSession，MailTool 冷激活的 temp 会话（depth=1 +
    // parentRef）被误判为执行面，收到「Call Finish now」提醒而工具面没有 Finish。
    (state.sessionId match
      case Some(sid) => resources.sessionStore.getSessionMeta(sid).handleError(_ => None)
      case None => IO.pure(None)
    ).map { metaOpt =>
      val isExecutorTurnFace = FinishPolicy.isExecutorSession(
        Some(agentDef),
        depth,
        parentRef,
        state.sessionId,
        tempSession = BotIdentityResolver.isTempSessionMeta(metaOpt),
        askSession = nebflow.core.ask.AskSessions.isAskSession(state.sessionId),
        botSession = BotIdentityResolver.isBotSession(metaOpt)
      )
      isExecutorTurnFace
    }.flatMap { isExecutorTurnFace =>
      handleLlmCompleteBranchWithFace(
        agentDef,
        resources,
        depth,
        parentRef,
        state,
        replyTo,
        result,
        pending,
        isExecutorTurnFace
      )
    }

  private def handleLlmCompleteBranchWithFace(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    result: ConsumeResult,
    pending: List[AgentCommand],
    isExecutorTurnFace: Boolean
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    // ── pi-logic 接线点 5（轮 A 织入）：六分支分类（classifyLlmComplete 只读镜像下方
    //     ladder 条件——分类结果仅入事件载荷，不参与路由）+ 非工具分支的 TurnEnded
    //     审计行。工具分支（tool-batch）的轮收束在 ToolsComplete（接线点 6）——影子
    //     事件序随主链真实序（决策先于批，pilogic 循环序批先于决策——映射差异 D-A 记录）。──
    // 保护执行面没有第 2 层提醒通道（design §4「protected / external executors have no
    // reminder path ⇒ they go straight to layer 3」；见 handleExecutorTextEnding 类注）。
    // 其纯文本收尾直接落 finishTurnBody 的 protected 终态分支，不数提醒、不再开模型轮
    // （重新走 pipeLlmCall 会因 ModelDecided 后 phase != active 抛 execution-not-active）。
    // thinking-only 空烧轮不算纯文本收尾（作者裁定 2026-12-15 14:35），沿下方旧续跑路径。
    val isProtectedExecution = state.sessionId.exists(resources.protectedExecutions.contains)
    val piBranch = PiLoopWiring.classifyLlmComplete(state, result)
    if piBranch != "tool-batch" then
      PiLoopWiring
        .bridge(state, state.pilogicLedger)((ev, d) =>
          logAgentEvent(agentDef, depth, state.sessionId, state.sessionName, ev, d)
        )
        .branchTurnEnd(state.execution.currentTurnId, piBranch)
    // Single-stage compaction (2026-08-31 redesign): the former Save stage is
    // gone — compaction only compresses. Every pending compaction is a
    // Compact turn: tools disabled (pipeLlmCall sets tools=Some(Nil)),
    // text-only summary required.
    if state.pendingCompaction.isDefined && result.toolCalls.isEmpty && result.text.nonEmpty then
      handleCompactResponse(agentDef, resources, depth, parentRef, state, result.text)
    else if state.pendingCompaction.exists(
        _.phase == CompactionPhase.Compact
      ) && result.toolCalls.isEmpty && result.text.trim.isEmpty
    then
      // F0 (2026-08-30, compact-injection-shield Q1): a Compact-phase response
      // with EMPTY text (thinking-only) must NOT fall through to the mail-check
      // rung. Tools are disabled during compaction (pipeLlmCall sets
      // tools=Some(Nil)), so the "you must call Mail" reminder loop is a
      // deterministic dead loop — production deaths 03:29/03:41/08:45 each
      // burned ~219K input ×2 retries before compaction-abandoned silently.
      //
      // P0-1 (2026-12-12 作者令「摘要相位抗 thinking-only」)：空正文**不再直接判
      // 压缩失败**——它常是瞬时形态（模型把摘要写进了 reasoning 块）。先带「正文必须
      // 是文本」提醒显式重试（CompactConfig.summaryTextRetries），预算耗尽后机械降级
      // （FullCompact.degradedSummary）让整轮继续；两者都走不通才落
      // handleCompactFailure（如实失败结算 + compact_failed 原因码）。
      handleCompactEmptyText(agentDef, resources, depth, parentRef, state, replyTo, result)
    else if state.pendingCompaction.isDefined && result.toolCalls.nonEmpty then
      handleCompactFailure(agentDef, resources, depth, parentRef, state, "Compact model unexpectedly called tools")
    else if state.askMode.isDefined && result.toolCalls.isEmpty then
      handleAskComplete(agentDef, resources, depth, parentRef, state, result.text, result.model)
    else if result.toolCalls.nonEmpty then
      pipeToolExecutions(agentDef, resources, depth, parentRef, state.withEmptyResponseRetries(0), result, replyTo)
    else if result.text.nonEmpty && isProtectedExecution then
      // 保护执行面：无提醒腿，直接走 finishTurnBody 的 protected 分支（design §4）。
      finishTurn(
        agentDef,
        resources,
        depth,
        parentRef,
        state.withEmptyResponseRetries(0),
        replyTo,
        result.text,
        result.thinking,
        result.thinkingSignature,
        textAlreadyStreamed = true,
        result.model
      )
    else if result.text.nonEmpty && isExecutorTurnFace && !isProtectedExecution then
      // 执行面回合边界规则（design §4 layer 2；作者裁定 2026-12-14 21:24/21:36：只约束
      // 执行面）。只认**纯文本收尾**：thinking-only 空烧轮不算纯文本，沿下方旧续跑路径
      // （作者裁定 2026-12-15 14:35：空烧轮不得提前结算、不得丢 completionTargets）。
      // root / bot / temp / ask 走下方逐字未动的旧分支（结束回合等唤醒）。
      handleExecutorTextEnding(agentDef, resources, depth, parentRef, state, replyTo, result)
    else if PiLoopWiring.isThinkingOnlyOutputLimit(result) then
      // #5431（思考空烧）：正文空 + 无工具调用 + 输出上限（max_tokens/length）不再按
      // 「thinking 非空即 text-finish」自然收尾。
      // 提交 B：每轮最多自动续跑一次（追加「直接给正文、不要再展开思考」指令后重发）；
      // 续跑仍空烧（或本轮已续跑过）则走 handleEmptyResponse 的既有 isMaxTokens 链
      // （记 max-tokens、推 maxTokens 可见提示、以 MaxTokensStubText 收尾）。
      // 注意：pendingCompaction 与 askMode 的既有分支在此之上先行拦截，不改变其语义。
      handleThinkingBurnOutputLimit(agentDef, resources, depth, parentRef, state, replyTo, result)
    else if result.text.nonEmpty || result.thinking.nonEmpty then
      // Mail check: team members must call Mail before finishing.
      // After MaxMailReminders retries, give up and finishTurn (avoid infinite loop).
      if state.expectsMail && !state.mailUsedThisTurn && state.mailReminders < MaxMailReminders then
        handleMissingMail(
          agentDef,
          resources,
          depth,
          parentRef,
          state,
          replyTo,
          result
        )
      else
        if state.expectsMail && !state.mailUsedThisTurn then
          logAgentEvent(
            agentDef,
            depth,
            state.sessionId,
            state.sessionName,
            "mail-give-up",
            s"agent finished without Mail after $MaxMailReminders reminders"
          )
        finishTurn(
          agentDef,
          resources,
          depth,
          parentRef,
          state.withEmptyResponseRetries(0),
          replyTo,
          result.text,
          result.thinking,
          result.thinkingSignature,
          textAlreadyStreamed = true,
          result.model
        )
    else handleEmptyResponse(agentDef, resources, depth, parentRef, state, replyTo, result)
    end if
  end handleLlmCompleteBranchWithFace

  /**
   * #5431 提交 B：纯思考空烧到输出上限的一次性自动续跑。
   *   - 本轮尚未续跑 ⇒ 追加「直接给正文、不要再展开思考」的续跑指令并重新请求（最多一次）；
   *   - 本轮已续跑过 ⇒ 交 handleEmptyResponse 的 isMaxTokens 链收尾并给可见提示。
   * 每轮最多一次，不许形成循环（计数在回合收尾经 ExecutionContext.idle 归零）。
   */
  private def handleThinkingBurnOutputLimit(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    result: ConsumeResult
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    val isProtectedExecution = state.sessionId.exists(resources.protectedExecutions.contains)
    if !isProtectedExecution && state.thinkingBurnRetries < 1 then
      val retryState = state
        .withThinkingBurnRetries(state.thinkingBurnRetries + 1)
        .withMessages(
          state.messages ++ List(
            Message(
              MessageRole.Assistant,
              assistantContentOf(result.thinking, result.thinkingSignature, result.text)
            ),
            Message(MessageRole.User, Left(Defaults.ThinkingBurnContinueReminder))
          )
        )
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "thinking-burn-continue",
        s"attempt=${state.thinkingBurnRetries + 1}/1 stopReason=${result.stopReason.getOrElse("")} " +
          s"thinking=${result.thinking.map(_.length).getOrElse(0)} msgs=${state.messages.size}"
      )
      pipeLlmCall(agentDef, resources, depth, parentRef, retryState, replyTo)
    else
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "thinking-burn-continue-exhausted",
        s"stopReason=${result.stopReason.getOrElse("")} thinking=${result.thinking.map(_.length).getOrElse(0)}"
      )
      handleEmptyResponse(agentDef, resources, depth, parentRef, state, replyTo, result)
  end handleThinkingBurnOutputLimit

  // ============================================================
  // Executor turn boundary + Finish
  // ============================================================

  /** `[no-finish]` annotation text (one constant: spec AF-SCN-007 + the payload builder). */
  private[agent] val NoFinishAnnotation: String =
    "[no-finish] this turn ended with plain text and no `Finish` call — accepted as done after the bounded reminder"

  /**
   * 执行面的纯文本回合边界（design §4 layer 2，author ruling 2026-12-14 21:24/21:36）。
   *
   * 三态（层 1 是模型自己的 bgwait；提醒用尽后的清场是 Finish 即清场）：
   *   - **有后台任务在飞** ⇒ 回合**不被接受**：注入一条点名任务数量 + bgwait 原语的
   *     提醒并续轮（一次模型调用），最多 [[FinishPolicy.MaxInFlightReminders]] 次；
   *     提醒用完 ⇒ 自动结束本会话非常驻等待型后台任务并按 done 交付（不再 hold）。
   *   - **没有活在飞、也没调 Finish** ⇒ 一条「call Finish」提醒，最多
   *     [[FinishPolicy.MaxFinishReminders]] 次；用完 ⇒ 按 `done` 接受，正文即 summary，
   *     载荷带 [[NoFinishAnnotation]]（任务绝不因为少一次调用而挂住）。
   *   - 保护型／外部执行器没有提醒通道 ⇒ 直接落层 3（在本方法里体现为「不去数提醒」：
   *     保护执行面走 finishTurnBody 的 protected 分支，不经此方法的提醒腿）。
   *
   * 只约束执行面：root / bot / temp / ask 不进入本方法（ladder 的判据在外层）。
   */
  private def handleExecutorTextEnding(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    result: ConsumeResult
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    FinishTool.inFlightCount(state.sessionId).flatMap { inFlight =>
      // 分支表在 [[FinishPolicy.textEnding]] 单点（同一张表被 spec 逐行钉住）——
      // 这里只做各分支的动作，不再自带一份 if 阶梯。
      def remind(reminder: String, next: AgentState, event: String, detail: String): IO[Behavior[AgentCommand]] =
        IO(logAgentEvent(agentDef, depth, state.sessionId, state.sessionName, event, detail)) *>
          pipeLlmCall(
            agentDef,
            resources,
            depth,
            parentRef,
            next.withMessages(
              next.messages ++ List(
                Message(
                  MessageRole.Assistant,
                  assistantContentOf(result.thinking, result.thinkingSignature, result.text)
                ),
                Message(MessageRole.User, Left(s"<system-reminder>\n$reminder\n</system-reminder>"))
              )
            ),
            replyTo
          )
      FinishPolicy.textEnding(inFlight, state.execution.inFlightReminders, state.execution.finishReminders) match
        case FinishPolicy.TextEnding.InFlightReminder(jobs, attempt) =>
          remind(
            s"$jobs background job(s) in flight — do NOT end the turn. Wait for them inside this turn: call Bash " +
              s"with `background_job_id` + `timeout` (bgwait; bounded, the job is never killed — call again on timeout). " +
              s"When they have finished, end with `Finish`. (reminder $attempt/${FinishPolicy.MaxInFlightReminders})",
            state.withInFlightReminders(attempt),
            "executor-inflight-reminder",
            s"jobs=$jobs attempt=$attempt/${FinishPolicy.MaxInFlightReminders} textLen=${result.text.length}"
          )
        case FinishPolicy.TextEnding.FinishReminder(attempt) =>
          if state.execution.owedCompletion.nonEmpty then
            // #3372 续跑注入轮（finishTurnCont 的 boundaryEvents / immediateInput /
            // mailQueue 三腿把 completionTargets 寄存在 owedCompletion 上）：本轮是
            // 原续跑路径的一跳，不是新的回合边界——沿旧 finishTurn 收口，不再开一条
            // 「call Finish」提醒轮，完成目标随 finishTurnCont 照常结算一次。空烧轮
            // 自己（thinking-only）也不进这里：ladder 只看纯文本 text（作者 2026-12-15
            // 14:35 裁定 c2）。
            finishTurn(
              agentDef,
              resources,
              depth,
              parentRef,
              state.withEmptyResponseRetries(0),
              replyTo,
              result.text,
              result.thinking,
              result.thinkingSignature,
              textAlreadyStreamed = true,
              result.model
            )
          else
            remind(
              "If the task is NOT yet complete, do NOT call Finish — continue working with your tools right now " +
                "instead (this reminder only asks you to close the turn properly). Call `Finish` only when the " +
                "deliverable is final — status (`done` or `waiting`), the deliverable in `summary`, and `artifacts` / " +
                "`verification` / `issues` where they apply. The call is the result and it ends the turn. " +
                s"(reminder $attempt/${FinishPolicy.MaxFinishReminders})",
              state.withFinishReminders(attempt),
              "executor-finish-reminder",
              s"attempt=$attempt/${FinishPolicy.MaxFinishReminders} textLen=${result.text.length}"
            )
        case FinishPolicy.TextEnding.InFlightExhausted(jobs) =>
          // 提醒用完、活还在飞 ⇒ Finish 即清场（作者令 2026-12-19 10:53）：自动结束
          // 本会话非常驻等待型后台任务并立即按 done 交付（不再交既有完成门 hold）。
          // 这里不再提醒（有界、零模型轮）。
          IO(
            logAgentEvent(
              agentDef,
              depth,
              state.sessionId,
              state.sessionName,
              "executor-inflight-reminders-exhausted",
              s"jobs=$jobs reminders=${state.execution.inFlightReminders} — auto-cancelling waiting-type jobs and delivering as done"
            )
          ) *> acceptTextAsDone(agentDef, resources, depth, parentRef, state, replyTo, result)
        case FinishPolicy.TextEnding.AcceptAsDone =>
          // 没活、提醒用完 ⇒ 按 done 接受（summary = 正文，载荷带 [no-finish] 注记），
          // 不再开模型轮。
          IO(
            logAgentEvent(
              agentDef,
              depth,
              state.sessionId,
              state.sessionName,
              "executor-finish-reminders-exhausted",
              s"accepting the plain-text ending as done with $NoFinishAnnotation"
            )
          ) *> acceptTextAsDone(agentDef, resources, depth, parentRef, state, replyTo, result)
    }

  /** 无提醒通道 / 提醒用完的纯文本收尾：`done` + summary = 正文 + `[no-finish]` 注记。 */
  private def acceptTextAsDone(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    result: ConsumeResult
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    // Finish 即清场：按 done 接受前自动结束本会话非常驻等待型后台任务，清单+尾段
    // 并入 payload.issues（pure-text 面没有 Finish 工具结果串可挂）。
    cleanupBlockForDone(state).flatMap { cleanupBlock =>
      val payload = nebflow.shared.FinishPayload(
        status = nebflow.shared.FinishPayload.Done,
        summary = result.text.trim,
        issues = List(NoFinishAnnotation) ++ cleanupBlock.toList
      )
      finishTurnBody(
        agentDef,
        resources,
        depth,
        parentRef,
        state.withEmptyResponseRetries(0),
        replyTo,
        result.text,
        result.thinking,
        result.thinkingSignature,
        textAlreadyStreamed = true,
        result.model,
        finish = Some(payload)
      )
    }

  /**
   * Finish(done) 即清场的单点（[[BgTaskCancel.cancelOwnWaitingTasks]]）：结束本会话
   * 自有的等待型后台任务（persistent 保留；不用 waitingFor 以免误杀父/兄弟会话）。
   * 返回「已自动结束的后台任务」清单文本（无可清场 ⇒ None）。fail-soft：清理故障
   * 不阻断终态交付。
   */
  private def cleanupBlockForDone(state: AgentState): IO[Option[String]] =
    state.sessionId.filter(_.trim.nonEmpty) match
      case None => IO.pure(None)
      case Some(sid) =>
        nebflow.core.tools.BgTaskCancel
          .cancelOwnWaitingTasks(sid, by = "finish", wsSend = Some(state.wsSend), agentRef = None)
          .map(list => Option(nebflow.core.tools.BgTaskCancel.formatAutoCancelled(list)).filter(_.nonEmpty))
          .handleErrorWith(_ => IO.pure(None))

  /**
   * `Finish` 工具的终态收口（design §2 mechanics 3/4）：`ToolsComplete` 边界拦到
   * `ToolResult.finish` 后走这里，**不再** `pipeLlmCall`。
   *
   * 语义：`turnFinal` = 携带 `Finish` tool_use 的那条 Assistant 消息（批边界已追加，
   * 与 `tool_result("accepted")` 成对——provider 兼容与之后 Mail 唤醒的历史都完整）；
   * `Done(finalText = summary)`；`Completed(finish = …)` 发给同一组 settle target；
   * 然后回空闲。正文（`summary`）**不回给模型**：本回合没有下一次模型调用。
   */
  private[agent] def finishViaTool(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    payload: nebflow.shared.FinishPayload,
    turnFinal: Message,
    thinking: Option[String],
    model: Option[String]
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    IO(
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "finish-tool",
        s"status=${payload.status} summaryLen=${payload.summary.length} artifacts=${payload.artifacts.size} " +
          s"issues=${payload.issues.size} verification=${payload.verification.map(_.length).getOrElse(0)}"
      )
    ).flatMap { _ =>
      // Finish(done) 的兜底清场（FinishTool.call 已清过；此处幂等覆盖保护面 /
      // 直接调用 finishViaTool 的路径）。清理结果并入 payload.issues 随交付同行。
      val payloadIO =
        if payload.isWaiting then IO.pure(payload)
        else
          cleanupBlockForDone(state).map(block =>
            block.fold(payload)(b => payload.copy(issues = payload.issues :+ b))
          )
      payloadIO.flatMap { effectivePayload =>
        finishTurnBody(
          agentDef,
          resources,
          depth,
          parentRef,
          state,
          replyTo,
          text = effectivePayload.summary,
          thinking = thinking,
          thinkingSignature = None,
          textAlreadyStreamed = true,
          model = model,
          finish = Some(effectivePayload),
          turnFinalOverride = Some(turnFinal)
        )
      }
    }

  // ============================================================
  // Finish turn
  // ============================================================

  /**
   * 卡片批（2026-11-21）：回合正常结束 = LLM 调用成功 ⇒ 若该 agent 处于 LLM 失败卡态，
   * 发 `llmFailureRecovered` 收卡（非阻塞；无失败态时 recordSuccess 为 None，零帧）。
   */
  private def recoverLlmFailureCard(agentName: String, state: AgentState): IO[Unit] =
    state.sessionId.fold(IO.unit)(sid =>
      nebflow.llm.LlmFailureCard
        .recordSuccess(sid, agentName)
        .fold(IO.unit)(frame => state.wsSend(frame).handleErrorWith(_ => IO.unit))
    )

  private[agent] def finishTurn(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    text: String,
    thinking: Option[String] = None,
    thinkingSignature: Option[String] = None,
    textAlreadyStreamed: Boolean = false,
    model: Option[String] = None
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    recoverLlmFailureCard(agentDef.name, state) *>
      finishTurnBody(
        agentDef,
        resources,
        depth,
        parentRef,
        state,
        replyTo,
        text,
        thinking,
        thinkingSignature,
        textAlreadyStreamed,
        model
      )

  private def finishTurnBody(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    text: String,
    thinking: Option[String],
    thinkingSignature: Option[String],
    textAlreadyStreamed: Boolean,
    model: Option[String],
    finish: Option[nebflow.shared.FinishPayload] = None,
    turnFinalOverride: Option[Message] = None
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    // ── Zombie-compaction guard ──
    // A pending CompactionJob must never survive into idle: the next normal
    // LLM reply would be misrouted by handleLlmCompleteBranch's pendingCompaction
    // ladder as the compact summary and REPLACE all messages (data loss).
    // Legitimate compaction flows never reach finishTurn — the ladder
    // intercepts every LlmComplete while a job is pending — so arriving here
    // with a job means the attempt died mid-turn (context overflow on the
    // compact call, max-tokens truncation, …). Complete the deferred waiter,
    // record the failure. Mirrors CompactionComplete(Left) / handleCompactFailure /
    // Interrupt. Events queued during the dead compaction are then delivered
    // normally by finishTurnCont's pendingEvents drain (job now cleared).
    val (normalizedState, compactionCleanup) = state.pendingCompaction match
      case Some(job) =>
        logAgentEvent(
          agentDef,
          depth,
          state.sessionId,
          state.sessionName,
          "compaction-abandoned",
          s"reason=turn-ended-before-compact job=${job.subagentId} phase=${job.phase.toString}"
        )
        val now = System.currentTimeMillis()
        (
          // compactui 批（2026-09-15 事故 ②）：同中断面，先把压缩轮临时输入摘掉。
          dropCompactionScratch(state)
            .withPendingCompaction(None)
            .withCompactionFailures(state.compactionFailures + 1)
            .withLastCompactionFailureAt(now),
          job.replyDeferred
            .fold(IO.unit)(d =>
              d.complete(Left("Compaction abandoned: turn ended before the compact phase"))
                .void
                .handleErrorWith(_ => IO.unit)
            ) *>
            // compactui 批（2026-09-15 事故 ①）：本路径原先只记 lifecycle 事件，
            // 前端收不到终局帧 ⇒ pill 永挂（与中断面同一缺陷类，一并补齐）。
            emitAbandonedCompaction(state, depth)
        )
      case None => (state, IO.unit)
    // #22 (2026-08-19): 空轮必须留痕——thinking-only 响应（text 空、无工具）
    // 结束 turn 时零输出零事件，从外部（含派工 Manager）看与「turn 静默挂死」
    // 无法区分（14:40/14:47 Manager 两案实为此形态）。留痕后法证可分。
    if text.isEmpty then
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "turn-ended-empty",
        s"model=${model.getOrElse("-")} thinking=${thinking.map(_.length).getOrElse(0)} msgs=${state.messages.size}"
      )
    val isSubagent = parentRef.isDefined
    // #5431（提交 C）：空轮可见反馈——任何原因走到这里且正文为空（无工具调用的轮次收尾）
    // 都不许静默：复用既有 maxTokens 提示卡通道（同一 .row.error 卡与 clearBusyFor），
    // 附带具体文案；子代理会话走监督者空轮判据，不发用户面帧。
    val emptyTurnNoticeIO =
      if text.isEmpty && !isSubagent then
        state.sessionId.fold(IO.unit) { sid =>
          ctx.forkTurn(
            state
              .wsSend(
                Json.obj(
                  "type" -> "maxTokens".asJson,
                  "sessionId" -> sid.asJson,
                  "code" -> Defaults.EmptyTurnNoticeCode.asJson,
                  "message" -> Defaults.EmptyTurnNoticeText.asJson
                )
              )
              .handleErrorWith(_ => IO.unit)
          )
        }
      else IO.unit
    val sendText = !textAlreadyStreamed && text.nonEmpty
    val assistantContent = assistantContentOf(thinking, thinkingSignature, text)
    // #3372 二次返修（2026-11-29，completion-turn-boundary 批）：本回合的**权威终稿**
    // 在生产者手里——就是这里追加的最终 Assistant 消息（空烧轮 = thinking-only/空文
    // 的 Assistant，同样是终稿事实）。它随 AgentEvent.Completed.turnFinal 与两债面
    // （CompletionDebtStore / recordManagedCompletionDebt）显式携带，监督者判据
    // 不再按 role/source 反推轮次（勿造平行轮次系统的最窄兼容载体）。
    val turnFinalMessage = turnFinalOverride.getOrElse(Message(MessageRole.Assistant, assistantContent))
    // Finish 腿（design §2）：终稿 = 携带 `Finish` tool_use 的那条 Assistant 消息，
    // 批边界已经把它连同 `tool_result("accepted")` 对一起追加进 state.messages ⇒
    // 这里**不再**追加（重复追加 = 同一回合两条终稿）。
    val newMessages =
      if turnFinalOverride.isDefined then normalizedState.messages else normalizedState.messages :+ turnFinalMessage
    val sendTextIO =
      if sendText then
        emitStream(state.wsSend, AgentStreamEvent.TextDelta(text), isSubagent = isSubagent, state.sessionId)
      else IO.unit
    if state.sessionId.exists(resources.protectedExecutions.contains) then
      val handle = resources.protectedExecutions(state.sessionId.get)
      val sid = handle.admission.sessionId
      for
        task <- resources.subAgentTaskStore
          .findByTaskId(sid)
          .flatMap(row =>
            IO.fromOption(row.filter(_.runId.contains(handle.admission.executionId)))(
              new IllegalStateException("terminal-task-binding-unavailable")
            )
          )
        runner <- IO.fromOption(resources.protectedRunners.get(sid))(
          new IllegalStateException("terminal-runner-unavailable")
        )
        trimmed = text.trim
        hasText = trimmed.nonEmpty && trimmed != Defaults.MaxTokensStubText
        diagnostic <- BackoffSupervisor.protectedCompletionDiagnostic(sid, newMessages, hasText)
        chainLossOpt <- resources.subAgentTaskStore.readChainLoss(sid)
        chainLossNote = chainLossOpt.fold("")(SubAgentTaskStore.formatChainLossReceipt)
        receiptPrefix = DelegateExecutionReceipt.formatPrefix(newMessages, normalizedState.session.sessionDevice)
        // Finish 即清场：Finish(done) / 纯文本 done 收尾（finish = Some(done)）同样先
        // 结束本会话非常驻等待型后台任务；finish = None 的普通回合收尾（root/bot 面）
        // 与 waiting 不清理。
        cleanupBlock <- if finish.exists(_.isDone) then cleanupBlockForDone(state) else IO.pure(None)
        // A7（design §2 mechanics 6）：`Finish` 腿的正文 = 收据前缀 + summary（+ 既有的
        // 诊断 / 链损失注记），`metadata.finish` 带结构化载荷给卡片面——两种形态
        // 同源同刻，`[Execution Receipt: …]` 的如实转述护栏逐字未动。
        textForPayload = finish.map(_.summary.trim).filter(_.nonEmpty).getOrElse(text.trim)
        payload =
          protectedPayload(
            receiptPrefix,
            task.description,
            textForPayload,
            hasText = hasText || finish.isDefined,
            diagnostic,
            chainLossNote
          ) + cleanupBlock.fold("")(b => s"\n\n$b")
        baseMeta = Json.obj(
          "description" -> task.description.asJson,
          "agentName" -> task.agentName.asJson,
          "taskRunId" -> handle.admission.executionId.asJson,
          "parentSessionId" -> task.parentSessionId.asJson,
          "completionMessages" -> newMessages.asJson,
          "completionGeneration" -> handle.admission.executionId.asJson
        )
        envelopeMeta = terminalMeta(baseMeta, finish, chainLossOpt)
        envelope = Json.obj(
          "source" -> "delegate".asJson,
          "eventType" -> "completed".asJson,
          "payload" -> payload.asJson,
          "metadata" -> envelopeMeta,
          "correlationId" -> Option(sid).asJson,
          "blocks" -> Option.empty[List[ContentBlock]].asJson
        )
        _ <- ProtectedAgentExecution.commitTranscriptRound(handle, normalizedState.withMessages(newMessages))
        resultRef <- ProtectedAgentExecution.installTerminal(handle, runner, envelope)
        projected <- runner.projectTerminal(resources.subAgentTaskStore, resultRef)
        _ <- IO.fromEither(projected.left.map(new IllegalStateException(_)))
        _ <- emptyTurnNoticeIO
        _ <- compactionCleanup
        _ <- sendTextIO
        _ <- emitStreamIO(
          state.wsSend,
          AgentStreamEvent.Done(
            model.orElse(state.lastModel),
            finalText =
              Option(text).map(_.trim).filter(_.nonEmpty).orElse(finish.map(_.summary.trim).filter(_.nonEmpty))
          ),
          isSubagent = isSubagent,
          state.sessionId
        )
        targets <- resolveSettleTargets(
          resources.agentRegistry,
          state.sessionId,
          (replyTo.toList ++ state.execution.owedCompletion).distinct
        )
        _ <- targets.traverse_(_ ! AgentEvent.Completed(sid, newMessages, Some(turnFinalMessage), finish))
      yield idle(agentDef, resources, depth, parentRef, normalizedState.withMessages(newMessages))
      end for
    else
      for
        _ <- emptyTurnNoticeIO
        _ <- compactionCleanup
        _ <- sendTextIO
        result <- finishTurnCont(
          agentDef,
          resources,
          depth,
          parentRef,
          normalizedState,
          replyTo,
          newMessages,
          turnFinal = Some(turnFinalMessage),
          text,
          model,
          thinking,
          thinkingSignature,
          textAlreadyStreamed,
          isSubagent,
          finish
        )
      yield result
    end if

  end finishTurnBody

  /**
   * A7（design §2 mechanics 6）：保护执行面的父载荷**逐字保留**旧形态——收据前缀 +
   * `"<description>":\n<summary>` + 诊断 + 链损失注记。`Finish` 腿只换正文来源
   * （结构化 `summary` 优先）与「有正文」的判据（结构化载荷本身就是正文，空文本
   * 不再落 `(no text output)`）。单点纯函数：两条形态都由这里拼，spec 直接钉。
   */
  private[agent] def protectedPayload(
    receiptPrefix: String,
    description: String,
    textForPayload: String,
    hasText: Boolean,
    diagnostic: String,
    chainLossNote: String
  ): String =
    receiptPrefix +
      (if hasText then s"\"$description\":\n$textForPayload" else s"\"$description\" (no text output)") +
      diagnostic + chainLossNote

  /** A7：信封 metadata——`finish` 载荷与链损失注记各占一个键，其余既有字段逐字不动。 */
  private[agent] def terminalMeta(
    baseMeta: Json,
    finish: Option[nebflow.shared.FinishPayload],
    chainLoss: Option[nebflow.shared.ChainLossSummary]
  ): Json =
    val obj = baseMeta.asObject.getOrElse(JsonObject.empty)
    val withFinish = finish.fold(obj)(p => obj.add("finish", p.toJson))
    val withLoss = chainLoss.fold(withFinish)(cl => withFinish.add("chainLoss", cl.asJson))
    Json.fromJsonObject(withLoss)

  /**
   * 完成信号目标兜底（**dispatcher 终态批 2026-11-05** · 作者报障「dispatcher 模式
   * delegate 无法正常结束」）。
   *
   * ==改前病灶（现场实证）==
   * `completionTargets = replyTo.toList ++ state.execution.owedCompletion`（下方
   * `finishTurnCont`）——**唤醒者没带 replyTo 的回合，收尾时完成目标为空**，
   * `AgentEvent.Completed` 一个都不发：
   *   - `DelegateNotify.inject`（base-moved / flow-notify）与 dispatch-notify 走
   *     `ImmediateInput`，该命令**没有 replyTo 槽**；idle 腿把它转成
   *     `ctx.self ! UserInput(..., replyTo = None, ...)`（`AgentIdle.scala:1030`）⇒
   *     该回合的 replyTo = None；
   *   - 上一回合收尾时 `owedCompletion` 已清（`owedAfter = if subagentsInFlight then
   *     含 else Nil`）⇒ 债也为空。两者皆空 ⇒ `completionTargets.traverse_` 是零次发信。
   * ⇒ BackoffSupervisor 收不到 `AgentEvent.Completed`，终态清理与父回执均不运行：
   * 会话挂在 Idle，
   * 每次 base-moved 再唤醒一轮，永不收敛（实测 `delegate-nebflow-b657f259` 15:18/15:25/
   * 15:30 三个回合收尾后 `terminal-verdict` 零行）。
   *
   * ==判据（本批）==
   * 受监督会话（delegate / subtask / 项目节点）**恒有**完成目标 = 它自己的监督者
   * （`AgentRecord.supervisorRef`，注册面单点：`DelegateTool.scala:1431` /
   * `SubTaskTool.scala:314` / 节点桥）。唤醒者带没带 replyTo 是**投递面**的细节，
   * 不该决定「终态判据跑不跑」——这是本批要钉住的分界。
   * 既有目标非空 ⇒ 原样返回（零行为变化：全部 Mail / merge-turn / standby-care /
   * ExternalEvent 唤醒腿都带 replyTo）；空 ⇒ 回查注册表补监督者；根会话
   * （`supervisorRef = None`）⇒ 仍为空（逐字现状）。读面故障 ⇒ fail-soft 返回既有值
   * （宁可少一发，绝不因读面故障拖垮回合收尾）。
   */
  private[agent] def pickSettleTargets(
    existing: List[ActorRef[AgentEvent]],
    supervisor: Option[ActorRef[AgentEvent]]
  ): List[ActorRef[AgentEvent]] =
    if existing.nonEmpty then existing else supervisor.toList

  /** [[pickSettleTargets]] 的 IO 版（空目标才回查注册表；见上注）。 */
  private[agent] def resolveSettleTargets(
    agentRegistry: cats.effect.Ref[IO, Map[String, AgentRecord]],
    sessionId: Option[String],
    existing: List[ActorRef[AgentEvent]]
  ): IO[List[ActorRef[AgentEvent]]] =
    if existing.nonEmpty then IO.pure(existing)
    else
      sessionId.fold(IO.pure(List.empty[ActorRef[AgentEvent]])) { sid =>
        agentRegistry.get
          .map(reg => pickSettleTargets(existing, reg.get(sid).flatMap(_.supervisorRef)))
          .handleErrorWith(e =>
            NebflowLogger
              .forName("stand.agent")
              .warn(s"settle-target lookup failed for $sid (failing soft to the existing targets): ${e.getMessage}")
              .as(existing)
          )
      }

  private[agent] def finishTurnCont(
    agentDef: AgentDef,
    resources: SharedResources,
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    state: AgentState,
    replyTo: Option[ActorRef[AgentEvent]],
    newMessages: List[Message],
    // #3372 二次返修（2026-11-29）：本回合的权威终稿（生产者事实，见
    // finishTurnBody 的 turnFinalMessage）——随 Completed/两债面显式携带。
    turnFinal: Option[Message],
    text: String,
    model: Option[String],
    thinking: Option[String],
    thinkingSignature: Option[String],
    // True when the text was streamed incrementally to the client during the
    // turn (normal path); false when it is being delivered as a single final
    // burst at finish (error paths: compaction failed / context exceeded /
    // max tokens). Logged verbatim as textStreamed — do NOT invert.
    textStreamed: Boolean,
    isSubagent: Boolean,
    /**
     * retire-report-block PR A（design §2）：`Finish` 工具的终态载荷。Some ⇒ 本回合
     * **终结**：不 drain 事件 / 邮箱 / 排队输入、不续轮，直接走 returnToIdle（Done +
     * 存盘 + Completed(finish) + 回空闲）。排队件留在队里等下一次唤醒（`Finish(done)`
     * 的会话由监督者收口，`waiting` 由 Mail 唤醒）。
     */
    finish: Option[nebflow.shared.FinishPayload] = None
  )(using ctx: ActorContext[AgentCommand]): IO[Behavior[AgentCommand]] =
    logAgentEvent(
      agentDef,
      depth,
      state.sessionId,
      state.sessionName,
      "turn-complete",
      s"msgs=${state.messages.size} textLen=${text.length} textStreamed=$textStreamed " +
        s"thinking=${thinking.map(_.length).getOrElse(0)} model=${model.getOrElse("-")}"
    )
    // #25 (nested delegation dead-letter): "turn ended" is NOT "task completed"
    // while spawned sub-agents are still in flight. The completion notification
    // (supervisor adapter / ask fork / flow bridge) is PARKED in
    // execution.owedCompletion instead of being sent — BackoffSupervisor would
    // otherwise stop this actor on Completed and the grandchildren's results
    // would dead-letter. When a later turn ends with the barrier at 0, every
    // parked target receives the Completed event carrying the FINAL synthesized
    // text and the debt clears. Root agents (replyTo=None, no debt) unaffected.
    val completionTargets: List[ActorRef[AgentEvent]] =
      (replyTo.toList ++ state.execution.owedCompletion).distinct
    val subagentsInFlight = state.execution.outstandingSubagentResults > 0
    val owedAfter: List[ActorRef[AgentEvent]] = if subagentsInFlight then completionTargets else Nil

    /**
     * 唯一的完成信号发信点（四个 turn 边界分支共用；见 [[resolveSettleTargets]]）。
     * 行为与改前逐字等价，只多一层「目标为空 ⇒ 补本会话监督者」的兜底：受监督会话
     * 的终态判据不再取决于唤醒者是否带 replyTo。
     */
    def emitCompletion(msgs: List[Message]): IO[Unit] =
      if subagentsInFlight then IO.unit
      else
        resolveSettleTargets(resources.agentRegistry, state.sessionId, completionTargets)
          .flatMap { targets =>
            // 债 = 监督 Delegate 轨的**持久义务面**，尽力先记（durable-before-send
            // 的次序不变：债落盘先于信号）；记不上（未注册会话 / 取消栅栏 / 债面
            // 故障）**不得吞掉完成信号本身**——信号发 targets 是交付面，与债面解耦
            // （W2 负控基线：带 replyTo 的根会话必须照常收到 Completed）。
            val persistDebt: IO[Unit] = state.sessionId
              .fold(IO.unit) { sid =>
                resources.agentRegistry.get.flatMap { registry =>
                  registry.get(sid) match
                    // B3：子代理会话换标为 Delegate ⇒ 判据收窄为「有父会话」；真正的
                    // 分流在下面的任务行 source ∈ {subtask, subagent} 与 parentSessionId
                    // 相等（真 Delegate 批次的行 source=delegate ⇒ 天然不进债面）。
                    case Some(rec) if rec.parentSessionId.nonEmpty =>
                      resources.subAgentTaskStore.findByTaskId(sid).flatMap {
                        case Some(row)
                            if Set("subtask", "subagent").contains(
                              row.source
                            ) && row.parentSessionId == rec.parentSessionId && row.runId.nonEmpty =>
                          def persist(attempts: Int): IO[Unit] =
                            resources.subAgentTaskStore
                              .recordManagedCompletionDebt(row.parentSessionId, sid, row.runId.get, msgs, turnFinal)
                              .void
                              .handleErrorWith(e => if attempts > 1 then persist(attempts - 1) else IO.raiseError(e))
                          persist(3)
                        case _ => IO.unit
                      }
                    case Some(rec) if rec.kind == AgentKind.Delegate && rec.parentSessionId.nonEmpty =>
                      nebflow.core.mail.CompletionDebtStore.record(sid, rec.parentSessionId, msgs, turnFinal).void
                    case Some(rec) if rec.kind == AgentKind.Delegate =>
                      nebflow.core.mail.CompletionDebtStore.record(sid, "", msgs, turnFinal).void
                    case _ => IO.unit // 非监督 Delegate / 未注册会话：无持久义务，不凭空造债
                }
              }
              .handleErrorWith(e =>
                NebflowLogger
                  .forName("stand.agent")
                  .warn(
                    s"completion debt persistence failed for ${state.sessionId.getOrElse("-")} — the completion signal still delivers (${e.getMessage})"
                  )
              )
            persistDebt *> targets.traverse_ { target =>
              // turnFinal 随信号同行（#3372 二次返修）：监督者判据的权威输出边界，
              // 生产者事实、零反推。
              (target ! AgentEvent.Completed(state.sessionId.getOrElse(""), msgs, turnFinal, finish))
                .handleErrorWith(e =>
                  NebflowLogger
                    .forName("stand.agent")
                    .warn(
                      s"completion signal to the supervisor failed (${state.sessionId.getOrElse("-")}): ${e.getMessage}"
                    )
                )
            }
          }

    // #407: turn 收尾回 idle（原 else 分支提取）。queue drain 分支的 idle-gate
    // 拦截也复用此收尾——queue 延迟投递但本 turn 正常结束（Done/持久化/debt
    // 照常；pendingMailQueueCount 保留，子 agent 完成事件驱动的下一次
    // finishTurnCont 会重检 gate 再 drain）。
    // ── 乒乓换入腿（主会话无感上下文压缩一期，2026-10-09 spec §D2-2/§D3）──────
    // sReadyPending 在位 ⇒ 本 returnToIdle 即轮边界（finishTurn 落盘后、下一件
    // 输入 dispatch 前）：三步原子换入在本 IO 链内联执行（构建→durable 持久化→
    // 指针切换，AgentPingpong.executeSwap）。landed=true ⇒ 换入 durable 写已落
    // S+Δ，回合收尾的常规存盘被跳过（防换入前的旧列表迟到回写覆盖换入结果；换入
    // 后的每次轮末存盘天然携带 S+Δ 自愈）。landed=false（§E-5/6 弃换）⇒ 照常走
    // 原存盘。非 pingpong 会话（sReadyPending 恒 None）⇒ None，原路径逐字节不变。
    // 队列 drain 分支（事件/即时件/邮件投递）不在此换——sReadyPending 存活到该
    // 注入轮结束后的下一个 returnToIdle（同为轮边界，工具配对安全；S 不丢）。
    final case class BoundarySwap(landed: Boolean, state: AgentState)
    def pingpongBoundarySwap: IO[Option[BoundarySwap]] =
      (state.pingpong.sReadyPending, state.sessionId) match
        case (Some(ready), Some(sid)) =>
          AgentPingpong
            // redfix A3（2026-10-14，报告 #9）：换入 Δ 必须含**本轮** assistant
            // 产出——finishTurn 的 assistant 消息只进 newMessages、从不回写
            // state.messages（本文件 :176）；以原 state 喂 executeSwap ⇒ Δ 缺
            // 本轮产出，且 landed 跳过常规存盘 ⇒ 内存与盘双丢（a0f2edfc7 一期
            // 接线缺口）。以 withMessages(newMessages) 喂 ⇒ S+Δ 口径成立，
            // 「landed 跳存盘」才合法。idle 直投换入点（AgentPingpong:251）
            // 无在飞轮、state.messages 本就完整，不随此改。
            .executeSwap(agentDef, resources, depth, state.withMessages(newMessages), sid, ready)
            .map(o => Some(BoundarySwap(o.landed, o.state)))
        case _ => IO.pure(None)

    def returnToIdle: IO[Behavior[AgentCommand]] =
      val effectiveInputTokens = state.latestUsage
        .map(_.inputTokens)
        .filter(_ > 0)
        .getOrElse(nebflow.core.compact.TokenEstimator.estimate(state.messages))
      val doneEvent = AgentStreamEvent.Done(
        model.orElse(state.lastModel),
        contextWindow = Some(state.contextWindow),
        inputTokens = Some(effectiveInputTokens),
        compactThreshold = Some(state.effectiveCompactThresholdRatio),
        outputTokens = state.latestUsage.flatMap(u => Option.when(u.outputTokens > 0)(u.outputTokens)),
        // Blocking-subagent bridge batch (2026-10-03): the ONLY upstream
        // producer of the `finalText` Done field — without it a blocking
        // Subagent/Workflow child can never complete (the spy sees agentDone
        // with no finalText and reports "ended without a final text").
        // Attached to SUBAGENT frames only: the blocking bridge is the sole
        // consumer, so session-level `done` payloads stay byte-identical.
        // Empty text stays None so the bridge keeps its "no final text"
        // diagnosis instead of completing on an empty string.
        finalText =
          if isSubagent || finish.isDefined then
            Option(text).map(_.trim).filter(_.nonEmpty).orElse(finish.map(_.summary.trim).filter(_.nonEmpty))
          else None
      )
      val emitDoneIO =
        if isSubagent then
          // Synchronous emit to prevent markIdle/markBusy race condition
          emitStreamIO(state.wsSend, doneEvent, isSubagent = true, state.sessionId)
            .handleErrorWith(e =>
              // 2026-09-10 死日志修复：去掉外层 IO(...)（内层日志永不执行）。
              NebflowLogger.forName("stand.agent").warn(s"finishTurn: emitDone (sync) failed: ${e.getMessage}").void
            )
        else
          state.sessionId.fold(IO.unit) { sid =>
            val doneJson = doneEvent.toJson(ctx.self.path.name, false, state.sessionId)
            NebflowLogger
              .forName("stand.agent")
              .info(s"finishTurn: sending Done sessionId=$sid jsonLen=${doneJson.noSpaces.length}")
            ctx.forkTurn(
              (state
                .wsSend(doneJson)
                .handleErrorWith(e =>
                  // 2026-09-10 死日志修复：去掉外层 IO(...)。
                  NebflowLogger
                    .forName("stand.agent")
                    .warn(s"finishTurn: Done event delivery failed: ${e.getMessage}")
                ) *>
                emitSessionBusy(state.wsSend, sid, busy = false))
                .handleErrorWith(e =>
                  // 2026-09-10 死日志修复：去掉外层 IO(...)。
                  NebflowLogger
                    .forName("stand.agent")
                    .warn(s"finishTurn: Done+sessionBusy chain failed: ${e.getMessage}")
                )
            )
          }
      for
        _ <- emitDoneIO
        swapDone <- pingpongBoundarySwap
        _ <- swapDone match
          case Some(s) if s.landed => IO.unit // 换入 durable 写已落 S+Δ —— 常规存盘跳过
          case _ =>
            state.sessionId.fold(IO.unit)(sid =>
              ctx.forkTurn(
                (resources.sessionStore.saveMessagesForSession(sid, newMessages) *>
                  resources.sessionStore.flushIndex)
                  .handleErrorWith(e =>
                    NebflowLogger.forName("stand.agent").warn(s"Save/flush session failed: ${e.getMessage}")
                  )
              )
            )
        _ <-
          // #25 (THE fix): the terminal Completed must NOT fire while spawned
          // sub-agents are in flight — BackoffSupervisor.notifyParentAndStop
          // would stop this actor and the grandchildren's results would
          // dead-letter (the root would only ever see the relay text). Park
          // the debt instead; the batch-completion injection turn re-enters
          // finishTurnCont with the barrier at 0 and pays it off there.
          // dispatcher 终态批：发信统一走 [[emitCompletion]]（目标兜底）。
          emitCompletion(newMessages)
        _ <- state.sessionId.fold(IO.unit)(sid =>
          ctx.forkTurn(
            nebflow.llm.decision.SessionAutoTitleLeg
              .autoTitleIfNeeded(
                resources.sessionStore,
                resources.providerRegistry,
                state.wsSend,
                sid,
                newMessages
              )
              .void
              .handleErrorWith(_ => IO.unit)
          )
        )
        // Turn fully finished (no pending events / immediate inputs) — back to
        // idle, so clear the team busy mark. The two earlier branches re-enter
        // pipeLlmCall which re-marks busy, so they must NOT clear here.
        // P0 阶段 3：turn 完成回 idle——registry 状态快照置 Idle 并 touch。
        // Idle 是合法状态（run_in_background 后台命令等待期），TaskStuckWatcher
        // 只判 Processing——此标记是防误杀铁律的落地。
        _ <- touchRegistryActivity(resources, state.sessionId, AgentStatus.Idle)
        // ── 回合尾后台任务栅栏门（修复批 2026-10-24 spec ③）──────────────────
        // 对照在飞账本：本会话自有等待型后台任务非空 ⇒ 持久栅栏（BgTaskLedger
        // .armBarrier——「有在飞任务结束回合必有栅栏」的强制腿）+ 新等待期首拍
        // 生成记账警告（随 idle 底座消息进入转录，模型下次被唤醒即见「在飞 N 个
        // （id+描述+起止）」的账目——spec ① 的 agent 上下文可见面）。
        bgAccounting <- bgTurnEndAccounting(state)
        // Drain pending user inputs: forward head to self (agent is now idle,
        // so it will be processed with full metadata by the idle handler). The
        // tail is preserved for the next turn boundary drain.
        _ <- state.execution.pendingUserInputs.headOption.traverse_(msg => ctx.self ! msg)
        // P2 邮箱化批：yield 体的 val 装配提前为 IO 生成器——W3 收口的邮箱注入轮
        // 本身是 IO[Option[Behavior]]，只能在生成器位组合；yield 收敛为单一结果。
        updatedState <- IO:
          // Empty-queue safe tail (same guard style as TurnBoundaryDrains.drainHead):
          // the REST /api/command turn-end path reaches this branch with an empty
          // queue on every turn — a bare .tail threw "tail of empty list" there.
          val remainingUserInputs =
            val queued = state.execution.pendingUserInputs
            if queued.isEmpty then queued else queued.tail
          val keptInteraction = state.execution.interaction.filter(_.pendingPermission.isDefined)
          // 乒乓换入腿落地（2026-10-09 一期）：landed ⇒ swapBase = 换入后状态
          // （messages = S :: drop(forkMsgCount)，乒乓位全清，latestUsage 已清，缓存
          // v2 已失效）；弃换/未挂 ⇒ swapBase = 原 state（行为逐字）。idle 底座与
          // 队列字段全部取自 swapBase，保持同一谱系。
          val swapBase = swapDone.map(_.state).getOrElse(state)
          // redfix A3（2026-10-14，报告 #9）：**非换入腿**的 idle 底座消息必须是
          // newMessages（含本轮 assistant 产出）——a0f2edfc7 误改为 swapBase.messages
          // （= state.messages，assistant 从未回写其中，见 :176）⇒ 每个轮边界丢一条
          // assistant 历史（LoopNodeSpec:302 实锤：round-2 worker 全请求有 round-1
          // 用户注入、无 round-1 产出；弃换腿同病——盘存 newMessages、内存
          // swapBase.messages，内存/盘分叉）。landed 腿的 swapBase.messages 经上方
          // executeSwap 喂态修正后已含本轮产出（S+Δ），此处取它才与原意一致。
          // 非乒乓会话（swapDone=None）⇒ newMessages，与乒乓前旧路径逐字节等价。
          val baseMessages = (swapDone match
            case Some(s) if s.landed => s.state.messages
            case _ => newMessages
          ) ++ bgAccounting.toList
          val swapBase2 = swapBase
            .copy(
              slotModelPin = None,
              slotModelRunActive = false,
              execution = ExecutionContext
                .idle(baseMessages, swapBase.execution.turnIdx)
                .copy(
                  interaction = keptInteraction,
                  // Preserve queue when compaction is in progress — CompactionComplete drains it.
                  pendingImmediateInputs = swapBase.execution.pendingImmediateInputs,
                  pendingUserInputs = remainingUserInputs,
                  // Sub-agent barrier: held subtask/delegate results and the
                  // outstanding count survive the turn boundary (the batch may
                  // still be running — they are injected when it completes).
                  pendingEvents = swapBase.execution.pendingEvents,
                  outstandingSubagentResults = swapBase.execution.outstandingSubagentResults,
                  // #25: parked completion debt survives the turn boundary —
                  // paid off when a later turn ends with the barrier at 0.
                  owedCompletion = owedAfter,
                  // #10 (2026-08-27 mail-queue wedge): ExecutionContext.idle
                  // rebuilds pendingMailQueueCount to 0. This returnToIdle tail
                  // is ALSO reached by the queue drain branch's idle-gate
                  // deferral path (pendingMailQueueCount>0 but subtree busy) —
                  // without carrying the counter, the NEXT turn's drain branch
                  // (`pendingMailQueueCount > 0`) is permanently false and the
                  // disk queue wedges until another MailQueued arrives. The two
                  // earlier injection branches already carry it; this tail must too.
                  pendingMailQueueCount = swapBase.execution.pendingMailQueueCount
                )
            )
            .withMailTurnCount(swapBase.mailTurnCount + 1)
          swapBase2
        // ═══ W3 idle 收口（P2 邮箱化批，设计 §3.4 唤醒点③）═════════════════════
        // 回 idle 前最后一拍：邮箱 pending 全取（idle 面永不扣留已产出结果——#418
        // 同判据）。非空 = 独立注入轮（取走拍屏障会计 + taken→unlink + 门铃轮）；
        // 空箱 = 逐字现状回 idle。邮箱轮自身结束后的下一拍再收口一次（收敛：每轮
        // 恰消费一箱）。
        result <-
          IO(MailboxDrain.drainIdleFaceSync(updatedState.sessionId.getOrElse("")))
            .flatMap(mailboxIdleTaken =>
              MailboxDrain
                .injectIdleTurn(agentDef, resources, depth, parentRef, updatedState, mailboxIdleTaken)
                .flatMap {
                  case MailboxDrain.IdleInjection.Woken(b) =>
                    IO.pure(b) // pi-logic：注入轮续 run（同 loopTurnKey）——不发 RunEnded
                  case _ =>
                    // ── pi-logic 接线点 1（轮 A 织入）：真 idle = run 自然收口
                    //     （RunEnded 审计行 + run-ended KernelEvent + 账本关 run）。──
                    val piLedgerDone =
                      if updatedState.pilogicLedger.runId.nonEmpty then
                        PiLoopWiring
                          .bridge(updatedState, updatedState.pilogicLedger)((ev, d) =>
                            logAgentEvent(agentDef, depth, updatedState.sessionId, updatedState.sessionName, ev, d)
                          )
                          .runEnd("completed", updatedState.pilogicLedger)
                      else updatedState.pilogicLedger
                    val ended =
                      updatedState.copy(pilogicLedger = piLedgerDone, slotModelPin = None, slotModelRunActive = false)
                    ended.sessionId.traverse_(sid =>
                      updatedState.slotModelPin.traverse_(pin => resources.sessionStore.endSlotModelRun(sid, pin.runId))
                    ) *>
                      IO.pure(idle(agentDef, resources, depth, parentRef, ended))
                }
            )
      yield result
      end for
    end returnToIdle
    // Finish 腿 = 终态（design §2「调用即终态」）：本回合**不 drain 任何注入面**
    // ——事件 / 邮箱 / 排队输入 / 排队 Mail 全部留队等下一次唤醒（`waiting` 由 Mail
    // 唤醒，`done` 由监督者收口）。所以三层 drain 判据统一加 `!terminal` 守卫，
    // 落到 `else returnToIdle`（Done + 存盘 + Completed(finish) + 回空闲）。
    val terminal = finish.isDefined
    if !terminal && subagentsInFlight && completionTargets.nonEmpty then
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "completion-parked",
        s"outstanding=${state.execution.outstandingSubagentResults} parked=${completionTargets.size}"
      )
    // Barrier-aware drain: while a parallel sub-agent batch is outstanding,
    // subtask/delegate results stay held (worker blocking semantics) — they are
    // injected ALL together when the batch completes. Other event types keep
    // the existing serial one-at-a-time drain.
    // ═══ W2 邮箱批门禁面（P2 邮箱化批，设计 §3.4 唤醒点②）═══════════════════
    // 邮箱条目与本边界 pendingEvents drain 同拍合流：批未关成员条目留箱，
    // 成员齐 ⇒ 全取随注入轮一回合注入。留箱件原地不动（唯一拷贝在盘、计入徽标）。
    val (mailboxTaken, mailboxHeld) =
      if terminal then (Nil, MailboxDrain.mailboxHeldCount(state.sessionId.getOrElse("")))
      else
        MailboxDrain.drainBarrierFaceSync(
          state.sessionId.getOrElse(""),
          state.execution.outstandingSubagentResults
        )
    val (drainedEvents, remainingEvents) =
      if terminal then (Nil, state.execution.pendingEvents)
      else
        TurnBoundaryDrains.drainBarrier(
          state.execution.pendingEvents,
          compactionPending = false,
          state.execution.outstandingSubagentResults
        )
    val boundaryEvents = drainedEvents ++ mailboxTaken
    if boundaryEvents.nonEmpty then
      val roundCompleteIO: IO[Unit] =
        if !isSubagent then
          state.sessionId.fold(IO.unit)(sid =>
            ctx.forkTurn(
              state
                .wsSend(Json.obj("type" -> "roundComplete".asJson, "sessionId" -> sid.asJson))
                .handleErrorWith(e =>
                  NebflowLogger.forName("stand.agent").warn(s"roundComplete delivery failed: ${e.getMessage}")
                )
            )
          )
        else IO.unit
      // P1⑤（送达链路修复批 2026-11-23）：终报独立成 user 消息（不并入工具结果批
      // 的编号 system-reminder）；其余事件保持合批形。
      val (terminalReportEvents, batchedEvents) = boundaryEvents.partition(MailboxDrain.isDelegateTerminal)
      val eventMessages =
        (if batchedEvents.nonEmpty then List(buildEventReminder(batchedEvents)) else Nil) ++
          terminalReportEvents.map(e => MailboxDrain.injectionMessages(List(e)).head)
      val messagesWithPending = newMessages ++ eventMessages
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "pending-messages-injected",
        s"events=${boundaryEvents.size} remaining=${remainingEvents.size} mailbox=${mailboxTaken.size} " +
          s"mailboxHeld=${mailboxHeld} terminalOwn=${terminalReportEvents.size}"
      )
      val updatedState = state
        .copy(execution =
          ExecutionContext
            .idle(messagesWithPending, state.execution.turnIdx)
            .copy(
              pendingEvents = remainingEvents,
              pendingImmediateInputs = state.execution.pendingImmediateInputs,
              pendingMailQueueCount = state.execution.pendingMailQueueCount,
              pendingUserInputs = state.execution.pendingUserInputs,
              // P2 邮箱化：本边界取走的子代理邮箱件各占一个已满足的槽（取走拍会计）。
              outstandingSubagentResults = math.max(
                0,
                state.execution.outstandingSubagentResults - MailboxDrain.takenSubagentSlots(mailboxTaken)
              ),
              // Continuation turn: preserve completionTargets across this injection
              // so only the true terminal returnToIdle emits Completed.
              owedCompletion = completionTargets
            )
        )
        .withNextLoopTurn // Block 3：turn 末事件注入 = 新 turn
      for
        _ <- roundCompleteIO
        // F2: keep the disk snapshot in sync after the drain (drained events gone).
        _ <- persistQueues(state.sessionId, updatedState.execution)
        // 诊断修复批 2026-10-24：turn 边界 drain 腿同认 delegate 终态交付
        // （忙碌父会话的注入面在本文而非 AgentIdle——回执只认注入不认持有）。
        _ <- drainedEvents.traverse_(nebflow.core.delegate.DelegateDeliveryReceipts.ackEvent)
        // #886 完成回执重启去重批：注入即标记（持久投递标记——重启恢复重放闸判据）。
        // 不过时批 2026-10-29：按身份键标记（重投件的原件 id 随行）。
        _ <- nebflow.core.processor.DeliveredReceiptLedger.markDelivered(
          state.sessionId.getOrElse(""),
          nebflow.core.processor.DeliveredReceiptLedger.identityKeysOf(drainedEvents)
        )
        // P2 邮箱化：邮箱件消费完成清除（taken → unlink =「已投递」物理事实，幂等）
        // + 气泡面（邮箱件没有 arrive 时点，注入点即可见面——与 W2a 同点）。
        _ <- MailboxDrain.unlinkConsumed(state.sessionId.getOrElse(""), mailboxTaken)
        _ <- MailboxDrain.notifyBatch(resources, state, mailboxTaken, depth)
        // 台账对账 + 徽标帧（平台修复批 fix 1/3）：drainBarrier 投递面——已投递回执
        // 出账、余件保簿记；held 计数下降随行。
        _ <- syncHeldReceipts(resources, state.sessionId, remainingEvents).flatMap((h, u) =>
          emitHeldReceiptsBadge(state, h, u)
        )
        _ <-
          if !isSubagent then state.sessionId.fold(IO.unit)(sid => emitSessionBusy(state.wsSend, sid, busy = true))
          else IO.unit
        _ <- state.sessionId.fold(IO.unit)(sid =>
          ctx.forkTurn(
            (resources.sessionStore.saveMessagesForSession(sid, messagesWithPending) *>
              resources.sessionStore.flushIndex)
              .handleErrorWith(e =>
                NebflowLogger.forName("stand.agent").warn(s"Save/flush session failed: ${e.getMessage}")
              )
          )
        )
        result <- pipeLlmCall(agentDef, resources, depth, parentRef, updatedState, None)
      yield result
      end for
    // 回合末腿也走**同一个**注入时机判定单点（midturn-injection-timing 批）：
    // `stage = TurnEnd` 下 immediate 腿照旧开回落注入轮；真人 typeless 帧在该面
    // 返回 Hold（留队 = 由下方 head-forward 作为新回合送达，不丢消息）。
    else if !terminal && state.pendingCompaction.isEmpty && InjectionTiming.hasInjectable(
        state.execution.pendingImmediateInputs,
        Nil,
        InjectionTiming.Stage.TurnEnd,
        compactionPending = false
      )
    then
      // 排队消息逐条注入（2026-09-15 ub 缺陷批，禁合并语义）：turn 末只取队首**一件**
      // immediate input 开一个独立 turn；其余留队，由后续 turn 边界逐条消费（到达顺序
      // 不变，每件各自若干 turn ⇒ 每件各自 roundComplete / 一次 save / 一次 pipeLlmCall）。
      // 原缺陷⑥「整批塞进一个新 turn」已删除。
      val turnEndPlan = InjectionTiming.planBoundary(
        state.execution.pendingImmediateInputs,
        Nil,
        stage = InjectionTiming.Stage.TurnEnd,
        compactionPending = false,
        expand = expandRootNotify
      )
      val (immInputs, remainingInputs) = (turnEndPlan.immediate, turnEndPlan.remainingImmediate)
      logAgentEvent(
        agentDef,
        depth,
        state.sessionId,
        state.sessionName,
        "immediate-input-injected-at-turn-end",
        s"batch=${immInputs.size} texts=${immInputs.map(_.text.take(40)).mkString(" | ").take(200)}"
      )
      val roundCompleteIO: IO[Unit] =
        if !isSubagent then
          state.sessionId.fold(IO.unit)(sid =>
            ctx.forkTurn(
              state
                .wsSend(Json.obj("type" -> "roundComplete".asJson, "sessionId" -> sid.asJson))
                .handleErrorWith(e =>
                  NebflowLogger.forName("stand.agent").warn(s"roundComplete delivery failed: ${e.getMessage}")
                )
            )
          )
        else IO.unit
      val immMessages = immInputs.map(imm => immInputToMessage(imm))
      val messagesWithImmediate = newMessages ++ immMessages
      val updatedState = state
        .copy(execution =
          ExecutionContext
            .idle(messagesWithImmediate, state.execution.turnIdx)
            .copy(
              pendingImmediateInputs = remainingInputs,
              deviceZone = nebflow.core.eventtask.DeviceZone.mergedDeviceZone(immInputs.map(_.deviceZone)),
              pendingMailQueueCount = state.execution.pendingMailQueueCount,
              pendingUserInputs = state.execution.pendingUserInputs,
              // Sub-agent barrier: held subtask/delegate results and the
              // outstanding count survive the turn boundary.
              pendingEvents = state.execution.pendingEvents,
              outstandingSubagentResults = state.execution.outstandingSubagentResults,
              // Continuation turn: preserve completionTargets across this injection
              // so only the true terminal returnToIdle emits Completed.
              owedCompletion = completionTargets
            )
        )
        .withNextLoopTurn // Block 3：turn 末注入 = 新 turn（整批共享同一 turn）
      for
        _ <- InputLanding.checkpointProducerInputs(
          resources,
          state.sessionId,
          messagesWithImmediate,
          immInputs.flatMap(_.clientMessageId).toSet
        )
        _ <- roundCompleteIO
        // F2: keep the disk snapshot in sync after the drain (injected input gone).
        _ <- persistQueues(state.sessionId, updatedState.execution)
        _ <-
          if !isSubagent then state.sessionId.fold(IO.unit)(sid => emitSessionBusy(state.wsSend, sid, busy = true))
          else IO.unit
        // One blue injected bubble per sourced input — same group, back to back.
        // ② (2026-09-11): 真人输入没有来源标签 ⇒ 也不产注入气泡（fromUser 优先
        // 于 source，与 Message 侧的 injectionSourceFor 同一判据）。
        _ <- immInputs.flatMap { imm =>
          injectionSourceFor(imm.fromUser, imm.source).map(src =>
            emitInjectedUserEvent(
              resources,
              state.wsSend,
              state.sessionId,
              imm.text,
              src,
              imm.eventType,
              imm.sender,
              imm.senderTeam
            )
          )
        }.sequence_
        _ <- state.sessionId.fold(IO.unit)(sid =>
          ctx.forkTurn(
            (resources.sessionStore.saveMessagesForSession(sid, messagesWithImmediate) *>
              resources.sessionStore.flushIndex)
              .handleErrorWith(e =>
                NebflowLogger.forName("stand.agent").warn(s"Save/flush session failed: ${e.getMessage}")
              )
          )
        )
        result <- pipeLlmCall(agentDef, resources, depth, parentRef, updatedState, None)
      yield result
      end for
    else if !terminal && state.pendingCompaction.isEmpty && state.execution.pendingMailQueueCount > 0 then
      // Queue drain: next queued mail (less urgent than immediate inputs).
      // Load head from disk, remove it, inject as a new user turn.
      // #407 idle gate: 目标 agent 连同子树（或 root 发送者→全 team）完全空闲才
      // 投递；不空闲则跳过 drain（保留 count），由子 agent 完成事件驱动的下一次
      // finishTurnCont 重检（不消费队列、不动 head，FIFO 顺序保持）。
      val sid = state.sessionId.getOrElse("")
      for
        items <- nebflow.core.flow.MailQueueStore.load(sid)
        headOpt = items.headOption
        // skipSelfStatus=true：turn 已结束（finishTurnCont 执行中），registry
        // status 还是 Processing 残留——自身不算忙，只查子树与 flow
        idleOk <- fullyIdle(sid, state, resources, skipSelfStatus = true)
        result <-
          if !idleOk then
            IO(
              logAgentEvent(
                agentDef,
                depth,
                state.sessionId,
                state.sessionName,
                "mail-queued-deferred",
                s"head=${headOpt.map(_.id).getOrElse("-")} sender=${headOpt.map(_.fromSession).getOrElse("-")} subtree-busy, queue retained"
              )
            ) *> returnToIdle
          else
            headOpt match
              case Some(item) =>
                val deliver =
                  for
                    // G3: re-read attachment paths at drain time (D6). Lost files
                    // degrade to placeholder text instead of failing the turn.
                    attBlocks <- nebflow.core.tools.ImageInject.drainImagePaths(item.imagePaths)
                    queueMessage = (attBlocks match
                      case Nil => Message(MessageRole.User, Left(item.message))
                      case blocks =>
                        // Message text MUST be the first Text block — blocks replace
                        // the string content entirely.
                        Message(MessageRole.User, Right(ContentBlock.Text(item.message) :: blocks))
                    ).copy(source = Some("mail-queue"))
                    messagesWithQueue = newMessages ++ List(queueMessage)
                    updatedState = state
                      .copy(execution =
                        ExecutionContext
                          .idle(messagesWithQueue, state.execution.turnIdx)
                          .copy(
                            pendingMailQueueCount = state.execution.pendingMailQueueCount - 1,
                            pendingUserInputs = state.execution.pendingUserInputs,
                            // Sub-agent barrier: held results survive the turn boundary.
                            pendingEvents = state.execution.pendingEvents,
                            outstandingSubagentResults = state.execution.outstandingSubagentResults,
                            // Continuation turn: preserve completionTargets across this injection
                            // so only the true terminal returnToIdle emits Completed.
                            owedCompletion = completionTargets
                          )
                      )
                      .withNextLoopTurn // Block 3：Mail 队列投递 = 新 turn
                    _ <- nebflow.core.flow.MailQueueStore.removeHead(sid)
                    _ <-
                      if !isSubagent then emitSessionBusy(state.wsSend, sid, busy = true)
                      else IO.unit
                    _ <- emitInjectedUserEvent(
                      resources,
                      state.wsSend,
                      state.sessionId,
                      item.message,
                      "mail-queue",
                      Some("queue"),
                      Some(item.from),
                      None,
                      Some("queue"),
                      // 气泡四段式统一批（2026-09-15）：legacy 排空腿的 source =
                      // `"mail-queue"` 不在 KIND 词表内 ⇒ 本腿恒不产 header（旧呈现
                      // 逐字保持）。PROJECT 段落回级别照传，未来若纳入词表即生效。
                      sessionProject = state.projectName
                    )
                    _ <- ctx.forkTurn(
                      (resources.sessionStore.saveMessagesForSession(sid, messagesWithQueue) *>
                        resources.sessionStore.flushIndex)
                        .handleErrorWith(e =>
                          NebflowLogger.forName("stand.agent").warn(s"Save/flush session failed: ${e.getMessage}")
                        )
                    )
                    r <- pipeLlmCall(agentDef, resources, depth, parentRef, updatedState, None)
                  yield r
                // Delivery-layer fingerprint dedup (P0): same sender+recipient+content
                // within the 30min window is consumed without injection — the
                // restart-replay backstop (fingerprints persist across restarts).
                // V13 (2026-09-03): consult scoped to the replay window after this
                // session's activation — outside it a same-content re-send is
                // legitimate and delivers unconditionally.
                mailDedupInReplayWindow(sid, resources).flatMap { inReplayWindow =>
                  nebflow.core.flow.MailDeliveryDedup
                    .tryDeliver(
                      sid,
                      nebflow.core.flow.MailDeliveryDedup.fingerprint(item.from, sid, item.message),
                      System.currentTimeMillis(),
                      inReplayWindow
                    )
                    .flatMap {
                      case false =>
                        // Duplicate within window: consume the head, keep draining —
                        // recurse with count-1 so the next item is tried (or the
                        // queue settles to the done branch when count hits 0).
                        nebflow.core.flow.MailQueueStore.removeHead(sid).void *>
                          finishTurnCont(
                            agentDef,
                            resources,
                            depth,
                            parentRef,
                            state.copy(execution =
                              state.execution.copy(pendingMailQueueCount = state.execution.pendingMailQueueCount - 1)
                            ),
                            replyTo,
                            newMessages,
                            turnFinal,
                            text,
                            model,
                            thinking,
                            thinkingSignature,
                            textStreamed,
                            isSubagent
                          )
                      case true => deliver
                    }
                }
              case None =>
                // Count > 0 but disk queue empty (items cancelled while busy) — reset
                // count and re-enter finishTurnCont which will hit the idle branch.
                finishTurnCont(
                  agentDef,
                  resources,
                  depth,
                  parentRef,
                  state.copy(execution = state.execution.copy(pendingMailQueueCount = 0)),
                  replyTo,
                  newMessages,
                  turnFinal,
                  text,
                  model,
                  thinking,
                  thinkingSignature,
                  textStreamed,
                  isSubagent
                )
      yield result
      end for
    else returnToIdle
    end if
  end finishTurnCont

  // ═══ 团队 busy 标记面（团队功能删除批阶段 3：整体退役）══════════════
  // 原 `markTeamBusy` / `markTeamIdle` 写「团队会话登记表」的 busyMap，唯一读者是
  // WebSocketRoutes.filterActiveAgents 的 Team 过滤腿。活体终局：
  // Team 记录的唯一生产者是以团队会话登记表为底座的冷激活腿（团队退役
  // 后在生产路径上零调用方）⇒ busyMap 两侧（写方 gated on `agentDef.category ==
  // "team"`、读方过滤 Team 记录）同时失去数据源，该面整体删除，`activeAgents`
  // 的呈现因此零变化（无记录可过滤）。

  // ═══ 回合尾后台任务栅栏门（修复批 2026-10-24，spec ①/③ 接线单点）══════════
  // 结束回合时对照 BgTaskRegistry 在飞账本（本会话**自有**等待型任务；子代理
  // 挂靠任务由子代理自己的回合尾门承载，不灌水父会话——与 reclaimSession 的
  // 自有判据同口径）：
  //   - 非空 ⇒ 持久栅栏（BgTaskLedger.armBarrier，**必有栅栏**的强制腿——引擎
  //     侧保证，与会话族无关）；
  //   - 新等待期首拍（任务集相对上次栅栏有变化）⇒ 记账警告随返回值进入 idle
  //     底座消息（下一回合模型上下文可见「在飞 N 个（id+描述+起止）」——账目
  //     不再只存在于引擎侧；PPT 病历「agent 上下文不知道自己跑了多少后台任务」
  //     的收口）。同任务集重复回合尾不重发（防逐轮刷转录）。
  // fail-soft：账本/registry 故障降级为无警告，绝不阻断回合收尾。
  private[agent] def bgTurnEndAccounting(
    state: AgentState
  ): IO[Option[Message]] =
    state.sessionId.fold(IO.none[Message]) { sid =>
      nebflow.core.tools.BgTaskRegistry
        .waitingFor(sid)
        .map(_.filter(_.sessionId == sid))
        .flatMap {
          case Nil =>
            // 等待集清空：顺手撤栅栏（卫生面——不留陈旧栅栏记录）。
            nebflow.core.tools.BgTaskLedger.armBarrier(sid, Nil).as(None)
          case waiting =>
            nebflow.core.tools.BgTurnEndGate
              .onTurnEnd(sid, waiting)
              .flatMap { outcome =>
                // 独立 helper 不在 actor 行为内（无 ActorContext given）——审计走
                // 纯 logger（与 BackoffSupervisor 的 bg-wait cap 腿同风格）。
                NebflowLogger
                  .forName("stand.agent")
                  .info(
                    s"[bg-turn-end-barrier] sid=$sid waiting=${outcome.waitingCount} " +
                      s"changed=${outcome.changed} warning=${outcome.warning.isDefined}"
                  ) *>
                  IO.pure(
                    outcome.warning.map(txt => Message(MessageRole.User, Left(txt)).copy(source = Some("system")))
                  )
              }
              .handleErrorWith { e =>
                NebflowLogger
                  .forName("stand.agent")
                  .warn(s"bg-turn-end accounting failed for $sid: ${e.getMessage}")
                  .as(None)
              }
        }
    }

  // `markTeamIdle` 同上（随 busy 面一并删除）。

  /**
   * #407: queue Mail 空闲 gate —— 目标 agent 连同子树（root 发送者→整个 team）
   * 完全空闲才投递（用户裁定 2026-08-25 19:53/19:57）。判定数据：
   *  - registry 快照（status / outstandingSubagents / 任务型子记录 parentRef）
   *  - RunningFlowRegistry（Q3：RunningFlow.sessionId 关联触发者）
   *  - agent 内部权威 barrier（state.execution.outstandingSubagentResults）
   *
   * 2026-08-28 01:00 统一裁定：投递判定 = 目标 agent 自身+子树空闲，**与发送者
   * 无关**——废除 08-25 按发送者区分（root→全 team 停）的语义：无关成员的忙碌
   * 不再无限期扣住投递（旧 senderIsRoot 分支连同 isTeamTreeIdle 一并退役）。
   */
  private[agent] def fullyIdle(
    sid: String,
    state: AgentState,
    resources: SharedResources,
    skipSelfStatus: Boolean = false
  ): IO[Boolean] =
    for
      registry <- resources.agentRegistry.get
      flows <- nebflow.core.flow.RunningFlowRegistry.list
      // agent 内部权威 barrier（registry 快照之外的一层防御）
      internalIdle = state.execution.outstandingSubagentResults == 0
      selfOk = nebflow.core.flow.MailIdleGate.isAgentTreeIdle(sid, registry, flows, checkStatus = !skipSelfStatus)
    yield selfOk && internalIdle

  /** Emit a WS event so the frontend removes a pending mail-queue item. */
  private[agent] def emitDequeuedWs(wsSend: Json => IO[Unit], sessionId: String, itemId: String): IO[Unit] =
    if sessionId.nonEmpty then
      nebflow.core.flow.MailQueueStore.size(sessionId).flatMap { pendingCount =>
        wsSend(
          Json.obj(
            "type" -> "mailDequeued".asJson,
            "sessionId" -> sessionId.asJson,
            "itemId" -> itemId.asJson,
            "pendingCount" -> pendingCount.asJson
          )
        ).handleErrorWith(_ => IO.unit)
      }
    else IO.unit
end AgentFinishTurn
