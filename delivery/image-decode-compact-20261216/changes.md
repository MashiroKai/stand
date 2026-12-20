# Changes — image-decode-compact-20261216

## What

1. **Image pipeline root fix (no bad image can enter a request)**
   - `ImageInject` (`core/tools/ImageInject.scala`): magic-byte sniff (`sniffMime`), structural completeness checks (JPEG EOI `FFD9`, PNG `IEND`, GIF `0x3B`, WebP/BMP declared size), decode validation (`validateImageBytes`), wire-side validator (`validateWireImage`), `Invalid(detail)` result and `wireImageBlock`.
   - `prepareImage` now returns `Invalid` instead of injecting undecodable/truncated/mime-mismatched bytes verbatim; valid mime is taken from sniffing.
   - Consumers adapted: `ReadTool` (call → `ToolError`, extractImages → `None`), `ImageInject.loadOne`, `UnifiedMedia`, `RemoteExecutor`, `AskAttachmentIntake`, `AskUserAnswerBridge`, `WebSocketRoutes` (pre-upload + inline image paths degrade to text placeholder with `warn` log), `OpenAiChatShim` (rejects invalid inline image data).
   - **Send-side self-heal**: `OpenAiAdapter.toOpenAiMessages` and `AnthropicAdapter.toAnthropicMessages` validate every `ContentBlock.Image` before serialisation; invalid images become `[image omitted: <reason>]` text placeholder plus a warning log (`provider=<id>`), while the session file is never rewritten.

2. **Context-overflow failure class**
   - New `nebflow.shared.ContextOverflow` predicate (litellm.ContextWindowExceededError / context_length_exceeded / maximum context length / prompt is too long / etc.).
   - New `FailoverReason.ContextOverflow`; `Fallback.classifyBase` maps HTTP 400 + overflow to `ContextOverflow` (Fatal, evict=true) instead of `Format`. Families/cards/fault mapping updated (`[context-overflow]`).
   - `AgentProcessing` LlmFailed branch intercepts overflow (and any failure during a compact turn) and enters compaction instead of failing the turn.

3. **Compaction fallback ladder**
   - Single-source `CompactableTools` in `CompactUtils`; L1 slim request-side pass (`slimCompactableToolResults`, keeps newest 5, never touches Mail/SubTask/user text, no message removal → no orphan tool_result).
   - `emergencyClean` orphan guard applied to all phases (phase 1/2/3 via public `dropOrphanHeadToolResults`).
   - `CompactionJob.fallbackStage` (default 0) + `AgentCompactionHandlers` ladder: L0 LLM compact → L1 slim retry → L2 emergencyClean + LLM summary → L3 mechanical `FullCompact.degradedSummary` so the session continues (terminal only if even that fails; terminal text actionable, no "start a new session").
   - Events logged: `compaction-overflow-entry`, `compaction-ladder-fail`, `compaction-l1-slim`, `compaction-l1-slim-skipped`, `compaction-l2-emergency`, `compaction-l3-degraded`, `compaction-l3-terminal`.

4. **Compaction threshold**
   - `CompactThreshold.threshold(cw) = min(256000, floor(cw × 0.9))` (integer arithmetic; non-positive window → 0). Specs updated.

5. **Conservative image token estimation**
   - `TokenEstimator.estimateImageTokens(dataB64, mediaType) = max(85 base, ceil(w×h/750), ceil(encodedBytes/3))`; documented constants (OpenAI low-detail base 85, Anthropic pixel/750, base64 4 chars/token transport bound). Prevents the 0394ddc4 9-image/1.33MB session from being estimated at ~13.5k image tokens.

6. **modelMaxContext clamp at startup**
   - `GatewayMain` startup `contextWindow` respects `min(configured, modelMaxContext)` (same formula as `ProviderRegistry.effectiveContextWindow`); catalog/live values are not written into `modelMaxContext`.

## Why
- Temp sessions returned HTTP 400 `image decode error` because undecodable images (truncated JPEG/PNG, WebP disguised as JPEG) were injected verbatim and replayed on every turn (session poisoning).
- A 162-message session overflowed the upstream window while classified as `Format` and estimated below threshold (fixed 1500 tokens/image).
- Context-overflow 400s must trigger compaction (fallback ladder) rather than fail.

## Impact
- Bad historical images degrade to text placeholders at request assembly; sessions self-heal on the next message without modifying session files.
- Compaction triggers earlier for image-heavy sessions; large windows cap at 256k.
- No repair tool or bulk data script (author ruling 2026-12-16 00:42).
