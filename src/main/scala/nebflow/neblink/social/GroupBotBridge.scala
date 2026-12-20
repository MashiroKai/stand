package nebflow.neblink.social

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.{BotGroupInfo, BotRecord, BotStore}
import nebflow.neblink.core.FriendCodecs.{MyGroupBotRow, MyGroupBotsPage}
import nebflow.neblink.core.MessageSummary
import nebflow.shared.NebflowLogger

import java.time.format.DateTimeFormatter
import java.time.{Instant, ZoneId}

/**
 * 群聊 Bot 通道（group-bot 批2，2026-12-14，design §6/§6.1/§7）：引擎侧的
 * 群绑定对账、触发判定与注入体拼装 —— 三件同域组件 + 纯函数装配器，一个文件。
 *
 *   - [[GroupBotReconciler]]：启动对账（design §6）—— `GET /api/my-group-bots`
 *     名册页为**真源**，本地 `roster_group_bots` 整表替换为缓存，`active` 行写
 *     `BotRecord.group` + `SessionMeta.bridges["neblink-group"]`（GBP-SCN-014），
 *     `removed`/无行清空（GBP-SCN-016）；旧服务端无路由 ⇒ `Left` 静默降级
 *     （GBP-SCN-025：不抛错、不写绑定）。
 *   - [[GroupBotTriggerEngine]]：托管设备侧触发判定（design §7，服务端不做 Bot
 *     路由）—— `mentions` 含 `(本机 owner, 本机 Bot)` ∧ 无 `senderBot` ∧ 群绑定
 *     匹配 ⇒ 经**唯一注入点**注入「上下文块 + 触发消息本体」（GBP-SCN-015/026）；
 *     `bot_group_triggers` 幂等台账（GBP-SCN-017）与 30 分钟补触发窗
 *     （GBP-SCN-019）；`senderBot` 行永不触发（GBP-SCN-018）。
 *   - [[GroupBotBridge.block]] / [[GroupBotBridge.splitSegments]]：§6.1 注入体
 *     纯函数装配（N=10 / 单条 500 / 总量 4000 / 省略数 / 空上下文不出块）与
 *     出群回复的分段切分（段序保持）。
 *   - [[GroupBotReadOnly]]：只读态判据（design §6 裁定 C）—— `bridges` 存在且
 *     `BotRecord.group` 匹配 ⇒ 所有者直接输入关闭（转交 / `@Bot` / 派活 / Mail
 *     不走该输入路径，不受影响）。
 *
 * 🔴 真源在服务端：本文件一切写面都只是**缓存**的对账（reconcile 是唯一写者），
 * 触发判定的幂等闸在本地 `bot_group_triggers`（每设备一份，跨设备防双注入主闸
 * = `BotRecord` 匹配）。
 */
