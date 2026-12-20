/* 从 RestApiRoutes 迁出(行为保持重构,2026-09-24)。 */
package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.{BotStore, SessionStore}
import nebflow.shared.UiMessage
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

/**
 * 会话域(sessions,F 步 2026-09-24):原 RestApiRoutes.routes 巨型 match 的
 * /sessions 全族 case(同步 turn / 列表 / 历史 / 建 / 删)逐字迁入,行为保持;
 * 经 RestApiRoutes.routes 级联挂载,各臂首段路径字面量与其余域互不重叠。
 */
private[gateway] object SessionRoutes:

  /**
   * P1-2（2026-12-16 大数据断链批）：REST 历史腿单页响应字节上限。与 WS 历史腿
   * 默认页预算对齐（512 KiB）；超限时裁掉最旧消息并推进 `offset`（保留最新尾部），
   * 加性字段 `truncated`/`byteCap` 回显。`latest` 与普通分页均受限；本地直连
   * `limit=all/0` 批量导出面不受此限（但隧道来源的 `limit=all/0` 被拒，见路由）。
   */
  private[gateway] val HistoryResponseByteCap: Int = WsSessionChatHandlers.DefaultHistoryMaxBytes

  private def jsonUtf8Bytes(j: Json): Long =
    j.noSpaces.getBytes(java.nio.charset.StandardCharsets.UTF_8).length.toLong

  private[gateway] def trimHistoryMessagesToBytes(
    messages: List[UiMessage],
    capBytes: Int
  ): (List[UiMessage], Int) =
    if messages.isEmpty || capBytes <= 0 then (messages, 0)
    else
      val sizes = messages.map(m => jsonUtf8Bytes(m.asJson))
      var total = sizes.sum
      var dropCount = 0
      while dropCount < messages.size - 1 && total > capBytes.toLong do
        total -= sizes(dropCount)
        dropCount += 1
      if dropCount == 0 then (messages, 0)
      else (messages.drop(dropCount), dropCount)

  def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    import ctx.*
    HttpRoutes.of[IO] {
      // Headless synchronous turn (P0 benchmark): send user text into a session
      // and block until the turn completes, returning the final assistant
      // message and tool trace. Logic lives in TurnEndpoint (testable);
      // this route adds auth + session validation.
      case req @ POST -> Root / "sessions" / sessionId / "turn" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val content = body.hcursor.downField("content").as[String].getOrElse("")
            val timeoutSec =
              body.hcursor.downField("timeoutSec").as[Int].getOrElse(1800).min(7200).max(1)
            if content.isEmpty then BadRequest(Json.obj("error" -> "content is required".asJson))
            else
              sessionStore.getSessionMeta(sessionId).flatMap {
                case None => NotFound(Json.obj("error" -> s"session not found: $sessionId".asJson))
                case Some(_) =>
                  TurnEndpoint.gated(sessionId) {
                    TurnEndpoint.runTurn(
                      wsHub,
                      sessionStore,
                      wsRoutes.dispatchHeadlessTurn,
                      sessionId,
                      content,
                      timeoutSec
                    )
                  }
              }
            end if
          }
        }

      // Session list. `includeUnindexed=1` (search scope) unions in on-disk-only
      // .ui.json sessions that never enter the index. The sidebar consumes this
      // endpoint WITHOUT the param and must stay index-only — that isolation is
      // the reason this is a query param.
      //
      // 会话搜索范围收窄批（2026-11-01，作者 17:29 令「主 agent 的聊天记录搜索只搜
      // 主会话，后台 agent 产生的消息一条不出」）：`includeUnindexed=1` 现在只返回
      // **主会话**（listSearchScopeSessions——判据单点 = SessionScope），后台 agent
      // 族（delegate/subtask/subagent/workflow/node/dispatcher/external/dag）一条
      // 不进。旧全扫引擎（chatSearch.js 的 fetchSessionList → 逐会话 history）因此
      // 与索引引擎（/api/search/chat）自动同一范围，前端零事后剔除。
      //
      // `includeBgAgents=1` 是**显式取全量**的旧形态口子（仅 bg-agent / flow 弹窗
      // 需要看自己的家族）：`includeUnindexed=1&includeBgAgents=1` ⇒ 旧的全量并集。
      case req @ GET -> Root / "sessions" =>
        withAuth(req) {
          val includeUnindexed = req.params.get("includeUnindexed").contains("1")
          val includeBgAgents = req.params.get("includeBgAgents").contains("1")
          val list =
            if includeUnindexed && includeBgAgents then sessionStore.listSessionsIncludeUnindexed
            else if includeUnindexed then sessionStore.listSearchScopeSessions
            else sessionStore.listSessions
          list.flatMap { sessions =>
            sessionStore.getActiveId.flatMap { activeId =>
              // 出口 overlay：逐会话 `safetyMode` 输出**有效档位** = 应用级全局持久值
              // （permshield S1 后已无会话覆盖面）。与 WS 出口共用同一个 helper——
              // CLI/QA 据此读到的是实际生效的档位，而不是 `_index.json` 的遗留值。
              sharedResources.overlaySessionList(sessions).flatMap { sessionsJson =>
                Ok(Json.obj("sessions" -> sessionsJson, "activeId" -> activeId.asJson))
              }
            }
          }
        }

      // #5140: soft-deleted conversations (archive panel's "Recently deleted" section).
      case req @ GET -> Root / "sessions" / "deleted" =>
        withAuth(req) {
          sessionStore.listDeletedSessions.flatMap { deleted =>
            sharedResources.overlaySessionList(deleted).flatMap { sessionsJson =>
              Ok(
                Json.obj(
                  "sessions" -> sessionsJson,
                  "ttlMs" -> nebflow.core.SessionStore.deletedTtlMs.asJson,
                  "ttlDays" -> nebflow.core.SessionStore.deletedTtlDays.asJson
                )
              )
            }
          }
        }

      // Session history — **paged** (手机面板卡顿修复批 2026-11-21 · 根因二b).
      //
      // 修前本腿写死 `getUiMessages(sessionId, 0, 0)`（`limit=0` = 不限量）⇒ 客户端
      // 传 `?limit=50` 与不传**字节完全相同**（实测 10 991 449B / 1600+ 条），前端
      // 只能整取后自己切页（chatSearch.js `fetchHistory` 头注自陈「backend ignores
      // unknown params today」）。超长会话在手机隧道腿上就是每开一次搜一次拉 11MB。
      //
      // 现按 WS 历史腿**同一档**归一（`WsSessionChatHandlers.clampHistoryLimit`：
      // 缺省 50、上限 500、坏值不惩罚）——两条历史读面单一口径，不新增第二套页码语义。
      //   · `limit` 缺席 ⇒ [[DefaultHistoryPage]]（**行为变更**：修前是「全部」）；
      //     要全量的旧消费方显式传 `limit=all`（或 `0`），这两者是本腿的显式
      //     「不限量」拼写，与 clampHistoryLimit 的 `<=0 → 默认` 故意分叉：REST 腿
      //     的历史消费方里有整表扫描用途（导出/索引重建），不能把它们静默截断。
      //   · `offset` 缺席 ⇒ 0（正向分页起点，与 `SessionStore.getUiMessages` 同义）。
      //   · 应答**只增不减**：`messages`/`total`/`sessionId` 三键逐字保留，新增
      //     `offset`/`limit`/`hasMore` 三键（加宽纪律，旧前端零改动可用）。
      case req @ GET -> Root / "sessions" / sessionId / "history" =>
        withAuth(req) {
          val rawLimit = req.params.get("limit")
          // `limit=all` / `limit=0` = this leg's explicit "no limit" spelling (bulk
          // readers: export, index rebuild). Everything else normalizes through the
          // WS leg's own clamp — one paging vocabulary, not two.
          val unlimited = rawLimit.exists(v => v == "all" || v.trim == "0")
          val viaTunnel = nebflow.shared.TunnelOriginMark.isMarked(req)
          // P1-2（2026-12-16）：`limit=all/0` 不得经隧道拉整表（一次 10MB+ 响应打爆
          // 弱网隧道/浏览器）；本地直连批量读面保持原样。经隧道时显式 400，前端走分页。
          if unlimited && viaTunnel then
            BadRequest(
              Json.obj(
                "error" -> "limit_unbounded_rejected".asJson,
                "message" -> "limit=all / limit=0 is not served across the relay tunnel; paginate with limit<=500".asJson,
                "maxLimit" -> WsSessionChatHandlers.MaxHistoryPage.asJson
              )
            )
          else
            val latest = req.params.get("latest").contains("true")
            val limit =
              if latest then math.max(1, math.min(rawLimit.flatMap(_.toIntOption).getOrElse(500), 500))
              else if unlimited then 0
              else WsSessionChatHandlers.clampHistoryLimit(rawLimit.flatMap(_.toIntOption))
            val offset =
              if latest then -1 else req.params.get("offset").flatMap(_.toIntOption).filter(_ >= 0).getOrElse(0)
            // 裁定 ⑥（#5317 B2）：REST 历史口与 WS 共用全局序号（归档段 + 活跃窗口），
            // `total = archivedCount + windowLen`；旧字段语义/字节裁剪规则不变，新增
            // 的归档元数据字段为增量（旧客户端忽略即可）。
            val pageIo: IO[(List[UiMessage], Int, Int, SessionStore.HistoryMeta)] =
              if latest then
                sessionStore.getHistoryPageWithMeta(sessionId, limit, None).map { r =>
                  val meta = SessionStore.HistoryMeta(
                    r.total,
                    r.archivedCount,
                    r.lostBefore,
                    r.lostBeforeUnknown,
                    r.windowBaseOrdinal,
                    r.archiveDegraded
                  )
                  (r.messages, r.total, r.offset, meta)
                }
              else
                sessionStore.getHistoryRangeWithMeta(sessionId, offset, limit).map { case (msgs, meta) =>
                  (msgs, meta.total, math.min(offset, meta.total), meta)
                }
            pageIo.flatMap { case (messages, total, start0, meta) =>
              val (kept, dropped) =
                if unlimited then (messages, 0) // 本地直连批量导出面：保持不限量
                else trimHistoryMessagesToBytes(messages, HistoryResponseByteCap)
              val start = start0 + dropped
              val returned = kept.size
              Ok(
                Json.obj(
                  "messages" -> kept.asJson,
                  "total" -> total.asJson,
                  "sessionId" -> sessionId.asJson,
                  "latestApplied" -> latest.asJson,
                  "offset" -> start.asJson,
                  "limit" -> limit.asJson,
                  "hasMore" -> (start + returned < total).asJson,
                  "truncated" -> (dropped > 0).asJson,
                  "byteCap" -> HistoryResponseByteCap.asJson,
                  "archivedCount" -> meta.archivedCount.asJson,
                  "lostBefore" -> meta.lostBefore.fold(Json.Null)(_.asJson),
                  "lostBeforeUnknown" -> meta.lostBeforeUnknown.asJson,
                  "windowBaseOrdinal" -> meta.windowBaseOrdinal.asJson,
                  "archiveDegraded" -> meta.archiveDegraded.asJson
                )
              )
            }
        }

      // On-demand fileChanges diff lookup (WS historyPage / injected frames omit
      // heavy `diffText` bodies by default; clicking a file fetches its full diff
      // from `.ui.json` over HTTP GET).
      case req @ GET -> Root / "sessions" / sessionId / "file-changes" =>
        withAuth(req) {
          val pathOpt = req.params.get("path").map(_.trim).filter(_.nonEmpty)
          val nodeIdOpt = req.params.get("nodeId").map(_.trim).filter(_.nonEmpty)
          val generatedAtOpt = req.params.get("generatedAt").flatMap(_.trim.toLongOption)
          val timestampOpt = req.params.get("timestamp").flatMap(_.trim.toLongOption)
          queryFileChanges(sessionStore, sessionId, pathOpt, nodeIdOpt, generatedAtOpt, timestampOpt).flatMap {
            case Right(json) => Ok(json)
            case Left(errJson) => NotFound(errJson)
          }
        }

      // 按牌取原消息（msgchip 批 2026-11-01，作者令「消息身份牌系统升级」取数腿）：
      // **只读**端点——前端聊天气泡里的短名牌 chip（{{msg:sid8-seq6|短名}} 渲染形态）
      // 点击弹小窗时，跨会话/后台 agent 的牌经此按牌号取映射全文。同会话优先前端
      // 本地查（会话消息已在内存），本端点是权威回退腿；映射缺失/畸形牌面 = 404
      // `found:false`（前端降级「原消息不可达」，不崩）。入参 = 裸核心 sid8-seq6
      // （也容忍完整牌面，registry.lookup 单点剥形）。铸牌零涉入（纯读内存索引，
      // 惰性装载与消解同缝）。
      case req @ GET -> Root / "sessions" / "msg-token" / tokenId =>
        withAuth(req) {
          sharedResources.msgTokens.lookup(tokenId).flatMap {
            case None =>
              NotFound(Json.obj("found" -> false.asJson, "token" -> tokenId.asJson))
            case Some(m) =>
              val base = Json.obj(
                "found" -> true.asJson,
                "token" -> m.token.asJson,
                "sessionId" -> m.sessionId.asJson,
                "ts" -> m.ts.asJson,
                "text" -> m.text.asJson
              )
              sessionStore.getSessionMeta(m.sessionId).flatMap {
                case Some(meta) => Ok(base.deepMerge(Json.obj("sessionName" -> meta.name.asJson)))
                case None => Ok(base.deepMerge(Json.obj("sessionName" -> "".asJson)))
              }
          }
        }

      case req @ POST -> Root / "sessions" / sessionId / "handoff" / "select" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val cur = body.hcursor
            val handoffId = cur.downField("handoffId").as[String].getOrElse("")
            val targetBotId = cur.downField("targetBotId").as[String].getOrElse("")
            val taskTitle = cur.downField("taskTitle").as[String].getOrElse("")
            val taskDetail = cur.downField("taskDetail").as[String].getOrElse("")
            val contextRefs = cur.downField("contextRefs").as[List[Json]].getOrElse(Nil)
            nebflow.core.tools.BotHandoff
              .confirmSelection(
                sessionId = sessionId,
                handoffId = handoffId,
                targetBotId = targetBotId,
                taskTitle = taskTitle,
                taskDetail = taskDetail,
                contextRefs = contextRefs,
                sessionStore = sessionStore
              )
              .flatMap {
                case nebflow.core.tools.BotHandoff.SelectionOutcome
                      .Delivered(hid, botId, botName, deliveredAt, receipt) =>
                  wsHub
                    .broadcast(
                      Json.obj(
                        "type" -> "handoffReceipt".asJson,
                        "sessionId" -> sessionId.asJson,
                        "handoffId" -> hid.asJson,
                        "receipt" -> receipt
                      )
                    )
                    .handleError(_ => ()) *>
                    Ok(
                      Json.obj(
                        "status" -> "delivered".asJson,
                        "handoffId" -> hid.asJson,
                        "selectedBotId" -> botId.asJson,
                        "selectedBotName" -> botName.asJson,
                        "deliveredAt" -> deliveredAt.asJson,
                        "receipt" -> receipt
                      )
                    )
                case nebflow.core.tools.BotHandoff.SelectionOutcome
                      .AlreadyConsumed(hid, botIdOpt, botNameOpt, atOpt) =>
                  Conflict(
                    Json.obj(
                      "error" -> "already_consumed".asJson,
                      "handoffId" -> hid.asJson,
                      "selectedBotId" -> botIdOpt.asJson,
                      "selectedBotName" -> botNameOpt.asJson,
                      "deliveredAt" -> atOpt.asJson
                    )
                  )
                case nebflow.core.tools.BotHandoff.SelectionOutcome.NotFound(msg) =>
                  NotFound(Json.obj("error" -> msg.asJson))
                case nebflow.core.tools.BotHandoff.SelectionOutcome.Failed(msg) =>
                  BadRequest(Json.obj("error" -> msg.asJson))
              }
          }
        }

      // Create session
      case req @ POST -> Root / "sessions" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val agentName = body.hcursor.downField("agentName").as[Option[String]].getOrElse(None)
            val folderId = body.hcursor.downField("folderId").as[Option[String]].getOrElse(None)
            val sessionKind = body.hcursor.downField("sessionKind").as[Option[String]].getOrElse(None)
            // bound-temp-session standard §2: optional bound object for a temp session.
            val boundTarget =
              body.hcursor.downField("boundTarget").as[Option[nebflow.shared.BoundTarget]].toOption.flatten
            val rawName = body.hcursor.downField("name").as[String].toOption.map(_.trim).filter(_.nonEmpty)
            // Naming (§3): a bound session without an explicit name gets `<verb> · <name>`.
            val name = rawName.getOrElse(
              boundTarget.map(_.displaySessionName).getOrElse("New Session")
            )
            // 宠物形象 B1：可选**目标 Bot**。归属仍走 `SessionMeta.botId` 这一条既有
            // 语义（写腿 = promoteToBotSession），不新造归属；`sessionKind` 原样保留
            // ⇒ `{"sessionKind":"temp","botId":"x"}` 得到 kind=temp + botId=x。
            val targetBotId =
              body.hcursor.downField("botId").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
            // 2026-09-12 权限全局单一权威源（设计 §10 #16 / §13 #13）：**不再把全局档位
            // 写进会话 meta**。新会话的**有效档位** = 全局值，由 resolver（覆盖 ?? 全局）
            // 保证，与盘上键无关 —— 此前把全局值写进 meta 正是"会话各自持有权威档位"的
            // 承载面（索引损坏恢复路径把顶档写回落盘 ⇒ R1/T-2）。
            val createSessionIO = sessionStore.createSession(
              name,
              agentName = agentName,
              folderId = folderId,
              sessionKind = sessionKind,
              boundTarget = boundTarget
            )
            targetBotId match
              case None => createSessionIO.flatMap(meta => Ok(meta.asJson))
              case Some(target) =>
                BotStore.default.get(target).flatMap {
                  case None =>
                    // 不静默建一个无归属会话：目标 Bot 不存在 ⇒ 可读错误。
                    BadRequest(Json.obj("error" -> s"Bot not found: $target".asJson))
                  case Some(_) =>
                    createSessionIO
                      .flatMap(meta =>
                        sessionStore
                          .promoteToBotSession(meta.id, target, sessionKind = sessionKind)
                          .map(_.getOrElse(meta))
                      )
                      .flatMap(meta => Ok(meta.asJson))
                }
          }
        }

      // Archive session (persist to sessions/_index.json + broadcast to connected clients)
      case req @ POST -> Root / "sessions" / sessionId / "archive" =>
        withAuth(req) {
          sessionStore.setSessionArchived(sessionId, archived = true).flatMap {
            case None => NotFound(Json.obj("error" -> s"session not found: $sessionId".asJson))
            case Some(meta) =>
              val payload = Json.obj(
                "type" -> "sessionArchiveChanged".asJson,
                "sessionId" -> sessionId.asJson,
                "archived" -> true.asJson,
                "archivedAt" -> meta.archivedAt.asJson
              )
              wsHub.broadcast(payload).handleError(_ => ()) *>
                Ok(
                  Json.obj(
                    "ok" -> true.asJson,
                    "sessionId" -> sessionId.asJson,
                    "archived" -> true.asJson,
                    "archivedAt" -> meta.archivedAt.asJson
                  )
                )
          }
        }

      // Unarchive session (persist to sessions/_index.json + broadcast to connected clients)
      case req @ POST -> Root / "sessions" / sessionId / "unarchive" =>
        withAuth(req) {
          sessionStore.setSessionArchived(sessionId, archived = false).flatMap {
            case None => NotFound(Json.obj("error" -> s"session not found: $sessionId".asJson))
            case Some(_) =>
              val payload = Json.obj(
                "type" -> "sessionArchiveChanged".asJson,
                "sessionId" -> sessionId.asJson,
                "archived" -> false.asJson,
                "archivedAt" -> Json.Null
              )
              wsHub.broadcast(payload).handleError(_ => ()) *>
                Ok(
                  Json.obj(
                    "ok" -> true.asJson,
                    "sessionId" -> sessionId.asJson,
                    "archived" -> false.asJson,
                    "archivedAt" -> Json.Null
                  )
                )
          }
        }

      // #5140: restore a soft-deleted session back into the normal session list.
      case req @ POST -> Root / "sessions" / sessionId / "restore" =>
        withAuth(req) {
          sessionStore.restoreSession(sessionId).flatMap {
            case None => NotFound(Json.obj("error" -> s"session not found: $sessionId".asJson))
            case Some(meta) =>
              val payload = Json.obj(
                "type" -> "sessionRestored".asJson,
                "sessionId" -> sessionId.asJson,
                "restoredAt" -> System.currentTimeMillis().asJson
              )
              wsHub.broadcast(payload).handleError(_ => ()) *>
                sharedResources.overlaySessionList(List(meta)).flatMap { sessionsJson =>
                  val sessionJson = sessionsJson.asArray.flatMap(_.headOption).getOrElse(meta.asJson)
                  Ok(
                    Json.obj(
                      "ok" -> true.asJson,
                      "sessionId" -> sessionId.asJson,
                      "restored" -> true.asJson,
                      "session" -> sessionJson
                    )
                  )
                }
          }
        }

      // Mark session unread (persist to sessions/_index.json + broadcast to connected clients)
      case req @ POST -> Root / "sessions" / sessionId / "unread" =>
        withAuth(req) {
          sessionStore.setSessionUnread(sessionId, unread = true).flatMap {
            case None => NotFound(Json.obj("error" -> s"session not found: $sessionId".asJson))
            case Some(_) =>
              val payload = Json.obj(
                "type" -> "sessionUnreadChanged".asJson,
                "sessionId" -> sessionId.asJson,
                "hasUnread" -> true.asJson
              )
              wsHub.broadcast(payload).handleError(_ => ()) *>
                Ok(Json.obj("ok" -> true.asJson, "sessionId" -> sessionId.asJson, "hasUnread" -> true.asJson))
          }
        }

      // Mark session read (persist to sessions/_index.json + broadcast to connected clients)
      case req @ POST -> Root / "sessions" / sessionId / "read" =>
        withAuth(req) {
          sessionStore.setSessionUnread(sessionId, unread = false).flatMap {
            case None => NotFound(Json.obj("error" -> s"session not found: $sessionId".asJson))
            case Some(_) =>
              val payload = Json.obj(
                "type" -> "sessionUnreadChanged".asJson,
                "sessionId" -> sessionId.asJson,
                "hasUnread" -> false.asJson
              )
              wsHub.broadcast(payload).handleError(_ => ()) *>
                Ok(Json.obj("ok" -> true.asJson, "sessionId" -> sessionId.asJson, "hasUnread" -> false.asJson))
          }
        }

      // Clear session messages/history without deleting the session itself
      case req @ DELETE -> Root / "sessions" / sessionId / "messages" =>
        withAuth(req) {
          sessionStore.getSessionMeta(sessionId).flatMap {
            case None => NotFound(Json.obj("error" -> s"session not found: $sessionId".asJson))
            case Some(_) =>
              sessionStore.clearSessionHistory(sessionId) *>
                wsHub.broadcast(
                  Json.obj(
                    "type" -> "sessionHistoryCleared".asJson,
                    "sessionId" -> sessionId.asJson
                  )
                ) *>
                Ok(Json.obj("ok" -> true.asJson, "sessionId" -> sessionId.asJson))
          }
        }

      // Delete session (#5140: soft-delete by default, `?permanent=1` purges now)
      case req @ DELETE -> Root / "sessions" / sessionId =>
        withAuth(req) {
          // 2026-09-13（permshield S1）：此处原为"清该会话的内存权限覆盖条目"。覆盖层
          // 删除后档位是应用级的 ⇒ 删除会话**不得**（也无从）改动档位，本清理点移除。
          if req.params.get("permanent").contains("1") then
            sessionStore.deleteSession(sessionId) *>
              Ok(Json.obj("deleted" -> true.asJson, "permanent" -> true.asJson))
          else
            sessionStore.softDeleteSession(sessionId).flatMap {
              case None => Ok(Json.obj("deleted" -> true.asJson, "softDeleted" -> false.asJson))
              case Some(meta) =>
                val payload = Json.obj(
                  "type" -> "sessionDeleted".asJson,
                  "sessionId" -> sessionId.asJson,
                  "deletedAt" -> meta.deletedAt.asJson,
                  "ttlMs" -> nebflow.core.SessionStore.deletedTtlMs.asJson
                )
                wsHub.broadcast(payload).handleError(_ => ()) *>
                  Ok(
                    Json.obj(
                      "deleted" -> true.asJson,
                      "softDeleted" -> true.asJson,
                      "deletedAt" -> meta.deletedAt.asJson,
                      "ttlMs" -> nebflow.core.SessionStore.deletedTtlMs.asJson
                    )
                  )
            }
        }

    }
  end routes

  private[gateway] def queryFileChanges(
    sessionStore: nebflow.core.SessionStore,
    sessionId: String,
    pathOpt: Option[String],
    nodeIdOpt: Option[String],
    generatedAtOpt: Option[Long],
    timestampOpt: Option[Long]
  ): IO[Either[Json, Json]] =
    sessionStore.findFileChanges(sessionId, nodeIdOpt, generatedAtOpt, timestampOpt).map {
      case None =>
        Left(Json.obj("found" -> false.asJson, "error" -> "fileChanges not found".asJson))
      case Some(fc) =>
        pathOpt match
          case None =>
            Right(Json.obj("found" -> true.asJson, "sessionId" -> sessionId.asJson, "fileChanges" -> fc))
          case Some(targetPath) =>
            val files = fc.hcursor.downField("files").as[List[Json]].getOrElse(Nil)
            files.find(_.hcursor.get[String]("path").toOption.contains(targetPath)) match
              case Some(fileJson) =>
                Right(
                  Json.obj(
                    "found" -> true.asJson,
                    "sessionId" -> sessionId.asJson,
                    "nodeId" -> fc.hcursor.get[String]("nodeId").toOption.asJson,
                    "generatedAt" -> fc.hcursor.get[Long]("generatedAt").toOption.asJson,
                    "file" -> fileJson
                  )
                )
              case None =>
                Left(
                  Json.obj(
                    "found" -> false.asJson,
                    "error" -> s"file not found in fileChanges: $targetPath".asJson,
                    "path" -> targetPath.asJson
                  )
                )
    }

end SessionRoutes
