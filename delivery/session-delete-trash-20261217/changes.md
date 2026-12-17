# Changes — #5140

## Backend

- `src/main/scala/nebflow/shared/SessionMeta.scala`：`deletedAt: Option[Long]` 置末追加；
  Encoder 仅 `Some` 时写 `deletedAt`；Decoder 缺省 `None`（老 `_index.json` 零迁移）。
- `src/main/scala/nebflow/core/SessionStore.scala`：
  - TTL 常量/配置：`DefaultDeletedTtlDays = 7`、`MillisPerDay`、`DeleteTtlSystemProperty =
    "nebflow.session.deleteTtlDays"`、`deletedTtlDays`（>=1）、`deletedTtlMs`。
  - `listSessions` 过滤 `deletedAt.isEmpty`；新增 `listDeletedSessions`（按 `deletedAt` 降序）。
  - `listSessionsIncludeUnindexed` 用全量 index id（含已删除）排除盘上 `.ui.json`，防复活。
  - `listSessionsByAgent` / `getActiveMeta` / `getSessionMeta` / `switchSession` /
    `ensureAgentSession` / `setSessionArchived` 忽略已删除会话。
  - `loadFromIndex`：active 校验与默认选取只看未删除会话；全部软删时保留已删条目并新建默认会话。
  - `deleteSessionData` 选新 active 时只从未删除会话中选。
  - 新增 `softDeleteSession(id, nowMs)`：写 `deletedAt`，清 `archived`/`archivedAt`/`hasUnread`，
    active 时按同 agent 迁移 activeId；保留磁盘文件；`TurnStateStore.clear` + `saveIndex`。
  - 新增 `restoreSession(id)`：清 `deletedAt` 并 `saveIndex`。
  - 新增 `purgeExpiredDeleted(nowMs, ttlMs)`：`nowMs - deletedAt >= ttlMs` 才清；
    bot 会话 `clearSessionHistoryData` 后清 `deletedAt`（保留 `SessionMeta`/botId 绑定）；
    其它会话 `deleteSessionData` 物理清理（session json/ui/sidecar/uploads/tool-results/
    msg-tokens/tasks，无孤儿）。
- `src/main/scala/nebflow/service/SessionService.scala`：新增 `softDeleteSession` /
  `restoreSession` / `listDeletedSessions` / `purgeExpiredDeleted`；`batchDeleteSessions` 改软删。
- `src/main/scala/nebflow/gateway/SessionRoutes.scala`：
  - 新增 `GET /sessions/deleted` → `{sessions, ttlMs, ttlDays}`（overlay 后）。
  - 新增 `POST /sessions/:id/restore` → `{ok, sessionId, restored, session}`，广播 `sessionRestored`。
  - `DELETE /sessions/:id` 默认软删并广播 `sessionDeleted {sessionId, deletedAt, ttlMs}`；
    `?permanent=1` 保持物理删除；未知/已删保持 200 幂等。
- `src/main/scala/nebflow/gateway/WsSessionChatHandlers.scala`：`handleDeleteSession` /
  `handleBatchDeleteSessions` 改调 `softDeleteSession`（保留 delegate/buffer/rootAgent 清理）。
- `src/main/scala/nebflow/gateway/GatewayMain.scala`：boot 链新增 `sessionTrashTtlSweep`（接在
  `delegateTtlSweep` 后），并启动每小时循环清理（失败只 WARN）。

## Frontend

- `src/main/resources/web/js/messages.js`：
  - 新增 `deletedSessions` / `deletedTtlMs` / `deletedSessionsLoaded` 状态与
    `refreshDeletedSessions()`（GET `/api/sessions/deleted`，设备作用域守卫）。
  - `setArchiveViewOpen(true)` 触发拉取；`rosterSignature` 纳入 trash 状态。
  - 归档分支在已归档行（或归档空态）之后追加 `.fm-deleted-section`（最底部），
    行含名称、剩余时间（`剩余 N 天` / `剩余 N 小时` / `即将删除`）、`恢复` 按钮；
    仅有成功加载后的空列表才显示 `暂无已删除会话`。
  - `restoreDeletedSession(id)`：POST restore → 移出已删列表、合并回 `state.sessions`、
    `writeBotSessionsSnapshot`、`renderList`、发送 `listSessions`、刷新预览。
  - 删除流改调 `deleteConversationSession(cur.id)`（bot 与 temp 统一软删）。
  - WS 新增 `sessionDeleted` / `sessionRestored` 处理；`sessionList` 在归档视图打开时刷新已删列表。
  - `getBotAndTempSessions` / `writeBotSessionsSnapshot` 过滤带 `deletedAt` 的会话。
- `src/main/resources/web/js/botMode.js`：删除 `clearBotSessionHistory`（无调用者）与
  `deleteTempSession`，替换为 `deleteConversationSession(sessionId)`（DELETE `/api/sessions/:id`，
  清未读/缓存、从 state.sessions 过滤、active 时 `returnToMainSession()`）。
- `src/main/resources/web/js/components/convSwipeActions.js`：bot/temp 删除确认文案改用
  i18n 键 `messages.trashDeleteBotTitle/Desc`、`messages.trashDeleteTempTitle/Desc`。
- `src/main/resources/web/js/locales/zh-CN.js` / `en.js`：新增 `messages.trash*` 9 个键（zh/en 对称）。
- `src/main/resources/web/js/ws.js`：`sessionDeleted` / `sessionRestored` 加入 `GLOBAL_MSG_TYPES`。
- `src/main/resources/web/css/botMode.css`：`.fm-deleted-section` / `.fm-deleted-header` /
  `.fm-deleted-row` / `.fm-deleted-restore` / `.fm-deleted-empty`（仅用现有 token，无 inline style）。

## Tests / artifacts

- `src/test/scala/nebflow/gateway/session/SessionDeleteTrashSpec.scala`（8 用例：codec、TTL 默认/
  可配、软删隐藏/保留文件/重启持久、unindexed 不复活、active 迁移、恢复、TTL 边界物理清理、
  bot 会话保留 meta）。
- `src/test/scala/nebflow/gateway/SessionDeleteTrashRoutesSpec.scala`（2 用例：软删/列表/恢复/
  永久删/幂等）。
- `tests/session-delete-trash-archive.spec.mjs`（17 断言：归档面板底部已删除区、剩余时间、恢复、
  回到列表、bot/temp 软删不调 clear-history、确认文案、英文 locale、截图）。
- `openspec/changes/session-delete-trash-ttl/{proposal.md,design.md,tasks.md,specs/session-delete-trash/spec.md,trace.json}`。
- `delivery/session-delete-trash-20261217/{before.png,after.png,after-confirm.png,after-en.png,screenshots.md,changes.md,state-machine.md,behavior.md}`。
