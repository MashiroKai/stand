# worktree-auto-recycle-20261219 — 工作树自动回收链修复（#5455）

![#5455 自动回收链路（修复后）](assets/auto-recycle-flow.svg)

## What（改了什么）

本批共 6 个代码提交 + 1 个交付文档提交（基线 `810f2c592`，分支 `feat/worktree-auto-recycle-20261219`；下表列 6 个代码提交，交付文档在 `delivery/worktree-auto-recycle-20261219/`）：

| 提交 | 范围 | 内容 |
| --- | --- | --- |
| `76e776aa1` | Python + 文档 | 工作树上限 10 → 20（`scripts/stand-wt.py:32` `MAX_IN_USE_WORKTREES = 20`；governance 测试 20 棵建树 + 21 号被拦 `(20/20)`；`CONTRIBUTING.md` / `CONTRIBUTING.zh-CN.md` 同步） |
| `661630574` | Scala + spec | 落地/收口后同流程删树删支 + 安全闸 + 人工清单；只读批收口回收；过期作废意图不占位；`WorktreeAutoRecycleSpec` proof 1–4 |
| `7e7704f7a` | Python + 测试 | `new` 建树前自动回收（已合入+干净+闲置）+ 仍超限才拦 + `--emergency` 显式记录（who/why/until/session/at）；`land` 落地后删已合入分支；`gc` 允许 `closed_no_change` |
| `bac30ca36` | Scala + spec | `reconcileRegistryRows`（孤儿登记行自动核销）+ Scala 侧 `cleanupWorktreeResidue`（Windows 联接壳残留）+ proof 5、6 |
| `58a606d28` | Python + 测试 | `new --detach` 支持（登记 + 计数，不再漏出 cap/自动回收视野）；Python 侧 `cleanup_worktree_residue`；`reconcile` 对 detached 分支比较归一；`gc` 允许 `closed_no_change` |
| `346a12188` | Scala + spec | `reconcileRegistryRows` 只把**未 released 的 binding** 视为保护（已释放绑定不再永久卡住孤儿行） |

### 1. 落地成功后同流程删树删支（Scala）

- `ChangeAcceptanceEngine.executeCleanup`（`src/main/scala/nebflow/core/project/ChangeAcceptanceEngine.scala:2232`）
  - 删除前安全闸：pinned 登记（`isRegistryPinned:211`：`pin=true` / `pin_status=approved` / 未过期的 approved `retain_request`）、in-flight git 操作（`MERGE_HEAD` / rebase / cherry-pick / revert / bisect）、dirty 工作树、路径复用检查、**分支 tip 必须是目标线祖先**（`git merge-base --is-ancestor`）。
  - 任一闸命中 → 工作树与分支都不碰，状态写 `SkippedPinned` / `SkippedDirty` / `SkippedOccupied`，并追加统一人工清单 `.stand/registry/cleanup-manual.jsonl`（字段 `at/wt/path/branch/reason/source/detail`，`appendManualCleanup:234`）。
  - 删支只用 `git branch -d`：`deleteBranchMergedInto:282` 先把分支上游指向目标线（`--set-upstream-to=<target>`）再 `branch -d`，**移除了旧的 `update-ref -d` 兜底（等效 `-D`）**，不再使用 `--force` / `-D`。
  - 成功删树+删支后 `releaseBinding:609` 释放绑定，并把登记表投影更新为 `state=merged` + `removed_at`（`markRegistryRemoved:266`）。
  - `worktree remove` 成功后调用 `cleanupWorktreeResidue:303`（见第 6 节）。

### 2. 只读 / 没改代码的批在收口时直接删树

`reconcileQueuedChanges:1683` 对 `superseded_no_commits`（`NO_COMMITS_AHEAD`）调用 `reclaimNoChangeWorktree:1781`；仍执行 pinned / 其他非终态 change 引用 / 队列活动租约 / 分支在别处 checkout / in-flight / dirty / 未合入 全部安全闸，任一命中不碰并进人工清单（`source="closeout"`）；安全则删树 + `branch -d` + 尝试释放绑定，登记表写 `state=closed_no_change`；`CloseoutReport` 增 `reclaimedWorktrees` / `manualCleanup`。

### 3. 过期作废的意图不再占位

`reconcilePendingIntents:1591` + `releaseQueueSlotForIntent:1560`：`Aborted`（目标仍在 expectedBaseSha）释放该 change 的队列 `activeChangeId/activeRevision/leaseExpiresAtMs` 并把 changeId 放回 pending，卡在 `Landing` 的 change 回到 `Ready`（`INTENT_ABORTED_REQUEUED`）；`PausedReconcile` / `Reconciled` 同样释放槽位与租约（不重排）。

### 4. 建工作树前自动回收 + 紧急覆盖留记录（Python）

`scripts/stand-wt.py` `new` 在 cap 检查前调用 `auto_reclaim_merged`（`:595`）：仅回收「分支已并入 base + clean + 非 pinned + 无 in-flight + 未被进程占用 + 闲置超过 `--reclaim-idle-hours`（默认 24h，按 registry mtime / `last_heartbeat_at` / `created_at` 最新者）」；回收后重新计数，仍到达上限才拦截；`--emergency` 保留，并在 registry 增加显式记录 `emergency_reason` / `emergency_until` / `emergency_by`（新增 `--emergency-by`，缺省取 `--owner`）/ `emergency_session` / `emergency_at`，WARNING 行带触发者/原因/到期时间。

`stand-wt.py land`（`cmd_land:1017`）落地成功后删树 + `delete_merged_branch`（`:521`，只 `git branch -d`，不 `-D`）；pinned / dirty / in-flight / in-use / 未合入 / `branch -d` 失败均保留并写入 `cleanup-manual.jsonl`。

### 5. 孤儿登记行自动核销（#5453 第三轮，Scala）

`reconcileRegistryRows`（`ChangeAcceptanceEngine.scala:1875`）在每次 `reconcileQueuedChanges` 开头执行（先于本轮收口回收，避免刚写 `closed_no_change` 的行在同一次调用被立刻翻成 `released`），只读 git、**只写 `.stand/registry/<wt>.json` 与审计 `.stand/registry/registry-reconcile-audit.jsonl`，不动任何分支或 ref**：

- 跳过：`state=released`、工作树目录仍存在、有**未释放** binding（`binding.worktreeId` 命中或 `binding.taskId` 命中；`state=released` 的绑定不算）、pinned。
- `state ∈ {merged, merged_pending_clean, closed_no_change}` → `released`（原因 `TREE_GONE_STATE_MERGED` / `TREE_GONE_STATE_MERGED_PENDING_CLEAN` / `TREE_GONE_STATE_CLOSED_NO_CHANGE`）。
- `state=branch_only` → 分支不存在或已并入目标线（`integrationLine`，缺省 `refs/heads/feat/base`）则 `released`（`TREE_GONE_BRANCH_ABSENT` / `TREE_GONE_BRANCH_MERGED`）；未并入 → 保留为分支记录。
- `state=active` → 分支不存在 / 分支已并入目标线 / 任务账终态（`completed` | `closed`，任务 id 候选：原值、去 `task-`、去 `#`）则 `released`；否则保留。
- 写回字段：`state=released`、`released_at`、`released_by="registry-reconcile"`、`release_reason`；`CloseoutReport` 增 `registryReleased` / `registryKept`。
- 幂等：第二次 tick 不再重复释放（proof 5 断言第二次 `registryReleased == Nil`）。

### 6. Windows `node_modules` 联接壳残留清理（Scala + Python）

`git worktree remove` 在 Windows 上对含联接（junction）依赖目录的树返回 rc=0 后仍留下联接壳。两侧新增同口径清理并在每次 `worktree remove` 后调用（Scala `cleanupWorktreeResidue:303` 用于 `reclaimNoChangeWorktree` / `executeCleanup`；Python `cleanup_worktree_residue` 用于 `auto_reclaim_merged` / `cmd_land` / `cmd_gc`）：只对已知 `<wt>/node_modules` 执行 `cmd /c rmdir`（**不带 /S、不跟随联接，联接目标内容不动**），随后仅在工作树目录已空时 `cmd /c rmdir <wt>`；绝不递归删除常规文件。

### 7. `stand-wt.py new --detach`（#5453 第三轮）

`new --detach` 走 `git worktree add --detach <path> <base>`（native 后端；不带 `--branch`，只允许 `--base feat/base`），登记表写 `branch=""` / `detached=true`，因此**登记、cap 计数、status、reconcile、gc、审计都能看见它**，不再需要裸 `git worktree add --detach` 漏出视野。`reconcile` 的分支比较对 `None`/`""` 归一，不会把注册的 detached 树误报为 registry-drift。

### 8. `binding-correct --release` 的现有条件与第 2 类行的走通路径

`bindingCorrect`（`:697`）现状：必须有 binding（否则 `TASK_BINDING_NOT_FOUND`）；字段订正与 `release` 都要求任务账存在且终态（`TASK_NOT_TERMINAL`）；`release` 额外要求工作树目录不存在（`RELEASE_TREE_STILL_EXISTS`）；**不要求分支消失**。因此「有 binding + 任务已终态 + 树已删、分支保留」的行可以走 `stand change binding-correct --task <id> --release --apply`；无 binding 的孤儿行（第 2 类）走不通旧路径，现由第 5 节 `reconcileRegistryRows` 在每次 tick 自动核销（不依赖 binding；分支原样保留）。

### 9. 25 条孤儿登记行的归宿（#5453 第三轮设计回答）

线上只读审计（`evidence/registry-orphans-audit.txt`，feat/base tip `4067a23da674`，registry 305 行 / bindings 277 / task ledger 5133 条）：**25 条孤儿行（树已不在、无 binding）→ 新机制上线后 19 条自动核销为 `released`，6 条保留**（不手改线上 JSON，由上线后第一次 tick 自动完成）：

| 行 | state | 分支已并入 feat/base | 任务账 | 归宿 / 规则 |
| --- | --- | --- | --- | --- |
| 5165-delegate-followup-20261217 | merged | 是 | completed | 自动核销 `TREE_GONE_STATE_MERGED` |
| 5195-baseline-reds-20261218 | merged | 是 | open | 自动核销 `TREE_GONE_STATE_MERGED` |
| fix-emergency-compact-20261217 | merged | 是 | — | 自动核销 `TREE_GONE_STATE_MERGED` |
| fix-format-repair-20261217 | merged | 是 | completed | 自动核销 `TREE_GONE_STATE_MERGED` |
| fix-llm-image-limit-retry-20261217 | merged | 是 | completed | 自动核销 `TREE_GONE_STATE_MERGED` |
| moss-deploy-prompt-20261217 | merged_pending_clean | 是 | completed | 自动核销 `TREE_GONE_STATE_MERGED_PENDING_CLEAN` |
| canvas-wide-table-scrollbar-20261215 | active | 是 | — | 自动核销 `TREE_GONE_BRANCH_MERGED` |
| forward-picker-panel-20261216 | active | 是 | open | 自动核销 `TREE_GONE_BRANCH_MERGED` |
| gate-ledger-20261215 | active | 是 | — | 自动核销 `TREE_GONE_BRANCH_MERGED` |
| open-session-bottom-20261216 | active | 是 | — | 自动核销 `TREE_GONE_BRANCH_MERGED` |
| gate-cleanup-20261204 | active | 否 | closed (task-4021) | 自动核销 `TREE_GONE_TASK_TERMINAL` |
| todo-apple-realign-20261204 | active | 否 | closed (task-4005) | 自动核销 `TREE_GONE_TASK_TERMINAL` |
| plugin-native-deps | active | 否 | closed (3905) | 自动核销 `TREE_GONE_TASK_TERMINAL` |
| task-5112-record-ui-impl | merged | 分支不存在 | completed | 自动核销 `TREE_GONE_STATE_MERGED` |
| task-5129-branch-dropdown | merged | 分支不存在 | — | 自动核销 `TREE_GONE_STATE_MERGED` |
| task-5171-ios-longpress | merged | 分支不存在 | — | 自动核销 `TREE_GONE_STATE_MERGED` |
| task-5183-stream-block-freeze-20261217 | merged | 分支不存在 | completed | 自动核销 `TREE_GONE_STATE_MERGED` |
| task-5187-copy-selection-green-20261217 | merged | 分支不存在 | completed | 自动核销 `TREE_GONE_STATE_MERGED` |
| task-5438-reminder-after-delivery | active | 分支不存在 | completed | 自动核销 `TREE_GONE_BRANCH_ABSENT` |
| beta3-release-20261204 | active | 否 | 无记录 | **保留**（分支 `feat/beta3-release-20261204` 仍未合入；合入后下一 tick 自动核销） |
| beta4-release-20261204 | branch_only | 否 | — | **保留**（分支记录，未合入） |
| beta5-rebuild-20261206 | branch_only | 否 | — | **保留**（分支记录，未合入） |
| beta5-release-20261205 | branch_only | 否 | — | **保留**（分支记录，未合入） |
| spec-cleanup | branch_only | 否 | — | **保留**（分支记录，未合入） |
| workspace-open-impl | active | 否 | 无记录 | **保留**（分支 `feat/workspace-open-impl` 未合入） |

**为什么不靠人提醒**：`DeliveryWatchdog.bootReconcileAll`（启动对账）+ `DeliveryWatchdog.launch`（每 60s 周期，`GatewayMain.scala:1758-1777`）+ 入队事件 `kick` 三处都调用 `DeliveryQueueDriver.runOnce` → `reconcileBeforeQueue` → `reconcileQueuedChanges` → `reconcileRegistryRows`；每次释放写一行 `registry-reconcile-audit.jsonl` 并经 `logger.info("[registry-reconcile] released ...")` 记录；保留行无需人工盯，分支合入 feat/base 或任务账终态后下一次 tick 自动核销。

## Why（根因与断点）

- **自动合并 → 自动删树链在落地后断掉**：原 `executeCleanup` 在 `branch -d` 失败时有 `update-ref -d` 兜底（等效 `-D`）且不查 pinned / in-flight / 是否真已合入；`stand-wt.py land` 只删树、永久保留分支。
- **只读/无改动批**：`reconcileQueuedChanges` 原先只把 change 状态改成 `Superseded`，不回收工作树与分支。
- **建树入口不回收**：`new` 在 cap 检查前不尝试回收已合入树；`status` 只报告 `over_cap`；`--emergency` 只记原因与到期，不记触发者。
- **意图占位**：`reconcilePendingIntents` 把过期意图标 `Aborted`/`PausedReconcile` 后不清队列 `activeChangeId`/租约。
- **补充断点（#5453 实测）逐条对应**：
  1. **回收与任务账终态强耦合**：`bindingCorrect`（`:697`）的 `release` 要求 `TASK_NOT_TERMINAL` 终态；本次自动链的 `executeCleanup` / `reclaimNoChangeWorktree` 直接调用 `releaseBinding`，**不经过**任务账终态闸。旧委托树（delegate 已结束但 task 仍 open、且未走 change 入队，如 task-4721/task-4685）不在本次自动链覆盖范围，仍需后续处理（列明未做）。
  2. **登记行没有 binding 无合法核销路径**：`bindingCorrect` 需 binding（`TASK_BINDING_NOT_FOUND`），`legacy-clean` 跳过 `task-*` 且要求树与分支都不存在。→ 本轮新增 `reconcileRegistryRows`（第 5 节）解决：无 binding（或仅已释放 binding）的孤儿行按状态/分支合入/任务账终态自动核销，不动分支。
  3. **`legacy-clean` 前置导致 task-* registry-only 行堆积**：新落地/收口行进入 `merged` / `closed_no_change` / `released`，`gc` TTL 清理允许 `merged` 与 `closed_no_change`；存量 265 行不动（列明未做）。
  4. **cap 只报不拦**：拦截在 `new`（`stand-wt.py:1233` 起），本次在拦截前加入自动回收；无后台定时回收（按任务范围只做建树前回收 + 周期看门狗收口对账）。
  5. **合并队列对账**：驱动/看门狗已接线；只读核对（`evidence/orphan-intents-audit.txt`）：线上 `.stand/change-queue/intents/` 仅 1 条 `intent-chg-adc0a30b-r1-rnd1.json`（`reconciled`，已落地）；queues 仅 1 条（`repoId=D:/stand/stand`、`targetRef=refs/heads/feat/base`、`activeChangeId=None`、`pending=['chg-3caf75b0']`）；25 条 change 中 24 条终态，唯一未收口 `chg-3caf75b0`（`needs_revision` / `GATE_FAILED`、task 4811、分支 `feat/group-settings-panel-20261218@2237dd01ea82` 未合入、仍挂 pending）；12-14 两支 `fix/human-decision-card-title-and-actions-20261214@868a704733`、`fix/temp-prompt-owned-repo-ask-20261214@a3a30a1e2` 均未合入 feat/base 且不在 change-queue（从未入队）。除 `chg-3caf75b0` 外**无其它「已入队、未落地、分支未合入」的孤儿意图**；`chg-3caf75b0` 属已知 `GATE_FAILED` 不重试的 #5343 项（列明未做）。
  6. **归档再删模板（#5453 round2）**：本次自动回收只处理**干净**树，dirty 一律保留并进人工清单；归档再删模板可用于后续「脏树人工/批量归档」工具（列明未做）。
  7. **第三轮断点：detached 树不入登记表**：`stand-wt.py new` 原先不支持 detached，别的批只能用裸 `git worktree add --detach`，树不进登记表，cap 与自动回收都看不见（如 `fix-panel-contract-20261219`、`relaunch-4827-4830-20261219`）。→ 新增 `new --detach`（第 7 节）。
  8. **第三轮断点：`git worktree remove` 残留联接壳**：带 `node_modules` 联接的树 rc=0 后仍残留联接壳，需额外 `cmd /c rmdir`（无 /S）。→ 两侧新增残留清理（第 6 节）。

## Impact（影响）

- 生产行为变化（换包后生效）：合并队列自动落线 / 作者确认落线 `LANDED` 后，同一流程删除干净且已合入的工作树与分支；只读批收口自动回收干净工作树；`stand-wt.py new` 建树前自动回收已合入+干净+闲置树（`--detach` 建树也进入登记与 cap/回收视野）；`stand-wt.py land` 落地后删除已合入分支；每次队列对账 tick（启动 + 60s + 事件 kick）自动核销孤儿登记行（只改 registry JSON + 写审计，不动分支/ref）。
- 不会删除 / 不会误改：pinned、dirty、in-flight git 操作、未合入、被其他非终态 change / 活动租约 / 其他工作树引用的工作树与分支；登记核销不触碰任何分支或 git ref；跳过与保留项进 `.stand/registry/cleanup-manual.jsonl`（或保留在登记表并在审计/报告中列出）。
- 不改：门检逻辑、mode A/B 策略语义、真实 `.stand/change-queue` 与 `.stand/registry` 存量数据（本批不手改线上 JSON）、现存工作树；不合并 `feat/base`、不 push/tag、VERSION 不动。
- 上线后预期：下一次对账 tick 会核销线上 25 条孤儿行中的 19 条（见第 9 节表），另 6 条保留并在分支合入/任务终态后自动核销；每个核销写一行 `registry-reconcile-audit.jsonl`。
- 测试覆盖：`WorktreeAutoRecycleSpec`（8 个端到端断言，真实 `DeliveryQueueDriver.runOnce` + 真实 `executeCleanup`/`reconcile*`，不 mock 落地函数）；`scripts/tests/test_stand_wt_governance.py`（12 个用例，含建树前回收 / emergency 记录 / land 删支 / `--detach` 登记计数 / Windows 联接残留）；既有 `ChangeAcceptanceEngineSpec` / `ChangeQueueCloseoutSpec` / `DeliveryQueueDriverSpec` / `DeliveryMergeCoordinatorSpec` / `DispatchBindingAcceptanceSpec` 全绿（合计 56/56）。
