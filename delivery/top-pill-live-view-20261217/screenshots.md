# Screenshots — 顶部胶囊分端 + CU/BU「查看」按需出现 + 乐观打开（#5102）

## Viewport

- 电脑端：`1440 × 900`（`before.png` / `after.png`、`optimistic-loading.png`、`optimistic-failed.png`）。
- 手机端：`390 × 844`（`hasTouch: true`, `isMobile: true`，`mobile-after.png`、`mobile-multi-sheet.png`）。
- 静态 Playwright 断言另覆盖 `1024 × 900`（电脑端同样允许 4 枚）。

## Scenario

- 夹具与 `tests/top-pill-live-view.spec.mjs` 同一套 boot mock：bot 会话 `Research Bot A`（`bot-sess-bot-a`），
  `liveSessionsResult.liveView` 由 mock 按目标身份键去重后投影（CU 目标 `记事本 · 会议纪要.txt` / BU 目标 `论文检索页`）。
- `before.png`（基线 `d0d921f33` 的 `src/main/resources/web`）：CU 目标活跃（`toolStart desktop_click`）时，
  顶部胶囊仍只有 3 枚常驻项（搜索 / 自动任务 / 后台智能体），没有现场查看入口，也没有 `liveView` 投影。
- `after.png`（本分支）：同一 bot 会话、同一活跃 CU 目标 ⇒ 桌面胶囊 4 枚，最左新增现场查看按钮
  `#session-live-watch-btn[data-pill-item="live-view"]`（带活跃圆点 / 计数徽标），空闲时该按钮不渲染。
- `mobile-after.png`：手机端活跃时仍为 3 枚（硬上限）—— live-view 占 1 槽，P4 自动任务让位（`hidden`）。
- `mobile-multi-sheet.png`：手机端多目标（CU + BU 各 1）点击「查看」→ 底部面板（暗遮罩、返回钮 + 标题胶囊
  「本会话现场（2）」、两行目标 +「只读」标记），底层顶部胶囊让位隐藏。
- `optimistic-loading.png`：桌面点击「查看」后**立即**开签，Canvas 标签页「记事本 · 会议纪要.txt」显示
  「正在打开现场…」加载占位（ticket 尚未返回）。
- `optimistic-failed.png`：mock 令 ticket 返回错误（`TARGET_GONE`）⇒ 占位签内明确失败态
  「打开失败 — 目标窗口已关闭或不存在」+「重试」按钮，并 toast；不是空白页。

## Fixture or command

```bash
# 运行时合同（6 个用例；同时把 01–10 号证据截图写入 .stand/tmp/<wt>/evidence/）
npx playwright test tests/top-pill-live-view.spec.mjs tests/bot-topbar-pill-and-status.spec.mjs

# before.png：从基线提交提取只读 web 资源后，用同一 boot mock 截图
git archive d0d921f33 src/main/resources/web | tar -x -C .stand/tmp/<capture>/base-web
node .stand/tmp/<capture>/capture-before.mjs
```

![before](before.png)

![after](after.png)

![mobile-after](mobile-after.png)

![mobile-multi-sheet](mobile-multi-sheet.png)

![optimistic-loading](optimistic-loading.png)

![optimistic-failed](optimistic-failed.png)
