# 群聊 Bot 通道 · 设计

> 状态：**五项裁定已定案**（作者 2026-12-12 23:54，见 §12）→ 可进批 1 实施。本文件只出规格，不含业务代码。
> 规格正文见 `specs/group-bot-channel/spec.md`；批次拆解见 `tasks.md`；动机见 `proposal.md`。

## 0. 结论摘要

群聊 Bot 不做第三种会话语义，做**双向桥**：① 群 `@` 消息 → 注入 Bot 原会话的**用户消息**；② Bot 的 turn 最终回复 → 经既有群发出口回群。桥的两条腿各自**只有一个落点**，任何第二条路径都算实现错误：

| 腿 | 唯一落点 | 源码位置 |
| --- | --- | --- |
| 群 → Bot | `handleBridgeMessage` | `src/main/scala/nebflow/gateway/WebSocketRoutes.scala:1074` |
| Bot → 群 | `sendGroupAsAgent` | `src/main/scala/nebflow/neblink/social/FriendService.scala:1894` |
| `@` 裁决 / Bot 身份归属 | `group_send_message` | `D:\stand\link-server\src\groups.rs:491` |

![群聊 Bot 双向桥：两条腿的唯一落点](./figs/bridge-flow.svg)

三处**必须先接受的既有约束**（实核得出，不是设计选择）：

1. **服务端今天完全不认识 Bot**。`link-server/src/*.rs` 全局搜 `senderBot` / `sender_bot` / `mentions` **零命中**；`messages` 表无相关列（`store.rs:1228-1237`）。今天的 `senderBot` 是**客户端自播键**：`replaySelfSend` 本地落库 + `sendGroupAsAgent` 把身份塞进本地行，而 `message_new_payload` 的 8 键集合里没有它（`friends.rs:359-417`）。⇒ 「别处回放 / 服务端补拉」必然丢身份，群桥必须先把它变成服务端权威列。
2. **`group_member_events.kind` 有 CHECK**（6 值，`store.rs:1800-1804`），Bot 事件不能塞进去 ⇒ 必须新表。
3. **`GroupLatestEvent.actor/subject` 是必填 `FriendPublic`**（`model.rs:1309-1320`），机器人不是用户 ⇒ Bot 的事件无法搭 `latestEvent` 的车（与简报「`latestEvent` 加性 `kind`」的简写口径冲突，见 §13-D1）。

## 1. 现状：源码实核

### 1.1 服务端群面（`link-server`，只读核对）

| 事实 | 锚点 |
| --- | --- |
| 群发冻结校验序（7 步）与「不得重排」注释 | `groups.rs:24-27`、`480-485` |
| `group_gate`：群不存在 `404 group_not_found`、已解散 `403 group_disbanded`、非成员 `403` | `groups.rs:76-84` |
| 「404 = 路由/服务缺席 ⇒ 前端 `neblinkOff`」能力探测先例 | `groups.rs:68-73` |
| 发信：长度上限 4000（`422 invalid_length`）→ `{uid}:msg` 30/60s（`429`）→ `origin` 枚举 `agent|user`（缺省 `user`，非法 `422 invalid_origin`）→ 附件解析 | `groups.rs:513-567` |
| 发信落库：`insert_message_bound`（单写入点，含 reply 目标参数） | `groups.rs:580-593` |
| 扇出：逐成员 `message_new`，`eventId = message_event_id(mid)`（确定性） | `groups.rs:624-643` |
| 成员面：`GET …/members` 以 `conversation_members` 为准 | `groups.rs:451-478` |
| 群摘要单点装配 `group_summaries`（`GET /api/groups` 与 bootstrap 共用） | `groups.rs:177-217` |
| 踢人决策序（冻结注释） | `groups.rs:705-761` |
| 路由表 | `groups.rs:875-905` |
| `conversation_members.role` CHECK = `('owner','admin','member')` | `store.rs:1762-1769` |
| `group_member_events(kind)` CHECK 6 值 | `store.rs:1799-1808` |
| `messages.kind TEXT DEFAULT 'text'`，**无 CHECK** | `store.rs:1231` |
| `GROUP_MEMBER_CAP = 50` | `store.rs:10820` |
| 加性列迁移先例（`origin`/`client_msg_id`/`created_ms`/`sender_device_id`/`reply_to_*`） | `store.rs:1347,1372,1393,1888,1961` |
| 群列表 join `group_member_events` 取 `MAX(id)` 投影 | `store.rs:9157,9248-9251` |
| `MessageDto` 无 bot 字段 | `model.rs:877-891` |
| `GroupSummary` 现字段集 | `model.rs:1230-1260` |
| `GroupLatestEvent`（`actor`/`subject` 必填） | `model.rs:1309-1320` |
| 投递窗口三层史（服务端 era1/2/3、**历史唯一真源在客户端本地库**） | `docs/social-delivery-window-change.md:1-19` |

