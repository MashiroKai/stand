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

## 批1（归档判定重做 + 索引与回放窗口一致性，未开始）

- [ ] 以 `locateHistoryAnchor` 的实际定位结果为唯一真源产出归档/不可回放标记（替代批0 已撤回的 `ReplayProbe` 文件成员判据），字段词汇与前端处置不变。
- [ ] `sessions` 表增加回放水位列（或等价物）并在 upsert 时落库，供批量筛选，附迁移与旧库兼容路径。
- [ ] `RecallEngine` 同步清理回放面已不存在的索引行（或明确记录「只增不删」的检索语义并据此调整 total）。

## 批2（统一检索面，未开始）

- [ ] 社交会话腿与 Bot 腿、聊天页放大镜、`stand recall` 共用同一查询构造与结果形状。
- [ ] 手机搜索页/桌面消息面板的检索腿收敛到同一入口（禁各写一套引擎）。

## 批3（体验与归档可读性，未开始）

- [ ] 归档命中的「跳压缩前快照（只读）」视图。
- [ ] 搜索结果面空态/降级态/分页语义统一。
