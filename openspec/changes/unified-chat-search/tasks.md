# Tasks

## 批0（本 diff，已落地）

- [x] 动刀前取证：真实 `SessionStore` 归一化定位腿 + `RecallEngine` 标记腿在 base 上验红；浏览器腿用 `B0_BACKEND=prefix` 复现失败提示并留存截图。
- [x] `SessionStore.locateUiMessageIndex` 改为归一化比对（`SessionStore.normalizeForMatch` 与前端 `stripForMatch` 同口径），并补 `LocateNormalizedAndArchiveMarkSpec` 单测（含负控制与既有原样前缀不回归）。
- [x] ~~`RecallEngine.queryChatSearch` 命中带 `replayable` 与 `origin:"archive"`（回放面无原位时）~~ —— **已撤回（见下「批0 撤回」）**，仅保留 `ChatSearchAdapter` 归档段补同一字段。
- [x] 前端命中处置：`replayable:false` / `origin:'archive'` 不发定位腿，就地展开可读原文 + 信息级提示；`wrapItem` 补齐字段。
- [x] 消息页 Bot 腿改索引快路（`/api/search/chat` + sid 谓词），索引不可用时整轮回落逐 Bot `/history` 扫描。
- [x] 验收：Scala 单测、`SearchScopeRoutesSpec`/`ChatSearchRoutesSpec`、`scalafmtCheckAll`、前端 `npm run build` 与静态门禁、四条 Playwright 腿（含新增 `chat-search-unified-b0.spec.mjs`）。
- [x] 修既存 SDD 门禁的两处陈旧 trace 测试名（`frontend-forms-repairs`、`session-model-source`：commit 88d78c9d1 把测试名改成英文后未同步）——与本批无关但挡住门禁，逐条按现名对齐。

## 批0 撤回（作者裁定，2026-12-11，同一分支新提交）

- [x] 移除 `RecallEngine.ReplayProbe` 及 `queryChatMessages` 中的调用（不再读 `.ui.json` 判可回放性）；`extra` 恢复为 `role` + `origin:"memory-db"`，`RecallEngine.scala` 与 base `915050156` 逐字节一致。
- [x] 同步删除 `LocateNormalizedAndArchiveMarkSpec` 的 archive-mark 用例（保留归一化定位腿）；本文件与 `design.md` 标注「归档/不可回放判定改由批1 以 `locateHistoryAnchor` 为唯一真源重做」。
- [x] **保留**：`SessionStore.normalizeForMatch` 归一化定位、`socialSearchCore.js` Bot 腿索引快路与整轮回落、前端 `chatSearch.js` 对显式 `replayable:false` / `origin:"archive"` 命中的处理（`ChatSearchAdapter` 兜底仍产出该字段）。

## 批1（归档判定重做 + 身份锚 + 失败面收敛，本 diff 已落地）

作者令 2026-12-12（批1 指令更正）：定位腿为**生产路径**唯一真源；`ChatSearchAdapter` 归档段
的标记**保留不动**（其命中按「时间戳早于回放最早行」构造，天然在回放窗口外，标记成立）。

- [x] 消息身份 `mid` 双端单点配方：`nebflow.shared.ChatMessageIdentity`（Scala）与
  `web/js/messageIdentity.js`（浏览器）逐字节互逆，共享测试向量
  （`ChatMessageIdentitySpec` / `tests/message-identity.test.mjs`）。
- [x] 索引命中携带身份与完整原文：`SearchIndexService.fullTextFields`、`ChatSearchAdapter.roleExtraFor`、
  `RecallEngine` 命中 `extra` 补 `mid`/`full`/`fullCapped`（归档段同补，标记不变）。
- [x] 定位腿按身份定位：`SessionStore.locateUiMessageIndexByMid`（精确 `mid` → 角色+指纹+≤2000ms 容差，
  回传回放面 canonical `mid`）、`handleLocateHistoryAnchor` 优先身份腿；`LocateByMidSpec` 钉住
  3ms 落戳差可定位、改写正文（幽灵）返 `None`、tool 行不参与、容差有界。
- [x] 前端唯一跳转腿 `revealLocator`：先定位后导航，服务端回传的 canonical `mid` 被采纳；
  `jumpToResult` / Bot 行 / 会话内定位三条旧腿全部收口到它（禁各写一套）。
