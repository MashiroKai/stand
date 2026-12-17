# Screenshots — #5140 已删除会话进归档面板 + 7 天 TTL

## Viewport

- Desktop 1280 × 800, dpr 1, dark colorScheme（消息面板 → 归档面板）。

## Scenario

- 初始会话：`main-1`（Nebula）、`bot-sess-b1`（已归档 bot 会话）、`temp-1`（临时会话）。
- 已删除列表：`del-temp-1`（1 天前删除 → 剩余 6 天）、`del-bot-1`（临近 TTL → 剩余 6 小时）。
- `before.png`（基线 feat/base `4f59b62b4`）：归档面板只有已归档会话 + 旧空态，没有「已删除」区。
- `after.png`（本分支）：归档面板底部出现「已删除」区，列出已删除会话、剩余时间与「恢复」按钮；
  已归档行在上、已删除区在列表最底部。
- `after-confirm.png`（本分支）：删除临时会话的确认弹窗，说明「会话移至归档面板『已删除』，
  7 天内可恢复，到期后永久删除。」
- `after-en.png`（本分支）：切换英文 locale 后显示 "Recently Deleted" / "N days left" / "Restore"。

## Fixture or command

```bash
# before：基线 base 检出（只读）web 资源
PLAYWRIGHT_BROWSERS_PATH=D:/stand-cache/playwright \
  node .stand/tmp/conv-delete-archive-ttl-20261217/before-shot.mjs

# after：本分支，自包含 mock server + Playwright（含恢复/删除/软删/英文 locale 断言）
PLAYWRIGHT_BROWSERS_PATH=D:/stand-cache/playwright \
  node tests/session-delete-trash-archive.spec.mjs
```

![before](before.png)

![after](after.png)

![after-confirm](after-confirm.png)

![after-en](after-en.png)
