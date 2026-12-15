# bound-temp-session · Delta

## ADDED Requirements

### Requirement: [BTS-REQ-001] 适用判据与入口

系统 SHALL 只在「针对单一对象的对话式问答、制作或调整，且结论或产物能落回该对象」时使用绑定临时会话；入口功能 MUST NOT 自建问答界面，SHALL 打开或进入绑定该对象的临时会话并走主聊天界面。需要常驻、多对象并排对比、纯表单、一次性确认或专用可视化编辑器的场景 MUST NOT 走这条路。

![绑定临时会话标准：一条路径](./figs/standard-flow.svg)

#### Scenario: [BTS-SCN-001] 适用入口不另造问答界面
- **WHEN** 用户从文档 Ask 或宠物形象设计这类对象入口发起对话
- **THEN** 系统打开或进入绑定该对象的临时会话，界面为主聊天，不出现独立问答窗口或专属发送/停止按钮

#### Scenario: [BTS-SCN-002] 不适用场景被排除
- **WHEN** 功能评审发现某交互需要常驻跟踪、多对象并排对比或纯表单输入
- **THEN** 该功能不采用绑定临时会话标准，改用对应的常驻会话、专用对比界面或表单

### Requirement: [BTS-REQ-002] 绑定记录字段

绑定 SHALL 写入会话元数据末尾追加字段 `boundTarget`，包含 `type`、`ref`、`device`、`name`、`anchor`、`params` 与可选 `projectId`；文档、Bot、图片、任务对象共用同一字段规则，旧会话没有该字段时 SHALL 原样可读。

#### Scenario: [BTS-SCN-003] 创建时写入绑定字段
- **WHEN** 入口为一份文档创建或进入绑定临时会话
- **THEN** 该会话的 `SessionMeta.boundTarget` 记录 `type:"doc"`、规范化路径 `ref`、设备、对象名、选区或锚点快照与参数
- **AND** 会话仍为 `sessionKind:"temp"`，旧版本会话文件没有 `boundTarget` 时读取不报错

#### Scenario: [BTS-SCN-004] 多种对象共用同一字段规则
- **WHEN** 文档、Bot、图片、任务各自创建绑定临时会话
- **THEN** 四类会话的 `boundTarget` 顶层字段名与必填规则完全一致，只在 `type`、`ref` 取值与 `anchor`/`params` 内容上不同

### Requirement: [BTS-REQ-003] 命名与会话头

绑定临时会话 SHALL 命名为「动词 · 对象名」（如「问 · 文件名」「设计 · Bot 名」），自动标题 MUST NOT 覆盖该名称；会话头 SHALL 显示对象名与范围，点击会话头对象 chip SHALL 回到对象对应位置。

#### Scenario: [BTS-SCN-005] 命名不被自动标题覆盖
- **WHEN** 绑定临时会话创建后自动标题机制运行
- **THEN** 会话名保持「动词 · 对象名」不被默认名替换；用户手动重命名仍可用

#### Scenario: [BTS-SCN-006] 会话头点击回到对象
- **WHEN** 用户查看绑定临时会话的会话头并点击对象 chip
- **THEN** 会话头显示对象名与范围
- **AND** 点击后界面回到对象对应位置（文档定位锚点并高亮；Bot 打开资料/形象区；图片定位区域；任务打开详情）

### Requirement: [BTS-REQ-004] 历史按对象聚合

系统 SHALL 按 `type` 与 `ref` 聚合绑定临时会话历史，按最近活动倒序；历史入口位于对象入口的次级动作与会话头对象 chip；绑定临时会话 MUST NOT 出现在主会话列表。

#### Scenario: [BTS-SCN-007] 按对象找回历史且不混入主列表
- **WHEN** 同一对象有多次绑定临时会话，用户打开主会话列表并从对象入口或会话头进入历史
- **THEN** 主会话列表不列出这些绑定临时会话
- **AND** 对象历史列出该对象的全部绑定临时会话（时间、首问摘要、轮次数），点击进入对应会话

