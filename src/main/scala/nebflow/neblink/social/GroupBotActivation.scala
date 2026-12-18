package nebflow.neblink.social

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.{Decoder, Encoder, Json}
import io.circe.parser.decode
import io.circe.syntax.*
import nebflow.core.{BotGroupInfo, BotRecord, BotStore}
import nebflow.neblink.core.FriendCodecs.{MyGroupBotRow, MyGroupBotsPage}
import nebflow.shared.NebflowLogger

/**
 * 群聊 Bot 批4 项5（入群链路收口，GBP-REQ-012 / GBP-SCN-031 / GBP-SCN-032）。
 *
 * 引擎侧职责（与服务端 link-server 两阶段 API 的对仗关系）：
 *   - 服务端 `pending → approved → active` 的真源是 `group_bots` 表；创建者本机
 *     只在 `approved` 时**以创建者本人凭据**调用 `activate`（`FriendService.activateGroupBot`
 *     → `POST /api/groups/{gid}/bots/{owner}/{botId}/activate`），成功后服务端翻 `active`
 *     并写 `bot_activated` 事件（此刻才对群成员可见，GBP-SCN-003）。
 *   - 「本机完成绑定」= 本机 `botStore` 存在该 `botId` 的 `BotRecord`：先把该 Bot 的
 *     `BotRecord.group` 指向该群并写 `bridges["neblink-group"]`（与 [[GroupBotReconciler]]
 *     同字段同写缝，保证随后 reconcile 幂等 bound=0），再调用 `activate`；失败则回滚这次
 *     预绑定（不保留本地绑定），记录可读原因并可经 `retry`（`POST /api/group-bots/activate`）
 *     手动重试。
 *   - 失败原因映射见 [[GroupBotActivationEngine.readableReason]]（403 forbidden /
 *     409 invalid_bot_state / 410 bot_invite_expired / 404 bot_not_found / 传输层错误）。
 *   - 失效同步：`pending`/`approved` 超过 7 天（`createdAtMs + 7 天 ≤ now`）或服务端
 *     `removedBy = system:expired` 的行，在本地视图（[[GroupBotActivationEngine.readMine]]）
 *     同步为 `phase = "expired"` 且不进入激活候选（GBP-REQ-002 的 7 天失效规则本地镜像）。
 *   - 与 [[GroupBotReconciler]] / 对账循环的关系：[[GroupBotSyncCycle]] 每拍固定顺序
 *     「对账（名册落库 + removed 清绑定）→ 取新名册页 → 激活 approved → 若本轮有激活成功
 *     再对账一次（把 active 绑定/桥同步回本地）」，与前端 `group_bot_changed` 推送触发的
 *     即时拍共用同一 CAS 防并发入口（`runOnce`）。
 */
final case class GroupBotActivateState(
  conversationId: String,
  ownerUserId: String,
  botId: String,
  status: String,
  error: Option[String] = None,
  attempts: Int = 0,
  lastAttemptAtMs: Long = 0L
)

object GroupBotActivateState:

  given Encoder[GroupBotActivateState] = Encoder.instance(s =>
    Json.obj(
      "conversationId" -> s.conversationId.asJson,
      "ownerUserId" -> s.ownerUserId.asJson,
      "botId" -> s.botId.asJson,
      "status" -> s.status.asJson,
      "error" -> s.error.map(_.asJson).getOrElse(Json.Null),
      "attempts" -> s.attempts.asJson,
      "lastAttemptAtMs" -> s.lastAttemptAtMs.asJson
    )
  )

  given Decoder[GroupBotActivateState] = Decoder.instance { c =>
    for
      conversationId <- c.get[String]("conversationId")
      ownerUserId <- c.get[String]("ownerUserId")
      botId <- c.get[String]("botId")
      status <- c.get[String]("status")
    yield GroupBotActivateState(
      conversationId = conversationId,
      ownerUserId = ownerUserId,
      botId = botId,
      status = status,
      error = c.get[Option[String]]("error").getOrElse(None),
      attempts = c.get[Int]("attempts").getOrElse(0),
      lastAttemptAtMs = c.get[Long]("lastAttemptAtMs").getOrElse(0L)
    )
  }

