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

### Requirement: [CS-REQ-004] Index hits carry a replay-side message identity, and locating tolerates timestamp skew

Indexed chat hits SHALL carry the message identity `mid = "<ts>:<role>:<fingerprint>"`
(`fingerprint = fnv1a64(normalize(text))`, `normalize` = keep `\p{L}`/`\p{Nd}` only, then lowercase), and the
client SHALL send that identity on `locateHistoryAnchor`. The server SHALL match the exact `mid` first and,
failing that, MUST accept a row of the same role whose fingerprint is equal and whose own timestamp differs by
no more than 2000 ms, answering with that replay-side row's canonical `mid`. Both the Scala and the browser
implementation SHALL compute the same `mid` for the same text (shared test vectors), and a hit whose
identity differs from the replay row only by such a skew MUST still be located and highlighted. A hit whose
body was rewritten after indexing (fingerprint mismatch, no equal-`mid` row) SHALL resolve to "not found"
rather than being forced onto a neighbouring row.

#### Scenario: [CS-SCN-006] A 3 ms-skewed hit is located through the tolerance leg

- **WHEN** an index hit's `mid` carries a timestamp 1–5 ms away from the replay row's own timestamp and the
  role and body fingerprint match
- **THEN** `locateHistoryAnchor` answers `found` with the replay row's canonical `mid`, the client adopts that
  canonical identity, and the row is highlighted with no failure notice.

#### Scenario: [CS-SCN-007] A rewritten body resolves to not-found, not to a neighbour

- **WHEN** the hit's fingerprint matches no row of the same role (body rewritten after indexing)
- **THEN** the locate answer is `found:false`, and the client does not highlight an unrelated row.

### Requirement: [CS-REQ-005] An unreplayable outcome expands the full original in place, never a failure toast

When the locate leg reports an unreplayable hit (server `found:false`, or the locate budget elapses), the client
SHALL keep the search panel open, expand that result row into the stored original text in place, and show at
most an informational notice. It MUST NOT show the "could not locate the message in the session" failure notice.
The expanded text SHALL be the uncapped original (`extra.full`, produced by the index query) and MUST fall back
to the hit text only when that field is absent; the expanded body is model state (re-rendering the result list
restores it) so a row re-render between the click and the paint cannot lose the expansion.

#### Scenario: [CS-SCN-008] Unreplayable outcome expands the full original with the panel still open

- **WHEN** a hit is judged unreplayable by the locate leg
- **THEN** the search panel stays open, the row shows `extra.full` (strictly more than the flattened snippet),
  and no failure notice appears in either the desktop or the mobile notice surface.

#### Scenario: [CS-SCN-009] The archive marker stays where it is constructed

- **WHEN** a hit is produced by the pre-compaction archive segment (whose rows are constructed strictly older
  than the replay window's earliest row)
- **THEN** it keeps `origin:"archive"` / `replayable:false` and takes the in-place expansion leg, while hits
  from the production path (`RecallEngine` / `memory.db`) carry no such marker and are judged only by the locate
  leg — the marker is never re-derived from `<sid>.ui.json` membership.

### Requirement: [CS-REQ-006] A cross-session jump switches first, then locates, and stays sub-second

Activating a hit that lives in a session other than the active one SHALL switch to the target session
**before** issuing the locate request, because the client only applies a located page while the target session
is active (an earlier answer is discarded as `applied:false` and the locate would have to be repeated).
If an answered locate is nevertheless reported as not applied while the target session is active, the client
SHALL re-issue it immediately and MUST NOT wait out the switch budget. Every locate frame — including the
re-send issued from the paged deep-history leg — SHALL carry the hit's `mid`. Click to highlight for a
cross-session hit outside the target session's first screen SHALL stay in the sub-second range (bounded at 3 s
by the regression gate) instead of degenerating to seconds.

#### Scenario: [CS-SCN-010] Cross-session deep hit highlights in the sub-second range

- **WHEN** the active session is `s1` and the activated hit is message 25 of 200 in `s2`
- **THEN** the client switches to `s2` first, sends exactly one locate frame carrying that hit's `mid`,
  highlights the replay row within the 3 s bound, and shows no failure notice or archived expansion.

### Requirement: [CS-REQ-007] An explicit navigation yields the reading-position guard and lands the row inside the view

