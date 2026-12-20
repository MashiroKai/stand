# group-bot-channel · Delta

本 delta 定义「群聊 Bot 双向桥」的可验收行为。术语：**创建者** = Bot 所有者（`owner_user_id`）；
**托管设备** = `hostDeviceId` 且社交通道被允许的本机（`InstanceRoleStore.allowsSocialChannels`）；
**桥绑定** = `SessionMeta.bridges["neblink-group"]`。

## ADDED Requirements

### Requirement: [GBP-REQ-001] 群内 Bot 名册与复合身份

系统 SHALL 以 `(owner_user_id, bot_id)` 作为 Bot 在群内的复合身份，并在新表 `group_bots` 维护其状态；
Bot 不写入 `conversation_members`，不占 `GROUP_MEMBER_CAP`（50），不出现在 `GET /api/groups/{gid}/members`
的 `members` 数组；同一群内**活动态**（`state IN ('approved','active')`）的 `display_name` 必须唯一；
同一 `(owner_user_id, bot_id)` 在非 `removed` 状态下至多存在于一个群。

#### Scenario: [GBP-SCN-001] 名册登记不改变人类成员口径
- **WHEN** 一个 Bot 走完申请、批准、激活三步后到达 `state=active`
- **THEN** `GET /api/groups/{gid}/bots` 返回该 Bot（含 `displayName`、创建者、托管设备在线态）
- **AND** `GET /api/groups/{gid}/members` 的 `members` 数组与 `member_count` 与该 Bot 入群前完全一致

#### Scenario: [GBP-SCN-002] 群内显示名重复被拒
- **WHEN** 创建者以与同群另一个活动态 Bot 相同的 `displayName` 发起申请
- **THEN** 服务端返回 `409 bot_name_taken`
- **AND** 不新增 `group_bots` 行、不产生任何 `group_bot_events` 记录

### Requirement: [GBP-REQ-002] 两阶段入群与激活可见性

系统 SHALL 以 `pending → approved → active` 三段状态机完成入群，且只有 `active` 状态对群成员可见可 `@`；
申请者必须是该群成员；`bot_activated` 事件是「对群可见」的唯一开关；`pending`/`approved` 超过 7 天失效；
默认 Bot（`isDefault`）同样可以入群，但仍须走完整两阶段审批，并**显式指定**群内显示名（不继承默认名）
（作者 2026-12-12 23:54 定案 3）。

#### Scenario: [GBP-SCN-003] 申请到激活的完整链路
- **WHEN** 群成员创建者调用 `POST /api/groups/{gid}/bots`，随后群 owner 批准、创建者设备调用 `activate`
- **THEN** 申请阶段向群 owner/admin 推送 `group_bot_invite`，批准阶段向创建者设备推送 `group_bot_changed`
- **AND** 仅 `activate` 成功时才写入 `bot_activated` 事件；此刻该 Bot 才出现在 `GET …/bots`

#### Scenario: [GBP-SCN-004] 挂起超期失效
- **WHEN** 一条 `pending` 或 `approved` 记录超过 `expires_ms`（申请时间 + 7 天）才被访问或激活
- **THEN** 服务端返回 `410 bot_invite_expired` 并记 `bot_invite_expired` 事件
- **AND** 该 Bot 从未产生 `bot_activated` 事件，群成员从未见过它

#### Scenario: [GBP-SCN-005] 非成员不得申请
- **WHEN** 一个不在该群 `conversation_members` 中的用户发起 Bot 入群申请
- **THEN** 服务端返回 `403 not_member`
- **AND** 校验发生在写库之前，群端收不到任何 `group_bot_invite`

#### Scenario: [GBP-SCN-028] 默认 Bot 入群不跳过审批与命名
- **WHEN** 创建者为自己的默认 Bot（`isDefault=true`）申请入群，且未提供 `displayName` 或提供了与默认名不同的显式名
- **THEN** 未提供 `displayName` 时申请被拒（`422 invalid_display_name`），不产生 `pending` 行
- **AND** 提供显式名后仍进入 `pending`，必须经群 owner/admin 批准才继续；群内显示名以显式值为准，不继承默认名

