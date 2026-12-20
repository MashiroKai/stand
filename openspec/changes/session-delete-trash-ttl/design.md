# Design — #5140 soft delete + TTL purge

## Data model
`SessionMeta.deletedAt: Option[Long] = None` (appended last to keep positional construction
compatible). Encoder only writes `deletedAt` when `Some`; Decoder defaults to `None`.
Data location: `<dataRoot>/sessions/_index.json` → `sessions[i].deletedAt`. Old `_index.json`
files require no migration.

Soft delete (`SessionStore.softDeleteSession(id, nowMs)`) sets:
- `deletedAt = Some(nowMs)`
- `archived = None`, `archivedAt = None` (restore returns the session to the normal list)
- `hasUnread = false`
Files stay on disk. If the deleted session was active, `activeId` re-homes to the newest
non-deleted session of the same agent (or `""` and empty active messages).

Restore (`SessionStore.restoreSession(id)`) clears `deletedAt` and saves the index.

## TTL purge
- `SessionStore.DefaultDeletedTtlDays = 7`, `MillisPerDay = 86_400_000L`,
  `deletedTtlDays` = `nebflow.session.deleteTtlDays` property (>= 1) or 7,
  `deletedTtlMs = deletedTtlDays * MillisPerDay`.
- `purgeExpiredDeleted(nowMs, ttlMs)` selects deleted sessions where
  `nowMs - deletedAt >= ttlMs` (exact boundary purges; 1 ms before is kept).
- Standard/temp: `deleteSessionData(id)` removes index entry, `<id>.json`, `<id>.meta.json`,
  `tasks/<id>`, `uploads/<id>`, `tool-results/<id>`, `sessions/<id>/msg-tokens.jsonl`, UI
  messages and turn-state.
- Resident bot (`sessionKind == "bot"`): `clearSessionHistoryData(id)` then clears `deletedAt`
  in the index so the resident bot keeps its `SessionMeta` / botId binding.
- Scheduling: `GatewayMain` runs a boot sweep (`sessionTrashTtlSweep`) in the startup chain and a
  periodic hourly loop via the dispatcher; failures only log WARN.

## Visibility
`listSessions`, `listSessionsByAgent`, `getActiveMeta`, `getSessionMeta`, `switchSession`,
`ensureAgentSession`, `setSessionArchived` and active-session selection ignore deleted sessions.
`listSessionsIncludeUnindexed` excludes ids present in the index (including deleted ones) so the
disk scan does not resurrect a soft-deleted session from its `.ui.json`. `loadFromIndex` picks a
non-deleted active session and preserves deleted entries when creating a default session.

## REST / WS
- `DELETE /sessions/:id` → soft delete, broadcasts `sessionDeleted {sessionId, deletedAt, ttlMs}`;
  `?permanent=1` → physical delete (`permanent: true`). Unknown/already deleted stays 200
  idempotent (`softDeleted: false`).
- `GET /sessions/deleted` → `{sessions, ttlMs, ttlDays}` (overlay-enriched).
- `POST /sessions/:id/restore` → `{ok, sessionId, restored: true, session}` + broadcast
  `sessionRestored`; 404 when not in trash.
- WS `deleteSession` / `batchDeleteSessions` call `SessionService.softDeleteSession`.
- `BotRoutes DELETE /bots/:id` keeps physical `sessionStore.deleteSession` (bot deletion is not
  the message-list conversation delete).

## Frontend
- `messages.js` keeps `deletedSessions` / `deletedTtlMs` / `deletedSessionsLoaded`, fetches
  `/api/sessions/deleted` when the archive view opens (and after sessionDeleted/restored/sessionList),
  includes trash state in `rosterSignature`, and renders `.fm-deleted-section` as the last archive
  child (header, rows with remaining time, Restore button, empty state only after a successful load).
- `botMode.js` replaces `deleteTempSession`/`clearBotSessionHistory` with
  `deleteConversationSession` (DELETE `/api/sessions/:id`) for both bot and temp conversations.
- `ws.js` adds `sessionDeleted`/`sessionRestored` to `GLOBAL_MSG_TYPES`.
- `convSwipeActions.js` confirmation copy uses new `messages.trash*` locale keys (zh/en), avoiding
  the forbidden `messages.delete*`/`messages.recall*` namespace.
- CSS in `botMode.css` uses existing design tokens; no inline styles or flat-button violations.
