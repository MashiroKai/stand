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

## 五项裁定（作者 2026-12-12 23:54 定案，已闭合）

原「待拍板」5 项已全部定案。前 4 项采纳原推荐默认；第 5 项**推翻原推荐**，改为固定附带前 N 条。规格与任务已按定案写死，不再有待裁定分支。

| # | 议题 | 定案 | 落点 |
| --- | --- | --- | --- |
| 1 | Bot 之间能否互相 `@` | **不能**：带 `senderBot` 的行强制清空 `mentions` | `GBP-REQ-004`、`design.md` §4.2、`tasks.md` 批 1 |
| 2 | 问题卡送回时机 / 同题冲突 | **全题答完自动送回** + 保留「提前送回」；同题**先答先得** | `GBP-REQ-008`、`GBP-SCN-020/022` |
| 3 | 默认 Bot（`isDefault`）可否入群 | **可以**，仍须两阶段审批 + **显式指定群内显示名** | `GBP-REQ-002`、`GBP-SCN-028` |
| 4 | 群主/管理员可否移出他人 Bot | **可以移出**；改档案**仍仅创建者** | `GBP-REQ-003`、`GBP-SCN-006` |
| 5 | `@Bot` 触发是否自动附带前文 | **固定附带前 N 条**（默认 N=10，带截断与排除保护；不改服务端协议字段） | `GBP-REQ-011`、`GBP-SCN-026/027`、`design.md` §6.1 |

第 5 项的定案把「前文附带」从原批 4 增强项**上移为批 2 的核心交付**：注入形态本身现在就是验收对象，而不是可选项。`SocialRead` 仍保留，用于 Bot 需要**更早**上下文时按需读取；附带的前文只解决「指代不清的短句」这一类即时上下文。
