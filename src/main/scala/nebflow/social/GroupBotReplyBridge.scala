package nebflow.social

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.bridge.BridgePlugin
import nebflow.core.{BotRecord, BotStore}
import nebflow.neblink.core.SenderBotIdentity
import nebflow.shared.NebflowLogger
import nebflow.social.outbound.OutputBlock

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
 *   - `textDelta` 增量缓冲；`done` 轮尾取整段文本，经
 *     `OutputBlock.extractGated` 单源提取（块外叙述不出站，无块/散标签轮文字腿
 *     熄灭，不回退全文）后按 4000 字分段保持段序发出（一次回复一个限速令牌）；
 *   - `interrupted` / `retryStatus` 清缓冲（重试轮会重流文本，残段绝不清屏）。
 *
 * 富产物（Pop 组卡等）**不出群**：群 wire 无卡片语义（纯文本 `body`），设计
 * §6 的回群面只有文本；富产物留在所有者控制台（`不进群的东西`，design §6）。
 */
final class GroupBotReplyBridge(
  botStore: BotStore,
  localDeviceId: Option[String],
  sendReply: (String, String, Option[SenderBotIdentity]) => IO[Either[String, Unit]]
) extends BridgePlugin:

  private val logger = NebflowLogger.forName("nebflow.group-bot")

  override def name: String = GroupBotReplyBridge.Name

  /** 无 socket 面：start/stop 零副作用（事件由 hub listener 推送）。 */
  override def start(ctx: nebflow.bridge.BridgeContext): IO[Unit] = IO.unit

  override def stop: IO[Unit] =
    pendingRef.get.flatMap(m => IO(logger.info(s"group_bot_reply_bridge stopped (dropped buffers: ${m.size})")))

  // ───────────────────────── 事件缓冲（飞书桥同律） ─────────────────────────

  private val pendingRef: Ref[IO, Map[String, String]] = Ref.unsafe[IO, Map[String, String]](Map.empty)
  private val sourceRootRef: Ref[IO, Map[String, Boolean]] = Ref.unsafe[IO, Map[String, Boolean]](Map.empty)

  /** 群绑定路由：session → 绑定中的 Bot（现读，无缓存副本；非本机托管的绑定不停路 —— 会话本就不在本机）。 */
  private def routeFor(sessionId: String): IO[Option[BotRecord]] =
    if sessionId.isEmpty then IO.pure(None)
    else botStore.list.map(_.find(b => b.sessionId == sessionId && b.group.isDefined))

  override def onAgentEvent(sessionId: String, event: Json): IO[Unit] =
    routeFor(sessionId).flatMap {
      case None => IO.unit
      case Some(bot) =>
        val c = event.hcursor
        val rememberSource =
          c.downField("isRoot")
            .as[Boolean]
            .toOption
            .fold(IO.unit)(root =>
              sourceRootRef.update(m => if m.get(sessionId).contains(root) then m else m.updated(sessionId, root))
            )
        rememberSource *> (c.downField("type").as[String].getOrElse("") match
          case "textDelta" =>
            c.downField("delta").as[String].getOrElse("") match
              case "" => IO.unit
              case delta => pendingRef.update(m => m.updated(sessionId, m.getOrElse(sessionId, "") + delta))
          case "done" =>
            pendingRef.modify(m => (m - sessionId, m.getOrElse(sessionId, ""))).flatMap { text =>
              sourceRootRef.get.map(_.getOrElse(sessionId, false)).flatMap { root =>
                val tail = OutputBlock.extractGated(text, root) match
                  case OutputBlock.Extracted(inner) => inner
                  case _ => ""
                if tail.trim.isEmpty then IO.unit
                else
                  sendReply(bot.group.get.conversationId, tail, Some(SenderBotIdentity(bot.id, Some(bot.name))))
                    .flatMap {
                      case Right(()) => IO.unit
                      case Left(reason) =>
                        // 预授权直发的限速/关闭面：显式落日志（不打确认卡、不静默）。
                        logger.warn(
                          s"group_bot_reply_not_sent bot=${bot.id} group=${bot.group.get.conversationId} reason=$reason"
                        )
                    }
              }
            }
          case "interrupted" | "retryStatus" =>
            pendingRef.update(_ - sessionId)
          case _ => IO.unit)
    }

end GroupBotReplyBridge

object GroupBotReplyBridge:

  val Name: String = "neblink-group"
end GroupBotReplyBridge
