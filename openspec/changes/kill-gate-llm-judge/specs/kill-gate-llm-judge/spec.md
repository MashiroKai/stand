# Kill gate: engine triggers, small model judges, failure escalates to a human · capability deltas

## ADDED Requirements

### Requirement: [KG-REQ-001] Destructive actions require a permit

The engine SHALL perform every terminate / cancel / freeze / hard-recover / terminalize action only while holding a permit issued either by the small-model judge verdict or by an explicit human click. A permit SHALL be single-use, bound to one suspicion identity and one action, and SHALL expire 60 seconds after issuance. Detectors SHALL NOT execute destructive actions themselves.

#### Scenario: [KG-SCN-001] Action without a permit is never executed

- **WHEN** any detector asks for a destructive action and the gate holds no permit for it
- **THEN** no primitive is invoked, an audit row records the trigger, and the caller receives a "deferred" outcome

#### Scenario: [KG-SCN-002] Static gate rejects a bypass caller

- **WHEN** a source file outside the permitted caller list invokes a registered destructive primitive
- **THEN** `scripts/check-kill-gate.mjs` exits non-zero naming the file and the primitive

#### Scenario: [KG-SCN-003] Uninstalled port degrades to trigger-only

- **WHEN** the execution port is not installed (early boot / degraded wiring)
- **THEN** the gate performs zero actions and records the suspicion only (fail-safe, never a silent kill)

### Requirement: [KG-REQ-002] Detection and judgement are separated

Detectors (watchdog, loop guard, sub-agent primitives, node round cap, retry budgets) SHALL be pure suspicion producers carrying an evidence packet. They SHALL NOT contain a destructive branch. The gate SHALL validate the judge's requested action against the session class action set and downgrade an over-reaching verdict to the nearest permitted action while recording the overreach.

#### Scenario: [KG-SCN-004] Detector hit with a pass verdict produces zero actions

- **WHEN** the watchdog classifies a session as true-stuck and the judge verdicts `pass`
- **THEN** the round ends with a reminder only: no stop, no cancel, no restart, no terminal state

#### Scenario: [KG-SCN-005] Over-reaching verdict is downgraded

- **WHEN** the judge requests `terminate` for a root session
- **THEN** the executed action is the nearest permitted one for that class and an overreach audit row is written

### Requirement: [KG-REQ-003] Judge evidence packet and verdict contract

The judge input SHALL contain at least: session identity and class/depth, task summary, in-flight tool name with elapsed and declared deadline plus remaining authorisation, age of the last progress signal, child/sub-agent activity, background job state, condensed recent rounds, restart/stop history, irreversible side effects, and working-directory liveness. The verdict SHALL be strict single-line JSON; `undecided` SHALL be treated exactly like a malformed reply. A `pass` verdict SHALL suppress re-asking the same fingerprint for the configured quiet window.

#### Scenario: [KG-SCN-006] Incomplete packet skips the judge and escalates

- **WHEN** a required evidence field cannot be read
- **THEN** the gate does not call the judge and escalates to a human with the missing field named

#### Scenario: [KG-SCN-007] Malformed or undecided reply escalates

- **WHEN** the judge replies with invalid JSON or with `decision: undecided`
- **THEN** the outcome is human escalation and no destructive action is taken

#### Scenario: [KG-SCN-008] Pass verdict quiets the fingerprint

- **WHEN** the judge has already verdict `pass` for a fingerprint within the quiet window
- **THEN** the next suspicion of the same fingerprint does not call the judge again, and only a reminder is emitted

### Requirement: [KG-REQ-004] Every judge failure form escalates to a human

Timeout, candidate-chain exhaustion (including rate limiting), malformed reply, thrown exception, and an `undecided` reply SHALL all produce exactly one outcome: human escalation. The legacy fail-open (release) and the legacy silent-refusal semantics SHALL be removed from the four existing judge legs.

#### Scenario: [KG-SCN-009] Timeout escalates instead of releasing

- **WHEN** the judge call exceeds the configured timeout
- **THEN** a card is raised and the session keeps running untouched

#### Scenario: [KG-SCN-010] Rate-limit exhausted chain escalates

