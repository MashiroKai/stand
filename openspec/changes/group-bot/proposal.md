# 群聊 Bot 通道（双向桥）

## Why

Bot 目前只有单聊面：创建者与本机 Bot 对话，Bot 的代发消息通过 `sendGroupAsAgent` 进群，但**群里的 `@` 回不来**——群消息由服务端扇出给成员设备，没有任何一方把「这条消息在叫这个 Bot」翻译成 Bot 会话的输入。作者 2026-12-12 裁定：群聊 Bot 的本质是**双向桥**（Bot 消息转发进群，群 `@` 触发注入给 Bot），不是第三种会话形态。

同时存在两个真实缺口，必须一起解决，否则桥是半截的：

1. **身份缺口**。服务端消息行只有 `sender_id`，Bot 身份（`senderBot`）是批5（2026-12-12）的**客户端自播**键：`FriendService.replaySelfSend` 本地落盘、`message_new_payload` 组装帧时**不带该键**（`D:\stand\link-server\src\friends.rs:359-417` 的 8 键集合里没有 `senderBot`，服务端全局搜 `senderBot` 零命中）。因此本机代发在别处回放、或从服务端补拉时，Bot 身份整体丢失。群桥要求「谁家的哪个 Bot 说了这句话」是**服务端权威**，不能靠发送端记忆。
2. **归属缺口**。群成员表 `conversation_members` 只有人类行，`role` 的 `CHECK` 是 `('owner','admin','member')`（`D:\stand\link-server\src\store.rs:1762-1769`）；Bot 没有成员身份，服务端无法判断「这个 Bot 属于哪个群」，`@` 也就无法被任何一端裁决。

## What Changes

在 `link-server` 增加一张群内 Bot 名册与一条两阶段入群流程，把 `senderBot` 从客户端自播升级为**服务端落库 + 权威回放**，在既有的**冻结校验序链尾**追加两个校验步骤（`senderBot` 归属、`mentions` 补全），并在引擎侧增加一个**群桥**：群 `@` 消息经既有 `handleBridgeMessage` 单点注入 Bot 原会话，Bot 的最终回复经既有 `sendGroupAsAgent` 回到群。

作者 2026-12-12 冻结裁定（本次落地的边界，逐条不擅改）：

| 编号 | 裁定 |
| --- | --- |
| A | 入群 = **创建者申请 + 群主/管理员批准**（创建者须是群成员） |
| B | 入群即**预授权**，`@` 回复直发不逐条确认 |
| C | 入群期间**只关所有者直聊**；转交 / `@Bot` / 项目派活 / Mail 照常 |
| D | Bot 可读**所在群全量历史**（本地 `social.db`） |
| E | 一 Bot 至多一群，一群可多 Bot；管理权归创建者，他人只读 |
| F | **不做限速、不做任何工具限制**（既有工具面原样，不新增限速；服务端既有通用桶不动） |
| G | 本质 = **双向桥** |

范围分五批（详见 `design.md` §10 与 `tasks.md`）：批 0 只读 CLI（可与批 1 并行）、批 1 服务端、批 2 引擎、批 3 前端、批 4 增强。**本 change 只出规格，不含业务代码**：`tasks.md` 全部未勾选，实施在后续批次。

## Non-Goals

- **不新开会话**。Bot 的原会话（`BotRecord.sessionId`）即工作会话；群桥只写 `bridges` 绑定，不复制消息、不分叉历史。
- **不给 Bot 成员身份**。Bot 不占 `GROUP_MEMBER_CAP`（50，`D:\stand\link-server\src\store.rs:10820`），不进 `GET /api/groups/{gid}/members` 的 `members` 数组。
- **不动 `group_member_events`**。它的 `kind` 有 `CHECK`（6 个值，`store.rs:1799-1808`），Bot 事件走新表，零 DDL 改动。
- **不重排冻结校验序**。既有 7 步位置一字不动，新步骤只追加在链尾。
- **不新增限速桶**（裁定 F）。既有 `{uid}:msg` 30/60s（`D:\stand\link-server\src\groups.rs:523`）与桥面 `rateLimiter.check("bridge")`（`src\main\scala\nebflow\gateway\WebSocketRoutes.scala:1086`）原样生效——「不做限速」= **不新增 per-group/per-bot 限速**，不是绕过既有通用桶。
- **不给群里加工具面**。权限卡不进群（secret 与权限决策仍归所有者会话）。
- **不重做前端渲染骨架**。身份呈现沿用单点 `createBotIdentityPill`（`src\main\resources\web\js\components\botIdentityPill.js:246`）与行装配单点 `chat/messageRow.js`。

## Open Questions（需作者拍板，5 项）

背景、推荐默认、备选与影响面见 `design.md` §11。摘要：

1. Bot 之间能否互相 `@`（当前推荐：不能，`senderBot` 行强制清空 `mentions`）。
2. 问题卡送回时机与同题冲突（当前推荐：全题答完自动送回 + 保留「提前送回」；同题先答先得）。
3. 默认 Bot（`isDefault`）可否入群。
4. 群主/管理员可否移出他人创建的 Bot（当前推荐：可）。
5. `@` 触发是否自动附带前文若干条（当前推荐：不附带，Bot 用 `SocialRead` 自取）。

在这 5 项定稿前，本 change 的规格按「推荐默认」写成明确可验收行为；任一项被推翻时只改对应 Scenario，不重排其它 Requirement。
