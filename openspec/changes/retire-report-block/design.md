# Retire the report block; executors end with `Finish` — design

## 1. Two tiers, one predicate each

| Tier | Sessions | How the turn ends | User face |
|---|---|---|---|
| User-facing | root (Nebula), bot, temp, ask | plain text, as today (no tool calls ⇒ turn ends) | verbatim — what the model writes is what renders |
| Executor | delegate, Subagent (blocking / worker), flow node | **`Finish` tool call** — the call ends the turn | Finish card (status pill + summary + artifact chips) |

The tier is decided by a single predicate `FinishPolicy.isExecutorSession(agentDef, depth, parentRef, sessionId, isFlowNode, tempSession = false, askSession = false)` = has a supervisor (`parentRef.isDefined`) or lives at `depth > 0` or is a delegate session (`DelegateSessions.isDelegateSession`) or is a flow node — and is not the root, not a temp session and not an ask session. The two identity facets are explicit parameters because the tool-list face (`buildAllowedToolSet`) has no `parentRef` but does carry `tempSession` / `askSession`; `depth > 0` covers supervised children there. Root (`RootAgentIdentity.isRootAgent`) is never an executor. The predicate decides (a) whether `Finish` is offered, (b) whether the turn-boundary rules of §4 apply. It replaces the three-way "is this a report face" predicate (`outputTag.isReportDisciplineFace`, `stampSourceIdentity`, `isTempSessionRow`) with one that has nothing to do with display.

## 2. `Finish` contract

```
Finish(
  status:      "done" | "waiting",           // required
  summary:     string,                        // required — the deliverable, markdown; visualization allowed
  artifacts:   [{ path, kind?, note? }],      // optional — ABSOLUTE paths of files produced
  verification:string,                        // optional — what was run and the result
  issues:      [string]                       // optional — blockers / unresolved / risks
)
```

Rules (ruling 2026-12-14 21:24: five fields):

- **Sole call.** `Finish` must be the only tool call in the assistant message. Any other call alongside it ⇒ the whole batch is rejected with a `ToolError` naming the rule; the model retries (the fail-safe path, one extra round, only on a protocol error).
- **Terminal.** When the batch is exactly one `Finish` and its arguments validate, the engine does **not** call the LLM again. There is no "final message" after the call; the arguments are the result. Text the model wrote next to the call is narration (kept in the transcript, streamed, not part of the deliverable).
- **No result back to the model.** The transcript still gets a `tool_result` (`"accepted"`) so the message pair stays valid for providers that reject an unanswered `tool_use` and so a later Mail wake-up sees a coherent history — but it is never sent to the model inside the ending turn.
- **`waiting` is for external waits only** (a Mail from another session, an author approval, an engine restart). Calling `Finish(status = waiting)` while Bash background jobs are in flight ⇒ `ToolError` naming bgwait (§4). `waiting` replaces the text-parsed `finish | standby` self-report slot and the `NudgeIdle` "declare standby or finish" reminder: standing by is now an explicit act.
- Tool gating: `Finish` is offered only when `FinishPolicy.isExecutorSession` is true. Root / bot / temp / ask never see it, so they cannot end by tool.

### Engine mechanics (hook points)

