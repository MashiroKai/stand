## ADDED Requirements

### Requirement: [UDP-REQ-001] Mode defaults to A and B is enabled per project with engine-owned seats

A project with no branch-policy file MUST resolve to mode A: the engine SHALL NOT create a repository or worktree, and the batch runs in the dispatch workspace. Mode B SHALL take effect only when explicitly enabled for the project; once enabled, the engine MUST own repository initialization (when missing), worktree creation from the development line tip, registration under `.stand/registry/`, queueing, merging, and reclamation. Protected targets MUST NEVER be merged automatically in either mode.

#### Scenario: [UDP-SCN-001] A project without a policy file resolves to mode A
- **WHEN** a batch is dispatched to a project that has no `.nebflow/branch-policy.json`
- **THEN** the resolved seat is mode A with no engine-created repository, worktree, or binding
- **AND** the batch runs in the dispatch workspace

#### Scenario: [UDP-SCN-002] Enabling B on a workspace with no git repository creates the repository and a managed worktree
- **WHEN** the author enables mode B for a project whose workspace is not a git repository
- **THEN** the engine initializes the repository, commits the existing workspace content once, creates the managed worktree from the development line tip, and writes its registration file under `.stand/registry/`
- **AND** the seat policy resolves to mode B with an ensured workspace

### Requirement: [UDP-REQ-002] The batch merges its own branch through four fixed steps

A batch SHALL request merging through `deliver submit`. The engine SHALL run merge steps in fixed order: (a) merge the batch branch into the current target tip in a temporary tree without moving the target; (b) run checks only on that merge result; (c) update the target ref by compare-and-swap only when checks pass; (d) void the result and retry from (a) when the target moved during validation. Landing MUST be serialized per target line, with no dedicated acceptance agent or merge session.

#### Scenario: [UDP-SCN-003] Trial merge leaves the target untouched and checks run on the merge result
- **WHEN** a batch submits its branch for merging
- **THEN** the engine computes the merge result in a temporary tree while the target ref stays at its previous commit
- **AND** the check command runs on that merge result, and results from the batch branch alone are not accepted

#### Scenario: [UDP-SCN-004] Target moved during validation voids the result and retries
- **WHEN** the target ref is advanced by another writer while step (b) is running for a batch
- **THEN** the validation result is discarded, the batch keeps its queue position, and the merge is recomputed from step (a) against the new target tip

#### Scenario: [UDP-SCN-005] Occupied target line blocks landing
- **WHEN** the target line is checked out as a working branch in any worktree or the target CAS fails
- **THEN** landing is refused with the owning worktree path reported, and the batch stays queued without moving the target ref

### Requirement: [UDP-REQ-003] Queue waiting is explicit and visible to the batch

Waiting on the merge queue SHALL be an explicit operation (`deliver wait`) that reports the batch id, queue position, current blocker, and lease expiry; it SHALL accept a timeout; on timeout it MUST return a still-waiting status without cancelling the batch or losing its position; when the batch reaches the front and reaches a terminal outcome the wait SHALL return that outcome.

#### Scenario: [UDP-SCN-006] Wait returns visible position and survives timeout
- **WHEN** a batch calls `deliver wait` with a timeout while another batch holds the target slot
- **THEN** the response names the queue position, the blocker and the elapsed time, and after the timeout it returns a still-waiting status while the batch remains queued

#### Scenario: [UDP-SCN-007] Landing is serialized per target line
- **WHEN** two batches target the same line and both have submitted
- **THEN** at most one batch is in merge validation at any moment and the second waits in FIFO order

### Requirement: [UDP-REQ-004] The gate blocks only new red against the baseline and retests flaky failures

The engine MUST run checks itself and MUST NOT rely on the batch report. Results SHALL be collected per test name via JUnit XML, TAP, or the line protocol. When discovery finds several commands, all SHALL run and each SHALL show no new red before landing. A failure SHALL be waived only when the base commit baseline has the same test id and signature; a red baseline MUST NOT block merging. Failures SHALL be retried up to two more rounds; passing in any retry records flaky and does not block.

#### Scenario: [UDP-SCN-008] Red baseline merges and only identical pre-existing failures are waived
- **WHEN** the target base commit fails a set of tests and the merge result fails exactly the same test ids with the same signatures
- **THEN** the gate passes with those failures waived and records the baseline as red without halting the merge

#### Scenario: [UDP-SCN-009] A new failure blocks landing with per-name results
- **WHEN** the merge result fails a test id absent from the baseline list or with a different failure signature
- **THEN** landing does not happen and the wait result lists each new red test id with its signature

