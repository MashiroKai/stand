package nebflow.core.processor

import cats.effect.IO
import io.circe.JsonObject
import nebflow.shared.NebflowLogger
import nebflow.shared.killgate.{JudgeVerdictLedger, KillCardLedger, KillPermit}

/**
 * KillGate —— 破坏性动作的**唯一出口**（kill-gate 变更 P1，2026-12-12；design §2.1/§2.2，
 * 作者裁定 O-2「直接做到编译器级」、O-11）。
 *
 * == 四件套与顺序不可交换 ==
 * 触发（`Suspect`，零副作用）→ 判定（判官，P2）→ 许可证（`KillPermit`，单次/绑定/60s）→
 * 执行（`execute`，**恰好一个**动作）。任何一环缺失，本对象必须回到**零动作**。
 *
 * 本批（P1）交付的是**约束层**，不是判定层：
 *  - [[Suspect]] 的形状（证据包字段由 P2 填，P1 只定形状与嫌疑分类枚举）；
 *  - [[request]] 的入口（判官腿未装配 ⇒ `Outcome.Triggered`，零动作——fail-safe，
 *    这就是 tasks.md P1「未装配 ⇒ 只触发」的落地形态）；
 *  - [[execute]] 的 L-4 运行期断言（票必须是这张票、给这件事、未过期、没用过）与
 *    [[Port]] 装配面（`core` 不 import `agent`，与 `RuleGuardJudge.Face` 同款）。
 *
 * == 编译器级强制在哪（L-1）==
 * 不在本文件，而在**破坏性原语自己的签名**：`AgentCommand.Stop`、`cancelInflightFor`、
 * `transportAbortFor`、`reclaimSession`、`enterFrozen`、`LlmFailed`、`failEnvLostNode`/
 * `failStuckRecovery`、`suspendNode`/`hardResumeNode`、`bridgeCancelled`、`failNode` 的
 * 杀腿都要求一个 [[nebflow.shared.killgate.KillPermit.Permit]] 实参——**不传就编译不过**。
 * 本对象只负责「票怎么来（`request` 判官腿 / `Permit.human` / `Permit.lifecycle`）」与
 * 「票怎么被用掉（`execute` 的校验）」。
 */
