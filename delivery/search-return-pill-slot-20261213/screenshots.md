# 截图说明 — 搜索跳转回跳胶囊独占唯一槽位（#4698 复核后续 · 批 B 返修）

## viewport

- before / after / rejected 三张均为桌面档 1440×900、`deviceScaleFactor=1`、`zh-CN`、亮色主题、无触屏；
  胶囊位于 `#main` 内、落位参照 `#input-area` 上缘（单槽独占 −12）。
- 手机档另附 375×812 实拍（`evidence/` 内 `s8-mobile-single-slot-375-light.png`）。

## scenario

- 场景 = 主会话 40 行夹具 → 搜索「胶囊夹具命中行 spf-hit-2f7」→ 点首条结果（跳转落地 + 闪击高亮 +
  「回到跳转前位置」胶囊出现）→ **离底期间到达一条真实助手消息**（未读计数档被唤起）。
- 三张图对应三种状态（同夹具、同命令、逐项对照）：
  - before（提交 `48026bbfb` 的组件）：搜索回跳胶囊被计数档压掉，槽位只剩「1 条未读」
    —— 作者报障的「槽位被占住」。
  - rejected（提交 `f5dce0408` 的双槽改法）：两枚**上下两行**同时显示 —— 作者 2026-12-13 复审否决：
    「显示消息条数的气泡以及回到底部的气泡，强制要求只能有一个，不能这样两行显示两个」。
  - after（本返修）：只有「回到跳转前位置」一枚，计数档（`data-unread=1`）就地让位不并列；
    用户滚离/点击回位后槽位交还给基础胶囊，任何时刻可见总数恒为 1。

## fixture or command

- 命令（before）：`git show 48026bbfb:src/main/resources/web/js/scrollPill.js > src/main/resources/web/js/scrollPill.js`（`searchReturnPill.js` 同法）
  后 `VIEWS=desktop node tests/scroll-pill-family.spec.mjs`（同一 worktree、同一 spec、同一夹具）。
- 命令（after）：`node tests/scroll-pill-family.spec.mjs`（全量；桌面 + 手机）。
- 夹具：`scroll-pill-family.spec.mjs` 自带的自足夹具 —— route 拦截静态文件 + 桩 `/api/sessions`、
  `/api/search/chat`（`indexGeneration` 字符串）、`/api/sessions/<id>/history`、`/api/neblink/status` +
  `fm_api_mock`；WS 桩回 `configData` / `sessionList` / `historyPage`（`status:'ok'` + `requestId` +
  `pageFingerprint`）。零后端、零端口、不碰宿主实例 `:6138`。
- 视图提取：桌面图来自 spec 的 `s4-single-slot-1440-light.png`（`page.screenshot` 整页）；
  手机图来自 `s8-mobile-single-slot-375-light.png`。

## 同批其它实拍（`evidence/` 目录，未入库）

| 文件 | 内容 |
|---|---|
| `s4-single-slot-1440-light.png` | 桌面 1440×900：唯一槽位 = 「回到跳转前位置」（= 本目录 after.png 同源） |
| `s7-latched-search-1440-light.png` | 桌面：`suppressReturn` 门闩在位 + 搜索胶囊独占唯一槽位 |
| `s8-mobile-single-slot-375-light.png` | 手机 375×812：唯一槽位 = 「回到跳转前位置」 |
