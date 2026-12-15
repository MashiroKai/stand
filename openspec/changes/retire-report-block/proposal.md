# Retire the report block; executors end with `Finish`

## Change

Remove the `<report>...</report>` visibility mechanism end to end: the prompt discipline (`Defaults.OutputBlockRule` and its seven injection sites), the channel extractor (`nebflow.social.outbound.OutputBlock`), the console extractor and faces (`web/js/outputTag.js`, the report pass in `utils.js`, the `data-nf-zero-*` / `data-nf-empty-*` / `nf-output-raw` stamps and their CSS), the block-based child-progress channel (`nebflow.agent.ChildReport` + `ChildReportJournal`), the marker-stripping pass on social channels, and the memory / preview filters keyed on the tag. What the model writes is what the user reads: root (Nebula), bot, temp and ask sessions carry no content filter. The only display switch left is the existing process-visibility toggle (tool rows, thinking rows, background waits), which never touches assistant text.

Executor sessions (delegate, Subagent, flow node) end their turn by calling one structured tool — `Finish(status, summary, artifacts?, verification?, issues?)`. The call is terminal: the engine records it, does not feed a tool result back to the model and does not start another LLM round; the structured arguments are the result handed to the supervisor and to the parent. Author order 2026-12-14 21:14 (temp session): 结束通过调用工具结构化输出；调用后结果不再返回给模型，不让模型空转一轮；参考 ZCode 子智能体（独立上下文执行、结果显式回到主智能体、每个子智能体一张状态卡——<https://zcode.z.ai/cn/docs/subagents>）。

Output-style guidance shrinks to visualization advice (uicard / Card / mermaid / tables / Pop). No length caps, no wrapping rules, no fail-closed parsing anywhere.

## Why

The block design fails silently and contradicts the voice rules it ships with (`PromptCatalog.scala:111` says conclusion first and put the derivation in the block; `:116` says fold process into `<details>` at the bottom; the discipline at `:233-235` says only block bodies are visible). A model that follows all three literally closes the block early and loses everything after it. One stray tag hides the whole message (`utils.js:1167-1177`, `chat.js:1024-1029`); the model never learns because it gets no signal. The identity predicate for "is this a filtered face" was rewritten three times in two days (`outputTag.js:43-84`). The mechanism costs more than it returns: modern models already shape their own output; the platform only needs to teach good visualization and give executors a structural way to hand back a result.

## Scope

In scope:

- New builtin tool `Finish` for executor sessions, terminal semantics, supervisor mapping (`done` → release, `waiting` → standby), and the turn-boundary rule: an executor does not end its turn while its own background jobs are in flight — it waits inside the turn with bgwait; a reminder names the primitive, the existing completion hold is the safety net; nothing in flight ⇒ one `Finish` reminder, then accept with `[no-finish]`. The rule applies to executors only.
- `AgentEvent.Completed` carries the structured payload; `DelegateTerminal.onCompleted` and the protected-execution path consume it.
- Finish card on the parent chat and in the delegate popup; artifacts render as file chips.
- Removal inventory A (executors): `ChildReport`, `ChildReportJournal`, `routeChildProgress`, the three background injections of `OutputBlockRule`, `BriefReportLine`'s "final text is the deliverable" wording, the `finish | standby` text-parsed self-report slot, the executor copy of the "END YOUR TURN immediately" waiting sentence.
- Removal inventory B (user-facing faces): `OutputBlock.scala`, `outputTag.js`, the `utils.js` report pass, the `chat.js` / `persistence.js` / `historyReplay.js` / `sidebar.js` / `askDialog.js` / `chatSearch.js` / `msgQuote.js` / `durationBadges.js` / `rootName.js` call sites, the CSS stamps, the `botMode.css` restore rules, `PreviewPlainText` report rules, `VisibleMessageFilter.extractReports`, `isRoot` frame stamping (if the report face is its only consumer).
- Prompt sections: delete `OutputBlockRule` (root 375, temp 374, two ask prompts, delegate brief, node footnote, subagent wrappers); rewrite the Voice lines that reference the block; add the Finish contract and the executor waiting rule to the three executor prompts.
- Legacy transcripts: a startup-time, idempotent one-shot migration rewrites every persisted assistant text (fence-aware, dry-run, backup, marker); no display-time marker handling survives.

Out of scope: `DelegateJudge` LLM verdict (stays; it is fed the structured status instead of a parsed slot), chain out-edge recipients that are not node sessions, engine-side auto-Pop of artifacts, the root / temp "end the turn and get woken" waiting pattern (a human is watching; unchanged).

## Supersession

This change supersedes `report-block-visibility` in full together with the 2026-12-14 background-leg rollback recorded there: with no block semantics left, "block bodies only" is void on every face. The superseded change remains the historical active record (its requirements never landed in `openspec/specs/`); its trace is re-anchored to the surviving retirement pins and its deleted implementation paths are marked `deleted: true` in `report-block-visibility/trace.json`, with the supersession recorded in its design. A second `REMOVED` delta on RV-REQ-001…005 is deliberately not declared here because check-sdd rejects one requirement ID in two active changes. The 2026-12-13 parent-no-wake fix for progress notices (`TurnBoundaryDrains.isProgressNotice`) is deleted with the channel it guarded.
