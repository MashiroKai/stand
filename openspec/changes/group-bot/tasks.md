# 实施清单

> 本 change 只出规格。以下全部未勾选，实施在各自批次开工时展开；勾选前必须有对应 Scenario 的验收证据。
> 依赖与可并行边界见 `design.md` §11。

## 批 1 · 服务端（`D:\stand\link-server`，与批 0 并行）

- [x] 新增 `group_bots` 表与两条部分唯一索引（群内活动态显示名唯一；`(owner_user_id,bot_id)` 非 removed 唯一），加性迁移不改既有表。验收：`GBP-SCN-001`、`GBP-SCN-002`。（link-server `feat/group-bot-server-20261214` @ 613e217，2026-12-14；group_bot_test 16/16，全量 723/0）
- [x] 新增 `group_bot_events` 表（5 种 `kind` 的 CHECK），不动 `group_member_events` 的 6 值 CHECK。验收：`GBP-SCN-003`、`GBP-SCN-006`。
- [x] 实现两阶段 API：申请、批准、激活、移除、名册（`GET …/bots`）、对账（`GET /api/my-group-bots`）、档案（`PATCH`）；全部复用 `group_gate` 的错误码族。定案 3：默认 Bot 同走两阶段且**必须显式**群内显示名（缺 `displayName` ⇒ `422`）；定案 4：移除权覆盖他人创建的 Bot，档案修改仍仅创建者。验收：`GBP-SCN-003`、`GBP-SCN-005`、`GBP-SCN-028`、`GBP-SCN-006`。
- [x] 实现 7 天失效懒判与 `bot_invite_expired` 记账。验收：`GBP-SCN-004`。（过期 = state→removed('system:expired') + 事件，Expired 早退先 COMMIT 再答 410）
- [x] 在退群/踢人/解散三处的同一事务内实现级联移除，验证解散不因单点失败回滚。验收：`GBP-SCN-007`。
- [x] `messages` 加性四列并把 `insert_message_bound` 扩为唯一写入点（含 `sender_bot*` 与 `mentions_json`）。验收：`GBP-SCN-013`。（sender_bot_id/name 两列已在 main 8ca842f 落地，本批补 sender_bot_owner/mentions_json 两列并扩写入点至 11 参）
- [x] 在 `group_send_message` 冻结序链尾追加两步（`senderBot` 归属、`mentions` 补全与清洗），不改既有 7 步位置；`origin=user` 带 `senderBot` 判 `422`；带 `senderBot` 的行**强制清空** `mentions`（定案 1：Bot 不得互相 `@`）。验收：`GBP-SCN-008`、`GBP-SCN-010`、`GBP-SCN-011`、`GBP-SCN-029`。
- [x] `message_new_payload` 加两个条件键（有值才出现），钉住纯人类消息仍为 8 键；实时与回放共用同一构造器。验收：`GBP-SCN-012`、`GBP-SCN-013`。
- [x] `group_summaries` 单点加性输出 `@Bot ×N` 计数与 `latestBotEvent`；同步 bootstrap 的 `groups[]` 行。验收：`GBP-SCN-001`。
- [x] 文本兜底解析与前端同语义（最长匹配 + 边界），歧义不报错。验收：`GBP-SCN-009`。

## 批 0 · 只读 CLI（与批 1 并行；字段名与批 1 一次对齐）

> 落地分支：`feat/group-bot-cli-20261214` @ `cc2add9e5c5d97d89f9d9fbcfe82b79abea109ff`（tip 实为 `db8409f18`，多一笔纯 scalafmt 提交；基线 feat/base `4365d179a`，干净树开工收尾一致）。**已合入：feat/base = `729d6216`（`--no-ff`，双父 `4365d179a` + `db8409f18`；合并树 compile / Test compile 绿、scalafmtCheckAll 零红、受影响 7 spec 90/90、node --test 163/144/19 同集）**。证据：affected spec 66/66 → 90/90，`MessagesSocialCommandsSpec` 8/8，compile / Test compile 绿，scalafmtCheckAll 零红（批 0 evidence `verification-summary.md`）。

