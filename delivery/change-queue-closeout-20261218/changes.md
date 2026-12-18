# change-queue-closeout-20261218 — 合并队列「收口与报警」批

## What

- `ChangeAcceptanceEngine.reconcileQueuedChanges(workspace, nowMs)`：可重入、幂等、只读 git（不动 ref）的队列收口对账公开方法；M2 在启动与每次看门狗周期调用。
  - 已合入自动收口：源提交是目标线祖先，或 `git merge-tree --write-tree` 结果树等于目标线树 ⇒ 终态。同分支已有更新提交（分支 tip 是其后代或账本后继）⇒ `superseded`；最新头手工合入 ⇒ `landed`，`ChangeCloseout` 证据写明观测到的手工 merge SHA（`manualMergeSha`），`gateResult`/`receiptId` 恒为空——不伪造门检通过或 `DeliveryReceipt`。
  - 只读/无改动批：源分支相对目标线 `ahead<=0`（或绑定 base 与头提交相同）⇒ `superseded` / `NO_COMMITS_AHEAD` 可见终态，不挂排队。
  - 过期可作废：`superseded` 终态复用既有状态机；排队条目超 `BranchPolicy.queueExpiryHours`（默认 168 小时 = 7 天，与 design.md §6 及 `stand-wt.py` TTL 同口径）⇒ `superseded` / `QUEUE_EXPIRED`。租约 TTL 被对账与 `acquireRound` 真正消费：`leaseExpiresAtMs <= nowMs` ⇒ 释放 active 槽位、条目保留 pending。
  - repoId / queueKey 归一：规范 repoId = 主检出规范路径；同仓 origin URL key、反斜杠路径 key 与本地路径 key 合并到规范 key；只改 `.stand/change-queue/{queues,changes}` JSON 索引，不动 git；重复调用为 0 变更。
  - 新建账 / 入队（`ensureWorkspace` / `submitChange` / `acquireRound`）统一走规范 repoId。
- 策略文件缺失可见退默认：`DeliveryMergeCoordinator.resolvePolicy`、`DeliveryConfigStore.read`、`ChangeAcceptanceEngine.ensureWorkspace` 在找过 `.stand/branch-policy.json` 与 `.nebflow/branch-policy.json` 都缺失时打 WARN（写清两个路径）；`DeliveryConfigStore.DeliveryConfig` 增 `policyFileMissing` / `policySearchedPaths`，`GET/PUT /projects/:name/delivery-config` 带出该标记。
- 面板文案：`gitEvidenceView.js` 中 `superseded` 状态短标签改为「已取代」；`statusOf` 投影带 `closeout` 证据。

## Why

- 作者 2026-12-18 13:45 裁定：23 条陈旧排队「等机制自动收口」，自动合并机制「这次出包就带」；禁止手工改真实账本。
- 旧绑定时代 23 条 queued 变更在 origin URL key 下永久挂起，状态机有 `superseded` 枚举但无落盘路径，租约 TTL 无人消费，策略缺失静默退默认（目标线变 main、保护清空、acceptCheck=None）。

## Impact

- 不改 `<repo>/.stand/change-queue/` 下任何真实文件；上线后由 `reconcileQueuedChanges` 自动对账收口。
- 不触碰 M2 owns 的 `DelegateTerminal.scala`、`ProjectsRoutes` accept / branch-merges 路由、新驱动/看门狗文件、`GatewayMain` 启动钩子、门检执行与 mode A/B 语义。
- 新行为由 `ChangeQueueCloseoutSpec`（7 landed + 16 superseded 分类、merge-tree 相等、只读/无改动收口、过期作废与租约消费、key 归一幂等、缺策略 WARN + 标记）与 `DeliveryConfigRoutesSpec` 标记断言覆盖。
