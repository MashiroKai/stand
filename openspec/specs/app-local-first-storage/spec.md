## Purpose

Define the app-side local-first storage standard (体验铁律「加载过的东西不再重复加载」,
作者 2026-12-22 22:06 / 2026-12-23 23:27 台账 #5911 系): the app shells (desktop
Tauri WebView2, mobile Capacitor WKWebView, and the native route B client) must
persist loaded faces locally, paint them first on cold start and reconnect, and
reconcile in the background — while the web access side (arbitrary browser tabs)
must not be required to keep a persistent browser cache.

The implementation owner for the shared console layer is
`src/main/resources/web/js/localStore.js` (IndexedDB, six-level degradation
L0–L5) plus its declared companion mirrors (`offlineSessionMirror.js`,
`chat/sessionHistoryCache.js`, `input.js` f1-send-queue). This spec defines the
behavioral contract and acceptance criteria; those files remain the single
source of truth for mechanisms and numbers.

## Requirements

### Requirement: [ALF-REQ-001] Render first, reconcile after

A console face whose content has been loaded once SHALL paint its most recent
persisted snapshot before the authoritative frame arrives — on cold start and
on reconnect. The render path SHALL NOT block on the local layer (reads are
synchronous from the in-memory mirror; only writes and warm-up are asynchronous).
The authoritative frame SHALL replace the painted snapshot through the same
render path; a local paint SHALL NOT mark the authoritative list as received.

#### Scenario: [ALF-SCN-001] Cold start paints from disk

- **WHEN** a shell cold-starts with a warmed local store and the user opens a
  covered face before the authoritative frame arrives
- **THEN** the face renders the persisted snapshot without a loading blank
- **AND** the authoritative frame later replaces the content via the normal
  render path

#### Scenario: [ALF-SCN-002] Empty mirror stays cold-load

- **WHEN** no usable persisted snapshot exists for the face (first launch,
  partition mismatch, L1 degradation)
- **THEN** the face follows the existing cold-load path and writes a snapshot
  on the first authoritative frame

### Requirement: [ALF-REQ-002] Persistent coverage for reopenable faces

Every face that renders a list or board a user can reopen (agent session list,
chat messages of both console families, contacts, bot directory, avatars, and
the event-task board) SHALL be backed by a persistent mirror. The mirror for a
face SHALL have exactly one owner module; a second write path for the same data
SHALL NOT be introduced. A new reopenable face SHALL either declare its mirror
owner in its module header or record an explicit exemption with a reason.

#### Scenario: [ALF-SCN-003] Board seeds from mirror before pull

- **WHEN** the event-task board initializes with a populated mirror for the
  current scope
- **THEN** it renders the mirror rows immediately and pulls the authoritative
  list in the background
- **AND** the authoritative list handler writes the mirror back for the next
  cold start

#### Scenario: [ALF-SCN-004] Mirror scope isolation

- **WHEN** a mirror is scoped by bot/session (or device, where the origin is
  shared) and the scope changes
- **THEN** reads and writes use the new scope's key and never surface the
  other scope's rows as if they were authoritative

### Requirement: [ALF-REQ-003] Partitioning and degradation safety

Persistent console caches SHALL partition by account (`deviceId|email`, single
source `fmMessageCache.getCacheAccount()`), never surface another account's
rows, and treat a partition mismatch as an empty store. Local-layer write
failures SHALL degrade that pool read-only without throwing into the UI. The
degradation ladder and eviction budgets remain owned by `localStore.js`.

#### Scenario: [ALF-SCN-005] Account mismatch reads empty

- **WHEN** the local store is opened for an account that does not match the
  persisted partition
- **THEN** the store is dropped and rebuilt rather than surfacing cross-account
  rows

### Requirement: [ALF-REQ-004] Shell persistence prerequisites

The console SHALL request persistent storage (`navigator.storage.persist`)
once per page load on successful local-store open, fire-and-forget, recording
the request and the browser's verdict in the local-store diagnostics. The
shells SHALL keep the console origin stable: the desktop shell relies on its
identifier-based WebView2 profile and a stable engine port (default 6138 — a
port change changes the origin and therefore starts a cold cache), and the
mobile shell serves the console bundle from its own local origin so engine
address changes never fragment the cache.

#### Scenario: [ALF-SCN-006] Persistence requested on open

- **WHEN** the local store opens successfully in a webview that exposes
  `navigator.storage.persist`
- **THEN** the persistent-storage request is issued exactly once
- **AND** the diagnostics report the request state

### Requirement: [ALF-REQ-005] App shell versus web access side

The no-second-load guarantee is an app-shell guarantee. The app shells SHALL
deliver it from persistent local storage as specified above. The web access
side (console opened in an ordinary browser) SHALL keep working when browser
storage is ephemeral or evicted: the local-first layers fall back to the
legacy cache trio plus direct pull (L1 behavior), and no face may hard-depend
on a service worker or persistent browser cache to become usable.

#### Scenario: [ALF-SCN-007] Ephemeral storage stays usable

- **WHEN** a browser session denies or evicts persistent storage
- **THEN** faces load via the direct-pull path without errors and repopulate
  the local layers

### Requirement: [ALF-REQ-006] Local sends echo optimistically

A message or command the user sends from an app shell SHALL render
immediately from local state (temporary identity where the server assigns the
final one) and reconcile on the authoritative ack. Sends issued while offline
SHALL persist in a local outbox with idempotency keys and replay on reconnect
without duplicating.

#### Scenario: [ALF-SCN-008] Send echoes before ack

- **WHEN** the user sends a chat message while connected
- **THEN** the outgoing bubble renders immediately with a temporary identity
- **AND** the authoritative ack reconciles it without a duplicate

### Requirement: [ALF-REQ-007] Executable gates

The standard SHALL stay executable: a static node:test gate pins the
persistence request, the board seed-before-pull, and the presence of the
declared mirrors (session list mirror, message history cache, send queue), and
the browser e2e harness pins the zero-network second load with a control that
keeps it from passing vacuously.

#### Scenario: [ALF-SCN-009] Gate detects a stripped layer

- **WHEN** the persistence request, a mirror owner, or the board seed is
  removed from the console source
- **THEN** the static gate fails naming the violated pin