### 1.2 引擎面（`stand`）

| 事实 | 锚点 |
| --- | --- |
| `BotRecord`（含 `sessionId`、`groupId` 现状字段） | `src/main/scala/nebflow/core/BotStore.scala:50-65` |
| Bot 会话 id = `bot-sess-<botId>` | `BotStore.scala:102,216` |
| botId = `bot-` + 8 hex（**非全局唯一**） | `BotStore.scala:215` |
| `SessionMeta.bridges` 为桥绑定表 | `src/main/scala/nebflow/shared/SessionMeta.scala:14` |
| `handleBridgeMessage` 签名 + 注入前 `rateLimiter.check("bridge")` | `WebSocketRoutes.scala:1074,1083` |
| 权限卡回答回灌 `forwardInteractionAnswer` | `WebSocketRoutes.scala:672` |
| `BridgePlugin` 面：`listPendingAsks` / `forwardInteractionAnswer` | `src/main/scala/nebflow/bridge/BridgePlugin.scala:100-127` |
| 飞书桥实现（可参照的完整桥） | `src/main/scala/nebflow/social/FeishuBridgePlugin.scala:23-29,382,665,743` |
| 托管设备资格 `InstanceRoleStore.allowsSocialChannels` | `src/main/scala/nebflow/social/InstanceRoleStore.scala:225-229` |
| 群发出口档位 `off/ask/auto`、`auto` 超限**降级 ask**、桶 `FriendMessagingGuard` per-target 20/h + 全局 60/h（桶键已加性含群 id） | `FriendService.scala:1876-1889,1894` |
| 代发落库与本地回放（`senderBot` 自播） | `FriendService.scala:1955,2356` |
| 补拉入口 | `FriendService.scala:1446` |
| `FriendPullTrigger` 枚举（补拉触发来源） | `FriendService.scala:70-89` |
| 既有 `senderBot` 模型 `{id,name?}`（**无 owner**） | `src/main/scala/nebflow/neblink/core/NeblinkModel.scala:1248-1266` |
| 解码只读 `id`/`name`（⇒ 加 `owner` 向后兼容） | `NeblinkModel.scala:1536-1546` |
| 本地 `social.db` schema=2，`messages.sender_bot` 列已存在（批5 加性） | `src/main/scala/nebflow/neblink/social/SocialHistoryStore.scala:44-47,71-84,190-198` |
| 本地群名册/成员表已存在 | `SocialHistoryStore.scala:101-111` |
| `searchMessages` 已支持 query/scope/targetId/targetName/since/until/limit | `SocialHistoryStore.scala:757-767` |
| 本地库无 `mentions` 查询 | `SocialHistoryStore.scala`（`def mentions` 零命中） |
| `SocialRead` 授权面 = root／ask／**非后台 agent 会话** | `src/main/scala/nebflow/core/tools/SocialReadTool.scala:121-124`；`src/main/scala/nebflow/shared/SessionScope.scala:45-62` |
| 问询单点 `InteractionHub`（`ListPendingAsks`/`ListAllPendingAsks`/`Answered`） | `src/main/scala/nebflow/agent/InteractionHubCommand.scala:25,45,67` |
| secret 题槽 `SecretSlotsOf`/`SecretSlotSpec` | `InteractionHubCommand.scala:137,200-206` |
| 题目 JSON 键 `id/question/options/multiple/secret` | `src/main/scala/nebflow/core/tools/AskUserQuestionTool.scala:350-370` |
| CLI `stand messages` 今天读**保留消息窗口**（非 social.db），默认动作 `query` | `src/main/scala/nebflow/cli/MessagesCommand.scala:11-22` |
| `SocialReadAudit` 审计写盘 | `src/main/scala/nebflow/core/tools/SocialReadAudit.scala:1-30` |
| composer `@` 本地解析（边界正则 + 最长匹配） | `src/main/resources/web/js/composerBotChips.js:18-40` |
| `@` 候选快照（bots/friends/groups/devices） | `src/main/resources/web/js/botComplete.js:97-108` |
| footer 身份牌单点 `createBotIdentityPill` | `src/main/resources/web/js/components/botIdentityPill.js:246` |
| 行装配单点（作者槽/agent 行/bot 行） | `src/main/resources/web/js/chat/messageRow.js:259-262,296-312` |
| 群消息行 footer / 发送者解析 | `src/main/resources/web/js/messages.js:5149-5153,5227-5300` |

### 1.3 由实核得出的三条设计禁令

- **禁双实现**：`@` 解析、`senderBot` 落库、群成员/名册装配、本地查询，各只许一处。
- **禁重排**：`group_send_message` 既有 7 步位置一字不动。
- **禁新桶**（裁定 F）：不新增服务端或客户端限速桶；既有 `{uid}:msg`、桥面 `bridge` 桶、`FriendMessagingGuard` 原样。

## 2. 身份与数据模型

### 2.1 群内 Bot 名册（服务端新表）

