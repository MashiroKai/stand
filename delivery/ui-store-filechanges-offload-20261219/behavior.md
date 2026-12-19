# 行为：写盘外置、按需读回与 sidecar 缺失的前端表现

## Before

委托回执行的重 `fileChanges` 全量内联在 `.ui.json`。每次 append / debounce flush 重写整个
文件（体积随会话历史增长到 70 MB+），冷读解析整份 JSON；WS historyPage 已在出向剥离
`diffText` 发轻量摘要，点击文件时前端用 `GET /api/sessions/:sid/file-changes` 回读 `.ui.json`
取得全量 diff。启动收缩只裁行/清洗字段，即使没有任何改动也会重写主档。详见图。

```mermaid
flowchart LR
  A["append / debounce flush"] --> B["整档原子写 .ui.json（含全量 diffText）"]
  B --> C["冷读：解析整份 .ui.json"]
  C --> D["WS historyPage：投影剥离 diffText → 轻量摘要"]
  D --> E["点击文件：GET /api/sessions/:sid/file-changes"]
  E --> C2["读 .ui.json 取 inline 全量 fileChanges"]
  C2 --> F["Canvas diff 阅读面"]
```

## After

重 `fileChanges` 在落盘时先 durable 写入旁路 `sessions/<sid>.fc/<key>.json`，主档行只落
轻量摘要 + `fcRef {key, files, bytes}`。WS 出向额外剥离 `fcRef`，所以同一页的 historyPage
出向与迁移前逐字节一致。按需接口对 inline 旧行与 `fcRef` 新行都返回同形全量；`fcRef` 畸形
或旁路缺失时返回 `found:false`（HTTP 404），不拿轻量摘要冒充。收缩在无裁剪、无清洗、无
外置时同 size no-op 不重写。删除会话连带删 `<sid>.fc/`，fork 复制被引用的旁路。

```mermaid
flowchart TB
  W["append / save / flush / shrink"] --> N{"行含重 fileChanges?"}
  N -->|"否"| L["主档原样（轻量摘要或普通行，字节不变）"]
  N -->|"是"| S["先 durable 写 sessions/<sid>.fc/<key>.json（内容寻址，已存在同 size 则跳过）"]
  S -->|"成功"| M["主档行 = 轻量摘要 + fcRef；原子/流式写 .ui.json"]
  S -->|"失败"| X["主档不动；append 报错且不更新缓存；旧行保留"]
  M --> H["loadUiMessages 读缓存/磁盘（best-effort normalize；缺旁路历史仍可读轻量行）"]
  H --> WS["WS historyPage / injected：剥离 fcRef + 轻量投影（与迁移前逐字节一致）"]
  WS --> FE["前端卡片点击文件"]
  FE --> Q{"GET /api/sessions/:sid/file-changes"}
  Q -->|"fcRef 行 + 旁路在 / inline 旧行"| OK["200 found:true → 同形全量 fileChanges / file"]
  Q -->|"旁路缺失或 fcRef 畸形"| NF["WARN + 404 found:false error:'fileChanges not found'"]
  OK --> R["Canvas 渲染 diff"]
  NF --> ERR["前端 catch：.nf-fc-empty[data-diff-mount-fail=1] 显示 Diff not available (HTTP 404)."]
```

## 各消费路径行为

| 路径 | 行为 |
|---|---|
| `appendUiMessages` / `saveUiMessagesUnlocked` | 先 normalize；重 fileChanges 旁路 durable 后缓存/主档只持轻量行 + fcRef；旁路失败 append 报错不丢载荷 |
| `writeUiMessagesToDisk` / `writeUiMessagesStreamingToDisk` | 先 normalize 再写主档（流式版不物化整文件字符串）；失败主档不动 |
| `loadUiMessagesFromDisk` / db shadow 恢复 | best-effort normalize：旁路写失败 WARN 并保留原行，不阻断历史读；成功则缓存轻量行 |
| `shrinkOversizedUiFiles` / `shrinkOneUiFile` | 检测 `needsOffload` 即迁移旧内联行；无裁剪/清洗/外置时 no-op（不重写、不 bump mtime） |
| `forkSession` | save 前 `copyReferencedSidecars` 复制引用旁路；源旁路缺失直接报错 |
| `deleteUiMessages`（删除/清空历史/软删 TTL purge） | 删除 `.ui.json`、`.ui.idx` 同时删除 `<sid>.fc/` 整目录 |
| `findFileChanges` / REST `file-changes` | inline 旧行返回全量；fcRef 行读旁路返回同形全量；旁路缺失/畸形 WARN + `None` → 404 `found:false` |
| WS historyPage / injected / 前端线形状 | `compactOversizedMessageJson` 先移除 `fcRef` 再投影；迁移前后同页字节一致 |
| 检索（ChatSearchAdapter / MessagesEngine / RecallEngine） | 流式解码 `.ui.json`，只消费 text/attachments，轻量行不影响检索 |
| 云同步 `setSessionFromCloud` / `mergeSessionFromCloud` | 本地落盘自动外置内联行；云同步不带旁路，跨端仅 fcRef 时按需接口 404（见后续项） |
| `.ui.idx` | 主档重写时删除，重读重建 |
| `HostMigrationPack` / `SessionRetentionPolicy` | `<sid>.fc` 目录归到所属 session，随会话迁移/保留 |

## sidecar 缺失时的前端行为与降级方案

- 现状：不是静默空态也不是中性占位，而是可见错误面。后端 `SessionStore.findFileChanges`
  `:4208-4216` WARN 并返回 `None`；`SessionRoutes.queryFileChanges` `:512-514` 返回
  `found:false`，路由 `:206` 回 404。前端 `diffCanvas.js:64-65` 抛出 `Error("HTTP 404")`，
  `renderReader` 的 `.catch`（`diffCanvas.js:233-239`）渲染 `.nf-fc-empty` +
  `data-diff-mount-fail="1"`，文本 `Diff not available (HTTP 404).`。
- 最小降级文案方案（许可后实现）：`fetchFileDiffOnDemand` 抛错附带 `status`；catch 中仅
  `status === 404` 使用新 i18n 键 `panel.diffUnavailable`（zh-CN：「差异内容暂不可用（旁路
  文件缺失），可重新运行该批任务生成。」；en：「Diff unavailable (sidecar file missing).
  Re-run the batch to regenerate.」），保留空态标记；其他错误仍显示含 `err.message` 的
  诊断文案，不静默吞错。

## 验证读数

- 定向 28 套件：**238/238 passed**（含外置往返/幂等/崩溃恢复/旧行迁移/shrink no-op/两形态
  按需接口/删除清理/fork/WS 出向字节一致）。
- 根会话副本迁移：**70.55 MB → 8.89 MB**；60 个 sidecar 共 62.52 MB；同页出向 SHA 一致；
  抽样回执按需全量/单文件 diff 前后一致。

## 不在本批实现（后续项）

- 孤儿 sidecar 引用计数 GC（影响面/方案/风险见 `changes.md` 后续项第 1 节）。
- 云同步携带旁路文件（影响面/方案/风险见 `changes.md` 后续项第 2 节）。
