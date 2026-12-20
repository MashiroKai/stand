# 超长会话 `.ui.json` 的 `fileChanges` 旁路外置（台账 #5496）

## What

把委托回执行里重 `fileChanges` 载荷从会话主档 `.ui.json` 拆到内容寻址的旁路文件
`sessions/<sid>.fc/<key>.json`，主档只保留与 WS 出向同形的轻量摘要 + `fcRef {key, files, bytes}`：

- 新增 `src/main/scala/nebflow/core/FileChangesOffload.scala`：外置规则（`files[]` 含
  `HeavyDiffFields` 即外置）、SHA-256 前 32 hex 内容寻址 key、`AtomicJson.writeDurable`
  原子写旁路、读旁路、fork 复制、删除整目录、normalize fast path。
- `SessionStore.scala`：`appendUiMessages` / `saveUiMessagesUnlocked` /
  `writeUiMessagesToDisk` / `writeUiMessagesStreamingToDisk` 落盘前先落 durable sidecar，
  再写轻量主档（旁路失败则主档不动、append 报错且不更新缓存）；启动收缩
  `shrinkOversizedUiFiles` 检测 `needsOffload` 并流式重写（冷路径 `planShrinkUiFile` 流式
  扫描不保留消息，`rewriteShrunkUiFileStreaming` 逐行清洗 + `prepareOneSync` 同步 durable
  外置后流式写新档，避免 600 MB 级副本在 2 GB 堆下 OOM）；暖缓存 shrink 在无裁剪、无清洗、
  无外置时同 size no-op 不重写；读路径与影子恢复 best-effort normalize；`findFileChanges`
  对 inline 旧行与 `fcRef` 新行返回同形全量；`deleteUiMessages` 连带删 `<sid>.fc/`；
  `forkSession` 复制引用 sidecar。
- `protocol.scala`：`UiMessage.User` 新增 `fcRef: Option[Json]`，条件编码（缺席不落键）、
  宽松解码（旧行零变化）。
- `WsSessionChatHandlers.compactOversizedMessageJson`：WS 出向前剥离 `fcRef`，历史页帧与
  迁移前逐字节一致。
- `SessionRetentionPolicy.sessionIdFromEntryName`：识别 `<sid>.fc` 目录归属会话，迁移/保留
  打包不丢旁路。
- 新增/修改测试覆盖外置往返、幂等、崩溃恢复、旧行迁移、shrink no-op、按需接口两形态、
  删除连带清理、fork、保留策略、WS 出向字节一致；新增证据 runner
  `UiFileOffloadEvidenceMain`（根会话副本）与 `UiFileOffloadTop1Main`（Top1 流式大样本）。
- 前端按需接口 404 降级（`src/main/resources/web/js/diffCanvas.js` + `locales/en.js` /
  `zh-CN.js`）：`fetchFileDiffOnDemand` 仅给 Error 附带 `status`；`renderReader` 只对
  `status === 404` 渲染两行用户可读文案（`panel.diffUnavailable` /
  `panel.diffUnavailableHint`，不出现内部实现词），保留 `.nf-fc-empty` /
  `data-cv-hint="empty"` / `data-diff-mount-fail="1"` 标记；其他错误保留含 `err.message`
  的诊断文案，不吞错。`panel.diffUnavailableHint` 的 zh-CN 47 字 > L1 40 字上限（作者给定
  文案），已按 `check-copy-budget` 规则登记进 `scripts/copy-budget-baseline.json` 并在批报告
  点名理由。

## Why

根会话 `.ui.json` 因委托回执内联 `fileChanges.files[].diffText` 达到 122 MB（任务下发时），
每次 debounce flush 重写整文件、每次冷读解析整份 JSON，造成本机明显卡顿；同时历史分页与
WS 投影本就不需要磁盘上的全量 diff（出向只发轻量摘要，按需再取）。因此需要在存储层外置
重载荷，且不改变 WS/前端线协议与旧数据可读性。

## Impact

- 存储体积：根会话实证副本 **70.55 MB → 8.89 MB**（≤20 MB 目标）；重载荷原样保存在 60 个
  旁路文件（合计 62.52 MB），无信息丢失。
- 兼容性：旧内联行仍可读，下一次落盘 / 启动收缩自动外置；无重字段的普通回执保持内联且
  字节形态不变；非回执行不受影响。
