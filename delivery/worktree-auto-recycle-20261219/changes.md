# worktree-auto-recycle-20261219 — 工作树自动回收链修复（#5455）

![#5455 自动回收链路（修复后）](assets/auto-recycle-flow.svg)

## What（改了什么）

本批共 9 个代码提交 + 4 个交付文档提交（基线 `810f2c592`，分支 `feat/worktree-auto-recycle-20261219`，另有重合 feat/base 的 merge commit `97f56d30c`；下表列 9 个代码提交，交付文档在 `delivery/worktree-auto-recycle-20261219/`，交付文档提交为 `7ac1b9ad0`、`1f737e4ea`、`29c32bfc9` 及本次更新）：

| 提交 | 范围 | 内容 |
| --- | --- | --- |
| `76e776aa1` | Python + 文档 | 工作树上限 10 → 20（`scripts/stand-wt.py:32` `MAX_IN_USE_WORKTREES = 20`；governance 测试 20 棵建树 + 21 号被拦 `(20/20)`；`CONTRIBUTING.md` / `CONTRIBUTING.zh-CN.md` 同步） |
| `661630574` | Scala + spec | 落地/收口后同流程删树删支 + 安全闸 + 人工清单；只读批收口回收；过期作废意图不占位；`WorktreeAutoRecycleSpec` proof 1–4 |
| `7e7704f7a` | Python + 测试 | `new` 建树前自动回收（已合入+干净+闲置）+ 仍超限才拦 + `--emergency` 显式记录（who/why/until/session/at）；`land` 落地后删已合入分支；`gc` 允许 `closed_no_change` |
| `bac30ca36` | Scala + spec | `reconcileRegistryRows`（孤儿登记行自动核销）+ Scala 侧 `cleanupWorktreeResidue`（Windows 联接壳残留）+ proof 5、6 |
| `58a606d28` | Python + 测试 | `new --detach` 支持（登记 + 计数，不再漏出 cap/自动回收视野）；Python 侧 `cleanup_worktree_residue`；`reconcile` 对 detached 分支比较归一；`gc` 允许 `closed_no_change` |
| `346a12188` | Scala + spec | `reconcileRegistryRows` 只把**未 released 的 binding** 视为保护（已释放绑定不再永久卡住孤儿行） |
| `31b1df6eb` | Python + 测试 | 观察模式（`STAND_WT_OBSERVE` / `.stand/wt-auto-recycle.json`）+ 预演补闸（registry 分支漂移 / emergency 窗口 / active binding·非终态 change·队列租约引用）；`new` 前回收、`land`、`gc --apply`、`legacy-clean --apply` 在观察模式下只写 would-do 审计；governance 14 用例 |
| `76d93bede` | Scala + spec | 观察模式（`stand.wt.observe` sysprop > `STAND_WT_OBSERVE` env > 项目配置 > 默认 false）：`reconcileRegistryRows` / `reclaimNoChangeWorktree` / `executeCleanup` 只写 `.stand/registry/wt-auto-recycle-observe.jsonl`；收口回收加 `BRANCH_DRIFT_MISMATCH` 闸；proof 7、8 |
| `cdbce510e` | Python + 测试 | `TASK_OPEN` 保护闸：只读解析 `<dataRoot>/tasks-v2.json`（引擎数据根链 `STAND_HOME` > `NEBFLOW_HOME` > `~/.stand` 遗留回退 + RootLadder 账号层）；task id 存在且状态非 `completed/closed` ⇒ 树/分支/登记行不核销不删除；台账缺失保持原行为；解析失败 fail-closed + 一行 WARN；观察审计带 `protected_by=task-open`；新增 4 用例 |

### 1. 落地成功后同流程删树删支（Scala）

- `ChangeAcceptanceEngine.executeCleanup`（`src/main/scala/nebflow/core/project/ChangeAcceptanceEngine.scala:2330`）
  - 删除前安全闸：pinned 登记（`isRegistryPinned:211`：`pin=true` / `pin_status=approved` / 未过期的 approved `retain_request`）、in-flight git 操作（`MERGE_HEAD` / rebase / cherry-pick / revert / bisect）、dirty 工作树、路径复用检查、**分支 tip 必须是目标线祖先**（`git merge-base --is-ancestor`）。
  - 任一闸命中 → 工作树与分支都不碰，状态写 `SkippedPinned` / `SkippedDirty` / `SkippedOccupied`，并追加统一人工清单 `.stand/registry/cleanup-manual.jsonl`（字段 `at/wt/path/branch/reason/source/detail`，`appendManualCleanup:234`）。
  - 删支只用 `git branch -d`：`deleteBranchMergedInto:346` 先把分支上游指向目标线（`--set-upstream-to=<target>`）再 `branch -d`，**移除了旧的 `update-ref -d` 兜底（等效 `-D`）**，不再使用 `--force` / `-D`。
  - 成功删树+删支后 `releaseBinding:609` 释放绑定，并把登记表投影更新为 `state=merged` + `removed_at`（`markRegistryRemoved:330`）。
  - `worktree remove` 成功后调用 `cleanupWorktreeResidue:367`（见第 6 节）。

### 2. 只读 / 没改代码的批在收口时直接删树

`reconcileQueuedChanges:1747` 对 `superseded_no_commits`（`NO_COMMITS_AHEAD`）调用 `reclaimNoChangeWorktree:1845`；仍执行 pinned / 其他非终态 change 引用 / 队列活动租约 / 分支在别处 checkout / in-flight / dirty / 未合入 全部安全闸，任一命中不碰并进人工清单（`source="closeout"`）；安全则删树 + `branch -d` + 尝试释放绑定，登记表写 `state=closed_no_change`；`CloseoutReport` 增 `reclaimedWorktrees` / `manualCleanup`。

### 3. 过期作废的意图不再占位

`reconcilePendingIntents:1591` + `releaseQueueSlotForIntent:1560`：`Aborted`（目标仍在 expectedBaseSha）释放该 change 的队列 `activeChangeId/activeRevision/leaseExpiresAtMs` 并把 changeId 放回 pending，卡在 `Landing` 的 change 回到 `Ready`（`INTENT_ABORTED_REQUEUED`）；`PausedReconcile` / `Reconciled` 同样释放槽位与租约（不重排）。

### 4. 建工作树前自动回收 + 紧急覆盖留记录（Python）

`scripts/stand-wt.py` `new` 在 cap 检查前调用 `auto_reclaim_merged`（`:732`）：仅回收「分支已并入 base + clean + 非 pinned + 无 in-flight + 未被进程占用 + 闲置超过 `--reclaim-idle-hours`（默认 24h，按 registry mtime / `last_heartbeat_at` / `created_at` 最新者）」；回收后重新计数，仍到达上限才拦截；`--emergency` 保留，并在 registry 增加显式记录 `emergency_reason` / `emergency_until` / `emergency_by`（新增 `--emergency-by`，缺省取 `--owner`）/ `emergency_session` / `emergency_at`，WARNING 行带触发者/原因/到期时间。

`stand-wt.py land`（`cmd_land:1203`）落地成功后删树 + `delete_merged_branch`（`:658`，只 `git branch -d`，不 `-D`）；pinned / dirty / in-flight / in-use / 未合入 / `branch -d` 失败均保留并写入 `cleanup-manual.jsonl`。

### 5. 孤儿登记行自动核销（#5453 第三轮，Scala）

`reconcileRegistryRows`（`ChangeAcceptanceEngine.scala:1959`）在每次 `reconcileQueuedChanges` 开头执行（先于本轮收口回收，避免刚写 `closed_no_change` 的行在同一次调用被立刻翻成 `released`），只读 git、**只写 `.stand/registry/<wt>.json` 与审计 `.stand/registry/registry-reconcile-audit.jsonl`，不动任何分支或 ref**：

- 跳过：`state=released`、工作树目录仍存在、有**未释放** binding（`binding.worktreeId` 命中或 `binding.taskId` 命中；`state=released` 的绑定不算）、pinned。
- `state ∈ {merged, merged_pending_clean, closed_no_change}` → `released`（原因 `TREE_GONE_STATE_MERGED` / `TREE_GONE_STATE_MERGED_PENDING_CLEAN` / `TREE_GONE_STATE_CLOSED_NO_CHANGE`）。
- `state=branch_only` → 分支不存在或已并入目标线（`integrationLine`，缺省 `refs/heads/feat/base`）则 `released`（`TREE_GONE_BRANCH_ABSENT` / `TREE_GONE_BRANCH_MERGED`）；未并入 → 保留为分支记录。
- `state=active` → 分支不存在 / 分支已并入目标线 / 任务账终态（`completed` | `closed`，任务 id 候选：原值、去 `task-`、去 `#`）则 `released`；否则保留。
- 写回字段：`state=released`、`released_at`、`released_by="registry-reconcile"`、`release_reason`；`CloseoutReport` 增 `registryReleased` / `registryKept`。
- 幂等：第二次 tick 不再重复释放（proof 5 断言第二次 `registryReleased == Nil`）。

### 6. Windows `node_modules` 联接壳残留清理（Scala + Python）

`git worktree remove` 在 Windows 上对含联接（junction）依赖目录的树返回 rc=0 后仍留下联接壳。两侧新增同口径清理并在每次 `worktree remove` 后调用（Scala `cleanupWorktreeResidue:367` 用于 `reclaimNoChangeWorktree` / `executeCleanup`；Python `cleanup_worktree_residue` 用于 `auto_reclaim_merged` / `cmd_land` / `cmd_gc`）：只对已知 `<wt>/node_modules` 执行 `cmd /c rmdir`（**不带 /S、不跟随联接，联接目标内容不动**），随后仅在工作树目录已空时 `cmd /c rmdir <wt>`；绝不递归删除常规文件。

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
- 测试覆盖：`WorktreeAutoRecycleSpec`（10 个端到端断言，真实 `DeliveryQueueDriver.runOnce` + 真实 `executeCleanup`/`reconcile*`，不 mock 落地函数）；`scripts/tests/test_stand_wt_governance.py`（18 个用例，含建树前回收 / emergency 记录 / land 删支 / `--detach` 登记计数 / Windows 联接残留 / 观察模式零变更 / 三闸保护 / task-open 保护·终态不保护·台账损坏 fail-closed·台账缺失不保护）；既有 `ChangeAcceptanceEngineSpec` / `ChangeQueueCloseoutSpec` / `DeliveryQueueDriverSpec` / `DeliveryMergeCoordinatorSpec` / `DispatchBindingAcceptanceSpec` 全绿（合计 58/58）。


### 10. 只读预演清单（对着线上登记表 + git 实况逐棵跑闸，不执行删除）

证据：`evidence/preflight_live.py`（只读脚本，复制 `auto_reclaim_merged` 与 `reconcileRegistryRows` 判定，含新增三闸；不写树/分支/registry）与 `evidence/preflight-live.txt`。线上实况：feat/base tip `b0aa2a8bace80b263d26c557172015883977a8b8`；首次采样 36 个工作树，复核采样 37 个（期间新出现 detached 树 `relaunch-4827-4830-baseline-20261219`）；registry 305 行 / bindings 277。

**清单 a：换包后第一次对账 tick 会核销的登记行 = 19 条**（明细见第 9 节表；全部无未释放 binding、非 pinned、树目录不存在）：

- `state=merged`（10 条，`TREE_GONE_STATE_MERGED`）：`5165-delegate-followup-20261217`、`5195-baseline-reds-20261218`、`fix-emergency-compact-20261217`、`fix-format-repair-20261217`、`fix-llm-image-limit-retry-20261217`、`task-5112-record-ui-impl`、`task-5129-branch-dropdown`、`task-5171-ios-longpress`、`task-5183-stream-block-freeze-20261217`、`task-5187-copy-selection-green-20261217`；
- `state=merged_pending_clean`（1 条，`TREE_GONE_STATE_MERGED_PENDING_CLEAN`）：`moss-deploy-prompt-20261217`；
- `state=active` 且分支已并入 feat/base（4 条，`TREE_GONE_BRANCH_MERGED`）：`canvas-wide-table-scrollbar-20261215`、`forward-picker-panel-20261216`、`gate-ledger-20261215`、`open-session-bottom-20261216`；
- `state=active` 且任务账终态（3 条，`TREE_GONE_TASK_TERMINAL`）：`gate-cleanup-20261204`（task-4021 closed）、`todo-apple-realign-20261204`（task-4005 closed）、`plugin-native-deps`（3905 closed）；
- `state=active` 且分支不存在（1 条，`TREE_GONE_BRANCH_ABSENT`）：`task-5438-reminder-after-delivery`。
- **保留 6 条**：`beta3-release-20261204`（active，分支未并入）、`beta4-release-20261204`、`beta5-rebuild-20261206`、`beta5-release-20261205`、`spec-cleanup`（branch_only，分支未并入）、`workspace-open-impl`（active，分支未并入）。共 19 释放 + 6 保留 = 25 条孤儿行（与第 9 节表一致）。

**清单 b：现在若调用 `stand-wt.py new`，`auto_reclaim_merged` 会删的树和分支 = 无（none）**（两次采样均如此）。没有一棵树同时满足「已并入 feat/base + 干净 + 非 pinned + 无 in-flight/in-use + 闲置 > 24h + 新三闸全过」。

**清单 c：现存每棵树的保护闸**（完整逐棵输出见 `evidence/preflight-live.txt`；下表为复核采样 37 棵，含主检出）：

| 工作树 | 分支 | 状态 / 已并入 | 保护闸（不保护=会被删） |
| --- | --- | --- | --- |
| `stand`（主检出） | feat/base | main | main-checkout |
| `5429-canvas-haptic-temp-session-20261219` | bug/canvas-gesture-scroll-20261219 | 未登记 / 未并入 | NOT_MERGED, unregistered, no_liveness |
| `5431-thinking-burn-20261219` | bug/5431-thinking-burn-20261219-lf | active / 未并入 | NOT_MERGED, not_idle(3.6h), REGISTRY_BRANCH_DRIFT, EMERGENCY_WINDOW_UNTIL |
| `base-4853` | detached | 未登记 | detached, unregistered, no_liveness |
| `clamp-rollback-20261219` | fix/clamp-rollback-20261219 | 未登记 / 已并入 | unregistered, no_liveness, DIRTY |
| `design-client-20261218` | feat/external-executor-plugins-p1-20261218 | 未并入 | NOT_MERGED, unregistered, no_liveness |
| `email-bot-plugin-20261218` | feat/email-bot-plugin-20261218 | active / 未并入 | NOT_MERGED, not_idle(16.2h), EMERGENCY_WINDOW_UNTIL |
| `fix-panel-contract-20261219` | fix/panel-header-contract-20261219 | 未登记 / 已并入 | unregistered, no_liveness |
| `fix-stale-specs-group1-20261218` | fix/recovered-session-open-perf-20261218 | 未并入 | NOT_MERGED, unregistered, no_liveness |
| `forward-base-check-5454` | detached | 未登记 | detached, unregistered, no_liveness |
| `forward-mode-rework-20261219` | feat/forward-mode-rework-20261219 | 未登记 / 未并入 | NOT_MERGED, unregistered, no_liveness, DIRTY |
| `header-backdrop-root-20261219` | bug/header-backdrop-root-20261219 | active / 未并入 | NOT_MERGED, not_idle(4.4h) |
| `hostprotect-heap` | feat/hostprotect-heap | active / 已并入（闲置 411h） | pinned, DIRTY, in-flight(MERGE_HEAD) |
| `land-feat-base-20261216` | feat/beta4-landing2-20261218 | 未登记 / 已并入 | unregistered, no_liveness |
| `mail-arrival-event-task-20261218` | feat/mail-arrival-event-task-20261218 | active / 未并入 | NOT_MERGED, not_idle(15.6h), EMERGENCY_WINDOW_UNTIL |
| `media-viewer-index-20261218` | fix/attachment-state-mirrored-ready-20261218 | active / 已并入（闲置 15.8h） | not_idle(15.8h), **REGISTRY_BRANCH_DRIFT**, **EMERGENCY_WINDOW_UNTIL(2026-12-22)** |
| `merge-5381-20261219`、`…b`、`…c`、`…d`、`…e`、`…f` | detached | 未登记 | detached, unregistered, no_liveness |
| `merge-5432-20261219`、`merge-fix-panel-20261219` | detached | 未登记 | detached, unregistered, no_liveness |
| `pwa-home-screen-20261218` | fix/ask-cancel-on-reconnect-20261218 | active / 已并入（闲置 12.4h） | not_idle(12.4h), **REGISTRY_BRANCH_DRIFT**, **EMERGENCY_WINDOW_UNTIL(2026-12-19T17:00+08:00)** |
| `rec-summarize-20261219` | feat/recording-summarize-20261219 | 未并入 | NOT_MERGED, unregistered, no_liveness |
| `relaunch-4827-4830-20261219`、`relaunch-4827-4830-baseline-20261219` | detached | 未登记 | detached, unregistered, no_liveness |
| `release4-20261218-beta1` | feat/group-bot-p4-20261218 | 未并入 | NOT_MERGED, unregistered, no_liveness |
| `release4a-20261218-beta1` | fix/ask-composer-answer-regression-20261218 | 未登记 / 已并入 | unregistered, no_liveness |
| `task-4716-21d78fe9` | feat/unified-chat-search-b2-20261213 | active / 未并入（闲置 137h） | NOT_MERGED, REGISTRY_BRANCH_DRIFT, ACTIVE_REFERENCE(binding:4716) |
| `task-4737-88766891` | fix/reply-image-load-fail-20261218 | active / 未并入（闲置 128h） | NOT_MERGED, REGISTRY_BRANCH_DRIFT, ACTIVE_REFERENCE(binding:4737) |
| `task-4811-229dfd8e` | feat/group-settings-panel-20261218 | merged / 未并入（闲置 30h） | NOT_MERGED, REGISTRY_BRANCH_DRIFT, ACTIVE_REFERENCE(binding:4811, change chg-3caf75b0 needs_revision) |
| `task-4827-a78d84ef` | fix/human-decision-card-title-and-actions-20261214 | active / 未并入（闲置 107h） | NOT_MERGED, REGISTRY_BRANCH_DRIFT, ACTIVE_REFERENCE(binding:4827) |
| `task-4830-1d6a509e` | fix/temp-prompt-owned-repo-ask-20261214 | active / 未并入（闲置 107h） | NOT_MERGED, REGISTRY_BRANCH_DRIFT, ACTIVE_REFERENCE(binding:4830) |
| `task-5432-upload-magic` | bug/upload-magic-content-type-5432 | active / 未并入 | NOT_MERGED, not_idle(3.6h), EMERGENCY_WINDOW_UNTIL |
| `wt-auto-recycle-20261219` | feat/worktree-auto-recycle-20261219 | 未登记 / 未并入 | NOT_MERGED, unregistered, no_liveness, DIRTY（本轮改动未提交时采样） |

**点名在飞树的结论**：`task-4827-a78d84ef`、`task-4830-1d6a509e`、`mail-arrival-event-task-20261218`、`5429-canvas-haptic-temp-session-20261219`、`5431-thinking-burn-20261219`、`fix-panel-contract-20261219`、`relaunch-4827-4830-20261219`、`clamp-rollback-20261219`、`wt-auto-recycle-20261219`、`hostprotect-heap` **全部不会被删**：或分支未并入 feat/base、或未登记且无存活时间（不满足闲置判定）、或 detached、或 dirty、或 pinned+MERGE_HEAD；`media-viewer-index-20261218` 与 `pwa-home-screen-20261218` 是唯一「已并入 + 干净 + state=active」的树，被新 `REGISTRY_BRANCH_DRIFT` 与 `EMERGENCY_WINDOW_UNTIL` 双闸保护（原先只靠 `not_idle`，约 8–12 小时后跨 24h 会被误删）。

### 11. 观察模式与新安全闸（第二轮补充，防误删）

- **开关**：
  - Python：环境变量 `STAND_WT_OBSERVE`（`1/true/yes/on` 与 `0/false/no/off`，优先级最高）> 项目配置 `.stand/wt-auto-recycle.json` 的 `{"observe": true}` > 默认 `false`（live）。
  - Scala：系统属性 `stand.wt.observe` > 环境变量 `STAND_WT_OBSERVE` > 同一项目配置 > 默认 `false`。
  - 审计文件：`.stand/registry/wt-auto-recycle-observe.jsonl`（字段 `at/mode=observe/source/action/wt/path/branch/reason/detail`），所有 `would_*` 动作只追加此文件，不动树、分支、registry 行、cleanup job、binding。
  - 覆盖的自动动作：Python `auto_reclaim_merged`（`new` 前）、`stand-wt.py land` 清理与 registry 写回（显式落地 merge 本身仍执行）、`gc --apply`、`legacy-clean --apply`；Scala `reconcileRegistryRows`（不改 registry、不写 `registry-reconcile-audit.jsonl`，wt 计入 `kept`）、`reclaimNoChangeWorktree`（不删树/不删支/不释放 binding/不改 registry，`report.reclaimedWorktrees` 为空）、`executeCleanup`（不改 job 状态、不删树/支、不释放 binding、不改 registry）。
- **默认值建议**：默认 `false`（live）保持不变；**首次部署时建议在 `.stand/wt-auto-recycle.json` 置 `{"observe": true}` 先观察一个窗口**，检查 `wt-auto-recycle-observe.jsonl` 的「将要执行」清单与实际树一致后再去掉/置 `false`。理由：新闸虽已覆盖预演发现的漂移/引用/emergency 场景，但线上仍有在飞树与人工登记，一轮只读观察可零风险确认没有意外清树；配置开关无需重新打包，且 env/sysprop 可随时强制覆盖。
- **新增安全闸**：
  - Python `auto_reclaim_merged`：`REGISTRY_BRANCH_DRIFT`（registry 分支与检出分支不一致→写 `cleanup-manual.jsonl` 并保留）、`emergency_window_active`（`emergency_until` 未过期→保留）、`active_reference_reason`（未 released binding / 非终态 change / 队列活动租约引用→保留）。
  - Scala `reclaimNoChangeWorktree`：`BRANCH_DRIFT_MISMATCH`（工作树实际检出分支与 change `sourceBranch` 不一致→保留并写 `cleanup-manual.jsonl`，`source=closeout`）。
  - Python `TASK_OPEN` 保护闸（作者裁定补闸）：只读解析数据根 `tasks-v2.json`（`STAND_HOME` > `NEBFLOW_HOME` > `~/.stand`，含 `~/.nebflow` 遗留回退与 RootLadder 账号层；不写死路径、不改台账）；登记行 `task_id` 在台账存在且状态非终态（`completed/closed` 之外）⇒ 树/分支/登记行受保护，不核销不删除（`auto_reclaim_merged`、`gc --apply`、`legacy-clean --apply`、`land` 清理）；状态终态不额外保护；台账文件不存在 ⇒ 不加保护（保持原行为）；解析失败 ⇒ fail-closed 本轮不自动删除/核销并打一行 WARN；观察模式审计行新增 `protected_by: "task-open"` 字段。
  - 预演发现的两类漏闸：`media-viewer-index-20261218` / `pwa-home-screen-20261218` 的 registry 分支与检出分支不一致且 emergency 窗口未过期；`task-4811-229dfd8e` 被 active binding + `needs_revision` change 引用。三闸 + Scala 漂移闸补上后，这些树均不满足回收条件。
- **测试**：Python `scripts/tests/test_stand_wt_governance.py` 18 个用例（新增 `test_auto_reclaim_gates_drift_reference_and_emergency_window`、`test_observe_mode_records_would_do_without_mutating`，后者断言观察模式下 `new`/`land`/`gc --apply` 后树、分支、registry 字节均不变且只出现 `would_*` 审计；`TASK_OPEN` 4 用例覆盖 open 保护 / completed 不保护 / 台账损坏 fail-closed（`new` 与 `gc --apply`）/ 台账缺失保持原行为，并覆盖 `gc --apply`、`legacy-clean --apply` 不删 open 任务的树与登记行、观察审计 `protected_by=task-open`）；Scala `WorktreeAutoRecycleSpec` proof 7（观察模式零变更，含 sysprop 切换）与 proof 8（分支漂移保留 + 人工清单）。

### 12. 既有异常措辞修正（`release/2026.12.18-beta.3`）

作者已核：`release/2026.12.18-beta.3` 的 tip **就是出包时 feat/base 加一个版本号提交，没有被事后追加提交**。此前台账叙述中的「已含 M2/M2b/#5346」是**台账叙述写错，不是分支漂移**；本处按此更正。`task-4827-a78d84ef` / `task-4830-1d6a509e` 两支（12-14 分支）的补落已另批在做（持有 ref，出包后落地），本批不处理。
