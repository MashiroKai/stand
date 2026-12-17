# State machine — stuck 自动出口（#5247）

## Before（基线 `64bec1aa4`）

判官回 `escalate_human` 且卡面未挂出（`Escalated("")`）时，`suspectGate` 返回 skip ⇒ 每拍零动作，
会话永远停在 `Processing` 且无任何通知：

```mermaid
stateDiagram-v2
    [*] --> Processing
    Processing --> Suspect: assess stuck (30s tick)
    Suspect --> ZeroAction: escalate_human, no card raised
    ZeroAction --> Suspect: next tick (loop forever)
    Processing --> WaitingForUser: card raised (human)
```

## After（本分支）

`NoCard` 进入自动出口：有挂起卡 / pending ask ⇒ 等人；有进展 ⇒ 零动作；无传感器 ⇒ 仅通知一次；
Bash 无进展 ⇒ 预算内重启、超限冻结并通知一次：

```mermaid
stateDiagram-v2
    [*] --> Processing
    Processing --> Suspect: assess stuck
    Suspect --> WaitingForUser: card raised / pending ask (human drives)
    Suspect --> Progressing: fresh progress signal (never restarted)
    Suspect --> Inconclusive: no sensor tool (Grep/Glob/Read) -> notify once
    Suspect --> BudgetCheck: Bash no-progress
    BudgetCheck --> Restarting: restarts in 5min < 2 -> restartByWatchdog + notify
    Restarting --> Processing: Stop(TerminateTurn) reclaims tree, resume from checkpoint
    BudgetCheck --> Frozen: restarts in 5min >= 2 -> reclaim + freeze (not failed) + notify once
    Frozen --> [*]
```

## 关键状态字段

- `StuckAutoRestart.State(restartAtMs, frozenAt, notifiedKeys)`：跨轮 `autoBudget` Ref（进程内）。
- `State.frozenAt = Some(t)` ⇒ 同一冻结抢占去重，只通知一次；重新进候选（唤醒后）⇒ 新一轮 episode 清零。