object GroupBotActivationEngine:

  /** 激活状态（持久化 / 视图字段）。 */
  val StatusIdle: String = "idle"
  val StatusActivating: String = "activating"
  val StatusFailed: String = "failed"
  val StatusActive: String = "active"

  /** 入群邀请 7 天失效（GBP-REQ-002：`expires_ms = 申请时间 + 7 天`）。 */
  val InviteExpireMs: Long = 7L * 24L * 3600L * 1000L

  private val logger = NebflowLogger.forName("stand.group-bot")

  /** 持久化键：复合身份 `(conversationId, ownerUserId, botId)`（与 `roster_group_bots` 主键同构）。 */
  def stateKey(conversationId: String, ownerUserId: String, botId: String): String =
    s"$conversationId|$ownerUserId|$botId"

  def stateKey(row: MyGroupBotRow): String = stateKey(row.conversationId, row.ownerUserId, row.botId)

  /** 本地失效判据：服务端已标 `removed(system:expired)`，或 pending/approved 超过 7 天。 */
  def isExpiredRow(row: MyGroupBotRow, nowMs: Long): Boolean =
    val serverExpired = row.state == "removed" && row.removedBy.contains("system:expired")
    val sevenDayExpired =
      (row.state == "pending" || row.state == "approved") &&
        row.createdAtMs > 0L && row.createdAtMs + InviteExpireMs <= nowMs
    serverExpired || sevenDayExpired

  /** 对前端输出的相位：失效行统一为 `expired`，其余原样 `state`（`pending|approved|active|removed`）。 */
  def phaseOf(row: MyGroupBotRow, nowMs: Long): String =
    if isExpiredRow(row, nowMs) then "expired" else row.state

  /** 激活状态 JSON（`/api/group-bots/mine` 的 `activation` 字段与 `groupBotStateChanged` 帧同源字段）。 */
  def stateJson(st: GroupBotActivateState): Json =
    Json.obj(
      "conversationId" -> st.conversationId.asJson,
      "ownerUserId" -> st.ownerUserId.asJson,
      "botId" -> st.botId.asJson,
      "status" -> st.status.asJson,
      "error" -> st.error.map(_.asJson).getOrElse(Json.Null),
      "attempts" -> st.attempts.asJson,
      "lastAttemptAtMs" -> (if st.lastAttemptAtMs > 0L then st.lastAttemptAtMs.asJson else Json.Null)
    )

  /** 服务端错误码 → 可读原因（`activate` 失败时写进 `activation.error` 并随帧外推）。 */
  def readableReason(code: Int, body: String): String =
    val errCode = decode[Json](body).toOption.flatMap(_.hcursor.get[String]("error").toOption)
    errCode match
      case Some("forbidden") => "只有创建者本人可以激活该 Bot（403 forbidden）"
      case Some("invalid_bot_state") => "Bot 当前不是已批准（approved）状态，无法激活（409 invalid_bot_state）"
      case Some("bot_invite_expired") => "入群邀请已超过 7 天失效，请重新申请（410 bot_invite_expired）"
      case Some("bot_not_found") => "服务端找不到该 Bot 记录（可能已被移除，404 bot_not_found）"
      case Some("not_member") => "你已不在该群中，无法激活（403 not_member）"
      case Some("group_not_found") => "群不存在或已解散（404 group_not_found）"
      case Some("group_disbanded") => "群已解散（403 group_disbanded）"
      case Some(other) => s"服务端拒绝激活：$other（HTTP $code）"
      case None => s"服务端拒绝激活：HTTP $code ${body.take(200)}"

  /** 本地激活状态文件（`<dataRoot>/group-bot-activate.json`）读取（缺文件/坏文件 ⇒ 空表）。 */
  def loadState(path: os.Path): IO[Map[String, GroupBotActivateState]] =
    IO.blocking {
      if os.exists(path) then decode[Map[String, GroupBotActivateState]](os.read(path)).getOrElse(Map.empty)
      else Map.empty
    }

  /** 本地激活状态文件原子覆盖写（`os.write.over`，与 `ProfileDescriptionStore` 同族）。 */
  def saveState(path: os.Path, states: Map[String, GroupBotActivateState]): IO[Unit] =
    IO.blocking {
      os.write.over(path, states.asJson.spaces2, createFolders = true)
    }

