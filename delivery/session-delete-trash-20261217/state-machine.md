# State machine — 会话生命周期（#5140）

```mermaid
stateDiagram-v2
    [*] --> Active: 新建会话
    Active --> Archived: POST /sessions/:id/archive\narchived=true, archivedAt=now
    Archived --> Active: POST /sessions/:id/unarchive\narchived/archivedAt 清空
    Active --> Trash: 删除（消息列表/侧栏/REST DELETE 默认或 WS deleteSession）\ndeletedAt=now, 清 archived/archivedAt/hasUnread\n文件保留, activeId 迁移到同 agent 最近未删会话
    Archived --> Trash: 归档面板删除同样软删
    Trash --> Active: POST /sessions/:id/restore\ndeletedAt 清空, 回到正常列表（未归档）
    Trash --> Purged: 满 7 天 TTL（now - deletedAt >= ttlMs）\nboot sweep + 每小时循环
    Purged --> [*]: 标准/临时会话物理清理（无孤儿）
    Trash --> BotCleared: bot 会话满 7 天 TTL\nclearSessionHistoryData
    BotCleared --> Active: deletedAt 清空，保留 SessionMeta（botId 绑定）
    Active --> Purged: DELETE /sessions/:id?permanent=1\n（立即物理删除，可选）
```

## 数据位置与迁移

- 标记字段：`<dataRoot>/sessions/_index.json` → `sessions[i].deletedAt`（epoch ms，可选）。
- 老 `_index.json` 不含 `deletedAt` ⇒ Decoder 得 `None` ⇒ 视为正常会话，**无需迁移**。
- 软删期间会话文件（`<id>.json` / `.ui.json` / `.meta.json` / uploads / tool-results /
  msg-tokens / tasks）保留在原位；物理清理时沿既有 `deleteSessionData` 路径一并删除。
- TTL：默认 7 天（`SessionStore.DefaultDeletedTtlDays`）；可用系统属性
  `nebflow.session.deleteTtlDays`（>= 1）调整，`deletedTtlMs = days * 86_400_000`。
