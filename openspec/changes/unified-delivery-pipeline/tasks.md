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
- [x] 开放问题 8 条与决定↔口径对照（`design.md` §13）
- [x] 规范增量 16 需求 / 36 场景（`specs/unified-delivery-pipeline/spec.md`）
- [x] `trace.json` 36 条映射（设计批不新建测试文件，实现锚指向现存文件）
- [x] 作者裁定 2026-12-15 已回写本稿（`design.md` §12）：目标线在打开 B 时面板配置、不自动建 `dev`、受保护命中当场提示（§2/§9/§12）；落线后主检出快进策略开关默认开（§4.6/§7/§8/§13）；按项目模式注入批次须知 A/B 两套、派发时刻为准（§9/§11）；A 模式先预检（a、b 不占租约）再出问人卡、确认未变复用只做 c、d（§4.4/§2/§13）；落线后新基线继承合并结果不重跑（§5.2/§4.6/§13）；多条探测命令全跑、全部无新红才落线（§5.1/§9/§8/§13）；A 提示词不再要求自建工作树（§2/§9）；开放问题其余 6 条按推荐定稿（§12）
- [x] 作者 2026-12-16 自动合并铁律与三层测试范围已回写本稿（`design.md` §4.2.1、§12.1）：预合并到本地独立分支 → 在合并结果上测 → 有红本分支修到无新红 → 才落线，基线永不带红；L0 快静态门 / L1 受影响范围（路径→测试集映射表）/ L2 全量只在发布上线前·作者明确要求·跨域大改时跑（D17/D18，`proposal.md`、`spec.md` UDP-REQ-015/016 与 UDP-SCN-031..036、`trace.json`）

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
- [ ] 引擎自跑检查命令；自动探测检查命令（package.json / Makefile / build.sbt / pytest / cargo / go）；探测到多条时全部执行，每条各出逐名结果（id 加命令短名消歧），全部无新红才落线
- [ ] 落线后新基线继承：新目标线基线名单直接取刚在合并结果上跑出的逐名结果（三轮全败=稳定红、抖动单列），不重跑；仅工具链环境变化（`toolchainEnv` / `gateVersion`）才重算
- [ ] 配置面板：`acceptCheck` 改「检查命令（留空=自动探测）」；面板列出全部探测命令并可逐条删；A→B 校验放宽；删 `gateTier`，加 `gateMode` 缺省 `no-new-red`；加策略开关 `fastForwardPrimaryCheckout`（默认开）
- [ ] 测试 `DeliverGateSpec`：「UDP-008 基线红不阻断且同 id 同签名豁免」「UDP-009 新红逐名返回且不落线」「UDP-010 抖动项复测三轮归类」「UDP-029 落线后新基线继承合并结果且仅工具链变化重算」「UDP-030 多条探测命令全跑且全部无新红才落线」「UDP-034 合并每批跑 L0 快静态门」「UDP-035 L1 按路径映射选受影响测试集且公共模块/全局样式/共享组件保守升级」「UDP-036 L2 全量只在发布上线前/作者要求/跨域大改时跑」；`DeliverConfigSpec`：「UDP-020 自动探测命令并拒收不符回执」
- [ ] 合并时三层测试实现（作者裁定 2026-12-16，`design.md` §4.2.1）：L0 快静态门清单（格式门、门A `check-resource-field-surfaces`、死文案门 `check-dead-copy-keys`、js-types `check-js-types`、触 CSS 时的 `check-css-structure` 等）每批必跑；L1 按路径→测试集映射表（可配置）选受影响测试集并保守升级；L2 全量只在发布/打包上线前、作者明确要求、跨域大改时触发，不随每批跑
- [ ] 既有回归：`SpecRegressionGateSpec`、`DeliveryConfigStoreSpec`

## P3 批次自合并

- [ ] `deliver` 原语：`submit / wait / status / withdraw`；`wait` 语义对齐 bgwait（可见、超时、不取消、到号继续）
- [ ] 四步驱动（a→b→c→d）：试合、合并结果上测试、CAS 落线、推进作废重合重测；落线串行；落线后收尾（回收 + 主检出快进 `fastForwardPrimaryCheckout` 默认开，仅在主检出停在目标线且干净时快进，否则不碰并在面板说明原因；需要时策略里关掉）
- [ ] A 模式预检：申报后跑 a、b 预检（不占队列租约）；冲突 / 新红 / 判据不明直接交回批次不出卡；预检干净才出问人卡并摆出结果；确认时目标线未动且批次提交未变则复用 a、b 结果只做 c、d
- [ ] B 启用：无 git 仓自动建仓；打开 B 时面板配置目标线（默认当前分支、可填任意已有分支、命中受保护名单当场提示换线或解除保护、不自动新建 `dev`）；A 问人卡（现在合并 / 先不合并 / 以后自动合）；受保护目标双模式问作者
- [ ] 自动合并铁律落地（作者裁定 2026-12-16，`design.md` §4.2.1）：批次先预合并目标线到自身本地分支；在合并结果 M 上跑 L0+L1；有红交回批次在其分支修到无新红才允许 c 步落线；基线不因任何落线新增红；A 模式预检与 B 模式自动落线共用同一门禁
- [ ] 测试 `DeliverGateSpec`（铁律）：「UDP-031 预合并到批次分支并在合并结果上测（目标 ref 不动）」「UDP-032 合并结果有红交回批次分支修到无新红并重测」「UDP-033 仅无新红的合并结果可落线且基线不带红」
- [ ] 自验回执校验 + 源码/测试分类器 + 源码无测试转人工
- [ ] 提示词按项目模式注入批次须知（A / B 两套分开写，派发那一刻的快照，中途切换 A↔B 不换规则）：A 套「在派发工作区的分支上干活、不必建工作树、做完交自验回执、合并由作者在卡片上点、批次不要自己合」；B 套「引擎已建好托管工作树并告知路径与分支、走 `deliver submit` / `deliver wait`、冲突自己解再报、合入后工作树会被回收」；删「绿了就默认合 `feat/base`」的自由文字
- [ ] 测试 `DeliverFourStepSpec`：「UDP-003 试合不动目标线且检查只在合并结果上跑」「UDP-004 测试期间目标线被推进则结果作废重合重测」「UDP-005 目标线被工作树检出时拒绝落线并点名持有者」「UDP-023 落线后主检出干净且在目标线则快进到合并结果」「UDP-024 主检出脏/停别分支/开关关时不碰并面板说明原因」；`DeliverWaitSpec`：「UDP-006 wait 返回队列位置与阻塞者，超时不取消批次」；`DeliverPipelineSpec`：「UDP-001 无策略文件项目解析为 A 且不建树」「UDP-002 B 模式对非 git 工作区建仓、建树并登记」「UDP-022 打开 B 时面板配置目标线且不自动建 dev、受保护命中当场提示」「UDP-025 A 模式注入 A 须知（不必建工作树、不自合）」「UDP-026 B 模式注入 B 须知（工作树路径/分支、deliver submit/wait）且中途切换不换规则」；`DeliverReceiptSpec`：「UDP-011 源码动了测试没动转人工」「UDP-012 回执清单与 diff 不符拒收、申诉转人工」；`DeliverPrecheckSpec`：「UDP-027 A 申报后先预检且不占租约，预检失败直接交回批次不出卡」「UDP-028 预检干净才出卡摆结果，确认未变复用 a、b 只做 c、d」；`DeliverProtectedSpec`：「UDP-015 受保护目标在 A/B 下都问作者」；`DeliverFirstRunSpec`：「UDP-021 无策略项目首票给出可一键开启 B 的问人卡」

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
