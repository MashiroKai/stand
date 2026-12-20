# #5519 批 1b — 历史状态指示在所有会话里统一

作者 2026-12-19 18:02 对照批 1 截图后指出：主聊天到顶是细字分隔线，好友/群聊滚顶自动加载却是粗边框按钮药丸「加载中...」——两处不是同一个东西。本批把「加载中 / 真到最早 / 保留窗顶端 / 失败可重试」四种历史状态抽成**单一共享组件**（`js/chat/historyStatus.js` + `css/chat.css` 一处规则），主聊天 / 好友 / 群聊（以及子代理弹窗）用同一 DOM 与同一视觉；旧的社交「加载更早消息」按钮行退役。

## 1. 盘点（改造前，基线 `7706b2c2f`）

| 会话种类 | 状态 | 改造前 DOM / 文案 | 样式来源（文件 + 行号） |
|---|---|---|---|
| 主聊天 | 加载中 | `.history-loader[data-nf-history-state="loading"]` > `.history-spinner` + `span`（无类名），文案 `chat.loading`「加载中...」 | DOM/状态：`js/main/historyIndicators.js:11-17, 38-44, 68-75, 129-137`；CSS：`css/chat.css:1473-1490`（暗色 `css/chat.css:2859-2860`） |
| 主聊天 | 真到最早 | `.history-loader[data-nf-history-state="end"]` > `.history-end[data-nf-history-end="start"]`，文案 `chat.noMoreMessages`「— 没有更多消息 —」 | DOM：`js/main/historyIndicators.js:106-117`；判据：`js/chat/historyPagination.js:18-23`；CSS：`css/chat.css:1491-1497`（暗色 `2861`） |
| 主聊天 | 保留窗顶端 | 同上 `.history-end[data-nf-history-end="retention"]`，文案 `chat.historyRetentionTop`「— 已到保留窗顶端 · 更早的消息需要归档接口 —」 | `js/main/historyIndicators.js:106-117`；调用点 `js/main.js:2952, 3007, 3058, 3159`；CSS：`css/chat.css:1491-1497` |
| 主聊天 | 失败可重试 | `.history-loader[data-nf-history-state="failed"]` > `.history-end[role="button"][tabindex="0"]`，文案 `bgagent.historyLoadFailed`「加载失败 · 点击重试」/ en「Load failed · Tap to retry」；整行可点重试（无行内「重试」、无下划线） | DOM：`js/main/historyIndicators.js:81-97`；调用：`js/chat/primaryHistoryFetch.js:15-32`、`js/bgAgentPopup.js:858-865`；CSS：`css/chat.css:1491-1497`；文案：`js/locales/zh-CN.js:2259`、`js/locales/en.js:2312` |
| 好友会话 | 加载中 | `.fm-load-more-row` > `button.glass-control.fm-load-more[disabled][aria-busy="true"]`，文案 `messages.loading`「加载中…」——**按钮药丸**（粗边框、圆角、内边距） | DOM：`js/messages.js:6604-6627`；CSS：`css/friends.css:2269-2283`；文案：`js/locales/zh-CN.js:501` |
| 好友会话 | 真到最早 | **无指示**：`updateLoadMoreRow()` 在 `!hasMoreHistory` 时直接移除整行（`js/messages.js:6607, 6723`），到顶后无任何文案 | `js/messages.js:6604-6617` |
| 好友会话 | 保留窗顶端 | **不可达**：社交接口只回 `{messages, hasMore}`，无 `total`，`historyEndKind` 从未被社交路径调用（接口：`js/friendsApi.js:961-972`） | — |
| 好友会话 | 失败可重试 | `.fm-load-more-row` > `button.fm-load-more`（恢复为可用、文案 `messages.loadingOlder`「加载更早消息」）+ 一次性 `modalToast(t('messages.loadOlderFailed'))`「更早消息加载失败，请重试」；**无行内重试** | `js/messages.js:6610-6614, 6713-6724`；CSS：`css/friends.css:2269-2283`；文案：`js/locales/zh-CN.js:500, 504` |
| 群聊会话 | 加载中 / 真到最早 / 保留窗顶端 / 失败 | 与好友会话**共用同一套** `messages.js` 渲染与 `.fm-load-more-*` 行（`renderChatModal` 按 `conv.kind` 分支仅头/名册不同，历史行同一函数），四态 DOM/文案/样式与上表逐字相同 | `js/messages.js:6604-6627, 6713-6724`；`css/friends.css:2269-2283` |
| 设备会话 | 四态（更早历史） | **不可达**：设备会话不接历史分页（历史由 dropbox 回灌），无 `.history-loader` / `.fm-load-more-*` 行；冷加载时消息区状态行 `.fm-flow-status.loading[aria-busy="true"]` 文案 `messages.loading`「加载中…」、空态 `.fm-flow-status.empty` 文案 `messages.noMessages`「暂无消息」（属消息区状态，不是历史分页指示） | `js/messages.js:6445-6459`（基线行号；当前 `6461-6476`）；`css/friends.css:1098-1107` |