- [x] 从 `SocialHistoryStore` 抽出共用查询面，`convs`/`read`/`search` 直接映射既有函数，不新增 SQL 路径。验收：`GBP-SCN-023`。（`convs`→`listOfflineConversations` `SocialHistoryStore.scala:991`、`read`→`listMessagesWindow` `:510`、`search`→`searchMessages` `:692`；CLI JSON 与 `SocialReadTool.call` 同形逐字节相等——read 四游标 + list_conversations + search_messages 三面）
- [x] 新增 `mentions` 查询（本地库今天没有），实现一次、工具与 CLI 共用。验收：`GBP-SCN-023`。（唯一实现 = `SocialHistoryStore.queryMentions` `SocialHistoryStore.scala:902`；bot/owner 两侧精确过滤，`--state` 按名册缓存 state 过滤，refs 形态 `{ownerUserId,botId}`）
- [x] `stand messages` 子命令注册：保留裸命令与 `query` 默认动作不变，新增四子命令。验收：`GBP-SCN-023`。（`MessagesCommand.scala:28` `subcommands = List(Query, ConvList, Read, Search, Mentions)`，`defaultSubcommand=Some("query")`，四子命令离线归类）
- [x] 只读连接 + `SocialReadAudit(source=cli)`；`--json` 与 `SocialRead` 同形。验收：`GBP-SCN-024`。（四子命令走只读连接，每次落 `SocialReadAudit.recordCli` `SocialReadAudit.scala:129` / `MessagesCommand.scala:127`；全库逐表快照不变 + social.db mtime 不变；失败路径落 `status=error`）
- [x] 本地 `social.db` 加性迁移：`mentions_json`、`roster_group_bots`（schema 3，`columnExists` 补列套路）。验收：`GBP-SCN-023`。（迁移只走引擎写路径 `runDdl` `SocialHistoryStore.scala:215`，`mentions_json` 补列 `:227-228`，`roster_group_bots` 表 `:121-133` 主键 `(conversation_id, owner_user_id, bot_id)`；CLI 只读连接不迁移，schema 2 旧库 mentions 查询空结果不崩溃；二次打开幂等）

## 批 2 · 引擎（依赖批 1）

> 落地分支：`feat/group-bot-impl-20261214`（存储层 `df4158807`、wire 面 `daa15ce6a`、引擎+接线 `4d6603b96`、测试 `4830185ac`；基线 feat/base `99af5c3ea` 已并 `36bc6453e`）。验收 = `GroupBotBridgeSpec` 19/19 + 四门禁（compile / Test-compile / scalafmtCheckAll / scalafix --check）全绿，证据落 `.stand/tmp/task-4764-9fed0a60/`。

