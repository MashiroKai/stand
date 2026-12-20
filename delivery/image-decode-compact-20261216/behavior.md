# Behavior

```mermaid
flowchart LR
  subgraph Before
    B1[ReadTool injects raw bad bytes] --> B2[History poisoned]
    B2 --> B3[Every turn resends bad data URI]
    B3 --> B4[HTTP 400 image decode error / Format fail]
    B5[150+ msgs + 9 images] --> B6[Estimate 154k < 256k, no compact]
    B6 --> B7[2.2MB request → 400 Format fail]
  end
  subgraph After
    A1[validateImageBytes] --> A2[Read rejects / wire degrades to placeholder]
    A2 --> A3[Valid images only; bad ones omitted with warn log]
    A4[Image tokens by max(85, px/750, bytes/3)] --> A5[Estimate 618k > 256k → compact]
    A6[400 overflow] --> A7[ContextOverflow → ladder L1→L2→L3]
    A7 --> A8[Session continues]
  end
```

## Before / after

| Scenario | Before | After |
|---|---|---|
| Read truncated `c0139.jpg` | JDK ImageIO leniently decodes → injected → 400 | `Invalid` (missing EOI) → ReadTool error |
| Read `wa4.jpeg` (WebP bytes) | injected as `image/jpeg` → 400 | `Invalid` (mime mismatch image/jpeg vs image/webp) |
| Historical bad image on send | resent every turn → poisoned | degraded to `[image omitted: ...]` + warn; session file untouched |
| 0394ddc4 (9 images, 1.33MB) estimate | ~154k < 256k → no compaction | ~618k > 256k → compaction fires before overflow |
| 400 `litellm.ContextWindowExceededError` | `Format` → turn fails | `ContextOverflow` → L0/L1/L2/L3 ladder → session continues |
| L3 terminal text | "start a new session" | actionable hint; resumable from checkpoint |
