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
  `shrinkOversizedUiFiles` 检测 `needsOffload` 并流式重写；暖缓存 shrink 在无裁剪、无清洗、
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
  `UiFileOffloadEvidenceMain`。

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
- 前端：本次不改前端代码；缺失 sidecar 时现有前端会显示可见错误面而非静默（见「sidecar
  缺失时前端行为」与降级文案方案）。
- 遗留后续项（不在本批实现）：孤儿 sidecar 引用计数 GC、云同步旁路文件（见文末两节）。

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

## sidecar 缺失时前端行为（回答）

**现在行为是可见报错面，不是静默空态也不是占位提示。**

- 后端：`SessionStore.findFileChanges` 在 `fcRef` 畸形或 sidecar 文件缺失时打 WARN 并返回
  `None`（`src/main/scala/nebflow/core/SessionStore.scala:4208-4216`）；
  `SessionRoutes.queryFileChanges` 把 `None` 转成 `Left({found:false, error:"fileChanges not found"})`
  （`src/main/scala/nebflow/gateway/SessionRoutes.scala:512-514`）；路由层回
  `404 Not Found`（`SessionRoutes.scala:198-207`）。
- 前端：`fetchFileDiffOnDemand`（`src/main/resources/web/js/diffCanvas.js:35`）在
  `response.ok == false` 时 `throw new Error("HTTP 404")`（`diffCanvas.js:64-65`）；即便 200
  但 `data.file` 缺失也抛 `Error("File diff not found")`（`diffCanvas.js:68-70`）；
  `renderReader` 的 `.catch`（`diffCanvas.js:233-239`）清掉加载态后渲染
  `.nf-fc-empty[data-diff-mount-fail="1"]`，文案为
  `Diff not available (HTTP 404).`（`diffCanvas.js:237-238`）。左栏文件列表仍来自轻量摘要，
  所以用户点开文件后才在 Canvas 阅读面看到该错误。

**最小降级文案方案（实现留待全量门许可后）：**

1. 在 `fetchFileDiffOnDemand` 抛错前给 Error 附带 `status`（如 `err.status = res.status`）。
2. `renderReader` 的 `.catch` 中仅对 `err.status === 404` 走中性空态：保留 `.nf-fc-empty`
   与 `data-diff-mount-fail="1"` 标记，文案改为 i18n 键 `panel.diffUnavailable`，zh-CN：
   「差异内容暂不可用（旁路文件缺失），可重新运行该批任务生成。」en：
   「Diff unavailable (sidecar file missing). Re-run the batch to regenerate.」其他错误仍保留
   现有含 `err.message` 的诊断文案，避免静默吞错，也避免把缺失误报为渲染崩溃。

## 定向验证

- `sbt -no-server --batch compile` 通过。
- 定向 28 套件最终 **Passed 238 / Failed 0 / Errors 0**（含 `FileChangesOffloadSpec`、
  `SessionRoutesFileChangesSpec`、`UiMessageFileChangesSpec`、`SessionShrinkStreamingSpec`、
  `SessionStoreThreeStateSpec`、历史分页/会话持久/迁移/检索/云同步等套件）。
- 证据 runner 产出 `evidence/migration-evidence.json`；`check-delivery.py` 结构校验通过。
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

### 2. 云同步不带 sidecar

- **影响面**：`setSessionFromCloud` / `mergeSessionFromCloud` 云端同步目前只传输会话行
  （含轻量摘要与 `fcRef`），不传 `sessions/<sid>.fc/`。若另一端收到仅带 `fcRef` 的行而本地
  无对应 sidecar，按需接口按现状返回 `404 found:false`，前端可见报错面（见上），用户无法
  查看该回执的完整 diff。内联旧行同步到新端后本地落盘会自动外置生成 sidecar，不受影响；
  受影响的是「已外置后跨端同步」的场景。
- **建议方案**（择一或组合）：(a) 云同步打包引用 sidecar（按 `fcRef.key` 清单随会话批量
  上传/下载，服务端存储已有压缩/大小限制需评估，下载后原子落 `<sid>.fc/<key>.json`）；
  或 (b) 同步协议只保底：当对端上传已外置行时按 key 单独提供按需拉取接口，或上传端在
  同步前对未同步过的会话回填内联（体积换兼容，不推荐长期）；(c) 若要低改动临时兜底，
  云同步写入方在本地无 sidecar 时把该行降级为仅轻量摘要且不写 `fcRef`，让前端走「Diff not
  available.」占位而不是 404 报错——但这会丢按需能力，仅作为过渡。
- **风险**：同步体积与带宽上升、服务端单条/单批大小限制需确认；若本地同时有旧行/新行
  合并需按 `fcRef.key` 去重幂等落盘（key 内容寻址天然幂等）；删除会话/清空历史时云端副本
  的 sidecar 清理与墓碑策略需同步设计，避免云端孤儿；在方案落地前应保持 404 `found:false`
  的显式语义（不拿轻量摘要冒充全量），并在前端按上述最小降级文案提示。

## 回执信息

- 分支：`fix/ui-store-filechanges-offload-20261219`
- 基线：`49792a288c67b2fc0afbdd34b86b70f7b82e9b93`
- 实现提交：`7900c017c2dd6c75ac2625847b265c278f71e666`
- 交付文档提交：见本批 delivery 所在 HEAD（不 push / 不合并 / 不改主检出）