object GroupBotBridge:

  val BridgeKey: String = "neblink-group"

  /** 前文附带条数（design §6.1 定案 5：固定前 N 条，N=10；批 4 再做可配置）。 */
  val ContextN: Int = 10

  /** 单条正文截断（design §6.1：500 字符，附 `…` 标记）。 */
  val SingleCap: Int = 500

  /** 上下文块总字符上限（design §6.1：4000，超限从最早条目丢弃）。 */
  val BlockCap: Int = 4000

  /** 出群回复单条上限（群消息服务端上限 4000，`groups.rs:513`）。 */
  val ReplySegmentCap: Int = 4000

  /** 补触发窗口（design §7：上线 30 分钟内的 `@` 自动补触发，更早仅记 missed）。 */
  val ReTriggerWindowMs: Long = 30L * 60L * 1000L

  private val rowTimeFmt: DateTimeFormatter = DateTimeFormatter.ofPattern("MM-dd HH:mm")

  /** 上下文行 / 头尾时间戳的统一渲染（本地时区，确定性输出供测试钉住）。 */
  def formatRowTime(ms: Long): String =
    rowTimeFmt.format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))

  /** 单条正文截断：超 [[SingleCap]] 截断并附 `…` 标记（不改原表数据）。 */
  def truncateBody(body: String): String =
    if body.length <= SingleCap then body else body.take(SingleCap) + "…"

  /**
   * §6.1 上下文块拼装（纯函数）。`rows` = 同群、早于触发消息、排除自身 / Bot 行 /
   * 系统行 / 空正文后的候选（**时间正序**）。总量超 [[BlockCap]] 时从**最早**条目
   * 丢弃并在块尾标注省略数；`rows` 全被丢弃或本就为空 ⇒ `None`（不出空块，
   * GBP-SCN-027 注入退化为原单条形态）。
   *
   * @param keptRows 已按块内预算保留下来的行（时间正序）与被省略数
   */
  def contextBlock(
    title: String,
    triggerTimeMs: Long,
    rows: List[(String, Long, String)] // (发言人显示名, createdAt, 正文)
  ): Option[(String, Int)] =
    val candidates = rows.map { case (name, at, body) =>
      s"- $name · ${formatRowTime(at)}：${truncateBody(body)}"
    }
    // 从全部候选开始，超预算时从最早（正序首元素）丢弃，直到放得下或丢光。
    def assemble(kept: List[String]): (String, Int) =
      val k = kept.length
      val omitted = candidates.length - k
      val endMark =
        if omitted > 0 then s"[本群消息结束 · 共 $k 条 · 已省略更早 $omitted 条]"
        else s"[本群消息结束 · 共 $k 条]"
      val header = s"[群上下文 · $title · 最近 $k 条，截至 ${formatRowTime(triggerTimeMs)}]"
      (List(header, kept.mkString("\n"), endMark).filter(_.nonEmpty).mkString("\n"), omitted)
    end assemble

    var kept = candidates
    var assembled = assemble(kept)
    // 保守收敛：逐条丢弃最早的候选行，块尾省略数随行更新；总长含头尾。
    while assembled._1.length > BlockCap && kept.nonEmpty do
      kept = kept.tail
      assembled = assemble(kept)
    if kept.isEmpty then None else Some(assembled)
  end contextBlock

  /** §6.1 注入体 = 上下文块（可缺席）+ 触发消息本体行。 */
  def injectBody(
    block: Option[(String, Int)],
    triggerSenderName: String,
    triggerBody: String
  ): String =
    val parts = block.map(_._1).toList :+ s"$triggerSenderName @了你：$triggerBody"
    parts.mkString("\n")

  /**
   * 出群回复分段（design §6：超群单条上限 4000 按段切分并保持段序）。优先按
   * 段落（换行）边界聚段；单段超限时硬切，不留空段。
   */
  def splitSegments(body: String, cap: Int = ReplySegmentCap): List[String] =
    // 空体（含 trim 后为空）⇒ Nil：不留空段，也与超限分支的 `filter(_.nonEmpty)`
    // 收尾一致 —— 空/空白回复不产生段、不吃限速令牌。
    if body.trim.isEmpty then Nil
    else if body.length <= cap then List(body)
    else
      val out = scala.collection.mutable.ListBuffer.empty[String]
      var current = new StringBuilder
      body.split("\n", -1).foreach { para =>
        val pieces =
          if para.length > cap then
            // 单段超限：硬切成 cap 片
            para.grouped(cap).toList
          else List(para)
        pieces.foreach { piece =>
          val candidate =
            if current.isEmpty then piece
            else current.mkString + "\n" + piece
          if candidate.length > cap && current.nonEmpty then
            out += current.mkString
            current = new StringBuilder(piece)
          else current = new StringBuilder(candidate)
        }
      }
      if current.nonEmpty then out += current.mkString
      out.toList.filter(_.nonEmpty)
  end splitSegments
end GroupBotBridge

/**
 * 只读态判据（design §6 裁定 C 的**逐字**实现）：`bridges["neblink-group"]` 存在
 * **且** `BotRecord.group` 与桥配置的 `conversationId` 匹配 ⇒ 只读。两者缺一
 * （绑定清了一半、配置残缺）⇒ 不只读 —— 与出群恢复路径的清序（先清绑定后清桥）
 * 兼容：任一侧已清即恢复输入。
 */
