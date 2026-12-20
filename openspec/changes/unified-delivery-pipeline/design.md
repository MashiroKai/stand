# Design — unified-delivery-pipeline（通用交付与合并流水线）

> 结论先行。引用一律 `file:line`（基线 `feat/base` tip 6c0927904，2026-12-15 实读）。
> 设计决定旁的「口径 #n」对应作者 2026-12-15 十一条口径；「四步 a-d」对应合并与测试的固定顺序。
> 2026-12-16 作者补充**自动合并铁律与三层测试范围**（§4.2.1）：预合并到本地独立分支 → 在合并结果上测 → 有红本分支修到无新红 → 才落线；基线永不带红；合并时跑 L0 快静态门 + L1 受影响范围测试，L2 全量只在发布上线前、作者明确要求或跨域大改时跑。

## 0. 结论速览

**一句话**：批次自己走完「申报 → 显式排队 → 四步合并（试合 / 在合并结果上由引擎测试 / 条件落线 / 被推进就作废重测）→ 合入即回收」，默认 A 模式每批问作者，B 模式在项目里一键打开后自动合；判据只拦「对基线的新红」，基线本身有红也能开自动合。（口径 #1–#11；四步 a-d）

| # | 决定 | 口径 |
|---|---|---|
| D1 | 默认 A；B 在项目策略里显式打开；A 不建仓不建树，B 建仓 / 建树 / 登记 / 排队 / 合并 / 回收 | #1 #2 |
| D2 | 批次自己合并：一个 `deliver` 原语（submit / wait / status），无验收员、无专用合并会话 | #3 #6 |
| D3 | 四步固定 a→b→c→d；测试只在合并结果上做；落线串行；目标线被推进则结果作废重合重测 | #3 #5；四步 |
| D4 | 等待显式（参照 bgwait）：看得到位置、阻塞者、超时；到期只返回「仍在等」，不取消批次 | #4 |
| D5 | 引擎自己跑检查命令；逐名结果对照基线，同 id 同签名才豁免；抖动项复测 3 轮 | #6 #9 |
| D6 | 行为变了而 spec/测试没动 → 转人工；批次自验回执 + 引擎看改动文件兜底 | #7 #10 |
| D7 | 冲突由批次解并重测；改到测试文件或解不动 → 转人工；已合入自动回收，未合入只列不删 | #11 |
| D8 | 受保护目标两种模式都不自动合 | #8 |
| D9 | 「已交付未合并」看门狗常驻项目页；过期只标记 | 新（堵 #1795 / #1538 / #1623） |
| D10 | 合并中间可重入：意图落盘 + 启动对账 + 租约过期 | 新（接重启不等任务） |
| D11 | 去过拟合：分支名、检查命令、测试目录、spec 注册表、repo 标识全部由策略或探测提供 | 新 |
| D12 | 落线后自动快进主检出：仅当主检出停在目标线且干净；策略开关默认开（可关），不动时面板说明原因 | 作者裁定 2 |
| D13 | 按项目模式注入批次须知（A / B 两套分开写）；模式以派发那一刻为准，中途切换不换规则 | 作者裁定 3 |
| D14 | A 模式先试合、先在合并结果上测试（预检，不占队列租约）再出问人卡；预检干净才出卡，确认时未变则复用结果只做 c、d | 修订 4 |
| D15 | 自动探测到多条检查命令时全部执行，每条各出逐名结果，全部无新红才落线；面板可删 | 修订 6 |
| D16 | 落线后的新基线直接取合并结果上刚跑出的逐名结果（三轮全败=稳定红、抖动单列），仅工具链环境变化才重算 | 修订 5 |
| D17 | 自动合并铁律：预合并到本地独立分支 → 在合并结果上测 → 有红本分支修到无新红 → 才落线；**基线永不带红** | 作者裁定 2026-12-16（§4.2.1） |
| D18 | 合并时测试三层：L0 快静态门（每批秒级）、L1 受影响范围测试（路径→测试集映射表，保守升级）、L2 全量只在发布上线前/作者明确要求/跨域大改时跑 | 作者修正 2026-12-16 10:28（§4.2.1） |

![批次交付状态机](figs/batch-state-machine.png)

## 1. 现状盘点

### 1.1 真在用（有生产调用点）

| 组件 | 位置 | 事实 |
|---|---|---|
| 派发座位解析 | `ChangeAcceptanceEngine.scala:51-65`（`DispatchSeat` 注释）、`:224-249`（`loadSeatPolicy`）、`:260-389`（`ensureWorkspace`） | 无策略文件 → A；显式 `mode=B` 才建树；B 从 `developmentLine` tip 起树（`:286-289`）、`delegate/<id>` 分支（`:328`）、写 `.stand/registry/<wt>.json`（`:358-376`） |
| 座位调用点 | `DelegateTool.scala:807-830`、`:1218-1273` | 仅本机项目派发解析策略；非 git 工作区直接给 A（`:1237-1246`）；B 不建仓，只在已有仓里建树 |
| 完成自动入队 | `DelegateTerminal.scala:254-260`、`ChangeAcceptanceEngine.scala:1296-1349` | 仅 `completed` 事件入队；写 `ChangeRequest`（`:420-500`），不动任何 ref |
| 手工合并路由 | `ProjectsRoutes.scala:350-503` | 读 `.stand/registry/<wt>.json`（`:369-378`），受保护/移动端/请求审批走权限卡（`:396-473`），否则确认后直接 `DeliveryMergeCoordinator.accept`（`:474-499`） |
| 合并器 | `DeliveryMergeCoordinator.scala:203-412` | 占用检查（`:223-230`）、临时树试合（`:258-289`）、spec 削弱检查（`:291-300`）、单命令门禁（`:302-303`）、失败才跑基线并遇到基线红就整体拦下（`:308-338`）、`update-ref`（`:348-350`）、CleanupJob（`:354-370`）、回执与台账（`:372-412`） |
| 变更队列 API / 面板 | `ProjectsRoutes.scala:595-717`、`gitEvidenceView.js:366,390` | `POST/GET /projects/:name/changes`、approve/cancel；面板渲染 `statusOf` 投影（`ChangeAcceptanceEngine.scala:579-631`） |
| 交付配置面板 | `ProjectsRoutes.scala:805-902`、`DeliveryConfigStore.scala:68-160`、`deliveryConfigPanel.js:12-15,151-306` | 读/写 `.nebflow/branch-policy.json`（CAS）；服务端读主检出（`DeliveryConfigStore.scala:45-59`）；A→B 强制要求目标线/基线/门禁齐备（`:92-98`） |
| 台账交付字段 | `TaskLedgerStore.scala:227-263`、`TaskLedgerHistory.scala:55-78` | 事件带 `gateTier` / `gateResult` / `targetBaseSha` / `mergeSha` / `conflictFiles` |
| 等待原语参照 | `BashTool.scala:68,97-132,738-830` | 可见 jobId、有界等待（显式超时钳到最小 60s）、到期返回运行态 + 健康 + 输出尾巴、提示不要循环等 |
| 工作树/合并提示词 | `PromptCatalog.scala:66,135,155,224`；`AGENTS.md:5-14` | 让 delegate 自行建树、绿了就合本地基线（写死 `feat/base`） |
| 重启设计稿 | `openspec/changes/graceful-restart-resume/design.md`（随 c88b81518 已入 feat/base） | 在飞实现在 `feat/base` 上零命中（无 `GracefulRestart.scala`）：设计已定，实现批未落 |

