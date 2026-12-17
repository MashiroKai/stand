# 顶部胶囊分端规范 + CU/BU「查看」按需出现 + 乐观打开（#5102）

## What

### 后端（Scala：`liveView` 单点投影）
- `src/main/scala/nebflow/core/livesession/LiveSessionModels.scala`
  - 新增 `LiveViewTarget`（`:78`：kind/taskSessionId/deviceId/targetKey/generation/stableId/label/title/session/tabId/
    active/viewable/canObserve/connection/controller）与 `LiveViewProjection`（`:122`：`visible/count/kinds/targets`）
    及 `empty`（`:129`）+ 两个 Encoder。
- `src/main/scala/nebflow/core/livesession/LiveSessionRegistry.scala`
  - 构造器增活跃 TTL：`cuActiveTtlMs = 90_000L` / `buActiveTtlMs = 120_000L`（`:14-15`）；`TargetSlot` 增 `lastActiveAtMs`。
  - `registerTarget(..., touchActive: Boolean = true)`：轮询登记传 `false` 不刷活跃钟；`activeTtlMs/isSlotActive`（`:131-135`）。
  - `touchActive`（`:141`）、`touchByPrefix(kind, session, device, prefix)`（`:159`：浏览器动词一次刷新该浏览器会话全部页签，原地命中不增条）。
  - 失效路径：`invalidateSlot`（`:181`）/`invalidateByTargetKey`（`:196`）/`invalidateByTargetPrefix`（`:205`）/
    `invalidateForTaskSession`（`:214`）。
  - `liveViewForOwner(owner, taskSessionFilter)`（`:294`）：按归属 + 会话过滤、按身份键去重、
    `active = isSlotActive || 在途 AskHost 请求 || inFlightWrites`、`viewable = canObserve && connection=='live'`，
    输出 `visible = targets.exists(active && viewable)`、`count`、`kinds`、`targets`。
- `src/main/scala/nebflow/core/livesession/LiveSessions.scala`：新增 `invalidateBrowserTab` / `invalidateBrowserSession`。
- 新文件 `src/main/scala/nebflow/core/tools/BrowserSessionTarget.scala`：`touchFor/touchBestEffort` ——
  先 `touchByPrefix(Bu, session, device, "$session:")`，无命中则按 `BrowserSessions.livePageTargets` 补登记（`touchActive = true`）。
- 活跃刷新接入：`DesktopObserveTools.scala` / `DesktopWriteTools.scala`（CU 动词前后 `CuSessionTarget.registerBestEffort`）、
  `BrowserTools.scala`（BU 动词前后 `BrowserSessionTarget.touchBestEffort`）。
- 清理接入 `BrowserSessions.scala`：close / ensure dead / tabsOpen evict / tabsClose / closeCanvasTab 各路径
  `invalidateByTargetKey` / `invalidateByTargetPrefix` / `invalidateBrowserTab` / `invalidateBrowserSession`。
- `src/main/scala/nebflow/gateway/WebSocketRoutes.scala`：未授权 `liveSessionsResult` 也带
  `liveView = LiveViewProjection.empty`（`:2433`）；BU 轮询 `registerTarget` 传 `touchActive = false`（`:2486`）；
  成功响应加 `"liveView"`（`:2502`）。
- `src/test/scala/nebflow/core/livesession/LiveSessionRegistrySpec.scala`：追加 2 个 spec（TTL/touch/invalidate；
  BU 前缀刷新聚合/失效/`invalidateForTaskSession`）。

### 前端（胶囊分端 + 按需出现 + 选择层 + 乐观打开）
- `src/main/resources/web/index.html`：桌面 bot 胶囊 3 个常驻按钮加 `data-pill-item` / `data-pill-priority`
  （search=3、auto-tasks=4、bg-agents=2）。
- `src/main/resources/web/js/mobile/chatChrome.js`：手机 bot/temp 胶囊登记三/二项；模块级 `liveViewVisible`；
  `applyMobileLiveViewYield()` 让 `auto-tasks` 在 live-view 可见时 `hidden`；监听 `window 'nf:live-view-state'`。