### Requirement: [GBP-REQ-003] 移除与级联

系统 SHALL 允许创建者本人或群 owner/admin 移除该群的 Bot；创建者退群、被踢或群解散时，其在该群的 Bot
必须在同一事务内级联置为 `removed` 并写 `bot_removed` 事件。群 owner/admin 的移除权覆盖**他人创建的** Bot，
而档案修改（`displayName`/`intro`/`avatar`）仍仅限创建者（作者 2026-12-12 23:54 定案 4）。

#### Scenario: [GBP-SCN-006] 移除后名册与事件一致
- **WHEN** 有权者调用 `DELETE /api/groups/{gid}/bots/{ownerUserId}/{botId}`
- **THEN** 该行 `state=removed`、`removed_by` 记录操作者，并新增 `bot_removed` 事件
- **AND** `GET …/bots` 不再返回该 Bot，全群收到一次 `group_bot_changed`

#### Scenario: [GBP-SCN-007] 创建者离群级联移除其 Bot
- **WHEN** 创建者被踢出群、主动退群或该群解散
- **THEN** 其在该群的全部 Bot 在同一事务内置为 `removed` 并各写一条 `bot_removed`
- **AND** 群解散场景下 `removed_by` 记为 `system:disband`，不因单个 Bot 失败而回滚解散

### Requirement: [GBP-REQ-004] `@` 裁决与冻结校验序链尾追加

服务端 SHALL 是 `@` 解析与 Bot 归属的唯一裁决点：优先采用结构化 `mentions`，缺失时按群内活动态
`display_name` 做最长匹配 + 边界文本兜底；既有 7 步校验序的位置一字不变，新增两步只追加在 `origin`
校验之后、附件解析之前：`senderBot` 归属校验、`mentions` 补全与清洗。带 `senderBot` 的行**强制清空**
`mentions`，即 Bot 之间**不能**互相 `@`（作者 2026-12-12 23:54 定案 1）。

#### Scenario: [GBP-SCN-008] 结构化 mentions 命中在册 Bot
- **WHEN** 群成员发送带 `mentions:[{ownerUserId,botId}]` 的消息，且该 Bot 在本群为 `active`
- **THEN** 消息落库时 `mentions_json` 保存服务端确认后的集合
- **AND** `message_new` 帧对该行携带 `mentions` 条件键，逐成员扇出与普通消息同路径

#### Scenario: [GBP-SCN-009] 无结构化字段时按显示名兜底
- **WHEN** 正文含 `@显示名` 但未携带结构化 `mentions`，且该显示名在同群活动态 Bot 中唯一命中（最长匹配 + 边界）
- **THEN** 服务端解析出该 Bot 并写入 `mentions_json`
- **AND** 文本未命中或命中歧义时 `mentions` 为空且请求仍成功（不因解析失败而报错）

#### Scenario: [GBP-SCN-010] 非本群在册的 senderBot 被拒
- **WHEN** `origin=agent` 的消息携带的 `senderBot` 对应的 Bot 在本群不是 `active`
- **THEN** 服务端返回 `403 bot_not_in_group`
- **AND** 不写入消息行、不扇出任何 `message_new`

#### Scenario: [GBP-SCN-011] 用户来源不得冒用 Bot 身份
- **WHEN** `origin=user` 的消息携带 `senderBot`
- **THEN** 服务端返回 `422 invalid_sender_bot`
- **AND** 既有 7 步的错误码与判定位置保持不变（长度 `422 invalid_length`、限速 `429 rate_limited`、`origin` 非法 `422 invalid_origin` 均先于此判定）