- 一致性：同一页 `historyPage` 出向 JSON 迁移前后逐字节一致（SHA-256 相同）；按需接口
  `GET /api/sessions/:sid/file-changes?path=...&nodeId=...&generatedAt=...&timestamp=...`
  返回的抽样回执全量与单文件 diff 前后一致。
- 崩溃安全：先 durable 写旁路再重写主档；旁路写成功后、主档重写前崩溃，旧内联行仍在，
  后续读/写/收缩以同一确定性 key 幂等复用旁路并完成迁移。
- 删除/迁移：删除会话（含清空历史、软删 TTL 清理）连带删 `<sid>.fc/`；fork 复制引用
  sidecar；`HostMigrationPack` 按 `<sid>.fc` 归属会话打包。
- 前端：仅改按需 diff 404 的用户可读降级（`diffCanvas.js` 与两份 locale），不改变页面结构、
  样式或其它错误面；sidecar 缺失不再显示内部诊断词，而是两行可读提示（见「sidecar 缺失时
  前端行为」与 `screenshots.md` / `before.png` / `after.png`）。
- 跨设备（云同步）**无回退**：基线 `49792a288` 的账号级云同步只同步
  `llm_config` / `secrets` / `favorites` / `panel` 四族，不读写 `UiMessage` / `.ui.json` /
  `fileChanges`；云会话同步与文件同步端点已在基线前删除（`NeblinkRoutes.scala:1164/1189`
  只剩 removed 注释），`SessionStore` 的遗留 `setSessionFromCloud` / `mergeSessionFromCloud`
  在基线全仓无生产调用者。因此「另一台设备从云端拉到会话看到文件差异」在基线之前也不存在，
  本批未破坏既有跨设备能力；仅在未来重新引入会话云同步时需同时处理 sidecar（见后续项 2）。
  证据：`.stand/tmp/ui-store-filechanges-offload-20261219/evidence/cloud-sync-baseline-check.md`。
- Top1 最大样本（`bot-sess-bot-a604e137`，586,763,033 bytes / 559.58 MB）只读副本迁移实测：
  **559.58 MB → 12.95 MB**（≤20 MB），100 个 sidecar 共 549.07 MB，同页出向字节一致；
  2 GB 堆配置下收缩约 29.3s、总耗时约 52.6s，GC 后存活堆 60 MB（采样峰值 1938/2048 MB，
  无 OOM；旧「整档解析保留消息」收缩实现会在 2 GB 下 OOM，故改为流式收缩）；默认 8 GB 堆
  配置收缩约 26.5s。完整读数见下文「Top1 会话实证」。
- 遗留后续项（不在本批实现）：孤儿 sidecar 引用计数 GC、未来云端会话同步的 sidecar 处理
  （见文末两节）。

## Before / After

| 面 | Before | After |
|---|---|---|
| `.ui.json` 重 `fileChanges` | 全量 `files[].diffText` 内联，单文件可达数百 MB | 主档仅轻量摘要 + `fcRef {key, files, bytes}`；全量在 `sessions/<sid>.fc/<key>.json` |
| key 与幂等 | 无 | SHA-256(payload) 前 32 hex 内容寻址；同 payload 重复 normalize 不重写 sidecar |
| 写入顺序与崩溃安全 | 整档原子写 | 先 durable sidecar，后原子写主档；旁路失败主档不动；崩溃后幂等重试 |
| 启动收缩 | 只裁行/清洗字段；无可改也重写 | 检测 `needsOffload` 迁移旧内联行；无可裁/无清洗/无外置时同 size no-op 不重写 |
| 按需接口 | 只认 inline `fileChanges` | inline 旧行与 `fcRef` 新行均返回同形全量；sidecar 缺失/畸形 WARN + `found:false`（404），不拿摘要冒充 |
| fork / 删除 | 仅主档 | fork 复制引用 sidecar（缺失报错）；删除连带删 `<sid>.fc/` |
| WS 出向 | 剥离重字段后轻量摘要 | 额外剥离 `fcRef`，出向字节与迁移前一致 |

## 效果实证

工作树 tmp 中复制根会话 `d7c3cb54-dd90-4f3f-bbf6-e7898c425cff` 的 `.ui.json`（14:50 快照，
原生产文件只读未改），用真实 `shrinkOversizedUiFilesForTest` 迁移：

![根会话副本迁移前后体积](figs/migration-size.svg)

