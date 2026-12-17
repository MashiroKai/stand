# 行为变化（Before / After）

## Before

```mermaid
flowchart TD
    A[用户消息 / 工具循环] --> B[pipeLlmCall 直接派发]
    B --> C{estimate > hardLimit?}
    C -- 否 --> D[正常请求]
    C -- 是 --> E[runEmergencyCompact]
    E --> F[removeOldToolResultMessages 只剥旧 tool result]
    F --> G[hasContent 丢弃含幸存 ToolUse 的 assistant]
    G --> H[孤立 tool_result 留在历史]
    H --> I[OpenAI 400 messages[10].tool_call_id]
    F --> J[截图 Image base64 仍在 → estimate 仍 > hardLimit]
    J --> K[changed=false 仍发 CompactComplete]
    K --> L[前端渲染卡片 22→22/23→23/30→30/40→40]
    L --> A
    B --> M[长工具循环无 finishTurn/idle 边界]
    M --> N[S 滞留 → P0-2 硬守卫先触发]
```

- Before：每次硬守卫都只截断文本、不删图片，估算降不下来，仍发帧仍清状态，下一轮再次超限形成循环；
  含幸存 `ToolUse` 的 assistant 被整条丢弃，孤立 `tool_result` 导致 wire 400；pingpong 帧不带 `mode`，
  live/replay 都 rendering 压缩卡；长工具循环没有换入边界，S 滞留直至硬守卫触发。

## After

```mermaid
flowchart TD
    A[用户消息 / 工具循环] --> B{pipeLlmCall 派发前检查}
    B -- sReadyPending 且可换入 --> C[pp-pre-dispatch-swap → executeSwap → 递归 pipeLlmCall]
    C --> D[pipeLlmCallDirect]
    B -- 否 --> D
    D --> E{estimate > hardLimit?}
    E -- 否 --> F[正常请求]
    E -- 是 --> G[runEmergencyCompact]
    G --> H[stripImages: 删 Image 块 + 剥旧 tool result]
    H --> I[repairToolPairs + ensureHeadUser]
    I --> J{cleaned != state.messages?}
    J -- 否 --> K[emergency-compact-noop：不发帧/不 archive]
    J -- 是 --> L[clearPingpong + 清 PingpongStateFile]
    L --> M[CompactComplete(before, after, emergency, mode=pingpong?)]
    M --> N{mode == pingpong?}
    N -- 是 --> O[前端 live/replay 静默：不渲染卡片]
    N -- 否 --> P[普通 emergency 卡片渲染]
    O --> Q[OpenAiAdapter 发送前 repairToolPairs 兜底]
    P --> Q
    Q --> R[严格成对 → 200，估算下降，不再每轮重触发]
    F --> Q
```

- After：派发前即可完成乒乓换入（长工具循环也能及时 S→P）；硬守卫通过 `stripImages` 真正大幅降低
  估算与消息数，`repairToolPairs` 在压缩出口与 wire 发送前双保险保证 tool_use/tool_result 成对
  （不再 400）；`changed=false` 静默不写帧；有效压缩带 `mode=pingpong` 时前端 live 与历史重放均不显示
  压缩卡，普通路径卡片保持不变。
