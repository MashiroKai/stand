---
type: spec
status: active
---

# 绑定临时会话标准（bound temp session spec）—— 入口功能打开/进入绑定对象的临时会话

> 作者令（2026-12-15 18:38 console，逐字）：
> 「可以啊，这个设计思路是不是可以成为标准。我们之前用 temp 来设计宠物形象的那个，
> 也可以一起统一到这个路线」。
>
> 本文是**「入口功能不自建问答界面，而是打开或进入一个绑定了对象的临时会话」的唯一规范正文**：
> 适用判据、绑定字段、命名、会话头、历史、上下文、生命周期、手机进出。可执行面 = 暂无专门机检闸
> （设计期标准；跟进项 = 按本目录先例补一道登记/字段检查，未并入前只有设计期效力）。
> OpenSpec 契约与验收场景见 `openspec/changes/bound-temp-session-standard/`。

![绑定临时会话标准：一条路径](./figs/bound-temp-session/standard-flow.svg)

## 1. 适用判据（什么该走这条路，什么不该）

**判据一句话**：入口动作是「针对某个对象做一轮问答、制作或调整」，交互以对话为主，结论或产物落回该对象。

| 该走这条路 | 不该走这条路 |
|---|---|
| 对象明确（一份文档、一个 Bot、一张图片、一个任务） | 需要常驻：跨会话跟踪、持续状态、定时触发 |
| 多轮对话式交互，依赖消息、流式、卡片、图片、工具调用 | 多窗口/并排对比多个对象，需要专用多栏界面 |
| 同一对象会被反复回访，问答需要按对象聚合 | 纯表单型交互：字段少、输入确定，表单/弹窗更短 |
| 产物或结论能直接写回对象（配置、文件、图片） | 一次性确认/授权（用对话框或卡片） |
| 现有主聊天已能承载交互与渲染 | 专用可视化编辑器（画布、像素编辑器本身） |

**入口规则**：入口功能 MUST NOT 自建问答界面（面板、消息渲染、流式、发送/停止按钮）；SHALL 打开或进入一个绑定该对象的临时会话，走主聊天界面。

## 2. 绑定（会话元数据字段规则，一次定死）

绑定写入 `SessionMeta` **末尾追加**字段 `boundTarget`（追加在末，保持位置构造兼容），所有对象类型共用同一套字段：

| 字段 | 类型 | 必填 | 规则 |
|---|---|---|---|
| `type` | string | 是 | 对象类型：`doc` / `bot` / `image` / `task`（新类型先在本文件 §10 登记加行） |
| `ref` | string | 是 | 对象标识：`doc`=规范化绝对路径；`image`=路径或稳定 id；`bot`=botId；`task`=taskId |
| `device` | string \| null | 是 | 对象所在设备名；本机对象可写 `null`；路径类对象必填（`null` 即本机） |
| `name` | string | 是 | 对象显示名（用于命名与会话头），非空 |
| `anchor` | object \| null | 是 | 选区或锚点快照；结构沿用 `web/js/reference.js` 的 anchor（`kind`: block / heading / line / page / cell / range / selection）；无位置时为 `null` |
| `params` | object | 是 | 对象类型参数；键必须在本文件 §6/§10 登记，未知键忽略；缺省 `{}` |
| `projectId` | string \| null | 否 | 对象所属项目；无则省略或 `null` |

**字段纪律**：
- `type` 与 `ref` 绑定后不可变；`anchor` 可随选区/位置更新；`name` 随对象改名同步。
- 旧会话无 `boundTarget` 键读入原样可用；不带该字段的会话不是绑定临时会话。
- 绑定不替代对象自身存储：对象声明、资源与产品数据仍在对象自己的位置（文档文件、`BotRecord.pet` 等）。

## 3. 命名

- 绑定临时会话命名为「**动词 · 对象名**」：`问 · <文档名>`、`设计 · <Bot 名>`。
- 名字 MUST NOT 落入自动标题默认名集合（`SessionAutoTitleLeg.DefaultTempNames`：新对话 / New Session / New Chat / 新临时会话 / 临时会话 / 空）；自动标题 MUST NOT 覆盖绑定会话名。
- 用户仍可手动重命名。

## 4. 会话头

