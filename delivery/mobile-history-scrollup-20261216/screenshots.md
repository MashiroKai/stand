# 手机端上滑刷不出历史消息（复发）— 交付截图

## Viewport

- Playwright 移动上下文：`viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true`（Chromium headless）
- 页面：`src/main/resources/web` 源树经 `page.route('**/*')` 提供，WebSocket 用 `page.routeWebSocket(/\/ws/)` 桩（真实服务端帧形状）

## Scenario

同一场景、同一真实会话数据（「研究思路演变」，`0394ddc4-20c4-4541-9277-4646fe71121d`，共 262 条）下，暖缓存重开 + 对账请求（`getHistory` 带 `knownFingerprint`）丢帧：

1. boot 首次打开会话，服务端返回真实尾页 20 条（242..261，131,383 字节）。
2. 模拟重开会话（`resetChatForActiveSession()` 命中内存缓存），前端发出带 `knownFingerprint` 的对账 `getHistory`（`hp-*`）；桩**静默丢弃**该帧（对应线上 WS 出站队列溢出 `WebSocket outbound overflow ... evicted=4562` / 通道 15s 超时 502 的丢帧或迟到）。
3. 等待前端请求超时（`__NF_HISTORY_TIMEOUT_MS=600`）。
4. 用户上滑到顶（令 `#chat.scrollTop = 0` 并触发滚动事件）。

- `before.png`（基线 `historyPagination.js`）：超时只清 `activeRequestId/loading`，不清 `pendingInitialLoad/pendingReconcile`；两个标志永久残留，`_primScrollGate` 永不再发补页 `getHistory`。画面停留在卡顶死态：顶部大片空白，仅可见尾页 21:50 / 21:52 / 21:53 与「阶段七」卡片，出现「回到底部」浮钮 —— 与作者手机截图（D:\stand-data\uploads\...\IMG_2643.png）状态一致。
- `after.png`（修复后 `historyPagination.js`）：超时放弃（无重试可排）时一并释放 `pendingInitialLoad/pendingReconcile`；上滑触发补页请求（`beforeIndex=242`），真实旧页（0..241）挂载完成后停在旧页顶部，可见更早的真实历史消息（关于 Veto/SiPM/漏斗光导的旧回答），「回到底部」浮钮仍在。

## Fixture or command

- 正式回归 e2e：`node tests/mobile-history-scrollup-stale-reconcile.spec.mjs`（先红后绿：修前 FAILED (5)，修后全 PASS；覆盖场景 A 暖缓存重开与场景 B 冷重载 IDB 回填两条腿）
- 真实尾页夹具：`tests/fixtures/mobile-history-scrollup/tail20.json`（真实会话 0394ddc4-20c4-4541-9277-4646fe71121d 索引 242..261 的 20 条，131,383 字节；旧页 0..241 在 e2e 中合成 `SYN_OLDER_i`）
- 截图脚本（本次两图由同一脚本的两个模式生成，仅切换 `historyPagination.js` 为基线/修复版）：`D:\stand\stand\.stand\tmp\mobile-history-scrollup-20261216\delivery-shots.mjs`
  - `node .stand/tmp/mobile-history-scrollup-20261216/delivery-shots.mjs before .stand/tmp/mobile-history-scrollup-20261216/delivery/before.png`
  - `node .stand/tmp/mobile-history-scrollup-20261216/delivery-shots.mjs after .stand/tmp/mobile-history-scrollup-20261216/delivery/after.png`
- 真实会话数据（只读）：`D:\stand-data\sessions\0394ddc4-20c4-4541-9277-4646fe71121d.ui.json`
- 基线 `historyPagination.js`：`git show e0852f423:src/main/resources/web/js/chat/historyPagination.js`
