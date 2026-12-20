# #5519 无限上滑 · 会话历史 — 只读取证中报

- 分支：`feat/infinite-history-scroll-20261219`（基线 `feat/base` @ `49792a288`）
- worktree：`.stand/worktrees/infinite-history-scroll-20261219`
- 状态：**只读取证与回归自测完成；尚无产品代码改动**（复发修复已在基线，本分支待作者裁定后做第一批）
- 约束遵守：主检出 `D:\stand\stand` 只读未动，未触碰 `:6138`（PID 60916），未启动隔离实例，未拷贝生产数据；未运行全量门（sbt 全量 / `check:frontend` 全量）。

---

## 一、总表（表面 × 现状 × 上限在哪 × 根因 × 修法 × 改动面 × 风险）

| 表面 | 现状 | 上限在哪 | 根因 | 修法 | 改动面 | 风险 |
|---|---|---|---|---|---|---|
| 手机端网页（iPhone Safari、`link.mystand.space` → bot-default/Mashiro） | 上滑到距顶 400px（`main.js` `HISTORY_PREFETCH_PX = 400`）自动发 `getHistory` 补 50 条/页；到保留窗顶端显示「— 没有更多消息 —」 | `SessionStore.MaxStoredUiMessages = 1600`（`SessionStore.scala:150-155`；`trimUiMessages:3349-3355` `takeRight` 直接丢弃，无快照） | 12-16 22:36 复发 = **分页请求没发出**（非失败/非返空/非到顶）：`chat/historyPagination.js` 超时回调旧版只清 `activeRequestId/loading`，不清 `pendingInitialLoad/pendingReconcile`；这两个标志只由匹配 requestId 的 `historyPage` 帧清，超时后迟到帧被拒 ⇒ `main.js:6846-6862` `_primScrollGate` 要求 `!pendingInitialLoad && !pendingReconcile` 永不再发补页。画面 = 仅尾页 + 上方空白 + 无转圈（loader 已收）+ 无「没有更多」（hasMore 仍 true、offset>0）+ 有回到底部钮；重进走缓存 reconcile 腿 15s 超时再次触发 ⇒ 稳定复现 | **已修**：`cf3f47d10`（12-17 00:39，合入 `a680bfda1`，已是 `feat/base` 祖先；`historyPagination.js` 超时放弃分支现行 L56-71 释放两个 pending 标志）。本基线 `tests/mobile-history-scrollup-stale-reconcile.spec.mjs` 19 条断言全 PASS（A0–A8、B0–B5）。真正 1600 之外按 §三 推荐由 #5317 B2 建分段归档，本线前端配合 | 本分支 0 改动；批 1 只碰前端（`main.js` / `chat/historyPagination.js` / `locales/{zh-CN,en}.js` 等） | 低；未核实运行中 `:6138` 是否已重启到含 `a680bfda1` 构建 |
| 桌面端网页 | 与手机**同一套** web 代码（同一 `_primScrollGate`、同一 `historyPage` 流程；手机只是 `body.mobile-layer` + `js/mobile/*`，`mobile/*` 无历史分页代码） | 同上 1600 条保留窗 | 同上机制（同一 `historyPagination` 代码），已随同一修复消除 | 同上 | 同上 | 低 |
| app 独立应用（按 #5349 设计） | **目前零 app 侧代码**（仓内无 tauri/capacitor/electron；`packaging/` 冻结；release workflow `if:false`；`index.html` 无 manifest，非可安装 PWA）。设计稿 status=proposed（2026-12-18 18:15），八项裁定已齐，台账 #5349 `phase=queued`，下一步换包后派段 0 | 与网页端相同（同一界面包 + 同一引擎） | 技术路线 = 原生薄壳：桌面 Tauri 2（Win 先）、手机 WKWebView 壳（iOS 先）；壳内本地回环静态源（壳自带基线界面包按 webFingerprint 整包切换/失败回退）+ 宿主桥（存储/全屏/手势/更新）+ 设备隧道复用 NebLink/link-server/引擎；**`/api/*` 与 WebSocket 仍走设备隧道、不本地化** ⇒ 消息加载 = 同一个界面包 + 同一套 WS `getHistory` / REST `/api/sessions/{id}/history`、`/api/conversations/{id}/messages`，**无另一条通道** | 网页层无限上滑修复进共享界面包 + #5317 B2 分段归档落地即自动覆盖 app；app 侧另需段 0（本地留存、断线不整页重载以保留阅读位） | 无本线代码改动；段 0 归 #5349 后续派单 | 低；界面包版本需含修复（版本同步四件） |
| 社交会话（好友/群聊，附列） | `messages.js` 走 `GET /api/conversations/{id}/messages?before=&limit=` keyset 分页，可一直翻到 id=1（无 1600 上限）；但「加载更早消息」目前是**手动按钮** `.fm-load-more-row`；本地缓存每会话封顶 200 条 | 无 1600 硬顶（数据库全量）；仅前端手动触发 + 本地 200 条缓存 | 体验缺口（非故障） | 纯前端把按钮改为滚到顶自动加载（`messages.js`），后端 `before=` 已有，不动 Scala | `messages.js`（+ 可能 `locales`）；与 #5276 重叠但不碰 `around=` 分支 | 低 |
| 设备会话（附列） | 走 `dropbox-history` 帧 | 未深挖 | 未取证 | 待代码/真机确认 | — | 未知（待核实） |