- `src/main/resources/web/css/botMode.css`：删除设备无关 `nth-child` 截断（改 `[hidden]`）；live-view 按钮 +
  复用 `.bot-pill-badge` 的活跃圆点（`.live-watch-dot`）/ 计数徽标（`.live-watch-count`）；手机底部面板
  `body.mobile-layer .session-live-watch-sheet`（复用 `.live-sessions-backdrop` 定位基座 + `flex-direction: column`、
  实底 `--ds-surface`、`max-height: 72vh`）；面板打开时 `body.live-watch-sheet-open` 隐藏底层顶部胶囊；
  reduced-motion / 焦点环 / 失活置灰。
- `src/main/resources/web/css/chat.css`：`#bg-dropdown > #live-sessions-entry-btn` 流程行右对齐（非绝对定位，零新增 floating）。
- `src/main/resources/web/js/botMode.js`：`initBotTopbarPill` 注释更新分端规范（无端判定）。
- `src/main/resources/web/js/main/sessionLiveWatch.js`（重写，~584 行）：
  - 按钮 `#session-live-watch-btn` class `bot-pill-btn session-live-watch-btn`，`data-pill-item="live-view"`、
    `data-pill-priority="1"`，子节点 glyph / `bot-pill-badge live-watch-dot` / `bot-pill-badge live-watch-count`，无 disabled。
  - `applyProjection`（`:211`）：按身份键去重、S4 宽限（空轮询连续 2 次且 >5s 才隐藏）、dispatch `nf:live-view-state`；
    `onDisconnect` 立即隐藏（fail-closed）；轮询 `POLL_MS=1000`，`toolStart(0ms)` / `toolEnd(200ms)` 探测触发。
  - `placeButton`（`:270`）占最左位；`renderButton`（`:297`）aria-label 含数量、`aria-haspopup` 分端。
  - `renderSelection`（`:402`）：桌面 `.stand-select-menu session-live-watch-menu`（role=menu）/ 手机 `mobileSheetBack`
    底部面板（返回钮 + 标题胶囊）；键盘 ↑↓ / Enter / Escape；失活行置灰 + 「已失活」。
  - 点击（`:481 openTarget`）：单目标直达（`background:false, optimistic:true`）；CU 固定槽签键
    `cu-watch:${sid}:${device}:${targetKey}`（`:495`，无 `@generation`）；BU `browser-watch:${sid}:${session}:${tabId}`（`:502`）。
  - `requestCuTarget`（`:511`）/`requestBuWatch`（`:529`）：先 `import('../canvas.js').then(c => c.focusWatchTab(tabKey))`
    实现乐观开签（已 live 幂等聚焦）。
- `src/main/resources/web/js/main/liveSessions.js`：`currentLiveView()` / `setBrowserWatchOpener`；`liveSessionsResult`
  保存 `liveView` 并 dispatch `nf:live-view-state`；`requestCuWatchTicket` 乐观打开（`openOptimisticWatchTab` →
  `openWorkspaceItem`，失败 `failWatchTab` + toast + retry）；空态文案 `liveSessions.entryEmpty`。
- `src/main/resources/web/js/main/bgAgents.js`：`#live-sessions-entry-btn` 单实例复用（class `nf-ic-btn nf-ic-key
  live-sessions-entry-btn`，不再用 `bg-watch-btn`），宿主 `#bg-dropdown`，`hidden = !currentLiveView().visible`，
  监听 `nf:live-view-state` 同步；`requestBrowserWatchTicketBackground(..., opts)` 乐观打开/BU 失败重试/幂等；
  `setBrowserWatchOpener` 注册。
- `src/main/resources/web/js/canvas.js`：新增 `openOptimisticWatchTab({id,itemType,title})`（`:3418`，先开占位签 +
  `renderProgressPane`「加载中」）、`focusWatchTab(id)`（`:3440`）、`failWatchTab(id,message,onRetry)`（`:3449`，
  占位签内 `renderProgressFailure` + 重试）；`entry._watchPending/_watchState/_watchTicket` + `paneEl.dataset.liveWatchState`。
- `src/main/resources/web/js/viewers/cuWatch.js`：签键去 `@generation`；`openCuWorkspaceTab` 已存在签幂等/替换并写
  `_watchState='live'`；失活/断开文案 `liveSessions.lastFrameArchive`。
