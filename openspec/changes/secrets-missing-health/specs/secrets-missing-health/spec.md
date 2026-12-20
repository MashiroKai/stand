## ADDED Requirements

### Requirement: [SMH-REQ-001] Boot self-check reports missing config credential references

The engine SHALL, at boot after the config is loaded, scan stand.json for every
`secret:config-<32hex>` managed reference (value-free: no secret file bytes are ever read)
and check each referenced file's existence under `<dataRoot>/secrets/`. When at least one
reference is missing, the engine SHALL emit one loud ERROR log line carrying the missing
count and the missing reference names (never any value), and expose the result on the
health readout.

#### Scenario: [SMH-SCN-001] Missing references are detected and logged at boot

- **WHEN** stand.json carries `secret:config-<hex>` references whose files do not exist
- **THEN** the boot check reports count and names, and `GET /api/health/secrets` returns
  `missing.count > 0` with those refs; when all referenced files exist, `missing.count` is 0
  and the refs list is empty

### Requirement: [SMH-REQ-002] Boot auto-repair via account cloud sync

When the boot check finds missing references and the account cloud sync transport becomes
available within a bounded window, the engine SHALL trigger one syncNow, re-check after it
completes, and log the repair outcome (how many references were restored; or the failure
reason, value-free). When the transport does not become available, the engine SHALL log one
info line and skip (the login sync leg and the periodic patrol remain the fallbacks).

#### Scenario: [SMH-SCN-002] Repair outcome is logged either way

- **WHEN** the boot repair runs against a transport that serves the missing secrets
- **THEN** a log line records the restored count and the follow-up check reports the refs
  as present; **WHEN** syncNow fails or the transport never appears, a log line records the
  skip/failure without any value

### Requirement: [SMH-REQ-003] Periodic patrol with evidence capture on healthy→missing

The engine SHALL re-check reference integrity periodically (about hourly) on the existing
fiber-launch pattern (no dedicated resident thread). On a healthy→missing transition it
SHALL immediately log a loud warning AND write an evidence file
`<dataRoot>/logs/secrets-missing-<timestamp>.json` containing the timestamp, the missing
refs, and the secrets directory listing (file name, size, creation and modification times —
never file contents). On a missing→healthy transition it SHALL log the recovery.

#### Scenario: [SMH-SCN-003] Evidence file lands on the transition

- **WHEN** a patrol run observes references present that were missing in the previous
  snapshot (or vice versa)
- **THEN** the transition is logged, and the healthy→missing direction additionally leaves
  an evidence JSON whose payload contains names/sizes/timestamps only

### Requirement: [SMH-REQ-004] Health readout endpoint for missing secrets

The engine SHALL expose `GET /api/health/secrets` as a zero-credential, no-store readout in
the `/api/health/*` family (same shape as `/api/health/disk`), returning the check time,
the total scanned reference count, and `missing: {count, refs[]}`. Existing endpoints'
keys and semantics are untouched.

#### Scenario: [SMH-SCN-004] Readout serves the current snapshot

- **WHEN** the endpoint is requested after a boot check or patrol run
- **THEN** it answers with the latest snapshot (checkedAt/total/missing) without requiring
  an authorization token and with `Cache-Control: no-store`

### Requirement: [SMH-REQ-005] Chinese banner with repair entry on the console

When the readout reports missing references, the console (desktop and mobile) SHALL show a
top banner in Chinese stating the missing count and that model calls are unavailable, with
a "立即补配" button (POST /api/account/sync/now) and a "查看详情" toggle revealing the
missing reference names and guidance. The repair attempt's outcome SHALL be shown in
Chinese for success, failure, and not-logged-in states. The banner SHALL NOT use green or
blue colorings and SHALL disappear when the readout reports zero missing.

#### Scenario: [SMH-SCN-005] Banner lifecycle and repair result

- **WHEN** the readout reports count ≥ 1
- **THEN** the banner renders with the Chinese text and both buttons; **WHEN** repair
  succeeds and the re-polled readout is healthy, the banner is removed and a Chinese
  success line is shown; **WHEN** repair fails or the session is unauthenticated, the
  Chinese failure line is shown and the banner remains

### Requirement: [SMH-REQ-006] Delete and sync-materialize audit trail

`SecretsStore.delete` and the account-sync deleted application (`deleteLocalSecret`) SHALL
each write one audit record per actual delete — timestamp, name, trigger source (panel /
perception / account-sync), and detail — appended as JSONL to
`<dataRoot>/logs/secrets-audit.jsonl` and mirrored to the engine log. The account-sync
materialize path (`writeLocalSecret`) SHALL audit the same way with action=write. Audit
failures SHALL never block the underlying operation, and no record may carry a value.

#### Scenario: [SMH-SCN-006] Every delete leaves one auditable row

- **WHEN** a secret is deleted via the panel API, the perception flow, or a sync tombstone
- **THEN** the audit file gains one JSON line with the matching action/name/source and the
  engine log carries the same record; a failed audit write leaves the delete result unchanged