```sql
CREATE TABLE IF NOT EXISTS group_bots (
  conversation_id TEXT NOT NULL,              -- grp-<uuid>
  owner_user_id   TEXT NOT NULL,              -- 创建者（= Bot 所有者）
  bot_id          TEXT NOT NULL,              -- 本地 bot-<8hex>，非全局唯一
  display_name    TEXT NOT NULL,              -- 群内唯一显示名
  intro           TEXT NOT NULL DEFAULT '',
  avatar_json     TEXT,                       -- 入群时头像快照
  host_device_id  TEXT,                       -- 托管设备（触发判定侧）
  state           TEXT NOT NULL,              -- pending|approved|active|removed
  created_ms      INTEGER NOT NULL,
  approved_ms     INTEGER,
  activated_ms    INTEGER,
  removed_ms      INTEGER,
  removed_by      TEXT,
  expires_ms      INTEGER,                    -- 挂起 7 天失效
  PRIMARY KEY (conversation_id, owner_user_id, bot_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_group_bots_name
  ON group_bots(conversation_id, display_name)
  WHERE state <> 'removed';                   -- 群内显示名唯一（活动态）
```

- **身份 = `(owner_user_id, bot_id)`**，不是 `bot_id`：`bot-` + 8 hex 来自 UUID 前缀（`BotStore.scala:215`），跨设备碰撞概率非零。
- **不占 50 上限**：`GROUP_MEMBER_CAP` 只在 `conversation_members` 插入路径上判（`store.rs:10820`），`group_bots` 不入该表 ⇒ 天然不占额。`member_count` 投影（`group_member_rows`/计数）也不受影响。
- **不进 `members` 接口**：`GET …/members` 的 `members` 数组语义保持「人类成员」（`groups.rs:451-478` 不动）。
- **一 Bot 至多一群**（裁定 E）：`(owner_user_id, bot_id)` 在**非 removed** 状态下唯一：
  `CREATE UNIQUE INDEX … ON group_bots(owner_user_id, bot_id) WHERE state <> 'removed'`。
- **移除是状态而非删除**：`state='removed'` 保留行以续存事件与审计；名册查询过滤 `state IN ('approved','active')`。

### 2.2 事件账本（新表，不动 `group_member_events`）

```sql
CREATE TABLE IF NOT EXISTS group_bot_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN
                    ('bot_invited','bot_approved','bot_activated','bot_removed','bot_invite_expired')),
  owner_user_id   TEXT NOT NULL,
  bot_id          TEXT NOT NULL,
  display_name    TEXT NOT NULL,
  actor_user_id   TEXT,                        -- 批准/移除的操作者
  created_ms      INTEGER NOT NULL
);
```

状态机即账本：`pending --approve--> approved --activate--> active --remove--> removed`，`pending|approved --7d--> expired`。只有 `bot_activated`（= `bot_joined` 语义）与 `bot_removed` 对群**可见**，其余仅审计。

### 2.3 `senderBot` 升级为服务端权威（加性）

线上现状是 `{id, name?}`（`NeblinkModel.scala:1248-1266`），解码只读两个键（`1536-1546`）⇒ 增加 `owner{userId,name}` 是**向后兼容的加性扩展**，老客户端忽略未知键。

`messages` 加列（沿用 `store.rs:1888,1961` 的加性迁移风格）：

```sql
ALTER TABLE messages ADD COLUMN sender_bot_owner TEXT;
ALTER TABLE messages ADD COLUMN sender_bot_id    TEXT;
ALTER TABLE messages ADD COLUMN sender_bot_name  TEXT;
ALTER TABLE messages ADD COLUMN mentions_json    TEXT;   -- [{"ownerUserId":…,"botId":…}]
```

`MessageDto` 加性字段：`sender_bot_owner/sender_bot_id/sender_bot_name/mentions`。**落库点唯一** = `insert_message_bound`（`groups.rs:580-593` 的那一个函数）扩容参数，禁止旁路写。

本地 `social.db` 已有 `sender_bot`（批5），需补 `mentions_json` 与 `roster_group_bots` 两张（schema 3，沿用 `SocialHistoryStore.scala:190-198` 的 `columnExists` 加性套路）；本地 `sender_bot` 的 JSON 直接存完整权威对象（含 `owner`），不再另设列。

## 3. 入群两阶段与 API

