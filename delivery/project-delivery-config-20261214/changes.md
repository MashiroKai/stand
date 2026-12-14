# changes — 交付配置面板（project-delivery-config-20261214）

## what

按作者裁定（引用卡〔引用 · 交付配置面板裁定 · 来自 作者 · 2026-12-14 14:06 · 共 15 字〕
「按样张做，去掉小字说明（推荐）」）重做项目面板交付区：

1. **面板保留**：项目 chips、两数字（本地分支 / 工作树，Git 实读）、模式开关
   （A·手动开发 / B·Auto FIFO Merge）、随所选模式的一句话说明（一句为限）、
   四项配置（基线 developmentLine / 目标 integrationLine / 保护目标（只读）/
   门禁 acceptCheck——单行命令字符串，留空 = 未配置）、保存按钮。
2. **删掉**：数字下方「口径…」灰字、「v1 保存即版本号+1…」灰字、「生效结果…」整条
   （生效判定退到后端 PUT 校验内部，不再外显）。
3. **切换被拒框**：只留 ✕ 图标 +「切换被拒绝：A → B」（模式切换时；非模式保存失败 =
   「保存被拒绝」）+ 一句人话原因 + 一句结果（「配置没改，还是 X」）。
   **不出现 HTTP 码、error code、文件名**。
4. **范围①**：changeQueuePanel 模块全删（队列 / 筛选 / stepper / policy 条 / cleanup
   预演族）；`gitVizView.js` 收敛为 `gitEvidenceView.js` 的薄转发层（旧导出名保留，
   唯一调用方 projectTab 卡头钮不动）；`renderCandidateEvidenceCards` 及共用助手
   **逐字搬移**到 gitEvidenceView.js（遗留批准按钮原样留下批）。
5. **新增**：`DeliveryConfigStore`（branch-policy.json 读 / 写单点：宽容读、
   expectedVersion CAS 写、A→B 门禁校验（目标线 / 基线 / 门禁三句人话）、原子落盘、
   未知字段保全）、`DeliveryNotify`（保存成功 → 责任 Bot 通知；0 命中升级 Nebula
   根会话；摘要去重 + 在飞单飞）、REST `GET/PUT /projects/<name>/delivery-config`。

## why

- 作者裁定样张：交付区从「队列视图」改为「配置面板」——项目级交付模式（A/B）与
  门禁要在面板里可读可写；队列 / 预演 UI 随 B 模式执行器批次另议，本批不并入。
- 同一份策略文件、同一套字段：面板（REST）与派发座位解析（P0 分支
  `fix/dispatch-default-mode-a-20261214` 的 `mode:"A"|"B"` 缺省 A）读写同一份
  `branch-policy.json`，冲突即停（CAS 版本对账），杜绝两套真源。
- 通知腿：保存是人驱动低频动作，作者不在面板前时配置变更必须可回执——责任 Bot
  （`BotStore.botsForProject`，M:N 绑定）经 `HandoffToBotPort` 呈卡确认，0 命中
  升级 Nebula 根会话，全败显式落日志（绝不静默丢）。

## impact

- **前端模块图**：`changeQueuePanel.js/.css` 退役删除；`projectTab.js` 挂载点
  （ensureScroll）与名单同步点（applyProjectsList）改指 `deliveryConfigPanel.js`；
  `nodeData.js` 新增 `deliveryConfig` 契约 + `fetchDeliveryConfig/putDeliveryConfig`，
  删 `fetchProjectCleanupPlan`（cleanup REST 后端面本批不动，前端消费面随模块退役）。
- **后端**：`DeliveryMergeCoordinator.BranchPolicy` 加 `mode` 字段（normalizeMode 与
  P0 逐字对齐，坏值一律 A 不拒整份）；新增两文件（Store/Notify）+ 一条只读/写路由。
- **CSS**：`deliveryConfigPanel.css` 收编 tokens 与 cq 通用族（逐字保留），删
  policy/stepper/queue/filters/cleanup 族，新增 dcp- 配置卡 / 拒绝框 / `.cq-git-host`
  与 `data-cq-tab="git"` 面板互斥规则。
- **门禁脚本同步**：`scripts/check-segmented-switch-bar.mjs` 已迁移模块清单换血——
  `changeQueuePanel.js` 条目替换为继任 `deliveryConfigPanel.js`（同一组必需符号
  `bindUiSegmentedBar / ui-seg-bar / ui-seg-tab`，本批面板项目 pills 与 A/B 模式条
  均为标准组件接入）；已退役平行样式守卫条目保持原样（文件缺失即跳过）。
- **不并入**：③ B 模式落地执行器接线（另批）；遗留批准按钮留下批；②④⑤⑥ 的选择
  见交回单（mode 字段口径 / Bot 回报复用 REST PUT / 护栏=摘要去重+在飞单飞 /
  生效结果行删除）。