### 1.2 有代码没接线（生产无调用点）

| 代码 | 位置 | 现状 |
|---|---|---|
| 队列租约 | `ChangeAcceptanceEngine.scala:636-673`（`acquireRound`） | 仅测试调用 |
| 落线候选 | `ChangeAcceptanceEngine.scala:866-1095`（`landCandidate`） | 仅测试调用（`validateSpecRefs` 只在其中 `:973` 被调用） |
| 启动对账 | `ChangeAcceptanceEngine.scala:1100-1164`（`reconcilePendingIntents`） | 无调用点（没有 boot 钩子） |
| 逐名判据 | `ChangeAcceptanceEngine.scala:678-814`（`evaluateConstraints` 的 no-new-red 分支 `:791-814`） | 仅测试调用；生产路径只走 `DeliveryMergeCoordinator` 的整命令门禁 |
| 清理计划 | `ChangeAcceptanceEngine.scala:1169-1221`（`planCleanup`） | 只挂 `GET /projects/:name/cleanup-plan`（`ProjectsRoutes.scala:782-794`），前端无调用者 |
| `executeCleanup` | `ChangeAcceptanceEngine.scala:1227-1290` | 只被 `DeliveryMergeCoordinator.scala:370` 调 |
| `POST /projects/:name/changes` | `ProjectsRoutes.scala:595-652` | 前端不调；CLI 直接调 `submitChange`（`ChangeCommand.scala:143`） |
| 分支合并前端助手 | `nodeData.js:471-487`（`fetchBranchMergeStatus` / `requestBranchMerge`） | 无调用者 |
| 完成自动入队旧入口 | `DeliveryMergeCoordinator.scala:414-424`（`tryAutoAcceptOnDelegateCompleted`） | 无调用者（终态钩子直接调 `submitOnDelegateCompleted`） |
| 队列租约/暂停字段 | `ChangeQueueModels.scala:274-285`（`TargetQueue.leaseExpiresAtMs` / `pausedReason` 等） | 无消费路径：队列实际从未被消费 |
| `gateTier` 字段 | `DeliveryMergeCoordinator.scala:29,53`、`DeliveryConfigStore.scala:30,85,144` | 只解码、写回执/台账/面板（`:383` 等），**没有任何分支读它** |
| 健康/孤儿工具 | `scripts/stand-wt.py`（`reconcile` / `orphan` / `gc` / `clean`，`:492,659`) | 独立脚本，引擎内无挂点 |

### 1.3 已退役

| 东西 | 位置 | 事实 |
|---|---|---|
| 独立自动落地路径 | `DeliveryMergeCoordinator.scala:414-424` | 注释明文「Retired as an independent landing path」 |
| managed-workspace 清理/合并 | `ProjectsRoutes.scala:47` | 注释明文「retired: no cleanup, no merge」 |
| `default` / `kernel` 旧 agent 名 | `BuiltinAgents.scala:79-86` | 读侧兜底，与交付无关，登记备查 |

### 1.4 与口径冲突（设计必须改掉的）

| # | 位置 | 现状 | 冲突 |
|---|---|---|---|
| C1 | `DeliveryMergeCoordinator.scala:321-330` | 基线跑出红就返回 `baseline_red_incident` 并阻断合并 | 口径 #6：只拦新红；2026-12-16 铁律进一步收紧：任何落线不得给基线新增红、基线永不带红（§4.2.1） |
| C2 | `DeliveryMergeCoordinator.scala:253-256`、`DeliveryConfigStore.scala:92-98` | 门禁缺失或只有 manifest 检查就拒绝；切 B 必须手填 `acceptCheck` | 口径 #2 + 新用户零配置：不能要求手写检查命令 |
| C3 | `DeliveryMergeCoordinator.scala:130-138,302-338` | 只跑一条命令、按文本猜失败行，没有逐名 id / 签名 | 口径 #6：无法「对基线只拦新红」 |
| C4 | `DeliveryMergeCoordinator.scala:308-338` | 不做抖动复测，候选失败才跑基线且基线红直接升级事故 | 口径 #6 |
| C5 | `PromptCatalog.scala:66,135,155` | 提示词让批次「绿了就默认合 `feat/base`」 | 口径 #1（A 模式合并前每次问作者）+ 过拟合（写死分支名） |
| C6 | `DelegateTool.scala:1237-1246` | 非 git 工作区直接 A，B 不建仓 | 口径 #2：B 模式下「没有 git 仓就建」 |
| C7 | `DelegateTerminal.scala:254-260` + 无消费者队列 | 完成只入队，永远没人合、没人收 | 口径 #2 #3 #11；事故 #1795 / #1538 |
| C8 | `ChangeAcceptanceEngine.scala:295-298` vs `:1324` | `repoId` 有时取 origin URL、有时取路径 ⇒ 队列 key 分裂（实读 23 条 queued 卡在 `https://github.com/MashiroKai/stand.git` 下） | 事故 #1623 同型（队列积压无人收口） |
| C9 | `ProjectsRoutes.scala:569`（`canMerge`）/`575`（`status`） | 合并可用性看 registry 的 `state` 字符串（含 `ready_to_merge` 等没人写的值） | 口径 #2 / #3：可用性应由队列与状态机决定 |
| C10 | `PromptCatalog.scala:155` | 「不要移除自己以外的 worktree」等自由文字，无机械兜底 | 口径 #11：已合入自动收、未合入只列，要有机械执行者 |

## 2. 模式与座位

![两种模式的职责与回收边界](figs/mode-and-reclaim.png)

**A = 默认**（口径 #1）。无策略文件 ⇒ A；策略文件坏 JSON ⇒ 响亮报错（沿用 `ChangeAcceptanceEngine.scala:227-231` 的失败口径，不静默降级）。
- 引擎不建仓、不建工作树；批次在派发工作区干活。
- 批次在派发工作区的分支上提交即可；提示词 A 套**不再要求批次自建工作树**（§9）。要引擎代为合并时，它在自验回执里申报分支、提交与工作树路径（若自建则一并申报，§5.4）。
- 申报后引擎先做预检（a、b 两步，不占队列租约）；预检失败直接交回批次，干净才出问人卡（§4.4）。
- 合并前每次问作者（问人卡，§4.4）。
- 回收：**已合入** 且干净、未固定、未检出 → 引擎自动收树删分支；**未合入** → 只列不删（口径 #11）。

