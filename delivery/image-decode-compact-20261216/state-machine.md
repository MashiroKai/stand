# State machine

## Image request assembly (send-side self-heal)

```mermaid
stateDiagram-v2
  [*] --> ImageBlock: historical / new image
  ImageBlock --> Validate: validateWireImage(base64, claimedMime)
  Validate --> SendImage: Right(canonicalMime)
  Validate --> Placeholder: Left(reason)
  Placeholder --> SendText: "[image omitted: reason] + warn log"
  SendImage --> [*]
  SendText --> [*]
```

## Compaction fallback ladder

```mermaid
stateDiagram-v2
  [*] --> L0: threshold crossing OR ContextOverflow
  L0 --> CompactDone: LLM summary OK
  L0 --> L1: LLM fail / overflow
  L1 --> CompactDone: slimmed retry OK
  L1 --> L2: retry fail
  L2 --> CompactDone: emergencyClean + LLM OK
  L2 --> L3: LLM fail
  L3 --> CompactDone: mechanical degradedSummary (session continues)
  L3 --> Terminal: degraded parse/hook fails (CompactionTerminal)
  CompactDone --> [*]
  Terminal --> [*]
```

## Failure classification

```mermaid
flowchart LR
  E[HTTP 400 / stringly error] --> C{ContextOverflow.isMessage?}
  C -- yes --> CO[FailoverReason.ContextOverflow / Fatal / evict=true]
  C -- no --> F[FailoverReason.Format / Permanent / evict=false]
  CO --> Ladder[AgentProcessing → compaction ladder]
```