### Requirement: [BTS-REQ-005] 按对象类型的上下文规则

系统 SHALL 按对象类型给出统一上下文规则：文档类 ≤ 8000 字符时首问给整篇正文，> 8000 字符时只给标题结构与选区附近片段、其余按需读取；Bot、图片、任务按类型表给标识与摘要。同一会话内 MUST NOT 重复整篇注入；选区或锚点变化时 SHALL 在下一轮附带新快照。

#### Scenario: [BTS-SCN-008] 短文档整篇、长文档给结构
- **WHEN** 用户分别在一份 6000 字符文档与一份 30000 字符文档上通过入口提问
- **THEN** 短文档首问携带整篇正文
- **AND** 长文档首问只携带标题结构与选区附近片段，模型需要更多内容时调用 Read 或 Grep

#### Scenario: [BTS-SCN-009] Bot 对象上下文
- **WHEN** 用户为某个 Bot 进入绑定临时会话开始宠物形象设计
- **THEN** 首问携带该 Bot 的 id、名称与当前形象状态摘要
- **AND** 细节内容由工具按需读取

#### Scenario: [BTS-SCN-010] 选区变化更新快照
- **WHEN** 同一绑定文档会话中用户改变选区后提出下一轮问题
- **THEN** 下一轮消息携带新的选区片段，并更新会话的 `boundTarget.anchor`
- **AND** 不会重复注入整篇文档

### Requirement: [BTS-REQ-006] 生命周期与手机进出

绑定临时会话 SHALL 与普通临时会话同生命周期：关闭画布、切换标签页或切换对象 MUST NOT 结束会话，系统 MUST NOT 自动过期，只有用户手动删除才结束。手机端从对象入口 SHALL 一步进入会话，对象 chip SHALL 一步返回原对象页与原标签。

#### Scenario: [BTS-SCN-011] 关画布与切换不结束会话
- **WHEN** 用户关闭画布或切换到别的对象后重新从该对象入口进入
- **THEN** 系统进入原绑定临时会话，历史与消息仍在，未被自动清理

#### Scenario: [BTS-SCN-012] 手机一进一出各一步
- **WHEN** 用户在手机端对象页点击入口进入绑定临时会话，再点击会话头对象 chip 返回
- **THEN** 进入聊天页与返回原对象页各只需一步，返回后停留在原对象标签

### Requirement: [BTS-REQ-007] 文档类绑定会话的编辑约束

文档类绑定会话修改文档 SHALL 只通过 diff edit 工具完成，并在文档页内联展示逐块接受或拒绝的审阅；该工具 MUST 仅对绑定该文档的临时会话开放，主会话与其他临时会话 MUST NOT 获得该工具；普通 Edit 与 Write 对该绑定文档关闭。

#### Scenario: [BTS-SCN-013] 文档修改只走 diff edit
- **WHEN** 绑定文档的临时会话需要修改当前文档
- **THEN** 模型只能调用 diff edit 工具，返回的差异块在 Canvas 文档页内联展示并可逐块接受或拒绝
- **AND** 该会话中普通 Edit 与 Write 对绑定文档不可用；主会话或其他未绑定该文档的临时会话不提供 diff edit 工具

### Requirement: [BTS-REQ-008] 宠物形象设计对齐

宠物形象设计 SHALL 以 `type:"bot"` 绑定目标 Bot：入口创建或进入绑定该 Bot 的临时会话，命名「设计 · Bot 名」，历史按 Bot 聚合，会话头点击回到 Bot 资料/形象区；在飞批落地后的统一按 `pet-avatar-inventory.md` 的 P0–P2 执行。

#### Scenario: [BTS-SCN-014] 宠物形象设计绑定 Bot
- **WHEN** 用户从宠物形象设计入口为目标 Bot 开始或继续设计
- **THEN** 系统打开或进入 `boundTarget.type:"bot"` 且 `ref` 为该 Bot id 的临时会话，名为「设计 · Bot 名」
- **AND** 该会话不出现在主会话列表，可从 Bot 形象区或会话头按 Bot 找回历史