**B = 项目里显式打开**（口径 #2）。入口两处：交付配置面板的模式开关（`deliveryConfigPanel.js:266-286`），或 A 模式问人卡上的「以后自动合」（一键写策略）。
- **目标线在打开时就地配置**（作者裁定 2026-12-15）：在项目面板当场选目标线，默认当前分支，可填任意**已有分支**（例如 stand 的 `feat/base`）；若所选目标线命中受保护名单，面板当场提示换线或解除保护。**不自动新建 `dev`** 之类的分支。
B 下引擎负责：
1. **建仓**：派发工作区不是 git 仓 → `git init`，把工作区现有文件做一次初始提交，默认分支按 `git config init.defaultBranch`（缺省 `main`）。（改掉 C6）
2. **建工作树**：从 `developmentLine` tip 建 `.stand/worktrees/<batchId>` 与批次分支（`delegate/<id>` 只是旧命名，通用默认 `batch/<taskId>`）。
3. **登记**：`.stand/registry/<worktreeId>.json`（沿用字段，补状态机字段，§3）。
4. **排队**：目标线一个 FIFO 槽（§4.3）。
5. **合并**：四步（§4.2）。
6. **回收**：`CleanupJob`（`ChangeAcceptanceEngine.scala:1227-1290` 复用）。
7. **收尾**：落线后按策略快进主检出（§4.6）。

**受保护目标**（口径 #8）：`protectedTargets` 命中即永远不自动合；A 走问人卡，B 也走问人卡（卡片明示「受保护目标」）。通用缺省 `protectedTargets = ["main", "release*"]`，面板可改（当前只读 chips，改为可编）。打开 B 时所选目标线命中保护名单时，面板当场提示换线或解除保护（不自动改名单、不自动建分支）。

## 3. 状态机与看门狗

一个批次一份记录：沿用 `.stand/registry/<worktreeId>.json` 作为**批次记录单点**（A 模式批次被代合时也补写一份），不新开第四种存储。回执追加 `.stand/change-queue/receipts.jsonl`；台账事件走 `TaskLedgerStore.recordDeliveryAcceptedSync`（`TaskLedgerStore.scala:227-263`）。

| 状态 | 谁写 | 写到哪 | 进入条件 |
|---|---|---|---|
| 1 建座 / 执行中 | `DelegateTool`（B）或批次自己（A，仅在回执里申报） | registry（B） | 派发 / 批次开工 |
| 2 已申报 | 批次调 `deliver submit` → 引擎校验后写 | registry + `.stand/change-queue/changes/<id>.json` + receipts 草稿 | 自验回执通过机械校验（§5.4） |
| 3 等待队列 | 引擎队列驱动（单写者） | `queues/<key>.json` + registry 镜像 `delivery_state=queued` | 拿到排队号 |
| 4 合并测试 | 引擎合并驱动 | registry（`lease`、`target_base_sha`、`candidate_sha`） | 轮到队首且拿到目标线单写锁 |
| 5 已落线 | 引擎（`update-ref` 成功） | registry（`merge_commit`）+ receipts + 台账 | c 步通过；收尾（回收 + 主检出快进）见 §4.6 |
| 6 已回收 | CleanupJob | `cleanup/<job>.json` + registry `state=reclaimed` | 撤树 + 删分支成功 |
| 转人工 | 引擎或作者裁定 | registry `delivery_state=needs_author` + 台账 | 受保护目标 / 行为变了测试没动 / 冲突改到测试文件 / 判据无法求值 / 作者拒绝自动合 |
| 未合入（保留） | 批次 withdraw / 测试不过 / 放弃 | registry `delivery_state=unmerged` | 只列不删 |
| 作废 | 引擎对账 | registry `delivery_state=superseded` | 来源提交已被新提交取代 |

写入单点：状态迁移只由引擎单写者（目标线级 OS 锁 `ChangeQueueStore.withTargetWriterLock`，`ChangeQueueStore.scala:163-186`）写；批次只写「申报」和「撤回」两个动作，其余由引擎推导。

落线后的收尾（回收工作树/分支 + 按策略快进主检出）见 §4.6；A 模式预检与问人卡新增「预检中」不计入队列态（不占租约），预检终态直接回批次或进问人卡。

**看门狗「已交付未合并」**（堵 #1795 漏合并）：
- 判据：批次结束（delegate 终态或申报）且分支领先目标线 > 0 且无 `merge_commit` 且非 `needs_author`/`unmerged`/`superseded`，持续 > 10 分钟（默认，可配）⇒ 计一条「已交付未合并」。
- 常驻位置：项目页交付面板顶部条（`待合并 N · 排队中 N · 转人工 N · 过期工作树 N`，`projectTab.js:77-98` 的 `.cq-top-host` 单点内，与配置面板同屏）；项目卡片标题旁给数字徽标。
- 驱动：每次扫到（启动 + 每 60 秒）——B 模式直接驱动队列合并；A 模式发一次问人卡（同批次 24 小时内不重复问）。
- 事故映射：#1795（检查漏合并）→ 看门狗 + 队列消费者；#1538（一次清理 281 个工作树）→ 已合入即回收 + 过期只标记；#1623（合并队列积压、责任会话随重启消失）→ 队列条目属于批次记录而非某个会话，租约到期自动释放、启动对账重排（§7）。

## 4. 合并原语（批次自己合）

![四步固定顺序与失败分支](figs/merge-four-steps.png)

### 4.1 入口

一个批次面向引擎的动作面（工具面或 CLI 同一实现，建议 `stand deliver`，与 `stand change` 同级）：
- `deliver submit --branch B --sha S [--worktree P] --receipt <json>`：申报并排队（幂等键 = batchId+branch+S）。
- `deliver wait --batch <id> [--timeout ms]`：显式等待（§4.5）。
- `deliver status --batch <id>`：只读投影。
- `deliver withdraw --batch <id>`：撤回到「未合入（只列不删）」。
- `deliver contest --batch <id> --reason ...`：对机械判定申诉，转人工卡。

没有专门的合并会话，也没有验收员：合并由引擎驱动（四步），但**发起、解冲突、重报、回收后的去向都归批次自己**（口径 #3）。

### 4.2 四步（写死顺序，口径 #3 #5；四步 a-d）

| 步 | 做什么 | 失败去向 |
|---|---|---|
| a 试合 | 取目标线当前提交 B，在临时 detached 工作树把批次分支 S `merge --no-ff` 得合并结果 M；目标线**不动**（复用 `DeliveryMergeCoordinator.scala:258-289` 形态） | 冲突 → `conflict`：批次在自己的分支里把目标线合进来、解完提交新 S 再 submit；若冲突解决触及测试文件或解不动 → `needs_author`（口径 #11） |
| b 在 M 上测试 | **引擎自己跑**检查命令（口径 #9）：按 §4.2.1 三层跑 L0 快静态门 + L1 受影响范围测试，只拦新红（§5）；spec 削弱检查沿用 `SpecRegressionGate.detectGitSpecWeakeningRange`（`SpecRegressionGate.scala:172-235`）；L2 全量只在发布上线前/作者要求/跨域大改时跑 | 新红 → 不落线，把逐名结果交回批次去改；判据无法机械求值（输不出逐名结果且退出码非 0）→ `needs_author`；行为变了测试没动 → `needs_author`（B）/问作者（A）（口径 #7 #10） |
| c 落线 | 通过才 `update-ref refs/heads/<target> M B`（CAS，单写锁内） | 目标线被占（`DeliveryMergeCoordinator.targetLineOccupied:88-105` / `checkTargetOccupancy:820-838`）→ 拒绝并点名持有者，留在队列原位；CAS 失败 → 转 d |
| d 复核 | 落线前后各读一次目标线 tip；b 期间 B 被推进 → 本次结果作废 | 回到 a，队列原位保留，重合重测（口径 #5） |