- **WHEN** every judge candidate fails with transient/rate-limit errors
- **THEN** a card is raised, the provider is put on a judge cooldown, and no verdict is recorded

#### Scenario: [KG-SCN-011] Thrown exception escalates

- **WHEN** the judge leg raises
- **THEN** the exception is logged with its description and a card is raised

#### Scenario: [KG-SCN-012] AskBashGuard lexical grey zone failure shows a card

- **WHEN** the read-only whitelisted command is refused only by the raw metacharacter scan and the judge is unavailable
- **THEN** a permission card is raised instead of the silent refusal (behaviour change), and an unreachable human keeps the deterministic refusal

### Requirement: [KG-REQ-005] All session depths share one judgement chain

Sessions at every depth (root, bot, temp, delegate, sub-agent, flow node, dispatcher) SHALL use the same judge chain. The `depth == 0` scoping of the loop judge SHALL be removed while the deterministic detector thresholds and the root freeze exemption stay unchanged.

#### Scenario: [KG-SCN-013] Sub-session goes through the same chain

- **WHEN** a depth>0 session earns a loop-guard Freeze verdict
- **THEN** the judge is consulted exactly as for a root session (no deterministic shortcut)

#### Scenario: [KG-SCN-014] Scope switch restores the old gating

- **WHEN** the all-depth switch is off
- **THEN** the judge is consulted only for depth 0 (previous behaviour, negative control)

### Requirement: [KG-REQ-006] Session-class action sets are enforced structurally

The gate SHALL reject actions outside the class set before asking: a root session SHALL allow only remind / inject / rewind-and-retry / escalate, and SHALL structurally reject freeze, restart-by-watchdog and cancel. Delegates and sub-agents SHALL additionally allow freeze, restart and cancel.

#### Scenario: [KG-SCN-015] Root never freezes even when the judge asks

- **WHEN** the judge returns `act(freeze)` for a root session
- **THEN** the executed action is `remind`, and the card is offered as the human-facing alternative

#### Scenario: [KG-SCN-016] Delegate may freeze and wait for a human

- **WHEN** the judge returns `act(freeze)` for a delegate session
- **THEN** the session is frozen with the verdict reason and a card is raised so a human can choose otherwise

### Requirement: [KG-REQ-007] Human escalation card is complete and routed to the root window

Escalation SHALL reuse the interaction hub: the card carries source session, root session, request id, the suspicion evidence, the judge verdict or the exact judge failure form, what is currently running, and one labelled consequence per button. A child session's card SHALL reach the root window without a relay chain, and one suspicion SHALL produce exactly one card.

#### Scenario: [KG-SCN-017] Sub-session card reaches the root window and routes back

- **WHEN** a sub-agent session escalates
- **THEN** the card is rendered in the root window carrying the child session id, and the answer is routed back to that child by request id

#### Scenario: [KG-SCN-018] One card per suspicion

- **WHEN** the same suspicion is re-triggered while its card is still open
- **THEN** no second card is created; the existing card's waited-time is updated

#### Scenario: [KG-SCN-019] Card states why the judge said nothing

- **WHEN** the escalation was caused by a judge failure
- **THEN** the card names the failure form and includes the first 160 characters of the raw reply when one exists

#### Scenario: [KG-SCN-020] Every button maps to an action

- **WHEN** a card button is clicked
- **THEN** the click resolves to exactly one gate action and one human permit (unmapped button is a test failure)

### Requirement: [KG-REQ-008] Awaiting a human is not a freeze

While a card is open the session SHALL keep the existing human-in-the-loop wait status, SHALL NOT be frozen, SHALL NOT consume stall or loop recovery budgets, SHALL be exempt from the watchdog, SHALL accept user messages, and SHALL let a running child sub-agent continue. A parent waiting on a child that is itself awaiting a human decision SHALL NOT be judged stuck.

#### Scenario: [KG-SCN-021] Waiting on a card does not restart or terminalize

- **WHEN** a session is parked on a kill-gate card across many watchdog ticks
- **THEN** no stop, restart, freeze or terminal state occurs, and the recovery budget counters stay unchanged

#### Scenario: [KG-SCN-022] User message answers the card