object GroupBotReadOnly:

  def isReadOnly(bridges: Map[String, Json], bot: Option[BotRecord]): Boolean =
    bridges.get(GroupBotBridge.BridgeKey).flatMap(_.hcursor.downField("conversationId").as[String].toOption) match
      case Some(convId) if convId.trim.nonEmpty =>
        bot.flatMap(_.group).exists(_.conversationId == convId)
      case _ => false
end GroupBotReadOnly

/**
 * 启动对账（design §6）：服务端名册页 → 本地缓存（roster 整表替换 + 绑定/桥
 * 写清）。唯一写 `BotRecord.group` 与 `bridges["neblink-group"]` 的入口。
 *
 * @param myGroupBots 名册取数缝（生产 = `FriendService.myGroupBots`；缺路由 ⇒
 *   `Left` 即 GBP-SCN-025 降级路径）
 * @param setBridge 桥配置写缝（生产 = `sessionStore.updateSessionBridge(sid,
 *   "neblink-group", _)`；`None` = 移除键）
 * @param titleOf 群名解析缝（生产 = `SocialHistoryStore.listRosterGroups` 命中
 *   `GroupSummary.title`，未命中回退 conversationId）
 * @param localDeviceId 本机 deviceId（记录进绑定的 `hostDeviceId` 语义面 ——
 *   名册行的 `hostDeviceId` 原样入缓存，触发侧用它判「本机托管」）
 */
final class GroupBotReconciler(
  myGroupBots: IO[Either[String, MyGroupBotsPage]],
  historyStore: SocialHistoryStore,
  botStore: BotStore,
  setBridge: (String, Option[Json]) => IO[Unit],
  titleOf: String => IO[String],
  localDeviceId: Option[String],
  selfUserIdRef: Ref[IO, Option[String]]
):
  private val logger = NebflowLogger.forName("stand.group-bot")

  /** 对账结论（交回/测试/排障读数）。 */
  final case class Report(rows: Int, bound: Int, cleared: Int, failed: List[String] = Nil)

  def reconcile(): IO[Either[String, Report]] =
    myGroupBots.flatMap {
      case Left(err) =>
        // GBP-SCN-025：旧服务端无该路由 ⇒ 静默降级（不抛错、不写绑定、不清绑定）。
        logger.info(s"group_bot_reconcile_degraded reason=$err") *> IO.pure(Left(err))
      case Right(page) =>
        selfUserIdRef.set(Some(page.selfUserId)) *>
          historyStore.upsertRosterGroupBots(page.bots).flatMap {
            // 名册请求**成功**、本地落库失败：同 GBP-SCN-025 的单拍降级口径（不清绑定、
            // 下一拍 60s 再试），但必须留一行降级日志 —— 否则这条路径在日志面完全静默
            // （既无 `_degraded` 也无 `_done`，只能靠反推）。消息 = `SocialStoreError.message`
            // （`Failed to write social history store (<db>): <底层原因>`，仅本地库路径与
            // SQLite 原因，不含令牌/凭据/用户数据），与 `group_bot_inject_failed` 一样原样交出任。
            case Left(err) =>
              logger.info(s"group_bot_reconcile_degraded reason=local upsert failed: ${err.message}") *>
                IO.pure(Left(err.message))
            case Right(rowsWritten) =>
              val convIds = page.bots.map(_.conversationId).distinct
              convIds.traverse(c => titleOf(c).map(t => c -> t)).map(_.toMap).flatMap { titles =>
                botStore.list.flatMap { bots =>
                  val failures = scala.collection.mutable.ListBuffer.empty[String]
                  var bound = 0
                  var cleared = 0
                  bots
                    .traverse_ { bot =>
                      val rowOpt = page.bots.find(r => r.botId == bot.id && r.ownerUserId == page.selfUserId)
                      val desired: Option[BotGroupInfo] = rowOpt
                        .filter(_.state == "active")
                        .map { r =>
                          val convId = r.conversationId
                          BotGroupInfo(
                            conversationId = convId,
                            title = titles.getOrElse(convId, convId),
                            displayName = r.displayName,
                            joinedAt = r.createdAtMs,
                            hostDeviceId = r.hostDeviceId.map(_.trim).filter(_.nonEmpty)
                          )
                        }
                      desired match
                        case Some(info) =>
                          val changed = bot.group != Some(info)
                          (if changed then botStore.setGroupBinding(bot.id, Some(info)) else IO.pure(Right(bot)))
                            .flatMap {
                              case Right(updated) =>
                                (if changed then
                                   setBridge(
                                     updated.sessionId,
                                     Some(
                                       Json.obj(
                                         "conversationId" -> info.conversationId.asJson,
                                         "title" -> info.title.asJson
                                       )
                                     )
                                   )
                                 else IO.unit) *>
                                  IO { if changed then bound += 1 }
                              case Left(err) =>
                                IO { failures += s"bind ${bot.id}: $err" }
                            }
                        case None =>
                          // removed 行（或本 bot 无名册行）⇒ 清空（GBP-SCN-016）。
                          val changed = bot.group.isDefined
                          (if changed then botStore.setGroupBinding(bot.id, None) else IO.pure(Right(bot)))
                            .flatMap {
                              case Right(updated) =>
                                (if changed then setBridge(updated.sessionId, None) else IO.unit) *>
                                  IO { if changed then cleared += 1 }
                              case Left(err) =>
                                IO { failures += s"clear ${bot.id}: $err" }
                            }
                    // 🔴 读取计数的 Report **必须**在运行期构建（`.flatMap`），不得用 `.as`：
                    // `.as(block)` 的 block 是取值参数，会在 IO **构造期**立即求值 ——
                    // 计数 var 还没被 traverse_ 递增，Report 恒读 (rows,0,0,Nil)。
                    }
                    // 🔴 `NebflowLogger.*` 返回 `IO[Unit]`：语句位直接丢弃 ⇒ 这行日志**永不执行**
                    // （线上 `group_bot_reconcile_done` 全文件 0 条的根因）。必须 `*>`/`flatMap`
                    // 串进 IO 链。
                    .flatMap { _ =>
                      val report = Report(rowsWritten, bound, cleared, failures.toList)
                      logger
                        .info(
                          s"group_bot_reconcile_done rows=$rowsWritten bound=${report.bound} cleared=${report.cleared} failed=${report.failed.size}"
                        )
                        .as(Right(report))
                    }
                }
              }
          }
    }
