## ADDED Requirements

### Requirement: [CS-REQ-001] Search entries resolve through one index query leg

Every chat-search entry point (chat-stage magnifier, messages-page/desktop message-panel search bar,
mobile search page, `stand recall`) SHALL obtain conversation hits from the server-side index query
API (`GET /api/search/chat`) rather than pulling paged history bodies and matching them in the client.
For the Bot scope specifically, the client MUST NOT issue per-Bot
`GET /api/sessions/{id}/history?latest=true&limit=200` requests while the index answers. When the index
is unavailable (503, transport failure, or a malformed body), the entry SHALL fall back to the pre-index
scan leg and MUST still produce the same visible result rows; the fallback MUST be decided once per
query, not retried per conversation.

#### Scenario: [CS-SCN-001] Bot scope uses the index leg

- **WHEN** the messages-page search bar runs a query with scope set to Bot and the index answers
- **THEN** the hits come from `GET /api/search/chat` with a `sid` predicate, the result rows list the
  matching Bot messages, and zero per-Bot `/history` requests are issued.

#### Scenario: [CS-SCN-002] Bot scope falls back to the scan leg

- **WHEN** the index query returns 503 or a body without a `hits` array
- **THEN** the query falls back to the per-Bot history scan for the rest of that query, the result rows
  are still rendered, and the failure does not abort the whole search.

### Requirement: [CS-REQ-002] Index hits must be locatable regardless of whitespace

Locating an indexed hit inside a session (`locateHistoryAnchor` / `SessionStore.locateUiMessageIndex`)
SHALL compare text on a normalized form that ignores whitespace, punctuation and letter case, and MUST
NOT rely on a raw substring test of the caller-provided prefix. The normalization rule MUST be the same
one the client uses for DOM matching. A hit whose body spans multiple lines (so that the whitespace-flattened
index snippet is not a raw substring of the stored body) SHALL still be located, and an anchor above the
initially rendered window MUST resolve in one request instead of a paged walk.

#### Scenario: [CS-SCN-003] Flattened snippet locates a multi-line message

- **WHEN** a search hit's flattened snippet (first 80 characters after whitespace flattening) is sent as the
  `textPrefix` of a locate request for a message whose stored body contains line breaks
- **THEN** the locate returns the correct message index, and a prefix that matches no message still returns
  none.

### Requirement: [CS-REQ-003] Non-replayable hits are marked and shown, never reported as missing

Index hits that cannot be replayed SHALL carry an explicit non-replayable marker (`replayable:false` plus
`origin:"archive"`). Clients SHALL use that marker to skip the jump leg entirely for such hits and to show
the stored readable text in place, with at most an informational notice. A click on a marked hit MUST NOT
produce the "could not locate the message in the session" failure notice.

The marker's source of truth SHALL be a locating authority — the pre-compaction archive segment, and from
batch 1 on the actual `locateHistoryAnchor` / `SessionStore.locateUiMessageIndex` outcome. Absence from the
replay file (`<sid>.ui.json`, trimmed to `SessionStore.MaxStoredUiMessages`) is a storage detail and MUST NOT
by itself be treated as proof that a hit is unreplayable.

#### Scenario: [CS-SCN-004] Non-replayable hits carry the marker from a locating authority

- **WHEN** a hit comes from a pre-compaction archive segment (or, from batch 1 on, when the locate leg cannot
  resolve it inside the session)
- **THEN** it carries `replayable:false` and `origin:"archive"`, while a hit resolved inside the session keeps
  `origin:"memory-db"` and is not marked non-replayable merely because the replay file lacks its row.

#### Scenario: [CS-SCN-005] Client shows the original text instead of failing

- **WHEN** a result row marked non-replayable is activated
- **THEN** no locate request is sent, no failure notice appears, the row is tagged as archived and expands the
  stored readable text, and an informational archive notice is shown.