- **WHEN** the user sends a message to a session parked on a kill-gate card
- **THEN** the message is accepted immediately and an explicit "continue" releases the session like a `放行` click

#### Scenario: [KG-SCN-023] Parent is exempt while its child awaits a decision

- **WHEN** a parent is waiting on a `Subagent` call whose child session is parked on a kill-gate card
- **THEN** the parent produces no suspicion that round (activity fact present), documented as a trigger-free tick

### Requirement: [KG-REQ-009] Nobody comes: wait forever, remind on a ladder

A kill-gate card SHALL NOT expire into an action. Reminders SHALL escalate on a ladder (for example 10 min, 30 min, then every 2 hours) and SHALL be the only automatic effect. A genuine freeze chosen by the judge or a human MAY keep its TTL, and a TTL-based release SHALL be recorded as an explicit auto-release row.

#### Scenario: [KG-SCN-024] Card never auto-releases

- **WHEN** a card stays open for hours
- **THEN** reminders are emitted on the ladder and the session state is unchanged

#### Scenario: [KG-SCN-025] Freeze TTL release is recorded as auto-release

- **WHEN** a session frozen by an explicit verdict reaches its TTL
- **THEN** it resumes and the resume is logged as `auto-release` with the TTL value

### Requirement: [KG-REQ-010] Every destructive action records its permit source

Every executed destructive action SHALL emit an audit row carrying the permit id and its source (`judge` or `human`), the suspicion id, the action, and the outcome. A log-scan assertion SHALL fail when an execution lacks a permit source. Human clicks SHALL be persisted as a calibration corpus.

#### Scenario: [KG-SCN-026] Execution rows carry the permit source

- **WHEN** any destructive action executes
- **THEN** the `kill-gate-exec` row contains permit id and source

#### Scenario: [KG-SCN-027] Blind kill assertion fails the build

- **WHEN** the log scan finds an execution row without a `judge`/`human` permit source
- **THEN** the assertion script exits non-zero and names the row

### Requirement: [KG-REQ-011] Breaker, interrupted-round persistence and progress bridging

The restart breaker SHALL count consecutive same-shape restarts that produced no new progress signal, and on reaching the threshold SHALL escalate to a human instead of failing or freezing. The interrupted round SHALL be persisted before the action executes, the recovery prompt SHALL state the true cause and source, and sub-agent tool activity SHALL count as the parent's progress signal.

#### Scenario: [KG-SCN-028] Third same-shape restart without progress escalates

- **WHEN** a session restarts three times with the same shape and no new progress signal
- **THEN** a card is raised and no further automatic restart occurs until a human answers

#### Scenario: [KG-SCN-029] Interrupted round persisted and prompt tells the truth

- **WHEN** an action stops a turn
- **THEN** the interrupted-turn record exists before the primitive runs, and the recovery prompt names the real cause and the already-completed tool calls instead of "interrupted by a crash"

#### Scenario: [KG-SCN-030] Child activity bridges into the parent progress signal

- **WHEN** a child sub-agent makes tool progress while its parent waits on the `Subagent` call
- **THEN** the parent's progress signal advances with a child-activity source marker

#### Scenario: [KG-SCN-031] Subagent declares its authorisation to the watchdog

- **WHEN** the `Subagent` tool runs without an explicit timeout
- **THEN** its own default budget is reported as the current tool deadline, so the effective watchdog threshold never undercuts the tool's own authorisation

### Requirement: [KG-REQ-012] Existing rulings are preserved and every change point is switchable

The change SHALL NOT regress: progress-signal protection, over-authorisation belonging to the tool, the 2026-09-23 reminder-only downgrades, no delegate wall-clock cap, budget counting work rather than waiting, the root never frozen, and the rewind rails. Every change point SHALL have an independent switch with the documented default and a rollback path.

#### Scenario: [KG-SCN-032] Root freeze exemption survives all switches off

- **WHEN** every new switch is off
- **THEN** root sessions are still never frozen by the guard (regression pin)

#### Scenario: [KG-SCN-033] Switch off restores the legacy path

- **WHEN** a change-point switch is turned off
- **THEN** the previous code path is taken and its existing tests stay green
