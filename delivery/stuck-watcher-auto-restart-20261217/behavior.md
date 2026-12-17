# Behavior — stuck 自动出口（#5247）

## Before（基线 `64bec1aa4`）

```mermaid
sequenceDiagram
    participant W as TaskStuckWatcher
    participant K as KillGate
    participant D as Delegate
    W->>D: assess stuck (Processing > threshold)
    W->>K: request(suspect)
    K-->>W: Escalated("") / Deduplicated (no card)
    W-->>W: zero action (log only)
    Note over D: stays Processing, no notice, repeats every 30s
```

行为：卡住的任务既无裁决卡也无任何动作；用户看不到任何提示，任务永不前进。

## After（本分支）

```mermaid
sequenceDiagram
    participant W as TaskStuckWatcher
    participant K as KillGate
    participant A as AgentControlTool
    participant B as BackoffSupervisor
    participant P as Parent / UI
    W->>K: request(suspect)
    K-->>W: NoCard(segmentKey)
    W->>W: pending card/ask? -> wait human; progress? -> zero action
    W->>A: restartByWatchdog (NoProgress, budget < 2)
    A->>B: Stop(TerminateTurn) -> reclaim tool process tree
    B->>B: resume from persisted checkpoint
    W->>P: taskStuck(restart) + stuck-auto-restart event
    Note over W: on 3rd tick in 5min: reclaim + DelegateFreeze.park -> frozen (not failed)
    W->>P: parent receipt + delegateFrozen + taskStuck(frozen) + stuckAutoNotice(frozen) once
```

行为：卡死且无卡可看时，合法长任务（持续输出 / 有正信号）零动作；无传感器工具只通知一次；
Bash 无进展按预算自动重启并从检查点续跑；5 分钟内 2 次用尽后转冻结（非 failed）并只通知一次，
通知卡携带任务 / 工具调用 / 重启次数 / 人工动作四要素。
