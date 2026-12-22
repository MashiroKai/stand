package nebflow.agent

import cats.effect.IO
import scala.concurrent.duration.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.actor.{InteractionHubCommand, InteractionKind, InteractionReply, InteractionRequest}
import nebflow.core.processor.{KillGate, KillGateJudge}
import nebflow.shared.NebflowLogger
import nebflow.shared.killgate.KillPermit

/**
 * KillGateCardFace —— 强杀门禁的**转人工卡**（kill-gate P2，design §7/§8；验收意见 C2）。
 *
 * 任务：判官说 `escalate_human` / 判官不可用 / 越级无处降时，出一张**答得了的**卡，卡面走
 * **标准权限卡通道**写全事实（见 `payloadOf`：横幅 + 事实正文 + 问句 + 来源角标），并把人
 * 的点击变成 `(cardId, clickedBy)` 交给门禁去签 human 票执行。
 *
 * == 为什么卡走 InteractionHub 而不是自己发帧 ==
 * 卡的生命周期（挂起 / 重连重放 / 答复路由 / 已答台账）已经是 hub 的职责；本对象只负责
 * **卡面内容**与「人点了之后做什么」。走 `InteractionKind.Permission` 的 reply 面
 * （`PermissionReply(Deferred[IO, Boolean])`）：`true` = 动手（按阶梯第一级），`false` = 继续等。
 * 卡号 = `InteractionRequest.requestId`，hub 落 `Answered` 时记进 `KillCardLedger`——门禁的
 * 「带 cardId 的 human 票必须确为已答卡」因此有真值可查（C2 第 3 条）。
 *
 * == 等卡期间 ==
 * **零动作**：没人点就一直等（等卡不是权限等待，不套 10 分钟 deny 定时器；design §8.2.1）。
 * 本卡**不**冻结会话、**不**暂停子代理（那是 O-12 的 P2 后半，`KillGateWait` 负责）。
 */
