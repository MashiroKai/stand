# 行与旁路 sidecar 的状态机：内联重载荷 → 外置引用 → 删除/迁移

## Before

本批之前 `UiMessage.User.fileChanges` 只有一个持久形态：全量 JSON 内联在 `.ui.json` 行内
（`files[].diffText` 可达数 MB / 行），写入是整档原子重写，没有任何旁路文件或内容寻址状态；
收缩只做裁行与字段清洗。删除会话删 `.ui.json` / `.ui.idx`；fork 复制主档；没有「旁路文件
存在但主档未引用」或「主档引用但旁路缺失」的显式语义。

```mermaid
stateDiagram-v2
  [*] --> InlineHeavy: 追加/保存重 fileChanges 行（全量内联）
  InlineHeavy --> InlineHeavy: 每次落盘整档重写（体积随行数增长）
  InlineHeavy --> Gone: 删除会话 / 裁掉旧行
  InlineHeavy --> Forked: fork 复制整份主档
  Forked --> InlineHeavy: 独立继续写入
```

## After

重 `fileChanges` 行落盘后是多态收敛的：主档行只保留轻量摘要 + `fcRef{key,files,bytes}`；
全量载荷在 `sessions/<sid>.fc/<key>.json`（key 由 payload 的 SHA-256 前 32 hex 内容寻址）。
写入顺序固定为「旁路 durable 成功 → 主档原子重写」；旁路失败则主档不动并向上报错。崩溃
在两步之间只会留下旧的内联行（下次读/写/收缩幂等重试）；不存在主档引用已提交而旁路未写
成功的中间态。无重字段的小回执没有旁路状态，保持原内联字节形态。

```mermaid
stateDiagram-v2
  [*] --> InlineHeavy: 旧行 / 直接构造的重 fileChanges 行
  [*] --> InlineLight: 普通文本行 / 无重字段回执
  InlineLight --> InlineLight: 落盘原样（字节形态不变）
  InlineHeavy --> SidecarDurable: normalize / shrink 检测到 HeavyDiffFields
  SidecarDurable --> Offloaded: 旁路 durable 成功（同 key 已存在同 size 则复用）
  SidecarDurable --> InlineHeavy: 旁路写失败（主档不动，append 报错且不更新缓存）
  Offloaded --> Offloaded: 重复 normalize / 落盘 / 收缩（同 payload 同 key，不重写旁路；主档 no-op 不重写）
  Offloaded --> Offloaded: 追加新回执行
  Offloaded --> SidecarMissing: 主档 fcRef 的旁路文件被删/丢失/畸形
  SidecarMissing --> Offloaded: 旁路重新就位（同 key 写入/修复）
  SidecarMissing --> SidecarMissing: 按需接口 WARN + found:false（404），不拿摘要冒充
  Offloaded --> ForkCopied: forkSession 复制所有被引用 sidecar
  ForkCopied --> ForkCopied: 新会话独立读写（缺失源旁路则 fork 报错，不产生空引用）
  Offloaded --> Deleted: deleteUiMessages（硬删/清空历史/软删 TTL）
  ForkCopied --> Deleted: deleteUiMessages
  SidecarMissing --> Deleted: deleteUiMessages
  Deleted --> [*]: 删除 .ui.json + .ui.idx + 整个 <sid>.fc/
```

| 状态 | 主档 | 旁路 | 转移判据 / 结果 |
|---|---|---|---|
| `InlineLight` | 轻量行（无重字段） | 无 | 落盘逐字不变；`normalize` fast path 直接返回 |
| `InlineHeavy` | 含全量 `diffText` 的旧行/新行 | 可能无（崩溃恢复场景可能已有同 key 旁路） | 读历史 best-effort normalize；下次落盘/append/启动收缩触发外置；旁路失败保留原行或报错 |
| `SidecarDurable` | 尚未改写的旧主档 | 已 durable 写入 `<key>.json` | 主档重写前崩溃的唯一中间态；重试时同 key 幂等复用；后续 `Offloaded` |
| `Offloaded` | 轻量摘要 + `fcRef` | `<sid>.fc/<key>.json` 完整载荷 | 重复 normalize 同 key 不重写；暖缓存 shrink 无可改时同 size/mtime no-op |
| `SidecarMissing` | 轻量摘要 + `fcRef` | 文件缺失/损坏 | 历史与 WS 出向仍可用轻量摘要；按需接口返回 `None` → 404 `found:false` 并 WARN |
| `ForkCopied` | 新会话轻量行 + 同 key `fcRef` | 复制到 `<newSid>.fc/<key>.json` | fork 前先复制引用 sidecar；源缺失报错不建孤儿引用 |
| `Deleted` | 删除 `.ui.json` / `.ui.idx` | 删除整个 `<sid>.fc/` | `deleteUiMessages` 统一入口（含清空历史、TTL 软删清理） |

## 收缩 no-op 判据

- 冷路径 `planShrinkUiFile`（流式扫描、不保留消息）+ `rewriteShrunkUiFileStreaming`（逐行
  清洗/外置后流式写新档）：`changed = sanitized || needsOffload(msg)`；无裁剪/清洗/外置时
  不重写文件。
- 暖缓存 `shrinkOneUiFile`：`sanitizedChanged || cached.length > MaxStoredUiMessages ||
  cached.exists(needsOffload)` 全假时返回同 size、同 mtime 的 no-op；否则走冷路径流式重写并
  驱逐缓存。
- 外置后主档行不含 `HeavyDiffFields`，`needsOffload` 恒假 ⇒ 二次启动收缩与二次 normalize
  均不产生写入。

## 后续状态维护（不在本批实现）

- **孤儿 sidecar GC**：`Offloaded → Deleted` 之外的「行被裁掉/替换、文件仍在」会留下无引用
  旁路；建议按会话读活引用集合 + 宽限期只删非活 key（详见 `changes.md` 后续项）。
- **未来云同步的旁路处理**：基线 `49792a288` 无会话云同步（账号云同步只含
  `llm_config`/`secrets`/`favorites`/`panel`，云会话同步端点已删除），本批无跨端回退；
  若未来恢复会话云同步，对端可能出现只有 `fcRef` 而无旁路的 `SidecarMissing` 态，需同时
  扩同步旁路或明确降级（详见 `changes.md` 后续项）。
