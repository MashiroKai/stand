# #5140 Soft-deleted conversations in the archive panel + 7-day TTL

## Intent
Author ruling (2026-12-17 12:20): "对消息列表的删除的会话，可以在归档面板的最下面找到，7天TTL后真删除".
Deleting a conversation from the message list no longer removes it immediately; it goes to a
"Recently deleted" section at the bottom of the archive panel, can be restored, and is physically
purged automatically after a 7-day TTL.

## Acceptance
- `SessionMeta` carries an optional `deletedAt` (epoch ms) persisted in `sessions/_index.json`;
  legacy files without the key decode as `None` (zero migration).
- `DELETE /api/sessions/:id` soft-deletes by default (returns `softDeleted: true`, broadcasts
  `sessionDeleted`); `?permanent=1` still purges immediately. WS `deleteSession` / batch delete
  soft-delete as well.
- `GET /api/sessions` / WS `sessionList` hide soft-deleted sessions; `GET /api/sessions/deleted`
  lists them with `ttlMs` / `ttlDays`; `POST /api/sessions/:id/restore` restores one and broadcasts
  `sessionRestored`. Restoring clears `deletedAt` (and soft delete clears `archived`/`archivedAt`),
  so the session returns to the normal list.
- TTL is 7 days by default (`SessionStore.deletedTtlDays`, overridable via the
  `nebflow.session.deleteTtlDays` system property, minimum 1). A boot sweep plus an hourly loop in
  `GatewayMain` call `SessionStore.purgeExpiredDeleted` (`now - deletedAt >= ttl`).
- Standard/temp sessions past TTL are physically removed with their `.json` / `.ui.json` /
  `.meta.json` / uploads / tool-results / msg-tokens / tasks (no orphans). Resident bot sessions
  keep their `SessionMeta` (botId binding) and only lose history; `deletedAt` is cleared.
- Archive panel: a "已删除 / Recently Deleted" section at the bottom below archived rows lists
  deleted sessions with remaining time (days/hours/expiring) and a Restore button; confirming
  delete of bot/temp conversations explains the 7-day restore window.
- Tests: Scala store + REST specs and a standalone Playwright spec cover soft delete, hide,
  restore, TTL boundary, physical purge, bot purge, and the UI flows (zh/en).