| 阶段 | 调用 | 前置 | 结果 | push |
| --- | --- | --- | --- | --- |
| ① 申请 | `POST /api/groups/{gid}/bots` `{botId,displayName,intro,avatar,hostDeviceId}` | 创建者是该群成员（裁定 A）＋名册未占用 | `state=pending`，`expires_ms=+7d` | `group_bot_invite` → 群 owner/admin |
| ② 批准 | `POST /api/groups/{gid}/bots/{owner}/{botId}/approve` | 群 owner/admin | `state=approved` | `group_bot_changed` → 创建者设备 |
| ③ 激活 | `POST /api/groups/{gid}/bots/{owner}/{botId}/activate` | 创建者设备，且本地切换完成 | `state=active`，写 `bot_activated` | `group_bot_changed` → 全群成员 |
| 移除 | `DELETE /api/groups/{gid}/bots/{owner}/{botId}` | 创建者本人 **或** 群 owner/admin（§12-4） | `state=removed`，写 `bot_removed` | `group_bot_changed` → 全群 |
| 名册 | `GET /api/groups/{gid}/bots` | 群成员 | `{bots:[…]}`（不含 `removed`） | — |
| 对账 | `GET /api/my-group-bots` | 登录态 | 该用户全部 Bot 的群绑定（含 pending） | — |
| 档案 | `PATCH …/bots/{owner}/{botId}` `{displayName?,intro?,avatar?}` | 仅创建者（裁定 E） | 改名受群内唯一约束 | `group_bot_changed` |

**为什么激活要单独一步**：`bot_activated` 是「对群可见」的唯一开关。若批准即可见，群成员会在创建者设备尚未绑定会话时就能 `@` 到一个没人接的消息。`activate` 由创建者设备发起 ⇒ 可见性与可用性同一时刻成立。

**失效**：`pending`/`approved` 超过 `expires_ms`（7 天）由读路径懒判 + `bot_invite_expired` 记账，返回 `410 bot_invite_expired`。

**级联**（裁定 C/E 的边界）：创建者退群 / 被踢 / 群解散 ⇒ 其在该群的 Bot 全部 `removed`（写 `bot_removed`，`removed_by` 记为触发者或 `system:disband`）。挂在 `group_leave`（`groups.rs:673`）、`group_kick`（`717`）、`group_disband`（`851`）的**同一事务**内，不新增后台任务。

**错误码**（与 `group_gate` 同族，`groups.rs:76-84`）：`404 group_not_found`、`403 group_disbanded`、`403 not_member`、`403 forbidden`（非创建者改档案/非管理员批准）、`409 bot_name_taken`、`409 bot_already_in_group`、`410 bot_invite_expired`、`422 invalid_display_name`。**旧服务端无这些路由 ⇒ 404**，前端按既有「404 = 缺席」先例降级（`groups.rs:68-73`）。

## 4. `@` 裁决与冻结校验序

### 4.1 结构化优先，文本兜底（服务端唯一裁决点）

- composer 侧：`@` 选择器命中候选项时产出 `mentions: [{ownerUserId, botId}]`（候选来自既有快照 `botComplete.js:97-108`），正文仍保留 `@显示名` 供人类阅读。
- 服务端：有结构化 `mentions` ⇒ 逐项校验 `(ownerUserId,botId)` 在**本群** `state IN ('approved','active')`；无结构化 ⇒ 文本兜底扫 `@<显示名>`，规则与前端同日（**最长匹配 + 边界**，`composerBotChips.js:18-40` 的同语义），命中唯一 `display_name` 即解析；命中不到或歧义 ⇒ 不解析（不报错，`mentions` 为空）。
- 前端是**提示**，服务端是**裁决**：结构化字段不合规时服务端以自身判断为准并可修正（返回的 `mentions` 是权威值）。
- **已知例外（批 1 复审核实并订正机制描述，记录为已知行为，不改语义）**：
  - **等长大小写变体**（如 `"ABC"` / `"abc"` 并存）：文本兜底匹配在**两端都大小写不敏感**——服务端 `groups.rs:239` 逐字符 `to_lowercase` 比较、前端 `composerBotChips.js:35` `toLowerCase` 比较；**只有群内显示名唯一索引**（`idx_group_bots_name`，无 COLLATE ⇒ BINARY）是大小写敏感的。因此 `@abc` 在两个变体并存时，**两端都命中两个名字、各按自己的顺序取单个**（服务端按名册序、前端按候选序，tie 顺序两端可能不同 ⇒ 可能解析到不同的那个 Bot）。
  - **`\ufeff`（BOM）**：前端边界判定算边界、服务端 `char::is_whitespace` 不视作空白 ⇒ 紧贴 BOM 的 `@显示名` 两端解析结果可能不同（一端命中、另一端不命中）。
  - 处置：本批**不统一**，作为已知例外记录（索引保持 BINARY 保唯一性判定的确定性，匹配保持两端一致的折叠语义），如需统一由作者另发令。

### 4.2 校验序：链尾追加，既有 7 步不动

`group_send_message` 既有顺序（`groups.rs:480-567`）：① 鉴权 ② `group_gate` ③ 成员校验 ④ 长度 ⑤ 限速 ⑥ `origin` 枚举 ⑦ 附件 payload。

追加两步，位置在 ⑥ 之后、⑦ 之前：

