# worktree-auto-recycle-20261219 — CleanupJob / 工作树回收状态机 before / after

## Before

```mermaid
stateDiagram-v2
  [*] --> pending: landCandidate 写 CleanupJob
  pending --> worktree_removed: worktree remove（仅查 path reuse + dirty）
  worktree_removed --> branch_deleted: git branch -d 成功
  worktree_removed --> failed_retryable: branch -d 失败且未证明已合入
  worktree_removed --> branch_deleted: branch -d 失败但 update-ref -d 兜底（等效 -D）
  pending --> rejected_path_reuse: 路径被复用/越界
  note right of worktree_removed
    未检查 pinned / in-flight / 分支是否已合入目标线；
    跳过不落人工清单；无跨字段登记表更新
  end note
```

## After

```mermaid
stateDiagram-v2
  [*] --> pending: landCandidate 写 CleanupJob
  pending --> skipped_pinned: pinned 登记（pin/pin_status/retain_request）
  pending --> skipped_occupied: in-flight git 操作（MERGE_HEAD/rebase/...）
  pending --> rejected_path_reuse: 路径被复用/越界
  pending --> skipped_dirty: 工作树有未提交改动
  pending --> skipped_occupied: 分支 tip 未包含于目标线
  pending --> failed_retryable: worktree remove 失败
  pending --> worktree_removed: worktree remove（无 --force）
  worktree_removed --> branch_deleted: git branch -d（以目标线为 upstream，无 -D）
  worktree_removed --> failed_retryable: branch -d 失败 / 未合入
  branch_deleted --> [*]: releaseBinding + registry state=merged + removed_at
  skipped_pinned --> [*]: cleanup-manual.jsonl（source=executeCleanup）
  skipped_dirty --> [*]: cleanup-manual.jsonl（source=executeCleanup）
  skipped_occupied --> [*]: cleanup-manual.jsonl（source=executeCleanup）
  failed_retryable --> [*]: cleanup-manual.jsonl（source=executeCleanup）
```

## Before — 只读批收口 / 意图占位

```mermaid
stateDiagram-v2
  [*] --> queued: submitChange
  queued --> superseded: reconcileQueuedChanges（ahead<=0 / 已合入 / 过期）
  superseded --> superseded: 仅改 change 状态；工作树与分支保留
  landing --> aborted: reconcilePendingIntents 目标未动
  aborted --> aborted: 队列 activeChangeId/lease 残留占位
```

## After — 只读批收口 / 意图占位

```mermaid
stateDiagram-v2
  [*] --> queued: submitChange
  queued --> superseded: reconcileQueuedChanges（superseded_no_commits）
  superseded --> reclaimed: reclaimNoChangeWorktree（clean+已合入+非 pinned+无 in-flight/租约/其他引用）
  superseded --> manual_cleanup: 任一安全闸命中（dirty/pinned/in-flight/未合入/在飞）→ cleanup-manual.jsonl
  reclaimed --> [*]: worktree remove + branch -d + registry closed_no_change
  landing --> aborted: reconcilePendingIntents 目标未动
  aborted --> ready: 释放 active 槽位/租约并把 change 置回 Ready（重排 pending）
  landing --> paused_reconcile: 非祖先/目标缺失
  paused_reconcile --> paused_reconcile: 仅释放 active 槽位/租约（不重排，待人工）
```

## Before — 孤儿登记行（树已不在、无 binding）

```mermaid
stateDiagram-v2
  [*] --> active: 建树时写 registry
  active --> merged: 落地后写 state=merged
  active --> branch_only: gc 降级保留分支
  merged --> merged: 树已删、无 binding —— 无合法核销路径
  branch_only --> branch_only: legacy-clean 跳过 task-*；binding-correct 需 binding
  active --> active: 树被清扫批删除后永久滞留（无 binding 不能 binding-correct）
  note right of merged
    无 binding 行没有合法核销路径：
    binding-correct 报 TASK_BINDING_NOT_FOUND；
    legacy-clean 只删非 task-* 且要求树+分支都不存在
  end note
```

## After — 孤儿登记行（#5453 第三轮）

```mermaid
stateDiagram-v2
  [*] --> unreleased: registry 行非 released
  unreleased --> skipped: 树目录仍存在 / 有未释放 binding / pinned
  unreleased --> released: state merged/merged_pending_clean/closed_no_change（树已不在）
  unreleased --> released: state branch_only 且分支不存在或已并入目标线
  unreleased --> released: state active 且分支不存在 / 已并入目标线 / 任务账终态
  unreleased --> kept: 分支未并入且任务未终态（branch_only/active）
  kept --> released: 后续 tick 分支合入 feat/base 或任务账终态
  released --> [*]: 写 released_at/by/reason + registry-reconcile-audit.jsonl（不动分支/ref）
  note right of skipped
    每 tick 由 reconcileQueuedChanges 开头调用
    reconcileRegistryRows；幂等；不触碰任何 git ref
  end note
```

## After — 观察模式（默认 false；sysprop `stand.wt.observe` > env `STAND_WT_OBSERVE` > 项目配置 > false）

```mermaid
stateDiagram-v2
  [*] --> observe_off: 默认 false（live）
  observe_off --> observe_on: 配置 .stand/wt-auto-recycle.json observe=true / env STAND_WT_OBSERVE=1 / sysprop stand.wt.observe=true
  observe_on --> would_release_row: reconcileRegistryRows 命中孤儿规则
  would_release_row --> observe_on: 只写 wt-auto-recycle-observe.jsonl（would_release_registry_row）；registry 与 audit 不动，计入 kept
  observe_on --> would_reclaim: reclaimNoChangeWorktree / executeCleanup / auto_reclaim_merged / stand-wt land / gc --apply / legacy-clean --apply
  would_reclaim --> observe_on: 只写 would_* 审计与打印清单；树、分支、registry、cleanup job、binding 全部不动
  note right of observe_on
    显式 land 的 merge 提交仍会执行（不是自动清理）；
    observe 只抑制自动删除与 auto 核销/写回
  end note
```

## After — 分支漂移与引用保护闸

```mermaid
stateDiagram-v2
  [*] --> candidate: 自动回收候选（已并入+干净+闲置）
  candidate --> kept_drift: registry 分支 != 检出分支（Python REGISTRY_BRANCH_DRIFT）/ change 分支 != 检出分支（Scala BRANCH_DRIFT_MISMATCH）
  candidate --> kept_emergency: emergency_until 未过期（emergency_window_active）
  candidate --> kept_reference: active binding / 非终态 change / 队列活动租约引用（active_reference_reason）
  kept_drift --> [*]: 保留树与分支；Py 写 cleanup-manual.jsonl，Scala 写 manual（source=closeout）
  kept_emergency --> [*]: 保留，等窗口过期后重新判定
  kept_reference --> [*]: 保留，等引用释放后重新判定
  candidate --> kept_task_open: 登记行 task_id 在 tasks-v2.json 存在且非终态（completed/closed 之外）
  kept_task_open --> [*]: 保留树/分支/登记行；观察审计 protected_by=task-open；台账解析失败 fail-closed 本轮不删
```
