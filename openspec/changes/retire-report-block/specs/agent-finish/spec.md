## ADDED Requirements

### Requirement: [AF-REQ-001] Executors end the turn by calling `Finish`

Delegate, Subagent and flow-node sessions SHALL end a completed or standing-by turn by calling the `Finish` tool exactly once as the sole tool call of the assistant message. A validated `Finish` SHALL end the turn without another model call and without returning a tool result to the model inside that turn; the transcript SHALL still hold the `tool_use` / `tool_result` pair. Sessions that are not executors SHALL NOT be offered the tool.

#### Scenario: [AF-SCN-001] A validated Finish ends the turn with no extra model round

- **WHEN** an executor's model response carries one `Finish` call whose arguments validate
- **THEN** the engine records the assistant `tool_use` and a `tool_result` of `accepted`
- **AND** no further model call is made in that turn
- **AND** `AgentEvent.Completed` carries the structured payload and the turn's final message

#### Scenario: [AF-SCN-002] Finish alongside another call is rejected

- **WHEN** a model response carries `Finish` together with any other tool call
- **THEN** nothing from that batch is executed and the model receives a `ToolError` naming the sole-call rule

#### Scenario: [AF-SCN-003] Non-executor sessions never see Finish

- **WHEN** the tool list is assembled for a root, bot, temp or ask session
- **THEN** `Finish` is absent from the offered tools

### Requirement: [AF-REQ-002] The structured payload is the result

`Finish` SHALL carry `status` (`done` | `waiting`) and `summary` (markdown deliverable) as required fields and `artifacts`, `verification`, `issues` as optional fields. The supervisor SHALL map `done` to the release path with the parent text payload derived from the fields and the structured payload carried in metadata, and `waiting` to a declared standby.

#### Scenario: [AF-SCN-004] Done releases with both payload forms

- **WHEN** a delegate ends with `Finish(status = done, summary, artifacts, verification, issues)`
- **THEN** the parent receives the text payload containing description, summary, artifacts, verification and issues
- **AND** the event metadata carries the structured payload for card rendering
- **AND** the `[Execution Receipt: …]` prefix and chain-loss note are preserved on the protected-execution path

#### Scenario: [AF-SCN-005] Waiting stands by explicitly

- **WHEN** an executor with no work in flight ends with `Finish(status = waiting, summary)`
- **THEN** the supervisor records a declared standby with the summary as detail and the task stays running

### Requirement: [AF-REQ-003] An executor does not end its turn while background work is in flight

An executor SHALL wait for its own background jobs inside the turn, through the bounded wait primitive (Bash `background_job_id` + `timeout`). When an executor's response would end the turn with plain text while background jobs are still in flight, the engine SHALL NOT accept the ending: it SHALL inject a reminder naming the count and the primitive and continue the turn, up to a bounded number of times; the existing completion hold SHALL keep the parent from receiving a completion while the set is non-empty. `Finish(status = waiting)` SHALL be rejected while background work is in flight. The rule SHALL apply to executors only; root, bot, temp and ask sessions keep their existing turn-ending behaviour.

#### Scenario: [AF-SCN-006] Plain-text ending with jobs in flight is refused

- **WHEN** an executor's response ends with plain text while two background jobs are in flight
- **THEN** no `Completed` is released and the model receives one reminder naming the two jobs and bgwait
- **AND** after the bounded reminder count the engine falls back to the completion hold without further reminders

#### Scenario: [AF-SCN-011] Waiting Finish is refused while background work is in flight

- **WHEN** an executor calls `Finish(status = waiting)` while a background job is still in flight
- **THEN** the call is rejected with a `ToolError` naming bgwait and no standby is recorded

### Requirement: [AF-REQ-006] A plain-text ending converges

An executor that ends a turn with plain text, no `Finish` and nothing in flight SHALL receive one reminder to call `Finish`; after the reminder is spent, or when reminders are impossible, the text SHALL be accepted as a `done` result with summary equal to the text and a `[no-finish]` annotation. The task SHALL never hang on the missing call.

#### Scenario: [AF-SCN-007] Reminder once, then accept

- **WHEN** an executor with nothing in flight ends two consecutive turns with plain text and no `Finish`
- **THEN** the first ending produces exactly one reminder and a new model call
- **AND** the second ending is accepted with the `[no-finish]` annotation and no further model call

### Requirement: [AF-REQ-004] User-facing sessions render assistant text verbatim

Root, bot, temp and ask sessions SHALL NOT filter assistant text on any rendering path. The process-visibility toggle SHALL affect tool rows, thinking rows and background-wait rows only.

#### Scenario: [AF-SCN-008] No content filter on any face

- **WHEN** an assistant message from a root, bot, temp or ask session is rendered live, replayed, rebuilt from history, quoted, previewed or sent to a social channel
- **THEN** its text is rendered verbatim in every case

### Requirement: [AF-REQ-007] Legacy transcripts are migrated once

A startup-time migration SHALL remove the two literal legacy markers from every persisted assistant text in the engine transcript store and the UI history, fence-aware, once per data root; it SHALL write a completion marker, back up every touched file and be idempotent. No runtime marker handling SHALL remain.

#### Scenario: [AF-SCN-012] Migration removes markers once and is idempotent

- **WHEN** the engine starts on a data root without the completion marker
- **THEN** every persisted assistant text is rewritten without the two markers, markers inside code fences are kept, a backup of each touched file exists and the marker is written
- **AND** a second start performs zero rewrites

### Requirement: [AF-REQ-005] The Finish call renders as a card

Wherever a `Finish` call is displayed — the executor's own transcript and the parent's injected result bubble — it SHALL render as a card with a status pill, the summary as markdown, artifacts as file chips, and verification / issues in a collapsible section; while the arguments are still streaming it SHALL show a submitting placeholder.

#### Scenario: [AF-SCN-009] Card renders in both locations

- **WHEN** a completed `Finish` call is rendered in the executor transcript or the parent bubble
- **THEN** the card shows status, summary, artifact chips and the collapsible in both locations
