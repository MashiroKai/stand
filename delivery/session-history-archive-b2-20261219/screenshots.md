# Screenshots

## Viewport

- 1440×900 桌面亮色/暗色；390×844 手机亮色/暗色（`isMobile` + `navigateTo('chat')`）。
- 对比图 `before.png`（基线 #5496 提交 `660c27716a7a2e65f012e24faff40fe2fbe0ed05` 的 web）与 `after.png`（本分支），同为 1440×900 亮色、同一夹具与滚动到顶场景。

## Scenario

- 夹具：会话总消息 16 条（`total=16`）；初始帧为活跃窗口 10 条（`offset=6`，`hasMore=true`，`archivedCount=6`，`windowBaseOrdinal=6`，`lostBefore=5`）；用户上滑到顶后补页返回归档 6 条（`offset=0`，`hasMore=false`，`lostBefore=5`）。
- 断言画面：顶部到顶告知「更早的 5 条已无法恢复」/ 淡分隔「以下来自历史归档」/ 归档 6 条（`data-nf-archive="1"`）后窗口行；基线画面到顶仅「— 没有更多消息 —」，无归档分隔与归档行。

### 1440 亮色：before

![1440 light before](before.png)

### 1440 亮色：after

![1440 light after](after.png)

### 390 亮色

![390 light](figs/screenshots-archive-390-light.png)

### 390 暗色

![390 dark](figs/screenshots-archive-390-dark.png)

### 1440 暗色

![1440 dark](figs/screenshots-archive-1440-dark.png)

（1440 亮色 after 见上方 `after.png`，与 `figs/screenshots-archive-1440-light.png` 同一张。）

## Fixture or command

- 定向前端 spec：`node tests/session-history-archive.spec.mjs`（14 断言：三态到顶文案 S1、跨归档/窗口边界补页与唯一分隔 S2、未知形态字段消费与初始帧 S3）。
- 截图脚本：`node tests/session-history-archive-shots.mjs`（visual-harness `createSession`；`/api/nf-authcheck` 204、`/api/plugins` 200 空列表桩；输出 `archive-390-light.png`、`archive-390-dark.png`、`archive-1440-light.png`、`archive-1440-dark.png`）。
- 基线对比：用 `git archive 660c27716 src/main/resources/web | tar -x` 提取基线 web 到 `.stand/tmp/session-history-archive-b2-20261219/baseline-web`，设置 `NEBFLOW_WEB_ROOT` 指向基线 `src/main/resources/web` 后运行同一截图脚本，输出到 `baseline-shots/`（`divider=false`、`archiveRows=0`、`endText=— 没有更多消息 —`）。
- 运行环境：Windows 11，本地 Playwright/visual-harness，无生产数据触碰。