- [x] 失败面收敛（批1 作者报障：不可回放时弹「未能在会话中定位该消息」）：定位判定失败 ⇒
  面板不关、就地摊开 `extra.full` 完整原文（`.search-result-archived-body`）+ 信息级提示；
  **展开态进模型**（`archivedExpanded`，重绘自动恢复）——这是批0 归档腿 `expanded=null`
  偶发（4 次 1 次）的根因（点击与 `data-key` 直查之间存在重绘窗口），已根治。
- [x] `wrapItem` 白名单补齐 `mid`/`full`/`fullCapped`（点击载荷唯一构造点；漏字段 = 定位腿收不到
  身份、摊开的是压平片段）。该缺陷由新增 E2E `chat-search-unified-b1.spec.mjs` ① 实测捕获后修复。
- [x] 验收：`chat-search-unified-b1.spec.mjs`（3ms 容差定位 / 幽灵命中就地摊开完整原文，7 项全绿）、
  `chat-search-unified-b0.spec.mjs` 连跑 5 次逐次汇报、`search-full-paging.spec.mjs` 8 项全绿、
  Scala 单测 + `scalafmtCheckAll`、`npm run build` 与静态门禁。
- [x] 顺带修正 6 条与批1 无关但已失效的 `search-full-paging` 夹具（`SEARCH_PAGE` 25、cursor 续取 +
  `indexGeneration` 形状、手机层首页改为 messages 后的入口、browse 预取与关键词腿的区分）。

### 批1 验收打回修复（2026-12-12，同一分支新提交）

- [x] 跨会话跳转退化（验收实测 8530ms）：`revealLocator` 改「先切会话（`enterSessionForLocate`，
  3s 前置预算）→ 再定位」，落页不再被判 `applied=false`；应答仍判未应用时**立刻**补发一次，
  绝不等满 8s；跨会话的 `currentOffset` 取目标会话自己的分页档（非旧会话的）。
- [x] `scrollToMessage` 补发帧补上 `mid`（深历史唯一的定位请求必须带身份锚）。
- [x] 新增回归 `tests/chat-search-xsession-b1.spec.mjs`：跨会话 + 首屏 50 条之外，断言 <3000ms
  高亮、定位帧带 `mid`、无失败提示/无归档展开；支持 `XS_CHATSEARCH_JS` 指向旧版脚本做基线对照
  （旧版实测 8639ms、补发帧 `mid` 为空 ⇒ 用例真能抓到退化）。

### 批1 复审打回修复（2026-12-12 第二轮：高亮行不在视口）

- [x] `flashRow` 显式导航前调用 `persistence.releaseHistoryAnchor()` 叫停阅读位守护（它会为
  前置补页的布局增长回写 `scrollTop`，实测 +781ms 发起滚动、+783ms 被拉回底部）；
  长距离（>1.5 屏）直接落位、近距离仍平滑；落地后 `holdRowInView()` 有界守住落点
  （分块挂载再锚也不让行离开可视区）。
- [x] 判据升级：`tests/_chat-search-anchor-fixture.mjs` 统一提供 `waitFlashVisible` /
  `flashStillVisible`——高亮行 `rect` 必须完整落在聊天容器可视区内，且 1.5s 后仍在
  （按 `data-mid` 追同一行，不依赖 1.8s 就摘的高亮类）。b0/复用件与跨会话用例全部改用它。
- [x] mock 对齐真后端：`answerLocateAnchor` 按 `handleLocateHistoryAnchor` 的 `currentOffset`
  分支产出 `replace=false` 前置补页（旧夹具永远 `replace=true`，这条真路径从未被跑到）。
- [x] 跨会话用例扩成两腿（`cross` / `same`），并支持 `XS_HEADED=1` 有头实拍；
  同会话深历史一并覆盖。

### 批1 二审打回修复（2026-12-12 第三轮：首屏内错行 + 证据口径 + 超高行）

- [x] 首屏内命中错行（阻塞项）：`revealLocator` 的 `hitInDom()` 改 `rowByIdentity()`——
  逐字节 `mid`（零请求快路径）→ 同角色+同指纹+`MID_TS_TOLERANCE_MS`(2000, 单源常量见
  `web/js/messageIdentity.js`) 取最近 → 指纹不等则返回 null 交给定位腿；文本扫描只在
  「命中无 mid / 行无 `data-mid`」时使用且按角色过滤。补 3 个入仓回归（同会话首屏内
  差 3ms+更早同文案、跨会话同款、差 5ms+同文案不同角色），先在 `3b13c4bef` 上跑出**红
  日志**自证，再在新提交上跑绿。