落线串行：同一目标线任意时刻只有一个批次处于「合并测试」（总队列槽，不是并行测试）。批次只跑过一次的单独结果不算数（口径 #5）。

### 4.2.1 自动合并铁律与三层测试（作者裁定 2026-12-16）

作者原话（2026-12-16，网页控制台）：「另外，我强调一下自动合并的流程，这是我们应该用的逻辑：1. 预合并：先把基线上的分支拉到本地独立的分支（即正在开发的分支）上进行预合并。2. 本地测试与修复：合并完成后，进行全量测试检查。如果有红（报错），就在自己本地分支处理完并再次测试，直到确定没有红为止。3. 推送基线：只有在本地检查完所有测试、确保没有新红之后，才往基线上面推。这样能保证基线上面拿到的一定是没有问题的、没有红的代码，基线上是一定不能出现任何红的。所以，测试一定是在合并时进行，不然没有意义，因为合并很可能会带来很多问题。」

同日 10:28 作者修正测试范围（覆盖「合并时全量」）：「合并的时候做全量测试，我感觉有点太慢了。我觉得可能只在发布的时候，或者在我要求的时候才做全量测试会比较好。那么在合并的时候，有没有什么比较快的方法？我觉得可能只对受影响的部分做测试就行。」

**合并流程（五条，按序）**

1. **预合并到本地独立分支**：先把目标线当前提交拉到批次自己的本地独立分支（B 模式的托管工作树分支 / A 模式的批次分支）上做预合并，得到合并结果 M；绝不直接往目标线合。
2. **在合并结果上测**：测试只在合并结果 M 上做，不在未合并的分支 tip 上做——合并本身可能引入符号/路由/令牌撞车、单源重复、默认值冲突等问题。
3. **有红本分支修到无新红**：M 上出现红就在本批次分支修完、重新预合并并复测，直到确认没有任何新红。
4. **全绿才落线**：只有本地检查全过、无新红，才允许 c 步把 M 落到目标线。
5. **基线永不带红（铁律）**：目标线（基线）上不能出现任何红；任何合并不把红带上基线。

**双模式机制中的落点**：a 步试合（临时树得到 M）+ b 步在 M 上跑检查 = 预合并与在合并结果上测；b 步报新红时按 §4.2 失败去向把逐名结果交回批次，批次在自身分支修完提交新 S 重报，直到无新红才进 c 步；A 模式预检（§4.4）同样在 M 上跑同一套门禁（不占租约），B 模式自动落线同门禁。

**测试范围三层（合并时无新红靠 L0+L1，全量留给发布门）**

| 层 | 时点 | 跑什么 |
|---|---|---|
| **L0 — 快速静态门** | 每批合并时必跑（秒级） | 格式门（仓库格式检查，如 `scalafmt` / `make fmt-check`）、门A（`check-resource-field-surfaces`）、死文案门（`check-dead-copy-keys`）、js-types 类型检查（`check-js-types`）、CSS 结构门（`check-css-structure`，触 CSS 时）、以及改动触到的其他快速门 |
| **L1 — 受影响范围测试** | 每批合并时必跑 | 按改动文件 glob → 受影响测试集映射表（下表）选测：源码改动 → 编译 + 受影响测试套件；web/js 改动 → 对应 UI/e2e spec + 前端单测；check 脚本改动 → 对应 gate 测试 + 该脚本本身 |
| **L2 — 全量测试** | 仅 ①发布/打包上线前、②作者明确要求、③跨域大改（合并了多批或触及公共核心）时 | 仓库全量测试套件（如 `sbt test`）+ 发布流程要求的浏览器腿 |

一句话规则：**合并时保证「无新红」靠 L0 + L1；全量测试留给发布门。**

**路径 → 测试集映射表模板（L1）**

| 改动路径 glob | 受影响测试集（L1） |
|---|---|
| 源码目录（如 `src/**`、`lib/**`、`app/**`） | 编译通过 + 受影响包/模块的单元与集成测试套件 |
| 前端脚本（如 `web/js/**`、`src/**/*.{js,ts}`） | 改动面对应的 UI/e2e spec + 对应前端单测 + 前端静态门 |
| 样式文件（如 `**/*.css`、`**/*.scss`） | CSS 结构门 + 受影响的视觉/e2e spec + 前端静态门 |
| 检查脚本（如 `scripts/check-*`） | 对应 gate 测试文件 + 运行该 gate 脚本本身 |
| 检查注册表/共享脚本库（如 `scripts/run-checks.*`、`scripts/lib/**`） | 所有受影响腿的脚本测试与 gate；范围大则升级 L2 |
| 插件/包源（如 `plugins/**`、`src/main/resources/seed/plugins/**`） | 受影响包/插件的 validator 与 rulebook 测试 |
| 规格与文档（如 `openspec/**`、`docs/**`） | SDD/openspec 文档校验 |
| 公共模块、全局样式、共享组件 | **保守升级**：扩到全部依赖 spec；跨域改动升级到 L2 |

**与既有「只拦新红」口径的关系**：§5 的逐名基线对照继续作为机械判据（同 id 同签名才豁免），但 2026-12-16 铁律收紧基线口径——**基线永不带红**：任何落线的合并结果不得新增红（L0+L1 无新红才 c 步）；基线既有的历史红只是必须清偿的债务（发布前 L2 全绿），不是长期带红的许可，取代 §5.2 / C1 中「基线本身有红也能长期自动合」的表述。L2 全量只在发布上线前、作者明确要求或跨域大改时跑（§4.2.1 三层），不随每批合并跑。

### 4.3 排队是显式的

- 每目标线一个 FIFO；条目字段：`batchId`、`position`、`ahead`、`blocker`（当前持有批次 + 所处步 + 已耗时）、`leaseExpiresAt`、`enqueuedAt`。
- 队列状态写入 `queues/<key>.json`（`ChangeQueueModels.TargetQueue` 扩字段），投影到面板与 `deliver wait`。
- 租约默认 30 分钟（可配）；持有者死掉或租约到期 → 释放槽位，条目保留原位排队（不丢）。
- 落线锁持有期间不做网络或长等待。

### 4.4 A 模式问人卡（先预检、再出卡）

申报后引擎先跑 **a、b 两步做预检**，**不占队列租约**（不阻塞其他人的合并）：预检在合并结果 M 上只跑 L0 + L1（§4.2.1），不跑 L2 全量；有红按 §4.2 失败去向直接交回批次修到无新红。
- 预检出现冲突 / 新红 / 判据不可求值 → **直接交回批次，不问作者**；批次改完重报再预检。
- 行为变了而 spec/测试没动 → 仍走问人卡（带分类证据，口径 #7 #10）。
- 预检干净 → 才出问人卡，卡上摆出预检结果：`批次分支 → 目标线`；领先提交数 / 改动文件按顶层目录计数；检查命令（全部探测到的命令）与逐名摘要（新红 0 / 豁免 N / 抖动 M / 修复 F）；无冲突。

