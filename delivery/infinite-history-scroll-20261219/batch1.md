# #5519 批 1 交付 — 前端诚实化 + 社交滚顶自动加载 + 回归固化

- 分支：`feat/infinite-history-scroll-20261219`（基线 `feat/base` @ `49792a288`）
- worktree：`.stand/worktrees/infinite-history-scroll-20261219`
- 提交：
  - `7bfc04481` — `fix(web): #5519 批1 到底文案区分/假「没有更多」修复/社交滚顶自动加载`
  - `c9cb3a36f` — `test(web): #5519 批1 回归 spec`
  - 交付文档/截图提交见本目录 `git log` 最新一条
- 约束：未 push、未合并、未 amend、未动主检出；未连 `:6138`；未跑全量门；未触碰任务书禁止文件（Scala 路由/存储/搜索/`ws.js`/`events.js`/`mobileLayer.css`/媒体接口/app 壳）。验收全部使用隔离零端口装置（Playwright `page.route` + `routeWebSocket`）。

---

## 一、三项裁定落实

| 裁定 | 落实 |
|---|---|
| ① 不等 #5317 B2，批 1 只依赖现有接口 | 主聊天到顶提示按现有帧字段 `total/offset/hasMore` 判定；`total >= 1600`（后端 `MaxStoredUiMessages` 缺省保留窗）时视为保留窗顶端，提示「更早的消息需要归档接口」；不新增接口、不改 Scala |
| ② 假「没有更多」小修纳入批 1 | 删除 `main.js` `onDone` 中「零行 + `hasMore` ⇒ `showHistoryEnd()`」分支；初载 rAF 分支改为只在 `!hasMore && offset===0 && total>0` 时显示；`hasMore=true` 的零行页（全隐藏/零痕迹系统行）不再假到底 |
| ③ `:6138` 不碰 | 全部测试/截图走隔离装置，未连接、未重启 `:6138` |

## 二、改动文件

| 文件 | 改动 | 关键位置 |
|---|---|---|
| `src/main/resources/web/js/chat/historyPagination.js` | 新增 `HISTORY_RETENTION_WINDOW = 1600`、`historyEndKind(total)`（`>=1600 → 'retention'`，否则 `'start'`） | L18、L21-23 |
| `src/main/resources/web/js/main/historyIndicators.js` | `showHistoryEndIn(chat, total)` / `showHistoryEnd(total)` 按 kind 选文案，写 `data-nf-history-end`；不传 total 保持旧文案 | L104-117、L150-152 |
| `src/main/resources/web/js/locales/zh-CN.js` | 新增 `'chat.historyRetentionTop': '— 已到保留窗顶端 · 更早的消息需要归档接口 —'` | L2157 |
| `src/main/resources/web/js/locales/en.js` | 新增 `'chat.historyRetentionTop': '— Retention window top · Earlier messages require the archive interface —'` | L2207 |
| `src/main/resources/web/js/main.js` | 初载 rAF / `!fresh.length` / `onBuilt` / `onDone` / `historyAnchorResult` 各分支：更新 `view.pagination.total`、透传 `total` 给 `showHistoryEnd`；**删除** `onDone` 假到底分支 | L2949-2952、L3006-3007、L3045、L3058、L3068-3072、L3132、L3157-3159 |
| `src/main/resources/web/js/messages.js` | 社交滚顶自动加载：`AUTO_LOAD_TOP_PX=160`、`historyLoadFailed` 失败闸；scroll 回调调 `fmMaybeAutoLoadOlderOnTop()`；按钮 click 改为清闸后重试；失败置闸停自动、成功清闸；换会话复位 | L476-479、L3684、L6612-6616、L6631-6636、L6712、L6716 |
| `tests/history-end-retention-top.spec.mjs`（新增） | S1 保留窗顶端文案 / S2 真到最早 / S3 `hasMore=true` 零行页不假到底 | — |
| `tests/fm-scroll-top-autoload.spec.mjs`（新增） | A 滚顶自动加载 + 到真最早收口；B 自动加载失败不自动重试、按钮重试成功 | — |

### 到底提示对照（主聊天）

![手机亮色 保留窗顶端提示](screenshots/mobile/light/03-retention-top-end.png)