附：暗色档主聊天 `.history-loader { color: #656870; }`、`.history-spinner { border-color: #282b33; border-top-color: #7b7e88; }`、`.history-end { color: #555860; }`（基线 `css/chat.css:2859-2861`）；旧社交按钮行无暗色专用规则，走 `glass-control` 玻璃材质。

## 2. 统一后的实现与文件清单

单一源 `js/chat/historyStatus.js`（新文件）：
- 保留窗常量与判据：`HISTORY_RETENTION_WINDOW = 1600`、`historyEndKind(total)`（L30-35）；旧位置 `js/chat/historyPagination.js` 只做 re-export 兼容（`js/chat/historyPagination.js:9-10`）。
- 四种状态：`showHistoryLoadingIn`（L67-79，`.history-loader[data-nf-history-state="loading"]` > `.history-spinner` + `span.history-label`「加载中...」）、`showHistoryEndIn`（L112-124，`.history-end[data-nf-history-end="start|retention"]` 批 1 两句文案）、`showHistoryFailedIn`（L85-105，`.history-end[role="button"]`「加载失败 · `<span class="history-retry">重试</span>`」，整行 click/Enter/Space 重试）、`hideHistoryStatusIn`（L131-139，主聊天旧语义：保留节点、终态不收起）与 `removeHistoryStatusIn`（L142-145，社交 idle 整件移除不占位）。
- 单一样式源 `css/chat.css:1472-1506`：`.history-loader`（新增 `flex: 0 0 auto`）、`.history-spinner`、`.history-end`、`.history-end[role="button"] { cursor: pointer }`、`.history-end .history-retry`（下划线 + `text-underline-offset: 2px`）。暗色档 `css/chat.css:2868-2870` 沿用。
- 旧社交样式整块删除：`css/friends.css` 原 `.fm-load-more-row` / `.fm-load-more` / `:hover` / `:disabled`（基线 2269-2283）已删，原位留退役注释（`css/friends.css:2267-2268`）。

接线改动：
- `js/main/historyIndicators.js`：重写为薄封装（保留全部导出名：`showHistoryLoaderIn` / `hideHistoryLoaderIn` / `showInitialHistoryLoadingIn` / `showHistoryLoadFailedIn(chat, onRetry)`（去掉 label 参数）/ `showHistoryEndIn` / `showHistoryLoader` / `showHistoryLoaderAtTop` / `showHistoryLoadFailed(onRetry)` / `hideHistoryLoader` / `showHistoryEnd(total)` / `clearHistoryIndicators`）。
- `js/chat/primaryHistoryFetch.js:14-33`：失败面改调无 label 的 `showHistoryLoadFailed(onRetry)`。
- `js/bgAgentPopup.js:860, 868`：失败面改调共享失败面；到顶面传 `pag.total`（子代理弹窗同时获得批 1 的保留窗顶端判据）。
- `js/messages.js`：新增 `olderHistoryEnd` / `olderHistoryTotal`（L487-490）；新增 `syncOlderHistoryStatus()`（L6616-6655，loading > failed > end > idle，状态切换按贴底 / `scrollTop + delta` 补偿，设备会话恒 idle 不出行）；`probeOlderHistory`（L6589-6608）命中/落空分别落 `hasMoreHistory` 与 `olderHistoryEnd`；`loadOlderMessages`（L6666-6765）失败面改为共享失败行 + 行内重试、成功面读取可选 `res.total` 并按 `historyEndKind` 收口到 start/retention；冷路径 `coldHasMore === false && chatMsgs.length` 直接落共享到顶提示（L3244-3250）；`keyedDiff` / `prependMessages` 锚点从 `.fm-load-more-row` 改为 `:scope > .history-loader`（L6391, 6826）。
- 文案收口：`js/locales/zh-CN.js:2156-2157`、`js/locales/en.js:2206-2207` 新增 `chat.historyLoadFailed`（「加载失败」/「Load failed」）；删除已无引用的 `bgagent.historyLoadFailed`、`messages.loadingOlder`、`messages.loadOlderFailed`（全 `web/` grep 零残留）。失败行文案 = `加载失败 · 重试`（`chat.historyLoadFailed` + ` · ` + `chat.retry` 行内 `.history-retry`）。

口径说明：
- 社交接口现契约只回 `{messages, hasMore}` 无 `total`，因此**自然路径**的社交会话到顶恒为 `start`（「— 没有更多消息 —」）；服务端未来带 `total >= 1600` 时，同一 `historyEndKind` 会自动渲染 `retention` 文案（本批已在 `loadOlderMessages` 接好 `res.total`，守卫 spec 用响应带 `total:1600` 走真实产品路径验证）。
- 主聊天 `retention` 为完全自然路径（WS `historyPage` 的 `total=1600`）。
- 设备会话不接更早历史分页，四态不可达，无历史状态行；消息区 `.fm-flow-status` 保持不变。

