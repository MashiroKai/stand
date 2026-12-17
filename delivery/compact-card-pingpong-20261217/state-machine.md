# 压缩 / 乒乓状态机（Before / After）

## Before

```mermaid
stateDiagram-v2
    [*] --> Estimating: 每轮请求前估算上下文 tokens
    Estimating --> HardLimit: estimate > hardLimit (截图 base64 使估算 984k~2.52M)
    HardLimit --> EmergencyClean: runEmergencyCompact
    EmergencyClean --> SameCount: 仅剥旧 tool_result 文本，Image 块仍在
    SameCount --> DeadLoop: changed=false 仍然发 CompactComplete(22→22/23→23/30→30/40→40)
    SameCount --> Orphan: hasContent 丢弃含幸存 ToolUse 的 assistant 消息
    Orphan --> Wire400: 遗留孤立 tool_result → 400 messages[10].tool_call_id
    DeadLoop --> Estimating: 下一轮再次超限（循环、停「空闲」）
    EmergencyClean --> LeakedCard: 乒乓会话 emergency=true 帧无 mode 标记
    LeakedCard --> ReplayCard: live 渲染 + 历史重放均显示 282→21 卡片
```

- Before：硬守卫只截断旧 tool result 文本；截图 `Image` 块不处理，估算恒超 `hardLimit`，每轮压缩数量不变
  （22→22、23→23、30→30、40→40）却仍发帧、仍清状态并再次触发，形成死循环；同时 `hasContent` 的错误
  `false` 分支把含幸存 ToolUse 的 assistant 整条丢弃，留下孤立 tool_result → OpenAI wire 400；
  乒乓会话无模式标记，emergency 卡片在 live 与重放中都漏出。

## After

```mermaid
stateDiagram-v2
    [*] --> Estimating: 每轮请求前估算上下文 tokens
    Estimating --> Normal: estimate <= forkPre
    Estimating --> PingpongFork: pingpong enabled 且超阈值
    PingpongFork --> SwapBeforeDispatch: 派发前 S 待换入 (sReadyPending) 直接 executeSwap
    SwapBeforeDispatch --> Normal: 换入 P，清 sReadyPending，静默压缩不发卡 (mode=pingpong)
    Estimating --> HardGuard: estimate > hardLimit
    HardGuard --> StripImages: stripImages + 旧 tool_result 截断
    StripImages --> RepairPairs: repairToolPairs 丢弃未成对 ToolUse/ToolResult
    RepairPairs --> Effective: cleaned != state.messages
    RepairPairs --> Noop: cleaned == state.messages
    Effective --> EmitMode: 发 CompactComplete(before, after, emergency, mode=pingpong?)
    EmitMode --> PingpongSilent: mode=pingpong → 前端 live/replay 均不渲染卡片
    EmitMode --> NormalCard: 普通会话 → 仍渲染压缩完成卡
    Noop --> NoFrame: 不发帧、不写 archive、记 emergency-compact-noop 日志
    Effective --> ClearState: withPingpongCleared + 清 PingpongStateFile
    ClearState --> Estimating: 估算降至 hardLimit 以下，不重复触发
    Normal --> WireRepair: OpenAiAdapter 发送前 repairToolPairs 兜底
    WireRepair --> Sent: tool_use/tool_result 严格成对，合法历史逐字节不变
```

- After：`stripImages` 去掉图片载荷（纯图片消息整条丢弃），`repairToolPairs` 在 `emergencyClean` 出口与
  `OpenAiAdapter` 发送前统一保证成对，`changed=false` 不再发帧/archive；有效压缩后估算确实下降并清除乒乓
  残留状态；pingpong 模式通过 `mode` 标记使 live 与历史重放都零卡片，普通 emergency 卡片保留。
