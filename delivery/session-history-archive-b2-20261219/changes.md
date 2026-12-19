# Changes

## What

- 新增 `src/main/scala/nebflow/core/history/HistorySegments.scala`：分段归档 `seg-<gen>.json`（2000 条 / 32MB 软上限）、`BatchWriter`（临时段 + fsync + rename + `.idx` + 原子 `manifest.json`）、`commitDropped`、`readSegmentRange`、`reconcileWindow`/`tailOverlap`、`loadManifest`（含 adoptOrphans）。
- 新增 `src/main/scala/nebflow/core/history/UiSidecar.scala`：`.idx` 边车二进制格式（Magic `0x4e464958`、Version 1）读写与范围扫描。
- 修改 `src/main/scala/nebflow/core/SessionStore.scala`：裁前归档（`flushOneDirty`、`shrinkOneUiFile`、`shrinkColdWithArchive`、`rewriteShrunkUiFileStreaming`）；归档失败不裁剪并标记 `archiveDegraded`；`appendUiMessages` 取消即时 trim；`deleteUiMessages` 级联删 history；`getHistoryPageWithMeta`/`getHistoryRangeWithMeta`/`historyMetaOf` 全局分页与元数据；`locateUiMessageIndex*` 全局序号；`reconcileLoadedUiWindow` 崩溃恢复对齐；删除旧死边车代码。
- 修改 `src/main/scala/nebflow/gateway/WsSessionChatHandlers.scala` 与 `SessionRoutes.scala`：WS/REST 响应与帧新增 `archivedCount`、`lostBefore`（未知为 `null`）、`lostBeforeUnknown`、`windowBaseOrdinal`、`archiveDegraded`，旧字段保留。
- 新增 `src/main/resources/web/js/chat/historyArchive.js`：消费并合并上述元数据字段，计算归档分界。
- 修改 `web/js/main/historyIndicators.js`、`persistence.js`、`main.js`、`chat/historyReplay.js`、`chat/sessionHistoryCache.js`、`sidebar.js`、`chatView.js`、`locales/zh-CN.js`、`locales/en.js`、`css/chat.css`：到顶三态文案、归档行 `data-nf-archive` 与唯一分隔「以下来自历史归档」、缓存/回放/侧栏透传元数据。
- 新增测试：`src/test/scala/nebflow/gateway/session/SessionHistoryArchiveSpec.scala`（9 类）、`tests/session-history-archive.spec.mjs`（14 断言）、`tests/session-history-archive-shots.mjs`（390/1440 亮暗截图）。
- 更新既有断言两处：`SessionStoreHistorySpec.scala`、`HistoryPaginationProtocolSpec.scala`，符合裁定⑥全局序号 `total` 语义。

## Why

- 主聊天此前只能翻到保留窗（1600 条）顶端，更早消息在裁剪时被直接丢弃；作者要求检索/上滑覆盖全部历史、图片与消息无限上滑，且到顶须如实告知不可恢复数量（裁定 ⑥/⑧）。
- 裁前归档 + 全局序号使任何会话可从最新页一路上滑到第 0 条不丢、不重、不乱序，且不改变现有保留窗规则与 #5496 行为。
- 前端只消费协议字段，以最小改动给出三种到顶文案与归档段视觉区分。

## Impact

- 会话目录新增 `history/` 归档数据（每段软上限 2000 条或 32MB）；活跃 `.ui.json` 保留窗仍为 `MaxStoredUiMessages=1600`。
- 历史分页 `total` 语义变为 `archivedCount + windowLen`；`beforeIndex`/`offset` 为全局序号，可跨段/跨窗口边界。
- 兼容：无 manifest 的旧会话窗口满 1600 条时 `lostBefore=null` + `lostBeforeUnknown=true`（数量未知，不编造）；不足 1600 条精确 0；旧响应字段保留，前端缺字段时保持旧行为。
- 性能/可靠性：归档失败不裁剪、不丢行，标 `archiveDegraded` 并在下次 flush 重试；分页沿用页字节/单消息裁剪。
- 索引检索管道尚未摄取归档段（归 B3），不影响本批分页阅读。