#### Scenario: [UDP-SCN-010] Flaky failures are retested and classified
- **WHEN** a test fails in the first run on the merge result and passes in a later retry round
- **THEN** the test is recorded as flaky and does not block landing, while a test that fails all rounds is treated as red

#### Scenario: [UDP-SCN-029] New baseline is inherited from the merge result run
- **WHEN** a merge result passes and lands on the target line
- **THEN** the baseline list for the new target commit is taken from the per-test results already produced on that merge result without re-running (failures failing all three rounds recorded as stable red, flaky ones listed separately), and it is recomputed only when the toolchain environment or gate version changes

#### Scenario: [UDP-SCN-030] All discovered check commands run and all must be clean
- **WHEN** discovery finds more than one check command for the project
- **THEN** the engine runs every discovered command and reports per-test results per command, landing happens only when every command shows no new red, and the panel allows deleting individual commands

### Requirement: [UDP-REQ-005] Behavior changes without matching spec or test changes go to the author

A batch SHALL submit a self-check receipt declaring changed files, tests added or updated, and whether behavior changed. The engine MUST verify the declared changed-file set against the real diff. When source files changed and no test file changed, the batch is sent to the author instead of being merged automatically. A batch MAY contest a mechanical classification, and the contest SHALL go to the author.

#### Scenario: [UDP-SCN-011] Source changed with no test change turns manual
- **WHEN** a submitted batch changes source paths but no test path under the configured test patterns, and the receipt does not justify an unchanged behavior
- **THEN** mode B marks the batch as needing author confirmation and mode A asks the author with the same evidence

#### Scenario: [UDP-SCN-012] Receipt mismatch or contest goes to the author
- **WHEN** the receipt's changed-file list differs from the actual diff, or the batch contests a classification with a reason
- **THEN** the batch is rejected or escalated to the author with both the computed classification and the batch's reason

### Requirement: [UDP-REQ-006] Conflicts are resolved by the batch and merged worktrees are reclaimed

On a merge conflict the batch SHALL resolve the conflict on its own branch and resubmit; if the resolution touches test files or the conflict cannot be resolved, the batch MUST go to the author. A landed worktree that is clean and unpinned SHALL be reclaimed automatically (worktree removed, branch deleted); an unmerged worktree MUST only be listed and MUST NOT be deleted.

#### Scenario: [UDP-SCN-013] Conflict resolved by the batch is retested; test-file resolution turns manual
- **WHEN** step (a) reports a conflict
- **THEN** the batch receives the conflict file list and may resolve and resubmit for a fresh four-step run, and if the resolution modifies a test file the batch goes to the author instead

#### Scenario: [UDP-SCN-014] Landed worktrees are reclaimed and unmerged ones are only listed
- **WHEN** a batch lands and its worktree is clean and unpinned
- **THEN** a cleanup job removes the worktree and deletes the branch, while worktrees of unmerged batches remain on disk and appear only in the listing

### Requirement: [UDP-REQ-007] Protected targets always require the author

When the target line matches the protected targets of the policy, the engine MUST NOT merge automatically in mode A or mode B; it SHALL ask the author through the confirmation card, and the card MUST NOT offer an option to switch the project to automatic merging for that target.

#### Scenario: [UDP-SCN-015] Protected target asks the author in both modes
- **WHEN** a batch targets a protected branch such as `main` or `release/*` in either mode
- **THEN** the engine creates an author confirmation card marked protected, and the batch cannot land without the author's approval

### Requirement: [UDP-REQ-008] A watchdog surfaces delivered-but-unmerged batches and expiry is marking only

The engine SHALL run a watchdog that detects delivered batches whose branch is ahead of the target with no merge commit and no terminal state beyond a threshold and reports them persistently in the project delivery panel, driving mode B merges and issuing a mode A card. Worktrees older than the expiry threshold MUST be marked expired in the panel with a reason and MUST NOT be deleted unless they are merged, clean and unpinned.

#### Scenario: [UDP-SCN-016] Delivered batch is surfaced and driven by the watchdog
- **WHEN** a batch has finished and is ahead of its target line with no merge commit after the watchdog threshold
- **THEN** the delivery panel reports it under delivered-but-unmerged, mode B drives the queue for it, and mode A sends one confirmation card

#### Scenario: [UDP-SCN-017] Expired unmerged worktree is marked but not deleted
- **WHEN** an unmerged worktree is older than the expiry threshold
- **THEN** it is listed as expired with a reason and remains on disk

### Requirement: [UDP-REQ-009] Merge steps are reentrant across restarts

