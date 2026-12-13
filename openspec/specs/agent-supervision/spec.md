## Purpose

Define the engine-level constraint that makes killing a session an authorized action rather than an ambient capability. Every destructive primitive carries a permit minted at one place; detectors only produce suspects. Established by the `kill-gate-llm-judge` change (2026-12-12, author rulings O-2 / O-11 / O-14).

## Requirements

### Requirement: [AS-REQ-001] Single exit for destructive actions

Every destructive action SHALL pass through one gate. A detector (watchdog, loop guard, subagent primitive, node cap, budget) SHALL produce a `Suspect` with an evidence packet and SHALL NOT decide the action itself. The gate SHALL score the suspect, validate that the requested action belongs to the session class's allowed set, and execute exactly one action — or escalate to a human — or do nothing. A `pass` verdict SHALL be zero action and zero human notification (an audit log line is the only trace).

#### Scenario: [AS-SCN-001] Detector output is a suspect, not a kill

- **WHEN** a detector observes a suspicious session
- **THEN** it emits a suspect with the evidence packet and performs no side effect
- **AND** the gate is the only component that consumes a permit and acts

#### Scenario: [AS-SCN-002] No judge assembled means zero action

- **WHEN** the gate runs without a judge leg or without an execution port
- **THEN** the request returns `Triggered` and nothing is killed, frozen, restarted or terminalized
- **AND** the suspect remains auditable in the log

### Requirement: [AS-REQ-002] Compiler-level permit on destructive primitives

Each registered destructive primitive SHALL require a permit argument in its signature, so a new call site that forgets to take one fails to compile. Permits SHALL be single-use, bound to a `suspectId + action`, and expire 60 seconds after issuance; the permit type SHALL be constructible only inside the permit module, through the registered factories (`judge`, `human`, `humanCommand`, `agent`, `lifecycle`, `detector` — `detector` is the transitional source being counted down to zero). A permit minted for another session's model (`agent_control`) SHALL record source `agent` with the initiating session id, never `human`; a permit that carries a card id SHALL be executed only if that card is recorded as answered in the interaction ledger. `lifecycle.cause` SHALL be a closed enum of teardown causes (`SessionDeleted`, `ParentSessionDeleted`, `DispatcherTurnFinished`, `ScheduleWindowClosed`, `ChildTerminalReap`, `DeadBodySettled`), and a human cancel SHALL be authorized as `human`, never as `lifecycle`. A source-level gate SHALL assert the registered primitive list, the enum parity, and that `lifecycle` never appears in a detector file. The judgement legs (`AgentInstructionWriteGate` grey zone, `BashTool` warning grey zone, `AskBashGuard` grey zone, `LoopJudgeLeg`) SHALL apply the same failure semantics at every session depth: a leg that cannot answer (`Unavailable`, timeout, unparsable reply, unassembled) SHALL NOT silently decide — it SHALL keep its own action discipline (fail-closed refuse/ask for the guards, fail-open release for the loop judge) **and** raise exactly one human decision card per segment (`decision-escalation`), and an `escalate_human` verdict SHALL emit a real card instead of only preserving the deterministic verdict. `bot` / `temp` / `ask` sessions SHALL be identified by their session identity (never by `AgentKind.Root`) and SHALL structurally reject `freeze` / hard `restart` / machine `cancel`; every such downgrade SHALL leave an audit trace (`kill-gate-clamp` / `structure-clamp`).

#### Scenario: [AS-SCN-003] A new kill without a permit does not compile

- **WHEN** a contributor calls a registered destructive primitive without a permit argument
- **THEN** compilation fails at that call site
- **AND** the static gate fails when the primitive is called from an unregistered file

#### Scenario: [AS-SCN-004] A permit cannot authorize a different action or outlive its window

- **WHEN** a permit is consumed for an action it was not minted for, after 60 seconds, or for a second time
- **THEN** the gate rejects it — raising in strict mode, logging and skipping the action in production posture
