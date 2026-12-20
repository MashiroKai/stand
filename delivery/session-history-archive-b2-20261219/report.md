# B2 交付报告：主窗口分段历史归档 + 全局序号透明分页

## 任务与分支

- 任务：#5317 B2，作者 2026-12-18 12:02 裁定 ⑥/⑧；依据设计稿 `D:\stand-data\projects\stand\.stand\docs\聊天记录检索去上限设计__20261218_114200.md`「主窗口历史与保留窗口（裁定 ⑥ 改定）」及 B2 行，参考 `infinite-history-scroll-20261219/report.md`。
- 分支：`feat/session-history-archive-b2-20261219`
- 基线：#5496 提交 `660c27716a7a2e65f012e24faff40fe2fbe0ed05`
- 工作树：`D:\stand\stand\.stand\worktrees\session-history-archive-b2-20261219`。因工作树 10 棵上限工具拒绝，按任务书用 `git worktree add -b feat/session-history-archive-b2-20261219 <path> <base>` 直接创建；主检出未改动。
- 提交：
  - 后端：`775bb14e056b560d329fba8be10b375f48347db8`（B2 后端：主窗口分段历史归档与全局序号透明分页）
  - 前端：`c9653d72f8d293f2442c233767aee0d4a7495d38`（B2 前端：到顶三态告知与历史归档分隔）
  - 交付：本目录所在提交（delivery 文档与截图/图）。
- 目标：裁剪前先把被裁出 `.ui.json` 的消息写入分段归档；WS / REST 历史分页按全局序号透明接续，任何会话从最新页上滑到第 0 条不丢、不重、不乱序；到顶按裁定 ⑧ 如实告知「更早的 N 条已无法恢复」。

![架构：全局序号空间、落盘顺序与分页读取](figs/archive-architecture.png)

## 存储格式

目录：`sessions/<sid>/history/`。

| 文件 | 内容 |
| --- | --- |
| `seg-<gen>.json` | 归档段，JSON 数组 `[UiMessage...]`；每段软上限 `SegmentMaxMessages=2000` 或 `SegmentMaxBytes=32MB`（`HistorySegments.add` 在追加前判断并封段）。段号 `gen` 从 0 递增，段内消息保持 `.ui.json` 的原始 JSON 形态与 ordinal 顺序。 |
| `seg-<gen>.idx` | 边车索引，`UiSidecar` 生成：Magic `0x4e464958`、Version 1，记录段内每条消息的字节 offset/length 与 ordinal 范围，供 `readSegmentRange` 流式切片读取；边车缺失/失效时回退到流式扫描 JSON。 |
| `manifest.json` | 原子写入的元数据：`schemaVersion`（当前 1）、`segments[]`（gen/startOrdinal/count/bytes/firstTs/lastTs）、`archivedCount`、`lostCount`、`lostUnknown`、`windowBaseOrdinal`、`windowHeadKey`。 |

- 所有写路径均为临时文件 + fsync + rename 原子替换；`BatchWriter.sealCurrent` 封段顺序：写 `seg-<gen>.tmp.json` → fsync → 原子 rename 为 `seg-<gen>.json` → 生成 `.idx` → 汇总 `metas` 后原子写 `manifest.json`。
- `archivedCount` 既是归档总数，也是活跃窗口的起点序号；`windowBaseOrdinal` 正常等于 `archivedCount`，裁剪只前移它，不重编号任何已有消息。
- `lostBefore` 响应形态（自定，回执说明）：已知时为整数（含 0）；未知时 JSON `null` 并伴随 `lostBeforeUnknown: true`。对应 manifest 字段 `lostCount`/`lostUnknown`。
- 无 manifest 的历史会话（上线前已存在）：磁盘窗口行数 `>= MaxStoredUiMessages(1600)` ⇒ `lostUnknown=true`、`lostBefore=null`（可能上线前已裁，不得编造精确数字）；`<1600` ⇒ 从未裁剪，`lostBefore=0`、`lostUnknown=false`。新会话首次 flush 即写初始 manifest（`lostUnknown=false`、`lostCount=0` 精确），此后精确累计。
- `windowHeadKey` 记录归档完成时窗口首条消息的键，用于崩溃恢复时与归档尾做去重/对齐。

