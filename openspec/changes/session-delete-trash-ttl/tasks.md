# Tasks — #5140

- [x] SessionMeta: append `deletedAt: Option[Long]`, encoder/decoder round-trip, legacy decode None.
- [x] SessionStore: TTL constants/config, `listDeletedSessions`, `softDeleteSession`,
  `restoreSession`, `purgeExpiredDeleted`; hide deleted from list/active/switch/agent lookups;
  unindexed scan excludes deleted ids; loadFromIndex ignores deleted for active selection.
- [x] SessionService: forward `softDeleteSession`, `restoreSession`, `listDeletedSessions`,
  `purgeExpiredDeleted`; batch delete soft-deletes.
- [x] SessionRoutes: `GET /sessions/deleted`, `POST /sessions/:id/restore`,
  `DELETE /sessions/:id` soft by default with `?permanent=1` physical; broadcasts
  `sessionDeleted` / `sessionRestored`.
- [x] WsSessionChatHandlers: `deleteSession` / `batchDeleteSessions` soft-delete.
- [x] GatewayMain: boot sweep + hourly loop for `purgeExpiredDeleted` with WARN logging.
- [x] messages.js: archive panel "已删除" section at bottom (remaining time, Restore), fetch on
  open, WS `sessionDeleted`/`sessionRestored`, restore flow, delete flow uses soft delete.
- [x] botMode.js: replace `clearBotSessionHistory`/`deleteTempSession` with
  `deleteConversationSession`.
- [x] convSwipeActions.js + locales zh/en: delete confirmation copy mentions 7-day restore.
- [x] ws.js: `sessionDeleted`/`sessionRestored` in GLOBAL set.
- [x] botMode.css: deleted section styles using tokens.
- [x] Tests: `SessionDeleteTrashSpec`, `SessionDeleteTrashRoutesSpec`,
  `tests/session-delete-trash-archive.spec.mjs`; rerun archive/cleanup specs.
- [x] Delivery docs + screenshots (before/after).
