package nebflow.agent

import cats.effect.IO
import cats.syntax.all.*
import nebflow.actor.{ActorRef, AgentCommand, RootAgentIdentity}
import nebflow.core.{RestartNotice, ResumeHandoff, SessionStore}
import nebflow.shared.{Defaults, Message, NebflowLogger}

/**
 * RootSessionRevival —— root 会话 boot **续跑腿**（热重启恢复批 2026-12-01，作者令
 * 2026-11-30 22:57「回到 9.19 那套直接重启 + 断点续跑（传回最后一轮工具调用结果）」；
 * 23:19 口径＝原机制原样保留、只加开关决定由谁触发）。9.19 的复活/续跑机器只接在
 * delegate 轨（`DelegateRevival` / `BackoffSupervisor` / `DelegateWakeLeg`），root
 * 会话被打断就只是断了——引擎重启后要人叫一声才续。本件把 `ResumeHandoff` 的**同一
 * 载荷**接到 root 会话 boot 恢复上：模型看到的最后一条消息是**工具边界**（那次调用的
 * tool_result），不是一条系统提示——无感续跑。
 *
 * == root「在飞」定义（本批交付的定义面；机械可求值、零启发式）==
 *
 *   **会话转录末轮含未配对的工具调用** —— 转录最后一条 assistant 消息里的 `tool_use`
 *   没有任何 `tool_result` 配对（`[[ResumeHandoff.plan]]` 的 `atToolBoundary=true`
 *   形态，即悬挂调用恰在转录尾部）。
 *
 * 为什么这个判据**恰好**等于「引擎死在回合中途」：
 *  - 回合内的持久化发生在**工具批边界**（`persistIfSession`）——落盘形态永远是已配对
 *    的（assistant(tool_use) + user(tool_results) 同批写）；死在工具执行中途 = 该批
 *    未持久化，盘上是上一批边界（已配对）。
 *  - 唯一会把**未配对** tool_use 落盘的路径：AskHost 类阻塞调用阻塞期的显式落盘
 *    （`AgentSessionExecution` AskHost 持久化腿）与进程在批边界持久化前后瞬间死亡。
 *    ⇒ 盘上「末轮悬挂工具调用」⇔「进程死时该回合确实在飞」。
 *  - **不误伤手动中断**：用户手动 Interrupt 的取消点永远在批边界持久化之前 ⇒ 盘上
 *    状态是已配对的旧形态 ⇒ 判据天然不命中（无需中断墓碑）。
 *
 * == graceful-restart-resume B3：两类盘上形态（续跑全覆盖）==
 *
 *  1. **悬挂尾部**（上面的在飞判据）——`inFlightPlan`，**每次 boot** 都扫（既有口径）。
 *  2. **干净工具边界尾部**（`ResumeHandoff.atCleanToolBoundaryTail`）——末条 = 已配对的
 *     `user(tool_results)`、下一轮模型调用尚未派发：这正是 B2 park 让出在盘上的形态。
 *     该形态**只在热重启后继 boot**（`SuccessorContext.get.isDefined`）扫——普通冷启动
 *     里用户手动 Interrupt 也可能停在批边界，不得把用户停掉的会话自动续回去。
 *
 * 覆盖形态：root 与 **ask**（`ask-<8hex>`，不进 `_index.json`——单列 `AskSessions.all` 绑定表扫）。
 * temp 会话不参与本腿。**bot 会话（`sessionKind="bot"`）不自动续跑（留人工）**：作者裁定
 * （design §13-5）「bot 会话续跑必须带出站去重（按 outbox 幂等键），无去重则退化为留人工
 * （宁可少续，不可重发消息）」；core 现无 bot 出站 outbox / 幂等键 ⇒ bot 会话两类形态
 * （悬挂尾部、干净边界尾）都不进自动续跑集，只计入「留人工 N 个 bot 会话」读数
 * （[[lastBootCounts]] / [[resumeAllDetailed]]，重启通报的消费口）；有未配对工具调用的
 * 照常走 [[settleUnresumable]] 如实收尾。
 *
 * 每次续跑：写断点台账（[[RevivalCheckpoint.bump]]；B3 起从 delegate 独享扩到本腿）、随注入
 * 交付**一行重启事实**（`ResumeHandoff.restartNoteLine`：原因 + 时刻，恰好一行）与**断点读数**
 * （`RevivalCheckpoint.factsLine`）。交接单无回放块且无注记时走 `ResumeFromBoundary`（零注入）；
 * 有注记时走 `userInput`（text = 那两行，不追加任何用户指令）。
 *
 * 资格闸与 delegate 腿同款：`recoverableAskHostOnly`（未知工具结局 ⇒ 不续，留人工）、年龄预算、
 * 单 boot 上限、kill-switch、手动闸联动。
 */
