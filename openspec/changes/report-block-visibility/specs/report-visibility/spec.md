## ADDED Requirements

### Requirement: [RV-REQ-001] Limit the root user-visible face

Root session messages SHALL expose only report block bodies on user-facing surfaces. Non-root session messages other than temp sessions SHALL retain their existing presentation, except that the `<report>` and `</report>` markers SHALL never reach a social channel's text — the channel face removes those two markers and keeps every other byte. Outside content SHALL be available in the existing turn badge. Temp sessions present the SAME face as the root session (author ruling 2026-12-14, picked in the author's temp session): balanced blocks render block bodies only, zero-block replies fold into the turn badge, and an empty pair collapses the whole line.

#### Scenario: [RV-SCN-001] Extract root report bodies

- **WHEN** a root message contains multiple report blocks and outside text
- **THEN** only trimmed block bodies are selected for user-facing text
- **AND** outside text remains available on the folded process face

### Requirement: [RV-REQ-002] Separate child progress from final results

Child intermediate report blocks SHALL use a nonterminal parent progress channel. Final messages SHALL be delivered in full only by the existing result channel.

#### Scenario: [RV-SCN-002] Exclude final report from progress

- **WHEN** a child message is final
- **THEN** its report block is not separately delivered on the progress channel

### Requirement: [RV-REQ-003] Retire the output block kill switch

The `outputBlock.enabled` switch, its shared reader and its web flag SHALL be removed rather than defaulted. Prompt discipline surfaces SHALL inject without consulting any configuration so that no configuration state can produce a full-text fallback.

#### Scenario: [RV-SCN-003] A retired key cannot change any face

- **WHEN** any configuration value is written under `outputBlock.enabled`
- **THEN** the root prompt, the temp section, the ask prompts, the delegate brief, the node footnote, the subagent wrapper and the channel verdict are byte-identical to the no-configuration case
- **AND** the report discipline line is still present on every face (root, temp, ask, delegate brief, node footnote, subagent wrapper)

### Requirement: [RV-REQ-004] Inject the discipline by visibility tier

The report discipline SHALL be injected on the sessions a user reads — the root session, temp sessions and the ask prompts — and on the background launch faces (delegate brief, node protocol footnote, subagent/workflow first-message wrappers; author rollback order 2026-12-14 restored the three background faces reclaimed by the 2026-12-11 tier repair). Every injection site SHALL quote the single catalog constant (`Defaults.OutputBlockRule`) verbatim. The root and temp `PromptSections` conditions are mutually exclusive, so a root/temp session SHALL receive it at most once.

#### Scenario: [RV-SCN-004] Background faces carry the discipline line again

- **WHEN** the delegate brief, a node protocol footnote or a subagent first message is assembled
- **THEN** it contains the report discipline line verbatim from the single catalog constant
- **AND** the line sits in its pre-2026-12-11 position (brief: after the plugin discovery line, before the task; footnote: after the delivery landing line, before the base; wrapper: after the no-sleep-poll rule, worker variant before the reset-hazard line)
- **AND** the root section, the temp section and both ask prompts still carry the constant verbatim

#### Scenario: [RV-SCN-005] Temp and ask faces expose no raw markers

- **WHEN** a temp or ask reply contains a balanced report block
- **THEN** the visible bubble renders only the block bodies
- **AND** no `<report>` or `</report>` marker is visible in the transcript
- **AND** the outside lines are not visible on the reply face (author ruling 2026-12-14: the temp display face is identical to the root session's)

#### Scenario: [RV-SCN-007] Temp zero-block and empty-pair faces match the root face

- **WHEN** a temp reply of the root agent carries no balanced report block, or only an empty pair
- **THEN** the zero-block bubble is folded by default (stamped `data-nf-zero-output`, content kept in the DOM, footer not rendered) and the empty pair collapses the whole line — identical to the root session's faces
- **AND** the turn badge's expand primitive (the same `swapOutputFaces` entry the root face uses) unfolds the full source text and folds it back
- **AND** a non-root temp session keeps its free face verbatim (the frame stamp for temp is always false, so the discipline never swallows it)
- **AND** the temp shell's CSS restore档 (botMode.css) exempts rows carrying the zero/empty stamps — the `!important` conversational restores must never force a folded row open

#### Scenario: [RV-SCN-008] Main-window zero-block badge unfolds and refolds (author ruling 2026-12-14: 修成可点开)

- **WHEN** a root-agent or temp session reply without a report block is folded in the main window (`#chat`), for either the live done path or the history rebuild path
- **THEN** the turn carries a clickable badge header (built for pure zero-block turns; turns containing a report block keep their headerless main-window face unchanged)
- **AND** one click unfolds the zero-block full source via the shared `setZeroBlockExpanded` primitive and reveals the collapsed row (the `data-nf-zero-expanded` stamp, dual row/bubble form, exempts the row from the hide-process-text collapse); a second click refolds it
- **AND** the toggle swaps zero-block bubbles ONLY — report bubbles keep their block-body face and tucked process rows stay tucked (no process drawer in the main window)

### Requirement: [RV-REQ-005] Child progress carries block bodies only

Child progress SHALL stay limited to report block bodies (author rollback order 2026-12-14 restored the pre-2026-12-11 verdict; the 2026-12-11 full-text fallback made every tool-gap narration a progress event and was the root cause of the parent-wake incident fixed in #4710). A message without a balanced non-empty report block, with an unterminated one, or with only an empty pair SHALL produce no progress event; markers SHALL never reach the user-visible progress face.

#### Scenario: [RV-SCN-006] Plain-text child progress produces no event

- **WHEN** a nonterminal child message carries no report block, an unterminated one, or only an empty pair
- **THEN** no progress event is produced
- **AND** a balanced non-empty block still ships only its trimmed bodies