1. `handleLlmCompleteBranch` (`AgentFinishTurn.scala:182`) — the `toolCalls.nonEmpty` branch keeps going through `pipeToolExecutions`; `routeChildProgress` is deleted. No new branch here: `Finish` rides the normal tool pipeline so history, persistence and crash recovery are unchanged.
2. `Finish.call` validates against the schema, the sole-call rule and the in-flight rule (§4); returns `ToolExecResult(content = "accepted", finish = Some(FinishPayload))` or a `ToolError`. **Deviation (implemented):** the field lives on `shared.ToolExecResult` (the engine-internal tool result), not on `ContentBlock.ToolResult` — the latter is the provider wire type and must stay byte-identical to the provider protocol. `ToolExecResult` gains `finish: Option[FinishPayload] = None`; the sole-call rule is the pure predicate `FinishTool.violatesSoleCall(callNames)` so the batch guard and its spec share one expression.
3. At the `ToolsComplete` boundary (`AgentSessionExecution.pipeToolExecutions` / the deferred branch), before `pipeLlmCall`: if any result carries `finish`, call `finishViaTool(payload)` instead of the next LLM round.
4. `finishViaTool` = the tail of `finishTurn` (`AgentFinishTurn.scala:249`): `turnFinal` is the assistant message that carries the `ToolUse` (already appended by the batch), `AgentStreamEvent.Done(finalText = summary)`, then `AgentEvent.Completed(sessionId, messages, turnFinal, finish = Some(payload))` to the same settle targets (`resolveSettleTargets`), then idle. `ChildReportJournal` slot bookkeeping is deleted.
5. `AgentEvent.Completed` gains `finish: Option[FinishPayload] = None` (same additive pattern as `turnFinal`: every existing constructor stays byte-identical).
6. Protected executions (`finishTurnBody` protected branch, `AgentFinishTurn.scala:355-414`): the text payload stays `receiptPrefix + summary + diagnostic + chainLossNote` (the `[Execution Receipt: …]` honest-relay guard is untouched); `metadata.finish` carries the structured payload for the card.

### Recovery

The payload lives in the persisted `ToolUse` input. If the actor dies between the batch boundary and `finishViaTool`, the supervisor's cap-forced terminal reads the transcript tail: a trailing `Finish` `ToolUse` is mapped to the same `Completed(finish = …)` shape. `ChildReportJournal`, its park/retry legs and `BackoffSupervisor.pendingRecovery` for reports are deleted.

## 3. Supervisor mapping (`DelegateTerminal.onCompleted`)

Signature gains `finish: Option[FinishPayload]`.

| Arrival | Outcome |
|---|---|
| `finish.status == done` | `Outcome.Release(summary)`; parent payload = `"${description}":\n${summary}` + artifacts list + verification + issues (text form for the parent model); `metadata.finish` = payload (structured form for the card) |
| `finish.status == waiting` | `Outcome.Standby(detail = summary, declared = true)` — task row stays running, Mail wakes it |
| no `finish`, text ended the turn (executor) | §4 |

`DelegateJudge.TerminalInput.selfReport` is filled from `finish.status` (`"finish"` / `"standby"`) — the judge itself is unchanged (annotation only).

## 4. Waiting and the turn boundary (rulings 2026-12-14 21:24 / 21:36: 不准擅自结束回合；只约束执行面)

An executor may not end its turn while its own background work is still in flight. Waiting is explicit, bounded and inside the turn — three layers, the model-facing one first:

**Layer 1 — explicit bounded wait (tool).** Bash background jobs: the existing bgwait (`Bash` with `background_job_id` + `timeout`; ≥60 s clamp, default 300 s, max 1 h; the job is never killed; on timeout the model calls again). Children: the blocking `Subagent` tool is the only child form — it blocks inside the turn until the child returns, unchanged; no wait primitive is added for children.

**Layer 2 — turn-boundary rule.** When an executor's model response would end the turn with plain text and no `Finish`:
- background jobs in flight ⇒ the ending is **not accepted**: the engine injects one reminder naming the count and the primitive ("2 jobs in flight — wait with bgwait; do not end the turn") and continues the turn (one model call). Bounded: `MaxInFlightReminders = 3`.
- nothing in flight ⇒ one reminder "call `Finish`" (`MaxFinishReminders = 1`); after it is spent the text is accepted as `done` with `summary = text` and a `[no-finish]` annotation.
- protected / external executors have no reminder path ⇒ they go straight to layer 3.

**Layer 3 — engine hold (existing, unchanged, safety net).** `Completed` is not released while `BgTaskRegistry.waitingFor` is non-empty (`nebflow.bgGate.completionHold`): the parent never sees a false completion; when the set drains the executor is woken and must `Finish`. This is what catches a model that ignores every reminder.

Scope (ruling 2026-12-14 21:36; author ruling 2026-12-15 07:18 PR-B item 2): the rule applies to executors only. Root and temp sessions keep "end the turn, get woken" — a human is watching and the wake is visible. That sentence lives only in the Bash tool description (tier-aware: executors read "wait with `background_job_id` + `timeout`"); `NoSleepPollRule` is **deleted** in PR B (not injected into root / temp, no reverse injection). The executor prompts quote `ExecutorWaitingRule`.

