## REMOVED Requirements

### Requirement: [RV-REQ-001] Limit the root user-visible face

**Reason**: The report block is retired (author order 2026-12-14 21:14). No session filters assistant text; the process-visibility toggle touches tool / thinking / background-wait rows only.

**Migration**: Root, bot, temp and ask faces render assistant text verbatim. Legacy transcripts are rewritten once by the startup migration (see `agent-finish` AF-REQ-007); no display-time marker handling remains.

### Requirement: [RV-REQ-002] Separate child progress from final results

**Reason**: The block-based progress channel is deleted with `ChildReport` / `ChildReportJournal`. The executor's deliverable is the `Finish` call (see `agent-finish` AF-REQ-001); intermediate narration stays in the executor's own transcript.

**Migration**: `routeChildProgress`, `parkChildReport`, `TurnBoundaryDrains.isProgressNotice` and the supervisor's report-recovery leg are removed; no replacement channel in this change.

### Requirement: [RV-REQ-003] Retire the output block kill switch

**Reason**: Obsolete with the mechanism it gated; `Defaults.OutputBlockRule` and every injection site are deleted.

**Migration**: None — the discipline line no longer exists on any face.

### Requirement: [RV-REQ-004] Inject the discipline by visibility tier

**Reason**: There is no discipline to inject. Executor prompts carry the `Finish` contract instead (`Defaults.FinishRule`); user-facing prompts carry visualization advice only.

**Migration**: Root order-375 and temp order-374 sections removed; ask prompts, delegate brief, node footnote and subagent wrappers drop the report line.

### Requirement: [RV-REQ-005] Child progress carries block bodies only

**Reason**: The progress channel is deleted (see RV-REQ-002).

**Migration**: None.