- ⑦′ **`senderBot` 归属**：`origin=agent` 且带 `senderBot` ⇒ `(senderBot.id == 调用者名下)` 且 `(owner,bot)` 在本群 `active`，否则 `403 bot_not_in_group`；`origin=user` 却带 `senderBot` ⇒ `422 invalid_sender_bot`。
- ⑧′ **`mentions` 补全与清洗**：按 §4.1 解析；若该行带 `senderBot`（即 Bot 发的）⇒ **强制清空 `mentions`**（防两 Bot 互刷；§12-1 若放开只改这一处）。

放在 ⑦ 附件解析之前的理由：附件解析是链上第一个有外部效果/成本高的步骤，`senderBot`/`mentions` 是纯元数据判定，前移一格才能保证「被拒时零副作用」，同时**不移动任何既有步骤的相对次序**（附件仍是最后一步，位置不变）。

## 5. 消息行与 wire 兼容（8-key 不变式）

- `message_new_payload` 是**唯一**帧构造器（`friends.rs:359-417`），其 8 键集合被测试硬钉（`friends.rs:2297-2326`）。现有条件键先例：`senderDeviceId`（`383-385`）、`attachments`（`392-394`）、`reply`（`410-415`）——都遵守「无值即无键」。
- 新增两个条件键，严格遵守同一条纪律：`senderBot`（有值才出现，形态 `{id,name,owner:{userId,name}}`）、`mentions`（非空才出现，形态 `[{ownerUserId,botId}]`）。
- **纯人类群消息的帧逐字节不变**，8 键仍是 8 键（新键仅在 Bot 参与时出现）。这是任何实现的第一验收红线。
- 回放/补拉（REST 历史）必须与实时 push **同形**：同一构造器，禁止第二套 JSON 组装。本地落盘用同一 DTO 解码，`sender_bot` 存完整对象。

## 6. 会话与消息流

- **不新开会话**（`proposal.md` 非目标）。桥绑定写 `SessionMeta.bridges["neblink-group"] = {conversationId, title}`（表结构 `SessionMeta.scala:14`），`BotRecord` 加性 `group: Option{conversationId,title,displayName,joinedAt,hostDeviceId}`；**真源在服务端**，本地是缓存（启动用 `GET /api/my-group-bots` 对账）。
- **只读 = 只关「所有者直接输入」**（裁定 C）：会话入口保留、历史完整可见；`bridges` 存在且 `BotRecord.group` 匹配 ⇒ 所有者输入框关闭（只读态），转交 / `@Bot` / 项目派活 / Mail 全部照常（它们不进这条输入路径）。出群/移出 ⇒ 清桥绑定，输入恢复。
- **注入**：群 `@` 消息封装为该会话的**用户消息**注入，走 `handleBridgeMessage`（`WebSocketRoutes.scala:1074`）。注入体 = **前文上下文块（§6.1）+ 触发消息本体**。消息行 footer 标注来源身份 = 群名 + 发言人（头像/名字），与 Bot 代发身份牌同族，装配集中在 `messageRow.js` 与 `botIdentityPill.js:246`。

### 6.1 前文附带（作者 2026-12-12 23:54 定案：固定附带前 N 条）

注入体在**引擎侧**拼装，服务端协议字段零改动（`mentions` / `senderBot` 之外不新增键）：

```text
[群上下文 · <群名> · 最近 <k> 条，截至 <触发消息时间>]
- <发言人显示名> · <时间>：<正文>
- …
[本群消息结束 · 共 <k> 条]
<发言人显示名> @了你：<触发消息正文>
```

边界（每条都是验收对象，不是实现建议）：

| 约束 | 值 / 规则 |
| --- | --- |
| N 默认 | **10**；批 4 可做成可配置（本批写死默认即可） |
| 取数来源 | **本地 `social.db`**（`D` 裁定已给全量历史）；仅取**同群**、`created_at <` 触发消息、按时间倒序回退 N 条后再正序输出 |
| 排除 | 触发消息自身（防重复）、Bot 自己的消息（带 `senderBot`）、系统类事件行、空正文行 |
| 单条截断 | 每条正文截断到 **500 字符**（附 `…` 标记），不改原表数据 |
| 总量截断 | 上下文块总字符上限 **4000**（与群单条消息上限同量级），超限从**最早**的条目开始丢弃并在块尾标注「已省略更早 M 条」 |
| 空上下文 | N 条内无有效消息 ⇒ **不输出上下文块**（不出现空标题），退化为原单条注入形态 |
| 去重/幂等 | 上下文块不参与 `bot_group_triggers` 判据；同一 `message_id` 仍只注入一次 |
| 更早上下文 | 块内只到 N 条为止；Bot 需要更早内容时用 `SocialRead`（`SocialReadTool.scala:121` 对 `bot-sess-*` 已授权）自取 |
| 协议 | 服务端无感：`message_new` / 历史接口字段不变，`8-key` 红线不受影响 |

