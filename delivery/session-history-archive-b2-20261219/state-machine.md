# State Machine

## Before

- 消息仅存在两种位置：活跃窗口（`.ui.json`，最多 1600 条）；被裁出窗口首部的消息进入「已丢弃」终态，没有归档、没有 manifest、没有降级态。
- 裁剪后 `total = windowLen`，历史分页到窗口首部即结束；无 `lostBefore`/`archivedCount`/`archiveDegraded` 概念。

```mermaid
stateDiagram-v2
    [*] --> ActiveWindow: 追加消息
    ActiveWindow --> ActiveWindow: 未超 1600 条
    ActiveWindow --> ActiveWindow: 超 1600 条 → 丢弃窗口首部消息
    ActiveWindow --> Discarded: 被裁消息（不可恢复）
    ActiveWindow --> [*]: 删除会话
```

## After

- 活跃窗口（`ActiveWindow`）：`.ui.json` 中的消息，全局序号 `[windowBaseOrdinal, total)`；追加时可临时超过 1600 条，待 flush 触发归档+裁剪。
- 归档中/已归档（`Archived`）：写入 `seg-<gen>.json` + `.idx`，由 `manifest.archivedCount` 与 `windowBaseOrdinal` 界定；归档段只读，全局序号稳定。
- 裁剪：仅当归档段 + manifest 落盘成功后，重写裁剪后的 `.ui.json` 并前移 `windowBaseOrdinal`；消息由 `ActiveWindow` 进入 `Archived`，不重编号。
- 降级（`ArchiveDegraded`）：归档失败时不裁剪、保留 `ActiveWindow` 并标 `archiveDegraded=true`；下次 flush/shrink 重试，成功后清除降级。
- 崩溃恢复：重启后对齐 `manifest.windowBaseOrdinal`、`windowHeadKey` 与磁盘窗口首条；按消息键去重窗口首部与归档尾重叠；孤立正式段可被 manifest adopt。
- 丢失（`Lost`）：仅存在于上线前已裁剪且无 manifest 的会话（窗口满 1600 条时 `lostBeforeUnknown=true`，`lostBefore=null`）；新会话精确 `lostCount=0`。B2 不主动强制丢行，归档失败不产生 Lost。
- 会话删除：级联删除 `history/` 归档目录。

```mermaid
stateDiagram-v2
    [*] --> ActiveWindow: 新会话首条消息 / flush 写初始 manifest(lostUnknown=false)
    ActiveWindow --> ActiveWindow: append（可临时 >1600，待 flush）
    ActiveWindow --> Archiving: flush/shrink 检测需裁剪
    Archiving --> Archived: seg.tmp → fsync → rename → .idx → 原子 manifest
    Archived --> Trimmed: 归档成功后原子重写 .ui.json（前移 windowBaseOrdinal）
    Archiving --> ArchiveDegraded: 写段/manifest 失败
    ArchiveDegraded --> ActiveWindow: 不裁剪保留未裁窗口，下次 flush 重试
    ArchiveDegraded --> Archiving: 重试成功清除降级
    Trimmed --> ActiveWindow: 新消息继续追加（窗口基序号不变）
    ActiveWindow --> Recovered: 崩溃/重启（无有效裁剪）
    Archived --> Recovered: 崩溃在 manifest 后、裁剪前
    Recovered --> ActiveWindow: 按 windowHeadKey/messageKey 去重对齐
    ActiveWindow --> [*]: 删除会话（级联 history/）
    Archived --> [*]: 删除会话
    ActiveWindow --> Lost: 仅上线前无 manifest 且已裁（数量未知）
```
