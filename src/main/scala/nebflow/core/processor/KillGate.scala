package nebflow.core.processor

import cats.effect.IO
import io.circe.JsonObject
import nebflow.shared.NebflowLogger
import nebflow.shared.killgate.KillPermit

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
  private val logger = NebflowLogger.forName("nebflow.killgate")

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
    case Triggered // 只留下嫌疑记录：没有判官/没有端口 ⇒ 零动作、零通知
    case Allowed // 判官 pass：零动作、零人通知，只落 kill-gate-verdict 行
    case Acted(action: KillPermit.Action, permitId: String)
    case Escalated(cardId: String)

  /**
   * 执行端口（装配面）：**`core` 不 import `agent`**，原语实现由装配层装入
   * （与 `RuleGuardJudge.Face` 同款纪律）。未装配 ⇒ 只能 trigger（fail-safe 零动作）。
   *
   * `perform` 收到的那张 `permit` 已经过 [[execute]] 的校验并被消费（单次使用，
   * 端口实现不得转手给别人、也不得再拿同一张票做第二个动作）。
   */
  trait Port:
    def perform(action: KillPermit.Action, suspectId: String, permit: KillPermit.Permit): IO[Unit]

  /** 严格模式（dev 期直接失败；prod 期记 ERROR 并跳过动作，design §2.2 L-4）。 */
  def StrictMode: Boolean =
    sys.props.getOrElse("nebflow.killgate.strict", "true").trim.equalsIgnoreCase("true")

  /**
   * **唯一入口**：构造证据包 → 问判官 → 校验判词合法性 → 执行**恰好一个**动作 / 转人工 / 放行。
   *
   * P1 形态：判官腿尚未装配（P2 的 `KillGateJudge`），因此一律返回 [[Outcome.Triggered]]
   * 并落一行 `kill-gate-trigger`（可审计「检出了什么、候选阶梯是什么」）。P2 只替换本方法
   * 的判官分支，不动签名、不动调用点。
   */
  def request(suspect: Suspect, ladder: List[KillPermit.Action]): IO[Outcome] =
    val normalized = ladder.distinct
    logger.info(
      s"kill-gate-trigger suspect=${suspect.suspectId} session=${suspect.sessionId} kind=${suspect.kind} " +
        s"suspicion=${suspect.suspicion} ladder=${normalized.map(_.toString).mkString("[", ",", "]")} " +
        "(judge leg not assembled until P2 - zero action)"
    ) *> IO.pure(Outcome.Triggered)

  /** 票据审计行单源（`kill-gate-permit`，端口实现与测试共用）。 */
  private[core] def logPermit(permit: KillPermit.Permit, action: KillPermit.Action, suspectId: String): IO[Unit] =
    logger.info(
      ("kill-gate-permit " + permit.auditFields.map((k, v) => s"$k=$v").mkString(" ")) +
        s" executedAction=$action target=$suspectId"
    )

  /**
   * **执行恰好一个动作**（L-4 运行期断言）。
   *
   * 校验（[[KillPermit.Permit.consume]]）：动作逐字一致、`suspectId` 逐字一致、未过期、
   * 未消费过。任一项不成立：严格模式（缺省）= 抛 `IllegalStateException`；宽松模式 =
   * 记 ERROR 并**跳过动作**（绝不带病动手）。端口未装配 ⇒ WARN + 零动作（fail-safe）。
   */
  def execute(
      permit: KillPermit.Permit,
      action: KillPermit.Action,
      suspectId: String,
      port: Option[Port],
      nowMs: Long = System.currentTimeMillis()
  ): IO[Unit] =
    IO.defer {
      permit.consume(action, suspectId, nowMs) match
        case Left(rejection) =>
          val msg =
            s"kill-gate: permit ${permit.id} rejected ($rejection) for action=$action suspect=$suspectId " +
              s"(issuedAtMs=${permit.issuedAtMs} expiresAtMs=${permit.expiresAtMs} used=${permit.alreadyUsed})"
          if StrictMode then IO.raiseError(new IllegalStateException(msg)) else logger.error(msg)
        case Right(()) =>
          port match
            case Some(p) => logPermit(permit, action, suspectId) *> p.perform(action, suspectId, permit)
            case None =>
              logger.warn(
                s"kill-gate: port not assembled - trigger only, zero action (permit=${permit.id} action=$action " +
                  s"suspect=$suspectId)"
              )
    }