## 5. User-facing face: no filter

- Assistant text renders verbatim on every path: live stream, `finishAi`, history rebuild, two-phase first paint, in-flight replay, sidebar popup replay, ask dialog, quote snapshot, copy button, session-list preview, WeChat / Feishu outbound.
- Intermediate narration (text emitted next to tool calls) renders like any other assistant text. Whether tool rows / thinking rows / background-wait rows are visible stays with the existing display toggle, renamed `nf-hide-main-process` (was `nf-hide-main-non-report`); it no longer has any rule that touches text bubbles.
- The dual face `nf-main-filtered` / `nf-main-original`, the zero-block / empty-pair stamps and the badge's "swap to raw source" behaviour are deleted. The turn badge remains the process toggle only.
- Voice guidance (`PromptCatalog.scala:106-117`) keeps: conclusion first, reasoning-is-the-deliverable for analysis questions, plain-text-channel constraints, bold on the keyword. It drops: "inside the `<report>` block", the `<details>` at-the-bottom line, the wrap-everything line. It gains one visualization line: structure through uicard / Card / mermaid / GFM tables where scanning helps, short paragraphs where understanding helps, files and images through Pop — advice, not a gate.

## 6. Front-end removal inventory and the Finish card

Delete outright: `web/js/outputTag.js`; in `utils.js` `_outputTagsBalanced`, `_outputTagsBalancedOn`, `_maskCodeFences`, `RE_OUTPUT_PAIR`, `extractOutputInner`, the `opts.report` branch of `renderMarkdownWithMath` (`utils.js:~1033`) and the `filtered` copy branch (`utils.js:3782`); `outputFirstPaintText`, `applyReplayFace`, `displayOutputText`, `isOutputFaceEmpty`, `markZeroBlockFace`, `setZeroBlockExpanded`, `setOutputExpanded`, `isReportDisciplineFace`; every call site in `chat.js` (stream face `:963-972`, `finishAi` `:1016-1043`), `persistence.js`, `chat/historyReplay.js`, `sidebar.js`, `askDialog.js`, `chatSearch.js`, `msgQuote.js`, `chat/durationBadges.js`, `rootName.js` (`isTempSessionRow` if unused elsewhere); `turnGroup.js` `swapOutputFaces` / `swapZeroFaces` / `rowHasZeroFace` and the zero-badge toggle; `chat.css` rules for `data-nf-zero-*`, `data-nf-empty-*`, `nf-output-raw`, `nf-main-no-report`, `nf-main-filtered` / `nf-main-original`; `botMode.css` restore rules `:672-724` (no stamp can land any more, so nothing to restore); `chat/previewPlainText.js` / `PreviewPlainText.scala` report rules.

Finish card (`web/js/finishCard.js`, new): rendered wherever a `Finish` tool call is displayed — the executor's own transcript (replacing the generic tool card for this name) and the parent's injected result bubble (the `{{delegate:…}}` composite carries `finish`). Layout: status pill (`done` / `waiting`), `summary` as full markdown (uicard / mermaid / tables render), `artifacts` as file chips (click ⇒ Canvas / download; the root Pops them per its own prompt rule), `verification` and `issues` in one collapsible. Streaming: while the tool arguments are still arriving the card shows a "submitting result" placeholder; it renders once the arguments parse. Mobile: single column.

## 7. Legacy transcripts — one-shot migration (ruling 2026-12-14 21:24)

No display-time strip survives. A startup-time, idempotent migration `ReportBlockMigration` runs once per data root:

