# 实施清单

> 本 change 只出规格。以下全部未勾选，实施在各自批次开工时展开；勾选前必须有对应 Scenario 的验收证据。
> 依赖与可并行边界见 `design.md` §11。

## 批 1 · 服务端（`D:\stand\link-server`，与批 0 并行）

- [ ] 新增 `group_bots` 表与两条部分唯一索引（群内活动态显示名唯一；`(owner_user_id,bot_id)` 非 removed 唯一），加性迁移不改既有表。验收：`GBP-SCN-001`、`GBP-SCN-002`。
- [ ] 新增 `group_bot_events` 表（5 种 `kind` 的 CHECK），不动 `group_member_events` 的 6 值 CHECK。验收：`GBP-SCN-003`、`GBP-SCN-006`。
- [ ] 实现两阶段 API：申请、批准、激活、移除、名册（`GET …/bots`）、对账（`GET /api/my-group-bots`）、档案（`PATCH`）；全部复用 `group_gate` 的错误码族。验收：`GBP-SCN-003`、`GBP-SCN-005`。
- [ ] 实现 7 天失效懒判与 `bot_invite_expired` 记账。验收：`GBP-SCN-004`。
- [ ] 在退群/踢人/解散三处的同一事务内实现级联移除，验证解散不因单点失败回滚。验收：`GBP-SCN-007`。
- [ ] `messages` 加性四列并把 `insert_message_bound` 扩为唯一写入点（含 `sender_bot*` 与 `mentions_json`）。验收：`GBP-SCN-013`。
- [ ] 在 `group_send_message` 冻结序链尾追加两步（`senderBot` 归属、`mentions` 补全与清洗），不改既有 7 步位置；`origin=user` 带 `senderBot` 判 `422`。验收：`GBP-SCN-008`、`GBP-SCN-010`、`GBP-SCN-011`。
- [ ] `message_new_payload` 加两个条件键（有值才出现），钉住纯人类消息仍为 8 键；实时与回放共用同一构造器。验收：`GBP-SCN-012`、`GBP-SCN-013`。
- [ ] `group_summaries` 单点加性输出 `@Bot ×N` 计数与 `latestBotEvent`；同步 bootstrap 的 `groups[]` 行。验收：`GBP-SCN-001`。
- [ ] 文本兜底解析与前端同语义（最长匹配 + 边界），歧义不报错。验收：`GBP-SCN-009`。

## 批 0 · 只读 CLI（与批 1 并行；字段名与批 1 一次对齐）

- [ ] 从 `SocialHistoryStore` 抽出共用查询面，`convs`/`read`/`search` 直接映射既有函数，不新增 SQL 路径。验收：`GBP-SCN-023`。
- [ ] 新增 `mentions` 查询（本地库今天没有），实现一次、工具与 CLI 共用。验收：`GBP-SCN-023`。
- [ ] `stand messages` 子命令注册：保留裸命令与 `query` 默认动作不变，新增四子命令。验收：`GBP-SCN-023`。
- [ ] 只读连接 + `SocialReadAudit(source=cli)`；`--json` 与 `SocialRead` 同形。验收：`GBP-SCN-024`。
- [ ] 本地 `social.db` 加性迁移：`mentions_json`、`roster_group_bots`（schema 3，`columnExists` 补列套路）。验收：`GBP-SCN-023`。

## 批 2 · 引擎（依赖批 1）

- [ ] `BotRecord` 加性 `group` 字段与 `SessionMeta.bridges["neblink-group"]` 绑定写入，启动用 `GET /api/my-group-bots` 对账；真源在服务端。验收：`GBP-SCN-014`。
- [ ] 所有者直聊只读态：入群关闭直接输入、保留入口与历史；转交/`@Bot`/派活/Mail 不受影响；出群恢复。验收：`GBP-SCN-014`、`GBP-SCN-016`。
- [ ] 群桥注入：在补拉后的 `MessageSummary` 上判定并调用 `handleBridgeMessage`，不得旁路第二注入点。验收：`GBP-SCN-015`。
- [ ] 出群回复：`sendGroupAsAgent` 带 `senderBot`，超 4000 字按段切分并保持段序。验收：`GBP-SCN-015`。
- [ ] ⚠ 为群桥提供「预授权直发」路径：跳过逐条确认（裁定 B），**不改** `FriendMessagingGuard` 的 20/h 与 60/h 数值、不新增桶。验收：`GBP-SCN-015`（与 `design.md` D4 的风险项一致）。
- [ ] 触发幂等台账 `bot_group_triggers`（`message_id` 主键、`injected|missed|failed`）与 30 分钟补触发窗口。验收：`GBP-SCN-017`、`GBP-SCN-019`。
- [ ] Bot 自发消息与 `senderBot` 行不触发。验收：`GBP-SCN-018`。
- [ ] 群绑定校验：`SocialRead` 对 `bot-sess-*` 已授权，无需新开权限，只需限制到已绑定群。验收：`GBP-SCN-014`。

## 批 3 · 前端（依赖批 1、批 2）

- [ ] `senderBot` 行：按 owner 判方向、作者槽 Bot 名 + 徽标 + 「某人的 Bot」，复用 `createBotIdentityPill` 与 `messageRow` 单点。验收：`GBP-SCN-013`。
- [ ] 群条目 `@Bot ×N` 角标与 `latestBotEvent` 事件行（「`Kai 的 Bot「小红薯」加入了群聊，可读取本群消息`」），数据只取服务端字段。验收：`GBP-SCN-001`。
- [ ] 成员面板 Bot 区（档案/创建者/托管设备在线/待批/移出）与入群确认卡。验收：`GBP-SCN-003`、`GBP-SCN-006`。
- [ ] 群聊窗问题卡：按 `requestId` 聚合渲染、逐题答者头像+名字、已答态。验收：`GBP-SCN-020`、`GBP-SCN-022`。
- [ ] 未知 `kind` 降级为文本（老客户端不丢行）。验收：`GBP-SCN-022`。
- [ ] composer `@` 选择器产出结构化 `mentions`，正文保留 `@显示名`。验收：`GBP-SCN-008`。
- [ ] 能力探测：`404` ⇒ `neblinkOff` 降级，不报错。验收：`GBP-SCN-025`。

## 批 4 · 增强（依赖批 2、3，拍板项落地后）

- [ ] 按 §12-1 结论落地 Bot 间 `@`（默认不放开；放开需轮次上限，不与裁定 F 冲突）。
- [ ] 按 §12-2 结论落地「提前送回」入口的完整交互与同题冲突提示。
- [ ] 按 §12-5 结论落地 `@` 触发附带前文（默认不附带，Bot 用 `SocialRead` 自取）。
- [ ] 过期 `group_bots`/`group_bot_events` 行的清理策略（仅当实测有体积压力，不预先建后台任务）。

## 待作者拍板（阻塞项，不阻塞批 1 主体）

- [ ] §12-1 Bot 间互相 `@`（默认：不能）→ 影响 `GBP-SCN-008` 的清洗分支。
- [ ] §12-2 送回时机与同题冲突（默认：全题答完自动 + 先答先得）→ 影响 `GBP-SCN-020`、`GBP-SCN-022`。
- [ ] §12-3 默认 Bot 可否入群（默认：可，仍需两阶段）→ 影响 `GBP-SCN-003` 前置校验。
- [ ] §12-4 群主可否移出 Bot（默认：可）→ 影响 `GBP-SCN-006` 权限判定。
- [ ] §12-5 `@` 是否附带前文（默认：不附带）→ 影响 `GBP-SCN-015` 注入形态。