选项：**现在合并**（默认按钮）/ **先不合并** / **以后自动合（对该项目开启 B）**。受保护目标卡上没有第三项。同一批次拒绝后不再自动弹（看门狗 24h 节流）。
点「现在合并」时：若目标线 tip 未动且批次提交 sha 未变，**复用预检的 a、b 结果，只做 c、d**；目标线已动或提交已变则重新预检（回到 a）。
A 模式卡片复用现有权限卡通道（`ProjectsRoutes.scala:427-447` 的 `InteractionKind.Permission`）。

### 4.5 批次如何显式等待（参照 bgwait）

`deliver wait` 语义对齐 `BashTool.scala:738-830`：
- **可见**：返回批次 id、队列位置、前面几个、阻塞者（谁在测什么、已多久）、是否落线中。
- **有超时**：默认 5 分钟；超时只返回 `still_waiting` + 上述状态 + 一条提示（结束本轮等通知，不要循环等），**不取消批次**、不丢队列位置。
- **到号继续**：终态（`landed` / `needs_author` / `conflict` / `rejected` / `failed`）立即返回；批次在等待期间结束回合，终态由引擎通知唤醒（与 bg 任务完成通知同一条投递路）。
- 失败分支去向汇总：

| 分支 | 批次看到 | 去向 |
|---|---|---|
| 冲突 | `conflict` + 冲突文件清单（`SpecConflictMapper` 已有结构） | 批次解 → 重报；改到测试文件/解不动 → 转人工 |
| 目标线被占 | `blocked_target_occupied` + 持有工作树路径 | 等占用解除或转人工 |
| 目标线中途推进 | `target_moved_requeued` | 自动回 a 重测（仍在原位） |
| 测试不过（新红） | `new_red` + 逐名新红 + 豁免的旧红 | 批次改后重报 |
| 等待超时 | `still_waiting` + 状态 | 批次决定继续等 / 收工交回 |
| 批次中途死掉 | —— | 启动对账兜底（§7）：已落线补齐回执回收，未落线重排队或交看门狗 |

### 4.6 落线后的收尾与回收

落线（c 步成功）之后按固定顺序收尾，任何一步失败都不回滚已落线的 ref（只记账 + 面板说明）：
1. **回执与台账**：追加 `receipts.jsonl`、写 registry `merge_commit`、台账 `recordDeliveryAcceptedSync`（幂等）。
2. **回收**：`CleanupJob` 删工作树 + 删分支（仅已合入且干净未固定；§6）。
3. **主检出快进**（作者裁定 2026-12-15；策略开关 `fastForwardPrimaryCheckout`，默认开）：
   - 仅当**主检出正停在目标线上**且**没有未提交改动**（`git status --porcelain` 为空）时，把主检出**快进**到合并结果（`merge --ff-only <mergeSha>`，或等价安全快进）。
   - 主检出有未提交改动、或停在别的分支、或策略关了开关 → **不碰主检出**，并在交付面板写明原因（「主检出有未提交改动」/「主检出停在 `<branch>`」/「策略已关闭主检出快进」）。
   - stand 这类不想被主检出动到的项目，在 `.nebflow/branch-policy.json` 里把 `fastForwardPrimaryCheckout` 设为 `false`。
   - 快进失败（例如主检出被别的操作占用）只记原因与台账，不阻断落线、不重试无限次。
4. **新基线落盘**：把刚在合并结果 M 上跑出的逐名结果直接存为新目标线的基线名单（不重跑，§5.2）。

## 5. 判据的机械部分

### 5.1 逐名结果最小协议

引擎执行检查命令时注入环境变量 `STAND_REPORT_DIR=<临时目录>`；优先读结构化产物，按下列顺序识别，取第一个非空的：

1. **JUnit XML**：`$STAND_REPORT_DIR/*.xml`（或 `test-reports/` 下同批产物）。`testcase` 的 `classname + "#" + name` = 测试 id；`<failure>`/`<error>` = `failed`（签名 = `message` 第一行归一化后取 SHA-1 前 12 位）；`<skipped>` = `skipped`；未出现 = `missing`。
2. **TAP**：`$STAND_REPORT_DIR/*.tap` 或 stdout 首个非空行以 `1..N` / `TAP version` 开头。`ok N - name` = passed，`not ok N - name` = failed，`# SKIP` = skipped；紧邻的 `#` 诊断行作为签名来源。
3. **逐行协议**（通用兜底，任何语言可打印）：
   ```
   @@STAND_RESULT test=<id> status=passed|failed|skipped sig=<签名可选>
   ```
   `test` 全命令内唯一；`sig` 缺省取引擎记录的退出码+首条 stderr 行散列。

若三种都没有且命令退出码非 0 → 判为「**判据不可求值**」：不落线，转人工（B）或问人卡（A）。退出码 0 且无逐名结果 → 整命令算通过，回执里记 `perTest=false`（只影响「修复了哪些旧红」的展示，不影响豁免，因为无基线项可比）。

**多条检查命令（修订 6）**：自动探测到多条检查命令时**全部都跑**，每条命令各出一份逐名结果（测试 id 前加命令短名消歧，如 `npm-test::<id>`）；**全部命令都无新红才落线**；面板上可逐条删除不需要的命令。

### 5.2 基线名单与刷新

- **基线名单** = 在目标线当前提交 B 上跑同一条检查命令得到的 `{测试 id → 失败签名}`；按 2026-12-16 铁律（§4.2.1）**基线永不带红**：任何落线结果不得新增红，基线既有历史红仅作逐名对照与债务记录、必须在发布 L2 全绿前清零，不再是可长期共存的许可（收紧并取代本句原「基线允许是红的（不升级事故，改掉 C1）」口径）。
- 存放：复用 `BaselineCacheEntry`（`ChangeQueueModels.scala:197-204`）与 `ChangeQueueStore.getBaselineCache/saveBaselineCache`（`:139-157`），key = `repoId|targetBaseSha|gateVersion|toolchainEnv|scope`。
- **何时刷新**：
  - 落线成功后：**新目标线（= 刚落的合并结果 M）的基线名单直接取自刚在 M 上跑出的逐名结果，不重跑**；三轮全败的记稳定红，抖动项单列不进名单（修订 5）。只有工具链环境变化（`toolchainEnv` / `gateVersion` 变化）才重算。
  - 尚未落线、当前 B 还没有名单时：懒算一次（第一次有批次要在这个 B 上合时才跑），按 `targetBaseSha` 缓存，默认 24 小时 TTL。
- 基线跑出的失败项同样过一遍抖动复测（§5.3），只把稳定失败写进名单。
- 豁免规则：候选 M 失败的 id，**id 与签名都和基线相同**才豁免（直接复用 `ChangeAcceptanceEngine.scala:791-814` 的比较逻辑）；签名变了算新红；基线红在 M 里转绿记 `fixed`（展示用，不阻断）。

### 5.3 抖动复测

- 候选 M 上失败的 id → 在**同一个 M** 上最多再跑 2 轮（合计 3 轮）：任何一轮通过 ⇒ 记 `flaky`（不拦落线，写进回执与面板）；3 轮全失败 ⇒ 记红。
- 基线侧同规则：基线里败一次、再跑通过的 id 不进基线名单。
- 复测轮数默认 3（可配，建议上限 5）。

### 5.4 批次自验回执格式（申报回执）

