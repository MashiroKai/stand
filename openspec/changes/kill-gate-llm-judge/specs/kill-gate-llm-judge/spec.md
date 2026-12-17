# Kill gate: engine triggers, small model judges, failure escalates to a human · capability deltas

## ADDED Requirements

### Requirement: [KG-REQ-001] Destructive actions require a permit

The engine SHALL perform every terminate / cancel / freeze / hard-recover / terminalize action only while holding a permit issued either by the small-model judge verdict or by an explicit human click, or — for the non-detector lifecycle legs only (session deletion, parent session deleted, dispatcher turn finished) — a permit with the explicit `lifecycle` origin. A permit SHALL be single-use, bound to one suspicion identity and one action, and SHALL expire 60 seconds after issuance. Detectors SHALL NOT execute destructive actions themselves.

The `lifecycle` origin SHALL carry a `cause` drawn from a closed enumeration of exactly those three legs; free text SHALL NOT be accepted, and the static gate SHALL assert that the enumeration and the primitive manifest agree member for member. An explicit user cancel is a human click and SHALL take the `human` origin with its click id — it is never a `lifecycle` leg, because a lifecycle row erases the authorising subject.

The destructive primitives SHALL require the permit at the type level: a call site that omits the permit argument SHALL NOT compile, and the permit constructor SHALL NOT be visible outside the gate's package.

#### Scenario: [KG-SCN-001] Action without a permit is never executed

- **WHEN** any detector asks for a destructive action and the gate holds no permit for it
- **THEN** no primitive is invoked, an audit row records the trigger, and the caller receives a "deferred" outcome

#### Scenario: [KG-SCN-034] Compiler rejects a permit-less primitive call

- **WHEN** a destructive primitive is invoked without a permit argument, or a caller outside the gate's package constructs a permit itself
- **THEN** compilation fails (positive control: removing one permit argument turns the build red), while the static gate and the runtime binding assertions remain in place as supplements

#### Scenario: [KG-SCN-002] Static gate rejects a bypass caller

- **WHEN** a source file outside the permitted caller list invokes a registered destructive primitive, or a detector call site emits the `lifecycle` origin, or a `lifecycle` cause is written as free text instead of a member of the closed enumeration
- **THEN** `scripts/check-kill-gate.mjs` exits non-zero naming the file and the primitive (or the offending cause), and the enumeration is asserted to match the primitive manifest member for member

#### Scenario: [KG-SCN-003] Uninstalled port degrades to trigger-only

- **WHEN** the execution port is not installed (early boot / degraded wiring)
- **THEN** the gate performs zero actions and records the suspicion only (fail-safe, never a silent kill)

### Requirement: [KG-REQ-002] Detection and judgement are separated

Detectors (watchdog, loop guard, sub-agent primitives, node round cap, retry budgets) SHALL be pure suspicion producers carrying an evidence packet. They SHALL NOT contain a destructive branch. The gate SHALL validate the judge's requested action against the session class action set and downgrade an over-reaching verdict to the nearest permitted action while recording the overreach.

A `pass` verdict SHALL be a zero-effect, zero-notification outcome: the judge having found the session healthy is not a thing a human needs to be told. The only human-facing notifications are those attached to a decision the human must make (an escalation card and its reminder ladder), and a passing verdict never enters that ladder.

#### Scenario: [KG-SCN-004] Detector hit with a pass verdict produces zero actions and zero notifications

- **WHEN** the watchdog classifies a session as true-stuck and the judge verdicts `pass`
- **THEN** the round ends with no stop, no cancel, no restart, no freeze and no terminal state; **no** reminder is injected, **no** card is raised and **no** badge is shown to the human; the session is not parked; and the only trace of the verdict is one `kill-gate-verdict` audit row carrying the decision, the reason and the judge model (repeated hits in the same segment emit nothing at all beyond a `kill-gate-dedup` row)

#### Scenario: [KG-SCN-005] Over-reaching verdict is downgraded

- **WHEN** the judge requests `terminate` for a root session
- **THEN** the executed action is the nearest permitted one for that class and an overreach audit row is written

### Requirement: [KG-REQ-003] Judge evidence packet and verdict contract

The judge input SHALL contain at least: session identity and class/depth, task summary, in-flight tool name with elapsed and declared deadline plus remaining authorisation, age of the last progress signal, child/sub-agent activity, background job state, condensed recent rounds, restart/stop history, irreversible side effects, and working-directory liveness. The verdict SHALL be strict single-line JSON; `undecided` SHALL be treated exactly like a malformed reply.