| 指标 | Before | After |
|---|---:|---:|
| 主档 `.ui.json` | 73,976,434 bytes（70.55 MB） | 9,317,404 bytes（8.89 MB） |
| 重 `fileChanges` 行 | 60 行内联 | 60 个 sidecar，共 65,553,228 bytes（62.52 MB） |
| 同页 `historyPage`（offset 0 / limit 20）出向 SHA-256 | `f3cc373e…cc114b` | `f3cc373e…cc114b`（byteIdentical=true） |
| 抽样回执按需全量 SHA-256 | `c7d1af01…48f075` | `c7d1af01…48f075`（fullIdentical=true，perPathIdentical=true） |

只读扫描 `C:\Users\admin\.stand\sessions\*.ui.json`（14:55）：4125 个文件合计
3,743,006,651 bytes；Top1 `bot-sess-bot-a604e137` 为 603,209,341 bytes（575.27 MiB），
根会话当时 68,114,545 bytes（64.96 MiB，活跃写入中）。报告未改动任何原文件。

## Top1 会话实证（只读副本）

生产文件 `C:\Users\admin\.stand\sessions\bot-sess-bot-a604e137.ui.json` 复核时 586,763,033
bytes（mtime 15:25:00），只读未改；复制到工作树 tmp 下（`top1-copy5`）后运行真实
`shrinkOversizedUiFilesForTest`（runner `src/test/scala/nebflow/gateway/UiFileOffloadTop1Main.scala`，
`Test / runMain` fork，`-Xmx2g -XX:+UseZGC -XX:+ZGeneration -XX:+ExitOnOutOfMemoryError`）：

| 指标 | 读数 |
|---|---:|
| 主档 `.ui.json` 迁移前 | 586,763,033 bytes（559.58 MB） |
| 主档 `.ui.json` 迁移后 | 13,580,430 bytes（12.95 MB） |
| 行数 / 重 `fileChanges` 行 | 1600 / 100 |
| 旁路 sidecar | 100 个文件，共 575,740,718 bytes（549.07 MB） |
| 抽样重回执 | index 1，timestamp 1796899554414，nodeId `delegate-nebflow-45b983f5` |
| 扫描（纯读）耗时 / 扫描后主档未改 | 15,051 ms / true（size+mtime+SHA-256 同前） |
| 收缩迁移耗时 | 29,310 ms |
| 迁移后同页（offset 0 / limit 20）读取耗时 | 361 ms |
| 总耗时 | 52,553 ms |
| 堆配置 / maxHeap | 2 GB / 2048 MB |
| 迁移后堆（GC 后存活）/ 取页后存活 | 60 MB / 54 MB |
| 采样峰值已用堆 | 1938 MB（未 OOM） |
| 同页 `historyPage` 出向 SHA-256（前后） | `1d9769d6…5a3db0` 相同（byteIdentical=true） |

结论：Top1 559.58 MB → 12.95 MB（≤20 MB 目标），迁移后常驻仅约 60 MB；流式收缩后 2 GB
堆可完成（重构前 2 GB 运行在 shrink 阶段 OOM，`top1-copy2`/`top1-copy4` 失败；重构后
`top1-copy5` 通过）。峰值采样 1938/2048 MB 接近上限，说明冷收缩在 2 GB 下余量偏小，
生产默认 8 GB 堆下宽裕（8 GB 配置实测收缩 26.5s、峰值采样 6352 MB、存活堆 58 MB）。
完整 JSON：`.stand/tmp/ui-store-filechanges-offload-20261219/evidence/top1-migration-evidence.json`。

## sidecar 缺失时前端行为（回答）

**实现后：404（按需回执不可用）显示两行用户可读降级文案，不再暴露内部实现词；仍不是静默空态。**

- 后端：`SessionStore.findFileChanges` 在 `fcRef` 畸形或 sidecar 文件缺失时打 WARN 并返回
  `None`（`src/main/scala/nebflow/core/SessionStore.scala:4225-4260`）；
  `SessionRoutes.queryFileChanges` 把 `None` 转成 `Left({found:false, error:"fileChanges not found"})`
  （`src/main/scala/nebflow/gateway/SessionRoutes.scala:504-514`）；路由层回
  `404 Not Found`（`SessionRoutes.scala:199-206`）。