批次写 `.stand/tmp/<batch>/self-check.json` 并以 `--receipt` 传入 `deliver submit`：

```json
{
  "protocol": 1,
  "taskId": "1234",
  "branch": "batch/x",
  "sha": "<40位提交>",
  "worktree": ".stand/worktrees/x",
  "changedFiles": ["src/...", "tests/..."],
  "selfCheck": {
    "commands": [{ "cmd": "...", "exit": 0 }],
    "testsAdded": ["tests/x.test.js"],
    "testsUpdated": [],
    "behaviorChanged": true,
    "specUpdated": true,
    "specRefs": [{ "specId": "X-1", "op": "add" }],
    "notes": "一句话说明改了什么"
  }
}
```

引擎机械校验（不过就不进队列，直接把原因交回批次）：
1. `changedFiles` 必须等于 `git diff --name-status <baseSha> <sha>` 的文件集合（漏报/多报 → 拒收）。
2. `behaviorChanged=true` ⇒ `testsAdded ∪ testsUpdated` 非空，或 `specRefs` 里至少一条 `add/replace/retire`（retire 必须带 `retiredByOpenSpec`，沿用 `SpecRegressionGate.validateSpecRefs:264-313`）。
3. `behaviorChanged=false` ⇒ `notes` ≥ 20 字理由。
4. `sha` 必须等于分支当前 tip；分支存在且领先目标线。

### 5.5 「源码动了而测试文件没动」兜底（口径 #10）

- 分类器（默认模式，可在策略里覆盖）：
  - **测试**：`src/test/**`、`tests/**`、`scripts/tests/**`、`**/*.test.*`、`**/*_spec.*`、`**/*Spec.*`。
  - **文档/spec**：`openspec/**`、`docs/**`、`**/*.md`、`design-language/**`。
  - **源码**：其余改动文件（排除纯资源/锁文件）。
- 规则：改了源码 ∧ 没改测试 ∧ （回执 `behaviorChanged=false` 或 `behaviorChanged=true` 但测试清单为空）⇒ B 模式转人工；A 模式问人卡。
- 误报转人工：批次可 `deliver contest --reason`；卡片同时展示引擎的分类与批次理由，作者裁定，结果落台账。判不准（例如生成代码、纯重构、配置）默认走人工，不自动猜。
- 复用：删除测试、加 skip 标记的检查继续用 `SpecRegressionGate.detectGitSpecWeakeningRange`（`:172-235`），设为其「spec 没跟着动」的机械信号（口径 #7）。

## 6. 过期与遗留

- **回收判据**（沿用 `planCleanup` 的 eligibility，`ChangeAcceptanceEngine.scala:1169-1221`）：已合入 + 干净 + 未固定 + 无进行中 git 操作 ⇒ 立即可收，引擎自动做（`CleanupJob` 幂等、路径复用校验：`:1227-1290`）。
- **过期**：未合入的工作树按最后活动时间计，默认 7 天（`scripts/stand-wt.py:28,33` 同款 TTL 口径）⇒ 在面板标「过期」并给出原因（未合入 / 脏 / 进行中操作 / 固定）；**只标记，不自动删**。固定（pin）永远不删。
- **呈现**：交付面板「工作树」数字旁列明细（分组：可回收 / 未合入 / 过期 / 进行中）；一张只读计划可一键导出（复用 `planCleanup` 的 `CleanupPlan` 结构）。
- **谁回收**：引擎清扫循环（启动 + 周期）调 `executeCleanup`；人工只做「确认回收」一步。

**stand 积压实读（2026-12-15，只读清点）**：登记 316 份、工作树目录 286 个、`git worktree list` 162 个、队列里卡住的 queued 变更 23 条（repoId 为旧 remote URL）。一次性盘清步骤（只读计划 → 作者批准 → 单次执行）：
1. `reconcile`：三类来源（registry / 目录 / git worktree list）对账，输出差异表。
2. 已合入且干净且未固定 ⇒ 列「可回收」；未合入 ⇒ 列「只列不删」；registry 有记录但目录已不在 ⇒ 标 `released`；只在磁盘上、不在 git 也不在 registry 的目录 ⇒ 单列「疑似空目录」（只对确认空的目录才列入可删）。
3. 旧 repoId 的 23 条 queued：把队列 key 归一到主检出路径后，统一标 `superseded`（来源提交已陈旧），不自动合。
4. 全部清单作者过目后一次 apply；不自动删历史未合入工作树。

![stand 仓 2026-12-15 实读积压](figs/backlog-20261215.png)

## 7. 与「重启不等任务」的衔接

设计稿 `openspec/changes/graceful-restart-resume/design.md` 已入 `feat/base`（实现批未落）。本流水线只依赖它的两条事实：**会话可在工具边界停住并被同一 id 接回**、**后台任务完成会唤醒会话**。批次的合并流程不依赖任何具体会话活着。

- **落盘**：每步开始前写意图（复用 `LandIntent`，`ChangeQueueModels.scala:315-333`；`update-ref` 前落 `pending`，成功后 `ref_updated`，回执写完 `reconciled`）。
- **启动对账**（复用并接线 `reconcilePendingIntents`，`ChangeAcceptanceEngine.scala:1100-1164`）：在收新队列之前跑。
- **可重入步骤表**：

| 步骤 | 重入语义 |
|---|---|
| submit | 幂等键（batchId + branch + sha）去重复用；重复提交返回同一批次号 |
| 排队 | 按 batchId 幂等；重启后队列文件在盘，不丢位置；过期租约释放 |
| a 试合 | 纯计算：临时树丢失就从 B 重新试合 |
| b 测试 | 永远重跑，不复用半成品结果（例外：A 问人卡确认时目标线与批次提交未变，复用预检 a、b 结果，只做 c、d，§4.4） |
| c 落线 | CAS + 意图：若 ref 已是 M → 补齐回执与回收；若 ref 仍为 B → 中止意图并回队首重试；若被推成别的提交且不含 M → 暂停并转人工 |
| 回执 / 台账 | 按 (taskId, worktreeId, sourceSha) 幂等（现有 `TaskLedgerStore.scala:245` 已这么做） |
| 回收 | CleanupJob 幂等（`ChangeAcceptanceEngine.scala:1240-1290`） |
| 落线后收尾（回收 / 主检出快进 / 新基线落盘） | 幂等：回收由上条保证；主检出快进按「主检出的目标线是否已含 M」判定，已含则跳过；快进失败只记原因不阻断；新基线落盘按 `targetBaseSha=M` 幂等覆盖（§4.6） |

- **批次死在合并中间**：
  - 批次会话被复活（重启不等任务续跑）→ 它继续 `deliver wait`，按状态机拿到终态。
  - 批次会话没回来 → 启动对账把意图收口（已落线补回执+回收；未落线释放槽位重排队）；看门狗把它算进「已交付未合并」，B 自动重驱、A 发一次问人卡。任何一步都不要求原会话在场（堵 #1623）。

## 8. 切换与撤除

