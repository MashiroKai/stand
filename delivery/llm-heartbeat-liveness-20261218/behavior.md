# 行为对照：Before / After

```mermaid
flowchart LR
    subgraph Before
      B1["无心跳 + 首字不来"] --> B1r["90s 首字超时（不变）"]
      B2["有 SSE 注释心跳 + 首字 150s 到达"] --> B2r["注释行被丢弃 → 90s 首字超时"]
      B3["首字后 120s+ chunk 间隙 + 心跳"] --> B3r["注释行被丢弃 → 120s 非活性超时"]
    end
    subgraph After
      A1["无心跳 + 首字不来"] --> A1r["90s 首字超时（不变）"]
      A2["有 SSE 注释心跳 + 首字 150s 到达"] --> A2r["心跳续静默，不置 gotFirst → 不超时，正文完整"]
      A3["首字后 120s+ chunk 间隙 + 心跳"] --> A3r["Heartbeat 重置 lastActivity → 不触发非活性超时"]
      A4["心跳持续 + 首字始终不来 + 超过墙钟上限"] --> A4r["600s（可配 firstTokenWallClockCapSec）首字墙钟超时"]
    end
```

| 情形 | 改前 | 改后 |
| --- | --- | --- |
| 无心跳，首字始终不来 | 按首字超时（90s）失败 | 不变：仍按首字超时（90s）失败 |
| 无心跳，首字后达到非活性窗 | 按非活性超时（120s）失败 | 不变 |
| 有心跳，首字前 | 注释行被丢弃，按首字超时（90s）失败 | 心跳续静默，不置 gotFirst；首字到达即继续；超过首字节墙钟上限（默认 600s）仍按首字超时语义失败 |
| 有心跳，首字后 | 注释行被丢弃，120s 无 chunk 触发非活性超时 | 心跳重置静默计时器，不触发非活性超时 |
| 仅心跳无内容 | 空流 → "Stream completed with no content" | 不变：显式忽略 Heartbeat → 仍以无内容失败，不产生空 assistant 消息 |