附：#5317 设计稿另列的搜索/检索面硬顶（1,000 / 5,000 / 10,000 / 200）属 #5317 线，本线不动。

---

## 二、关键取证读数（Mashiro = bot-default Bot 会话）

> 说明：未触碰 `:6138` 实例。读数由 `evidence/measure_paging.py` 按 `SessionStore.getHistoryPage` + `trimHistoryPageByBytes` 规则对生产 `.ui.json`（约 20.3MB，流式只读）重放。`.json` 414KB；`compaction/` 856 文件约 901MB（428 个 `before.json` + 对应 `after`）。两次读之间条数微变（实时追加 + 头部裁移），说明顶格活跃会话持续裁移；`0a6e7a29d`（旧修复 `0e0bbfca` 对应合入提交）已让头部裁移不 bump `trimVersion`，否则翻页恒 `cursor_stale`。

| 项 | 读数 |
|---|---|
| 总条数 | `TOTAL=1600`（正好顶格 `MaxStoredUiMessages`） |
| 类型分布 | tool 1258、user 181、ai 118、askUser 31、askPermission 10、system 2 |
| 首屏 `limit=20` | `offset=1580`，20 条，200,850 B，`hasMore=true`，首条 tool `[\n]` |
| 首屏 `limit=50` | `offset=1550`，50 条，272,614 B，`hasMore=true` |
| 向前翻页 | `beforeIndex=1550` → `offset=1500`，50 条，325,137 B，`hasMore=true`；…；第 31 步 `beforeIndex=50` → `offset=0`，50 条，322,494 B，`hasMore=false` |
| 全程 | 31 页、无页字节裁剪（均 < 512 KiB），到达保留窗顶端；此时前端应显示「— 没有更多消息 —」 |

**会话号更正**：任务书「会话号以 `11c13555` 开头」有误——`11c13555` 是作者控制台消息卡片前缀（如 `{{msg:11c13555-000794}}`），`sessions/` 下无此会话号；Mashiro 会话 id 为 `d7c3cb54-dd90-4f3f-bbf6-e7898c425cff`（`sessions/_index.json` `sessions[507]`，`botId=bot-default`，`sessionKind=bot`）。旧复发批素材会话是 `temp-0394ddc4-20c4-4541-9277-4646fe71121d`「研究思路演变」（当时 262 条，现 489 条 / 3.3MB）。

---

## 三、对表（与 #5276 图片查看器线 / #5317 检索去上限线）

- **超过 1600 条怎么展示——推荐 #5317 裁定⑥「主窗口分段历史归档 + 全局序号透明续接」**：`sessions/<sid>/history/seg-<gen>.json` + `.idx` + manifest，裁前归档；全局 ordinal；WS `getHistory` / REST 透明续接，`total = archivedCount + windowLen`，新增 `archivedCount / lostBefore / windowBaseOrdinal / archiveDegraded`；到最早按 `lostBefore` 显示「没有更多」或「更早的 N 条已无法恢复」。**接口由 #5317 B2 批建，本线不另建**，只做前端配合（滚动门/预取/错帧、归档起点与丢失提示文案、测试）。
- **不推荐**把 #5264/#5276 的 `getArchivedMessageWindow`（WS；`MediaArchiveWindow.scala` + `WsSessionChatHandlers.scala:2367+` + `chatArchiveWindow.js`）扩成连续上滑：它是围绕目标 mid/ts ±25（≤100 条 / 512 KiB、最多 6 个候选 `compaction/*-before.json`、无游标、非 UiMessage、丢卡片/附件/顺序）的「定位到消息」只读叠层，保持原契约不动；会话历史线不采用。
- **不碰的契约**：`around=` 参数契约、`mediaCursor.js` / `mediaApi.js` / `GET /api/media*`、`GET /api/media/{itemId}`、`MediaIngest`、Pop/GenerateImage/Card 入库钩子；`SocialRoutes.scala` / `SocialHistoryStore.scala` 的 `around` 分支、`WsSessionChatHandlers.scala` 的 `getArchivedMessageWindow` 均归 #5276，本线不动 Scala。
- **社交 `before=` 分页**已有且无上限（`SocialRoutes.scala:728-790` / `SocialHistoryStore.scala:554-611`），本线只改前端触发方式，不碰这些文件。
- **重叠高危文件（批 1 预计可能触碰的前端文件）**：`main.js`、`messages.js`、`locales/{zh-CN,en}.js`；若做手机层到顶提示样式则涉及 `css/mobileLayer.css`。**不触碰**：`SocialRoutes.scala`、`SocialHistoryStore.scala`、`WsSessionChatHandlers.scala`、`RestApiRoutes.scala`、`chatSearch.js`、`ws.js`、`events.js`。
- **小改进点（待确认是否纳入批 1）**：`main.js` `showHistoryEnd()` 在 `visibleRows === 0 && hasMore`（如 `nf-hide-main-process` 隐藏行或零痕迹系统行，`MAX_EMPTY_AUTO_FILL_PAGES = 2`）时可能显示假「没有更多」（见 `main.js:2950`、`:3068` 附近），建议一并修掉。