- **stand 人工盯队列的撤法**：按 §11 分期推进——P1 先落看门狗 + 队列驱动 + 已合入自动回收（A 模式，合并仍问作者），从此不再靠人工发现漏合并；P2 落逐名判据与只拦新红（stand 基线有红，必须先有 P2）；P3 把 stand 的 `.nebflow/branch-policy.json` 改成 `mode=B`，批次自己合。主控派发 brief 里删掉「人工合并」步骤，改为让批次走 `deliver submit/wait`。
- **交付配置面板**：`acceptCheck` 字段改名「检查命令（留空 = 自动探测）」；A→B 校验放宽为：目标线/基线非空 且（手填了检查命令 或 自动探测命中）；面板显示**全部**探测到的命令与来源，可逐条删除（§5.1 多条全跑）。新增策略开关 `fastForwardPrimaryCheckout`（默认 `true`，落线后主检出快进，§4.6）。打开 B 时在面板当场配置目标线：候选只列已有分支，默认当前分支；命中受保护名单当场提示换线或解除保护。去掉 `gateTier`（从未被消费）；新增 `gateMode` 字段，缺省 `no-new-red`（值 `strict` 时全绿才放行，留给需要的项目）。
- **变更队列面板**：同一批次清单，列状态、排队位置、阻塞者、最近逐名结果（新红/豁免/抖动/修复）；`approve` 动作只服务「受保护目标 / 转人工卡」两处，B 自动路径不再需要人工 approve。
- **老项目没有策略文件**：默认 A；首次批次结束由看门狗发一张问人卡，卡上可一键开启 B（写策略：目标线在面板当场选，默认当前分支、可填已有分支、命中保护名单当场提示换线或解除保护；基线/检查命令由探测推断）。
- **没接线的代码**：要么接上（`acquireRound`、`landCandidate` 或替换为四步驱动、`reconcilePendingIntents`、`planCleanup` 上面板、`evaluateConstraints` 接进判据、`validateSpecRefs` 接进回执校验），要么删（`tryAutoAcceptOnDelegateCompleted` 旧入口、`gateTier` 字段、`TargetQueue` 里没有消费路径的字段、无调用者的 `requestBranchMerge`/`POST /changes` 前端助手或补上唯一调用点）。

## 9. 去过拟合（stand 专属假设 → 通用默认）

| stand 假设 | 出现位置 | 通用默认 |
|---|---|---|
| 分支名 `feat/base` | `ProjectsRoutes.scala:600,671`；`PromptCatalog.scala:66,135,155`；`AGENTS.md:10` | 角色名（`integrationLine` / `developmentLine`）；打开 B 时在项目面板当场配置目标线：默认当前分支，可填任意已有分支（例如 stand 的 `feat/base`）；命中受保护名单当场提示换线或解除保护；**不自动新建 `dev`**；提示词写「派发时告知的目标线 / 项目集成分支」 |
| 三张名单（protectedTargets `main`/`release*`、protectedPush `*`、pin） | `.nebflow/branch-policy.json`；`DeliveryMergeCoordinator.scala:27-28` | `protectedTargets` 缺省 `["main","release*"]` 可编；`protectedPush` 缺省 `["*"]`；pin 缺省空 |
| `sbt test` / `check:frontend` 等检查命令 | stand `.nebflow/branch-policy.json` 与文档 | 自动探测顺序：`package.json` 的 `scripts.test` → `Makefile` 的 `check`/`test` → `build.sbt`（`sbt test`）→ `pyproject.toml`/`pytest` → `Cargo.toml`（`cargo test`）→ `go.mod`（`go test ./...`）；**探测到多条时全部执行**（每条各出逐名结果，全部无新红才落线）；面板可覆盖、可逐条删除 |
| 测试目录 `src/test/`、`tests/`、`scripts/tests/` | `SpecRegressionGate.scala:207,219,293` | 可配置测试模式列表，缺省覆盖常见布局（§5.5） |
| `openspec/constraint-registry.json` 必在 | `SpecRegressionGate.scala:173,219` | 可选：仓库没有该文件时降级为「删除测试/加 skip」检查 + 源码无测试规则 |
| `repoId` = origin URL 或路径 | `ChangeAcceptanceEngine.scala:295-298,1324` | 一律主检出规范路径；remote URL 只做展示元数据 |
| 吞吐端口 `:6138`、固定重启对象 | `PromptCatalog.scala:66` | 不写进产品；只保留「不碰正在跑的实例」通则可配 |
| 工作树路径 `.stand/worktrees/<id>`、分支 `delegate/<id>` | `ChangeAcceptanceEngine.scala:326-328` | 工作树路径保留产品约定；分支名模板缺省 `batch/<taskId>` |
| 合并可用性看 registry `state` 字符串 | `ProjectsRoutes.scala:567-570` | 看状态机与队列（§3） |

**按项目模式注入批次须知（派发那一刻为准；作者裁定 2026-12-15）**：派发时按项目策略解析出的模式，把不同的提示词片段注入批次任务说明，两套分开写：

- **A 套（mode=A）**：
  - 在派发工作区的分支上干活，**不必新建工作树**。
  - 做完交自验回执（§5.4）。
  - 合并由作者在卡片上点「现在合并」，**批次不要自己合**、不要动目标线。
  - 若你自建了分支/工作树，在回执里如实申报路径与分支。
- **B 套（mode=B）**：
  - 引擎已建好托管工作树，并告知**路径与分支**；在那里干活、提交。
  - 做完走 `deliver submit` 交回执、`deliver wait` 等结果。
  - 冲突自己解（把目标线合进你的分支、解完提交新 sha 再报）；改到测试文件或解不动转人工。
  - 合入后工作树会被引擎回收（不要自己删工作树、不要动目标线）。

**模式以派发那一刻的策略为准**：派发后中途把项目在 A↔B 之间切换，**不改变本批次已注入的规则与座位**（新批次才用新模式）。

**新用户零配置首次路径（故事）**：新用户建了一个项目（一个装代码的普通目录，没有 git、没有策略文件）。派发第一批活——默认 A：批次照常干活（在派发工作区分支上提交即可，不要求建工作树）；干完交回自验回执，看门狗发一张问人卡，卡上写清改了哪些文件、引擎自动探测到的检查命令（「发现 `npm test`」，多条则全部列出），按钮是 **现在合并**（默认）/ 先不合并 / **以后自动合**。用户点「以后自动合」：在项目面板当场选目标线（默认当前分支，可填任意已有分支；命中受保护名单当场提示换线或解除保护）、确认检查命令（探测到的多条全部执行，可删），引擎把目录初始化成 git 仓（若还没有）、建托管工作树；此后每批完成自动排队、在合并结果上跑检查、只拦新红、通过就自动落线并回收工作树，若主检出正停在目标线且干净还顺手快进（策略开关默认开，§4.6），用户只在「转人工」时才需要出现。

## 10. 成本

- **省在哪**：不再需要独立验收会话（不用二次读 diff、不用再起一轮模型）；检查命令跑一次合并结果（基线名单缓存命中时不再每批重跑基线）；冲突与重测都由引擎驱动，没有人工中转。
- **风险在哪**：批次自述可能偏乐观（漏报行为变化、漏报测试）；分类器可能把文档/配置误判成源码；冲突解决可能悄悄删弱测试；抖动复测可能掩盖真回归。
- **用哪条机械检查补**：引擎自己跑检查命令（不信自述，口径 #9）；逐名基线对照只拦新红；回执文件清单与 git diff 强制相等；源码无测试兜底；spec 削弱 git 检查（删测试/加 skip/删约束）；冲突改动文件归属判定（碰测试即转人工）；落线 CAS 与目标线推进作废；操作留痕进台账。