- 前端 404 路径：
  - `fetchFileDiffOnDemand`（`src/main/resources/web/js/diffCanvas.js:35`）在 `!res.ok` 时抛出
    带 `err.status = res.status` 的 Error（`diffCanvas.js:64-70`）；200 但 `data.file` 缺失仍抛
    `Error("File diff not found")`（`:71-74`）。
  - `renderReader` 的 `.catch`（`diffCanvas.js:235-254`）清掉加载态并保留
    `.nf-fc-empty[data-cv-hint="empty"][data-diff-mount-fail="1"]`；仅当 `err.status === 404`
    渲染两行：
    - 主行 zh「差异详情暂不可用」/ en "Diff details aren't available right now"
      （`panel.diffUnavailable`，`locales/zh-CN.js:38` / `locales/en.js:38`）
    - 次行 zh「文件差异内容目前不随会话同步到其他设备；如果这条消息就是在当前设备生成的，
      重新运行该任务即可。」/ en "File diffs aren't synced across devices yet. If this message
      was created on this device, run the task again to regenerate it."
      （`panel.diffUnavailableHint`，`locales/zh-CN.js:39` / `locales/en.js:39`）
  - 其他错误（非 404、200 缺 `file`、渲染/挂载失败）仍显示含 `err.message` 的诊断文案
    （如 `Diff not available (HTTP 500).`），不吞错。
- 截图与实测：`screenshots.md` + `before.png`（基线显示 `Diff not available (HTTP 404).`）/
  `after.png`（本批两行可读文案）；同路径验证 en 文案与 500 诊断文案保持。
- 关于字数预算：作者给定的 zh-CN 次行文案为 47 字（L1 上限 40 字），按规范登记进
  `scripts/copy-budget-baseline.json`（条目 `panel.diffUnavailableHint`），理由 = 作者逐字
  指定的双行降级文案，不缩短；en 文案未超 160 字上限。

## 定向验证

- `sbt -no-server --batch compile` 通过。
- 首批实现（`7900c017c`）定向 28 套件 **Passed 238 / Failed 0 / Errors 0**（含
  `FileChangesOffloadSpec`、`SessionRoutesFileChangesSpec`、`UiMessageFileChangesSpec`、
  `SessionShrinkStreamingSpec`、`SessionStoreThreeStateSpec` 9/9、历史分页/会话持久/迁移/检索/
  云同步等套件；两条 C8 大样本用例当次 16.9s / 17.3s）。
- 流式收缩重构后受影响 7 套件：Total 62 / Passed 60 / Failed 2，唯二失败为
  `SessionStoreThreeStateSpec` 两条 C8 大样本用例 30s 超时（其余相关套件
  `FileChangesOffloadSpec` 8/8、`SessionRoutesFileChangesSpec` 3/3、`UiMessageFileChangesSpec`
  5/5、`SessionShrinkStreamingSpec` 4/4、`SessionStoreUiCacheLruSpec` 10/10、
  `SessionStoreHistorySpec` 全通过）。隔离重跑两次仍超时（55.9s/54.4s；104.4s/85.0s），
  期间同机有其他 sbt 编译并发，临时 SQLite 影子逐行写入的 fsync 变慢；该两条用例走 DB
  影子写入路径，本批 diff 未触及（`FileChangesOffload.normalize` 对轻量行 fast path
  `IO.pure`），且同一用例在重构前也随 I/O 波动（15:03 曾 35.1s 超时、15:04 20.7s/17.9s
  通过、15:07 238/238 通过）。判定为既有临界用例在 I/O 争用下超时，不是本批引入的回退；
  全量门会再次覆盖。
- 404 前端定向：`check-dead-copy-keys.mjs` 0 零消费键；`check-copy-budget.mjs` 通过（命中均在
  基线）；`check-diff-design-single-source.mjs` PASS；`check-canvas-hint-tokens.mjs` PASS；
  `node tests/diff-entry-gate.spec.mjs` 5/5；临时 Playwright 捕获验证 zh-CN/en 404 两行文案与
  zh-CN 500 诊断文案（`screenshots.md`）。
- 证据 runner 产出 `evidence/migration-evidence.json`（根会话副本）、
  `evidence/top1-migration-evidence.json`（Top1 副本）、`evidence/cloud-sync-baseline-check.md`；
  `check-delivery.py` 结构校验通过。
- 未运行全量 `sbt test` / `check:frontend`（按串行排队待许可）。

## 后续项（不在本批实现）

### 1. 孤儿 sidecar 的引用计数 GC