- [x] `BotRecord` 加性 `group` 字段与 `SessionMeta.bridges["neblink-group"]` 绑定写入，启动用 `GET /api/my-group-bots` 对账；真源在服务端。验收：`GBP-SCN-014`。（`BotRecord.group` BotStore.scala:110、`setGroupBinding` :395 幂等短路；对账器 `GroupBotReconciler.reconcile` GroupBotBridge.scala:189（名册整表替换 `upsertRosterGroupBots` SocialHistoryStore.scala:990、active 写绑定+桥、removed/无行清空、幂等短路）；端口降级缺省 ports.scala:443 + FriendService.scala:1889；装配 GatewayMain.scala:2487（setBridge=`updateSessionBridge` SessionStore.scala:1985）、对账循环 GatewayMain.scala:3528（启动即跑 + 60s 周期，GBP-SCN-016 中途移出传播）；spec `GroupBotBridgeSpec` GBP-SCN-014/016/025 三用例）
- [x] 所有者直聊只读态：入群关闭直接输入、保留入口与历史；转交/`@Bot`/派活/Mail 不受影响；出群恢复。验收：`GBP-SCN-014`、`GBP-SCN-016`。（判据 `GroupBotReadOnly.isReadOnly` GroupBotBridge.scala:153（bridges+绑定两侧缺一即恢复）；闸 `groupBotReadonlyBot` WebSocketRoutes.scala:4299，控制台腿 `dispatchUserText` :4332 + typeless 腿 :3618，拒收不落盘不注入、WARN `group_bot_readonly_input_refused`；spec GroupBotReadOnly 六态用例）
- [x] 群桥注入：在补拉后的 `MessageSummary` 上判定并调用 `handleBridgeMessage`，不得旁路第二注入点。验收：`GBP-SCN-015`。（判定 `GroupBotTriggerEngine.evaluateOne` GroupBotBridge.scala:299（mentions 本机 owner+绑定本群+本机托管+角色闸）；缝 = FriendService 落库后 `onGroupMessagesPulled` GatewayMain.scala:2469（dispatchPull FriendService.scala:1410 + harvester :180 两路）；注入缝晚绑定 `wireGroupBotInject` GatewayMain.scala:3205 → `handleBridgeMessage`（`BridgeOrigin("neblink-group","群聊",None)`），与飞书/telegram 桥同一条路；spec GBP-SCN-015 用例断言注入体）
- [x] **前文附带（定案 5，批 2 核心交付）**：在唯一注入点内拼装「上下文块 + 触发消息本体」，从本地 `social.db` 取同群、早于触发消息的最近 N 条（默认 N=10），排除触发消息自身/Bot 行/系统事件行/空正文；单条截断 500、总量 4000 且块尾标注省略数；无有效消息则不出空块；不改服务端协议字段。验收：`GBP-SCN-026`、`GBP-SCN-027`。（`contextBlock` GroupBotBridge.scala:77（`ContextN=10` :45、`SingleCap=500`/`truncateBody` :66、`BlockCap=4000` 从最早丢弃+块尾省略数、空→None）、`injectBody` :106；取数 `groupContextBefore` SocialHistoryStore.scala:1093（`sender_bot IS NULL AND kind='text' AND body≠''`，正序返回）；装配 `buildContent` GroupBotBridge.scala:342；spec GBP-SCN-026/027 纯函数用例）
- [x] 出群回复：`sendGroupAsAgent` 带 `senderBot`，超 4000 字按段切分并保持段序。验收：`GBP-SCN-015`。（出群回复桥 `GroupBotReplyBridge` nebflow/social/GroupBotReplyBridge.scala（textDelta 缓冲 / done `OutputBlock.extractGated` 单源提取 / interrupted·retryStatus 清缓冲 / 路由现读 `BotStore.group` 出群自动停路），注册 GatewayMain.scala:3527；直发 `sendGroupBridgeReply` FriendService.scala:1971 → `splitSegments` GroupBotBridge.scala:118（段落聚合+硬切保序）→ `doSendGroup` FriendService.scala:2041 逐段 `clientMsgId=<base>-<n>` 透传 `sendGroupMessage` NeblinkClient.scala:1050；`senderBot` 身份随 wire（出站白名单已含）；spec 分段保序+段序号用例）
- [x] ⚠ 为群桥提供「预授权直发」路径：跳过逐条确认（裁定 B），**不改** `FriendMessagingGuard` 的 20/h 与 60/h 数值、不新增桶。验收：`GBP-SCN-015`（与 `design.md` D4 的风险项一致）。（`sendGroupBridgeReply` FriendService.scala:1971：`guard.trySend` **一次回复一个令牌**（多段不放大），`off` 档直拒、限速不降级确认卡；`FriendMessagingGuard` 缺省 20/h·60/h 原值未动 FriendService.scala:2877-2878；spec 行为实测（per-friend=2 桶 2 笔×2 段放行、第 3 笔拒）+ 20/h·60/h 数值钉子用例）
- [x] 触发幂等台账 `bot_group_triggers`（`message_id` 主键、`injected|missed|failed`）与 30 分钟补触发窗口。验收：`GBP-SCN-017`、`GBP-SCN-019`。（`reserveGroupTrigger` SocialHistoryStore.scala:1034（INSERT OR IGNORE 单触发）、`markGroupTriggerFailed` :1061、读面 `groupTriggerState` :1074；窗口 `ReTriggerWindowMs=30min` GroupBotBridge.scala:57，判定 GroupBotBridge.scala:299-327（窗外记 missed 不注入、注入失败翻 failed）；spec GBP-SCN-017/019 用例）
- [x] Bot 自发消息与 `senderBot` 行不触发。验收：`GBP-SCN-018`。（引擎首判 `m.senderBot.isDefined → skip` GroupBotBridge.scala:301-303（服务端强制清空 Bot 行 mentions 的双保险，定案 1 引擎侧不另判——回归确认留批 4）；spec GBP-SCN-018 用例：跳过且零台账）
- [x] 群绑定校验：`SocialRead` 对 `bot-sess-*` 已授权，无需新开权限，只需限制到已绑定群。验收：`GBP-SCN-014`。（批2 补令 2026-12-14 实施完毕——硬闸落**工具执行面**不靠提示词：绑定真源 `groupBoundConversation` SocialReadTool.scala:134（`BotStore.findBySessionId` → `BotRecord.group`，测试缝 dataRootOverride）+ executeCall 三 action 分派 :226；list 双条件过滤 :249-266（绑定域 device 腿短路）；read 越界守卫 :452-459；search scope 越界 :618-622、targetId 越界 :624-629、收窄下沉 effScope/effTargetId :632-634；越界一律显式 `GROUP_READ_OUT_OF_BINDING` 经 audit status=error，非静默；非群绑定会话（root/ask/好友/普通 Bot）读取面逐字现状（design 原文未要求改）。spec：`SocialReadGroupBindingSpec` 6 用例（绑定群 read 三态 Right / read 越界三态 Left / list 只见绑定群行 + friend/device 空 / search 收窄 + 下沉 args 钉死 + scope·targetId 越界 Left + targetId=绑定群 Right / 非群会话双支路逐字现状），spec 集 65/65 全绿。）

