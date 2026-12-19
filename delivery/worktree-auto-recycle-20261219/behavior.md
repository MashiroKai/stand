# worktree-auto-recycle-20261219 — 自动回收行为 before / after

## Before

```mermaid
flowchart LR
  A[delegate completed] --> B[submitChange 入队]
  B --> C[DeliveryQueueDriver.runOnce]
  C --> D[precheck 门检]
  D --> E[landCandidate 落地 feat/base]
  E --> F[executeCleanup]
  F -->|worktree remove| G[只删工作树]
  F -->|branch -d 失败| H[update-ref -d 兜底强删]
  F -->|dirty/pinned/in-flight| I[静默跳过 / pinned 无检查]
  J[只读/无改动批 reconcile] --> K[仅改 change=Superseded]
  K --> L[工作树+分支永久滞留]
  M[stand-wt.py new] --> N[到 cap 直接报错/--emergency]
  N --> O[不自动回收；emergency 不记触发者]
  P[reconcilePendingIntents] --> Q[Aborted/Paused 但队列 active 槽位仍被占]
```

## After

```mermaid
flowchart LR
  A[delegate completed] --> B[submitChange 入队]
  B --> C[DeliveryQueueDriver.runOnce]
  C --> D[precheck 门检]
  D --> E[landCandidate 落地 feat/base]
  E --> F[executeCleanup]
  F --> G{安全闸：pinned / in-flight / dirty / 分支已包含于目标线?}
  G -->|全部通过| H[worktree remove 无 --force + git branch -d 以目标为 upstream]
  H --> I[releaseBinding + registry merged/removed_at]
  G -->|任一命中| J[保留树与分支 + cleanup-manual.jsonl]
  K[只读/无改动批收口] --> L{reclaimNoChangeWorktree 安全闸}
  L -->|通过| M[删树 + branch -d + registry closed_no_change]
  L -->|命中 dirty/in-flight/pinned/未合入/在飞| J
  N[stand-wt.py new] --> O[auto_reclaim_merged：已合入+clean+闲置 > 24h]
  O --> P[重新计数：仍 >= 20 才拦，或 --emergency 记 who/why/until/session/at]
  Q[reconcilePendingIntents] --> R[Aborted/Paused 释放 active 槽位与租约；Aborted 重排 Ready]
  S[stand-wt.py land] --> T[落地后删已合入分支；pinned/dirty/未合入 → cleanup-manual.jsonl]
  U[每次 tick：启动 / 60s 看门狗 / 事件 kick] --> V[reconcileQueuedChanges]
  V --> W[reconcileRegistryRows：树已不在 + 无未释放 binding]
  W -->|merged/分支合入/任务终态| X[registry state=released + registry-reconcile-audit.jsonl；不动分支/ref]
  W -->|分支未合入且任务未终态| Y[保留原 state；下次 tick 再判]
  Z[stand-wt.py new --detach] --> AA[登记 detached=true 且计入 cap/reconcile/gc]
  AB[worktree remove 成功后] --> AC[cleanup_worktree_residue：cmd /c rmdir node_modules 联接壳（无 /S）+ 空目录]
  O --> AD{预演补闸：REGISTRY_BRANCH_DRIFT / emergency_until 未过期 / active binding·非终态 change·租约引用}
  AD -->|命中| AE[保留树与分支；漂移写 cleanup-manual.jsonl]
  O --> AT{登记行 task_id 在数据根 tasks-v2.json 存在且非终态}
  AT -->|命中| AU[保留树/分支/登记行；观察审计 protected_by=task-open；台账损坏 fail-closed]
  G --> AF{BRANCH_DRIFT_MISMATCH（树实际检出分支 != change sourceBranch）}
  AF -->|命中| J
  L --> AF
  AX[观察模式 STAND_WT_OBSERVE / .stand/wt-auto-recycle.json observe / stand.wt.observe] --> AY[所有 would-do 只写 wt-auto-recycle-observe.jsonl]
  AY --> AZ[不删树、不删支、不改 registry、不改 cleanup job/binding]
```