#### Scenario: [GBP-SCN-029] Bot 行不得互相唤起
- **WHEN** 一个 `active` 的 Bot 发出内容含 `@另一个Bot显示名` 的群消息，且请求体携带了结构化 `mentions`
- **THEN** 服务端强制清空该行的 `mentions_json`，落库行与 `message_new` 帧均不含 `mentions`
- **AND** 被 `@` 的那个 Bot 的托管设备据此判定为不触发（不产生注入、不写 `bot_group_triggers` 的 `injected`）

### Requirement: [GBP-REQ-005] 消息行持久化与 8 键 wire 兼容

系统 SHALL 在 `messages` 加性新增 `sender_bot_owner`、`sender_bot_id`、`sender_bot_name`、`mentions_json` 四列，
并通过唯一帧构造器条件性输出 `senderBot`（形态 `{id,name,owner:{userId,name}}`）与 `mentions`；
纯人类群消息的 `message_new` 帧必须保持原有 8 键、逐字节不变；实时 push 与回放/补拉必须同形。

#### Scenario: [GBP-SCN-012] 无 Bot 参与的帧保持 8 键
- **WHEN** 一条普通人类成员消息被扇出
- **THEN** `message_new` 帧的键集合与改造前完全相同（恰 8 键），不含 `senderBot` 也不含 `mentions`
- **AND** 该判据与既有 8 键测试使用同一口径

#### Scenario: [GBP-SCN-013] 权威回放与实时推送同形
- **WHEN** 客户端从服务端历史接口补拉一条带 `senderBot` 的行
- **THEN** 该行的 `senderBot` 含 `owner.userId` 与 `owner.name`，与实时 `message_new` 中的形态一致
- **AND** 老客户端解码 `senderBot` 仅取 `id`/`name` 时不因多出的 `owner` 键报错

### Requirement: [GBP-REQ-006] 原会话只读与消息流桥

系统 SHALL 复用 Bot 原会话（`BotRecord.sessionId`）作为工作会话而不新开会话；入群期间仅关闭**所有者直接输入**，
会话入口与全部历史对所有者保持可见只读；群 `@` 消息 SHALL 经 `handleBridgeMessage` 封装为该会话的用户消息，
消息行 footer 标注来源（群名 + 发言人身份）；Bot 最终回复经 `sendGroupAsAgent` 回群；出群后恢复输入。

#### Scenario: [GBP-SCN-014] 入群后所有者输入关闭但历史完整
- **WHEN** Bot 处于 `active` 且本机存在 `bridges["neblink-group"]` 绑定
- **THEN** 所有者在该会话的直接输入被禁用（只读态），会话入口仍可进入且历史消息完整无缺口
- **AND** 转交、`@Bot`、项目派活与 Mail 在该会话上仍可正常投递

#### Scenario: [GBP-SCN-015] 群 @ 消息注入为带来源标注的用户消息
- **WHEN** 托管设备判定某条群消息命中本机 Bot
- **THEN** 该消息经 `handleBridgeMessage` 注入 Bot 会话，呈现为用户消息且 footer 标注群名与发言人头像/名字
- **AND** Bot 的最终回复经 `sendGroupAsAgent` 以 `senderBot` 身份回到该群，超单条上限时按段切分

#### Scenario: [GBP-SCN-016] 出群恢复输入且历史不分叉
- **WHEN** 该 Bot 被移出群或群解散
- **THEN** 桥绑定被清除，所有者直接输入恢复，`BotRecord.group` 置空
- **AND** 群聊期间的消息仍留在原会话历史中，不产生第二个会话、不复制历史

### Requirement: [GBP-REQ-007] 触发判定与幂等

系统 SHALL 在托管设备侧完成触发判定（服务端不做 Bot 路由）：`mentions` 含 `(本机 owner, 本机 Bot)`、
无 `senderBot`、且群绑定匹配时注入；同一 `message_id` 只注入一次；上线 30 分钟内的 `@` 自动补触发，更早仅记 `missed`；
不新增任何限速桶。