- 会话头 SHALL 显示**对象名 + 范围**：`doc` = 文件名 + 选中行/页/字数；`bot` = Bot 名 + 对象字段（如「形象」）；`image` = 文件名 + 区域/尺寸；`task` = 任务名 + 状态/节点。
- 点击会话头对象 chip SHALL 回到该对象的对应位置（`doc` 定位锚点并高亮；`bot` 打开 Bot 资料/形象区；`image` 打开查看器并定位区域；`task` 打开任务详情）。
- 会话头对象 chip 的次级动作 = 打开该对象的绑定会话历史。

## 5. 历史

- 绑定临时会话 SHALL 按对象（`type` + `ref`）聚合，按最近活动倒序；条目显示时间、首问摘要、轮次数。
- 历史入口 = 对象入口的次级动作 + 会话头对象 chip。
- 绑定临时会话 MUST NOT 出现在主会话列表；删除会话后从历史消失。
- 旧的无绑定会话不参与对象历史。

## 6. 上下文（按对象类型给）

| 对象类型 | 统一规则 | 参数（`params`） |
|---|---|---|
| `doc` 文档 | **短文档整篇，长文档给结构**：文档 ≤ 8000 字符时首问带整篇正文；> 8000 字符时只给标题结构 + 选区附近片段，其余由模型按需 `Read`/`Grep` | `shortDocMaxChars = 8000`；`selectionWindowChars`（选区前后各取多少字符，默认 1000，上限 2000） |
| `bot` Bot | 首问带 Bot id、名称与对象当前状态摘要（如是否已有 `pet` 配置）；细节由工具按需读取 | `botTask`（如 `pet-design`） |
| `image` 图片 | 首问带路径/设备、区域锚点与元信息（尺寸/格式）；像素内容按需读取 | `region` 或沿用 `anchor` |
| `task` 任务 | 首问带任务 id、当前状态与摘要；明细按需读取 | `taskView`（如 `board` / `detail`） |

- 同一会话内不再重复整篇注入；选区/锚点变化时下一条消息附新快照并更新 `boundTarget.anchor`。
- 切换对象 = 进入另一对象自己的绑定临时会话，上下文不混。
- 文档类绑定会话内修改文档时，只走 **diff edit 工具**（仅绑定该文档的临时会话可用；普通 `Edit`/`Write` 对该文档关闭）；工具规格见 `openspec/changes/canvas-ask-temp-session/design.md`（作者 2026-12-15 18:51 裁定 2）。

## 7. 生命周期

- 与普通临时会话一致：`sessionKind = "temp"`；关闭画布、切换标签页或切换对象 MUST NOT 结束会话。
- 不自动过期；只有用户手动删除会话才结束。

## 8. 手机

- 手机端从对象入口进入绑定临时会话 SHALL 一步到位（进入聊天页）；会话头对象 chip 返回 SHALL 一步回到原对象页与原标签。

## 9. 与对象自身界面/工具的关系

- 对象自己的查看器、编辑器与写回接口保持职责：入口只负责把对话带进绑定会话，产物由对象接口落回（如文档 diff edit、Bot `PUT /api/bots/:id`）。
- 会话内工具面与模型档位沿用临时会话默认（temp 工具面 + temp 模型槽），不为单个入口另建档位。

## 10. 类型登记表

| `type` | `ref` 规则 | 典型 `anchor` | 当前消费者 |
|---|---|---|---|
| `doc` | 规范化绝对路径 | `{kind: block/heading/line/page/cell/selection, …}` | Canvas 文档 Ask（`openspec/changes/canvas-ask-temp-session/`） |
| `bot` | botId | `{field: "pet"}` 或 `null` | 动态头像设计（原称宠物形象设计；pet-creator，`openspec/changes/bound-temp-session-standard/pet-avatar-inventory.md`；头像标准见 [[dynamic-avatar-spec]]） |
| `image` | 图片路径或 id | `{kind: "region", …}` | 预留（尚未接入） |
| `task` | taskId | `{todoId, …}` 或 `null` | 预留（尚未接入） |

## 相关

[[profile-card-standard]]、[[panel-spec]]、[[mobile-chrome-spec]]、[[explanatory-copy-spec]]。
OpenSpec 契约：`openspec/changes/bound-temp-session-standard/`；首个落地方案：`openspec/changes/canvas-ask-temp-session/`。