Merge steps SHALL persist intent before mutating the target ref, and a boot reconciliation SHALL run before any new queue work is accepted. If a batch dies in the middle of merging, reconciliation MUST finish the receipt and reclamation when the ref was already updated, and MUST abort the intent and requeue when the ref was not updated. Lease expiry SHALL release stale queue slots.

#### Scenario: [UDP-SCN-018] Boot reconciliation closes an interrupted merge
- **WHEN** the engine restarts after the target ref was updated but before the receipt was written
- **THEN** boot reconciliation completes the receipt, marks the batch landed, schedules reclamation, and accepts new queue work only afterwards

#### Scenario: [UDP-SCN-019] Expired lease releases the target slot
- **WHEN** the queue slot holder's lease expires or the holder is no longer alive
- **THEN** the slot is released and the queued batch keeps or regains its position for a fresh attempt

### Requirement: [UDP-REQ-010] Zero-config defaults and de-overfit discovery

Branch names, check commands, test patterns, spec registries and repository identifiers MUST come from the project policy or engine discovery rather than stand-specific constants. A project with no policy SHALL receive a first-run confirmation card that offers to enable automatic merging, with the target line chosen in the project panel and the detected check commands. The engine SHALL verify the self-check receipt and reject mismatched claims before queueing.

#### Scenario: [UDP-SCN-020] Engine runs the detected check command and rejects mismatched receipt
- **WHEN** a batch submits a receipt whose changed-file list differs from the actual diff, or the engine finds a detected check command for the project
- **THEN** a mismatched receipt is rejected before queueing, and the engine executes the detected command on the merge result instead of trusting the batch's own test output

#### Scenario: [UDP-SCN-021] First completion on a policy-less project offers one-click B enablement
- **WHEN** a batch completes on a project with no policy file
- **THEN** mode A applies, the confirmation card shows the target line and the detected check commands, and accepting automatic merging opens the project panel to choose the target line and writes the policy for mode B

### Requirement: [UDP-REQ-011] Post-land primary checkout fast-forward is opt-out and condition-guarded

After a landing, the engine SHALL fast-forward the primary checkout to the merge result only when the primary checkout is checked out on the target line and has no uncommitted changes. When it has uncommitted changes, is on another branch, or the policy switch (default on) is off, the engine MUST NOT touch the primary checkout and SHALL state the reason in the panel. A fast-forward failure MUST NOT roll back the landing.

#### Scenario: [UDP-SCN-023] Clean primary checkout on the target line is fast-forwarded
- **WHEN** a batch lands on the target line, the policy switch is on, and the primary checkout is on the target line with no uncommitted changes
- **THEN** the engine fast-forwards the primary checkout to the merge result and records the result in the ledger

#### Scenario: [UDP-SCN-024] Dirty or detached primary checkout is left untouched with a reason
- **WHEN** a batch lands but the primary checkout has uncommitted changes, is on another branch, or the switch is off
- **THEN** the primary checkout is not modified, the reason is shown in the delivery panel, and the landing still stands

### Requirement: [UDP-REQ-012] Delegate prompt lines are injected by project mode at dispatch time

At dispatch the engine SHALL inject mode-specific prompt lines into the batch brief. Mode A lines: work on a branch in the dispatch workspace without creating a worktree, submit the receipt, leave merging to the author's card. Mode B lines: use the engine-created worktree path and branch, `deliver submit` / `deliver wait`, resolve conflicts yourself, expect reclamation after landing. The mode snapshots at dispatch, so a later switch MUST NOT change a dispatched batch's rules.

#### Scenario: [UDP-SCN-025] Mode A batch receives mode A prompt lines
- **WHEN** a batch is dispatched to a project resolving to mode A
- **THEN** its brief tells it to work on a branch in the dispatch workspace without creating a worktree, deliver the self-check receipt, and not merge by itself

#### Scenario: [UDP-SCN-026] Mode B batch receives mode B prompt lines and keeps them across a switch
- **WHEN** a batch is dispatched to a project in mode B and the project is later switched to mode A
- **THEN** its brief names the managed worktree path and branch and instructs `deliver submit` / `deliver wait`, self-resolved conflicts and post-land reclamation, and the switch does not alter those rules for that batch

### Requirement: [UDP-REQ-013] Mode A pre-checks the merge result before asking the author

After a mode A batch submits, the engine SHALL run steps (a) and (b) as a pre-check without holding the queue lease. Conflicts, new red results, or unverifiable results MUST be returned directly to the batch without an author card; a clean pre-check SHALL produce the card showing the results. When the author confirms and the target tip and batch commit are unchanged, the engine SHALL reuse the pre-check results and perform only steps (c) and (d).