Re-asking SHALL be suppressed by de-duplication on the segment identity, not by a budget or a quiet window: one in-flight call is asked at most once (key = session, tool name and call start), an idle session is asked once per turn (key = session and turn start), and a loop fingerprint is asked once per segment (key = session and fingerprint). A new segment (a changed call, turn or fingerprint) is a new question; the same segment never asks twice. A human button MAY explicitly bypass the de-duplication.

#### Scenario: [KG-SCN-006] Incomplete packet skips the judge and escalates

- **WHEN** a required evidence field cannot be read
- **THEN** the gate does not call the judge and escalates to a human with the missing field named

#### Scenario: [KG-SCN-007] Malformed or undecided reply escalates

- **WHEN** the judge replies with invalid JSON or with `decision: undecided`
- **THEN** the outcome is human escalation and no destructive action is taken

#### Scenario: [KG-SCN-008] The same segment is never asked twice

- **WHEN** the watchdog fires again while the same in-flight call (or the same loop fingerprint) is still current
- **THEN** the judge is not called again and only a `kill-gate-dedup` row is written — a segment whose earlier verdict was `pass` emits no reminder at all, a segment whose earlier verdict was `act` or `escalate` follows the reminder ladder — while a changed call, turn or fingerprint is a new segment and is asked afresh, and an explicit human click may force one more question

### Requirement: [KG-REQ-004] Every judge failure form escalates to a human

Timeout, no verdict (rate limiting or the provider being unavailable — the judge uses one fixed small-model slot and SHALL NOT switch provider on its own), malformed reply, thrown exception, and an `undecided` reply SHALL all produce exactly one outcome: human escalation. The card SHALL offer a "change judge provider and re-ask" button, and the judge provider SHALL change only after the human clicks it. The legacy fail-open (release), the legacy silent-refusal and the automatic candidate chain SHALL be removed from the four existing judge legs. Judge cost SHALL be logged but SHALL NOT gate anything (no hourly cap, no quiet window, no per-episode cap).

#### Scenario: [KG-SCN-009] Timeout escalates instead of releasing

- **WHEN** the judge call exceeds the configured timeout
- **THEN** a card is raised and the session keeps running untouched

#### Scenario: [KG-SCN-010] Rate-limited judge escalates without switching provider

- **WHEN** the judge call fails on rate limiting or provider unavailability
- **THEN** a card is raised, no verdict is recorded, the provider configuration is unchanged, and the card offers "change judge provider and re-ask" — the second question only runs after the human confirms

#### Scenario: [KG-SCN-011] Thrown exception escalates

- **WHEN** the judge leg raises
- **THEN** the exception is logged with its description and a card is raised

#### Scenario: [KG-SCN-012] AskBashGuard lexical grey zone failure shows a card

- **WHEN** the read-only whitelisted command is refused only by the raw metacharacter scan and the judge is unavailable
- **THEN** a permission card is raised instead of the silent refusal (behaviour change), and an unreachable human keeps the deterministic refusal
- **Note**: `AskBashGuard` was retired by the 2026-12-13 author ruling (`c5960f08d`) and deleted in `766ffd4e2`; ask Bash now runs the generic path (`AgentSessionExecution.executeTool` → `BashTool`), so this gate no longer exists. The remaining failure-escalation legs are `AgentInstructionWriteGate`, `BashTool` warning grey zone and `LoopJudgeLeg`.

### Requirement: [KG-REQ-005] All session depths share one judgement chain

Sessions at every depth (root, bot, temp, delegate, sub-agent, flow node, dispatcher) SHALL use the same judge chain. The `depth == 0` scoping of the loop judge SHALL be removed while the deterministic detector thresholds and the root freeze exemption stay unchanged.

#### Scenario: [KG-SCN-013] Sub-session goes through the same chain

- **WHEN** a depth>0 session earns a loop-guard Freeze verdict
- **THEN** the judge is consulted exactly as for a root session (no deterministic shortcut)

#### Scenario: [KG-SCN-014] Scope switch restores the old gating

- **WHEN** the all-depth switch is off
- **THEN** the judge is consulted only for depth 0 (previous behaviour, negative control)

### Requirement: [KG-REQ-006] Session-class action sets are enforced structurally

The gate SHALL reject actions outside the class set before asking. The protected classes are the three current session classes `bot`, `temp` and `ask` (identified structurally: `sessionKind` equal to `bot` or `temp`, or an `ask:<hash>` session identity / `ask` agent name — never the registry `AgentKind`), and they SHALL allow only remind / inject / rewind-and-retry / terminate-the-current-turn / escalate, while structurally rejecting machine-triggered freeze, watchdog restart and cancel (a human click may still cancel). Delegates, sub-agents and flow nodes SHALL additionally allow freeze, restart and cancel.