为什么放引擎而不是服务端：服务端只落库 + 扇出一帧（§7），补拉与判定都在托管设备；上下文是该设备本地已有数据的一次读，服务端不引入「窗口查询」这类新语义。
- **出群**：Bot turn 最终回复经 `sendGroupAsAgent`（`FriendService.scala:1894`）回群，`senderBot` 由服务端权威化；超单条上限（群 `4000`，`groups.rs:513`）按段切分，段序以 `client_msg_id` 前缀对齐。
- **不进群的东西**：权限卡、后台智能体面板、`secret` 问题 ⇒ 仍归所有者在 Bot 会话；群里看不到，也不需要。

## 7. 触发与幂等

服务端**不做 Bot 路由**：创建者本身是群成员，其设备本就收全量群消息（`groups.rs:624-643` 逐成员扇出）。

触发判定在**托管设备**侧（`hostDeviceId` 且 `InstanceRoleStore.allowsSocialChannels` 通过，`InstanceRoleStore.scala:225-229`，同一道闸门飞书桥也在用 `FeishuBridgePlugin.scala:382`）：

1. 补拉后（`FriendService.scala:1446`）在本地 `MessageSummary` 上判定：`mentions` 含 `(本机 owner, 本机 Bot)` ∧ 无 `senderBot` ∧ 群绑定匹配 ⇒ 注入。
2. 幂等：本地新表 `bot_group_triggers(message_id PRIMARY KEY, conversation_id, bot_id, state, injected_ms)`；同 `message_id` 只注入一次。
3. 补触发窗口：上线 30 分钟内的 `@` 自动补触发；更早只记 `state='missed'`（不刷屏、不追责）。
4. `state` 值域：`injected | missed | failed`。

## 8. 群内问题卡

- 卡 = 群消息 `kind='ask'`（`messages.kind` 无 CHECK，`store.rs:1231` ⇒ **零 DDL**），`body` 载 `{requestId, questions:[{id,question,options,multiple}]}`。
- 答 = 群消息 `kind='ask_answer'`，`body` 载 `{requestId, questionId, answer}`，`sender_id` = 答者本人。
- 视图 = 同 `requestId` 的 `ask` + 全部 `ask_answer` 聚合；每题**独立**，可不同人答，已答题显示**答者头像+名字**；同题多人答**先答先得**（服务端按 `created_ms` 取首条，后到者返回 `409 already_answered` 并展示既有答者）。
- `secret` 题**不进群**（服务端按 `secret` 标志把该题从群卡 body 剔除或整卡退回私聊），仍由所有者会话作答（`InteractionHubCommand.scala:137,200-206`）。
- 送回：全题答完**自动**送回（保留「提前送回」入口）；所有者设备收齐后 `forwardInteractionAnswer`（`WebSocketRoutes.scala:672`）回灌 Bot，payload 每题带 `answeredBy`，Bot 侧答案文本带答者。
- 失效：turn 中断/超时 ⇒ 卡置失效；老客户端遇未知 `kind` **降级为文本**（不丢行）。

## 9. 界面

- `senderBot` 行：按 owner 判方向、作者槽 Bot 名 + 徽标 + 「某人的 Bot」（`messageRow.js:259-312` 加性分支，身份牌复用 `botIdentityPill.js:246`）。
- 群条目「`@Bot ×N`」角标：**只能**在 `group_summaries`（`groups.rs:177-217`）单点加性输出，前端不得自行统计。
- 成员面板 Bot 区：档案 / 创建者 / 托管设备在线 / 待批 / 移出。
- 入群确认卡（群 owner/admin）、事件行文案「`Kai 的 Bot「小红薯」加入了群聊，可读取本群消息`」。
- 群聊窗渲染问题卡与答者头像。

## 10. CLI（批 0）

`stand messages` 今天读**保留消息窗口**（`MessagesCommand.scala:11-22`，默认动作 `query`）。新增 4 个子命令，读 `social.db`：

```
stand messages convs   [--kind]
stand messages read    --conv <id> [--around <seq>|--before <n>|--after <n>]
stand messages search  <词> [--scope --target --name --since --until]
stand messages mentions [--bot] [--state]
```

- **旧用法逐字不变**：裸 `stand messages [--window …]` 仍是 `query` 默认动作。
- 查询函数**自 `SocialHistoryStore` 抽出共用**（前三个子命令直接映射既有查询——实核实体名为 `listOfflineConversations` / `listMessagesWindow` / `searchMessages`（`SocialHistoryStore.scala:991` / `:510` / `:692`）；§10 初稿写的 `listConversations` / `readMessages` 在源码中无此名，批 0 按实核实体映射，查询面未新增 SQL——参数一一对应）；`mentions` 是唯一新查询，**实现一次**，工具与 CLI 共用（今天本地库无 `mentions` 查询）。
- 独立进程**只读**打开（`SQLite open readonly`），落 `SocialReadAudit(source=cli)`（`SocialReadAudit.scala:1-30`），`--json` 输出与 `SocialRead` 同形。

