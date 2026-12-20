package nebflow.social

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.bridge.BridgePlugin
import nebflow.core.{BotRecord, BotStore}
import nebflow.neblink.core.SenderBotIdentity
import nebflow.shared.NebflowLogger

/**
 * 群聊 Bot 通道（group-bot 批2，2026-12-14，design §6）：出群回复桥 —— Bot turn
 * 的最终回复经 `FriendService.sendGroupBridgeReply`（**预授权直发**：跳过逐条
 * 确认、限速沿用 `FriendMessagingGuard` 桶数值不动）以 `senderBot` 身份回群。
 *
 * 装配形态与飞书/微信桥同族：单一 `BridgePlugin` 实例注册进 `BridgeManager`，
 * 由 hub listener 的 `dispatchAgentEvent` 喂事件；路由表**不缓存** —— 每次
 * `onAgentEvent` 现读 `BotStore.list`（bots.json 有 mtime 缓存，读价 ≈ 0），
 * 以 `BotRecord.group`（对账真源缓存）为准，出群即自动停路（GBP-SCN-016），
 * 不需要第二份状态。
 *
 * 事件面与飞书桥逐条同律（[[nebflow.social.FeishuBridgePlugin.onAgentEventForTarget]]）：
 *   - `textDelta` 增量缓冲；`done` 轮尾取整段文本**原文直通**（retire-report-block
 *     PR B：`<report>` 块闸已随 `OutputBlock` 删除），空段不发，否则按 4000 字分段
 *     保持段序发出（一次回复一个限速令牌）；
 *   - `interrupted` / `retryStatus` 清缓冲（重试轮会重流文本，残段绝不清屏）。
 *
 * 富产物（Pop 组卡等）**不出群**：群 wire 无卡片语义（纯文本 `body`），设计
 * §6 的回群面只有文本；富产物留在所有者控制台（`不进群的东西`，design §6）。
 */
final class GroupBotReplyBridge(
  botStore: BotStore,
  localDeviceId: Option[String],
  sendReply: (String, String, Option[SenderBotIdentity]) => IO[Either[String, Unit]],
  /**
   * 群聊 Bot 批4 项2（定案 2）：群内问题卡通道（`askUser` 出卡 / `ask_answer` 收答聚合 /
   * 自动送回 / 提前送回 / 中断失效）。缺省 `None` = 旧装配逐字现状（无群卡）。
   */
  askBridge: Option[GroupAskBridge] = None
) extends BridgePlugin:

  private val logger = NebflowLogger.forName("stand.group-bot")

  override def name: String = GroupBotReplyBridge.Name

  /** 无 socket 面：start/stop 零副作用（事件由 hub listener 推送）。 */
  override def start(ctx: nebflow.bridge.BridgeContext): IO[Unit] = IO.unit

  override def stop: IO[Unit] =
    pendingRef.get.flatMap(m => IO(logger.info(s"group_bot_reply_bridge stopped (dropped buffers: ${m.size})")))

  // ───────────────────────── 事件缓冲（飞书桥同律） ─────────────────────────

  private val pendingRef: Ref[IO, Map[String, String]] = Ref.unsafe[IO, Map[String, String]](Map.empty)

  /** 群绑定路由：session → 绑定中的 Bot（现读，无缓存副本；非本机托管的绑定不停路 —— 会话本就不在本机）。 */
  private def routeFor(sessionId: String): IO[Option[BotRecord]] =
    if sessionId.isEmpty then IO.pure(None)
    else botStore.list.map(_.find(b => b.sessionId == sessionId && b.group.isDefined))

  override def onAgentEvent(sessionId: String, event: Json): IO[Unit] =
    routeFor(sessionId).flatMap {
      case None => IO.unit
      case Some(bot) =>
        val c = event.hcursor
        (c.downField("type").as[String].getOrElse("") match
          case "textDelta" =>
            c.downField("delta").as[String].getOrElse("") match
              case "" => IO.unit
              case delta => pendingRef.update(m => m.updated(sessionId, m.getOrElse(sessionId, "") + delta))
          case "done" =>
            // retire-report-block PR B（design §5/§8）：群机器人轮尾文字原文直通。
            pendingRef.modify(m => (m - sessionId, m.getOrElse(sessionId, ""))).flatMap { text =>
              if text.trim.isEmpty then IO.unit
              else
                sendReply(bot.group.get.conversationId, text, Some(SenderBotIdentity(bot.id, Some(bot.name))))
                  .flatMap {
                    case Right(()) => IO.unit
                    case Left(reason) =>
                      // 预授权直发的限速/关闭面：显式落日志（不打确认卡、不静默）。
                      logger.warn(
                        s"group_bot_reply_not_sent bot=${bot.id} group=${bot.group.get.conversationId} reason=$reason"
                      )
                  }
            }
          case "interrupted" =>
            // 群聊 Bot 批4 项2（GBP-SCN-022）：turn 中断 ⇒ 清文本缓冲 + 该会话待答群卡置失效。
            pendingRef.update(_ - sessionId) *>
              askBridge.traverse_(_.onTurnInterrupted(sessionId))
          case "retryStatus" =>
            pendingRef.update(_ - sessionId)
          case "askUser" =>
            // 群聊 Bot 批4 项2：Bot 会话发起 AskUser ⇒ 出群卡（secret 题整卡不进群）。
            askBridge.traverse_(_.onAskUser(bot, sessionId, event))
          case "askUserClosed" =>
            // hub 关卡（作答完成/取消/清理）⇒ 群卡置失效。
            askBridge.traverse_(_.onAskUserClosed(sessionId, event))
          case _ => IO.unit
        )
    }

end GroupBotReplyBridge

object GroupBotReplyBridge:

  val Name: String = "neblink-group"
end GroupBotReplyBridge