#### Scenario: [KG-SCN-015] A protected class never freezes even when the judge asks

- **WHEN** the judge returns `act(freeze)` for a `bot` session
- **THEN** the executed action is `remind`, and the card is offered as the human-facing alternative

#### Scenario: [KG-SCN-016] Delegate may freeze and wait for a human

- **WHEN** the judge returns `act(freeze)` for a delegate session
- **THEN** the session is frozen with the verdict reason and a card is raised so a human can choose otherwise

#### Scenario: [KG-SCN-035] Temp and ask sessions share the protected action set

- **WHEN** a session with `sessionKind = temp` or an `ask:<hash>` identity receives `act(restart)` or `act(freeze)` from the judge
- **THEN** the action is downgraded to `remind` (no restart, no freeze), the class is resolved from the session metadata rather than `AgentKind`, and the root identity predicate is not duplicated outside its single definition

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
- **THEN** the click resolves to exactly one gate action, one resume, or one judge-provider change — each with its matching permit or config write (an unmapped button is a test failure)

### Requirement: [KG-REQ-008] Awaiting a human is not a freeze

While a card is open the session SHALL keep the existing human-in-the-loop wait status, SHALL NOT be frozen, SHALL NOT consume stall or loop recovery budgets, SHALL be exempt from the watchdog, SHALL accept user messages, and SHALL pause a running child sub-agent until a human clicks continue. A parent waiting on a child that is itself awaiting a human decision SHALL NOT be judged stuck.

The pause SHALL be minimal-loss: the in-flight tool call is allowed to finish (its result is persisted and never re-run), the child stops before the next model call, the pause is not a freeze (no TTL, no auto-resume), and while paused the child SHALL stay exempt from the sub-agent liveness window, from its own watchdog and from the parent's watchdog.

The kill-gate wait SHALL be a distinct wait type whose deadline is absent by default. The bounded permission wait (default 600 s, fail-closed deny, `NEBFLOW_PERMISSION_WAIT_TIMEOUT_SEC`) SHALL NOT apply to it: expiring that timer into a denial would otherwise be an implicit release, which the ruling on never-auto-releasing forbids. An explicitly configured kill-gate deadline SHALL only add a reminder, never a release and never a denial.

#### Scenario: [KG-SCN-021] Waiting on a card does not restart or terminalize

- **WHEN** a session is parked on a kill-gate card across many watchdog ticks
- **THEN** no stop, restart, freeze or terminal state occurs, and the recovery budget counters stay unchanged

#### Scenario: [KG-SCN-022] User message answers the card

- **WHEN** the user sends a message to a session parked on a kill-gate card
- **THEN** the message is accepted immediately and an explicit "continue" releases the session like a `放行` click

#### Scenario: [KG-SCN-023] Parent is exempt while its child awaits a decision

- **WHEN** a parent is waiting on a `Subagent` call whose child session is parked on a kill-gate card
- **THEN** the parent produces no suspicion that round (activity fact present), documented as a trigger-free tick

#### Scenario: [KG-SCN-036] The permission wait timer never applies to a kill-gate card

- **WHEN** a kill-gate card stays open across three 10-minute permission-wait periods
- **THEN** the session is neither denied nor released, only reminders are emitted, and the audit row states that the permission timer was not applied

#### Scenario: [KG-SCN-038] Running child sub-agent is paused and resumes only on a click

- **WHEN** a session with an in-flight child sub-agent escalates to a kill-gate card
- **THEN** the child finishes its current tool call, persists the result, stops before the next model call, is exempt from the liveness window and both watchdogs while paused, and continues from that point only after a human clicks "continue" (no completed tool call is re-run)

### Requirement: [KG-REQ-009] Nobody comes: wait forever, remind on a ladder

A kill-gate card SHALL NOT expire into an action (author ruling: never auto-release, remind only — fixed, not a configurable default). Reminders SHALL escalate on a ladder (for example 10 min, 30 min, then every 2 hours) and SHALL be the only automatic effect. A genuine freeze chosen by the judge or a human MAY keep its TTL, and a TTL-based release SHALL be recorded as an explicit auto-release row.

#### Scenario: [KG-SCN-024] Card never auto-releases

- **WHEN** a card stays open for hours
- **THEN** reminders are emitted on the ladder and the session state is unchanged

#### Scenario: [KG-SCN-025] Freeze TTL release is recorded as auto-release

