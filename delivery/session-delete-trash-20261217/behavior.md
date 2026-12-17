# Behavior — Before / After（#5140）

## Before

```mermaid
sequenceDiagram
    participant UI as 消息列表前端
    participant SRV as Gateway
    participant ST as SessionStore
    UI->>SRV: DELETE /api/sessions/:id（temp）或 POST /api/bots/:id/clear-history（bot）
    SRV->>ST: deleteSession / clearSessionHistory
    ST-->>SRV: 立即物理删除（或清空记录，不可恢复）
    SRV-->>UI: {deleted:true}
    Note over UI: 会话直接消失，归档面板只有「已归档会话」+ 旧空态
```

## After

```mermaid
sequenceDiagram
    participant UI as 消息列表前端
    participant SRV as Gateway
    participant ST as SessionStore
    UI->>SRV: DELETE /api/sessions/:id
    SRV->>ST: softDeleteSession(id, now)
    ST-->>SRV: deletedAt=Some(now)，隐藏但保留文件
    SRV-->>UI: {deleted:true, softDeleted:true, deletedAt, ttlMs}
    SRV-->>UI: WS broadcast sessionDeleted (GLOBAL)
    UI->>SRV: 打开归档面板 → GET /api/sessions/deleted
    SRV-->>UI: {sessions:[已删会话], ttlMs, ttlDays}
    Note over UI: 归档面板最底部「已删除」区，显示剩余 N 天/小时 + 恢复
    UI->>SRV: 点击恢复 → POST /api/sessions/:id/restore
    SRV->>ST: restoreSession(id)（清 deletedAt）
    SRV-->>UI: {ok:true, restored:true, session}
    SRV-->>UI: WS broadcast sessionRestored
    Note over UI: 会话回到正常消息列表
    loop 启动 + 每小时
        SRV->>ST: purgeExpiredDeleted(now)
        Note over ST: now - deletedAt >= 7d ⇒ 物理清理\n（bot 会话保留 meta 只清历史）
    end
```

## 关键行为点

- **已删除会话不在消息列表出现**：`GET /api/sessions`、WS `sessionList` 与前端
  `getBotAndTempSessions` 都排除 `deletedAt` 会话；前端收到 `sessionDeleted` 也即时从
  `state.sessions` 移除。
- **当前打开的会话被删除**：`deleteConversationSession` 在 `state.activeSessionId === id` 时调用
  `returnToMainSession()`；后端 `softDeleteSession` 将 `activeId` 迁移到同 agent 最近未删会话
  （无则 `""`）并刷新 `activeMessagesRef`。
- **恢复后回到列表**：restore 清 `deletedAt`（软删已清归档标记），前端把响应 `session` 合并回
  `state.sessions` 并 `sendWs({type:'listSessions'})` + `refreshSessionPreviews()`。
- **手动立即永久删除**：保留 `DELETE /api/sessions/:id?permanent=1` 复用既有物理删除路径。
- **i18n**：新增键均以 `messages.trash*` 前缀（避开硬禁 `messages.delete*`/`messages.recall*`），
  zh/en 对称且在代码中有精确消费点。