## 11. 分期与可并行边界

![分期与可并行边界](./figs/phase-deps.svg)

| 批 | 面 | 依赖 | 可并行边界 |
| --- | --- | --- | --- |
| 0 | `stand messages` 只读子命令 | 无（字段名需与批 1 一次对齐） | 与批 1 并行；零写共享面 |
| 1 | `link-server`：表/API/`@` 裁决/`senderBot` 权威 | 无 | 与批 0 并行 |
| 2 | 引擎：群桥/触发幂等/**前文附带（§6.1）**/会话只读/SocialRead 复用 | 批 1 | — |
| 3 | 前端：身份牌/名册/事件行/问题卡 | 批 1、批 2 | — |
| 4 | 增强：N 可配置与前文精筛/多 Bot 协商/（如需）限速开关 | 批 2、3 | — |

能力探测统一以「404 = 路由缺席」判降级（`groups.rs:68-73` 先例）。

## 12. 五项裁定（作者 2026-12-12 23:54 定案）

> 5 项全部闭合：第 1–4 项采纳原推荐默认，第 5 项**推翻原推荐**改为固定附带前 N 条。以下各条保留背景与不可逆影响面，供实施与回溯；不再存在待裁定分支。

### 12-1 Bot 之间能否互相 `@`

- **背景**：Bot 行的 `mentions` 若保留，两台 Bot 可以互相触发，可能形成无限乒乓（不新增限速的前提下没有刹车）。
- **定案（2026-12-12 23:54）**：**不能**。带 `senderBot` 的行**强制清空** `mentions`（§4.2 ⑧′），群内仍是纯人→Bot 通道。
- **备选**：① 允许，靠 `bot_group_triggers` 的 `(bot_id, message_id)` 幂等 + 轮次上限（需新配置面）；② 允许但只允许显式结构化 `mentions`（不允许文本兜底）。
- **影响面**：仅 `group_send_message` ⑧′ 一处判定 + 1 个 Scenario；放开则需新增轮次上限配置（与裁定 F「不新增限速」有张力）。

### 12-2 问题卡送回时机与同题冲突

- **背景**：多人可答同一题，且「一起送回」与「先答先得」在语义上冲突时需要裁决点。
- **定案（2026-12-12 23:54）**：全题答完**自动**送回 + 留「提前送回」；同题**先答先得**（首条 `created_ms` 为准，后到 `409`）。
- **备选**：① 每题答完即送回（`requestId` 分次回灌）；② 同题允许覆盖（后答替换先答，需改写历史消息）。
- **影响面**：`ask_answer` 冲突裁决、`forwardInteractionAnswer` 的 payload 聚合口径、前端「已答」态的权威来源。

### 12-3 默认 Bot（`isDefault`）可否入群

- **背景**：默认 Bot 是每个用户隐式拥有的那个；若允许入群，可能出现「你没主动建过的 Bot 在群里说话」。
- **定案（2026-12-12 23:54）**：**允许**，但入群仍需走完整两阶段（申请+批准），且群内显示名必须显式指定（不继承默认名）。
- **备选**：① 禁止默认 Bot 入群（只允许显式创建的 Bot）；② 允许且自动批准（跳过群侧）。
- **影响面**：申请前置校验一条 + 「一 Bot 至多一群」在用户维度上足够（默认 Bot 也只能进一个群）。

### 12-4 群主/管理员可否移出他人创建的 Bot

- **背景**：裁定 E 说「管理权归创建者，他人只读」，但群里出现失控 Bot 时群主需要能止血。
- **定案（2026-12-12 23:54）**：**可**。移除属「群治理」而非「档案管理」：群 owner/admin 可移除，**改档案/改名仍仅创建者**。
- **备选**：① 仅创建者可移除（群主只能静默屏蔽）；② 移除需创建者确认（多一步 pending）。
- **影响面**：`DELETE …/bots/{owner}/{botId}` 的权限判定 + 级联事件 `removed_by` 取值。

### 12-5 `@` 触发是否自动附带前文

- **背景**：Bot 收到「这个怎么办？」时没有上下文；但附带前文会放大注入体积与误触发面。
- **定案（推翻原推荐）**：**固定附带前 N 条**（默认 N=10）。注入体 = 前文上下文块 + 触发消息本体，结构与全部边界见 §6.1；服务端协议字段不改，`8-key` 红线不受影响。`SocialRead` 保留给**更早**上下文（裁定 D 的读取权照旧）。
- **原推荐（已被推翻，留档）**：不附带、由 Bot 用 `SocialRead` 自取。
- **批位调整**：前文附带从原「批 4 增强」**上移为批 2 核心交付**；批 4 只保留「N 可配置 / 精筛」。
- **影响面**：注入体体积与截断策略、`handleBridgeMessage` 单点内的拼装位置、验收需覆盖「排除自身/Bot 行/空行/超量截断/空上下文退化」五种边界；`bot_group_triggers` 幂等判据不变。