## 批 3 · 前端（依赖批 1、批 2）

- [x] `senderBot` 行：按 owner 判方向、作者槽 Bot 名 + 徽标 + 「某人的 Bot」，复用 `createBotIdentityPill` 与 `messageRow` 单点。验收：`GBP-SCN-013`。（方向判据 `oursBySenderId` 群分支 messages.js:5179（owner userId 为第二证据腿 :5190-5194，`senderId` 权威第一腿，两者缺一才走兜底）；归属识别 `senderBotOf` :5324（`createBotIdentityPill` 实时解析单点，不读缓存快照）；作者槽 `fmAuthorSpec` :5348 → `groupBotAuthorSpec` :5367（Bot 头像 + Bot 名 + 徽标 = 专用键 `messages.groupBotBadge`「Bot」，作者裁定 2026-12-14 14:04；`mentionKindLabel('bot')` 单源不动 = @提及选择器等面维持原叫法；「{name} 的 Bot」`botOwnerLabelOf` :5383，标签同族 备注>名册名、wire 兜底、皆缺省略；不落 `data-sender-id` 防名册晚到回填改写）；行装配经 `messageRow` 作者槽 nameNode 单点 chat/messageRow.js:139（:144-146）；出群 footer 牌仍走 `createBotIdentityPill` compact 档 messages.js:5456（作者裁定 2026-12-14 14:04：自己的 Bot 保留页脚胶囊，不改）；文案 zh-CN.js:507；spec `tests/group-bot-web.spec.mjs` P1（作者槽三件）/P2（方向按 owner））
- [x] 群条目 `latestBotEvent` 事件行（「`Kai 的 Bot「小红薯」加入了群聊，可读取本群消息`」），数据只取服务端字段。验收：`GBP-SCN-001`。（事件行 `groupSummaryEmpty` :584（:588-590 数据源 = 群行加性键 `latestBotEvent`，D8 前端不自行合成）+ `groupBotEventText` :609；wire 单点 friendsApi.js `normalizeGroupRow` :1329（`latestBotEvent` :1356-1360、`normalizeLatestBotEvent` 畸形/缺席不写键 :1463、`groupBots` :249）；~~列表行 `@Bot ×N` 角标~~ **已按作者令 2026-12-14 14:08 整体移除**（wire 键 `botMentionCount` 仍照收不渲染，样式类 `.fm-row-badge--bot` 与 aria 键 `messages.ariaBotMentions` 随之退役；spec P4a 翻转为断言不渲染）；spec P4）
- [x] 成员面板 Bot 区（档案/创建者/托管设备在线/待批/移出）与入群确认卡。验收：`GBP-SCN-003`、`GBP-SCN-006`。（名册单点 `fetchGroupBotRoster` friendGroups.js:129（60s 缓存；404 ⇒ 区块隐藏，不报错）；Bot 区 `botSec` :736（:875 装配）；行装配 `botRowOf` :891（档案/创建者/托管设备在线点/待批卡 + 批准/移出键）；wire 面 friendsApi.js `getGroupBots` :1737、`approveGroupBot` :1750、`removeGroupBot` :1767、名册归一 `normalizeGroupBotRoster` :1783；样式 friends.css `fm-gs-bot-*` 族 :2715 起；文案 zh-CN.js:511-521；spec P9（抽屉 Bot 区 + 404 降级 + 零报错白名单））
- [x] 群聊窗问题卡：按 `requestId` 聚合渲染、逐题答者头像+名字、已答态。验收：`GBP-SCN-020`、`GBP-SCN-022`。（卡模块 chat/groupAskCard.js：`parseGroupAskBody` :27 / `collectGroupAskAnswers` :56 / `groupAskSig` :82 / `buildGroupAskCard` :94（复用 `.option-*` 全局类族）；messages.js 导入 :22、装配入口 `groupAskViewOf` :5700（解析失败 ⇒ null = 退回普通文本行）、`friendRowSpec` ask 分支 :5494（text 槽换卡节点 :5507、`askSig` 进 dataset :5525）；双腿折叠 = `keyedDiff` 复用腿 :5804（:5835-5846 askSig 就地重组）+ `appendMessage` 腿 :6411（答者行到达 `recomposeGroupAskCard` :5715 卡翻面）；提交 `sendGroupAskAnswer` :5737（409 先答先得 ⇒ 回滚提示 messages.groupAskConflict zh-CN.js:530）；答者 chip 16px `.fm-avatar-16` friends.css:2697；spec P5（聚合 + 折叠）/P6（提交 + 409 回滚））
- [x] 未知 `kind` 降级为文本（老客户端不丢行）。验收：`GBP-SCN-022`。（白名单 `KNOWN_SOCIAL_KINDS` messages.js:5786、判定 `isUnknownSocialKind` :5787、`friendRowSpec` 落 `dataset.unknownKind` :5524（渲染路径零分叉，正文走普通文本槽）；spec P8）
- [x] composer `@` 选择器产出结构化 `mentions`，正文保留 `@显示名`。验收：`GBP-SCN-008`。（mentions 组装 messages.js `groupMentionTargetsOf` :7206（名册现取）→ `groupMentionRefsOf` :7182（`extractBotMentions` 命中提取）→ `groupSendExtrasOf` :7222（命中空 ⇒ undefined = 请求体逐字节同形）；群腿发送 `sendCurrent` :7270（`sendGroupMessage` extras 第五位）；wire 面 friendsApi.js `sendPayload` extras :291、`sendGroupMessage` :1684-1685（extras 落 `mentions`/`kind` 键）；spec P7（mentions 组装 + 无命中同形））
- [x] 能力探测：`404` ⇒ `neblinkOff` 降级，不报错。验收：`GBP-SCN-025`。（errKind 映射 friendsApi.js:199-214（404 ⇒ `'neblinkOff'`，勿与超时混淆）；`getGroupBots` 404 降级 :1737-1745（errKind 透传 + 空名册缺省，调用方隐藏 Bot 区）；调用侧 friendGroups.js:736（404 ⇒ 区块隐藏，不静默、不降级假入口）；spec P9（404 降级 + 零报错白名单））