When a jump is requested for a row outside the mounted window, the server answers with a pre-window slice
(`replace:false`) that is **prepended** above the current window, so the target row can sit thousands of pixels
above the viewport. The client SHALL therefore (a) stop the reading-position guard on that container before
scrolling — the guard rewrites `scrollTop` to compensate prepend growth and would otherwise cancel the jump —
and (b) keep the target row fully inside the chat scroller's visible area until the prepended chunk mount has
settled, correcting instantly if a late chunk mount re-anchors the view. Jump distance beyond 1.5 viewport
heights SHALL land without a smooth animation (a long animation is trivially cancelled by any foreign write).
Acceptance SHALL assert geometry, not presence: the highlighted row's `getBoundingClientRect()` must be fully
inside the chat scroller's rect both at landing and 1.5 s later, for same-session and cross-session deep hits.

#### Scenario: [CS-SCN-011] A prepended deep-history hit is highlighted inside the viewport and stays there

- **WHEN** the locate answer is a pre-window slice (`replace:false`) for a row 25 of 200 in a deep session
- **THEN** the row is highlighted fully inside the chat scroller within the budget, remains inside 1.5 s later
  while the container offset shifts, and the same holds when the target session is not the active one.

### Requirement: [CS-REQ-008] The in-window shortcut resolves rows by identity, never by first text hit

For a hit whose row is already mounted, the client SHALL resolve the row by identity in the same order as the
locate leg: a byte-equal `mid` first (request-free fast path, no extra round trip), otherwise the nearest row of
the same role whose fingerprint equals the hit's and whose timestamp differs by no more than
`MID_TS_TOLERANCE_MS` (a single named constant in `web/js/messageIdentity.js`, equal to the server's
`MidTsToleranceMs`; no scattered literals). It MUST NOT fall back to a text scan while identity is available:
a first text hit can be an earlier message with the same text, or the same text in the other role. A hit whose
fingerprint matches no mounted row (body rewritten) SHALL resolve to nothing and let the locate leg decide,
consistent with CS-SCN-007. Text scanning is reserved for rows without `data-mid` (legacy data) and for hits
that carry no identity at all, and it SHALL be role-filtered.

#### Scenario: [CS-SCN-012] An in-window hit with a timestamp skew highlights the target, not the earlier duplicate

- **WHEN** the hit is already mounted, its `mid` differs from the mounted row's by 1–5 ms, and an earlier row
  in the same window carries byte-identical text (same role, or the other role)
- **THEN** the target row is highlighted with no locate round trip, and the earlier duplicate is not.

### Requirement: [CS-REQ-009] The landing guard yields to user input and accepts row-top visibility for tall rows

The post-jump landing guard SHALL stop at the first user input on the surface (`wheel`, `touchmove`,
`pointerdown`, `keydown`) so it never locks scrolling; and for a row taller than the scroller it SHALL treat
"row top visible" as satisfied (aligning the row top, not centring), so a tall hit does not pin the viewport.

#### Scenario: [CS-SCN-013] A user scroll right after landing is not overridden

- **WHEN** the user scrolls immediately after the highlighted row has landed
- **THEN** the viewport keeps the user's offset (the guard has released) and a tall row shows its top.

### Requirement: [CS-REQ-010] A locate request that carries `mid` is decided by the identity leg alone

When a locate request carries `mid`, the server SHALL resolve it only through the identity leg
(`SessionStore.locateUiMessageIndexByMid`) and SHALL answer `found=false` when that leg misses; it MUST NOT fall
back to the `textPrefix` compatibility leg. The compatibility leg serves only requests **without** `mid`
(older clients, other entries) and SHALL pick the last matching message (`lastIndexWhere`), matching
`SessionStore.locateUiMessageIndex`. Rationale: a text-leg answer carries no canonical `mid`, so the client can
only wait out its identity budget before falling back (measured 8138 ms / 8402 ms), and the text leg hard-points
a body rewritten after indexing at a neighbouring message with the same text (CS-SCN-007).

#### Scenario: [CS-SCN-014] A `mid` request whose body was rewritten after indexing ends as unreplayable

- **WHEN** the request carries `mid`, the replay body no longer matches that identity, and a neighbouring row
  carries the old text
- **THEN** the server answers `found=false`, no row is highlighted, and the client expands the full original in
  place (CS-REQ-005).

### Requirement: [CS-REQ-011] A text-leg answer is never awaited by identity

When a locate answer reports `found=true` but carries no canonical `mid` (a text-leg decision, e.g. a mixed
deployment of an older server with a newer client), the client SHALL land by text immediately — the mounted-row
text scan when the row is already present, otherwise the paging text leg — and MUST NOT wait out the identity
budget (`SWITCH_BUDGET_MS`) for a `mid` that will never arrive.

#### Scenario: [CS-SCN-015] A text-leg answer highlights within one second

- **WHEN** the answer is `found=true` without a canonical `mid` while the replay row is already mounted
- **THEN** the highlight appears in well under one second (regression: 8111 ms before this fix) on the replay row
  that carries the old text.
