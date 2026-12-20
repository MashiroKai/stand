package nebflow.social

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.bridge.BridgePlugin
import nebflow.core.{BotRecord, BotStore}
import nebflow.neblink.core.SenderBotIdentity
import nebflow.shared.NebflowLogger
import nebflow.social.outbound.RichProduct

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
 * == 富产物腿（group-pop-card 批，2026-12-20 补齐 —— 缺腿根因修复） ==
 *
 * 修前状态：本桥只认 textDelta/done（+批4 的 askUser 族）——`toolEnd` 无臂，
 * Pop 载荷（`___POP_JSON___` 哨兵随 ToolEnd 帧出站，[[nebflow.actor.AgentEvent]]
 * ToolEnd.toJson）从未被观察；`done` 只发缓冲文本 ⇒ Pop 的文件/图片在群渠道
 * **零投递**（工具侧 `pop: displayed` 只对得上所有者控制台会话面），而飞书桥
 * （FeishuBridgePlugin toolEnd→RichProduct.of→done 富腿）与微信桥
 * （WeixinIlinkBridgePlugin 同构）自 2026-10-08 起都有这条腿。作者实况
 * （2026-12-20 10:29 群 grp-6fdfae60）：文件 Pop 与图片 Pop 群里均无卡片。
 *
 * 修复后（飞书/微信同律逐条补齐）：
 *   - `toolEnd` — 唯一带工具 `content` 的根事件 ⇒ `RichProduct.of` 分类
 *     （Pop 载荷 items[] 的 image/file 路径全量携带，payload 序；errored 工具
 *     结果不是产物），**追加**记忆（pop multi-group fix：一轮多张组卡全投递）；
 *   - `done` — 富腿先行（媒体先行、正文殿后）：逐组卡经 `richReply`
 *     （生产 = `FriendService.sendGroupBridgeAttachments`：上传 E1+E2×n → 带
 *     `attachments` 的群消息，图片直显/文件卡），失败**显式落日志且绝不抑制
 *     文本回复**；随后既有文本腿逐字不变；
 *   - `interrupted` / `retryStatus` — 富记忆与文本缓冲同清（残轮绝不投递）。
 *
 * 群 wire 面：群消息本就支持 `attachments`（服务端 `groups.rs`
 * `GroupSendMessageBody.attachments`，E-A：附件对群会话 id 暂存；网页腿早已在
 * 用同一路由/驱动/渲染）——本批补的是**引擎侧出站腿**，非新协议面。
 */
final class GroupBotReplyBridge(
  botStore: BotStore,
  localDeviceId: Option[String],
  sendReply: (String, String, Option[SenderBotIdentity]) => IO[Either[String, Unit]],
  /**
   * 群聊 Bot 批4 项2（定案 2）：群内问题卡通道（`askUser` 出卡 / `ask_answer` 收答聚合 /
   * 自动送回 / 提前送回 / 中断失效）。缺省 `None` = 旧装配逐字现状（无群卡）。
   */
  askBridge: Option[GroupAskBridge] = None,
  /**
   * group-pop-card 批：富产物出群缝（生产 = `FriendService.sendGroupBridgeAttachments`）。
   * 缺省 `None` = 旧装配逐字现状（富产物不出群 —— 修前行为，测试与旧装配兼容面）。
   */
  richReply: Option[(String, List[os.Path], Option[SenderBotIdentity]) => IO[Either[String, Unit]]] = None,
  /**
   * 分类器的文档扩展名权限表 —— 与飞书/微信桥同一份 repo 表
   * （[[FeishuOutboundAdapter.defaultTable]]，`NfFilePolicy.NfFileAllowedExt` 焊接钉），
   * 禁第二份表。
   */
  documentExtensions: Set[String] = FeishuBridgePlugin.defaultDocumentExtensions
) extends BridgePlugin:

  private val logger = NebflowLogger.forName("stand.group-bot")

  override def name: String = GroupBotReplyBridge.Name

  /** 无 socket 面：start/stop 零副作用（事件由 hub listener 推送）。 */
  override def start(ctx: nebflow.bridge.BridgeContext): IO[Unit] = IO.unit

  override def stop: IO[Unit] =
    pendingRef.get.flatMap(m => IO(logger.info(s"group_bot_reply_bridge stopped (dropped buffers: ${m.size})")))

  // ───────────────────────── 事件缓冲（飞书桥同律） ─────────────────────────

  private val pendingRef: Ref[IO, Map[String, String]] = Ref.unsafe[IO, Map[String, String]](Map.empty)

  /** 富产物记忆（飞书桥 richRef 同律）：session → 本轮 toolEnd 顺序的组卡列表。 */
  private val richRef: Ref[IO, Map[String, List[RichProduct]]] =
    Ref.unsafe[IO, Map[String, List[RichProduct]]](Map.empty)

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
          case "toolEnd" =>
            // group-pop-card 批（飞书/微信桥同律）：工具结果只在**非 error** 时才可能是
            // 富产物——errored 工具的 content 是错误串，永远不是 artifact。
            if c.downField("isError").as[Boolean].getOrElse(false) then IO.unit
            else
              RichProduct.of(
                content = c.downField("content").as[String].getOrElse(""),
                input = c.downField("input").focus,
                label = c.downField("label").as[String].getOrElse(""),
                documentExtensions = documentExtensions
              ) match
                case None => IO.unit
                // pop multi-group fix 同律：APPEND —— 一轮多张 Pop 组卡全投递，组序 = toolEnd 序。
                case Some(rich) if rich.media.nonEmpty =>
                  richRef.update(m => m.updated(sessionId, m.getOrElse(sessionId, Nil) :+ rich))
                case Some(_) => IO.unit // 无可携带件（如纯 URL/视频载荷）——文本腿照旧
          case "done" =>
            // retire-report-block PR B（design §5/§8）：群机器人轮尾文字原文直通。
            // group-pop-card 批：富腿先行（媒体先行、正文殿后，飞书 pacer 同序）——
            // 富腿失败只落日志，绝不抑制文本回复。
            (
              pendingRef.modify(m => (m - sessionId, m.getOrElse(sessionId, ""))),
              richRef.modify(m => (m - sessionId, m.getOrElse(sessionId, Nil)))
            ).tupled.flatMap { case (text, richs) =>
              val richLeg = richs.traverse_ { rich =>
                richReply
                  .fold(IO.unit)(send =>
                    send(bot.group.get.conversationId, rich.media, Some(SenderBotIdentity(bot.id, Some(bot.name))))
                      .flatMap {
                        case Right(()) =>
                          logger.info(
                            s"group_pop_sent bot=${bot.id} group=${bot.group.get.conversationId} items=${rich.media.size}"
                          )
                        case Left(reason) =>
                          logger.warn(
                            s"group_pop_send_failed bot=${bot.id} group=${bot.group.get.conversationId} reason=$reason"
                          )
                      }
                  )
              }
              val textLeg =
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
              richLeg *> textLeg
            }
          case "interrupted" =>
            // 群聊 Bot 批4 项2（GBP-SCN-022）：turn 中断 ⇒ 清文本缓冲 + 该会话待答群卡置失效。
            // group-pop-card 批：富记忆同清（残轮的半截产物绝不投递）。
            pendingRef.update(_ - sessionId) *> richRef.update(_ - sessionId) *>
              askBridge.traverse_(_.onTurnInterrupted(sessionId))
          case "retryStatus" =>
            pendingRef.update(_ - sessionId) *> richRef.update(_ - sessionId)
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
