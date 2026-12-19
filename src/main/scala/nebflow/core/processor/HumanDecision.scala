package nebflow.core.processor

import cats.effect.IO
import nebflow.shared.NebflowLogger

/**
 * **判定腿的「转人工」出口**（kill-gate 变更 P3，tasks.md P3「四处判定腿失败语义统一到
 * 转人工」+「`escalate_human` 真正出卡」+ 作者裁定 O-1「同批改，直接生效」）。
 *
 * == 它解决什么 ==
 * 判定腿（写闸灰区 / Bash 警告灰区 / `LoopJudgeLeg`）今天在同一件
 * 事上有四种互相倒置的失败语义：有的 fail-closed 拒绝、有的静默放行、有的只保留
 * 确定性原判。统一口径是**失败不自己下结论**：把「引擎拿不准」变成一张**人裁决卡**
 * （`InteractionKind.Permission` 面，与工具权限卡同一渲染与作答通道），由人决定要不要
 * 打断这一轮。判定腿本身仍然各自保持自己的动作口径（例如 `LoopJudgeLeg` 不可用时按作者
 * 裁定 ② fail-open 放行）——**卡是通知与裁决入口，不是新的自动动作**。
 *
 * == 分层（与 `KillGate.CardFace` 同款纪律） ==
 * 本对象在 `core`，不认识 `agent`：出卡实现由装配层装入（[[Face]]，生产实现 =
 * `nebflow.agent.HumanDecisionCardFace`）。未装配 ⇒ [[raise]] 只落审计行并返回空卡号
 * （**零动作、零异常**：判定腿自己的失败语义照旧生效，不因为没卡就卡死）。
 *
 * == 去重（不可省） ==
 * 判定腿按拍触发，一个卡死会话会每 30s 命中一次：同段（`gate|sessionId|segment`）只出
 * 一张卡，第二拍起只记 [[AuditType]] 行（`deduped=true`）。段键由调用方给（loop 腿用
 * `turnKey`、ask-bash 腿用命令指纹），**不是时间窗**——换段才允许再出第二张。
 */
object HumanDecision:

  private val logger = NebflowLogger.forName("stand.killgate.decision")

  /** 审计事件名（可按此 grep；与 `kill-gate-*` 同族但不同语义）。 */
  val AuditType: String = "decision-escalation"

  /**
   * 一次转人工请求。
   *
   * @param gate       判定腿名（`AgentInstructionWriteGate` / `BashTool` / `LoopJudgeLeg`）
   * @param sessionId  发起判定的会话
   * @param rootSessionId 卡渲染在哪（权限策略桶与 WS 路由键）
   * @param segment    去重段键（换段 = 允许再出一张卡）
   * @param title      卡标题（人读）
   * @param question   卡问句（人读；一条命令/一次循环的**具体**事实，不是判据）
   * @param detail     补充事实（判据读数、失败原因、引擎本拍已采取的动作）
   * @param kind       卡的动作语义档（[[Kind]]）：`notify` = 告知卡（缺省，答复只留痕）；
   *                   `delegate-life` = 冻结 delegate 的生死裁决卡（「继续」= 唤醒同 id 复活 /
   *                   「放弃」= 取消该 delegate——由装配层的答复消费钩子执行）。
   *                   缺省 `notify` ⇒ 旧调用点逐字节不变；payload 键 `decisionKind` 随帧下发，
   *                   旧前端忽略未知键按通用权限卡渲染（纯加法，旧卡兼容）。
   * @param options    可点的选项（缺省只有一个「继续」）
   * @param taskName   卡面「来自」处显示的任务名（作者 2026-12-14 19:51「改用户口吻」：
   *                   gate 名（`BackoffSupervisor.emptyBurn`）对用户无意义 ⇒ delegate-life
   *                   卡改显任务名；空 = 回落 gate，旧调用点零变化）。只影响卡面显示，
   *                   日志/段键/去重仍用 gate。
   * @param retryCount 卡面白话里的次数（「它连续 N 次没有任何进展」）——前端 locale
   *                   模板插值用；引擎中文原文（question）同源同数。缺省 0。
   */
  final case class Request(
    gate: String,
    sessionId: String,
    rootSessionId: String,
    segment: String,
    title: String,
    question: String,
    detail: String,
    kind: String = Kind.Notify,
    options: List[String] = List("继续（本拍不打断）"),
    taskName: String = "",
    retryCount: Int = 0
  )

  /** 卡的动作语义档（显式类型字段——两类 gate 在卡面上的动作集不同，靠它区分）。 */
  object Kind:
    /** 告知卡（缺省）：判定腿本拍结论已按自己的口径落地，卡只把事实送到人面前；答复仅留痕。 */
    val Notify: String = "notify"

    /** 冻结 delegate 的生死裁决卡：答复被装配层消费——`true` = 唤醒（同 id 复活），`false` = 取消该 delegate。 */
    val DelegateLife: String = "delegate-life"

  /** 出卡端口（装配层装入）。实现**不得**抛错——失败折叠为空卡号。 */
  trait Face:
    def raise(req: Request): IO[String]

  private val face = new java.util.concurrent.atomic.AtomicReference[Option[Face]](None)

  def install(f: Face): Unit = face.set(Some(f))
  def clear(): Unit = face.set(None)
  def installed: Boolean = face.get.isDefined

  /** 已出过卡的段（去重面；进程内台账——卡本身的重放由 `InteractionHub` 负责）。 */
  private val raised = new java.util.concurrent.ConcurrentHashMap[String, String]()

  private[processor] def keyOf(req: Request): String = s"${req.gate}|${req.sessionId}|${req.segment}"

  /**
   * 转人工：同段去重 + 出卡 + 审计行。返回卡号（`""` = 无卡可看 / 本段已出过）。
   *
   * 任何故障都不得让判定腿副作用失败（`handleErrorWith` 折叠为 `""`）。
   */
  def raise(req: Request): IO[String] =
    val key = keyOf(req)
    Option(raised.get(key)) match
      case Some(prior) => audit(req, prior, deduped = true).as(prior)
      case None =>
        face.get match
          case None => audit(req, "", deduped = false).as("")
          case Some(f) =>
            f.raise(req)
              .handleErrorWith(e =>
                logger
                  .warn(
                    s"$AuditType gate=${req.gate} session=${req.sessionId} card leg FAILED: ${e.getClass.getSimpleName}"
                  )
                  .as("")
              )
              .flatMap { cardId =>
                if cardId.nonEmpty then raised.putIfAbsent(key, cardId)
                audit(req, cardId, deduped = false).as(cardId)
              }

  private def audit(req: Request, cardId: String, deduped: Boolean): IO[Unit] =
    logger.info(
      s"$AuditType gate=${req.gate} session=${req.sessionId} root=${req.rootSessionId} " +
        s"segment=${req.segment} cardId=${if cardId.isEmpty then "-" else cardId} deduped=$deduped " +
        s"question=${req.question.take(200)} detail=${req.detail.take(200)}"
    )

  /** 放开本段（人点「再问一次」的入口；下一拍可再出一张卡）。 */
  def forget(gate: String, sessionId: String, segment: String): Unit =
    raised.remove(s"$gate|$sessionId|$segment")

  /** 该段是否已经出过卡（只读；测试与调用方判断「本拍是否首次」用）。 */
  def issuedFor(gate: String, sessionId: String, segment: String): Boolean =
    raised.containsKey(s"$gate|$sessionId|$segment")

  /** 测试 / 会话终局清理。 */
  def clearLedger(): Unit = raised.clear()

end HumanDecision
