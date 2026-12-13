# Report block visibility

## Change

Only root-session messages expose paired `<report>...</report>` bodies on the user-facing console and social channels. Text outside is process material accessible through the existing turn badge; zero blocks is valid. Other sessions retain their existing presentation. Node handoffs, mail and delegate results remain complete and unfiltered. For root messages the former `<output>` syntax is ordinary text, without a transitional alias. The old outputBlock kill switch is retired for root rather than allowing a full-text leak.

## Scope and unresolved implementation

The root-only prompt is assembled in the `isRootAgent` section, not the shared prefix. Events must carry `isRoot` stamped by the emitting actor using `RootAgentIdentity.isRootAgent(agentDef, depth)`, never inferred from window, channel or ID. Persist the emitting identity on history messages and propagate it to all live and replay rendering paths. Social bridges must select filtering using the bound emitting session's authoritative source flag; unknown identity must not be guessed. Existing historical messages without flags require an explicit migration or conservative handling. The actor stamp is a draft; history, UI, and channel consumers are not yet wired, and its coverage of all emitters remains unverified.

## Child-to-parent reporting (separate leg)

Background child reports are addressed to their parent, independently of the root-only user-facing flag. A completed intermediate assistant message with tool calls is a candidate progress message; extract paired report bodies and send via a dedicated non-terminal notification, never via the final result or its barrier accounting. The final assistant message remains intact in the existing result delivery and must not be emitted again on the report channel. Empty or absent blocks produce no progress delivery. Compaction, ask and stale completions are excluded. No result channel changes are authorized.

Coverage still to implement and verify: blocking Subagent reports queue until the next parent turn boundary; background SubTask and delegate need realtime nonterminal delivery and retry-stable message identifiers. Progress delivery is at-least-once with bounded consumer deduplication; final-message exclusion is structural, not probabilistic. External executors and chain-node out-edge recipients require separate lifecycle analysis; no support is claimed for them. A completed tool-call message is not the only possible nonterminal path (mail-reminder retries can continue without tools), so candidate routing alone is insufficient.

## Parsing and acceptance

Trim each block and join multiple blocks in order with a blank line. Empty blocks produce no channel message. Ignore tag-looking text in fenced code, inline code, and Markdown blockquotes. Unclosed, stray or nested tags fail closed: do not expose any content; streaming channels hold malformed or partial segments until completion. Test parser parity, both channel seams, streaming and history console display, badge reuse, and prompt assembly. Capture light/dark GUI evidence for report and zero-report turns; compile and run the static gates.

## Tier repair: prompt census by visibility (2026-12-11)

The discipline text is injected on the sessions a user reads — root, temp and the ask prompts, each quoting the single catalog constant. The rendered faces follow the same tier: temp sessions render block bodies only in the main chat, and the ask dialog strips markers at its single markdown landing point.

## Background-leg rollback (author order 2026-12-14)

The 2026-12-11 batch also reclaimed the three background faces (delegate brief, node footnote, subagent wrappers) and added a full-text fallback for block-less child progress. The author rolled that half back on 2026-12-14: the three background injections are restored to their pre-2026-12-11 positions, and child progress returns to carrying balanced block bodies only (no-block / unclosed / empty ⇒ no progress event). Temp and ask injections, the ask dialog's block-body rendering and the #4710 parent-no-wake fix are untouched. Rationale on record: the fallback made every tool-gap narration a progress event — the root cause of the 2026-12-13 parent-wake incident.
