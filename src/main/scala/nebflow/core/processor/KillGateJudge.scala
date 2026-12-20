package nebflow.core.processor

import cats.effect.IO
import io.circe.{Json, parser}
import nebflow.shared.killgate.KillPermit

/**
 * KillGateJudge —— 破坏性动作的**判官腿**（kill-gate P2，2026-12-12；design §3.1–§3.4）。
 *
 * 分工：[[KillGate.request]] 负责流程（去重 → 问判官 → 校验判词 → 签发/转人工），本对象负责
 * 「证据包 → 提示词」与「严格单行 JSON → 判词」的纯函数部分，以及判官腿的装配面（[[Face]]）。
 *
 * == 判词契约（design §3.2，写死）==
 * {{{
 * {"decision":"pass|act|escalate_human","action":"<ladder 里的一项>","reason":"<40 字内>"}
 * }}}
 *  - `act` 必须带 `action` 且必须是 `requestedLadder` 中的一项（判官无权创造阶梯外的动作）；
 *    越级 ⇒ 取阶梯中不高于它的最近一项，并记 `judge-overreach` 审计行（[[clampToLadder]]）；
 *  - `pass` 必须给 `reason`（正常等待的可读回执）；
 *  - `undecided` / 坏 JSON / 缺字段 / 空回文 ⇒ **一律转人工**（D3：失败语义统一，绝不默认放行也
 *    绝不默认动手）；
 *  - 只认**第一行**（严格单行 JSON）：模型多话时后面的内容不进解析面。
 *
 * == 单槽（作者裁定 O-13）==
 * 判官只有一个槽（`small-llm`），不设候选链、失败不自动换 provider；失败即转人工出卡，人点
 * 「更换判官 provider 并重问」才换配置重问一次。本对象只回**原文**，失败与超时的处置在
 * [[KillGate.request]]（超时/异常 ⇒ 转人工，零动作）。
 */