1. Marker `dataRoot/.migrations/report-block-retired.json` (version, timestamp, per-source counts). Present ⇒ nothing runs.
2. Sources, enumerated at implementation and pinned by the spec: the engine transcript store and the UI history (`sessions/*.ui.json`) — every persisted assistant `text`. Already-delivered ledger / mail / outbox payloads are not rewritten (they are historical records, not replay sources).
3. Removal is fence-aware (the existing `_maskCodeFences` rule lives in the migration only and is deleted afterwards): a literal marker inside a ``` fence, a `>` blockquote line or an inline code span is content and stays.
4. Before writing: a dry-run pass logs per-file counts; every touched file is copied to `dataRoot/.migrations/report-block-retired/backup/`; writes are atomic (temp + rename). Second run must report zero hits (spec).
5. The recall index is rebuilt (`stand recall --rebuild` semantics) from the migrated rows.

Why startup-time rather than a CLI: four devices carry their own data roots; a CLI depends on someone remembering to run it on each one, and an un-migrated root would show raw markers with no runtime code left to hide them.

## 8. Memory and channels

- `VisibleMessageFilter`: assistant `textContent` goes to the small-LLM extractor as-is (no `extractReports`). Tool-call messages contribute their narration only.
- `SmallLlmMemoryExtractor` / `MemoryRegressionSuite` fixtures that rely on the tag are rewritten to plain text.
- WeChat / Feishu outbound seams call `OutboundText.toPlain(text)` directly; `extractGated` and the `rootSession` flag disappear. `stampSourceIdentity` / the `isRoot` frame field are deleted unless another consumer is found during implementation (grep at implementation time; recorded in tasks).

## 9. Prompt edits (single source, verbatim constants)

- Delete `PromptCatalog.Shared.OutputBlockRule` and `nebflow.shared.Defaults.OutputBlockRule`; remove the seven injections: `PromptSections` order-375 (root) and order-374 (temp), `AskContextAssembler.promptFor`, `AskGitVizPrompt.build`, `DelegateTool.assembleBrief` (`outputRuleBlock`), `NodeEngineContract.protocolFootnoteFor`, `BlockingSubagent.promptWithRule` / `promptWithWorkerRule`.
- `Defaults.FinishRule` (one constant, quoted verbatim at three sites): "End the task by calling `Finish` with status / summary / artifacts / verification. The call is the deliverable and it ends your turn — nothing written after it is read. `status = "waiting"` is only for external waits (Mail, an approval, an engine restart)."
- `Defaults.ExecutorWaitingRule` replaces the executor copy of `NoSleepPollRule`: "Start long work with `run_in_background: true`, then wait inside the turn with `background_job_id` + `timeout` (bgwait). Never end the turn while a job is still running; never `sleep` or poll."
- Sites: `DelegateTool.BriefReportLine` (new wording) + `DelegateTool.assembleBrief` layout, `PromptCatalog.Roles.NebflowDelegatePrompt` "Finish and waiting", the node footnote (`NodeEngineContract.protocolFootnoteFor` — **deviation (implemented):** `NebflowNodePrompt` no longer exists in the tree, only comment/checker literals mention it; node terminal semantics ride the footnote constant), the subagent first-message wrapper (`BlockingSubagent.promptWithRule` / `promptWithWorkerRule`); the Bash tool description gets a tier-aware waiting sentence. `NoSleepPollRule` is **deleted** in PR B (author ruling 2026-12-15 07:18): the constant and every remaining reference disappear; no root / temp section is injected in its place — root / temp "end the turn, get woken" is carried only by the tier-aware Bash tool description sentence (§4, §14 item 3).
- The `Finish` tool description carries the full field contract (tool descriptions are the usage contract in this repo).
- Nebula root `## Voice` edits per §5; "write the full derivation inside the `<report>` block" ⇒ "write the full derivation in your reply".
- Test pins: `SleepPollStartupRuleSpec` (background faces carry `FinishRule` + `ExecutorWaitingRule`, never `OutputBlockRule` / the end-your-turn sentence), `NebulaPromptOutputStyleGateRetiredSpec` / `PromptSectionsSpec` (no report section on any face), `scripts/check-prompt-single-source.mjs` / `check-ack-phrases.mjs` updated.

## 10. Rollout order