- `total >= 1600` + `offset=0, hasMore=false` → `data-nf-history-end="retention"`，文案「— 已到保留窗顶端 · 更早的消息需要归档接口 —」。
- `total < 1600` + `offset=0, hasMore=false` → `data-nf-history-end="start"`，文案「— 没有更多消息 —」。
- 启发式说明：#5317 B2 落地前服务端帧不带归档字段，`total >= 1600` 视为可能顶格被裁；B2 上线后以服务端 `archivedCount/lostBefore` 为准（届时替换 `historyEndKind` 单点即可）。

## 三、社交本地缓存 200 条封顶结论（先查后动）

- 位置：`src/main/resources/web/js/social/localStore.js` `BUDGET.messages.msgsPerConv = 200`（`writeMessages` 只把 `kept.slice(-200)` 写 localStorage 镜像 / IndexedDB）；`messages.js` 的 `persistConversation` 把全量 `chatMsgs` 交给 `writeMessages` 后被裁成最新 200（B 引擎只写 `chatMsgs.slice(-HISTORY_WINDOW)`）。
- 结论：**不会逐出视口/内存已加载的旧消息**。裁剪只发生在持久化缓存层，不改写内存 `chatMsgs`，也不动当前 DOM 与滚动位置；滚顶自动加载上去的旧页当前会话内完整保留。重进会话后缓存只回放最新 200 条，更早消息由既有 `before=` keyset 分页在上滑时再拉回（无 1600 硬顶）。
- 因此「滚顶自动加载」可以照做，未改动缓存预算与 `localStore.js`。

![手机亮色 社交滚顶自动加载中](screenshots/mobile/light/04-social-autoload.png)

## 四、定向读数（提交后复跑）

命令（worktree 根目录）：

```bash
WEB_ROOT="D:/stand/stand/.stand/worktrees/infinite-history-scroll-20261219/src/main/resources/web" \
  node tests/<spec>.spec.mjs
```

| spec | 结果 | 覆盖 |
|---|---|---|
| `tests/mobile-history-scrollup-stale-reconcile.spec.mjs` | **16/16 断言 PASS，FAIL=0，exit 0**（日志 17 行 PASS 含尾行回归标记） | A0–A8 + A4b、B0–B5（原样未改，保持通过） |
| `tests/history-end-retention-top.spec.mjs` | **8/8 PASS，FAIL=0，exit 0** | S1 保留窗顶端（total=1600，翻 33 页到 offset=0）/ S2 真到最早（total=120）/ S3 零行页 `hasMore=true` 不假到底，再上滑到 offset=0 才显示真到底 |
| `tests/fm-scroll-top-autoload.spec.mjs` | **6/6 PASS，FAIL=0，exit 0** | A1–A3 滚顶自动加载不点按钮、真到最早移除按钮行；B1–B3 首次自动加载 500 失败后按钮可点、上滑不自动重试、点按钮重试成功 |
| `tests/fm-history-sparse-pagination.spec.mjs` | **3/3 PASS，FAIL=0，exit 0** | 既有社交稀疏分页回归 |
| `tests/history-pagination-false-end.spec.mjs` | **基线既有失败**（本批未改此文件；基线 `D:/stand/stand` 同红：S1 anchor drift 1241.94px、S2 `#chat .row` 等 visible 超时） | 与本批无关，见「未完成/需确认」 |

日志副本：`D:/stand/stand/.stand/tmp/infinite-history-scroll-20261219/evidence/batch1/*.log`。

## 五、截图

16 张 + before/after 对照见 [screenshots.md](screenshots.md)（相对路径嵌入，手机 390 / 桌面 1440 × 亮/暗 × 4 场景）。

![桌面暗色 社交滚顶自动加载中](screenshots/desktop/dark/04-social-autoload.png)

## 六、未完成 / 需确认

1. **超过 1600 的分段归档接口**归 `#5317 B2` 另一批；本批只做保留窗顶端的诚实提示，`total >= 1600` 为启发式，B2 帧字段落地后改 `historyEndKind` 判据。
2. `tests/history-pagination-false-end.spec.mjs` 在基线已红（anchor drift / 等待 `#chat .row` 超时），是否另立单请裁定；本批未动它。
3. 既有行为未改：首屏单页即 `offset=0 && !hasMore` 且已有可见行时，初载不额外显示「没有更多」（与旧行为一致，只在翻页/零行路径显示到底面）。
