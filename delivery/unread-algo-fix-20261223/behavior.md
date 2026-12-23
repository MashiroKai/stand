# 未读算法修复：before / after 行为

作者 2026-12-23 22:11（网页控制台）：「我们未读消息的算法还是有问题，我读过的还是显示没读」

## before（故障行为，HEAD 84d4ce1b7）

```mermaid
flowchart TD
    A[作者打开会话阅读] --> B[markConvRead 本地归零]
    B --> C["POST /conversations/{id}/read<br/>fire-and-forget .catch(()=>{})"]
    C -->|上游失败→网关 502| D[失败被吞 · 无重试]
    C -->|成功| E[服务端基线清零 · 角标灭]
    D --> F["30s 轮询 refreshConversations<br/>整表替换 conversations"]
    F -->|行 unreadCount>0（旧基线）| G[角标原地复活 · 窗还开着]
    G --> H[再点行 = already-open 早退 · 不重报]
    H --> F
```

现场取证（`~/.stand/logs/stand.log` access log）：作者 21:32–22:12 对 `grp-6fdfae60`（'nebflow!!!'）**10 次已读上报**仍反复复活 → 22:11 报障；同期 relay 隧道 plane=data auth 403 failure streak 1300→1558（上游失败为常态面）。

三处缺陷（全在 `src/main/resources/web/js/messages.js`）：

1. **已读上报 fire-and-forget**（修前 4 调用点）：网关在上游 markRead 失败时答 **502**（`RestApiCtx#friendErr` → BadGateway），一次被吞 = 服务端未读基线没清，零重试机制。
2. **REST 合并腿无「窗开着 ⇒ 到即已读」**：`refreshConversations` 整表替换行（行 unreadCount = 服务端基线），失败的上报让基线**每 30s 把角标复活**；already-open 早退只清手动位 ⇒ 永不重报。
3. **已读游标可报旧水位**：`markConvRead` 取 `chatMsgs[last] || conv.lastMessage`，缓存窗落后（补拉失败）时把 `lastReadMessageId` 报在旧水位 ⇒ 服务端把新于它的消息永远计未读。

## after（feat/unread-algo-fix-20261223，提交 31c34442d）

```mermaid
flowchart TD
    A[读 ⇒ reportConversationRead 唯一写口] --> B[先停泊后发送]
    B -->|成功| C[撤泊 · 服务端基线清零]
    B -->|失败 502/网络| D[停泊原地 pendingReadReports]
    D --> E["每拍 refreshConversations 收尾<br/>flushPendingReadReports 重发<br/>游标升级到行末条 · 水位只增不减"]
    E -->|成功| C
    E -->|仍失败| E
    F["REST 合并落定后开窗自愈<br/>开着 ∧ 非 device ∧ 无手动位 ∧ unread>0<br/>⇒ markConvRead 单点"] --> A
```

- **显示腿**：开着的会话行带回 unreadCount>0 ⇒ 重报已读 + 归零（与 WS 帧腿 / 补拉腿同语义），角标不再在阅读中复活；设备行（id 空间红线）与本地手动未读位（显式意图）两道闸不进自愈。
- **重试腿**：上报失败停泊（有界 50）→ 30s 轮询自然重发直到成功；「标为未读」显式意图作废该会话停泊项（不被重发顶掉）。
- **游标腿**：`markConvRead` 取「窗口末条 ∨ 服务端行末条」较大者，不再报旧水位。
- 设备腿 `markDeviceConvRead` 同收口（键 = row.conversationId，停泊互不混；不写本地 read_cursors 台账的红线不动）。

实测探针（`.stand/tmp/unread-algo-fix/evidence/probe-output.txt`）：

- 修前（HEAD）：上报失败后调用恒 1 条、重试机制不存在 ⇒ 服务端基线永不清，30s 轮询角标复活。
- 修后：第 1 拍失败停泊 → 第 2 拍重发成功 → 停泊清空 ⇒ 服务端基线清零。