## 崩溃恢复与写入顺序

写路径铁序（裁前先落盘）：

1. `.ui.json` 追加后可短暂超过 1600 条（`appendUiMessages` 去掉了即时 trim，避免未归档就被截掉）。
2. `flushOneDirty` / `shrinkOneUiFile` / `shrinkColdWithArchive` 检测需要裁剪时，先调用归档：把将要从窗口首部裁出的消息按全局序号通过 `BatchWriter` 写成新段并封段，原子写 `.idx` 与 `manifest.json`。
3. 只有归档段 + manifest 成功落盘后，才通过 `rewriteShrunkUiFileStreaming(keepFrom)` 原子重写裁剪后的 `.ui.json`。
4. 归档失败：本轮**不裁剪**，把未裁窗口写回 `.ui.json`（不丢行），内存/响应标 `archiveDegraded=true`，下次 flush 重试。
5. 崩溃恢复：`reconcileLoadedUiWindow` / `reconcileWindow` / `tailOverlap` 对齐 `manifest.windowBaseOrdinal`、`windowHeadKey` 与磁盘 `.ui.json` 实际首条消息；若进程在段/ manifest 落盘后、裁剪窗口前崩溃，重启时按消息键（`messageKey`）检测窗口首部与归档尾的重叠并去重，避免重复；若段或 manifest 只留下临时文件，rename 原子性保证其不被当作正式数据（`loadManifest` 可 adoptOrphans 接管已存在的孤立正式段，窗口首部按 key 去重）。
6. 归档目录删除随 `deleteUiMessages` 会话清理级联执行。
7. B2 不实现「强制丢行」策略：归档失败时宁可保留未裁窗口并降级，也不丢弃无法归档的行；`lostCount` 字段已预留并保持默认 0（未来若引入无法归档时强制丢行的路径再递增）。

## 全局序号与分页接续

- 归档占据全局序号 `[0, archivedCount)`，活跃窗口占据 `[archivedCount, archivedCount + windowLen)`；`total = archivedCount + windowLen`（`historyMetaOf` / `getHistoryPageWithMeta`）。
- `SessionStore.getHistoryPageWithMeta(beforeIndex, limit, maxBytes)`：按全局序号把「窗口 / 段 / 跨段与跨窗口边界」切片拼接，再沿用原有页字节上限与单消息裁剪规则，返回实际 `offset`；`getHistoryPage` 保留旧签名委托新实现。WS `getHistory` 的 `beforeIndex` 与 REST `/history` 参数均可跨归档/窗口边界无缝翻页。
- `cursor_stale` 仅用于结构变更（如会话切换/裁剪版本），普通裁剪只前移 `windowBaseOrdinal`，不使旧 cursor 失效。
- `locateUiMessageIndex*` 返回全局序号：命中窗口、命中归档段、缺失三种情况分别正确返回（`LocateByMidSpec` 等回归覆盖）。
- WS 帧（initial / unchanged / appendDelta / beforeIndex）与 REST 响应新增并保留旧字段：`archivedCount`、`lostBefore`（未知为 `null`）、`lostBeforeUnknown`、`windowBaseOrdinal`、`archiveDegraded`。
- 旧规则保留：页字节裁剪、单消息裁剪、WS compact、旧 `.fc` 旁路/trim 逻辑不变。

## 与 #5496 的衔接点

