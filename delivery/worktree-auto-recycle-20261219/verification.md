# worktree-auto-recycle-20261219 — 验证记录（#5455）

![#5455 自动回收链路（修复后）](assets/auto-recycle-flow.svg)

## 1. 基线与提交

- 工作树：`D:\stand\stand\.stand\worktrees\wt-auto-recycle-20261219`，分支 `feat/worktree-auto-recycle-20261219`
- 基线 tip：`810f2c59291c56691fc8ed15c297cd83af516aac`
- 提交（9 个代码提交，均带 `#5455`，不 amend / 不 push / 不合并 feat/base / VERSION 不动；另有重合 feat/base 的 merge commit `97f56d30c`，交付文档提交 `7ac1b9ad0`、`1f737e4ea`、`29c32bfc9` 及本次更新，内容为本目录 5 个文件）：

| 提交 | 说明 | 文件 | 增删 |
| --- | --- | --- | --- |
| `76e776aa1` | cap 10 → 20 | `CONTRIBUTING.md`、`CONTRIBUTING.zh-CN.md`、`scripts/stand-wt.py`、`scripts/tests/test_stand_wt_governance.py` | +22/-21 |
| `661630574` | 落地/收口删树删支 + 安全闸 + 只读批回收 + 意图槽位释放 | `src/main/scala/nebflow/core/project/ChangeAcceptanceEngine.scala`、`src/test/scala/nebflow/core/project/WorktreeAutoRecycleSpec.scala` | +656/-29 |
| `7e7704f7a` | 建树前自动回收 + land 删支 + emergency 记录 | `scripts/stand-wt.py`、`scripts/tests/test_stand_wt_governance.py` | +296/-8 |
| `bac30ca36` | 孤儿登记行核销 + Scala 联接残留清理 + proof 5/6 | `ChangeAcceptanceEngine.scala`、`WorktreeAutoRecycleSpec.scala` | +332/-3 |
| `58a606d28` | `new --detach` + Python 联接残留清理 + gc 允许 `closed_no_change` | `scripts/stand-wt.py`、`scripts/tests/test_stand_wt_governance.py` | +160/-16 |
| `346a12188` | 已释放 binding 不再阻塞孤儿行核销 | `ChangeAcceptanceEngine.scala`、`WorktreeAutoRecycleSpec.scala` | +28/-2 |
| `31b1df6eb` | 观察模式（Python）+ 预演三闸（漂移/emergency/引用）+ 测试 | `scripts/stand-wt.py`、`scripts/tests/test_stand_wt_governance.py` | +354/-5 |
| `76d93bede` | 观察模式（Scala）+ `BRANCH_DRIFT_MISMATCH` 闸 + proof 7/8 | `ChangeAcceptanceEngine.scala`、`WorktreeAutoRecycleSpec.scala` | +285/-36 |
| `cdbce510e` | `TASK_OPEN` 保护闸（数据根解析 tasks-v2.json）+ 4 个新用例 | `scripts/stand-wt.py`、`scripts/tests/test_stand_wt_governance.py` | +329/-17 |

## 2. 真实链路逐段核对（修复后）

| 链路节点 | 入口（文件:行） | 触发条件 | 当前 feat/base 是否已调用 | 线上证据 | 换包后动作 |
| --- | --- | --- | --- | --- | --- |
| 委托完成入队 | `ChangeAcceptanceEngine.submitOnDelegateCompleted`（`ChangeAcceptanceEngine.scala:2332`） | DelegateTerminal 回调 | 是（既有） | 25 条 change 中 24 条已终态 | 入队后事件 kick |
| 队列对账 tick | `DeliveryWatchdog.bootReconcileAll` / `launch(60s)`（`DeliveryWatchdog.scala:46,56`；`GatewayMain.scala:1758-1777`）→ `DeliveryQueueDriver.runOnce`（`:603`）→ `reconcileBeforeQueue`（`:121`）→ `reconcileQueuedChanges`（`ChangeAcceptanceEngine.scala:1747`） | 启动 + 每 60s + 入队 kick | 是（既有接线） | 队列 `activeChangeId=None`、`pending=['chg-3caf75b0']` | 每 tick 先跑孤儿登记行核销 + 只读批收口回收 + 过期租约 |
| 孤儿登记行核销 | `reconcileRegistryRows`（`:1959`，由 `:1747` 调用） | 树已不在 + 无未释放 binding + 非 pinned | 本次新增（换包后生效） | 25 条孤儿行（`evidence/registry-orphans-audit.txt`） | 19 条自动 released + 审计；6 条保留待分支合入/任务终态 |
| 意图对账 | `reconcilePendingIntents`（`:1591`）→ `releaseQueueSlotForIntent`（`:1560`） | 过期意图 Aborted / PausedReconcile / Reconciled | 是（`runOnce:615`） | 线上仅 1 条 intent（reconciled） | Aborted 释放槽位+租约并重排 Ready |
| 落地 | `DeliveryQueueDriver.runOnce`（`:878` / `:1096`）→ `executeCleanup`（`:2330`） | 门检通过 + update-ref 落地 + CleanupJob | 是（既有接线） | 24 条 change 已落地/取代 | 同流程按安全闸删树删支 |
| 落地后删树删支 | `executeCleanup`（`:2330`）：pinned / in-flight / dirty / `SOURCE_NOT_MERGED` 闸 → `worktree remove`（无 --force）→ `deleteBranchMergedInto`（`:346`，`branch -d`）→ `releaseBinding`（`:673`）→ `markRegistryRemoved`（`:330`） | 全闸通过 | 换包后生效（旧路径有 `update-ref -d` 兜底且不查 pinned/in-flight） | 旧 `executeCleanup` 无安全闸（见 `state-machine.md` Before） | 删树+删已合入支并写 registry merged；命中闸则保留+写 `cleanup-manual.jsonl` |
| 只读批收口回收 | `reconcileQueuedChanges`（`:1747`）→ `reclaimNoChangeWorktree`（`:1845`） | `superseded_no_commits`（ahead<=0） | 换包后生效 | 12-18 的 23 条收口未产生删除 | 干净+已合入则删树删支；dirty/in-flight/租约/引用保留+人工清单 |
| 建树前回收 + cap | `stand-wt.py new`（`run:1200`）→ `auto_reclaim_merged`（`:732`）→ cap 检查（`:1233`） | 每次 `new`（含 `--detach`） | 换包后生效 | 现有 37 树、cap 10 时 in_use 36 | 先回收已合入+干净+闲置>24h 树，仍超限才拦；`--emergency` 记录 who/why/until/session/at |
| `stand-wt.py land` 删支 | `cmd_land`（`:1017`）→ `delete_merged_branch`（`:658`） | 成功落地后 | 换包后生效 | 旧实现仅删树保留分支 | 删树+`branch -d`；异常保留+人工清单 |
| 联接残留清理 | Scala `cleanupWorktreeResidue`（`:367`）；Python `cleanup_worktree_residue`（`:689`） | 每次 `worktree remove` 成功之后 | 换包后生效 | 第三轮实测：带 `node_modules` 联接的树 `remove` rc=0 仍留壳 | 只 `cmd /c rmdir node_modules`（无 /S）+ 空目录 rmdir，联接目标不动 |

## 3. 端到端证明（真实代码路径，不 mock 落地函数）

测试文件：`src/test/scala/nebflow/core/project/WorktreeAutoRecycleSpec.scala`（10 个 proof，均真实 `DeliveryQueueDriver.runOnce` / `executeCleanup` / `reconcileQueuedChanges` / `reconcilePendingIntents`，临时 git 仓库）。

最近一次运行输出（`evidence/scala-worktree-recycle-spec.log`）：

```
nebflow.core.project.WorktreeAutoRecycleSpec:
  + #5455 proof 1: merge intent -> gate -> land -> same flow removes worktree + branch, registry updated  2.926s
  + #5455 proof 2a: dirty worktree is NOT deleted after landing; manual cleanup record written  1.88s
  + #5455 proof 2b: pinned worktree is NOT deleted after landing; manual cleanup record written  1.67s
  + #5455 proof 2c: unmerged branch is NOT deleted; both worktree and branch kept  1.314s
  + #5455 proof 3: read-only closeout reclaims worktree+branch; dirty and in-flight are kept with manual records  1.86s
  + #5455 proof 4: aborted land intent releases queue active slot/lease and requeues the change  0.992s
  + #5455 proof 5: orphan registry rows reconciled with safety gates, audited, branches untouched  2.491s
  + #5455 proof 6: junction node_modules residue removed after worktree removal; external target intact  2.298s
  + #5455 proof 7: observe mode records would-do audit only; trees, branches, registry and jobs untouched  1.718s
  + #5455 proof 8: branch drift mismatch keeps worktree+branch and writes manual cleanup  0.856s
[info] Passed: Total 10, Failed 0, Errors 0, Passed 10
```

各 proof 断言要点：

- **proof 1（主链落地→删树删支）**：`submitChange` → `DeliveryQueueDriver.runOnce` 输出 `LANDED: <changeId>`；`feat/base` 出现双父 merge commit（parent1=旧 base、parent2=sourceSha）；`merge-base --is-ancestor source feat/base` rc=0；工作树目录消失、`worktree list` 仅剩主检出、源分支 `feat/demo` 不存在；registry `state=merged` + `removed_at`；`cleanup-manual.jsonl` 为空；CleanupJob `status=BranchDeleted`。
- **proof 2a/2b/2c（安全闸）**：dirty → `SkippedDirty`+`DIRTY_WORKTREE`；pinned → `SkippedPinned`+`PINNED_WORKTREE`；未合入 → `SkippedOccupied`+`SOURCE_NOT_MERGED`，树与分支均保留，人工清单含 `source=executeCleanup`。
- **proof 3（只读批收口）**：3 个 `ahead<=0` change；干净树被回收并删支（registry `closed_no_change`）；dirty 与 `MERGE_HEAD` in-flight 树保留并写 `cleanup-manual.jsonl`（`source=closeout`），分支保留。
- **proof 4（意图不占位）**：写 `Pending` LandIntent + 队列 active 槽位与租约 + change `Landing`；`reconcilePendingIntents` 后 intent `Aborted`，队列 `activeChangeId=None`、`leaseExpiresAtMs=None`、changeId 回到 pending，change 回到 `Ready`（`INTENT_ABORTED_REQUEUED`）。
- **proof 5（孤儿登记行）**：11 种行覆盖释放/保留：`merged` / `merged_pending_clean` / `closed_no_change` 树已不在 → released；`active` 分支已并入 / 分支不存在 / 任务账终态（临时数据根建任务并 `closeSync`）→ released；`branch_only` 已并入 → released；`active` 未并入且任务非终态、`branch_only` 未并入 → kept；pinned / 有未释放 binding / 树仍存在 → 不碰；已释放 binding → released。断言 `report.registryReleased` / `registryKept` 集合、registry 写回 `state=released`+`released_by=registry-reconcile`+`release_reason`+`released_at`、`registry-reconcile-audit.jsonl` 每行一次、所有分支 ref 未动、`feat/base` 未动；第二次调用 `registryReleased == Nil`（幂等）。
- **proof 6（Windows 联接残留）**：`mklink /J <wt>/node_modules <ext>` + `.git/info/exclude` 忽略 `node_modules`；落地后工作树目录与联接壳都消失，`worktree list` 不含该树，分支已删，外部 `marker.txt` 内容完好，无人工清单。
- **proof 7（观察模式）**：配置 `.stand/wt-auto-recycle.json` `{"observe":true}`；`reconcileQueuedChanges` 对只读批不删树/不删支、孤儿行 `wt-orphan-obs` 不改 registry、`report.reclaimedWorktrees/registryReleased` 均为空、不写 `registry-reconcile-audit.jsonl`、无人工清单；`executeCleanup` 返回的 job 仍为 `Pending`、树/分支/registry 不变；`wt-auto-recycle-observe.jsonl` 含 `would_release_registry_row`、`would_reclaim_worktree_and_branch`（closeout 与 executeCleanup）、全部 `mode=observe`；删除配置文件后设 `stand.wt.observe=true` 仍观察且只追加审计。
- **proof 8（分支漂移）**：worktree 实际检出 `feat/drift-actual`，change 声明 `feat/drift-declared`；收口不删树/不删支、registry 字节不变、`report.manualCleanup` 含 `wt-drift-obs:BRANCH_DRIFT_MISMATCH`、`cleanup-manual.jsonl` 写 `source=closeout`。

## 4. 测试命令与结果

| 命令（工作树内） | 结果 | 证据文件 |
| --- | --- | --- |
| `sbt -batch "testOnly nebflow.core.project.WorktreeAutoRecycleSpec"` | Passed 10/10（83s） | `evidence/scala-worktree-recycle-spec.log` |
| `sbt -batch "testOnly nebflow.core.project.ChangeAcceptanceEngineSpec nebflow.core.project.ChangeQueueCloseoutSpec nebflow.core.project.DeliveryQueueDriverSpec nebflow.core.project.DeliveryMergeCoordinatorSpec nebflow.core.project.DispatchBindingAcceptanceSpec nebflow.core.project.WorktreeAutoRecycleSpec"` | Passed 58/58（99s） | `evidence/scala-related-specs.log` |
| `python3 -B -m unittest scripts.tests.test_stand_wt_governance scripts.tests.test_stand_wt` | Ran 23 tests OK（125.9s；governance 18 + stand-wt 5） | `evidence/python-targeted-taskgate.log` |
| `node --test scripts/tests/check-worktree-cleanup.test.mjs` | 9 pass / 0 fail（1.3s） | `evidence/node-worktree-cleanup-test.log` |
| `sbt -batch scalafmtCheckAll` | 基线 46+21 文件未格式化；grep 确认本批两个 Scala 文件**不在失败名单** | `evidence/scalafmt-check.log` |
| `sbt -batch "scalafix --check"` | 失败均为基线已有文件与规则；本批文件无命中 | `evidence/scalafix-check.log` |
| `npm run check:static` | 131/135；4 项失败说明见下 | `evidence/check-static.log` |

Python 新增用例（`test_stand_wt_governance.py`）：

- `test_new_reclaims_merged_idle_before_cap_and_records_emergency`：20 棵树到 cap，21 号建树前自动回收已合入+干净+闲置的 `wt-00`（dirty `wt-01`、pinned `wt-02`、未合入 `wt-03`、未闲置 `wt-19` 不回收），`Pre-create reclaim: 1 ...`；仍不可回收时被拦 `(20/20)`；`--emergency` 记录 `emergency_by/reason/session/at/until`。
- `test_new_detached_worktree_registered_and_counted`：`new --detach` 拒绝 `--branch` 与非 `feat/base` base；成功时 registry `branch=""`、`detached=true`、`state=active`、`base_sha=feat/base`；`git symbolic-ref -q HEAD` rc=1（detached）；`status --json` 计 in_use=1 且 `worktrees` 含 `detached=true`；`reconcile --check` 不报 `wt-det`；再建 19 棵后第 21 棵被 `(20/20)` 拦截（证明 detached 占 cap）。
- `test_land_cleans_windows_junction_residue`（仅 Windows）：`mklink /J node_modules` + exclude；`land` 输出 `LANDED wt-junc` + `removed worktree and branch`；树目录消失、分支不存在、外部 `marker.txt` 完好、无人工清单。
- `test_auto_reclaim_gates_drift_reference_and_emergency_window`：5 棵树全建于 feat/base 并老化 48h；`t-drift`（registry 分支改成 `feat/other-drift-branch`）、`t-ref`（active binding）、`t-chg`（`needs_revision` change）、`t-em`（未来 `emergency_until`）均保留且分支存在，`cleanup-manual.jsonl` 仅记 `t-drift` 的 `REGISTRY_BRANCH_DRIFT`；`t-old` 被 `AUTO-RECLAIM` 删树删支。
- `test_observe_mode_records_would_do_without_mutating`：`{"observe":true}` 下 `new` 不回收 `wt-obs`（树/分支仍在、registry `state=active` 无 `removed_at/reclaimed_by`）、`land` 仍执行显式 merge 但不删树/分支且 registry 字节不变、`gc --apply` 只列 `GC observe: would_remove_worktrees=` 不动任何对象；审计含三类 `would_*`；删配置后 `STAND_WT_OBSERVE=1` 同样生效。
- `test_task_open_gate_protects_open_task_and_releases_terminal_task`：`task-9101` open ⇒ 树/分支/登记行保留且 `new` 跳过；`task-9102` completed ⇒ 不额外保护，`AUTO-RECLAIM` 正常删；`gc --apply` 对 open 任务树输出 `SKIP worktree t-open ... task-open (9101:open)` 并保留；`legacy-clean --apply` 对 task open 的遗留行 `KEEP` 不删。
- `test_task_open_gate_observe_audit_carries_protected_by`：观察模式下 `new` 输出 `OBSERVE would keep ... protected_by=task-open`，审计行 `action=would_keep_worktree_and_branch`、`reason=TASK_OPEN`、`protected_by=task-open`、detail 含 task id，且不出现该树的 `would_reclaim`。
- `test_corrupt_task_ledger_fails_closed_with_warn`：台账损坏时 `new` 与 `gc --apply` 均打 `WARN ... fail-closed`、无 `AUTO-RECLAIM`、树/分支/registry 全部保留。
- `test_missing_task_ledger_keeps_current_reclaim_behavior`：数据根下无 `tasks-v2.json` ⇒ 行为与今日一致（`AUTO-RECLAIM` 正常删树）。

`check:static` 的 4 项失败均与本次改动无关（环境/交付前预期）：

1. `js-types`：缺 `npm ci` / TypeScript 环境；
2. `tooling-lint`：缺 `node_modules` / eslint；
3. `script-tests`：585 个中 12 个嵌套 node spawn 30s `ETIMEDOUT`（stale-guards / subagent-primitive-visibility 等，与本批脚本无关）；
4. `worktree-manifest`：本次交付提交前 MANIFEST 尚未生成（交付后复跑应转绿）。

## 5. 合并队列孤儿意图只读核对（#5453 第二轮）

证据：`evidence/orphan-intents-audit.txt`（2026-12-19T04:52:43+08:00 只读审计）。

- `.stand/change-queue/intents/`：仅 1 条 `intent-chg-adc0a30b-r1-rnd1.json`，`status=reconciled`，`changeId=chg-adc0a30b`，已落地（`sourceInTarget=True`），无孤儿意图。
- `.stand/change-queue/queues/`：仅 1 条 `a31966bcf3e227609393b21f.json`（`repoId=D:/stand/stand`、`targetRef=refs/heads/feat/base`、`activeChangeId=None`、`activeRevision=None`、`leaseExpiresAtMs=None`、`pending=['chg-3caf75b0']`、`paused=None`）。
- `.stand/change-queue/changes/`：25 条，24 条终态（landed / superseded）；唯一未收口 `chg-3caf75b0`：`status=needs_revision`、`reason=GATE_FAILED`、task 4811、wt `task-4811-229dfd8e`、分支 `feat/group-settings-panel-20261218`、tip `2237dd01ea82`、未合入 feat/base、仍在 pending；detail 被截断 600 字。属已知 `GATE_FAILED` 不重试的 #5343 项（未做）。
- 12-14 两支：`fix/human-decision-card-title-and-actions-20261214@868a704733`、`fix/temp-prompt-owned-repo-ask-20261214@a3a30a1e2` 均 `NOT_MERGED feat/base` 且 `NOT_IN_BETA3`，在 change-queue 中**无任何 change/queue/intent 记录**（从未入队）——不属孤儿意图，属别批遗留分支。
- 结论：**除 `chg-3caf75b0` 外，不存在「已入队、未落地、分支未合入」的孤儿意图**。

## 6. 25 条孤儿登记行归宿与 `binding-correct` 条件（#5453 第三轮）

证据：`evidence/registry-orphans-audit.txt`（2026-12-19T04:57:53+08:00，feat/base tip `4067a23da674`；registry 305 行 / bindings 277 / task ledger 5133 条）。逐条归宿表见 `changes.md` 第 9 节：

- **自动核销 19 条**：13 条非 task-*（merged 6 + active 且分支已合入 4 + active 且任务终态 3）+ 6 条 task-*（5 条 `state=merged` + `task-5438` active 且分支不存在）。全部无 binding（另做只读核对确认 25 条均无任何 binding 记录）。
- **保留 6 条**：`beta3-release-20261204`（active、分支未合入、无任务记录）、`workspace-open-impl`（active、分支未合入）、`beta4-release-20261204`、`beta5-rebuild-20261206`、`beta5-release-20261205`、`spec-cleanup`（branch_only、分支未合入）。
- **不靠人提醒**：`GatewayMain` 启动 `deliveryQueueBoot`（`bootReconcileAll`）+ `deliveryQueueWatchdog`（`launchOnce(60.seconds)`，`GatewayMain.scala:1758-1777`）每次 `DeliveryQueueDriver.runOnce` → `reconcileBeforeQueue` → `reconcileQueuedChanges` → `reconcileRegistryRows`；释放写 `registry-reconcile-audit.jsonl`（字段 `at/kind/wt/state_before/state_after/branch/task_id/reason/actor/source`）并 `logger.info("[registry-reconcile] released ...")`；保留行在分支合入 feat/base 或任务账终态后的下一次 tick 自动核销。
- **`binding-correct --release` 现有条件**（`ChangeAcceptanceEngine.scala:697` 起）：必须有 binding（否则 `TASK_BINDING_NOT_FOUND`）；任务账存在且终态（`completed`/`closed`，否则 `TASK_NOT_TERMINAL`）；release 额外要求工作树目录不存在（否则 `RELEASE_TREE_STILL_EXISTS`）；**不要求分支消失**。
- **第 2 类（`active`、树已删、无 binding、分支保留）怎么走通**：旧路径走不通（无 binding）；现由 `reconcileRegistryRows` 在每次 tick 自动核销——条件为「分支不存在 / 分支已并入目标线 / 任务账终态」之一，核销只写 registry JSON（`released` + 审计），**分支原样保留**。有 binding、任务已终态、树已删的行仍可走 `stand change binding-correct --task <id> --release --apply`（分支保留亦可）。
- 本轮**未手改任何 registry JSON，也未动这 25 条对应的任何分支**。

## 7. 未做项（明确边界）

- #5343 四点（含 `GATE_FAILED` 的 `chg-3caf75b0` 不重试/滞留 pending、detail 截断 600 字）不在本批。
- merge-sink 保留分支策略、mode A/B 语义未改。
- 存量 265 条 task-* registry-only 行（有 binding 的）不清理；6 条保留孤儿行在本批上线前不手改；12-14 两支未入队属别批。
- 旧 delegate 树（delegate 已结束但任务账仍 open、且未走 change 入队，如 task-4721 / task-4685 类）不在本次自动链覆盖范围。
- dirty 树「归档再删」模板（#5453 round2）未接入自动回收；dirty 一律保留并进 `cleanup-manual.jsonl`。
- 无后台定时 `stand-wt.py new` 回收（仅在 `new` 入口前执行）；`status` 仍只报告不执行动作。
- 不合并 `feat/base`、不 push/tag/stash/amend、VERSION 不动、不写 `D:\stand-data`、不碰 :6138、不清理现存工作树。


## 8. 只读预演清单（第二轮补充，2026-12-19）

证据：`evidence/preflight_live.py` + `evidence/preflight-live.txt`（只读，不写树/分支/registry）。采样：首次 `2026-12-18T21:25:47+00:00`（36 树），复核 `2026-12-18T21:39:24+00:00`（37 树，期间新出现 detached `relaunch-4827-4830-baseline-20261219`）；feat/base tip `b0aa2a8bace80b263d26c557172015883977a8b8`。两次采样结论一致：

- **清单 a**：换包后第一次对账 tick 会核销 **19 条**登记行（`state=merged` 10 + `merged_pending_clean` 1 + `active` 分支已并入 4 + `active` 任务终态 3 + `active` 分支不存在 1），保留 **6 条**（`beta3-release-20261204`、`beta4-release-20261204`、`beta5-rebuild-20261206`、`beta5-release-20261205`、`spec-cleanup`、`workspace-open-impl`，均分支未并入 feat/base）。逐条 release 原因见 `changes.md` 第 9、10 节与 `preflight-live.txt` 的 `[A]` 段。
- **清单 b**：现在调用 `stand-wt.py new`，`auto_reclaim_merged` 会删的树和分支 = **无**（`preflight-live.txt` 的 `[B]` 段为 `(none)`）。
- **清单 c**：37 棵树逐棵保护闸见 `changes.md` 第 10 节表与 `preflight-live.txt` 的 `[C]` 段；无任何 `gates=NONE` 的树。点名在飞树全部不删；`media-viewer-index-20261218` 与 `pwa-home-screen-20261218` 为唯一「已并入+干净+active」树，被新增 `REGISTRY_BRANCH_DRIFT` + `EMERGENCY_WINDOW_UNTIL` 双闸保护（原仅 `not_idle`，约 8–12h 后会被误删）。
- **预演命令**：`cd D:/stand/stand && python3 -B <evidence>/preflight_live.py > <evidence>/preflight-live.txt`。

## 9. 既有异常措辞修正与别批事项

- `release/2026.12.18-beta.3` 经作者核对：tip 就是出包时 feat/base 加一个版本号提交，**没有被事后追加提交**；此前台账叙述「已含 M2/M2b/#5346」是**台账叙述写错，不是分支漂移**（`changes.md` 第 12 节已按此更正）。
- 12-14 两支（`fix/human-decision-card-title-and-actions-20261214`、`fix/temp-prompt-owned-repo-ask-20261214`）的补落已另批在做（持有 ref，出包后落地），本批不处理。
- 本批不合并 `feat/base`、不 push、不手改线上登记表/现存树/分支。
