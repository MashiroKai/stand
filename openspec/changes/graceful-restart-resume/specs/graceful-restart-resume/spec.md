## ADDED Requirements

### Requirement: [GRR-REQ-001] One restart door derives policy from an intent, never from the caller

Every restart trigger SHALL call a single entry point `GracefulRestart.request(intent)` and SHALL receive a `RestartReceipt`. The restart policy (park window, background-task disposition, install phase) SHALL be derived from the `Intent` value, so a caller never passes a wait duration of its own. `RestartMode.WaitIdle` MUST NOT be reachable as a default from any caller; it survives only as an explicit opt-in flag on `Intent.Manual`. A restart request arriving while another restart is in flight SHALL be merged, and the merged request SHALL observe the same `restartId` and the same outcome signal as the original — a merge MUST NOT be reported as a completed restart.

#### Scenario: [GRR-SCN-001] All six call sites request through the door and carry no wait duration

- **WHEN** the in-app update, the P2P remote update, the relay-tunnel update, the update orchestrator default, the web restart command / `stand restart --hot`, and a hot template swap each trigger a restart
- **THEN** each one produces a `RestartReceipt` from `GracefulRestart.request`, and no call site passes a `WaitIdle(300000)` / `WaitIdle(600000)` duration of its own (the four `WaitIdle` construction sites are gone)

#### Scenario: [GRR-SCN-002] A merged request observes the in-flight restart's receipt and signal

- **WHEN** a second restart trigger arrives while a restart is already in flight
- **THEN** no second orchestration starts, the second caller receives the same `restartId` as the in-flight one, and — when the caller asked for an outcome signal — it waits on the in-flight handover signal instead of being answered `Right(())` as if the restart had completed

### Requirement: [GRR-REQ-002] Sessions yield at their tool-execution boundary, and the boundary is the persisted tool batch

On a restart request the orchestrator SHALL broadcast a park signal. A live session SHALL stop before dispatching its next LLM turn once its current tool batch has been persisted and its results are paired, so the on-disk transcript ends at a tool boundary. The orchestrator SHALL confirm the yield by the same pure predicate that decides in-flightness (`inFlightPlan` = no hanging `tool_use` in the tail), not by a second, independently written state. Flow nodes SHALL NOT participate in the park: their boundary is the node-level `interrupted` status reclaimed by the boot crash-recovery sweep.

#### Scenario: [GRR-SCN-003] A session at a clean boundary is counted as parked

- **WHEN** the park signal is broadcast and a session finishes its tool batch (results persisted, next turn not yet dispatched)
- **THEN** the session dispatches no further LLM turn, and the orchestrator's confirm pass classifies it as parked because its transcript tail carries no unmatched `tool_use`

#### Scenario: [GRR-SCN-004] A flow node is not asked to park

- **WHEN** the park signal is broadcast while a flow node is running
- **THEN** the node receives no park request, keeps running until the graceful-shutdown hook flips it to `interrupted`, and is reclaimed by the boot crash-recovery sweep exactly as today

### Requirement: [GRR-REQ-003] Park-window expiry proceeds with the restart instead of cancelling it

The wait SHALL be bounded by a single park window (default 3 s, hard cap 10 s, configurable) and expiry MUST NOT abort, block or cancel the restart. Sessions that did not reach a boundary inside the window SHALL be reported by session id in `RestartReceipt.unparked` and in the post-restart notice, and their hanging tool calls SHALL be closed after boot by the existing `recovered-after-crash` pairing.

#### Scenario: [GRR-SCN-005] A tool call longer than the window is recorded, not waited for

- **WHEN** the park window expires while one session is still inside a single long tool call
- **THEN** the restart proceeds to the switch (spawn / C1 / C2 / handover), the receipt lists that session under `unparked`, and after boot its hanging `tool_use` is paired with a `recovered-after-crash` result

#### Scenario: [GRR-SCN-006] Expiry is distinguishable from an abort

- **WHEN** the park window expires and the switch then succeeds
- **THEN** the receipt phase reaches `HandedOver` with a completed outcome (no `HandoverFailure`), no admission-restore path runs, and the only failure-shaped field is the non-empty `unparked` list

### Requirement: [GRR-REQ-004] Resumed sessions continue from the boundary and are told a restart happened

A session that was in flight at the switch SHALL be resumed after boot by its recovery leg. The resumed context MUST end at the tool boundary (the replayed `tool_result`, `atToolBoundary = true`) and MUST additionally carry one restart-fact line stating that an engine restart occurred, its cause and its time. The machine-readable checkpoint facts (transcript cursor, completed assistant turns, completed tool rounds) SHALL be supplied so already-completed steps are not redone. After boot every session's transcript MUST contain zero unpaired `tool_use`.

#### Scenario: [GRR-SCN-007] A resumed root session sees the boundary plus one restart fact

- **WHEN** a root session was in flight at the switch and is resumed on boot
- **THEN** its injected context ends at the replayed `tool_result` of the interrupted batch and additionally carries exactly one restart-fact line naming the cause and the time

#### Scenario: [GRR-SCN-008] Completed work is not redone and no tool result is lost

- **WHEN** any resumed session is inspected after boot
- **THEN** the checkpoint facts (cursor / completed turns / completed tool rounds) are present in its context and the session's transcript contains zero unpaired `tool_use`

### Requirement: [GRR-REQ-005] Background, remote and scheduled work is accounted for, never waited on

A registered background task MUST NOT refuse or delay a restart. Before the switch the orchestrator SHALL persist the in-flight background-task snapshot; after boot the restart notice SHALL report the terminated tasks. A remote-device task SHALL be re-attached to its output leg by `jobId` and device when the peer is still running it, and SHALL otherwise be marked broken. MCP servers and host-level scheduled tasks keep their current behaviour (they are not resumed by this mechanism) and MUST be described as such rather than silently ignored.

#### Scenario: [GRR-SCN-009] A waiting-type background task no longer refuses the restart

- **WHEN** a restart is requested while a waiting-type or persistent background task is running
- **THEN** the request is accepted (no busy refusal naming that task), the task is written to the in-flight snapshot, and after boot the restart notice names it as terminated by the restart

#### Scenario: [GRR-SCN-010] A remote background task's output leg is re-attached or honestly marked broken

- **WHEN** the engine restarts while a `kind=remote` background task is still running on its device
- **THEN** after boot the task is re-attached to its output by `jobId` and device name, or — if the peer has already finished it — is marked broken with that fact visible

### Requirement: [GRR-REQ-006] No surface promises an unbounded wait

No confirmation dialog, progress frame, CLI reply or post-restart notice SHALL contain wording that the restart waits for running work, or any "up to 5 minutes" / "up to 300 seconds" phrasing. The progress frame names MAY stay for frontend compatibility, but their copy SHALL describe parking at a tool boundary and switching instances. The post-restart notice SHALL state how many sessions were resumed and how many tool calls were truncated.

#### Scenario: [GRR-SCN-011] Wait-forever wording is absent from every surface

- **WHEN** the confirmation dialog, the progress copy, the CLI reply and the post-restart notice are inspected
- **THEN** none contains "wait for running work", "up to 5 minutes" or "up to 300 seconds"; the confirmation states that running tasks are not interrupted and continue after the restart

#### Scenario: [GRR-SCN-012] The post-restart notice reports resumed and truncated counts

- **WHEN** the successor instance finishes its boot recovery
- **THEN** the notice gives the restart cause and time, the number of sessions resumed, and the number of tool calls truncated at the restart, in one message per owner root session
