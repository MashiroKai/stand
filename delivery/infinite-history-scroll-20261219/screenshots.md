# Screenshots — #5519 批 1（到底文案区分 / 假「没有更多」修复 / 社交滚顶自动加载）

## Viewport

- 手机：390 × 844，dpr 1，`isMobile+hasTouch`，iPhone UA；主聊天为 `body.mobile-layer` 且 `dockTo('chat')`。
- 桌面：1440 × 900，dpr 1。
- 主题：亮（`light`）/ 暗（`dark`）各一组，写入 `localStorage.nebflow_theme` 与 `documentElement.dataset.theme`。

## Scenario

四个场景 × 2 视口 × 2 主题 = 16 张；夹具均为隔离的零端口装置（Playwright `page.route` + `routeWebSocket` 离线喂帧，不连 `:6138`、不动主检出）。

| 场景 | 画面 | 断言的行为 |
|---|---|---|
| 01 滚顶加载中（`01-scroll-loading.png`） | 主聊天滚到顶、更早一页在途（`delayOlderMs=5000`），顶部 loader 显示「加载中...」 | 上滑到顶自动补页，加载中不显示到底面 |
| 02 真到最早（`02-true-start-end.png`） | `total=120` 翻到 `offset=0, hasMore=false`，顶部显示 `— 没有更多消息 —`（`data-nf-history-end="start"`） | 真到最早一条仍用旧文案 |
| 03 保留窗顶端（`03-retention-top-end.png`） | `total=1600` 翻到 `offset=0, hasMore=false`，顶部显示 `— 已到保留窗顶端 · 更早的消息需要归档接口 —`（`data-nf-history-end="retention"`） | 顶格保留窗不得冒充「没有更多」（#5317 B2 落地前诚实提示） |
| 04 社交滚顶自动加载（`04-social-autoload.png`） | 好友会话（mock seed 3 条更早 + 200 条最近），滚到顶自动发 `before=` 请求，按钮进入 disabled「加载中...」 | 手动按钮退为失败重试入口；正常路径滚顶自动补页 |

`before.png` / `after.png` 对照（手机 390 亮色、同一 1600 条数据集翻到保留窗顶端）：

- `before.png`（基线 `feat/base` @ `49792a288`，`git archive` 取出的 web 树）：顶部显示「— 没有更多消息 —」，把保留窗顶端冒充成真到顶。
- `after.png`（本分支 `7bfc04481`）：同一位置改为「— 已到保留窗顶端 · 更早的消息需要归档接口 —」。

![before 基线保留窗顶端显示 没有更多消息](before.png)

![after 本分支保留窗顶端诚提示](after.png)

## Fixture or command

```bash
# 截图脚本（隔离零端口装置：page.route 静态挂载 web + routeWebSocket 喂 historyPage；
# 仓库内副本 delivery/infinite-history-scroll-20261219/evidence/shoot.mjs）
node delivery/infinite-history-scroll-20261219/evidence/shoot.mjs
# 单组重拍：node shoot.mjs mobile,light    （参数：size,scheme[,scenario]）
# 基线 before.png：SHOOT_WEB=<49792a288 的 web 树> SHOOT_OUT=<tmp before-shots> \
#   node shoot.mjs mobile,light,retention
```

### 手机 · 亮

![mobile-light 01 滚顶加载中](screenshots/mobile/light/01-scroll-loading.png)

![mobile-light 02 真到最早](screenshots/mobile/light/02-true-start-end.png)

![mobile-light 03 保留窗顶端](screenshots/mobile/light/03-retention-top-end.png)

![mobile-light 04 社交滚顶自动加载](screenshots/mobile/light/04-social-autoload.png)

### 手机 · 暗

![mobile-dark 01 滚顶加载中](screenshots/mobile/dark/01-scroll-loading.png)

![mobile-dark 02 真到最早](screenshots/mobile/dark/02-true-start-end.png)

![mobile-dark 03 保留窗顶端](screenshots/mobile/dark/03-retention-top-end.png)

![mobile-dark 04 社交滚顶自动加载](screenshots/mobile/dark/04-social-autoload.png)

### 桌面 · 亮

![desktop-light 01 滚顶加载中](screenshots/desktop/light/01-scroll-loading.png)

![desktop-light 02 真到最早](screenshots/desktop/light/02-true-start-end.png)

![desktop-light 03 保留窗顶端](screenshots/desktop/light/03-retention-top-end.png)

![desktop-light 04 社交滚顶自动加载](screenshots/desktop/light/04-social-autoload.png)

### 桌面 · 暗

![desktop-dark 01 滚顶加载中](screenshots/desktop/dark/01-scroll-loading.png)

![desktop-dark 02 真到最早](screenshots/desktop/dark/02-true-start-end.png)

![desktop-dark 03 保留窗顶端](screenshots/desktop/dark/03-retention-top-end.png)

![desktop-dark 04 社交滚顶自动加载](screenshots/desktop/dark/04-social-autoload.png)

---

## 批 1b — 历史状态指示三会话统一对照

### Viewport

- 手机 390 × 844，dpr 1，`isMobile+hasTouch`，iPhone UA（`body.mobile-layer`，主聊天 `dockTo('chat')`）；亮色。
- 桌面 1440 × 900，dpr 1；亮色。
- 主题写入 `localStorage.nebflow_theme` 与 `documentElement.dataset.theme`。

### Scenario

三种会话（主聊天 / 好友会话 / 群聊会话）都停在「加载中」状态并排成一张拼图；改前对照用旧代码重拍（主聊天细字加载行，好友/群聊按钮药丸「加载中...」），改后用共享组件重拍（三者同一细字 spinner + 「加载中...」）。隔离零端口：静态文件与 API 走 `page.route`，WS 走 `routeWebSocket`，不连 `:6138`、不动主检出。

改前 · 手机 390 亮色（主聊天细字加载行 vs 好友/群聊按钮药丸「加载中...」）：

![批1b 改前手机390亮色三并排](screenshots-1b/mobile-light-before-collage.png)

改后 · 手机 390 亮色（三种会话同一共享细字加载行）：

![批1b 改后手机390亮色三并排](screenshots-1b/mobile-light-after-collage.png)

改后 · 桌面 1440 亮色（主聊天 / 好友 / 群聊同一共享细字加载行）：

![批1b 改后桌面1440亮色三并排](screenshots-1b/desktop-light-after-1440.png)

### Fixture or command

```bash
# 截图脚本（隔离零端口装置）：.stand/tmp/infinite-history-scroll-20261219/shoot1b.mjs
# 单张：node shoot1b.mjs single <main|friend|group> <mobile|desktop> light <out.png>
# 拼图：node shoot1b.mjs collage <size> light <out.png> <img1> <img2> <img3> <cap1> <cap2> <cap3>
# 样式一致性守卫：node tests/history-indicator-unify.spec.mjs
```