object RootSessionRevival:

  private val logger = NebflowLogger.forName("nebflow.agent.root-resume")

  /**
   * 本 boot 的续跑读数（**纯内存**观测口，不落盘——通报/验收的同源计数）。
   *  - `resumed`：自动续跑的会话数（root / ask）；
   *  - `truncatedToolCalls`：重启瞬间被截断、boot 已如实收尾/注记的工具调用数（B4 起填）；
   *  - `manualBotSessions`：无出站去重层而留人工的 bot 会话数（作者裁定：宁可少续，不可重发）。
   */
  final case class BootCounts(
    resumed: Int = 0,
    truncatedToolCalls: Int = 0,
    manualBotSessions: Int = 0
  )

  private val bootCountsRef = new java.util.concurrent.atomic.AtomicReference[BootCounts](BootCounts())

  /** 最近一次 [[resumeAll]] 的读数（boot 装配点在续跑腿之后读；测试可直读）。 */
  def lastBootCounts: BootCounts = bootCountsRef.get

  /** 续跑腿的完整读数：续跑集 + 留人工的 bot 会话集（`resumeAll` 只回前者，保持既有签名）。 */
  final case class ResumeOutcome(
    resumed: List[String],
    manualBotSessions: List[String]
  )

  /** bot 会话 = 出站有外部副作用（发消息）且 core 无 outbox 幂等键 ⇒ 不自动续跑。 */
  def isBotSessionKind(kind: Option[String]): Boolean =
    kind.exists(_.trim.equalsIgnoreCase("bot"))

  /** 扫描池条目（判据 / 收尾 / 留人工计数共用）。 */
  private final case class PoolItem(
    sid: String,
    transcript: List[Message],
    at: Long,
    sessionKind: Option[String]
  )

  /** 注入面（GatewayMain 装配点传入；ensureRootAgent = WebSocketRoutes 的唯一 root spawn 点）。 */
  final case class Deps(
    sessionStore: SessionStore,
    /** 起活体（幂等单飞；返回的 ref 接收续跑注入）。 */
    ensureRootAgent: String => IO[ActorRef[AgentCommand]],
    /**
     * 父会话悬挂调用分流表（`parentSessionId -> toolCallIds`；graceful-restart-resume B3/B4
     * 阻塞型 Subagent 复活）：命中的 `tool_use` 对应子会话已被本 boot 复活 ⇒ 父会话该调用
     * **保持等待**（不配 recovered-after-crash 收尾）。缺省空 = 既有全量收尾语义。
     */
    waitingSubagentCalls: Map[String, Set[String]] = Map.empty,
    /**
     * B4 缺口③：上一实例 park 窗口的 parked 名单（跨进程经既有 `shutdown-marker.json`）。
     * `None` = 旧行为（不注入截断行——既有定向 spec 的缺省）；`Some(set)` = 干净边界尾
     * 续跑时**不在名单内**的会话必带一行截断事实并计入 `truncatedToolCalls`。
     */
    parkedSessions: Option[Set[String]] = None,
    /**
     * B4 裁定①：上一实例被重启截断的后台任务快照（`bg-tasks-inflight.json` 只读窥视）。
     * 命中本会话（sessionId 或 rootSessionId）的条目 ⇒ 续跑注入带一行「该任务因重启终止」
     * 终态告知。缺省空 = 既有行为零变。
     */
    terminatedBgTasks: List[RestartNotice.BgTaskSnapshotEntry] = Nil
  )

  /**
   * **在飞判读**（纯函数；spec 直驱）。Some(plan) = 在飞（末轮悬挂工具调用，走无感
   * 注入）；None = 不在飞（零触碰）。判据本体 = [[ResumeHandoff.inFlightPlan]] **单点**
   * （graceful-restart-resume B2 起再挂一个消费面：park 窗口的落盘确认），本件只做
   * boot 腿的薄委托——禁写第二份悬挂判定。中段悬挂（`repairedMidHistory > 0`）不算
   * 在飞——那是旧格式会话已被文本续过的形态，本腿不重演注入。
   */
  def inFlightPlan(transcript: List[Message]): Option[ResumeHandoff.Plan] =
    ResumeHandoff.inFlightPlan(transcript, ResumeHandoff.Cause.EngineRestart)

  /** 单会话判读 + 资格闸 + 断点台账 + 交接单（两类形态共一处；禁另写第二份）。 */
  private def planFor(
    deps: Deps,
    sid: String,
    transcript: List[Message],
    nowMs: Long,
    allowBoundary: Boolean
  ): IO[Option[ResumeHandoff.Plan]] =
    val dangling = ResumeHandoff.inFlightPlan(transcript, ResumeHandoff.Cause.EngineRestart).isDefined
    val boundary = !dangling && allowBoundary && ResumeHandoff.atCleanToolBoundaryTail(transcript)
    if !dangling && !boundary then IO.pure(None)
    else
      // 与 delegate 腿同款资格闸：未知工具结局（AskHost 等待者不在/不可恢复）⇒ 不自动续
      // （留人工审），RECOVERY_UNVERIFIED 同语义。
      ResumeHandoff.recoverableAskHostOnly(sid, transcript).flatMap {
        case false =>
          logger
            .warn(
              s"[root-resume] $sid has an unresolved tool outcome (RECOVERY_UNVERIFIED) — not auto-resumed; review manually"
            )
            .as(None)
        case true =>
          val note = ResumeHandoff.restartNoteLine(ResumeHandoff.Cause.EngineRestart, nowMs)
          // B4 缺口③：干净边界尾 ∧ 不在上一实例 parked 名单内 ⇒ 不静默当 parked——续跑
          // 必带一行截断事实（并计入 truncatedToolCalls）。名单缺失（None）保持旧行为。
          val truncationNote =
            if boundary && deps.parkedSessions.exists(ps => !ps.contains(sid)) then
              Some(ResumeHandoff.TruncatedToolCallNoteText)
            else None
          // B4 裁定①：本会话名下在上一实例运行、被重启截断的后台任务 ⇒ 终态告知。
          val bgNotes = deps.terminatedBgTasks
            .filter(e => e.sessionId == sid || e.rootSessionId == sid)
            .map(e => ResumeHandoff.bgTerminatedByRestartLine(e.jobId, e.description, e.kind, e.deviceName))
          RevivalCheckpoint.bump(sid, transcript, nowMs).flatMap { ck =>
            val ckNote = ck.map(f => RevivalCheckpoint.factsLine(f, sid))
            val built =
              if boundary then
                ResumeHandoff.boundaryResumePlan(
                  transcript,
                  ResumeHandoff.Cause.EngineRestart,
                  Some(note),
                  ckNote,
                  truncationNote,
                  bgNotes
                )
              else
                ResumeHandoff.inFlightPlan(
                  transcript,
                  ResumeHandoff.Cause.EngineRestart,
                  Some(note),
                  ckNote,
                  extraNotes = bgNotes
                )
            IO.pure(built)
          }
      }

  /**
   * ask 会话（canvas file-QA / gitviz，`ask-<8hex>`）不在 `_index.json` 里（与 delegate 同款
   * 口径）：扫 ask 绑定表（`AskGatewayServices.instance.registry.all`）逐条读转录，判据与
   * 资格闸都和 root 腿同一单点。待答卡片的重激活走既有 `AskHostLedger.recover` /
   * `resolveAskHost` 面，本腿不另造。
   */
  private def askHits(
    deps: Deps,
    nowMs: Long,
    includeBoundaryTail: Boolean
  ): IO[List[(String, ResumeHandoff.Plan, Long)]] =
    val bindingsIO = nebflow.core.ask.AskGatewayServices.instance match
      case Some(svc) => svc.registry.all
      case None => IO.pure(Nil)
    bindingsIO.flatMap { bindings =>
      bindings
        .traverse { b =>
          deps.sessionStore
            .loadMessagesForSession(b.id)
            .flatMap(ts => planFor(deps, b.id, ts, nowMs, includeBoundaryTail).map(_.map(p => (b.id, p, b.createdAt))))
        }
        .map(_.flatten)
    }

  /**
   * 扫描池（判据与收尾共用一处）：索引里的 Nebula root 会话（含 bot：其 meta
   * `agentName = Nebula`；temp 排除；年龄预算外的不读）+ ask 绑定表。返回 PoolItem
   * （bot 会话仍在池内——收尾与「留人工」计数要看它，只是不进自动续跑集）。
   */
  private def pool(deps: Deps, nowMs: Long): IO[List[PoolItem]] =
    val indexed = deps.sessionStore.listSessionsByAgent(RootAgentIdentity.Name).flatMap { sessions =>
      val fresh = sessions
        .filter(meta => nowMs - meta.updatedAt <= Defaults.RootResumeMaxAgeMs)
        .filterNot(meta => meta.sessionKind.exists(_.trim.equalsIgnoreCase("temp")))
        .take(Defaults.RootResumeBootCap * 4) // 读盘上限（先按新到旧粗截，资格闸后再收口）
      fresh
        .traverse { meta =>
          deps.sessionStore
            .loadMessagesForSession(meta.id)
            .map(ts => PoolItem(meta.id, ts, meta.updatedAt, meta.sessionKind))
        }
    }
    val ask = nebflow.core.ask.AskGatewayServices.instance match
      case Some(svc) =>
        svc.registry.all.flatMap { bindings =>
          bindings.traverse(b =>
            deps.sessionStore.loadMessagesForSession(b.id).map(ts => PoolItem(b.id, ts, b.createdAt, None))
          )
        }
      case None => IO.pure(Nil)
    for
      a <- indexed
      b <- ask
    yield a ++ b

  /** 池内「本来会被自动续跑」的 bot 会话（悬挂尾部；后继 boot 另含干净边界尾）⇒ 留人工。 */
  private def manualBotHits(deps: Deps, nowMs: Long, includeBoundaryTail: Boolean): IO[List[String]] =
    pool(deps, nowMs).map { items =>
      items.collect {
        case PoolItem(sid, ts, _, kind)
            if isBotSessionKind(kind) &&
              (ResumeHandoff.hasUnresolvedToolCalls(ts) ||
                (includeBoundaryTail && ResumeHandoff.atCleanToolBoundaryTail(ts))) =>
          sid
      }
    }

  /**
   * 扫描：扫描池 → 命中在飞判据（或 `includeBoundaryTail` 时的干净边界尾部）+ 资格闸
   * （AskHost 可恢复性、年龄预算、单 boot 上限）。返回 (sessionId, plan) 列表（新者优先，
   * 超上限截断）。bot 会话不在此集（留人工，见 [[manualBotHits]]）。
   *
   * 每条命中的 plan 都带着本次续跑的**一行重启事实**（`nowMs` 时刻）与**断点台账读数**
   * （写件在 plan 生成前完成；fail-soft）。
   */
  def candidates(
    deps: Deps,
    nowMs: Long,
    includeBoundaryTail: Boolean = false
  ): IO[List[(String, ResumeHandoff.Plan)]] =
    pool(deps, nowMs).flatMap { items =>
      items
        .filterNot(it => isBotSessionKind(it.sessionKind))
        .traverse { it =>
          planFor(deps, it.sid, it.transcript, nowMs, includeBoundaryTail).map(_.map(p => (it.sid, p, it.at)))
        }
        .map(_.flatten)
        .map(
          _.sortBy { case (_, _, at) => -at }
            .take(Defaults.RootResumeBootCap)
            .map { case (sid, plan, _) => (sid, plan) }
        )
    }

  /**
   * **unparked / 未知工具结局会话的 `recovered-after-crash` 收尾腿**（graceful-restart-resume
   * B3；设计 §4 B 分支「窗口到期未到边界 → boot 后按 recovered-after-crash 收尾」）：
   *
   * 盘上有未配对 `tool_use` ∧ **不在本 boot 的自动续跑集**（资格闸拒绝：非 AskHost 悬挂、
   * 混合批、或超出预算/上限）的会话 ⇒ 复用 `SubagentCrashRecovery.terminateDanglingToolCalls`
   * 把每条悬挂调用配成 `recovered-after-crash` 错误 `tool_result` 并落盘（**如实收尾**，
   * 不伪造成功），会话留待用户下一条消息继续。幂等：修过一遍后未配对数为 0，下一 boot 跳过。
   *
   * 这是「boot 后全会话未配对 tool_use 数 == 0」这条验收仪表的收口点（续跑腿只负责
   * *已续跑* 的那部分配对）。
   */
  private def settleUnresumable(deps: Deps, nowMs: Long, resumed: Set[String]): IO[(List[String], Int)] =
    pool(deps, nowMs).flatMap { items =>
      items
        .filterNot(it => resumed.contains(it.sid))
        .traverseFilter { it =>
          val (sid, ts) = (it.sid, it.transcript)
          if !ResumeHandoff.hasUnresolvedToolCalls(ts) then IO.pure(None)
          else
            // 子会话已复活的阻塞型 Subagent 调用保持等待，不按 recovered-after-crash 判死
            val waiting = deps.waitingSubagentCalls.getOrElse(sid, Set.empty)
            val (repaired, terminated) = SubagentCrashRecovery.terminateDanglingToolCalls(ts, keepWaiting = waiting)
            if terminated.isEmpty then IO.pure(None)
            else
              deps.sessionStore
                .saveMessagesForSession(sid, repaired)
                .as(Some((sid, terminated.size)))
                .handleErrorWith(e =>
                  logger.warn(s"[root-resume] crash-settle write failed for $sid: ${e.getMessage}").as(None)
                )
        }
        .flatMap { settled =>
          val ids = settled.map(_._1)
          val calls = settled.map(_._2).sum
          if ids.isEmpty then IO.pure((Nil, 0))
          else
            // 立刻刷盘：收尾结果必须早于本 boot 的「重启通报」等读盘腿可见（否则它读到旧
            // 悬挂尾部 → 走 doSpawnRootAgent 的回退把悬挂消息整条丢掉，收尾白做）。
            deps.sessionStore.flushPendingMessages
              .handleErrorWith(e => logger.warn(s"[root-resume] crash-settle flush failed: ${e.getMessage}")) *>
              logger
                .info(
                  s"[root-resume] ${ids.size} session(s) settled with recovered-after-crash tool_result(s) " +
                    s"($calls truncated tool call(s); not auto-resumed; left for manual continue): ${ids.mkString(", ")}"
                )
                .as((ids, calls))
        }
    }

  /**
   * boot 续跑主腿（GatewayMain 装配点调用；幂等性由调用方 once-guard 保证）。返回
   * 已续跑的会话 id 列表（boot 汇总行/验收读数）。fail-soft：单会话注入失败只 WARN，
   * 不拖垮其余（delegate `reviveAll` 同款纪律）。
   *
   * @param includeBoundaryTail 热重启后继 boot 传 true（扫「干净工具边界尾部」= B2 park
   *                            让出形态）；普通冷启动保持 false（只扫悬挂尾部）。
   */
  def resumeAll(deps: Deps, includeBoundaryTail: Boolean = false): IO[List[String]] =
    resumeAllDetailed(deps, includeBoundaryTail).map(_.resumed)

  /**
   * [[resumeAll]] 的完整读数版：续跑集 + 留人工的 bot 会话集（同时把读数写入
   * [[lastBootCounts]] 供重启通报消费）。
   */
  def resumeAllDetailed(deps: Deps, includeBoundaryTail: Boolean = false): IO[ResumeOutcome] =
    if !Defaults.RootResumeEnabled then
      bootCountsRef.set(BootCounts())
      IO.pure(ResumeOutcome(Nil, Nil))
    else if Defaults.RestartRecoveryManual then
      bootCountsRef.set(BootCounts())
      logger
        .info(
          "[root-resume] manual recovery gate is on (nebflow.startup.recovery.manual=true) — root sessions are NOT auto-resumed; the user's next message resumes them"
        )
        .as(ResumeOutcome(Nil, Nil))
    else
      val nowMs = System.currentTimeMillis()
      for
        manualBots <- manualBotHits(deps, nowMs, includeBoundaryTail)
        _ <-
          if manualBots.isEmpty then IO.unit
          else
            logger.info(
              s"[root-resume] ${manualBots.size} bot session(s) left for manual resume (no bot outbound outbox/idempotency key — " +
                s"author ruling: prefer fewer resumes over duplicate outbound messages): ${manualBots.mkString(", ")}"
            )
        found <- candidates(deps, nowMs = nowMs, includeBoundaryTail = includeBoundaryTail)
        foundIds = found.map(_._1).toSet
        // B4 缺口③：不在 parked 名单内、带截断事实续跑的干净边界尾会话数（每次截断计 1）。
        truncatedFromBoundary = found.count { case (_, p) => p.truncationNote.isDefined }
        // ① 收尾先于续跑派发：未命中的悬挂尾部（unparked / 未知工具结局）按 recovered-after-crash
        //    如实收尾并立即刷盘——早于任何后续读盘腿（重启通报 / 会话 spawn 的回退）。
        settled1 <- settleUnresumable(deps, nowMs, foundIds).attempt.flatMap {
          case Right((_, calls)) => IO.pure(calls)
          case Left(e) =>
            logger.warn(s"[root-resume] crash-settle leg failed (non-blocking): ${e.getMessage}").as(0)
        }
        // ② 续跑派发
        resumed <-
          (if found.isEmpty then IO.pure(Nil: List[String])
           else
             logger
               .info(
                 s"[root-resume] ${found.size} interrupted root session(s) detected: ${found.map(_._1).mkString(", ")} — resuming from the disk breakpoint (ResumeHandoff payload)"
               )
               *> found
                 .traverse { case (sid, plan) =>
                   deps
                     .ensureRootAgent(sid)
                     .flatMap { ref =>
                       // logPlan 是纯 Unit（fail-soft 审计行）——IO 化后串接
                       IO(ResumeHandoff.logPlan(sid, plan, ResumeHandoff.Cause.EngineRestart)) *>
                         (ref ! ResumeHandoff.dispatchCommand(plan)).as(Option(sid))
                     }
                     .handleErrorWith(e =>
                       logger
                         .warn(
                           s"[root-resume] resume failed for $sid (session left for manual continue): ${e.getMessage}"
                         )
                         .as(None)
                     )
                 }
                 .map(_.flatten)
          )
        settled2 <-
          // 派发失败的会话同样进收尾腿（悬挂尾部仍须配对成 recovered-after-crash）
          if (foundIds -- resumed.toSet).isEmpty then IO.pure(0)
          else
            settleUnresumable(deps, nowMs, resumed.toSet).attempt.flatMap {
              case Right((_, calls)) => IO.pure(calls)
              case Left(e) =>
                logger.warn(s"[root-resume] crash-settle leg failed (non-blocking): ${e.getMessage}").as(0)
            }
        _ = bootCountsRef.set(
          BootCounts(
            resumed = resumed.size,
            truncatedToolCalls = settled1 + settled2 + truncatedFromBoundary,
            manualBotSessions = manualBots.size
          )
        )
      yield ResumeOutcome(resumed, manualBots)

  /** 汇总一行（boot 日志；机械可核）。 */
  def summary(resumed: List[String]): String =
    if resumed.isEmpty then "root resume: no interrupted root session"
    else s"root resume: ${resumed.size} session(s) auto-continued (${resumed.mkString(",")})"
end RootSessionRevival