- 不回退 #5496，不改其可观察行为；保留 `.fc` 旁路与流式收缩实现。
- 归档在共享的裁剪路径之前介入：`flushOneDirty` 的裁剪前、`shrinkOneUiFile`、`shrinkColdWithArchive` 调用的 `rewriteShrunkUiFileStreaming(keepFrom)` 前。
- 交集仅在 `SessionStore.scala` 的 `shrinkOneUiFile` / `flushOneDirty` / `rewriteShrunkUiFileStreaming(keepFrom)` 以及 `appendUiMessages`（移除即时 trim，改由 flush 时归档后裁剪）；其余 #5496 逻辑保持原样。

## 前端最小接入

- 新增 `web/js/chat/historyArchive.js`：`HISTORY_META_FIELDS`、`pickHistoryMeta(src)`、`applyHistoryMeta(pagination, frame)`（缺字段保留原值）、`archiveBelowOrdinalOf(src)`，统一以 `windowBaseOrdinal ?? archivedCount` 为归档/窗口分界。
- `web/js/main/historyIndicators.js`：`historyEndText(meta)` 三态文案 —— `lostBeforeUnknown` → `chat.historyLostUnknown`；`lostBefore > 0` → `chat.historyLostBefore`（带 `{n}`）；否则现有 `chat.noMoreMessages`「— 没有更多消息 —」；`showHistoryEndIn` 写 `data-lost-before` / `data-lost-before-unknown`。
- `web/js/persistence.js`：`buildHistoryRow` 对全局序号 `< 分界` 的归档行加 `data-nf-archive="1"` 与 `nf-history-archive-row`；`buildHistoryArchiveDivider()` 生成唯一分隔「以下来自历史归档」（`data-nf-history-divider="archive"`），在归档段首条前插入；`makeArchiveOrdinalCheck` 依据 `archiveBelowOrdinal` + `messageOrdinals`（按服务端 `msg.messages` 原下标，避免 `fresh` 去重后错位）或 `globalStartOrdinal` 判定；补页时先移除旧分隔再插新容器，保持唯一且随补页上移。
- 接线：`main.js`（历史分页响应/prepend/anchor/缓存回放/replay 传 meta）、`chat/historyReplay.js`、`chat/sessionHistoryCache.js`、`sidebar.js`、`chatView.js`（pagination 元数据默认值）、`locales/zh-CN.js`、`locales/en.js`、`css/chat.css`（淡分隔样式）。
- 仅消费协议字段，不重做上滑交互；未改 `chat/historyPagination.js`。
- 文案新增：zh-CN `更早的 {n} 条已无法恢复` / `更早的消息已无法恢复（数量未知）` / `以下来自历史归档`；en 对应 `Earlier {n} messages can no longer be recovered` / `Earlier messages can no longer be recovered (count unknown)` / `From history archive below`。`node scripts/check-copy-budget.mjs` 退出 0。

## 测试读数

| 套件 | 读数 |
| --- | --- |
| 新增 `SessionHistoryArchiveSpec` | 9/9 PASS |
| 后端既有回归（10 spec：WsHistoryPageCapSpec、HistoryPageLimitClampSpec、HistoryLagBenchmarkSpec、SessionStoreThreeStateSpec、SessionListScanStormSpec、SessionPreviewCompletionSpec、FileChangesOffloadSpec、SessionStoreUiWriteRaceSpec、GatewaySessionStorePersistSpec、GatewaySessionStoreSpec） | 70/70 PASS，Failed 0 |
| 更早既有 spec（HistorySidecarAndRecallP1Spec 5、LocateByMidSpec 5、LocateNormalizedAndArchiveMarkSpec 1、SessionHistoryPagingSpec 5、SessionHistoryByteCapSpec 3、HistoryPaginationProtocolSpec 5、SessionStoreMessageIdentitySpec 17、SessionShrinkStreamingSpec 4、SessionStoreHistorySpec 23） | 68/68 PASS（两处断言按裁定⑥更新：`SessionStoreHistorySpec` total=2400/offset=2350、getUiMessages total=1600；`HistoryPaginationProtocolSpec` head-trim total=1602、msgs 全局 ordinal 稳定） |
| 新增前端定向 `tests/session-history-archive.spec.mjs` | 14 条断言 PASS（S1 4、S2 7、S3 3） |
| 前端既有回归 | 3 spec 25 断言 PASS：mobile-history-scrollup-stale-reconcile 16、history-pagination-protocol 5、history-pagination-failure-state 4；另有 `history-pagination-false-end.spec.mjs` 与 `history-loader-anchor.spec.mjs` 在基线 web（NEBFLOW_WEB_ROOT=基线提取）与本工作树逐项同样失败（S1 anchor drift 1241.94px、等待 `#chat .row` 超时），属既有基线/环境问题，与本次改动无关 |
| 语法/门禁 | 修改 JS 全部 `node --check` 通过；`node scripts/check-copy-budget.mjs` 退出 0 |