end GroupBotActivationEngine

/**
 * 创建者本机激活引擎（见文件头）。
 *
 * @param historyStore 本地 `social.db`（读 `roster_group_bots` 缓存）
 * @param botStore 本地 Bot 记录（`BotRecord.group` 预绑定写面）
 * @param setBridge 桥配置写缝（生产 = `sessionStore.updateSessionBridge(sid, "neblink-group", _)`）
 * @param titleOf 群名解析缝（生产 = `listRosterGroups` 命中 title，未命中回退 conversationId）
 * @param activateApi 激活调用缝（生产 = `FriendService.activateGroupBot`，凭据 = 本机会话）
 * @param localDeviceId 本机 deviceId（作为 `hostDeviceId` 上报并写入本地绑定）
 * @param selfUserIdRef 鉴权身份缓存（对账成功后写入；`None` 时 retry/readMine 不按 owner 过滤）
 * @param statePath 激活状态持久化文件（`None` = 纯内存，测试用）
 * @param initialStates 启动时读出的持久化状态（生产由 GatewayMain 读出后传入）
 */
final class GroupBotActivationEngine(
  historyStore: SocialHistoryStore,
  botStore: BotStore,
  setBridge: (String, Option[Json]) => IO[Unit],
  titleOf: String => IO[String],
  activateApi: (String, String, String, Option[String]) => IO[Either[String, (Int, String)]],
  localDeviceId: Option[String],
  selfUserIdRef: Ref[IO, Option[String]],
  statePath: Option[os.Path] = None,
  initialStates: Map[String, GroupBotActivateState] = Map.empty,
  nowMs: () => Long = () => System.currentTimeMillis()
):
  private val logger = NebflowLogger.forName("stand.group-bot")

  private val stateRef: Ref[IO, Map[String, GroupBotActivateState]] =
    Ref.unsafe[IO, Map[String, GroupBotActivateState]](initialStates)

  private def record(key: String, st: GroupBotActivateState): IO[Unit] =
    stateRef.modify(m => (m + (key -> st), m + (key -> st))).flatMap { next =>
      statePath.traverse_(p => GroupBotActivationEngine.saveState(p, next)).handleErrorWith { e =>
        logger.warn(s"group_bot_activate_state_save_failed: ${e.getMessage}")
      }
    }

  private def markFailed(key: String, base: GroupBotActivateState, reason: String): IO[GroupBotActivateState] =
    val failed = base.copy(status = GroupBotActivationEngine.StatusFailed, error = Some(reason))
    record(key, failed) *>
      logger.warn(
        s"group_bot_activate_failed conv=${base.conversationId} bot=${base.botId} attempts=${base.attempts} reason=$reason"
      ).as(failed)

  /**
   * 对账拍内的自动激活：候选 = `ownerUserId == page.selfUserId` ∧ `state == "approved"` ∧
   * 本地未过期 ∧ 本机存在该 `botId` 的 `BotRecord`（= 本机完成该 Bot 的本地绑定的前提）。
   * 每个候选：记录 activating → 本地预绑定（group + bridge）→ `activateApi` → 成功保留绑定并记
   * active（随后由 [[GroupBotSyncCycle]] 再对账一次）；失败回滚预绑定并记 failed（可 retry）。
   */
  def activateApproved(page: MyGroupBotsPage): IO[List[GroupBotActivateState]] =
    val now = nowMs()
    val candidates = page.bots.filter { r =>
      r.ownerUserId == page.selfUserId && r.state == "approved" && !GroupBotActivationEngine.isExpiredRow(r, now)
    }
    candidates.traverse(activateCandidate).map(_.flatten)

  private def activateCandidate(row: MyGroupBotRow): IO[Option[GroupBotActivateState]] =
    botStore.get(row.botId).flatMap {
      case None => IO.pure(None) // 本机没有该 Bot（非托管设备）⇒ 不调用 activate
      case Some(bot) =>
        val key = GroupBotActivationEngine.stateKey(row)
        val now = nowMs()
        stateRef.get.flatMap { states =>
          val prev = states.get(key)
          prev.filter(_.status == GroupBotActivationEngine.StatusActive) match
            // 已记录 active 但服务端名册页仍报 approved（服务端未落 / 陈旧页）：不重复调用，
            // 交给下一拍对账用新页判定，避免把已成功的绑定因 409 回滚。
            case Some(st) => IO.pure(Some(st))
            case None =>
              val attemptNo = prev.map(_.attempts).getOrElse(0) + 1
              val activating = GroupBotActivateState(
                conversationId = row.conversationId,
                ownerUserId = row.ownerUserId,
                botId = row.botId,
                status = GroupBotActivationEngine.StatusActivating,
                error = None,
                attempts = attemptNo,
                lastAttemptAtMs = now
              )
              record(key, activating) *>
                bindLocal(bot, row).flatMap {
                  case Left(err) =>
                    markFailed(key, activating, s"本地绑定失败：$err").map(Some(_))
                  case Right(_) =>
                    activateApi(row.conversationId, row.ownerUserId, row.botId, localDeviceId).flatMap {
                      case Right((code, body)) if code == 200 || code == 201 || code == 204 =>
                        val done = activating.copy(status = GroupBotActivationEngine.StatusActive, error = None)
                        record(key, done) *>
                          logger
                            .info(
                              s"group_bot_activated conv=${row.conversationId} bot=${row.botId} attempt=$attemptNo"
                            )
                            .as(Some(done))
                      case Right((code, body)) =>
                        rollbackLocal(bot, row) *>
                          markFailed(key, activating, GroupBotActivationEngine.readableReason(code, body)).map(Some(_))
                      case Left(err) =>
                        rollbackLocal(bot, row) *>
                          markFailed(key, activating, s"无法连接服务端：$err").map(Some(_))
                    }
                }
        }
    }

  /** 本地预绑定（与 `GroupBotReconciler` 同字段同写缝）：`BotRecord.group` + `bridges["neblink-group"]`。 */
  private def bindLocal(bot: BotRecord, row: MyGroupBotRow): IO[Either[String, Unit]] =
    titleOf(row.conversationId)
      .handleErrorWith(_ => IO.pure(row.conversationId))
      .flatMap { title =>
        val info = BotGroupInfo(
          conversationId = row.conversationId,
          title = title,
          displayName = row.displayName,
          joinedAt = row.createdAtMs,
          hostDeviceId = localDeviceId.orElse(row.hostDeviceId.map(_.trim).filter(_.nonEmpty))
        )
        botStore.setGroupBinding(bot.id, Some(info)).flatMap {
          case Left(err) => IO.pure(Left(err))
          case Right(updated) =>
            setBridge(
              updated.sessionId,
              Some(Json.obj("conversationId" -> row.conversationId.asJson, "title" -> title.asJson))
            ).handleErrorWith(e =>
              logger.warn(s"group_bot_activate_bridge_write_failed sid=${updated.sessionId}: ${e.getMessage}")
            ).as(Right(()))
        }
      }

  /** 激活失败回滚：只回滚本次为【本群】写下的预绑定（绑定在别的群则不动）。 */
  private def rollbackLocal(bot: BotRecord, row: MyGroupBotRow): IO[Unit] =
    val prev = bot.group
    val clear = prev.isEmpty || prev.exists(_.conversationId == row.conversationId)
    if clear then
      botStore
        .setGroupBinding(bot.id, None)
        .flatMap(r =>
          r match
            case Left(err) =>
              logger.warn(s"group_bot_activate_rollback_failed bot=${bot.id}: $err")
            case Right(updated) => setBridge(updated.sessionId, None)
        )
        .handleErrorWith(e => logger.warn(s"group_bot_activate_rollback_failed bot=${bot.id}: ${e.getMessage}"))
        .void
    else IO.unit

  /**
   * 手动重试（`POST /api/group-bots/activate`）：按本地名册行状态给出可读拒绝，或对
   * `approved` 行重跑「预绑定 → activate」。返回 `Right(state)` 仅当激活成功（`status=active`）
   * 或该行本就是 `active`；其余为 `Left(可读原因)`。
   */
  def retry(conversationId: String, botId: String): IO[Either[String, GroupBotActivateState]] =
    val now = nowMs()
    historyStore.listRosterGroupBots().flatMap {
      case Left(err) => IO.pure(Left(s"本地名册读取失败：${err.message}"))
      case Right(rows) =>
        selfUserIdRef.get.flatMap { selfOpt =>
          rows
            .find(r => r.conversationId == conversationId && r.botId == botId && selfOpt.forall(_ == r.ownerUserId)) match
            case None => IO.pure(Left("本地名册没有该 Bot（请等待对账刷新）"))
            case Some(r) =>
              if GroupBotActivationEngine.isExpiredRow(r, now) then
                IO.pure(Left("入群邀请已超过 7 天失效，请重新申请"))
              else
                r.state match
                  case "removed" => IO.pure(Left("该 Bot 已被移出群"))
                  case "pending" => IO.pure(Left("群主/管理员尚未批准（pending）"))
                  case "active" =>
                    val key = GroupBotActivationEngine.stateKey(r)
                    stateRef.get.map(_.get(key)).map {
                      case Some(st) => Right(st.copy(status = GroupBotActivationEngine.StatusActive, error = None))
                      case None =>
                        Right(
                          GroupBotActivateState(
                            r.conversationId,
                            r.ownerUserId,
                            r.botId,
                            GroupBotActivationEngine.StatusActive,
                            None,
                            0,
                            now
                          )
                        )
                    }
                  case "approved" =>
                    activateCandidate(r).flatMap {
                      case None => IO.pure(Left("本机没有该 Bot 的本地记录（非托管设备或已删除），无法激活"))
                      case Some(st) if st.status == GroupBotActivationEngine.StatusActive => IO.pure(Right(st))
                      case Some(st) => IO.pure(Left(st.error.getOrElse("激活失败")))
                    }
                  case other => IO.pure(Left(s"未知名册状态：$other"))
        }
    }

  /**
   * 本账号名下群 Bot 名册视图（`GET /api/group-bots/mine`）：一行一名册行，携带
   * `state` 与本地 `phase`（含 7 天失效同步的 `expired`）、本地 Bot 信息与激活状态/错误/重试面。
   */
  def readMine(): IO[Either[String, Json]] =
    val now = nowMs()
    historyStore.listRosterGroupBots().flatMap {
      case Left(err) => IO.pure(Left(s"本地名册读取失败：${err.message}"))
      case Right(rows) =>
        for
          bots <- botStore.list
          states <- stateRef.get
          self <- selfUserIdRef.get
          convIds = rows.map(_.conversationId).distinct
          titles <- convIds
            .traverse(c => titleOf(c).handleErrorWith(_ => IO.pure(c)).map(t => c -> t))
            .map(_.toMap)
          view = rows.map { r =>
            val key = GroupBotActivationEngine.stateKey(r)
            val phase = GroupBotActivationEngine.phaseOf(r, now)
            val localBot = bots.find(_.id == r.botId)
            val activation = states.get(key) match
              case Some(st) => st
              case None if phase == "active" =>
                GroupBotActivateState(
                  r.conversationId,
                  r.ownerUserId,
                  r.botId,
                  GroupBotActivationEngine.StatusActive,
                  None,
                  0,
                  0L
                )
              case None =>
                GroupBotActivateState(
                  r.conversationId,
                  r.ownerUserId,
                  r.botId,
                  GroupBotActivationEngine.StatusIdle,
                  None,
                  0,
                  0L
                )
            Json.obj(
              "conversationId" -> r.conversationId.asJson,
              "title" -> titles.getOrElse(r.conversationId, r.conversationId).asJson,
              "ownerUserId" -> r.ownerUserId.asJson,
              "botId" -> r.botId.asJson,
              "displayName" -> r.displayName.asJson,
              "state" -> r.state.asJson,
              "phase" -> phase.asJson,
              "hostDeviceId" -> r.hostDeviceId.map(_.asJson).getOrElse(Json.Null),
              "createdAtMs" -> r.createdAtMs.asJson,
              "removedBy" -> r.removedBy.map(_.asJson).getOrElse(Json.Null),
              "canActivate" -> (phase == "approved" && localBot.isDefined && !states
                .get(key)
                .exists(_.status == GroupBotActivationEngine.StatusActive)).asJson,
              "localBot" -> Json.obj(
                "exists" -> localBot.isDefined.asJson,
                "name" -> localBot.map(_.name.asJson).getOrElse(Json.Null),
                "sessionId" -> localBot.map(_.sessionId.asJson).getOrElse(Json.Null)
              ),
              "activation" -> GroupBotActivationEngine.stateJson(activation)
            )
          }
          out = Json.obj(
            "selfUserId" -> self.map(_.asJson).getOrElse(Json.Null),
            "generatedAtMs" -> now.asJson,
            "bots" -> Json.fromValues(view)
          )
        yield Right(out)
    }

