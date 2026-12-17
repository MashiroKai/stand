package nebflow.core.processor

import nebflow.actor.{AgentKind, AgentRecord}
import nebflow.shared.killgate.KillPermit

/**
 * **会话结构类别与「结构动作集」**（kill-gate 变更 P3，作者批一裁定 2026-12-12：
 * 「`bot`/`temp` 受保护会话禁 `freeze` / `restart`（看门狗触发）/
 * 机器 `cancel`，越级降级留痕；判定取 `sessionKind`/temp 会话身份，**不取
 * `AgentKind.Root`**」；2026-12-17 D1 归位：原独立 `ask` 形态并入 `temp`——
 * canvas 文档会话（`ask-*` / `ask-gv-*`）是 temp 会话第三类，不再是独立类型）。
 *
 * == 为什么是一个独立单点 ==
 * 「这是不是 bot / temp 会话」与「它允许被哪些结构动作碰」这两件事必须**只有一份
 * 判据**：`AgentKind` 表达的是 agent 的派发类别（Root / Flow / Delegate / External），
 * 而 bot / temp 是**会话形态**（同属 `AgentKind.Root`），因此拿 `AgentKind.Root`
 * 当判据会把这两类会话和真正的树根 Nebula 混为一谈（design §5.2 的红线）。
 * 本对象只做两件事：分类（[[kindOf]]，内部委托既有身份单点）与动作集裁剪
 * （[[permitted]] / [[clamp]]）。**不含任何判死判据**——判死仍是 `TaskStuckWatcher`
 * 与判官的事，本对象只在动作面上收缴更狠的动作。
 *
 * == 身份判据（全部委托既有单点，禁写第二份） ==
 *  - temp 会话：`temp-` 前缀（`BotIdentityResolver.TempSessionAgentName` 同族；注册表
 *    投影上可判，会话元数据侧的 `sessionKind=temp` 判定留在 `agent` 层单点）；
 *    canvas 文档会话：[[nebflow.core.ask.AskSessions.isAskSession]]（`ask-*` 前缀，
 *    temp 第三类，判据取 Kind.Temp）；
 *  - bot 会话：`AgentRecord.ownerBotId` 非空（bot 归属是注册表上的既有事实）。
 *
 * == 动作集（批一裁定的字面形态） ==
 * bot / temp（含 canvas 文档会话）两类会话**禁**：`FreezeSession`（冻结要等的唤醒
 * 它们给不了）、`SuspendAndResume`（硬重启型恢复：它们没有「重启后接着跑」的语义）、
 * `CancelSession`（机器整会话取消）。**允许**：`CancelInflight` / `TransportAbort` /
 * `ReclaimProcesses` / `TerminateTurn` / `StopChild`（软收尾）/ `TerminalizeNode`。
 * 越级动作在 [[clamp]] 里被摘掉并留 `kill-gate-clamp` 审计行（由 `KillGate` 落）。
 */
object SessionStructure:

  /** 会话形态（结构动作集的键）。 */
  enum Kind:
    case Bot, Temp, Root, Flow, Delegate, External, Node

  /** 两类受保护会话（bot / temp，含 canvas 文档会话）。 */
  val ProtectedKinds: Set[Kind] = Set(Kind.Bot, Kind.Temp)

  /** 受保护会话**不得**被碰的结构动作。 */
  val ForbiddenForProtected: Set[KillPermit.Action] = Set(
    KillPermit.Action.FreezeSession,
    KillPermit.Action.SuspendAndResume,
    KillPermit.Action.CancelSession
  )

  /**
   * 注册表投影 → 会话形态（**只读**，不新增判死不等式）。
   *
   * 顺序有意义：canvas 文档会话（temp 第三类）/ temp / bot 先判（它们都是
   * `AgentKind.Root` 的形态变体），再落派发类别。
   */
  def kindOf(rec: AgentRecord): Kind =
    val sid = rec.sessionId
    if nebflow.core.ask.AskSessions.isAskSession(sid) then Kind.Temp
    else if sid.startsWith("temp-") then Kind.Temp
    else if rec.ownerBotId.exists(_.trim.nonEmpty) then Kind.Bot
    else if sid.startsWith(nebflow.core.project.NodeEngine.SessionPrefix) then Kind.Node
    else
      rec.kind match
        case AgentKind.Flow => Kind.Flow
        case AgentKind.Delegate => Kind.Delegate
        case AgentKind.External => Kind.External
        case AgentKind.Root => Kind.Root

  /** 该形态是否允许这个结构动作（`true` = 允许）。 */
  def permitted(kind: Kind, action: KillPermit.Action): Boolean =
    !(ProtectedKinds.contains(kind) && ForbiddenForProtected.contains(action))

  /**
   * 把候选阶梯按会话形态裁剪。
   *
   * @return `(allowed, dropped)` —— 保留的顺序不变；`dropped` 供调用方落
   *         `kill-gate-clamp` 审计行（越级降级留痕，**必须**留，否则「为什么没冻结」
   *         在事件面无法回答）。
   */
  def clamp(
    kind: Kind,
    ladder: List[KillPermit.Action]
  ): (List[KillPermit.Action], List[KillPermit.Action]) =
    ladder.partition(permitted(kind, _))

  /**
   * **禁 freeze 的落地**（P3；批一裁定 + 2026-12-03 事故回归钉的判据面）：受保护形态
   * （bot / temp，含 canvas 文档会话）收到 `Freeze` 结论时降级为 `Warn` 并给出留痕文本；
   * `Terminate` 保留（终止本轮不是冻结——它把控制权交回人/引擎，不会让消息排在门外
   * 几个小时）。
   *
   * @return `(结论, Some(留痕))` = 发生降级；`(原结论, None)` = 原样放行。
   */
  def clampVerdict(
    kind: Kind,
    verdict: LoopGuard.Verdict
  ): (LoopGuard.Verdict, Option[String]) =
    verdict match
      case f: LoopGuard.Verdict.Freeze if !permitted(kind, KillPermit.Action.FreezeSession) =>
        (
          LoopGuard.Verdict.Warn(
            s"${wire(kind)} session — the guard would have FROZEN it, now only a warning " +
              s"(bot/temp sessions are never frozen: their mailbox has nobody to wake them): ${f.msg}"
          ),
          Some(s"${wire(kind)}: freeze → warn (structure action set)")
        )
      case other => (other, None)

  /** 证据包里的 `sessionKind` 字段名（检测器填、门禁读；两处逐字一致）。 */
  val EvidenceField: String = "sessionKind"

  /** `Kind` 的线形（小写词，与 payload / 审计行同形）。 */
  def wire(k: Kind): String = k.toString.toLowerCase

  /** 从证据包字符串还原形态（未知 ⇒ `Root`，即「不额外保护」的保守缺省）。 */
  def fromWire(s: String): Kind =
    Kind.values.find(k => wire(k) == s.trim.toLowerCase).getOrElse(Kind.Root)

end SessionStructure
