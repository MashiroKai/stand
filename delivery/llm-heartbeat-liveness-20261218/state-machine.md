# 看门狗状态机：Before / After

## Before

```mermaid
stateDiagram-v2
    [*] --> WaitingFirst
    WaitingFirst --> Streaming: 收到非空 StreamChunk（置 gotFirst）
    WaitingFirst --> FailedFirst: 静默 age > firstToken（90s）
    WaitingFirst --> WaitingFirst: 心跳注释行被解析器丢弃（不计活性）
    Streaming --> Streaming: 收到 StreamChunk（重置 lastActivity）
    Streaming --> FailedInactive: 静默 age > subsequent（120s）
    FailedFirst --> [*]
    FailedInactive --> [*]
```

## After

```mermaid
stateDiagram-v2
    [*] --> WaitingFirst
    WaitingFirst --> WaitingFirst: Heartbeat（重置 lastActivity，不置 gotFirst）
    WaitingFirst --> Streaming: 收到真实内容 chunk（置 gotFirst）
    WaitingFirst --> FailedFirst: 静默 age > firstToken（90s）
    WaitingFirst --> FailedWallClock: 墙钟 elapsed > firstTokenWallClockCap（默认 600s）
    Streaming --> Streaming: 收到 StreamChunk 或 Heartbeat（重置 lastActivity）
    Streaming --> FailedInactive: 静默 age > subsequent（120s）
    FailedFirst --> [*]
    FailedWallClock --> [*]
    FailedInactive --> [*]
```