object KillGateJudge:

  /** 判词三态（`undecided`/坏回文在解析层归一为 [[Decision.Escalate]]）。 */
  enum Decision:
    case Pass, Act, Escalate

  final case class Verdict(
    decision: Decision,
    action: Option[KillPermit.Action],
    reason: String,
    raw: String,
    /** 判官要了一个阶梯外的动作、被降级到阶梯内（`judge-overreach` 审计行据此落账）。 */
    overreach: Boolean = false,
    /**
     * 该 `Escalate` 是否由**模型输出失败**导致（空回文 / 回文不可解析 / 缺字段 / 未知 decision /
     * act 无可用动作）——作者 2026-12-19 16:02 裁定：模型失败与「判官要求转人工」是两种
     * 原因，卡面必须写清是哪一种（F 项 + B 项合并）。
     */
    modelFailure: Boolean = false
  )

  /**
   * 判官调用缝（装配面）：只回模型原文，异常/超时由 [[KillGate.request]] 归一到「转人工」。
   * 生产实现 = `llm.decision.KillJudgeLeg`（统一内核 `small-llm` 槽）；测试可注入恒 `pass` /
   * 恒 `act` / 恒失败的桩（三个方向各一条负控，否则「接了线但没生效」查不出来）。
   */
  trait Face:

    def verdict(
      suspect: KillGate.Suspect,
      ladder: List[KillPermit.Action],
      timeoutMs: Long
    ): IO[String]

  /** 判官超时（design §3.3：看门狗类 10s；观感上「等判官」不得比「直接杀」更久）。 */
  val WatchdogTimeoutMs: Long = 10_000L

  /**
   * 动作的**损失序**（越小越轻）：判官越级时据此降级到阶梯内「不高于它」的最近一项。
   * 顺序口径来自 design §6：取消在飞 → 中断传输 → 挂起/恢复 → 冻结 → 终止本轮 →
   * 停子会话 → 回收进程 → 节点终态化 → 取消整会话。
   */
  private val lossRank: Map[KillPermit.Action, Int] = List(
    KillPermit.Action.CancelInflight,
    KillPermit.Action.TransportAbort,
    KillPermit.Action.SuspendAndResume,
    KillPermit.Action.FreezeSession,
    KillPermit.Action.TerminateTurn,
    KillPermit.Action.StopChild,
    KillPermit.Action.ReclaimProcesses,
    KillPermit.Action.TerminalizeNode,
    KillPermit.Action.CancelSession
  ).zipWithIndex.toMap

  /** 判官请求的动作越级时，降到阶梯内不高于它的最近一项（`true` = 发生了降级）。 */
  def clampToLadder(
    requested: KillPermit.Action,
    ladder: List[KillPermit.Action]
  ): (KillPermit.Action, Boolean) =
    if ladder.contains(requested) then (requested, false)
    else
      val rank = lossRank.getOrElse(requested, Int.MaxValue)
      val candidates = ladder.filter(a => lossRank.getOrElse(a, Int.MaxValue) <= rank)
      candidates.sortBy(a => lossRank.getOrElse(a, Int.MaxValue)).lastOption match
        case Some(a) => (a, true)
        case None => (ladder.headOption.getOrElse(requested), true)

  /** 证据包 → 模型可见正文（紧凑；只读投影，不新增判死不等式）。 */
  def prompt(suspect: KillGate.Suspect, ladder: List[KillPermit.Action]): String =
    val evidence = suspect.evidence.toList
      .map((k, v) => s"  $k: ${v.noSpaces.take(160)}")
      .mkString("\n")
    s"""You are the kill-gate judge for an agent session. Decide whether the engine should act.
       |
       |session: ${suspect.sessionId}
       |kind: ${suspect.kind}
       |suspicion: ${suspect.suspicion}
       |allowed actions (in increasing loss), pick ONLY one of these: ${ladder.mkString(", ")}
       |evidence:
       |${
        if evidence.isEmpty then "  (none)" else evidence
      }
       |
       |Reply with EXACTLY one line of JSON and nothing else:
       |{"decision":"pass|act|escalate_human","action":"<one allowed action>","reason":"<at most 40 chars>"}
       |pass = this is normal waiting (zero action); act = the action is justified; escalate_human = unsure."""".stripMargin

  /** 动作名 → 封闭枚举成员（判官只准用这九个名字）。 */
  def parseAction(name: String): Option[KillPermit.Action] =
    KillPermit.Action.values.find(_.toString.equalsIgnoreCase(name.trim))

  /** 严格单行 JSON 判词解析（失败一律 `Escalate`，绝不默认放行）。 */
  def parseVerdict(raw: String, ladder: List[KillPermit.Action]): Verdict =
    val firstLine = Option(raw).getOrElse("").linesIterator.toList.headOption.getOrElse("").trim
    def escalate(reason: String, modelFailure: Boolean = true): Verdict =
      Verdict(Decision.Escalate, None, reason, firstLine, modelFailure = modelFailure)
    if firstLine.isEmpty then escalate("empty reply")
    else
      parser.parse(firstLine) match
        case Left(_) => escalate("unparseable reply")
        case Right(json) => fromJson(json, ladder, firstLine)

  private def fromJson(json: Json, ladder: List[KillPermit.Action], raw: String): Verdict =
    val cur = json.hcursor
    val decision = cur.get[String]("decision").toOption.map(_.trim.toLowerCase)
    val reason = cur.get[String]("reason").toOption.map(_.trim).filter(_.nonEmpty)
    val actionRaw = cur.get[String]("action").toOption.map(_.trim).filter(_.nonEmpty)
    decision match
      case Some("pass") =>
        Verdict(Decision.Pass, None, reason.getOrElse("judge pass"), raw)
      case Some("act") =>
        actionRaw.flatMap(parseAction) match
          case None =>
            Verdict(Decision.Escalate, None, reason.getOrElse("act without a usable action"), raw, modelFailure = true)
          case Some(requested) =>
            val (clamped, over) = clampToLadder(requested, ladder)
            Verdict(Decision.Act, Some(clamped), reason.getOrElse("judge act"), raw, overreach = over)
      case Some("escalate_human") | Some("escalate") =>
        Verdict(Decision.Escalate, None, reason.getOrElse("judge asked for a human"), raw)
      case Some("undecided") =>
        // 模型明确说「拿不准」= 判官要求转人工（不是模型调用故障）。
        Verdict(Decision.Escalate, None, reason.getOrElse("judge undecided"), raw, modelFailure = false)
      case Some(other) =>
        Verdict(Decision.Escalate, None, s"unknown decision '$other'", raw, modelFailure = true)
      case None =>
        Verdict(Decision.Escalate, None, "missing decision", raw, modelFailure = true)