1. **PR A — executors (additive).** `Finish` tool, `FinishPolicy`, `ToolResult.finish`, `ToolsComplete` hook, `finishViaTool`, `Completed.finish`, supervisor mapping, turn-boundary rule (§4 layer 2) on top of the existing hold (layer 3), Finish card, executor prompts switched to `FinishRule` + `ExecutorWaitingRule`. Delete `ChildReport` / `ChildReportJournal` / `routeChildProgress` / `isProgressNotice` and the three background `OutputBlockRule` injections in the same PR (executors stop producing blocks, so the progress channel has nothing to carry). Report block on user-facing faces still exists here, untouched.
2. **PR B — user-facing faces (removal + migration).** §6, §7, §8, root / temp / ask prompt edits, `OutputBlock.scala` deleted. Every spec in the inventory rewritten or deleted. The migration ships in the same PR as the code removal (a root migrated before the code is gone would re-grow markers; code gone before migration would expose raw markers).
3. Each PR lands green on its own; at no point does a face exist that can hide text.

## 11. Risks

- Providers reject an assistant `tool_use` without `tool_result` — handled by riding the normal pipeline (§2).
- Models write the deliverable as text *and* call `Finish` with a thin summary — the prompt puts the deliverable in `summary`; the card renders `summary`, narration is secondary. Acceptable degradation, not a failure.
- Large `summary` inside tool arguments — same size class as a `Delegate` task argument; no cap added.
- A long bgwait block holds the actor fiber — same as today's foreground Bash wait; Mail queues and is injected at the next boundary; Interrupt / cancel paths are those of a blocking tool. A job that never finishes keeps the executor in repeated bgwait calls — one model round per bounded wait; the existing stuck watchers still apply. Not new.
- The migration touches every persisted transcript — mitigated by dry-run, backup, atomic writes, idempotence marker and the zero-hits assertion.
- Removal surface is large (~90 files by grep) — split per §10; PR B is mostly deletions and CSS.
- `DelegateJudge` still runs an LLM verdict on completion — unchanged, out of scope; it now receives a structural status.

## 12. Rulings (2026-12-14 21:24 / 21:36)

1. Schema — **five fields** (`status`, `summary` required; `artifacts`, `verification`, `issues` optional). Recorded in §2.
2. No-Finish — **case-split**: background jobs in flight ⇒ the turn does not end (explicit bgwait, reminder names the primitive, engine hold as safety net); external wait ⇒ `Finish(waiting)`; nothing in flight ⇒ reminder then accept with `[no-finish]`. Recorded in §4.
3. Child waiting — **none needed**: the blocking `Subagent` is the only child form and is unchanged (author 2026-12-14 21:36; nothing is patched for removed mechanisms).
4. Legacy transcripts — **one-shot migration** (§7). No runtime strip code.
5. Intermediate progress to the parent — **dropped**; the delegate popup shows the live transcript; the parent receives the Finish card.
6. Scope of "do not end the turn while work is in flight" — **executors only**; root / temp keep "end the turn, get woken" (§4).

No open points.

## 13. Implementation deviations from this design (recorded by PR A, 2026-12-14)