- **WHEN** a session frozen by an explicit verdict reaches its TTL
- **THEN** it resumes and the resume is logged as `auto-release` with the TTL value

### Requirement: [KG-REQ-010] Every destructive action records its permit source

Every executed destructive action SHALL emit an audit row carrying the permit id and its source (`judge`, `human`, or the explicit `lifecycle` origin reserved for the non-detector legs: session deletion, parent session deleted, dispatcher turn finished), the suspicion id, the action, and the outcome. The `lifecycle` cause SHALL be a member of a closed three-member enumeration rather than free text, and an explicit user cancel SHALL be recorded as a `human` permit with its click id. A detector call site emitting `lifecycle` SHALL be a static-gate failure. A log-scan assertion SHALL fail when an execution lacks a permit source. Human clicks SHALL be persisted as a calibration corpus.

#### Scenario: [KG-SCN-026] Execution rows carry the permit source

- **WHEN** any destructive action executes
- **THEN** the `kill-gate-exec` row contains permit id and source

#### Scenario: [KG-SCN-027] Blind kill assertion fails the build

- **WHEN** the log scan finds an execution row without a `judge`/`human` permit source
- **THEN** the assertion script exits non-zero and names the row

### Requirement: [KG-REQ-011] Breaker, interrupted-round persistence and progress bridging

The restart breaker SHALL count consecutive same-shape restarts that produced no new progress signal, and on reaching the threshold SHALL escalate to a human instead of failing or freezing. The interrupted round SHALL be persisted before the action executes, the recovery prompt SHALL state the true cause and source, and sub-agent tool activity SHALL count as the parent's progress signal.

A judge-authorised `terminateTurn` on a protected class SHALL resume from the existing minimal-progress-loss machinery: a machine-readable completed-work checkpoint and a resume handoff are written before the turn is terminated, the boundary is pinned to the last completed tool call, and the resume SHALL re-send that call's result once as the trigger for the next model call (not a system prompt), so no completed tool call is re-run. When the boundary holds no completed tool call at all the gate SHALL escalate to a card instead of resuming. The recovery prompt SHALL state the real cause and that finished work must not be redone, and the resume SHALL be capped with growing gaps; once the cap is exhausted the outcome is a human card rather than another automatic resume. Automatic restarts by rules or the watchdog remain forbidden for those classes: resuming the current turn by re-sending the tool result is the only automatic exception, and it SHALL end the turn in place — the supervisor's crash-restart leg SHALL NOT be entered (no restart, no actor replacement, no prompt re-injection, no restart-budget increment), so a judge-authorised termination is distinguishable from a crash in the trace.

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

#### Scenario: [KG-SCN-037] Terminated turn resumes by re-sending the last tool result

- **WHEN** the judge verdict is `act(terminateTurn)` on a `bot`, `temp` or `ask` session
- **THEN** the completed-work checkpoint and the resume handoff exist before the turn is terminated, the boundary is pinned to the last completed tool call, that call's result is re-sent once as the trigger for the next model call (completed tool calls are not re-run), the recovery prompt names the real cause instead of a crash — and a round with no completed tool call escalates to a card instead of resuming, with the resume capped and a human card once the cap is exhausted

#### Scenario: [KG-SCN-039] Terminated turn never enters the crash-restart leg

- **WHEN** the judge authorises `act(terminateTurn)` for a `bot`, `temp` or `ask` session
- **THEN** the turn ends inside the same session and the same actor: the crash-restart leg of `BackoffSupervisor` is NOT entered — no restart, no actor replacement, no re-injection of the original prompt, no restart-budget increment — the minimal-progress-loss resume re-dispatches the last completed tool result instead, and `trace.json` records the termination as a judge-authorised turn end (`cause=judge-verdict`) rather than a crash (negative control: a genuine crash of the same session still takes the restart leg)

### Requirement: [KG-REQ-012] Existing rulings are preserved and every change point is switchable

The change SHALL NOT regress: progress-signal protection, over-authorisation belonging to the tool, the 2026-09-23 reminder-only downgrades, no delegate wall-clock cap, budget counting work rather than waiting, the root never frozen, and the rewind rails. Every change point SHALL have an independent switch with the documented default and a rollback path.

#### Scenario: [KG-SCN-032] Root freeze exemption survives all switches off

- **WHEN** every new switch is off
- **THEN** root sessions are still never frozen by the guard (regression pin)

#### Scenario: [KG-SCN-033] Switch off restores the legacy path

- **WHEN** a change-point switch is turned off
- **THEN** the previous code path is taken and its existing tests stay green
