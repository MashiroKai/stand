# Screenshots — #5173 归档面板侧边栏标题排版异常

## Viewport

- Desktop 1280 × 800, dpr 1, dark colorScheme（消息面板 → 归档面板）。

## Scenario

- 初始会话：`main-1`（Nebula）、`bot-sess-b1`（已归档 bot 会话）、`temp-1`（临时会话）。
- 已删除列表：`del-temp-1`（剩余 6 天）、`del-bot-1`（剩余 6 小时）。
- 同一夹具、同一视口、同一测试脚本；仅 `botMode.css` 的归档面板标题胶囊规则不同。
- `before.png`（基线 feat/base `2380b67f1`）：胶囊 `max-width: calc(100% - 128px)` 仅 78px，
  `white-space: normal` 把「已归档会话」挤成 3 行竖排，溢出 40px 胶囊。
- `after.png`（本分支）：胶囊改为单行（`white-space: nowrap`）、`max-width: calc(100% - 104px)`、
  左右内垫 8px ⇒ 实测 93×40px、文本 1 行、91/91 无横向截断，与返回钮间距 4.5px（不与返回钮重叠）。

## Fixture or command

```bash
# 同一自包含 mock server + Playwright 测试；before = 基线 CSS，after = 本分支
EVIDENCE_DIR=D:/stand/stand/.stand/tmp/5173-archive-header-title-wrap-20261217/evidence/before \
  node tests/session-delete-trash-archive.spec.mjs   # 基线（断言红，取证前先拍图）
EVIDENCE_DIR=D:/stand/stand/.stand/tmp/5173-archive-header-title-wrap-20261217/evidence/after \
  node tests/session-delete-trash-archive.spec.mjs   # 本分支 21/21 PASS
```

![before](before.png)

![after](after.png)