![测试与端到端读数](figs/archive-readout.png)

### 端到端读数（副本数据，不动生产）

`E2E_ARCHIVE_READOUT total=4200 pages=84 pageSize=50 archivedCount=2600 segments=2000+600 crossBoundaryExplicitPages=2 (archive/window offset=2580, segment offset=1980) elapsedMs=108 coldStart=true`

- 从最新页以 50 条/页上滑取到第 0 条，共 84 页、4200 条，不丢、不重、不乱序；显式跨边界页 2 个（归档/窗口边界 offset=2580，段边界 offset=1980）；耗时 108ms，冷启动副本；日志 `e2e-readout.txt`，副本在 `e2e-copy/`。
- `SessionHistoryArchiveSpec` 日志 `backend-spec-run.log`；后端回归日志 `backend-regression-run.log`；前端 spec 日志 `frontend-spec-run.log`；截图运行日志 `frontend-shots-run.log`。

## 截图

- 主证据目录 4 张（390/1440 亮暗）：`D:\stand\stand\.stand\tmp\session-history-archive-b2-20261219\evidence\archive-390-light.png`、`archive-390-dark.png`、`archive-1440-light.png`、`archive-1440-dark.png`。
- 交付内相对路径：`figs/screenshots-archive-390-light.png`、`figs/screenshots-archive-390-dark.png`、`figs/screenshots-archive-1440-light.png`、`figs/screenshots-archive-1440-dark.png`；基线/改动对比 `before.png` / `after.png`（1440 亮色，同一夹具与滚动到顶场景）。详见 `screenshots.md`。

## 遗留事项

- 索引管道摄取（归档段 `seg-*.json` 进入 FTS5 检索、相关通知）不在本批，归 B3。
- B2 不主动丢行：`lostCount` 暂未产生新的非零值，仅保留读取/累计接口；后续若引入强制丢行策略再接入。
- 前端既有两个 spec 的基线失败（false-end/loader-anchor）未在本批修复（按约束不改既有行为、只跑定向）。

## 可能冲突文件

- `src/main/scala/nebflow/core/SessionStore.scala`（裁剪/flush/分页/定位多处）
- `src/main/scala/nebflow/gateway/WsSessionChatHandlers.scala`、`src/main/scala/nebflow/gateway/SessionRoutes.scala`
- `src/main/resources/web/js/main.js`、`src/main/resources/web/js/chat/historyPagination.js`（#5519 冲突面，本批未改该文件）、`src/main/resources/web/js/locales/zh-CN.js`、`src/main/resources/web/js/locales/en.js`
- 其它触及前端：`chat/historyReplay.js`、`chat/sessionHistoryCache.js`、`persistence.js`、`sidebar.js`、`chatView.js`、`main/historyIndicators.js`、`css/chat.css`

## 假设

- `MaxStoredUiMessages=1600` 保持不变；全局序号 `total` 含归档计数，与旧测试 `total` 断言的差异已按裁定⑥更新。
- 上线前无 manifest 且窗口满 1600 条的会话按「可能已裁剪、数量未知」处理（`lostBefore=null` + `lostBeforeUnknown=true`）；窗口不足 1600 条视为从未裁剪、精确 0。