object KillGate:
  private val logger = NebflowLogger.forName("stand.killgate")

  /**
   * 嫌疑分类（design §3.1「嫌疑」行的封闭枚举）。
   *
   * 检测器（看门狗 / LoopGuard / 子代理原语 / 节点帽 / 预算器）**只准产出嫌疑**，
   * 不自己做动作决定（D2）。
   */
  enum Suspicion:
    case Stuck // 真卡死
    case FalsePositive // 假阳性（正常等待被误判）
    case EnvLost // 环境失效（cwd/进程没了）
    case Loop // 循环（同参同败 / 精确重复）
    case BudgetExhausted // 预算触顶（重启/重试）
    case LivenessLost // 活性缺失（零心跳且零在飞）

  /**
   * 一次嫌疑（只读投影，**不得反向成为新的判死不等式**——沿用 09-12 方向 A 红线）。
   *
   * @param suspectId      去重键与票据绑定键（签发、校验、审计三处逐字一致）
   * @param sessionId      被怀疑的会话
   * @param kind           会话类别（Root/Bot/Temp/Delegate/Node/Flow/Dispatcher；取
   *                       `AgentRecord` 的身份字段投影）
   * @param suspicion      分类
   * @param requestedLadder 按损失排序的候选动作（判官无权创造阶梯外的动作）
   * @param evidence       design §3.1 的证据包（P1 只定字段容器；P2 由检测器填全）
   */
  final case class Suspect(
    suspectId: String,
    sessionId: String,
    kind: String,
    suspicion: Suspicion,
    requestedLadder: List[KillPermit.Action],
    evidence: JsonObject = JsonObject.empty
  )

  /** `request` 的结果（封闭；`Triggered` 是 fail-safe 的零动作态）。 */
  enum Outcome:
    case Triggered // 只留下嫌疑记录：没有判官 ⇒ 零动作、零通知
    case Allowed // 判官 pass：零动作、零人通知，只落 kill-gate-verdict 行
    case Acted(action: KillPermit.Action, permitId: String) // 门禁自己经端口执行了这一个动作
    case Authorized(action: KillPermit.Action, permit: KillPermit.Permit) // 判官 act：票交给调用方去执行
    case Escalated(cardId: String) // 判官拿不准 / 不可用 / 越级无处降：出卡，零动作；
    // cardId 为空 = 没有挂出人裁决卡——判官模型失败只发判定腿失败卡（2026-12-23 令）或卡面未挂出，交无卡自动出口
    case Deduplicated(key: String, prior: String) // 同段第二拍：不调判官、不再出卡（O-8 去重）

  /**
   * 执行端口（装配面）：**`core` 不 import `agent`**，原语实现由装配层装入
   * （与 `RuleGuardJudge.Face` 同款纪律）。未装配 ⇒ 只能 trigger（fail-safe 零动作）。
   *
   * `perform` 收到的那张 `permit` 已经过 [[execute]] 的校验并被消费（单次使用，
   * 端口实现不得转手给别人、也不得再拿同一张票做第二个动作）。
   */
  trait Port:
    def perform(action: KillPermit.Action, suspectId: String, permit: KillPermit.Permit): IO[Unit]

  /**
   * 判官腿装配面（P2）：`core` 不 import `llm`/`agent`，判官调用由装配层装入（[[KillGateJudge.Face]]）。
   * 未装配 ⇒ [[request]] 一律 `Triggered`（零动作，fail-safe）。
   */
  private val judgeFace = new java.util.concurrent.atomic.AtomicReference[Option[KillGateJudge.Face]](None)

  def setJudge(face: KillGateJudge.Face): Unit = judgeFace.set(Some(face))
  def clearJudge(): Unit = judgeFace.set(None)
  def judgeAssembled: Boolean = judgeFace.get.isDefined

  /**
   * 转人工卡装配面（P2）：出卡是 `agent` 层的事（InteractionHub），`core` 只认一个「出卡并回卡号」
   * 的函数。未装配 ⇒ `Escalated("")`：仍然零动作，只是没卡可看（审计行照落，诚实标注）。
   */
  /**
   * 转人工原因（作者 2026-12-19 16:02 裁定 · B+F 合并）：
   *   - `ModelFailure`   判定腿模型调用失败（空回文 / 超时 / HTTP 错误）——**不出强杀卡**
   *     （作者 2026-12-23 18:43 令）：只发判定腿失败卡（换判官模型提示），零动作交无卡自动出口；
   *   - `JudgeEscalate`  判官明确要求转人工（escalate_human / undecided / 判词要求人定）——强杀转人工卡；
   *   - `JudgeAbsent`    判官腿未装配（会话踢等用户可感知路径，R1）——强杀转人工卡。
   */
  enum EscalationCause:
    case ModelFailure(detail: String, elapsedMs: Long, modelRef: String, failureClass: String)
    case JudgeEscalate(reason: String)
    case JudgeAbsent(detail: String)

    def kind: String = this match
      case _: ModelFailure => "model_failure"
      case _: JudgeEscalate => "judge_escalation"
      case _: JudgeAbsent => "judge_absent"

    def label: String = this match
      case ModelFailure(_, _, _, _) => "模型调用失败"
      case JudgeEscalate(_) => "判官要求转人工"
      case JudgeAbsent(_) => "判官不可用"

    def detailText: String = this match
      case ModelFailure(d, _, model, _) => s"$d（模型 ${if model.nonEmpty then model else "small-llm"}）"
      case JudgeEscalate(r) => r
      case JudgeAbsent(d) => d

  object EscalationCause:
    def kindOf(c: EscalationCause): String = c.kind

  /**
   * 判定腿失败卡的输出口（F 项）：由装配层注入（GatewayMain 注入 wsHub.broadcast），
   * core 不 import agent。未注入 ⇒ 只落记录不出帧（测试/极早期）。
   */
  private val decisionLegFailureSink =
    new java.util.concurrent.atomic.AtomicReference[Option[io.circe.Json => IO[Unit]]](None)

  def setDecisionLegFailureSink(sink: Option[io.circe.Json => IO[Unit]]): Unit =
    decisionLegFailureSink.set(sink)

  trait CardFace:

    /**
     * 出卡。`onApprove(cardId, clickedBy)` 由[[KillGate]] 提供：**人点了「动手」之后**由卡面
     * 调用它（卡面负责把点击变成这两参数），门禁在里面签发 human 票并执行该动作。
     * 卡面**不得**替人决定：没人点就一直不出手（等卡不是超时 deny，design §8）。
     */
    def escalate(
      suspect: Suspect,
      ladder: List[KillPermit.Action],
      reason: String,
      onApprove: (String, String) => IO[Unit]
    ): IO[String]

    /** 带转人工原因的出卡（默认转发 escalate，既有测试卡面零改动）。 */
    def escalateWithCause(
      suspect: Suspect,
      ladder: List[KillPermit.Action],
      reason: String,
      onApprove: (String, String) => IO[Unit],
      cause: EscalationCause
    ): IO[String] = escalate(suspect, ladder, reason, onApprove)

  private val cardFace = new java.util.concurrent.atomic.AtomicReference[Option[CardFace]](None)

  def setCard(face: CardFace): Unit = cardFace.set(Some(face))
  def clearCard(): Unit = cardFace.set(None)

  /** 严格模式（dev 期直接失败；prod 期记 ERROR 并跳过动作，design §2.2 L-4）。 */
  def StrictMode: Boolean =
    sys.props.getOrElse("nebflow.killgate.strict", "true").trim.equalsIgnoreCase("true")

  /**
   * 去重账本（design §3.3，作者裁定 O-8「不设费用闸，去重必须有」）。
   *
   * 段键三选一（写死）：循环类 `suspectId|fp|<指纹>`；在飞调用类
   * `suspectId|tool|<工具名>|<起始时刻>`；空闲类 `suspectId|turn|<轮次起始>`。
   * 同一键第二次命中 ⇒ **不再调判官、不再出第二张卡**（只落 `kill-gate-dedup`）。
   * 去重只按「段」计、不按时间计：一段持续两小时也只问过一次。
   */
  object SegmentLedger:
    final case class Entry(key: String, decision: String, action: Option[KillPermit.Action], hits: Int)

    private val ledger = new java.util.concurrent.ConcurrentHashMap[String, Entry]()

    /**
     * 实际**挂出过**的人裁决卡（key → cardId）。追加记录面（augmenting #5247）：
     * 判官 escalate_human 后的同段第二拍由 [[request]] 去重成 `Deduplicated(key,
     * "escalate_human")`——本表区分「卡真的挂出来过（含人已作答/仍在等）」与「卡面
     * 未装配/返回空 ⇒ 从未有人看到过卡」。后者由 TaskStuckWatcher 的自动出口接管
     * （无裁决卡挂出 ⇒ 自动重启/通知）；前者维持现状（不越过人工裁决）。
     */
    private val cards = new java.util.concurrent.ConcurrentHashMap[String, String]()

    private def field(suspect: Suspect, name: String): String =
      suspect.evidence(name).flatMap(_.asString).getOrElse("")

    def keyOf(suspect: Suspect): String =
      val fp = field(suspect, "loopFingerprint")
      val tool = field(suspect, "toolName")
      val toolStarted = field(suspect, "toolStartedAt")
      val turnStarted = field(suspect, "turnStartedAt")
      if fp.nonEmpty then s"${suspect.suspectId}|fp|$fp"
      else if tool.nonEmpty then s"${suspect.suspectId}|tool|$tool|$toolStarted"
      else s"${suspect.suspectId}|turn|$turnStarted"

    def hit(key: String): Option[Entry] = Option(ledger.get(key))

    def record(key: String, decision: String, action: Option[KillPermit.Action]): Entry =
      ledger.compute(
        key,
        (k, prev) => Entry(k, decision, action, Option(prev).map(_.hits).getOrElse(0) + 1)
      )

    /** 记下某个段键确实挂出过一张人裁决卡（cardId 非空才记）。 */
    def markCard(key: String, cardId: String): Unit =
      if key.nonEmpty && cardId.nonEmpty then cards.put(key, cardId)

    /** 该段键是否挂出过卡（Some(cardId) = 曾挂出/仍在等；None = 从未挂出）。 */
    def cardOf(key: String): Option[String] = Option(cards.get(key))

    def clearKey(key: String): Unit =
      if key.nonEmpty then
        ledger.remove(key)
        cards.remove(key)

    def clear(): Unit =
      ledger.clear()
      cards.clear()

  /**
   * **唯一入口**：构造证据包 → 去重 → 问判官 → 校验判词合法性 → 执行**恰好一个**动作 / 转人工 / 放行。
   *
   * 零动作的三条 fail-safe 路径（任何一条都绝不带病动手）：
   *  - 判官腿未装配 ⇒ [[Outcome.Triggered]]（P1 形态，也是装配前的默认行为）；
   *  - 判官 `pass` ⇒ [[Outcome.Allowed]]（零动作、零人通知，只落审计行）；
   *  - 判官 `escalate` / 不可用 / 判词坏 ⇒ [[Outcome.Escalated]]（出卡，零动作）。
   *
   * 判官**模型失败**（调用异常 / 空回文 / 回文不可解析）不走强杀卡（作者 2026-12-23 18:43 令）：
   * 只发判定腿失败卡（换判官模型提示），零动作、不暂停子会话，`Escalated("")` 交调用方无卡
   * 自动出口——「允许 取消在飞 LLM 调用?」只留给判官真的说话（escalate_human / undecided）
   * 或判官腿缺失（R1）两种人答得了的情形。
   *
   * `act` 的两种执行形态：调用方给了 [[Port]] ⇒ 门禁自己执行（[[Outcome.Acted]]）；没给 ⇒
   * 把票交回调用方（[[Outcome.Authorized]]），由它在**真实执行点**消费（C5）。
   *
   * @param bypassDedup 卡面「再问一次判官」= 人显式绕过去重（不是配额）。
   */
  def request(
    suspect: Suspect,
    ladder: List[KillPermit.Action],
    port: Option[Port] = None,
    bypassDedup: Boolean = false,
    escalateWhenJudgeAbsent: Boolean = false,
    nowMs: Long = System.currentTimeMillis()
  ): IO[Outcome] =
    // ── 结构动作集（批一裁定，P3；D1 归位：canvas 文档会话并入 temp）：bot / temp 两类会话禁 freeze / 硬恢复 / 机器整会话取消。
    //   裁在**门禁入口**（而不是各检测器各写一遍）：检测器只提出嫌疑与候选阶梯，越级动作在这里
    //   被摘掉并留 `kill-gate-clamp` 行（「为什么没冻结」必须在事件面答得出来）。
    val structureKind = SessionStructure.fromWire(
      suspect.evidence(SessionStructure.EvidenceField).flatMap(_.asString).getOrElse("")
    )
    // 结构动作集的灰度开关（design §14）：关掉 = **逐字回到旧世界**（看门狗可对任何会话
    // 冻结/硬恢复/取消），用于回退排障；缺省开（作者裁定 O-11 的结构约束）。
    val (ladderAllowed, ladderDropped) =
      if KillGateSwitches.noAutoRestartForBotTempAsk then SessionStructure.clamp(structureKind, ladder.distinct)
      else (ladder.distinct, Nil)
    val normalized = ladderAllowed
    val clampNote: IO[Unit] =
      if ladderDropped.isEmpty then IO.unit
      else
        logger.info(
          s"kill-gate-clamp suspect=${suspect.suspectId} kind=${SessionStructure.wire(structureKind)} " +
            s"dropped=${ladderDropped.map(_.toString).mkString("[", ",", "]")} " +
            s"kept=${normalized.map(_.toString).mkString("[", ",", "]")} " +
            "(bot/temp: no freeze, no hard restart, no machine cancel)"
        )
    val key = SegmentLedger.keyOf(suspect)
    def dedupHit(entry: SegmentLedger.Entry): IO[Outcome] =
      logger
        .info(
          s"kill-gate-dedup key=$key hits=${entry.hits} prior=${entry.decision} thisRound=no-judge-call"
        )
        .as(Outcome.Deduplicated(key, entry.decision))

    /** 判官腿决定（判官腿未装配 ⇒ `Triggered`/出卡；装配 ⇒ 去重 → 判词 → 恰好一个动作）。 */
    def judgeDecision: IO[Outcome] =
      judgeFace.get match
        case None =>
          if escalateWhenJudgeAbsent then
            // 作者裁定 R1（2026-12-12）：「判官不可用按 O-13 出卡」。会话踢（SessionKick）是
            // **用户可感知**的动作（消息在队列里等着），判官腿没装配就等于「不可用」——不许
            // 静默零动作，转人工卡；卡面也没装配时 `escalate` 自己落审计行并零动作。
            logger
              .info(s"kill-gate-trigger suspect=${suspect.suspectId} (judge leg not assembled - escalate to human)")
              .flatMap(_ =>
                escalate(
                  suspect,
                  normalized,
                  "judge leg not assembled (O-13)",
                  nowMs,
                  port,
                  EscalationCause.JudgeAbsent("judge leg not assembled (O-13)")
                )
              )
          else
            logger
              .info(s"kill-gate-trigger suspect=${suspect.suspectId} (judge leg not assembled - zero action)")
              .as(Outcome.Triggered)
        case Some(face) =>
          (if !bypassDedup then SegmentLedger.hit(key) else None) match
            case Some(entry) => dedupHit(entry)
            case None =>
              val startedAt = System.currentTimeMillis()
              val elapsed = () => math.max(0L, System.currentTimeMillis() - startedAt)
              face.verdict(suspect, normalized, KillGateJudge.WatchdogTimeoutMs).attempt.flatMap {
                case Left(err) =>
                  val info = nebflow.llm.decision.DecisionLegInfo.infoOf(err, elapsed())
                  val cause: EscalationCause.ModelFailure =
                    EscalationCause.ModelFailure(info.summary, info.elapsedMs, info.modelRef, info.failureClass)
                  val why = s"judge unavailable: ${err.getClass.getSimpleName} (${info.summary.take(120)})"
                  SegmentLedger.record(key, "escalate_human", None)
                  emitDecisionLegFailureCard(suspect, key, info, EscalationCause.kindOf(cause)) *>
                    judgeModelFailureNoCard(suspect, cause, why)
                case Right(raw) =>
                  val verdict = KillGateJudge.parseVerdict(raw, normalized)
                  val decisionName = verdict.decision match
                    case KillGateJudge.Decision.Pass => "pass"
                    case KillGateJudge.Decision.Act => "act"
                    case KillGateJudge.Decision.Escalate => "escalate_human"
                  SegmentLedger.record(key, decisionName, verdict.action)
                  val verdictId = s"$key|$decisionName|$nowMs"
                  JudgeVerdictLedger.record(
                    verdictId,
                    suspect.suspectId,
                    verdict.action,
                    decisionName,
                    "small-llm",
                    nowMs
                  )
                  val verdictLine =
                    s"kill-gate-verdict suspect=${suspect.suspectId} verdict=$decisionName " +
                      s"action=${verdict.action.map(_.toString).getOrElse("-")} reason=${verdict.reason.take(120)} " +
                      s"model=small-llm verdictId=$verdictId raw=${verdict.raw.take(200)}"
                  logger.info(verdictLine) *>
                    (verdict.decision match
                      case KillGateJudge.Decision.Pass => IO.pure(Outcome.Allowed)
                      case KillGateJudge.Decision.Escalate =>
                        if verdict.modelFailure then
                          val info = nebflow.llm.decision.DecisionLegInfo.unusableReplyInfo(
                            if verdict.reason == "empty reply" then "空回文（empty reply）" else verdict.reason,
                            elapsed(),
                            "small-llm"
                          )
                          val cause: EscalationCause.ModelFailure = EscalationCause.ModelFailure(
                            info.summary,
                            info.elapsedMs,
                            info.modelRef,
                            info.failureClass
                          )
                          emitDecisionLegFailureCard(suspect, key, info, EscalationCause.kindOf(cause)) *>
                            judgeModelFailureNoCard(
                              suspect,
                              cause,
                              s"unusable judge reply: ${verdict.reason.take(120)}"
                            )
                        else
                          escalate(
                            suspect,
                            normalized,
                            verdict.reason,
                            nowMs,
                            port,
                            EscalationCause.JudgeEscalate(verdict.reason)
                          )
                      case KillGateJudge.Decision.Act =>
                        val action = verdict.action.getOrElse(normalized.head)
                        val overreachNote =
                          if verdict.overreach then
                            logger.info(
                              s"judge-overreach suspect=${suspect.suspectId} requested=${verdict.raw.take(80)} " +
                                s"clampedTo=$action"
                            )
                          else IO.unit
                        val permit = KillPermit.judge(
                          verdictId,
                          suspect.suspectId,
                          action,
                          "small-llm",
                          verdict.reason,
                          nowMs
                        )
                        overreachNote *> (port match
                          case _ if KillGateSwitches.shadow =>
                            // 影子模式（design §14）：判词/台账照落，**不执行**——把 Acted 降级成
                            // Authorized，人可以在日志里对照「如果它动手，会做什么」。
                            logger
                              .info(
                                s"kill-gate-shadow suspect=${suspect.suspectId} would-act=$action " +
                                  s"permit=${permit.id} (shadow: logged, not executed)"
                              )
                              .as(Outcome.Authorized(action, permit))
                          case Some(p) =>
                            execute(permit, action, suspect.suspectId, Some(p), nowMs)
                              .as(Outcome.Acted(action, permit.id))
                          case None => IO.pure(Outcome.Authorized(action, permit))))
              }

    logger.info(
      s"kill-gate-suspect suspect=${suspect.suspectId} session=${suspect.sessionId} kind=${suspect.kind} " +
        s"suspicion=${suspect.suspicion} ladder=${normalized.map(_.toString).mkString("[", ",", "]")} dedupKey=$key"
    ) *> clampNote *>
      (if !KillGateSwitches.enabled then
         // 总闸（design §14）：关 ⇒ 只落嫌疑行、零动作——逐字回到「检测器自己动手」的旧路径。
         // 这一条是**排障回退**，不是灰度分档（作者裁定 O-10：一次全开）。
         logger
           .info(s"kill-gate-disabled suspect=${suspect.suspectId} (kill gate off - detector keeps the wheel)")
           .as(Outcome.Triggered)
       else if normalized.isEmpty then
         // 阶梯被结构动作集清空 ⇒ **零动作**（连判官都不必问：没有可请求的动作）。
         logger
           .info(s"kill-gate-allowed suspect=${suspect.suspectId} (ladder empty after structure clamp - zero action)")
           .as(Outcome.Allowed)
       else judgeDecision)

  /**
   * 判定腿失败卡（F 项）：「同一轮里同一条腿的重复失败合并成一张卡」——按
   * `(rootSessionId, kill_gate)` 聚合（同轮重复失败 occurrences 递增，不刷屏）。
   */
  private def emitDecisionLegFailureCard(
    suspect: Suspect,
    roundKey: String,
    info: nebflow.llm.decision.LegFailureInfo,
    reasonKind: String
  ): IO[Unit] =
    val rootSid = suspect
      .evidence("rootSessionId")
      .flatMap(_.asString)
      .filter(_.nonEmpty)
      .getOrElse(suspect.sessionId)
    // 「一眼看懂」提示（作者 2026-12-23 18:43 令）：卡面第一行就说清「小模型挂了、没强杀、
    // 点哪换」；原始失败摘要缀在后面（事实不丢，前端折叠摘要完整原文进 title）。
    val summary = s"判官小模型调用失败，未强杀任何会话——点「换判官模型」换一个，再点「重试」重新判定。${info.summary}"
    val frame = nebflow.llm.LlmFailureCard.recordDecisionLegFailure(
      sessionId = rootSid,
      leg = nebflow.llm.decision.DecisionLegInfo.LegKillGate,
      legLabel = nebflow.llm.decision.DecisionLegInfo.LegLabelKillGate,
      roundKey = roundKey,
      modelRef = info.modelRef,
      summary = summary,
      failureClass = info.failureClass,
      elapsedMs = info.elapsedMs,
      reasonKind = reasonKind,
      contextKey = roundKey
    )
    decisionLegFailureSink.get() match
      case Some(send) =>
        send(frame).handleErrorWith(e =>
          logger.warn(
            s"kill-gate decision-leg-failure card send failed suspect=${suspect.suspectId}: ${e.getClass.getSimpleName}"
          )
        )
      case None => IO.unit

  /**
   * 判官模型失败 ⇒ **不出强杀卡**（作者 2026-12-23 18:43 令）：小模型挂了时，「允许 取消在飞
   * LLM 调用?」问的是一个没人答得了的问题——会话是否真卡死还没有被任何人判定过。此处零动作：
   * 不暂停子会话、不签票、不等人；「是小模型挂了，点这里换一个」的提示由判定腿失败卡
   * （[[emitDecisionLegFailureCard]]：换判官模型下拉 + 重试）承载。`Escalated("")` 交调用方按
   * 既有无卡出口接管（TaskStuckWatcher #5247：受监督 delegate 预算内自动重启 / 只通知 /
   * 超预算冻结；其余零动作）。
   */
  private def judgeModelFailureNoCard(
    suspect: Suspect,
    cause: EscalationCause.ModelFailure,
    why: String
  ): IO[Outcome] =
    logger
      .warn(
        s"kill-gate-judge-model-failure suspect=${suspect.suspectId} model=${cause.modelRef} " +
          s"failureClass=${cause.failureClass} — judge call failed ($why); NO kill card " +
          "(switch-judge prompt is on the decision-leg card), zero action (no-card auto exit governs the session)"
      )
      .as(Outcome.Escalated(""))

  /** 转人工（卡面装配未装 ⇒ 仍然零动作，审计行如实标注「无卡可看」）。 */
  private def escalate(
    suspect: Suspect,
    ladder: List[KillPermit.Action],
    reason: String,
    nowMs: Long,
    port: Option[Port],
    cause: EscalationCause = EscalationCause.JudgeEscalate("")
  ): IO[Outcome] =
    // 等卡期间要暂停哪些会话：证据包 `children`（逗号分隔的子会话 id）——作者裁定 O-12
    // 「在飞子代理先暂停，人点继续再恢复」。没有该字段 ⇒ 不暂停任何人（零行为变化）。
    val pauseTargets: List[String] =
      suspect
        .evidence("children")
        .flatMap(_.asString)
        .toList
        .flatMap(_.split(',').toList)
        .map(_.trim)
        .filter(_.nonEmpty)
    // 暂停键 = **一嫌疑一卡**（`design §7.1`）：卡号要等卡面返回，而人的点击可能在返回前
    // 就到达（同步卡面 / 极快的人），所以登记面用嫌疑键——这样 pause 与 resume 与
    // 调用顺序无关（顺序反过来也不会留下永挂的暂停）。同一嫌疑的第二张卡本来就被去重。
    val pauseKey = s"kill-gate:${suspect.suspectId}"
    // 人点了「动手」：签一张 human 票（cardId/clickedBy 取真实来源）并执行阶梯第一级。
    // 卡面把点击变成 (cardId, clickedBy) 两个参数；门禁**不替人决定**，没人点就不动。
    val onApprove: (String, String) => IO[Unit] = (cardId, clickedBy) =>
      ladder.headOption match
        case None => IO.unit
        case Some(action) =>
          val permit = KillPermit.human(
            cardId,
            clickedBy,
            suspect.suspectId,
            action,
            System.currentTimeMillis()
          )
          logger
            .info(
              s"kill-gate-card suspect=${suspect.suspectId} cardId=$cardId clickedBy=$clickedBy " +
                s"approved action=$action"
            ) *>
            // 校准集（design §13）：人点了「动手」= 判官这次没白多疑；人点「放行」是误报样本
            // （由卡面在 `Decided(false)` 分支落同一文件）。两边都带判官原话，供以后标定阈值。
            IO(
              nebflow.shared.killgate.KillDecisionLog.record(
                "approve",
                "cardId" -> cardId,
                "clickedBy" -> clickedBy,
                "suspectId" -> suspect.suspectId,
                "kind" -> suspect.kind,
                "action" -> action.toString,
                "judgeReason" -> reason
              )
            ) *>
            execute(permit, action, suspect.suspectId, port) *>
            // 人点了「动手」= 决策已落地：解本卡暂停的会话（O-12「继续」的同一条出口）。
            KillGatePauses
              .resume(pauseKey)
              .flatMap(freed =>
                IO.whenA(freed.nonEmpty)(
                  logger.info(s"kill-gate-resumed key=$pauseKey cardId=$cardId sessions=${freed.mkString(",")}")
                )
              )
    cardFace.get match
      case Some(face) =>
        // 卡面在场 ⇒ **先**暂停（人等卡的这段时间不烧 token），再挂卡。
        //
        // `IO.defer` 是这里的**顺序保证**，不是风格：卡面的 `escalate` 可能同步调用
        // `onApprove`（同步卡面 / 极快的人），若在构造这条链时就把 `escalate` 求值掉，
        // 人的点击会跑到 `pause` 之前（先 resume 后 pause ⇒ 暂停永远解不开）。用 `IO.defer`
        // 把「挂卡」推迟到 `pauseNow` **执行之后**，两种点击时序都收敛到「先暂停、后解除」。
        val pauseNow =
          if pauseTargets.isEmpty then IO.unit
          else
            IO {
              (KillGatePauses.pause(pauseTargets, pauseKey), pauseTargets.mkString(","))
            }.flatMap((added, targets) =>
              IO.whenA(added.nonEmpty)(logger.info(s"kill-gate-paused key=$pauseKey sessions=$targets"))
            )
        pauseNow *>
          IO.defer(face.escalateWithCause(suspect, ladder, reason, onApprove, cause))
            .handleErrorWith(e =>
              logger
                .error(
                  s"kill-gate-card FAILED suspect=${suspect.suspectId} cause=${cause.kind}: " +
                    s"${e.getClass.getSimpleName}"
                )
                .as("")
            )
            .flatMap { cardId =>
              // 卡**没真的挂出来**（`cardId` 空 = 没有卡可看 ⇒ 没人会点「继续」）⇒ 立即解除暂停，
              // 并且**必落一行显式失败日志**（R4：escalate 之后要么有卡，要么有显式失败日志；
              // 哪怕没有暂停任何子会话也要落，绝不静默）。
              val rootSid = suspect
                .evidence("rootSessionId")
                .flatMap(_.asString)
                .filter(_.nonEmpty)
                .getOrElse(suspect.sessionId)
              if cardId.isEmpty then
                KillGatePauses.resume(pauseKey).flatMap { freed =>
                  val freedNote = if freed.isEmpty then "-" else freed.mkString(",")
                  logger
                    .error(
                      s"kill-gate-card-missing suspect=${suspect.suspectId} session=${suspect.sessionId} " +
                        s"root=$rootSid cause=${cause.kind} reason=${reason.take(120)} " +
                        s"pausedFreed=$freedNote — escalate produced NO card (explicit failure line)"
                    )
                    .flatMap(_ =>
                      IO.whenA(freed.nonEmpty)(
                        logger.info(
                          s"kill-gate-resumed key=$pauseKey (no card was created) sessions=${freed.mkString(",")}"
                        )
                      )
                    )
                    .as(Outcome.Escalated(""))
                }
              else
                // #5247：卡真的挂出来了 ⇒ 记下「本段有过人裁决卡」——后续同段去重拍
                // 据此维持「继续等人」，不自动越过人工裁决。
                IO(SegmentLedger.markCard(SegmentLedger.keyOf(suspect), cardId)) *>
                  logger
                    .info(
                      s"kill-gate-card-raised suspect=${suspect.suspectId} cardId=$cardId root=$rootSid " +
                        s"cause=${cause.kind} reason=${reason.take(120)}"
                    )
                    .as(Outcome.Escalated(cardId))
            }
      case None =>
        logger
          .error(
            s"kill-gate-card-missing suspect=${suspect.suspectId} cause=${cause.kind} reason=${reason.take(120)} " +
              "escalate_human (card face not assembled — zero action, no card; explicit failure line)"
          )
          .as(Outcome.Escalated(""))

  /** 票据审计行单源（`kill-gate-permit`，端口实现与测试共用）。 */
  private[core] def logPermit(permit: KillPermit.Permit, action: KillPermit.Action, suspectId: String): IO[Unit] =
    logger.info(
      ("kill-gate-permit " + permit.auditFields.map((k, v) => s"$k=$v").mkString(" ")) +
        s" executedAction=$action target=$suspectId"
    )

  /**
   * **执行处验票**（C5，2026-12-12 验收意见）：每个破坏性原语的**真正执行点**在动手之前调用
   * 本方法，恰好消费一次票并落 `kill-gate-permit` 审计行。一票一动作。
   *
   * 校验（[[KillPermit.Permit.consume]]）：动作逐字一致、`suspectId` 逐字一致、未过期、
   * 未消费过。任一项不成立：严格模式（缺省）= 抛 `IllegalStateException`（动作不发生）；
   * 宽松模式 = 记 ERROR 并**跳过动作**（调用方 `IO.unit` 形态即可，绝不带病动手）。
   *
   * 与 [[execute]] 的分工：`execute` 是「门禁自己派活」的出口（判官授权后由 Port 执行）；
   * 本方法是「调用方已持票、自己去执行」的出口（检测器/人/生命周期腿的现有调用点）。两者
   * 共用同一套校验与审计口径，**同一张票只能被其中一个消费一次**。
   */
  def consume(
    permit: KillPermit.Permit,
    action: KillPermit.Action,
    suspectId: String,
    nowMs: Long = System.currentTimeMillis()
  ): IO[Unit] =
    checkAndConsume(permit, action, suspectId, nowMs).void

  /**
   * `consume` 的布尔形态：`true` = 票已被本执行点消费（动作可以发生）；`false` = 被拒且
   * 处于宽松模式（ERROR 已落，调用方**必须跳过动作**）。严格模式拒绝时直接抛错。
   */
  def checkAndConsume(
    permit: KillPermit.Permit,
    action: KillPermit.Action,
    suspectId: String,
    nowMs: Long = System.currentTimeMillis()
  ): IO[Boolean] =
    IO.defer {
      def reject(rejection: KillPermit.Rejection): IO[Boolean] =
        val msg =
          s"kill-gate: permit ${permit.id} rejected ($rejection) for action=$action suspect=$suspectId " +
            s"(issuedAtMs=${permit.issuedAtMs} expiresAtMs=${permit.expiresAtMs} used=${permit.alreadyUsed})"
        if StrictMode then IO.raiseError(new IllegalStateException(msg)) else logger.error(msg).as(false)

      // C3 第 2 条：judge 票的 `verdictId` 必须存在于判官台账，且 `suspectId`/`action`/判什么
      // 三项对得上，否则拒绝执行（判官台账是唯一真值，票只是它的凭据）。
      val verdictRejected =
        permit.verdictId.filterNot(vid => JudgeVerdictLedger.authorizes(vid, suspectId, action))
      // C2 第 3 条：带 cardId 的 human 票，必须是 InteractionHub 台账里**确为已答**的卡，
      // 否则拒绝执行（严格模式抛错、prod 记 ERROR 并跳过动作）。查台账在消费**之前**：
      // 被拒的票不消耗，人补答后同一张票（若未过期）仍可用。
      val cardRejected = permit.cardId.filterNot(KillCardLedger.isAnswered)
      verdictRejected match
        case Some(_) => reject(KillPermit.Rejection.UnknownVerdict)
        case None =>
          cardRejected match
            case Some(_) => reject(KillPermit.Rejection.UnknownCard)
            case None =>
              permit.consume(action, suspectId, nowMs) match
                case Left(rejection) => reject(rejection)
                case Right(()) => logPermit(permit, action, suspectId).as(true)
    }

  /**
   * **执行恰好一个动作**（L-4 运行期断言）。
   *
   * 校验走 [[consume]]（动作逐字一致、`suspectId` 逐字一致、未过期、未消费过），通过后用
   * 端口执行这一个动作。端口未装配 ⇒ WARN + 零动作（fail-safe）。
   */
  def execute(
    permit: KillPermit.Permit,
    action: KillPermit.Action,
    suspectId: String,
    port: Option[Port],
    nowMs: Long = System.currentTimeMillis()
  ): IO[Unit] =
    checkAndConsume(permit, action, suspectId, nowMs).flatMap {
      case false => IO.unit // 宽松模式：已记 ERROR，动作不发生
      case true =>
        port match
          case Some(p) =>
            // `kill-gate-exec`（design §13 事件词表）：**动作面的结果**必须可取证——成功/失败原因
            // 与被掐轮的引用都在这一行。许可面（谁授权）在 `kill-gate-permit`，两面分开记，
            // 才能回答「有票但动作失败」和「动作成功但票有问题」两种互不相同的故障。
            p.perform(action, suspectId, permit).attempt.flatMap {
              case Right(_) =>
                logger.info(
                  s"kill-gate-exec permitId=${permit.id} source=${permit.source.toString.toLowerCase} " +
                    s"action=$action target=$suspectId result=ok"
                )
              case Left(err) =>
                logger
                  .error(
                    s"kill-gate-exec permitId=${permit.id} source=${permit.source.toString.toLowerCase} " +
                      s"action=$action target=$suspectId result=failed " +
                      s"reason=${err.getClass.getSimpleName}: ${Option(err.getMessage).getOrElse("").take(200)}"
                  )
                  .flatMap(_ => IO.raiseError(err))
            }
          case None =>
            logger.warn(
              s"kill-gate-exec permitId=${permit.id} source=${permit.source.toString.toLowerCase} " +
                s"action=$action target=$suspectId result=no-port (trigger only, zero action)"
            )
    }