end GroupBotReconciler

/**
 * 托管设备侧触发判定（design §7）。接线点 = 补拉落库后（`FriendService.dispatchPull`
 * 与 `SocialHistoryHarvester` 两路都进）；判定逐条、幂等闸在台账。
 *
 * @param selfUserIdRef 鉴权身份缓存（对账成功后写入；`None` = 未对账/旧服务端
 *   ⇒ 本机 owner 判据不可判 ⇒ 一律不触发，与 GBP-SCN-025 降级同向）
 * @param roleAllows 角色闸缝（design §7：`InstanceRoleStore.allowsSocialChannels`，
 *   与飞书桥同一道闸；逐条判定时现读）
 * @param localDeviceId 本机 deviceId（`BotGroupInfo.hostDeviceId` 指名托管设备时
 *   必须等于本机才触发）
 * @param inject 注入缝（生产 = `wsRoutes.handleBridgeMessage(sessionId, content,
 *   senderId, origin)`；**唯一注入点**，禁旁路第二条）。第三参 = 触发消息发言人
 *   显示名（进 source-marker 的「发送方」面；`None` = 未知）。
 */
final class GroupBotTriggerEngine(
  historyStore: SocialHistoryStore,
  botStore: BotStore,
  selfUserIdRef: Ref[IO, Option[String]],
  roleAllows: () => Boolean,
  localDeviceId: Option[String],
  titleOf: String => IO[String],
  inject: (String, String, Option[String]) => IO[Unit],
  nowMs: () => Long = () => System.currentTimeMillis(),
  // 群聊 Bot 批4 项3（定案 5 可选增强，GBP-REQ-011）：前文附带条数 N 可配置
  // （[[nebflow.shared.GroupBotConfig]]，缺省 10、范围 1..50）。缺省 = 批2 常量
  // [[GroupBotBridge.ContextN]] ⇒ 既有构造点/测试零改动。
  contextN: Int = GroupBotBridge.ContextN
):
  private val logger = NebflowLogger.forName("stand.group-bot")

  /**
   * 服务端群消息线字段 `createdAt` 是**秒**（线上实测 `1797607859`，同帧另有
   * `createdAtMs`）；本机 `social.db.messages.created_at` 也存秒。触发窗比较与
   * 上下文块时间戳都以毫秒为口径（`nowMs()` / `formatRowTime`），故此处把秒
   * 归一成毫秒；已经是毫秒的值（测试/未来换单位）原样通过。
   */
  private def msOf(t: Long): Long = if t > 0L && t < 100000000000L then t * 1000L else t

  /** 补拉落库后的判定入口（两路共用：实时补拉 + 后台 harvest）。 */
  def onPulledMessages(conversationId: String, msgs: List[MessageSummary]): IO[Unit] =
    msgs.traverse_(m => evaluateOne(conversationId, m))

  private def evaluateOne(conversationId: String, m: MessageSummary): IO[Unit] =
    // GBP-SCN-018：Bot 行（服务端已强制清空其 mentions，双保险）永不触发。
    if m.senderBot.isDefined then IO.unit
    else if !roleAllows() then IO.unit
    else
      selfUserIdRef.get.flatMap { selfOpt =>
        val refs = m.mentions.getOrElse(Nil).filter(r => r.ownerUserId == selfOpt.getOrElse(""))
        if refs.isEmpty then IO.unit
        else
          botStore.list.flatMap { bots =>
            // 群绑定匹配（GBP-REQ-007）：本地 `BotRecord.group` 命中本群 + 本机托管。
            val candidates = bots.filter { b =>
              b.group.exists(g =>
                g.conversationId == conversationId && g.hostDeviceId.forall(h => localDeviceId.contains(h))
              )
            }
            val matched = refs.flatMap(r => candidates.find(_.id == r.botId)).headOption
            matched match
              case None => IO.unit
              case Some(bot) =>
                val within = nowMs() - msOf(m.createdAt) <= GroupBotBridge.ReTriggerWindowMs
                val state = if within then "injected" else "missed"
                historyStore.reserveGroupTrigger(m.id, conversationId, bot.id, state).flatMap {
                  case Left(_) => IO.unit // 台账写失败 ⇒ 本轮放弃（下次到达再 reserve，零双注入风险）
                  // GBP-SCN-017：第二次到达（实时 + 补拉两路）仅跳过。
                  case Right(false) => IO.unit
                  // GBP-SCN-019：窗口外只记 missed，不注入。
                  case Right(true) if !within => IO.unit
                  case Right(true) =>
                    buildContent(conversationId, m).flatMap { case (content, senderName) =>
                      inject(bot.sessionId, content, Some(senderName))
                        .handleErrorWith { e =>
                          logger.warn(
                            s"group_bot_inject_failed messageId=${m.id} bot=${bot.id} err=${e.getMessage}"
                          ) *> historyStore.markGroupTriggerFailed(m.id).void
                        }
                    }
                }
          }
      }
  end evaluateOne

  /** §6.1 注入体装配：本地 social.db 取前文 + 人名缓存渲染 + 触发消息本体；连同发言人显示名一并交出。 */
  private def buildContent(conversationId: String, m: MessageSummary): IO[(String, String)] =
    for
      title <- titleOf(conversationId)
      rowsE <- historyStore.groupContextBefore(
        conversationId,
        m.createdAt,
        m.id,
        contextN
      )
      rows = rowsE.getOrElse(Nil)
      names <- historyStore.personNames((rows.map(_.senderId) :+ m.senderId).distinct)
      nameOf = (senderId: String) => names.getOrElse(senderId, senderId)
      block = GroupBotBridge.contextBlock(
        title,
        msOf(m.createdAt),
        rows.map(r => (nameOf(r.senderId), msOf(r.createdAt), r.body))
      )
      senderName = nameOf(m.senderId)
    yield (GroupBotBridge.injectBody(block, senderName, m.body), senderName)
end GroupBotTriggerEngine