- [x] 超高行落点守护（建议项）：用户输入（wheel/touchmove/pointerdown/keydown）即收手；
  行高于容器时以「行顶可见」为满足条件并对齐行顶。
- [x] 证据口径：`compare.md` 生成脚本不再截断 blame 路径（全路径 + 裸文件名解析）、
  逐项列出涉及改动文件的失败项、`sdd` 两侧真实状态与失败消息原样保留；全部原始日志在
  最终提交上重跑落盘。

### 批1 三审打回修复（2026-12-12 第四轮：文本腿判定后前端等满 8 秒）

- [x] 服务端（阻塞项）：`handleLocateHistoryAnchor` 带 `mid` 且身份腿 `None` ⇒ **直接
  `found=false`，不回落 `textPrefix` 腿**（裁决收口在 `shouldUseTextFallback`，单测
  `LocateLegSelectionSpec` 用真 SessionStore 钉住「身份腿 None 而文本腿确有命中」这一
  真实数据形态）；`textPrefix` 腿只服务没带 `mid` 的请求。顺带关掉幽灵命中被文本腿
  硬指到同文案邻近行的既有问题（CS-SCN-007）。
- [x] 前端（防混部兜底）：第 4 步收到 `found=true` 但应答不带 canonical `mid`（文本腿
  判定）时不再按身份等落地，立刻文本落点（`rowByLegacyAnchorFiltered`，缺行才交翻页
  文本腿）；身份等待只留给带 canonical `mid` 的应答。
- [x] 夹具同步：`_chat-search-anchor-fixture.mjs#answerLocateAnchor` 改为「带 mid 未命中
  不回落」的新语义，文本腿改 `lastIndexWhere` 语义（取最后一条，与 Scala 对齐）。
- [x] 入仓回归 2 例：`textleg-ghost-new`（带 mid + 指纹不等 + 邻行旧文案 ⇒ found=false、
  零高亮、5ms 就地摊开原文）、`textleg-nomid-legacy`（found=true 但不带 canonical mid ⇒
  点击到高亮 < 1s）。在 `2baef1b3b` 前端上留红日志自证（8111ms 且落到更早的同文案行）。

### 批1 未做（诚实清单）

- [x] ~~`sessions` 表回放水位列（`ui_first_ts`）与批量筛选~~ —— **已被 2026-12-18 裁定⑥取代**；
  分段历史归档下不能只按 `.ui.json` 窗口地板排除命中，留待 B2/B3 以分段边界重新设计。
- [ ] `RecallEngine` 清理回放面已不存在的索引行：语义仍是「只增不删」，本批不改 schema/删除路径。

## 批2（统一检索面，2026-12-20 最小重放）

- [x] 前端查询构造与命中形状收成单一出口 `web/js/searchQuery.js`：聊天页放大镜
  （`chatSearch.js`）与消息页 Bot 腿（`socialSearchCore.js`）共用参数构造、应答判据和命中归一化。
- [x] 服务端 `ChatSearchSurface` 统一参数面、游标编解码与结果形状；`ChatSearchRoutes` 改为纯编排，
  `ChatHistorySearchCore.parseTimeBound` 委托同一时间界解析。
- [x] ~~`stand recall --chat`~~ —— **已被 2026-12-18 裁定③取代**，本次最小重放不实施 CLI 检索面。
- [x] 手机搜索页 / 桌面消息面板继续共用 `createSocialMessageSearch`，其 Bot 检索腿统一走
  `searchQuery.js`；`chat-search-unified-b2.spec.mjs` 比对两端查询串。
- [x] 实时用户行、助手行、agent 行分别经 `messageIdentity.js#tagRowMid` 打 `data-mid`；非承载行不打标。
- [x] ~~`sessions.ui_first_ts` 回放水位列与 `ReplayFloorSpec`~~ —— **已被 2026-12-18 裁定⑥取代**，
  本次不改 `SessionStore` / `RecallEngine`，留待 B2/B3 与分段归档共同设计。
- [x] `history-search-anchor-and-degraded.spec.mjs` 第 4 项改等终态状态文字，再同时判失败文案与重试钮。

## 批3（体验与归档可读性，未开始）

- [ ] 归档命中的「跳压缩前快照（只读）」视图。
- [ ] 搜索结果面空态/降级态/分页语义统一。
