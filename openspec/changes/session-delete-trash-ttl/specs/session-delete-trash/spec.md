## ADDED Requirements

### Requirement: [SDT-REQ-001] Soft-deleted conversations are hidden, preserved and restorable
SessionStore SHALL support soft delete by stamping `deletedAt` on the session meta while keeping its files on disk, SHALL hide soft-deleted sessions from normal list/lookup/switch APIs, and SHALL allow restoring them back to the normal list.

#### Scenario: [SDT-SCN-001] Soft delete hides the session and survives restart
WHEN a session is soft-deleted THEN it disappears from `listSessions` and `getSessionMeta`, `switchSession` rejects it, its files remain on disk, archive state is cleared, and it still appears in `listDeletedSessions` after a store restart.

#### Scenario: [SDT-SCN-002] Restore returns the session to the normal list
WHEN a soft-deleted session is restored THEN `deletedAt` is cleared, it reappears in `listSessions` and persists across restart, while restoring an unknown or non-deleted id returns `None`.

#### Scenario: [SDT-SCN-003] Unindexed scan does not resurrect deleted sessions
WHEN `listSessionsIncludeUnindexed` scans `.ui.json` files THEN a soft-deleted indexed session is excluded even though its `.ui.json` still exists on disk.

### Requirement: [SDT-REQ-002] TTL purge physically deletes expired conversations
SessionStore SHALL purge soft-deleted conversations whose `deletedAt` is at least the TTL old (7 days by default), physically removing standard/temp session files without orphans, while resident bot sessions keep their `SessionMeta` and only lose history.

#### Scenario: [SDT-SCN-004] TTL boundary and physical cleanup
WHEN a session was deleted exactly TTL ago THEN `purgeExpiredDeleted` removes its index entry and session/UI/sidecar/uploads/tool-results/msg-tokens/tasks files, while a session deleted 1 ms before the TTL is kept.

#### Scenario: [SDT-SCN-005] Resident bot keeps its meta
WHEN a resident bot session (`sessionKind == "bot"`) expires THEN its history files are cleared, its `SessionMeta` is kept with `deletedAt` cleared and `sessionKind` unchanged.

### Requirement: [SDT-REQ-003] REST and WS delete/restore/list contract
The gateway SHALL soft-delete conversations via `DELETE /api/sessions/:id` by default (with `?permanent=1` for immediate physical delete), SHALL expose `GET /api/sessions/deleted` with TTL metadata, and SHALL restore via `POST /api/sessions/:id/restore`.

#### Scenario: [SDT-SCN-006] Soft delete, trash list, restore and permanent delete
WHEN a client soft-deletes a session THEN `GET /api/sessions` hides it, `GET /api/sessions/deleted` lists it with `ttlMs`/`ttlDays`, `POST /api/sessions/:id/restore` brings it back to `GET /api/sessions`, and `DELETE ?permanent=1` removes the file.

### Requirement: [SDT-REQ-004] Archive panel recently-deleted section and UI delete flow
The archive panel SHALL render a "Recently deleted" section at the bottom below archived rows with remaining time and a Restore button, and deleting a bot/temp conversation from the message list SHALL soft-delete it via `DELETE /api/sessions/:id` with copy stating the 7-day restore window (zh/en).

#### Scenario: [SDT-SCN-007] Deleted section renders below archived rows and restores
WHEN the archive panel is opened THEN deleted sessions appear in a bottom `.fm-deleted-section` with remaining time and Restore, and clicking Restore removes the row and returns the session to the normal list.

#### Scenario: [SDT-SCN-008] Deleting a conversation soft-deletes without clear-history
WHEN a temp or bot conversation is deleted from the list THEN `DELETE /api/sessions/:id` is called (never `/clear-history`) and the confirmation copy mentions 7-day restore in both zh and en.

#### Scenario: [SDT-SCN-009] English locale labels
WHEN the UI locale is English THEN the deleted section shows "Recently Deleted", "N days left" and "Restore".