---

## 四、app 形态（按 #5349 设计，不另起设计）

- 技术路线：原生薄壳。桌面 Tauri 2（Windows 先、macOS 随后）、手机 WKWebView 壳（iOS 先、Android 随后）；壳内本地回环静态源提供壳自带基线界面包（按 `webFingerprint` 整包切换、失败回退基线）+ 宿主桥（存储/全屏/手势/检查更新）+ 设备隧道复用 NebLink/link-server/引擎。
- 会话历史/消息加载：`/api/*` 与 WebSocket **仍走设备隧道、不本地化** ⇒ app 与网页端共用同一界面包、同一套 WS `getHistory` 与 REST `/api/sessions/{id}/history`、`/api/conversations/{id}/messages`，**没有另一条通道**。
- 现状：设计稿 status=proposed（2026-12-18 18:15），八项裁定已齐（2026-12-18 18:33/18:42），台账 #5349 `phase=queued`；**目前没有任何 app 侧代码**（仓内无 tauri/capacitor/electron 依赖，`packaging/` 脚本冻结，release/auto-release workflow 为 `if:false`，`index.html` 无 manifest 链接，非可安装 PWA；web 前端是一套，含 `js/mobile/*`，产出同一 manifest）。下一步为换包后派段 0（网页层止血 6–10 人日：安全区/手势/本地留存/断线不整页重载/可选 PWA 安装清单），再段 1（版本同步四件 10–14 人日）与 Windows 壳。
- 无限上滑在 app 落地还差：① 网页层修复进入共享界面包；② 段 0 的本地留存与重连不整页重载（避免重载丢阅读位）；③ #5317 B2 引擎分段归档；④ 段 3 若做原生列表须保留同一协议与全局序号契约。

---

## 五、分批计划（等确认后开工）

**第一批（三表面都能一直上滑到最早一条）**

1. 前端：确认/固化 `historyPagination.js` 超时释放 pending 标志（基线已有 `cf3f47d10`，必要时补回归用例）；消除假「没有更多」；到顶/归档起点/丢失提示文案（`locales`）；社交会话 `messages.js` 滚顶自动加载（保留手动按钮兜底）。
2. 依赖：主聊天超出 1600 条需 #5317 B2（分段归档 + 全局序号字段）先落接口；B2 未落前三表面到 1600 保留窗顶端已能正确显示「没有更多」，不会卡死。
3. 定向验证：扩展 `tests/mobile-history-scrollup-stale-reconcile.spec.mjs` 与 `tests/history-pagination-false-end.spec.mjs` 等定向 spec（只跑定向测试，不起全量门）。
4. 交付：截图、delivery 文档、按任务书提交本分支（不 push、不 amend）。

**不在第一批**：app 壳代码（归 #5349 段 0 及以后）、#5317 归档引擎实现（归 #5317 B2）、#5276 归档窗口/媒体契约、设备会话。

---

## 六、未覆盖 / 待核实

1. 运行中的 `:6138` 实例是否已重启到含 `a680bfda1` 的构建（只读未核实）——需作者确认，否则真机可能仍跑旧包。
2. 设备会话（`dropbox-history` 帧）的现状与上限未深挖。
3. 未在真实生产实例上实测（按要求未启动隔离实例、未拷贝生产数据）；实测为按服务端规则重放，已如实标注。
4. Mashiro 会话文件实时增长/头部裁移，读数是某一时刻快照。
5. #5276 分支 `8b889f573` 尚未合入 `feat/base`（`is-ancestor` 非 0），其 P2–P7 待全量门与合入；本线对表基于该分支只读内容。
6. 台账 #5317 设计未开工（无对应 worktree）；`session-window-parity-20261219` 是 #4762 的窗口/头像对齐任务，与本线无关。

---

## 证据与读数文件（本地 `.stand/tmp`，不入库）

- `D:\stand\stand\.stand\tmp\infinite-history-scroll-20261219\evidence\mashiro-paging-readout.txt`
- `D:\stand\stand\.stand\tmp\infinite-history-scroll-20261219\evidence\measure_paging.py`
- `D:\stand\stand\.stand\tmp\infinite-history-scroll-20261219\evidence\scan_ui.py`
- 旧复发批截图：`D:\stand\stand\.stand\tmp\mobile-history-scrollup-20261216\p3-stuck.png`、`D:\stand\stand\.stand\tmp\mobile-history-20261216\IMG_2643.jpg`
- 设计稿：`D:\stand-data\projects\stand\.stand\docs\聊天记录检索去上限设计__20261218_114200.md`、`D:\stand-data\projects\stand\.stand\docs\桌面端与手机端客户端_技术路线与分阶段__20261218_172435.md`