final class KillGateCardFace(hub: () => Option[nebflow.actor.ActorRef[InteractionHubCommand]])
    extends KillGate.CardFace:

  private val logger = NebflowLogger.forName("stand.killgate.card")

  def escalate(
    suspect: KillGate.Suspect,
    ladder: List[KillPermit.Action],
    reason: String,
    onApprove: (String, String) => IO[Unit]
  ): IO[String] =
    escalateWithCause(suspect, ladder, reason, onApprove, KillGate.EscalationCause.JudgeEscalate(reason))

  override def escalateWithCause(
    suspect: KillGate.Suspect,
    ladder: List[KillPermit.Action],
    reason: String,
    onApprove: (String, String) => IO[Unit],
    cause: KillGate.EscalationCause
  ): IO[String] =
    hub() match
      case None =>
        logger
          .error(
            s"kill-gate-card-missing suspect=${suspect.suspectId} root=${rootOf(suspect)} " +
              s"cause=${cause.kind} — hub not assembled: ${reason.take(120)}"
          )
          .as("")
      case Some(ref) =>
        for
          requestId <- IO(java.util.UUID.randomUUID().toString)
          deferred <- cats.effect.Deferred[IO, Boolean]
          ack <- cats.effect.Deferred[IO, Boolean]
          _ <- ref ! InteractionHubCommand.RequestAck(
            InteractionRequest(
              requestId = requestId,
              kind = InteractionKind.Permission,
              payload = payloadOf(suspect, ladder, reason, requestId, cause),
              reply = InteractionReply.PermissionReply(deferred),
              rootSessionId = rootOf(suspect),
              sourceAgent = "kill-gate",
              sourceSession = suspect.sessionId
            ),
            ack
          )
          // R4（作者 2026-12-19 裁定 B）：等 hub 的渲染回执（有界 3s；超时按「没挂出来」
          // 处理并落显式失败日志——escalate 之后要么有卡，要么有显式失败日志，绝不静默）。
          accepted <- ack.get
            .timeoutTo(3.seconds, IO.pure(false))
            .handleErrorWith(_ => IO.pure(false))
          out <-
            if !accepted then
              (ref ! InteractionHubCommand.CloseRequest(requestId)) *>
                logger
                  .error(
                    s"kill-gate-card-missing requestId=$requestId suspect=${suspect.suspectId} " +
                      s"root=${rootOf(suspect)} cause=${cause.kind} — hub could not render the card " +
                      "(no reachable root wsSend or render failed); slot closed"
                  )
                  .as("")
            else
              logger
                .info(
                  s"kill-gate-card-raised requestId=$requestId suspect=${suspect.suspectId} " +
                    s"root=${rootOf(suspect)} cause=${cause.kind}"
                ) *>
                // 等卡 = **独立等待类型**（design §8.2.1 / 审稿 A）：缺省无界（永不超时、永不自动放行），
                // 只有显式开关 `supervision.killGate.waitTimeoutMs > 0` 才设截止，且到期只提醒一次、
                // 继续等。**绝不套**权限等待的 600s deny 定时器。
                AgentCore
                  .awaitKillGateDecision(
                    deferred,
                    AgentCore.killGateWaitDeadline,
                    remind = logger.info(
                      s"kill-gate-wait-tick cardId=$requestId suspect=${suspect.suspectId} " +
                        s"waited=${AgentCore.killGateWaitTimeoutMs}ms — still waiting (reminder only, never auto-release)"
                    )
                  )
                  .flatMap {
                    case AgentCore.KillGateWaitOutcome.Decided(true) =>
                      onApprove(requestId, s"user:kill-gate-card")
                    case AgentCore.KillGateWaitOutcome.Decided(false) =>
                      // 校准集（design §13）：人点了「放行/继续等」= 判官说该杀而人说不该杀 ⇒ **误报样本**，
                      // 这是以后调提示词与阈值最值钱的一类。落盘 fail-soft，不参与任何控制流。
                      IO(
                        nebflow.shared.killgate.KillDecisionLog.record(
                          "release",
                          "cardId" -> requestId,
                          "clickedBy" -> "user:kill-gate-card",
                          "suspectId" -> suspect.suspectId,
                          "kind" -> suspect.kind,
                          "action" -> ladder.headOption.map(_.toString).getOrElse("-"),
                          "judgeReason" -> reason
                        )
                      ) *> logger.info(
                        s"kill-gate card $requestId answered 'keep waiting' — zero action (pause stays)"
                      )
                    case AgentCore.KillGateWaitOutcome.StillWaiting(ms) =>
                      // 提醒已落；继续无界等待（同一次 flatMap 链上再等一轮决策）。
                      logger.info(s"kill-gate-wait-tick cardId=$requestId continued after ${ms}ms") *>
                        AgentCore
                          .awaitKillGateDecision(deferred, None, IO.unit)
                          .flatMap {
                            case AgentCore.KillGateWaitOutcome.Decided(true) =>
                              onApprove(requestId, s"user:kill-gate-card")
                            case _ =>
                              IO(
                                nebflow.shared.killgate.KillDecisionLog.record(
                                  "release",
                                  "cardId" -> requestId,
                                  "clickedBy" -> "user:kill-gate-card",
                                  "suspectId" -> suspect.suspectId,
                                  "kind" -> suspect.kind,
                                  "action" -> ladder.headOption.map(_.toString).getOrElse("-"),
                                  "judgeReason" -> reason
                                )
                              ) *> logger.info(
                                s"kill-gate card $requestId answered 'keep waiting' — zero action (pause stays)"
                              )
                          }
                  }
                  .handleErrorWith(e =>
                    logger.error(s"kill-gate card $requestId approval handler failed: ${e.getClass.getSimpleName}")
                  )
                  .start
                  .as(requestId)
        yield out

  private def rootOf(suspect: KillGate.Suspect): String =
    suspect.evidence("rootSessionId").flatMap(_.asString).filter(_.nonEmpty).getOrElse(suspect.sessionId)

  /**
   * 卡面（#5819 卡面信息量批）：**走标准权限卡通道**。2026-11-19 报障批给工具卡建的三要素
   * 载荷（`PermissionCardDetail`：命令正文 / 为什么危险 / 作用域）+ 档位横幅 + 来源角标，
   * 前端 `renderPermissionPrompt` 已有完整人话渲染面（可折叠正文块、判定理由行、危险横幅）；
   * 改前本卡自带的 `title/blocks/question/options` 键**没有任何消费者**（前端只认标准键）⇒
   * 渲染成一张只有「允许？」+「来自 kill-gate」的裸卡——正是 2026-12-22 作者报障的卡面。
   * 改后统一从标准键下发，design §7.2 的九块内容一块不少地映射进既有面：
   *   ①② 哪个会话/类别 → 正文块「会话：…（kind / suspicion）」+ 来源角标（来自谁）；
   *   ③ 检出读数 → 正文块「检出读数：…」（父会话 / 等卡挂起的子会话单列成行）；
   *   ④⑤ 候选/建议动作 → 正文块「批准后会做什么：…」+ 卡问句「允许 X？」；
   *   ⑥ 没人答会怎样 → 正文块「没人答会怎样：…」；
   *   ⑦ 已经等多久 → 检出读数自带 idleSecs / turnStartedAt；
   *   ⑧ 受保护会话说明 → **删**（改前那句静态兜底文案；等卡期间 bot/temp 照常跑、子会话
   *      挂起的口径由等卡实现与「等卡期间挂起的子会话」行如实承载）；
   *   ⑨ 按钮语义 → 正文块「按钮：允许 = 动手；拒绝 / 其他 = 继续等」；
   *   +「为什么出卡」（B+F 合并要求写清）→ `causeKind`/`causeLabel`（R4Spec 断言）+
   *     正文块同名行。
   * `items`（questions 形态）只服务两处既有读取点：hub 待办镜像的标题摘录
   * （`InteractionHub.firstQuestionExcerpt` 读 `items[0].question`，改前恒 "-"）与渠道卡
   * 的宽容解码（`AskPrompt.viewsFromItemsJson`，缺 items 即跳过）。
   */
  private[agent] def payloadOf(
    suspect: KillGate.Suspect,
    ladder: List[KillPermit.Action],
    reason: String,
    requestId: String,
    cause: KillGate.EscalationCause
  ): Json =
    val root = rootOf(suspect)
    val children = suspect.evidence("children").flatMap(_.asString).getOrElse("")
    // 读数行：rootSessionId（单列「父会话」行）与 children（单列「等卡期间挂起的子会话」行）
    // 不重复出现；字符串值剥 JSON 引号（原样 noSpaces 会印成 idleSecs="612"，纯噪音）。
    def reading(k: String, v: Json): String =
      s"$k=${v.asString.map(_.take(120)).getOrElse(v.noSpaces.take(120))}"
    val readings = suspect.evidence.toList
      .filterNot(k => k._1 == "rootSessionId" || k._1 == "children")
      .map(reading.tupled)
      .mkString("; ")
    val action = ladder.headOption.map(actionLabel).getOrElse("（无）")
    val ladderText = ladder.map(actionLabel).mkString(" → ")
    // 「为什么出卡」细节只在有增量时拼上：判官转人工的 detailText 就是判词本身
    // （`JudgeEscalate.detailText == reason`），「判官说」一行已带，不重复印。
    val why =
      if cause.detailText.trim.nonEmpty && cause.detailText != reason then
        s"为什么出卡：${cause.label}：${cause.detailText.take(180)}"
      else s"为什么出卡：${cause.label}"
    val facts = List.newBuilder[String]
    facts += s"会话：${suspect.sessionId}（${suspect.kind} / ${suspect.suspicion}）"
    if root != suspect.sessionId then facts += s"父会话：$root"
    if children.nonEmpty then facts += s"等卡期间挂起的子会话：$children"
    facts += s"检出读数：${if readings.isEmpty then "（无）" else readings}"
    facts += why
    // 「判官说」只在判官真的说了话时出现（ModelFailure/JudgeAbsent 的 reason 是系统注记，
    // 已由「为什么出卡」行如实承载，不伪装成判官发言）。
    if cause.isInstanceOf[KillGate.EscalationCause.JudgeEscalate] && reason.trim.nonEmpty then
      facts += s"判官说：${reason.take(200)}"
    facts += s"批准后会做什么：按建议动作「$action」动手一次（候选阶梯：$ladderText；批准只执行第一级）"
    facts += "没人答会怎样：继续等——不自动放行、不自动动手、不自动换判官 provider"
    facts += "按钮：允许 = 动手；拒绝 / 其他 = 继续等（零动作）"
    val summary =
      s"会话 ${suspect.sessionId}（${suspect.kind}/${suspect.suspicion}）疑似卡死——建议动作「$action」；拒绝 = 继续等，不自动放行"
    Json.obj(
      "requestId" -> requestId.asJson,
      "causeKind" -> cause.kind.asJson,
      "causeLabel" -> cause.label.asJson,
      // 标准权限卡字段：前端 renderPermissionPrompt 的既有人话面（危险横幅 / 事实正文 /
      // 问句 / 来源角标）。`toolName` 取建议动作的人话名 ⇒ 问句即「允许 <动作>？」；
      // dangerLevel 2 = 破坏性动作需人工批准（档位只由横幅承载，作者第 4 轮裁定）。
      "toolName" -> action.asJson,
      "summary" -> summary.asJson,
      "dangerLevel" -> 2.asJson,
      "permDetail" -> Json.obj(
        "tool" -> "kill-gate".asJson,
        "command" -> facts.result().mkString("\n").asJson,
        "reason" -> Json.obj(
          "gate" -> "kill-gate".asJson,
          "ruleId" -> "".asJson,
          "label" -> "会话卡死强杀门禁 · 转人工".asJson,
          "level" -> 2.asJson,
          "levelRuleId" -> "".asJson,
          "levelLabel" -> "会话卡死强杀门禁".asJson,
          "safetyMode" -> "".asJson
        )
      ),
      // 待办镜像/渠道解码的 questions 形态（只读摘录面；不新增渲染语义）。
      "items" -> Json.arr(
        Json.obj(
          "question" -> summary.asJson,
          "options" -> Json.arr(
            Json.obj("label" -> s"允许动手（$action）".asJson),
            Json.obj("label" -> "继续等".asJson)
          )
        )
      )
    )

  /** 动作的人话名（卡面问句/正文/摘要用；与 `KillPermit.Action` 九员一一对应）。 */
  private def actionLabel(a: KillPermit.Action): String = a match
    case KillPermit.Action.CancelInflight => "取消在飞 LLM 调用"
    case KillPermit.Action.TransportAbort => "中断传输层连接"
    case KillPermit.Action.StopChild => "停止子会话"
    case KillPermit.Action.ReclaimProcesses => "回收进程树"
    case KillPermit.Action.SuspendAndResume => "挂起并硬恢复"
    case KillPermit.Action.FreezeSession => "冻结会话"
    case KillPermit.Action.TerminateTurn => "终止本轮"
    case KillPermit.Action.TerminalizeNode => "节点终态化"
    case KillPermit.Action.CancelSession => "取消整个会话"