#### Scenario: [GBP-SCN-017] 重复投递只注入一次
- **WHEN** 同一 `message_id` 因实时推送与补拉两条路径先后到达托管设备
- **THEN** 该消息只产生一次会话注入，`bot_group_triggers` 中以 `message_id` 为主键登记
- **AND** 第二次到达仅更新/跳过，不产生第二条用户消息

#### Scenario: [GBP-SCN-018] Bot 自身消息不触发
- **WHEN** 托管设备看到一条带 `senderBot` 的群消息（含本机 Bot 自己发出的）
- **THEN** 该消息不参与触发判定，不注入任何 Bot 会话
- **AND** 即使其 `mentions` 非空亦不触发（服务端已强制清空，前端不另判）

#### Scenario: [GBP-SCN-019] 补触发窗口与 missed 记账
- **WHEN** 设备上线后发现一条触发本机 Bot 的 `@` 消息
- **THEN** 消息时间在 30 分钟内的自动补触发注入，登记 `state=injected`
- **AND** 更早的消息仅登记 `state=missed`，不注入、不补发解释消息

### Requirement: [GBP-REQ-008] 群内问题卡

系统 SHALL 以群消息承载问题卡：`kind='ask'` 的 `body` 载 `{requestId,questions:[{id,question,options,multiple}]}`，
`kind='ask_answer'` 的 `body` 载 `{requestId,questionId,answer}` 且 `sender_id` 为答者本人；每题独立、可不同人回答、
已答题展示答者身份；`secret` 题不进群；全题答完默认自动送回，payload 每题携带 `answeredBy`；
未知 `kind` 的旧客户端降级为文本。送回时机与冲突规则为**定案**：全题答完自动送回 + 保留「提前送回」；
同题**先答先得**（作者 2026-12-12 23:54 定案 2）。

#### Scenario: [GBP-SCN-020] 多人分别回答不同题目
- **WHEN** 群内两名成员先后回答同一 `requestId` 下的不同 `questionId`
- **THEN** 两个 `ask_answer` 消息分别以各自答者为 `sender_id`，卡片视图按题显示各自答者头像与名字
- **AND** 同一题被第二人回答时以先答者为准，后到者返回 `409 already_answered` 并展示既有答者

#### Scenario: [GBP-SCN-021] secret 题不进群
- **WHEN** 一次问询包含 `secret=true` 的题目
- **THEN** 该题不出现在群内 `ask` 卡的 `questions` 中（或整卡退回所有者会话），仍由所有者在 Bot 会话作答
- **AND** 回灌 Bot 的最终 payload 仍包含该题答案，来源标注为所有者

#### Scenario: [GBP-SCN-022] 集齐后一起送回并标注答者
- **WHEN** 该 `requestId` 下所有群内题目都已作答
- **THEN** 所有者设备自动调用 `forwardInteractionAnswer` 回灌，每题携带 `answeredBy`
- **AND** Bot 侧答案文本逐题带答者；保留「提前送回」入口；turn 中断或超时则卡片置失效

### Requirement: [GBP-REQ-009] 只读 CLI 子命令

系统 SHALL 在 `stand messages` 下新增 `convs`、`read`、`search`、`mentions` 四个只读子命令，读本地 `social.db`；
既有裸 `stand messages`（保留消息窗口检索）行为逐字不变；查询实现必须复用 `SocialHistoryStore` 的既有函数
（`mentions` 为唯一新增查询，工具与 CLI 共用一份实现）；进程以只读方式打开数据库并落 `SocialReadAudit(source=cli)`；
`--json` 输出与 `SocialRead` 同形。

#### Scenario: [GBP-SCN-023] 子命令输出与 SocialRead 同形
- **WHEN** 执行 `stand messages read --conv <id> --json`
- **THEN** 输出 JSON 的字段与 `SocialRead` 的 `read_messages` 结果同形（同一 DTO、同一字段名）
- **AND** 裸 `stand messages --window <name>` 的既有输出不变（仍走保留消息窗口）

