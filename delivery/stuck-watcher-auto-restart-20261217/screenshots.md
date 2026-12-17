# Screenshots — #5247 stuck 自动出口通知卡（stuckAutoNotice）

## Viewport

- 桌面端 `1280 × 800`（`before.png` / `after.png`，Chromium headless via Playwright，`locale=zh-CN`，浅色）。

## Scenario

- 同一夹具、同一组 WS 帧（`taskStuck(action=frozen)` + `stuckAutoNotice(kind=frozen)`，任务
  `build the widget`、工具 `Bash`、持续 `601s`、已自动重启 `2` 次、唤醒地址
  `delegate:delegate-auto-stuck-evidence`），主会话面聊天列共 3 条历史消息。
- `before.png`（基线 `64bec1aa4` 导出的 `src/main/resources/web`）：基线 `main.js` 没有
  `stuckAutoNotice` 处理器 ⇒ 帧被忽略，聊天列**无**任何通知卡（`noticeCards=0`）。
- `after.png`（本分支 web 树）：`main.js` 的 `onMessage('stuckAutoNotice')` 渲染
  `.row.notice > .notice-card.notice-info` 通知卡（`noticeCards=1`）+ info toast；卡片四要素齐：
  任务 / 卡住的工具调用 / 已自动重启次数 / 人工要做什么（唤醒 `delegate:<sid>` 或面板唤醒，或取消重派）。

## Fixture or command

```bash
# 基线 web 树导出（只读，不动主检出）
mkdir -p <tmp>/baseline-web
git archive 64bec1aa4 src/main/resources/web | tar -x -C <tmp>/baseline-web

# 同一脚本分别跑基线 web 与本分支 web（WS 帧桩，零后端）
CHATFACE_WEB_ROOT=<tmp>/baseline-web/src/main/resources/web \
  node tests/_stuck-auto-restart-evidence.mjs delivery/stuck-watcher-auto-restart-20261217/before.png
node tests/_stuck-auto-restart-evidence.mjs delivery/stuck-watcher-auto-restart-20261217/after.png
```

![before：基线 web 树忽略 stuckAutoNotice，聊天列无通知卡](before.png)

![after：本分支通知卡（任务 / 工具 / 重启次数 / 人工动作）](after.png)