## 11. 分期路线（每期独立可交付）

| 期 | 交付 | 验收 |
|---|---|---|
| P1 堵漏与清堆 | 状态机与看门狗；队列驱动（单写者 + 租约）；已合入自动回收；面板顶部条；一次性盘清只读计划 | 新完成的批次 10 分钟内进入合并流程或转人工；已合入工作树自动回收；stand 积压有只读清单 |
| P2 机械判据 | 逐名协议（JUnit/TAP/逐行）；基线名单缓存与「只拦新红」；抖动复测；引擎自跑检查命令；自动探测检查命令（多条全部执行）；合并时三层测试（L0 快静态门 + L1 受影响范围映射表；L2 全量仅发布上线前/作者要求/跨域大改）；落线后新基线继承合并结果（不重跑，仅工具链变化重算） | 新红逐名返回；基线上不新增红（基线永不带红）；抖动项归类正确；切换 B 不再强制手填命令；多条命令全部无新红才落线；合并每批跑 L0+L1、L2 只在发布门 |
| P3 批次自合并 | `deliver submit/wait/status/withdraw`；B 启用（含建仓；打开 B 时面板配置目标线、不自动建 dev、受保护命中当场提示）；A 预检（a、b 不占租约、失败交回、确认未变复用只做 c、d）+ 问人卡；按模式注入批次须知（A/B 两套）；落线后收尾（回收 + 主检出快进 + 策略开关）；受保护目标；源码无测试兜底；回执校验 | A 每批问作者；B 通过即自动合并可一键开启；受保护目标必问；A/B 提示词按派发时刻区分；主检出仅在目标线且干净时被快进 |
| P4 可重入与清尾 | 启动对账、租约过期、孤儿处理、冲突接触测试文件转人工、申诉卡、面板补全 | 合并中途杀进程后重启能收口；无人值守队列不积压 |

## 12. 已裁定（2026-12-15）

1. **新项目的目标线**（作者裁定 2026-12-15）：不自动新建 `dev`。打开 B 模式时在项目面板当场配置目标线，默认当前分支，可填任意已有分支（例如 stand 的 `feat/base`）；若所选目标线命中受保护名单，当场提示换线或解除保护。
2. **自动探测到多条检查命令**（修订 6）：全部都跑，每条各出逐名结果，全部无新红才落线；面板可删。
3. **抖动复测轮数**（推荐定稿）：合计 3 轮（最多再跑 2 轮）；上限可配 5。
4. **基线名单刷新**（修订 5）：落线后新基线直接取自刚在合并结果上跑出的逐名结果（三轮全败=稳定红，抖动单列），不重跑；只有工具链环境变化才重算。尚未落线时按 `targetBaseSha` 懒算 + 24h TTL。
5. **A 模式看门狗问人节流**（推荐定稿）：同批次 24 小时一次；用户点过「先不合并」后不再自动弹。
6. **`gateTier` 去留**（推荐定稿）：删除 `gateTier`，新增 `gateMode` 缺省 `no-new-red`（`strict` 为可选）。
7. **一次性清理权限**（推荐定稿）：只读清单 + 作者点一次 apply；永不自动删未合入历史工作树。
8. **默认超时**（推荐定稿）：排队租约 30 分钟、`deliver wait` 默认 5 分钟。

另已并入正文的裁定：落线后主检出快进（作者裁定 2，§4.6、策略开关 `fastForwardPrimaryCheckout` 默认开）；按项目模式注入批次须知（作者裁定 3，§9 A/B 两套，派发时刻为准）；A 模式先预检再出卡、确认未变复用（修订 4，§4.4）；多条探测命令全跑（修订 6，§5.1）；落线后基线继承（修订 5，§5.2）；A 提示词不再要求自建工作树（修订 7，§2、§9）。

### 12.1 已裁定（2026-12-16）：自动合并铁律与三层测试

1. **自动合并铁律**（作者 2026-12-16，网页控制台，逐字见 §4.2.1）：预合并到本地独立分支 → 在合并结果上测 → 有红本分支修到无新红 → 才落线；**基线上不能出现任何红（基线永不带红）**。
2. **测试范围三层**（作者同日 10:28 修正，覆盖「合并时全量」）：
   - **L0** 合并时每批必跑（秒级静态门）：格式门、门A `check-resource-field-surfaces`、死文案门 `check-dead-copy-keys`、js-types 类型检查、CSS 结构门 `check-css-structure`（触 CSS 时）等改动触到的快速门；
   - **L1** 合并时每批必跑（受影响范围测试）：按「路径 → 测试集」映射表选择（源码 → 编译 + 受影响测试套件；web/js → 对应 Playwright spec + 前端单测；check 脚本 → 对应 gate 测试 + 该脚本本身），公共模块/全局样式/共享组件保守升级范围；
   - **L2** 全量测试：只在 ①发布/打包上线前、②作者明确要求、③跨域大改（合并多批或触及公共核心）时跑。
3. **一句话规则**：合并时保证「无新红」靠 L0 + L1，全量留给发布门。

## 13. 决定 ↔ 口径对照

| 决定 | 口径 # |
|---|---|
| 默认 A、B 显式打开、B 建仓建树登记排队合并回收 | #1 #2 |
| 批次自己合并、无验收员、无专用合并会话 | #3 #6 |
| 四步 a→b→c→d、测试只在合并结果上、落线串行、推进作废重合重测 | #3 #5；四步 |
| 显式等待（可见、超时、到号继续、不取消） | #4 |
| 只拦新红、同 id 同签名豁免、抖动复测、引擎自跑检查 | #6 #9 |
| 行为变了 spec/测试没动转人工、回执 + 源码无测试兜底 | #7 #10 |
| 冲突自解、改测试文件/解不动转人工、已合入回收未合入只列 | #11 |
| 受保护目标永不自动合 | #8 |
| 落线后主检出快进（仅目标线且干净；策略开关默认开；不动时面板说明） | 作者裁定 2（2026-12-15） |
| 按项目模式注入批次须知（A / B 两套；派发时刻为准） | 作者裁定 3（2026-12-15） |
| 打开 B 时面板配置目标线（不自动建 `dev`；受保护命中当场提示） | 作者裁定 1（2026-12-15） |
| A 模式先预检（a、b 不占租约）再出卡；确认未变复用结果只做 c、d | 修订 4 |
| 多条探测命令全部执行，全部无新红才落线，面板可删 | 修订 6 |
| 落线后新基线继承合并结果上的逐名结果，仅工具链变化重算 | 修订 5 |
| 自动合并铁律：预合并到本地独立分支 → 在合并结果上测 → 有红本分支修到无新红 → 才落线；基线永不带红 | 作者裁定 2026-12-16（§4.2.1 / §12.1） |
| 合并时三层测试：L0 快静态门每批 / L1 受影响范围（路径→测试集映射表）每批 / L2 全量仅在发布上线前、作者要求或跨域大改时 | 作者修正 2026-12-16 10:28（§4.2.1 / §12.1） |