- `src/main/resources/web/js/viewers/browserTakeover.js`：`browser-watch` 已存在签幂等聚焦并写 `_watchState='live'`；
  disconnected 横幅 watch 分支用 `liveSessions.lastFrameArchive || browserWatch.bannerDisconnected`。
- `src/main/resources/web/js/locales/zh-CN.js` / `en.js`：`liveSessions.entryEmpty` 改「今天没有正在运行的可看现场。/
  No live sessions running today.」；新增 `liveSessions.viewLabel/sheetTitle/openingWatch/watchFailed/inactive/
  lastFrameArchive/readonlyTag/more`、`cuWatch.tabTitle`。

### 规范 / 门禁 / 测试
- 新文件 `design-language/references/frontend/top-pill-spec.md`（Obsidian frontmatter + wikilink；§1 分端规则/优先级/
  禁止子序号截断、§2 liveView 投影/TTL/清理/状态机/乐观打开、§3 交互动效无障碍、§4 S1–S5 门禁表）。
- 新文件 `scripts/check-top-pill-device.mjs`（导出 `runTopPillDeviceAudit` + CLI；S1/S2/S3/S5）与
  `scripts/tests/check-top-pill-device.test.mjs`（3 tests：真仓 PASS、最小合规夹具 PASS、反例四类红）。
- `scripts/run-checks.mjs`：action-pill-group 之后注册 `nodeCheck('top-pill-device', 'check-top-pill-device', ['static','frontend'])`。
- `package.json`：`check:top-pill-device` 串接单测；`lint:tools` 列表加入 `scripts/check-top-pill-device.mjs`。
- `scripts/check-ui-kit.mjs`、`design-language/references/frontend/ui-kit-spec.md`、`action-pill-group-spec.md`：
  措辞同步引用 [[top-pill-spec]]。
- `tests/top-pill-live-view.spec.mjs`（新，6 tests：桌面 1440 分端/按需/选择层键盘/面板头入口；桌面 1024 允许 4 枚；
  手机 390 硬上限 3 + 让位 + 底部面板 + 48px 几何；乐观打开加载→实时 / 失败态+重试；BU 乐观打开+末帧横幅；
  全局面板头入口按需显隐）。
- `tests/bot-topbar-pill-and-status.spec.mjs`：桌面/手机断言更新为登记表口径。

## Why

- 作者口径：「顶部胶囊只有三个是手机端要求；电脑端可以多一点。CU/BU 的『查看』一定是这两个场景正在工作、正在调用时的
  实时显示，不是每次调用都创建一个入口；有可查看的实时入口出现时才显示。」
- 实现前：顶部胶囊用设备无关的 `nth-child(n+4){display:none}` 截断（桌面也被砍到 3 枚）；CU/BU 没有统一
  「正在工作」投影，`#live-sessions-entry-btn` 恒显为灰钮占位、`live-view` 入口不存在；「查看」点击后要等
  ticket/实时通道就绪才开签，期间无反馈，失败只有 toast 无占位。
- 本批补上作者 08:42 的补充需求：点击「查看」像文档打开一样「乐观打开」——立即开 Canvas 标签页（加载占位），
  随后填充实时画面；失败给出明确失败态 + 重试，不留空白页。

## Impact

- 正向：桌面胶囊在 CU/BU 活跃时按需出现 1 枚「现场查看」（最左 + 徽标/圆点），空闲不渲染；手机端恒 ≤3（活跃时 P4 自动任务
  让位，不新增第 4 枚）；全局入口 `#live-sessions-entry-btn` 与 `liveView.visible` 同源显隐；「查看」点击即时反馈
  （占位签 → 实时画面 / 明确失败 + 重试）；目标关闭/TTL 到期/断线/会话终态有 ≤3s 内的确定退出与失活文案
  （「已失活 · 末帧存档（非直播）」，不冒充直播）。
- 兼容性：`liveSessionsResult` 新增 `liveView` 字段（加性）；`registerTarget` 增带默认值的 `touchActive` 参数；
  CU 查看签键去掉 `@generation`（每目标固定槽，代次变化替换旧签）；旧 `sessions`/`capabilities` 字段语义不变。
- 未改动：生产服务未重启、未 push、未 tag；非 bot/temp 会话顶部胶囊；电脑端 >5 枚「更多」浮层（规格预留，当前 4 项内不触发）。