## 13. 源码实核发现的冲突点与修正

> 以下每条都是「按简报写会写错」的地方，已按源码改正并写进规格；实施时以本节为准。

- **D1 `latestEvent` 装不下 Bot 事件**。`GroupLatestEvent.actor/subject` 是必填 `FriendPublic`（`model.rs:1309-1320`），机器人无用户身份。**修正**：`latestEvent` 保持「人类成员事件」语义不动；群摘要加性 `latestBotEvent {eventId,kind,at,actor,bot{ownerUserId,botId,displayName}}`，与 `latestEvent` 在 `group_summaries`（`groups.rs:177-217`）同点装配。
- **D2 简报说的「`senderBot` 仅客户端自播」精确含义**：不是「没有」，而是「有且只在本地/自播」（批5 已落 `ports.scala:363-378`、`NeblinkModel.scala:1248-1266`、本地列 `SocialHistoryStore.scala:80`），**服务端零字段**。⇒ 升级动作 = 服务端加列 + 帧加条件键 + 扩展 `owner` 子对象；**不是**从零发明一个键。
- **D3 裁定 D 的读取权限面已经具备**：`SocialRead` 授权 = root／ask／非后台 agent 会话（`SocialReadTool.scala:121-124`），而 `bot-sess-*` 不在 `BackgroundAgentPrefixes`（`SessionScope.scala:45-53`）⇒ 天然 `isMainSession`。**批 2 无需新增授权**，只需把群绑定与 Bot 会话关联起来，避免读到「不在的群」。
- **D4 「不做限速」必须收窄表述**。桥面 `handleBridgeMessage` 注入前有 `rateLimiter.check("bridge")`（`WebSocketRoutes.scala:1083`）；服务端群发有 `{uid}:msg` 30/60s（`groups.rs:523`）；客户端群发有 `FriendMessagingGuard` per-target 20/h + 全局 60/h，且 `auto` 超限**降级 ask**（`FriendService.scala:1876-1889`）。⇒ 裁定 F 的正确落地是「**不新增**桶」，既有桶原样。**风险**：`@` 密集时第 21 条回复会降级为确认卡，与裁定 B「入群即预授权、直发不逐条确认」冲突——**批 2 需为群桥回复提供预授权直发路径**（不动限速数值，只跳过逐条确认）。
- **D5 `messages.kind` 无 CHECK** ⇒ `ask`/`ask_answer` 零 DDL；但 `group_member_events.kind` 有 CHECK（6 值）⇒ Bot 事件必须新表。两件事不能混为一谈。
- **D6 群内显示名唯一必须落在库里**：仅靠应用层查重会在并发申请下破功；用部分唯一索引（§2.1）。
- **D7 Bot 名册本地缓存**：本地已有 `roster_groups`/`roster_group_members`（`SocialHistoryStore.scala:101-111`），需加性 `roster_group_bots`，否则每次渲染都要打服务端（且 404 时会空白）。
- **D8 `group_summaries` 是单点**：`@Bot ×N` 角标与 `latestBotEvent` 都只能在这里加，前端不得另算（`groups.rs:177-217`）。
- **D9 CLI 与既有 `stand messages` 是两套数据源**：旧命令读保留消息窗口（`MessagesCommand.scala:11-22`），新子命令读 `social.db`。在同一命令名下并存，必须以子命令显式区分，避免「同一个 `stand messages` 有时读窗口有时读库」的歧义。
- **D10 本地 `botId` 形如 `bot-<8hex>`**（`BotStore.scala:215`），简报的「仅 8hex」不精确；这也进一步证明复合身份 `(owner,bot_id)` 是必需的。

## 14. 验证策略（供批次验收引用）

- **红线（先跑，失败即停）**：纯人类群消息的 `message_new` 帧仍是原 8 键、逐字节不变（对钉 `friends.rs:2297-2326` 的同一判据）；既有 7 步校验序的每一步错误码与位置不变。
- **服务端**：两阶段状态机的非法迁移（重复批准/未批准就激活/过期激活）逐条拒绝；`sender_bot*` 回放与实时 push 同形；`409 bot_name_taken` 在并发下不破。
- **引擎**：同 `message_id` 重复投递只注入一次；Bot 自发消息不触发；出群后输入恢复且历史不分叉；`secret` 题不进群。
- **前文附带（§6.1）**：注入体含前 N 条且**不含**触发消息自身、不含 Bot 行/系统行/空正文；单条 500 与总量 4000 截断生效且块尾标注省略数；N 条内无有效消息时**不输出空上下文块**（退化为单条注入）；同一 `message_id` 的上下文拼装不改变幂等行为。
- **前端**：身份牌/角标/问题卡三层（资源、DOM、交互截图）递进验证。
- **CLI**：只读打开（写租约不争）、`--json` 与 `SocialRead` 同形、审计落盘。