end GroupBotActivationEngine

/**
 * 群 Bot 同步循环（批4 项5）：把「对账 → 激活 → 再对账」收敛为单一入口 `runOnce`，
 * 由 60s 周期拍与前端 `group_bot_changed` / `group_bot_invite` 推送触发的即时拍共用。
 * CAS 防并发：上一拍未结束时新拍直接跳过（不排队、不叠加）。
 */
final class GroupBotSyncCycle(
  reconcileOnce: IO[Unit],
  fetchPage: IO[Either[String, MyGroupBotsPage]],
  activation: GroupBotActivationEngine,
  broadcast: Json => IO[Unit]
):
  private val logger = NebflowLogger.forName("stand.group-bot")
  private val running: Ref[IO, Boolean] = Ref.unsafe[IO, Boolean](false)

  def runOnce: IO[Unit] =
    running.modify(cur => if cur then (true, false) else (true, true)).flatMap {
      case false => IO.unit
      case true =>
        val work =
          reconcileOnce.handleErrorWith(e =>
            logger.warn(s"group_bot_sync_reconcile_failed: ${e.getMessage}")
          ) *>
            fetchPage.flatMap {
              case Left(err) => logger.info(s"group_bot_sync_degraded reason=$err")
              case Right(page) =>
                activation.activateApproved(page).flatMap { states =>
                  val after =
                    if states.exists(_.status == GroupBotActivationEngine.StatusActive) then
                      reconcileOnce.handleErrorWith(e =>
                        logger.warn(s"group_bot_sync_reconcile_failed: ${e.getMessage}")
                      )
                    else IO.unit
                  after *> states.traverse_(s =>
                    broadcast(GroupBotSyncCycle.stateChangedFrame(s)).handleErrorWith(_ => IO.unit)
                  )
                }
            }
        work.guarantee(running.set(false))
    }

  /** 手动重试（`POST /api/group-bots/activate`）：成功后顺带再对账一次并把状态变化外推。 */
  def retry(conversationId: String, botId: String): IO[Either[String, GroupBotActivateState]] =
    activation.retry(conversationId, botId).flatTap {
      case Right(st) if st.status == GroupBotActivationEngine.StatusActive =>
        reconcileOnce.handleErrorWith(_ => IO.unit) *>
          broadcast(GroupBotSyncCycle.stateChangedFrame(st)).handleErrorWith(_ => IO.unit)
      case Right(st) =>
        broadcast(GroupBotSyncCycle.stateChangedFrame(st)).handleErrorWith(_ => IO.unit)
      case Left(_) => IO.unit
    }

  def readMine(): IO[Either[String, Json]] = activation.readMine()

end GroupBotSyncCycle

object GroupBotSyncCycle:

  /** 状态翻转帧（广播给所有 WS 客户端；无 sessionId ⇒ 不会被 hub agent 事件 listener 误派发）。 */
  def stateChangedFrame(st: GroupBotActivateState): Json =
    Json.obj(
      "type" -> "groupBotStateChanged".asJson,
      "conversationId" -> st.conversationId.asJson,
      "ownerUserId" -> st.ownerUserId.asJson,
      "botId" -> st.botId.asJson,
      "status" -> st.status.asJson,
      "error" -> st.error.map(_.asJson).getOrElse(Json.Null)
    )

end GroupBotSyncCycle