#### Scenario: [UDP-SCN-027] Failed pre-check returns to the batch without a card
- **WHEN** a mode A batch submits and the pre-check finds a conflict, a new red, or unverifiable criteria
- **THEN** the outcome is returned to the batch directly, no author card is created, and no queue lease was held

#### Scenario: [UDP-SCN-028] Clean pre-check shows the card and confirmation reuses results
- **WHEN** the pre-check is clean, the author card displays the results, and the author confirms while the target tip and batch commit are unchanged
- **THEN** the engine reuses the pre-check results and runs only steps (c) and (d)

### Requirement: [UDP-REQ-014] Enabling mode B configures the target line in the project panel

When mode B is enabled, the engine MUST let the author pick the target line in the project panel: the default is the current branch and any existing branch (such as `feat/base`) is allowed; the engine MUST NOT create a `dev` branch automatically. If the chosen target line matches the protected targets, the panel SHALL prompt on the spot to choose another line or unprotect it.

#### Scenario: [UDP-SCN-022] Target line is picked in the panel with a protected-hit prompt
- **WHEN** the author enables mode B on a project and picks a target line in the panel
- **THEN** the panel defaults to the current branch, lists existing branches only without creating `dev`, and when the picked line matches the protected targets it prompts on the spot to change the line or unprotect it

### Requirement: [UDP-REQ-015] Automatic merge follows pre-merge, test-on-merged-result, local fix, then green landing; the baseline never carries red

Every automatic merge SHALL follow this order (author statement 2026-12-16): (1) pre-merge the current target line into the batch's own local independent branch; (2) run merge-time checks on that merged result, never on the unmerged branch tip; (3) when any red appears, the batch MUST fix it on its own branch and re-test until no new red remains; (4) only after all local checks pass with no new red may the merged result land on the target line; (5) the baseline MUST NEVER carry red. Existing baseline reds are legacy debt to be cleared, not permission to land new red.

#### Scenario: [UDP-SCN-031] Pre-merge into the batch branch and test the merged result
- **WHEN** a batch is ready to land on the target line
- **THEN** the target line tip is pre-merged with the batch's local branch into a merged result M, checks run on M rather than on the unmerged branch tip, and the target ref stays unchanged until landing

#### Scenario: [UDP-SCN-032] Red found on the merged result is fixed on the batch branch and re-tested until no new red
- **WHEN** the merge-time checks on merged result M report a red result
- **THEN** landing does not happen, the per-test red results are returned to the batch, and the batch fixes them on its own branch, resubmits, and is re-tested on the new merged result until no new red remains

#### Scenario: [UDP-SCN-033] Only a green merged result lands and the baseline never carries red
- **WHEN** the merge-time checks on merged result M report no new red
- **THEN** step (c) may land M on the target line, and no red shall be introduced onto the baseline by this or any other landing

### Requirement: [UDP-REQ-016] Merge-time test scope is three layers: L0 fast static gates, L1 affected-scope tests, L2 full suite only at the release gate

Merge-time verification SHALL use L0 + L1 on every batch; L2 (full suite) SHALL run only before a release, packaging or online publication, on explicit author request, or for a cross-domain large change (several batches merged or shared core touched). L1 test selection SHALL follow a conservative path-to-test-set mapping: a change to a shared module, global style or shared component widens the scope, and cross-domain changes escalate to L2.

#### Scenario: [UDP-SCN-034] L0 fast static gates run on every merge batch in seconds
- **WHEN** a batch undergoes merge-time verification
- **THEN** the L0 fast static gates run on the merged result every batch: format gate, gate A (`check-resource-field-surfaces`), dead-copy gate, js-types type check, CSS structure gate when CSS is touched, and other cheap gates the change touches

#### Scenario: [UDP-SCN-035] L1 selects affected tests from the path mapping and escalates conservatively
- **WHEN** the batch diff touches source code, frontend scripts, styles, check scripts or shared modules
- **THEN** the affected test set is selected from the path-to-test-set mapping (compile plus related suites/specs/check tests), shared module, global style or shared component changes widen to every dependent spec, and a cross-domain large change escalates to L2

#### Scenario: [UDP-SCN-036] L2 full suite runs only on release, author request or cross-domain large change
- **WHEN** a batch merges and none of the L2 triggers applies (no impending release or packaging, no explicit author request, not a cross-domain large change)
- **THEN** the full suite is not run at merge time because merge-time no-new-red rests on L0 + L1, and the full suite remains reserved for the release gate