> 批 3 附注（2026-12-14 实施）：文案 zh-CN.js:505-531 / en.js 同批（验收后键集 = 22 − ariaBotMentions + groupBotBadge = 22 键）；样式 friends.css 批3 段 :2715 起；spec `tests/group-bot-web.spec.mjs` **35/35 全绿**（P1-P9 + 验收修 P5f 名册晚到自愈两段 + P5f 页零报错；P4a 已按作者令翻转为断言列表行不渲染 @Bot chip；P1a/P3 徽标词改「Bot」），受影响既有 spec（message-row-unify / bubble-side-color / message-dom-parity）全绿；node --test 全量 163/144/19 与 feat/base 基线失败集逐条一致（零回归）；实拍 before/after 见 `.stand/tmp/task-4779-8262a0de/evidence/group-bot-web/`。2026-12-14 11:28 feat/base 第 9 批（f044294b4，messages.js 附件卡角键重构 -446 行）合并对齐后全文行锚按合并态实读重取（本节所有 messages.js 锚点为 e82e158c4 态），受影响用例按新口径复核。
> 验收追加（2026-12-14 下午，作者反馈 3 项）：① 必修 = 名册晚到 ⇒ 已渲染问题卡答者 chip 就地重组 —— **挂 `applyGroupRoster` 因果链第四件** messages.js `recomposeRenderedGroupAskCards`（紧随 `paintGroupSenderNames`；作者令原文「fetchGroupBotRoster 落定后」经实读校正：答者 chip 名源 = 群成员名册 `groupMemberNames`，Bot 名册不喂 chip 身份，接 Bot 名册会是无效重组——已按真源接线）；spec P5f-a/b 独立页断言缺名⇒有名。② 徽标文案「智能体」⇒「Bot」（专用键 messages.groupBotBadge，mentionKindLabel 单源不动）。③ 列表行 @Bot chip 移除（§45 条目注记）。作者待裁两项（徽标文案/页脚胶囊形态）已裁定落定（徽标=Bot、出站保留页脚胶囊）；群聊抽屉样式本批不再动（另批重设计，接口保持可用）。