## 3. 守卫 spec（计算样式一致性）

新增 `tests/history-indicator-unify.spec.mjs`（自包含零端口：静态文件 + API 走 `page.route`，WS 走 `routeWebSocket` 本地桩；不连 `:6138`）。

- 四种组合：390×844 与 1440×900 × 亮色 / 暗色。
- 三种会话分别进入四态：加载中 → 真到最早 → 保留窗顶端 → 失败（主聊天经 WS `historyPage`：补页在途 / `total=70` / `total=1600` / 补页超时重试耗尽；好友 `c-f1,c-f2` 与群 `g-1,g-2` 经 REST `before=`：挂起响应 / `hasMore=false` / `hasMore=false,total=1600` / 500 后点 `.history-retry` 重试成功）。
- 抓取：`.history-loader` 的完整计算样式（字体、字号、字色、高度、内边距、边框、背景、圆角、flex、display、align/justify、gap 等）+ `.history-end` / `.history-label` / `.history-spinner` / `.history-retry` 的计算样式与文案/角色，断言 **主聊天 = 好友 = 群聊 JSON 全等**，并断言状态语义（loading 细字 spinner 非按钮；start/retention 两句文案；failed `role="button"` + 行内下划线「重试」），且全程无 `.fm-load-more-row` / `.fm-load-more`。
- 运行读数：4 组合全部 PASS，末行 `PASS history indicator unified across session kinds`（exit 0）。样例：亮色 loading 字号 12px / 字色 `#999`、spinner 14px `border-top rgb(139,142,150)`；end 11px `#bbb`、`padding-top 10px / padding-bottom 6px`；暗色 loading `#656870`、spinner `border rgb(40,43,51) / top rgb(123,126,136)`、end `#555860`；三会话逐字段相同。

## 4. 定向回归读数

| Spec | 读数 | 说明 |
|---|---|---|
| `tests/history-indicator-unify.spec.mjs` | 4/4 组合 PASS（390/1440 × 亮/暗） | 本批新增守卫 |
| `tests/history-end-retention-top.spec.mjs` | 8/8 PASS | 批 1 到底文案（retention / start / 无假 end）回归 |
| `tests/fm-scroll-top-autoload.spec.mjs` | 6/6 PASS | 含新 B1 失败行（`.history-loader[failed]` + `.history-end[role=button]` + `.history-retry`「重试」）与 B3 点行内重试成功 |
| `tests/fm-history-sparse-pagination.spec.mjs` | 3/3 PASS | 含新 FM3 共享到顶提示 |
| `tests/mobile-history-scrollup-stale-reconcile.spec.mjs` | 16/16 PASS（A0–A8、A4b、B0–B5） | 主聊天 scroll-up / 对账 / 失败面（读数 `label:"加载失败 · 重试"`） |
| `tests/history-pagination-failure-state.spec.mjs` | 4/4 PASS | 主聊天超时重试耗尽失败面与重试成功 |
| `tests/messages-reading-position.spec.mjs` | failures=0, records=24 | 滚到顶自动补页替代旧按钮点击后，阅读位置恢复全绿 |
| `tests/friend-chain-ui.spec.mjs` | T3a–T3e PASS；整体 EXIT 1 | 本批更新的 T3a/T3c/T3e/T7a 面向共享指示；但该 spec **批前基线已红**：T1d 同样失败（基线运行复现），T4 起被既有账号菜单遮挡/`c-a` 字符串 id 与新冷路径 `before=MAX_SAFE_INTEGER` 的 mock 漂移阻断（与本批无关），故 T7a 未到达。 |

未跑：`tests/history-loader-anchor.spec.mjs`（依赖 `:8765` visual-harness 常驻服务，按本批「隔离零端口、不占机器」约束未启动）；`tests/friend-chain-ui.spec.mjs` 用临时隔离静态服务（随机端口，跑完已终止）执行，未碰 `:6138`。

## 5. 差异清单（只列不修，供作者排优先级）

除历史指示外，好友/群聊面板与主聊天之间仍可见的差异：

