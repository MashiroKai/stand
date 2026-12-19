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
  NF --> ERR["前端 catch：仅 status=404 渲染两行可读文案（panel.diffUnavailable + panel.diffUnavailableHint），保留 .nf-fc-empty[data-diff-mount-fail=1]；其它错误仍显示含诊断信息的文案"]
```

## 各消费路径行为

| 路径 | 行为 |
|---|---|
| `appendUiMessages` / `saveUiMessagesUnlocked` | 先 normalize；重 fileChanges 旁路 durable 后缓存/主档只持轻量行 + fcRef；旁路失败 append 报错不丢载荷 |
| `writeUiMessagesToDisk` / `writeUiMessagesStreamingToDisk` | 先 normalize 再写主档（流式版不物化整文件字符串）；失败主档不动 |
| `loadUiMessagesFromDisk` / db shadow 恢复 | best-effort normalize：旁路写失败 WARN 并保留原行，不阻断历史读；成功则缓存轻量行 |
| `shrinkOversizedUiFiles` / `shrinkOneUiFile` | 冷路径 `planShrinkUiFile`（流式扫描、不保留消息）+ `rewriteShrunkUiFileStreaming`（逐行清洗/外置后流式写新档，不物化整份 JSON）迁移旧内联行；暖路径无裁剪/清洗/外置时同 size no-op（不重写、不 bump mtime） |
| `forkSession` | save 前 `copyReferencedSidecars` 复制引用旁路；源旁路缺失直接报错 |
| `deleteUiMessages`（删除/清空历史/软删 TTL purge） | 删除 `.ui.json`、`.ui.idx` 同时删除 `<sid>.fc/` 整目录 |
| `findFileChanges` / REST `file-changes` | inline 旧行返回全量；fcRef 行读旁路返回同形全量；旁路缺失/畸形 WARN + `None` → 404 `found:false` |
| WS historyPage / injected / 前端线形状 | `compactOversizedMessageJson` 先移除 `fcRef` 再投影；迁移前后同页字节一致 |
| 检索（ChatSearchAdapter / MessagesEngine / RecallEngine） | 流式解码 `.ui.json`，只消费 text/attachments，轻量行不影响检索 |
| 云同步 `setSessionFromCloud` / `mergeSessionFromCloud` | 基线 `49792a288` 的账号级云同步只含 `llm_config`/`secrets`/`favorites`/`panel`，会话云同步与文件同步端点已删除，上述方法在基线全仓无生产调用者；本批未改变既有跨设备能力（证据：`evidence/cloud-sync-baseline-check.md`）。未来若恢复会话云同步，本地落盘仍会自动外置内联行，但须同时携带/处理旁路（见后续项） |
| `.ui.idx` | 主档重写时删除，重读重建 |
| `HostMigrationPack` / `SessionRetentionPolicy` | `<sid>.fc` 目录归到所属 session，随会话迁移/保留 |

## sidecar 缺失时的前端行为（已实现的最小降级）

- 后端：`SessionStore.findFileChanges` WARN 并返回 `None`；`SessionRoutes.queryFileChanges`
  返回 `found:false`，路由回 404。
- 前端 `fetchFileDiffOnDemand`（`diffCanvas.js:64-70`）在 `!res.ok` 时抛出带
  `err.status = res.status` 的 Error；`renderReader` 的 `.catch`（`diffCanvas.js:235-254`）
  清掉加载态并保留 `.nf-fc-empty` + `data-cv-hint="empty"` + `data-diff-mount-fail="1"`：
  - 仅 `err.status === 404`：渲染两行用户可读文案（不出现「旁路」「sidecar」「HTTP 404」等
    内部词）：
    - 主行 `panel.diffUnavailable`：zh「差异详情暂不可用」/ en "Diff details aren't available
      right now"（`locales/zh-CN.js:38` / `locales/en.js:38`）
    - 次行 `panel.diffUnavailableHint`：zh「文件差异内容目前不随会话同步到其他设备；如果这条
      消息就是在当前设备生成的，重新运行该任务即可。」/ en "File diffs aren't synced across
      devices yet. If this message was created on this device, run the task again to
      regenerate it."（`locales/zh-CN.js:39` / `locales/en.js:39`）
  - 其它错误（非 404、200 缺 `file`、渲染/挂载失败）：继续显示含诊断信息的文案（如
    `Diff not available (HTTP 500).`），不吞错。
- 字数预算：zh-CN 次行为作者逐字指定的 47 字 > L1 40 字上限，已登记进
  `scripts/copy-budget-baseline.json`（`panel.diffUnavailableHint`），不缩写；en 未超限。

## 验证读数

- 外置/收缩定向：shrink 流式重构后 7 套件（`FileChangesOffloadSpec`、
  `SessionRoutesFileChangesSpec`、`UiMessageFileChangesSpec`、`SessionShrinkStreamingSpec`、
  `SessionStoreUiCacheLruSpec`、`SessionStoreHistorySpec`、`SessionStoreThreeStateSpec`）
  60/62 通过；唯二失败为 `SessionStoreThreeStateSpec` 两条 C8 大样本用例在 I/O 争用下 30s
  超时（隔离重跑两次仍超时；该用例走 DB 影子写入路径，本批 diff 未触及，重构前也曾随 I/O
  波动 35.1s 超时 / 20.7s 通过；详 `changes.md` 定向验证）。重构前定向 28 套件 238/238 通过。
- 前端定向：`check-dead-copy-keys` 0 零消费键；`check-copy-budget` 通过（命中均在基线）；
  `check-diff-design-single-source` PASS；`check-canvas-hint-tokens` PASS；`diff-entry-gate`
  5/5；临时 Playwright 捕获验证 zh-CN/en 404 两行文案与 zh-CN 500 诊断文案（`screenshots.md`）。
- 根会话副本迁移：**70.55 MB → 8.89 MB**；60 个 sidecar 共 62.52 MB；同页出向 SHA 一致；
  抽样回执按需全量/单文件 diff 前后一致。
- Top1 副本迁移：见 `changes.md`「Top1 会话实证」。

## 不在本批实现（后续项）

- 孤儿 sidecar 引用计数 GC（影响面/方案/风险见 `changes.md` 后续项第 1 节）。
- 未来恢复会话云同步时携带/处理旁路文件（影响面/方案/风险见 `changes.md` 后续项第 2 节）。
