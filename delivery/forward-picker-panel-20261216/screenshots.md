# 转发选会话弹窗 · 面板设计标准对齐（#4958）截图证据

## Viewport

- 手机端：`390 x 844`（触屏手机层 `body.mobile-layer`，亮色 / 暗色）。
- 电脑端：`1440 x 900`（桌面层，亮色 / 暗色）。

## Scenario

- **before.png / after.png**：手机端亮色，消息页 → 会话 → 长按/右键「转发」打开的选会话全屏弹窗。  
  改前 = 流内实底顶栏；改后 = 共享左上悬浮返回钮（`.mfs-back.g2-fab`，即取消出口）+ 居中玻璃标题胶囊「选择聊天」（`mobile-panel-capsule nf-glass`），弹窗体通顶滚动，搜索框与会话行从胶囊下方开始。
- **before-desktop-picker.png / after-desktop-picker.png**：桌面端亮色 1440，440 居中实底模态；改后顶栏无底部分隔线，标题走面板标题三令牌（15/600/21），搜索框复用 `.sf-field`，会话行对齐消息页行族。
- **before-desktop-confirm.png / after-desktop-confirm.png**：桌面端亮色确认卡。改后发送键 = `createUiButton(primary)` 蓝宝石蓝底白字，取消键 = 次级描边；标题走 T7 三令牌。
- **before-mobile-dark-confirm.png / after-mobile-dark-confirm.png**：手机端暗色确认卡（单条消息）。改后按钮/文字/底色全部走设计令牌，修复旧版白底黑字按钮；卡片限高 `100dvh - 安全区` 内滚。
- **before-desktop-multimode.png / after-desktop-multimode.png**：桌面端多选 2 条消息的确认卡。改后模式切换条 = 共享分段切换条 `createUiSegmentedBar`（`.ui-seg-bar[role=radiogroup]` + `aria-checked`），逐条/合并选中态与键盘方向键由组件单源承担。
- 交互断言补充（无独立截图，由 `tests/forward-picker.spec.mjs` 覆盖）：目标行 `aria-selected="true"` 选中态底色 `--color-frame-active`；确认卡关闭后清除；手机层无 `.nf-fwd-header` 实底横条、返回钮 48×48 且位于左上安全区、标题胶囊文本「选择聊天」、dialog `padding-top >= 72px` 与内部滚动；暗色发送键类名 `.ui-btn-primary`、蓝底白字。

## Fixture or command

隔离环境（不连生产 6138、不写 `D:\stand-data`），在 worktree `forward-picker-panel-20261216` 内执行：

```bash
# 改前（基线提交 0835cbd7539d516d4eaaba5cb5328344a0506506）录屏：
STAND_HOME=D:/stand/stand/.stand/tmp/forward-picker-panel-20261216/stand-home-baseline \
  node tests/forward-picker.spec.mjs --record D:/stand/stand/.stand/tmp/forward-picker-panel-20261216/before-shots

# 改后录屏（本批工作树，82/82 断言通过）：
STAND_HOME=D:/stand/stand/.stand/tmp/forward-picker-panel-20261216/stand-home \
  node tests/forward-picker.spec.mjs --record D:/stand/stand/.stand/tmp/forward-picker-panel-20261216/after-shots
```

- 固件：spec 内置 stub API（`/api/conversations`、`/api/friends`、`/api/bots`、`/api/groups`、`/api/neblink/status`），固定时钟 `2026-12-09 22:30`。
- 截图由 Playwright `page.screenshot({ fullPage: false })` 在真实 Chromium 中生成。