| # | 面 | 主聊天现状（位置） | 好友 / 群聊现状（位置） |
|---|---|---|---|
| 1 | 消息行壳 / 气泡 | `.row` 全宽（`max-width:100%`，`margin: var(--ds-space-1h) 0`，入场 `fadeIn .2s`），`.bubble` 上限 `--ds-bubble-max-w` 80%（`css/chat.css:1516-1524, 1651-1658`；值 `css/design-system.css:310`） | `.row.fm-msg` 自身即 80% 列宽、`margin:0`、无入场动画；子 `.bubble` 占 100%（`css/friends.css:1128-1137`）；方向档 `.row.out/.in` 与主聊天共用（`css/chat.css:1524-1529`） |
| 2 | 时间戳 / footer | `.duration-badge` 共用壳；主聊天行 footer 皮肤含复制/收藏/撤回/待发/失败标（`css/chat.css:1550-1645, 2592-2623`） | 同一 `.duration-badge` 壳，但移动层有 `.fm-msg-time` 专属密度档（`css/friends.css:1529-1535`），群聊 Bot 行有 `.fm-msg-agent-bot` 身份槽（`css/friends.css:1470-1504`） |
| 3 | 日期分隔行 | 无独立日期行；日期/时间在每条 footer 的 `.duration-badge` 中（`css/chat.css:2592-2623`） | 跨天时插入居中 `.fm-day-sep.duration-badge` 一次性日期行（每月/每天只在首条前，`js/messages.js:6169-6173`；`css/friends.css:1148-1154`），当日消息 footer 只余时刻 |
| 4 | 顶栏 / 工具条 | 主窗顶栏 `#header`（标题/搜索/模型等，`css/chat.css:105-169`）+ 流内 `#top-overlays` 工具条带（`css/chat.css:3767-3777`；`index.html`） | 会话窗头 `.fm-modal-header` **离流悬浮 absolute**（头像/标题/搜索/更多/关闭，`js/messages.js:3414-3578`；`css/friends.css:865-940`）；消息流 `padding-top: var(--fm-head-clear)` 让位（`css/friends.css:829, 1090`）；群名/群设置入口可点（`js/messages.js:3500-3556`） |
| 5 | 回到底部 / 未读胶囊 | 共用 `createScrollPill` 与 `.scroll-new-pill`（`js/scrollPill.js:100`；`css/chat.css:5351-5398`）；宿主 `js/utils.js:3153-3182`，锚点 `#input-area`，未读来自 `rec.unreadRows` 视图状态 | 同一 `createScrollPill` / `.scroll-new-pill`（`js/messages.js:3713-3727`），锚点 `.fm-input-bar`；未读走 `fmUnread` 游标与服务端基线（`js/messages.js:6843-6850`）——形态已统一，仅宿主数据源不同 |
| 6 | 输入区 | `#input-area`（含 `#queue-bar` 队列条，`index.html:978-994`）；composer 与社交共用 `#input-bar, .fm-input-bar` 定义（`css/friends.css:2195-2213`） | 会话窗内悬浮 `.fm-input-bar`（`css/friends.css:2210-2213`），同一套 composer 定义；无主聊天 `#queue-bar` 队列条宿主（主聊天输入区上方可多出一条排队提示） |
| 7 | 空态 / 加载态 | 消息流内**无** `.fm-flow-status` 同款居中药丸（全仓仅 `js/messages.js` 产出）；冷加载由细字 `.history-loader` 承载 | 冷加载 `.fm-flow-status.loading[aria-busy]`「加载中…」 / 空态 `.fm-flow-status.empty`「暂无消息」，居中玻璃药丸（`js/messages.js:6461-6476`；`css/friends.css:1098-1107`） |
| 8 | 滚动条 | `#chat { scrollbar-width: none }`（`css/base.css:575-580`） | `.fm-flow { scrollbar-width: none }` + `::-webkit-scrollbar { display:none }`（`css/friends.css:1064-1076, 1092`）——两者均隐藏，仅 WebKit 伪元素写法多一条 |
| 9 | 群内发送者名 / 头像槽 | 主聊天无「气泡上方发送者名」行（身份由左右气泡归属表达） | 群聊入站行有 `.fm-msg-sender` 名称行（宽度取 `--msg-bubble-max-w` 78%，`css/friends.css:2720-2747`），好友窗无此行；设备窗另有描述编辑行（`js/messages.js:3672`） |

## 6. 截图

隔离零端口装置截取（390×844 手机亮色 / 1440×900 桌面亮色；不连 `:6138`）。拼图为三并排（主聊天 / 好友会话 / 群聊会话），caption 置于每张图下方，无贴线、穿字、重叠；图中浮在消息上的「回到底部」胶囊是应用原有悬浮件（改前/改后同款）。

改前对照（手机 390 亮色：左主聊天细字加载行，好友/群聊为按钮药丸「加载中...」）：

![改前手机亮色三并排对照](screenshots-1b/mobile-light-before-collage.png)

改后（手机 390 亮色：三种会话同一共享细字加载行）：

![改后手机亮色三并排](screenshots-1b/mobile-light-after-collage.png)

改后（桌面 1440 亮色：主聊天 / 好友 / 群聊同一共享加载行）：

![改后桌面1440亮色三并排](screenshots-1b/desktop-light-after-1440.png)