#### Scenario: [GBP-SCN-024] 只读打开与审计落盘
- **WHEN** 任一新增子命令在引擎运行时执行
- **THEN** 以只读方式打开 `social.db`，不争写租约、不改动任何行
- **AND** 写出一条 `SocialReadAudit(source=cli)` 审计记录

### Requirement: [GBP-REQ-010] 能力探测与降级

系统 SHALL 沿用「404 = 路由缺席」的能力探测先例判定服务端是否具备群 Bot 能力；服务端缺席时前端降级为
`neblinkOff` 而不报错，Bot 会话与单聊面按现状工作。

#### Scenario: [GBP-SCN-025] 旧服务端上优雅降级
- **WHEN** 前端或引擎请求任一 `…/bots` 路由并收到 `404`
- **THEN** 判定该服务端无群 Bot 能力并进入降级态，不抛错、不写桥绑定
- **AND** 群聊与 Bot 单聊的既有功能保持可用

### Requirement: [GBP-REQ-011] 注入前文上下文（固定前 N 条）

系统 SHALL 在群桥注入时附带前文上下文（作者 2026-12-12 23:54 定案 5：**固定附带前 N 条**）：
托管设备从本地 `social.db` 读取**同群**、时间早于触发消息的最近 N 条有效消息（N 默认 **10**），
按时间正序拼为上下文块并置于触发消息本体之前，经**唯一注入点** `handleBridgeMessage` 一次投递；
必须排除触发消息自身、带 `senderBot` 的 Bot 行、系统类事件行与空正文行；单条正文截断 500 字符、
上下文块总量上限 4000 字符（超限从最早条目丢弃并在块尾标注省略数）；N 条内无有效消息时不输出空上下文块；
服务端协议字段不得改动；`SocialRead` 保留用于读取更早上下文；上下文拼装不得改变按 `message_id` 的注入幂等。

#### Scenario: [GBP-SCN-026] 触发消息附带固定 N 条前文
- **WHEN** 一条命中本机 Bot 的 `@` 消息在群内已有超过 N 条历史消息时被判定触发
- **THEN** 注入体的用户消息由「上下文块 + 触发消息本体」构成，上下文块按时间正序含最近 N 条有效消息（默认 N=10），并标注群名与「共 k 条」
- **AND** 上下文块不含触发消息自身、不含带 `senderBot` 的消息、不含系统事件行与空正文行；注入仍只经 `handleBridgeMessage` 一次发生

#### Scenario: [GBP-SCN-027] 截断、空上下文与更早上下文的退路
- **WHEN** 前 N 条中存在超长正文或总量超限，或 N 条内没有有效消息，或 Bot 需要早于 N 条的上下文
- **THEN** 单条超 500 字符被截断、总量超 4000 字符时从最早条目丢弃并标注「已省略更早 M 条」；无有效消息时不输出空上下文块，注入退化为原单条形态
- **AND** 早于 N 条的内容由 `SocialRead` 按需读取；服务端帧与历史接口字段不变（`8-key` 红线不受影响），同一 `message_id` 仍只注入一次

### Requirement: [GBP-REQ-012] 入群链路界面与激活收口

系统 SHALL 在群设置面板「群 Bot」页提供 Bot 入群申请入口（群成员可见）：名册为空时显示一行说明与添加入口，不得出现空标题；
候选为创建者名下的 Bot，默认 Bot（`isDefault=true`）必须**显式填写**群内显示名，否则服务端返回 `422 invalid_display_name`
且不产生 `pending` 行。`approved` 之后 SHALL 由**创建者本机**的引擎在该 Bot 完成本地绑定时以创建者本人凭据自动调用
`POST /api/groups/{gid}/bots/{owner}/{botId}/activate`；激活失败必须带可读原因并可重试；`pending`/`approved` 超过 7 天失效
（GBP-REQ-002）在本地对账时同步为失效态。`pending` / `approved` / `active` 三态对创建者可见；批准键只给群主/管理员，
移出键给群主/管理员/创建者本人。