## 批 4 · 增强（依赖批 2、3，拍板项落地后）

- [ ] 按定案 1 做回归确认：Bot 行 `mentions` 强制清空的分支由批 1 交付，本批只验证引擎侧不另判（无新代码）。验收：`GBP-SCN-029`。
- [ ] 按定案 2 落地「提前送回」入口的完整交互与同题冲突提示。验收：`GBP-SCN-020`、`GBP-SCN-022`。
- [ ] 按定案 5 的可选增强：把 N=10 改为可配置，并按需精筛上下文（固定附带本体已在批 2 交付）。验收：`GBP-SCN-026`、`GBP-SCN-027`。
- [ ] 过期 `group_bots`/`group_bot_events` 行的清理策略（仅当实测有体积压力，不预先建后台任务）。

## 五项定案（作者 2026-12-12 23:54 已闭合，无阻塞项）

- [x] 定案 1 · Bot 之间**不能**互相 `@`：带 `senderBot` 的行强制清空 `mentions` → 落地在批 1（`GBP-SCN-029`）。
- [x] 定案 2 · 问题卡**全题答完自动送回** + 保留「提前送回」；同题**先答先得**。**规格已定案（2026-12-12 23:54），落地拆分**：服务端先答先得裁决（后到者 `409 already_answered`）= **批 1 补修 D9**（link-server）；群聊窗问题卡渲染 = **批 3**；「提前送回」完整交互与同题冲突提示 = **批 4**。（批 1 原条目误勾为整项落地批 1，复审 D5 更正；`GBP-SCN-020`、`GBP-SCN-022`）
- [x] 定案 3 · 默认 Bot **可以**入群，仍须两阶段审批 + **显式群内显示名** → 落地在批 1（`GBP-SCN-028`）。
- [x] 定案 4 · 群主/管理员**可以移出**他人创建的 Bot；改档案仍仅创建者 → 落地在批 1（`GBP-SCN-006`）。
- [x] 定案 5 · `@Bot` 触发**固定附带前 N 条**（推翻原「不附带」默认）→ 落地在**批 2**（`GBP-SCN-026`、`GBP-SCN-027`）。
