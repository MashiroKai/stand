# 截图说明 — 搜索跳转回跳胶囊与同族胶囊共存（#4698 复核后续 · 批 B）

## viewport

- before / after 两张均为桌面档 1440×900、`deviceScaleFactor=1`、`zh-CN`、亮色主题、无触屏；
  胶囊位于 `#main` 内、落位参照 `#input-area` 上缘（基础槽 −12、堆叠槽 −52）。
- 手机档另附 375×812 共存实拍（同批 `evidence/` 内，见下表）。

## scenario

- 场景 = 主会话 40 行夹具 → 搜索「胶囊夹具命中行 spf-hit-2f7」→ 点首条结果（跳转落地 + 闪击高亮 +
  「回到跳转前位置」胶囊出现）→ **离底期间到达一条真实助手消息**（未读计数档被唤起）。
- 差异点（同夹具同命令逐项对照）：
  - before（提交 `48026bbfb` 的 `js/scrollPill.js`）：搜索回跳胶囊被整枚收起
    （`{"baseVisible":true,"srVisible":false,"srState":"anchor","distBottom":914}`），槽位只剩「1 条未读」——
    这就是作者报障的「槽位被占住」。
  - after（分支 `fix/search-return-pill-slot-20261213`）：两枚同族胶囊同时在場、零重叠，
    「回到跳转前位置」在基础槽上方恰一格（`{"overlapPx":0,"gapPx":12,"srGapToAnchor":52,"baseGapToAnchor":12,"baseVisibleCount":1}`）。

## fixture or command

- 命令（before）：`git show 48026bbfb:src/main/resources/web/js/scrollPill.js > src/main/resources/web/js/scrollPill.js`
  后 `VIEWS=desktop node tests/scroll-pill-family.spec.mjs`（同一 worktree、同一 spec、同一夹具）。
- 命令（after）：`node tests/scroll-pill-family.spec.mjs`（全量；桌面 + 手机）。
- 夹具：`scroll-pill-family.spec.mjs` 自带的自足夹具 —— route 拦截静态文件 + 桩 `/api/sessions`、
  `/api/search/chat`（`indexGeneration` 字符串）、`/api/sessions/<id>/history`、`/api/neblink/status` +
  `fm_api_mock`；WS 桩回 `configData` / `sessionList` / `historyPage`（`status:'ok'` + `requestId` +
  `pageFingerprint`）。零后端、零端口、不碰宿主实例 `:6138`。
- 视图提取（两图均来自 spec 内 `s4-coexist-1440-light.png`，`page.screenshot` 整页）。

## 同批其它实拍（`evidence/` 目录，未入库）

| 文件 | 内容 |
|---|---|
| `s4-coexist-1440-light.png` | 桌面 1440×900 共存态（= 本目录 after.png 同源） |
| `s4-search-1440-light.png` | 桌面：搜索回跳胶囊独占槽位（基础槽空） |
| `s7-latched-search-1440-light.png` | 桌面：`suppressReturn` 门闩在位 + 搜索回跳胶囊独占槽位 |
| `s8-mobile-search-coexist-375-light.png` | 手机 375×812：两枚共存、零重叠、恰上抬一格 |