#### Scenario: [GBP-SCN-030] 申请入口与空态
- **WHEN** 群成员打开群设置面板「群 Bot」页，且本群尚无任何 Bot 名册行
- **THEN** 页面显示一行说明与「添加 Bot」入口，不出现空标题；点击后候选列表为创建者名下 Bot
- **AND** 选择默认 Bot（`isDefault=true`）而未填写群内显示名时提交被拒并提示服务端 `422 invalid_display_name`；填写显式显示名后提交成功；普通成员显示为待批准（`pending`），群主/管理员提交成功后自动调用批准并刷新名册为已批准（一键添加，2026-12-19 第一批整包裁定）

#### Scenario: [GBP-SCN-031] 创建者本机自动激活与失效同步
- **WHEN** 服务端将该 Bot 置为 `approved` 并推送 `group_bot_changed`，且创建者本机引擎对该 Bot 完成本地绑定
- **THEN** 引擎仅以创建者本人凭据调用 `activate`，成功后本地状态同步为 `active` 并重新对账群绑定；失败时不保留本地绑定、记录可读原因且保留可重试入口（重试成功后同样转为 `active`）
- **AND** `pending`/`approved` 已超过 7 天（`createdAtMs + 7 天 ≤ 当前时间`）或服务端 `removedBy=system:expired` 的行，本地对账同步为 `expired` 失效态且不再尝试激活

#### Scenario: [GBP-SCN-032] 三态可见与操作权
- **WHEN** 创建者查看「群 Bot」页名册，且其中同时存在 `pending`、`approved`、`active` 三种状态的行
- **THEN** 三态对创建者均可见并带可辨标签（待批准 / 已批准待激活 / 已激活）；失效（`expired`）与已移除（`removed`）行不再显示为活动态
- **AND** 批准键仅对群主/管理员显示，移出键对群主/管理员/创建者本人显示，普通成员不显示任何操作键

> 落地注记（2026-12-19 第一批整包 · 分支 `feat/group-bot-batch1-20261219`，基线 `ecd4b475d`）：
> - **本地网关代理面**：桌面本机网关在 `SocialRoutes.groupProxy` 补齐 6 条群 Bot 代理路由（`GET/POST /api/groups/{gid}/bots`、`POST .../approve`、`POST .../activate`、`PATCH .../{owner}/{botId}`、`DELETE .../{owner}/{botId}`），走既有 groupProxy：鉴权先于上游、请求体原文透传、响应 status/body 与错误码逐字回传；`scripts/check-api-routes.mjs` 同步删除 3 条群 Bot EXTERNAL 豁免（豁免名单只缩）。`/api/my-group-bots` 仍是引擎进程内对账腿，不经浏览器代理。
> - **面板阶段 2 落地**：`feat/group-settings-panel-20261218`（`2237dd0`）整分支合入，旧下拉面板（`messages.js` 旧 drawer / `friends.css` 旧 `.fm-gs-bots` 段）退役；群设置改为 Bot 资料卡同壳的面板（主页 / 移出模式 / 群 Bot / 成员详情 / 群公告 / 添加成员 / 添加 Bot），添加入口对普通成员、群主、管理员均可见。
> - **一键添加**：群主/管理员在添加子页提交申请成功后自动调用 `approveGroupBot` 并刷新名册；普通成员仍提交申请 → 等群主/管理员批准；批准失败不吞，走既有单点 `groupErrToast` 错误提示并保留待批准行。
> - **批 4 引擎落地**：`feat/group-bot-p4-20261218`（`c5cfe6b43`）整分支合入，补齐 `GroupBotActivation` / `GroupBotSyncCycle` / `GroupBotRoutes` 等入群自动激活与三态同步；验证证据见 `.stand/tmp/group-bot-batch1-20261219/`。