The design was written before the tree was read; these are the four places where it named
something that does not exist or does not fit, plus one consequence to dispose of. Each is
a **correction to the design**, not a workaround around it (author instruction: "设计稿若有
引用不存在的东西，直接改设计稿并在 PR 说明里点名").

1. **`ToolResult.finish` → `ToolExecResult.finish`.** `ContentBlock.ToolResult` is the
   provider wire type (three fields, serialised straight into requests); growing it would
   change the provider protocol. The engine-internal `shared.ToolExecResult` is the field's
   home (§2 mechanics 2 updated).
2. **`NebflowNodePrompt` no longer exists.** Only comments and
   `scripts/check-prompt-single-source.mjs` literals mention it. Node terminal semantics live
   in `NodeEngineContract.protocolFootnoteFor` (§9 updated).
3. **`isExecutorSession` needs two identity facets** (`tempSession`, `askSession`). The
   tool-list face has no `parentRef`, so "has a supervisor" alone would miss a delegate's own
   tool set; `depth > 0` plus the two explicit facets make the predicate usable from both
   call sites without a registry read (§1 updated).
4. **`AgentEvent.Completed` pattern matches** — the field itself is additive (every
   constructor is untouched, as designed), but Scala forces every 3-argument *pattern match*
   to become 4-argument: 7 sites in `src/main/scala`, 1 in tests. Mechanical, compile-forced.
5. **Open consequence: `NoSleepPollRule` has no production consumer left.** Its three
   consumers (delegate brief / node footnote / subagent wrapper) now quote
   `ExecutorWaitingRule`. **Closed in PR B** (author ruling 2026-12-15 07:18): the
   constant and its residual references were deleted outright — root / temp get no
   replacement section (§14 item 3).

## 14. Implementation deviations and decisions (recorded by PR B, 2026-12-15)

1. **`_maskCodeFences` retained in `utils.js`.** The design listed it among the deletions,
   but it is still the single implementation of the unknown-tag defence (an unknown tag
   name containing an inline-code backtick must not be swallowed by `mdSanitize` /
   preview text). It is no longer report-related — no report branch calls it — and the
   retirement pins assert that the report pass (`RE_OUTPUT_PAIR`,
   `extractOutputInner`, `_outputTagsBalanced*`) is gone while this helper stays.
2. **Ack phrase pool retired.** `durationBadges.js` chose its ack pool keyed on
   `hasOutputBlock` (`pickAckPhrase` / locale `ack.*` keys). With `outputTag.js` gone
   there is only one pool: the thinking phrases (`pickThinkingPhrase`, seeded through
   `pickFromPool`). `pickTurnPhrase` remains as the single call-site entry and delegates
   to `pickThinkingPhrase`; `scripts/check-ack-phrases.mjs` is now a retirement pin
   (no `ack.*` keys, no `outputTag.js` / `hasOutputBlock` references).
3. **`NoSleepPollRule` deleted, not injected** (author ruling 2026-12-15 07:18 item 2).
   The constant, `Defaults` forwarder, `PromptSections` root-375 / temp-374 sections and
   the ask injections are gone. Root / temp "end the turn, get woken" is carried only by
   the tier-aware Bash tool description sentence — design §4 / §9 were corrected
   accordingly (the earlier "root / temp keep `NoSleepPollRule`" wording was inaccurate).
4. **`ReportBlockMigration` placement and storage.** `nebflow/core/migration/ReportBlockMigration.scala`,
   run once at startup. Marker `dataRoot/.migrations/report-block-retired.json`; backups
   under `dataRoot/.migrations/report-block-retired/backup/` (one copy per touched
   file); atomic temp+rename writes; fence-aware removal (fenced code, `>` blockquote
   lines and inline code spans are content and stay). Sources: engine transcript store
   plus `sessions/*.ui.json`; a half-open marker (open without close) is removed to end
   of text; second run reports `AlreadyMigrated` with zero rewrites.
5. **Locale copy for the second display toggle.** `settings.mainNonReport` /
   `settings.mainNonReportHint` keep their existing keys; the wording is corrected to the
   process-row meaning (zh-CN `过程行` / `显示工具调用、思考过程与后台等待行`; en
   `Process rows` / `Show tool calls, thinking and background-wait rows`), since the
   report-face wording describes a concept that no longer exists.
6. **`MailboxDrain.IdleInjection` two-state** was not required by B1–B10; left as a
   follow-up item (留待后续).
7. **Completed 4-arg matches / `ToolsComplete` arm length** — mechanical consistency
   from PR A (§13 item 4) stayed in place; `compile` / `Test/compile` are green.
8. **Live e2e scripts** for the two author hard-verification scenarios:
   `scripts/e2e-executor-inflight-reminder.mjs` (AF-SCN-006) and
   `scripts/e2e-executor-no-finish.mjs` (AF-SCN-007), isolated home + stub model,
   same facilities as `scripts/e2e-finish-terminal.mjs`. Readings are listed in the
   PR B report and mapped into `trace.json`.
9. **Test inventory changes.** Deleted `tests/output-tag.spec.mjs`,
   `tests/report-tier-face.spec.mjs`, `tests/zero-report-visibility.spec.mjs`,
   `tests/reply-empty-face.spec.mjs`, `tests/footer-empty-turn.spec.mjs`,
   `scripts/test-output-block.mjs`, `scripts/tests/chat-empty-output-footer.test.mjs`;
   the report-face specs that used the toolbar / turn / zero-block faces were rewritten
   as retirement pins (verbatim text, first-line quote excerpt, whole-text copy);
   `tests/temp-real-shape-three-legs.spec.mjs` was restored as a trimmed spec covering
   only its still-live in-flight thinking row regression.
