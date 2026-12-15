# Tasks — unified-delivery-pipeline

## 设计批（本分支，2026-12-15）

- [x] 现状盘点：真在用 / 有代码没接线 / 已退役 三类逐项 `file:line`（`design.md` §1.1–1.3）
- [x] 与口径冲突清单 10 条（`design.md` §1.4）
- [x] 批次状态机 9 态 + 写入单点 + 看门狗定义（`design.md` §3，图 `figs/batch-state-machine.png`）
- [x] 四步合并与失败分支表（`design.md` §4，图 `figs/merge-four-steps.png`）
- [x] 逐名结果最小协议 / 基线刷新 / 抖动复测 / 自验回执格式（`design.md` §5）
- [x] 过期与遗留 + stand 一次性盘清方案（`design.md` §6，图 `figs/backlog-20261215.png`）
- [x] 重启可重入步骤表（`design.md` §7）
- [x] 切换与撤除、面板改动、老项目缺省（`design.md` §8）
- [x] 去过拟合清单 + 新用户零配置故事（`design.md` §9）
- [x] 成本分析（`design.md` §10）与分期路线 P1–P4（`design.md` §11）
- [x] 开放问题 8 条带推荐（`design.md` §12）与决定↔口径对照（`design.md` §13）
- [x] 规范增量 10 需求 / 21 场景（`specs/unified-delivery-pipeline/spec.md`）
- [x] `trace.json` 21 条映射（设计批不新建测试文件，实现锚指向现存文件）
- [ ] 作者裁定 8 项开放问题（`design.md` §12）——裁定后回写本稿

## P1 堵漏与清堆（独立可交付）

- [ ] 批次记录字段扩到（`delivery_state`、`lease`、`target_base_sha`、`candidate_sha`、`queued_at`）——`.stand/registry/<worktreeId>.json` 单点
- [ ] 队列驱动：接线 `acquireRound`，单写者 + 租约（默认 30 分钟）+ 过期释放
- [ ] 看门狗：已交付未合并判据（阈值 10 分钟）+ 面板顶部条 + 项目卡徽标
- [ ] 已合入自动回收（`CleanupJob` 接线）；未合入只列不删；过期只标记
- [ ] 一次性盘清只读计划（`reconcile` + `planCleanup` 上屏，不自动删）
- [ ] 测试 `DeliverQueueSpec`：「UDP-007 两个批次同目标线串行进入合并测试」「UDP-019 租约过期释放槽位且批次保留位置」；`DeliverReclaimSpec`：「UDP-014 已合入回收、未合入只列不删」；`DeliverWatchdogSpec`：「UDP-016 已交付未合并被看门狗发现并驱动或问人」；`DeliverExpirySpec`：「UDP-017 未合入过期只标记不删除」
- [ ] 既有回归：`ChangeAcceptanceEngineSpec`、`DeliveryMergeCoordinatorSpec` 全绿

## P2 机械判据

- [ ] 逐名结果解析器（JUnit XML / TAP / `@@STAND_RESULT` 逐行）；`STAND_REPORT_DIR` 注入
- [ ] 基线名单缓存接线（`BaselineCacheEntry` / `getBaselineCache`），只拦新红；删除 `baseline_red_incident` 阻断
- [ ] 抖动复测 3 轮；`fixed` / `flaky` 记账
- [ ] 引擎自跑检查命令；自动探测检查命令（package.json / Makefile / build.sbt / pytest / cargo / go）
- [ ] 配置面板：`acceptCheck` 改「检查命令（留空=自动探测）」；A→B 校验放宽；删 `gateTier`，加 `gateMode` 缺省 `no-new-red`
- [ ] 测试 `DeliverGateSpec`：「UDP-008 基线红不阻断且同 id 同签名豁免」「UDP-009 新红逐名返回且不落线」「UDP-010 抖动项复测三轮归类」；`DeliverConfigSpec`：「UDP-020 自动探测命令并拒收不符回执」
- [ ] 既有回归：`SpecRegressionGateSpec`、`DeliveryConfigStoreSpec`

## P3 批次自合并

- [ ] `deliver` 原语：`submit / wait / status / withdraw`；`wait` 语义对齐 bgwait（可见、超时、不取消、到号继续）
- [ ] 四步驱动（a→b→c→d）：试合、合并结果上测试、CAS 落线、推进作废重合重测；落线串行
- [ ] B 启用：无 git 仓自动建仓；A 问人卡（现在合并 / 先不合并 / 以后自动合）；受保护目标双模式问作者
- [ ] 自验回执校验 + 源码/测试分类器 + 源码无测试转人工
- [ ] 提示词更新：删「绿了就默认合 `feat/base`」的自由文字，改为项目集成分支 + `deliver` 原语说明
- [ ] 测试 `DeliverFourStepSpec`：「UDP-003 试合不动目标线且检查只在合并结果上跑」「UDP-004 测试期间目标线被推进则结果作废重合重测」「UDP-005 目标线被工作树检出时拒绝落线并点名持有者」；`DeliverWaitSpec`：「UDP-006 wait 返回队列位置与阻塞者，超时不取消批次」；`DeliverPipelineSpec`：「UDP-001 无策略文件项目解析为 A 且不建树」「UDP-002 B 模式对非 git 工作区建仓、建树并登记」；`DeliverReceiptSpec`：「UDP-011 源码动了测试没动转人工」「UDP-012 回执清单与 diff 不符拒收、申诉转人工」；`DeliverProtectedSpec`：「UDP-015 受保护目标在 A/B 下都问作者」；`DeliverFirstRunSpec`：「UDP-021 无策略项目首票给出可一键开启 B 的问人卡」

## P4 可重入与清尾

- [ ] 启动对账接线（`reconcilePendingIntents`）；意图落盘（`LandIntent`）贯通四步
- [ ] 批次死亡兜底：已落线补回执回收 / 未落线重排队 / 看门狗接管
- [ ] 冲突由批次解并重测；改到测试文件 → 转人工；申诉卡 `deliver contest`
- [ ] 面板：批次清单状态 / 排队位置 / 阻塞者 / 逐名结果（新红 / 豁免 / 抖动 / 修复）
- [ ] 测试 `DeliverConflictSpec`：「UDP-013 冲突自解重报与改测试文件转人工」；`DeliverRecoverySpec`：「UDP-018 落线后崩溃重启补齐回执与回收」

## 验收仪表（每期读）

- [ ] 已完成批次中「已交付未合并 > 阈值」计数 == 0（或全部在转人工/未合入清单里）
- [ ] 已合入工作树数 == 0（回收完成）
- [ ] B 模式下「只拦新红」：基线红不阻断，新红逐名可见
- [ ] 面板顶部条四数字与磁盘实读一致

## Not in this branch

product 代码改动 · 实现批 P1–P4 · 远端设备仓自动合并 · 发布/push/tag/晋升 main · `VERSION` / 分支策略文件改动