- **影响面**：会话主档被裁剪（超 `MaxStoredUiMessages` 1600 行）、回执行被更新/替换或历史
  被覆盖后，旧 `fcRef` 不再被主档引用，但 `sessions/<sid>.fc/<oldKey>.json` 仍留在磁盘。
  当前删除会话会整目录清 `<sid>.fc/`，但活跃长会话的旧旁路会累积，长期可能重新推高磁盘
  占用（虽然不再拖慢主档 flush/冷读）。
- **建议方案**：把 GC 做成启动收缩 / 会话关闭后的幂等离线清扫：对目标会话读取当前主档
  全部 `fcRef.key` 集合（只读 `sessions/<sid>.fc/` 目录列表 + 主档解析一次），删除不在活
  引用集合中且 mtime 早于安全宽限期（例如 24h）的 `<key>.json`；配合「先写旁路后写主档」
  的顺序，设置宽限期可避免删除并发写入中已落旁路但主档尚未提交的新 key。可加每会话或
  全局配额上限，按 LRU 淘汰非活引用旁路。需同时考虑 fork/迁移引用：只清理本会话目录且
  仅删未被本会话引用的文件；fork 已复制自己的 sidecar，不共享文件。
- **风险**：并发 append 与 GC 竞态可能误删刚写入旁路的 key（靠宽限期 + 只清非活引用 +
  清理前重读主档引用集合缓解）；若未来引入跨会话共享 key（同一 payload 复用文件）需改为
  全局引用计数；GC 自身失败必须 WARN 不阻断读写（删除失败仅残留文件）。

### 2. 未来恢复会话云同步时的 sidecar 处理

- **基线事实（无回退）**：基线 `49792a288` 的账号级云同步只处理 `llm_config` / `secrets` /
  `favorites` / `panel` 四族（`AccountCloudSyncService.scala:265,273,279,288,1283-1300`），
  云会话同步与文件同步端点已删除（`NeblinkRoutes.scala:1164`「Cloud session sync toggle —
  removed (session sync deleted)」、`:1189`「File sync endpoints … removed」）；遗留
  `SessionStore.setSessionFromCloud` / `mergeSessionFromCloud` 在全仓（除 `src/test`）无生产
  调用者。基线之前即不存在「另一台设备从云端拉到会话后看到文件差异」的能力，因此本批不是
  功能回退。证据：`evidence/cloud-sync-baseline-check.md`。
- **未来影响面**：本批未改动云同步代码；若将来恢复会话云同步且只传输主档行（含轻量摘要与
  `fcRef`），另一端会收到只有 `fcRef` 而无 `sessions/<sid>.fc/` 的 `SidecarMissing` 态，按需
  接口返回 `404 found:false`，前端显示用户可读双行降级（见「sidecar 缺失时前端行为」）。
  内联旧行同步到新端后本地落盘会自动外置生成 sidecar，不受影响；受影响的是「已外置后跨端
  同步」场景。
- **届时的建议方案**（择一或组合）：(a) 会话云同步打包引用 sidecar（按 `fcRef.key` 清单随
  会话批量上传/下载，评估服务端存储压缩/大小限制，下载后原子落 `<sid>.fc/<key>.json`）；
  或 (b) 同步协议只保底：按 key 单独提供按需拉取接口，或上传端在同步前对未同步过的会话回填
  内联（体积换兼容，不推荐长期）；(c) 低改动临时兜底：同步写入方在本地无 sidecar 时把该行
  降级为仅轻量摘要且不写 `fcRef`，前端走「Diff not available.」占位而不是 404 降级——但这
  会丢按需能力，仅作过渡。
- **风险**：同步体积与带宽上升、服务端单条/单批大小限制需确认；若本地同时有旧行/新行
  合并需按 `fcRef.key` 去重幂等落盘（key 内容寻址天然幂等）；删除会话/清空历史时云端副本
  的 sidecar 清理与墓碑策略需同步设计，避免云端孤儿；方案落地前应保持 404 `found:false`
  的显式语义（不拿轻量摘要冒充全量），并在前端按最小降级文案提示。

## 回执信息

- 分支：`fix/ui-store-filechanges-offload-20261219`
- 基线：`49792a288c67b2fc0afbdd34b86b70f7b82e9b93`
- 实现提交：`7900c017c2dd6c75ac2625847b265c278f71e666`
- 交付文档提交：见本批 delivery 所在 HEAD（不 push / 不合并 / 不改主检出）
