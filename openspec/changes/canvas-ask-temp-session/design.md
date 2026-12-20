# 设计：Canvas 文档问答改为临时会话

> 通用机制（判据、绑定字段、命名、会话头、历史、上下文规则、生命周期、手机进出）以《绑定临时会话标准》为唯一正文：
> `design-language/references/frontend/bound-temp-session-spec.md`（契约见 `openspec/changes/bound-temp-session-standard/`）。
> 本文只保留文档类（`type:"doc"`）的参数、差异、退役与 diff edit 工具规格。

## 0. 结论先行

文档上的 Ask 按钮改为直接打开该文档的绑定临时会话，问答界面、消息渲染、流式、卡片、工具调用全部复用主聊天。旧 Ask 问答窗口分三期退役；旧历史只留盘上、界面不列。作者五项裁定 2026-12-15 18:51 已闭环并已通过；随后作者折入裁定：**绑定契约、diff edit、Ask 入口改道同批上线，不设只读空窗**（旧改文档能力保留到切换那一刻）。本批已实现同批内容，第三期删码未做，落地对照见第 9 节。

| 承诺 | 方案怎么保住 | 口径 |
| --- | --- | --- |
| 文档还在旁边 | 桌面沿用文档与聊天栏并排；点 Ask 只切聊天栏，不动画布 | 口径第 3a 条 |
| 看得出在问哪份文档 | 会话头显示文件名与选中范围，点一下回到文档对应位置（标准 §4） | 口径第 3b 条 |
| 按文档找回历史 | 从文档 Ask 入口/会话头文档 chip 打开该文档的问答历史；不进主会话列表（标准 §5） | 口径第 3c 条 |
| 手机一进一出各一步 | 点 Ask 一步进聊天页；会话头「返回文档」一步回原文档（标准 §8） | 口径第 3d 条 |
| 上下文不爆量 | ≤8000 字符整篇；>8000 字符只给标题结构 + 选区附近；其余按需读 | 裁定 1 |
| 改文档有 diff 审阅 | 专用 diff edit 工具 + Canvas 文档内联 diff 审阅，逐块接受/拒绝；仅绑定文档 temp 可用 | 裁定 2、把关补充 |

![上下文与引用定位](./figs/context-flow.svg)

## 1. 现状盘点（只读调查）

### 1.1 Ask 会话身份与存储

| 事实 | 位置 |
| --- | --- |
| 会话 id 前缀 `ask-`，`isAskSession` 判前缀 | `src/main/scala/nebflow/core/ask/AskSessions.scala:33`、`:130-135` |
| id 派生 `ask-` + `sha256(canonicalPath)` 前 8 位；显示键 `ask:<4hex>`；gitviz 前缀 `ask-gv-` | 同上 `:205`、`:209`、`:219` |
| 绑定表落 `<dataRoot>/ask/index.json`（原子写） | 同上 `:413`、`:423-785` |
| Ask 会话不进主会话索引 `_index.json`（按 UUID 形态排除 `ask-`），单独存 `sessions/ask-*.json` 与 `.ui.json` | 同上头注 `:24`；`SessionStore` |
| 只读实测：bindings 296 条（file 294、gitviz 2）；`sessions/` 下 ask 会话 json 203、`.ui.json` 181、`ask-*` 子目录 252（mailbox/msg-tokens 残留）；`ask/` 目录 548K（audit.jsonl、index.json、notes/） | `D:\stand-data`（只读，未写） |

### 1.2 Ask 创建入口、面板与历史加载

- 创建与回放：`WsAskHandlers.handleAskOpen`（`src/main/scala/nebflow/gateway/WsAskHandlers.scala:237-425`）。file / gitviz 两域；可问面白名单在 `AskSessions.scala:144-177`（md/html、epub/mobi/azw3、pdf）；`registry.bind` 幂等；历史回放 `getUiMessages(sid, 0, 200)`（`:368`）取最前 200 条，是截断根因。帧表 `:39-53`；`askQuestion` `:498-540`；`askReply` `:603-631`；记事本 `askNote*` 是独立生命周期（`:783`）。
- 面板：`src/main/resources/web/js/askDock.js`（2752 行，`<nf-ask-dock>`，含 `.ask-fab` 与 `.ask-dock`，`:4-24`）。localStorage 每文档转录 `ask:sess:<sid>`（`:285-366`，上限 60 条 / 24 会话）；`buildDialog` `:464-537`；发送 `askQuestion` `:483-493`；停止 `stopAsk` `:2176-2232`；`open` `:1371-1403`；`close` `:1406-1414`；`askOpen` `:2119-2143`；收帧 `consumeFrame` `:2590-2699`；手机层挂 `body` `:423-427`；显隐闸 `syncGate` `:1155-1172`；切卡同步 `syncToActiveTab` `:1185-1223`。
- 共用内核：`askDialog.js` 1268 行（发送/停止钮 `:407-421`、`:452-462`；附件 `:214-225`）；门面 `askPanel.js` 108 行；入口钮工厂 `askFab.js` 115 行。
- 历史加载路径：`askOpen` 回放（服务端 200 条 → `encodeCanvasTranscript` 合并 AI 行 `:428-493`）与前端 localStorage 合并（「永不缩水」）；没有独立的历史列表界面。
- 地址：会话 id `ask-<8hex>`，投递地址 `ask:<4hex>`（`MailAddress.AskPrefix("ask:")`，`WsAskHandlers.scala:410`）；纯文件存储，可原样只读保留。
- 专属样式 `src/main/resources/web/css/ask.css` 1390 行；内联差异审阅 `askEditReview.js` 722 行；专门门禁 `scripts/check-ask-status.mjs`、`check-ask-write-scope.mjs`、`check-ask-time-divider.mjs`、`check-ask-todo-lifecycle.mjs`、`check-askpanel-facade.mjs`；前端 ask 相关测试 51 个；后端 `core/ask` 专门 spec 13 个。

### 1.3 上下文怎么给（及成本）

- 上下文组装在 `src/main/scala/nebflow/core/ask/AskContextAssembler.scala`：预算 `:28-45`（`FileMaxChars=32000` `:33`、邻接 6 条 `:36`、记忆检索 5 条 `:39`，单条均为 600 字）；最坏 32000 + 6×600 + 5×600 = 38600 字符（注释估算约 30k tokens，`:30`）。
- 三路注入 `:101-134`：文件正文全文 → 图谱邻接 → 主会话记忆检索 top5；不含主会话最近对话。`renderBlock` `:144-208`；工具清单由 ToolRegistry 派生 `:219-230`；prompt 组装 `:245-288`（人设 + 输出规则 + 项目身份 + contextBlock + PDF 补章）；PDF 补章 `:352-363`。
- 冷却与缓存：`ReassemblyCooldownMs = 10 分钟`（`AskSessions.scala:127`）；`AskGatewayServices.scala:102-165` 的 `assembleNow` / `cachedPrompt` / `assembleIfDue`。在飞分支修的正是 `setAssemblyState` 返回的 IO 未执行、导致每次 `askOpen` 都重组装。
- 项目工作区：`AskSessions.sessionCwd`（`:88-124`）取项目 workspaceRoot，缺失时回落文档父目录。
- 与 Canvas 联动：选区气泡 `canvasSelectionAsk.js`（681 行，划词/多选后 Ask）；选区追问走 `openAskWithSelection(sel.text)`；切卡即切会话并重发 `askOpen`（`askDock.js:1185-1223`）。

### 1.4 工具面与模型槽

- Ask 工具面（`AskSessions.scala:40-77`）：`AskExclusiveTools` `:40-53` = `message_record_search`、`ask_edit`、`ask_write`、`PdfPage`、`gitviz_graph`、`gitviz_handoff`；`KernelBaseTools` `:56-57` = Read/Glob/Grep/Write/Edit/Bash；`UserFacingOnlyTools` `:60-61` = ChatHistorySearch/SocialRead/SendMessage/Card；`TempSessionAllowedTools` `:64-65` = KernelBase + WebSearch/WebFetch/AskUserQuestion/Pop + UserFacingOnly（imagegen 开启时 `:68-69` 加 GenerateImage）；`AllowedTools` `:73-74` = AskExclusive + (Temp − AskUserQuestion − Pop)。
- 临时会话运行面：`AgentSessionExecution.scala:4377-4395`（temp 取 `tempSessionAllowedTools` + ledger MCP/engine/builtin）；身份角色 `depth0 temp → "temp"` `:4427`；系统提示 `BotIdentityResolver.buildTempSessionSystemPrompt`（`BotIdentityResolver.scala:40-52`，`isTempSessionMeta` `:26-27`，`TempSessionAgentName="temp"` `:35`）；记忆与 skill 不注入 temp（`ContextRefresher.scala:264`、`:576`；`PromptSections.scala` 条件分支）。
- 模型与思考槽：`ModelRoles.scala:63-68` 槽表（主会话/Bot → `bot-default`、子智能体 → `subagent`、小模型 → `small-llm`、临时会话 → `temp`）；`slotOfSessionId` `:93-115`（`ask-` → `bot-default` `:109-110`，`temp-` → `temp` `:109`）；`slotChainOf` `:138-148`；temp 思考 `SchemePolicy.tempThinking`（`SchemePolicy.scala:157`）用于 `AgentSessionExecution.scala:748`。
- 单次问答 token 量级：现 Ask 最坏 38600 字符 ≈ 30k tokens，加人设/输出规则/项目身份/PDF 补章与 18 个工具 schema；新方案短文档整篇（≤8000 字符）或长文档结构 + 选区窗口（约 1–4k tokens），更大内容由模型按需 Read/Grep。

### 1.5 主会话已有的临时会话机制

| 环节 | 位置 |
| --- | --- |
| 前端创建 `createTempSession`：先占位 `openSessionInMainWindow` → `POST /api/sessions {name:'新对话', sessionKind:'temp'}` → 失败回滚 | `src/main/resources/web/js/botMode.js:3368-3491`、`:3293-3319`、`:3408` |
| 后端创建 `POST /api/sessions` → `SessionService.createSession` → `SessionStore.createSession` | `SessionRoutes.scala:237-254`、`SessionService.scala:35-54`、`SessionStore.scala:1582-1620` |
| 元数据：`sessionKind: Option[String]`、`bridges: Map[String, Json]`；追加字段在末（位置构造兼容） | `src/main/scala/nebflow/shared/SessionMeta.scala:14`、`:63-70`、`:231`、`:244` |
| 运行时识别 temp：`resolveAgentDef` 分支 | `WebSocketRoutes.scala:153-172` |
| 自动标题：默认名集合 `DefaultTempNames`，只有 `sessionKind=="temp"` 且是默认名才改名 | `SessionAutoTitleLeg.scala:34`、`:191-223` |
| 删除：显式删除/滑动删除（「删除临时会话…无法恢复」） | `components/convSwipeActions.js:351-354` |
| 主会话列表混排：`getBotAndTempSessions`；`botEnabled()` 默认 ON | `messages.js:1343-1406`；`featureFlags.js:167-186` |
| 入口：消息面板右下虚线气泡钮 | `botMode.js:3596-3606` |
| 标识：`sessionKind:"temp"`（`SessionMeta.scala:70`） | 同上 |
| 生命周期：普通 session 文件，不自动过期 | `sessions/<uuid>.json` 与 `.ui.json` |

### 1.6 布局与引用锚点

- 桌面并排：`#main` 与 `#canvas-panel` flex 并排，`body.canvas-open #canvas-panel { flex-basis: var(--canvas-width,45vw) }`（`src/main/resources/web/css/split.css:1202`）；窄窗 `body.canvas-open.canvas-overlay #canvas-panel` 变浮层（`:1218-1254`）；`canvas.js:1145-1245` 计算开合与布局模式。
- 手机：五栏底 dock（`mobile/navController.js:22-41`），canvas 是独立整页；`focusMobileChatDock` / `openMobileChat`（`:3461-3473`）；`#canvas-panel` 手机层不显示。
- 锚点与跳转：`canvas.js` `tabAnchor` `:740-790`（block/heading/line/page/cell）；`pendingRefAnchors` 消费 `:3654-3678`；`viewers/markdown.js` `applyJumpAnchor` `:150-220`、`nf-jump-anchor` 监听 `:1695-1703`；`reference.js` `jumpRef` `:570-605` → `workspace-open-item`；`utils.js` 链接过滤 `:145-215`；`linkLayer.js` 文内 chip `:124-260`。

### 1.7 重复维护成本（统一批次证据）

| 批次 | 日期 | 落点 |
| --- | --- | --- |
| ask-unify 第一期 | 2026-11-18 / 11-21 | `askPanel.js` 门面、`askDialog.js` 内核抽取 |
| ask-entry-unify | 2026-11-26 | `askFab.js` 共享入口钮 |
| `feat/ask-parity`（`aec64c708`） | 2026-12-05 | 主会话选区与 canvas 面板对齐 Markdown 渲染、尺寸状态机、卡块收帧 |
| `feat/ask-temp-plain-visual-default-20261210`（`53e63c7e3`） | 2026-12-10 | 三处 prompt 可视化默认 |
| `feat/unify-ask-handoff-to-bot-20261212`（`7bc610169`） | 2026-12-12 | 删 ask 专属转交腿 |
| `fix/ask-plaintext-context-20261213`（`e49e83eca`） | 2026-12-13 | 明文注入 + 32000 上限 |
| `fix/ask-row-unify-20261215`（`96f300642`） | 2026-12-15 | ask 消息行复用主聊天 `messageRow` |
| `fix/ask-history-slow-truncated-20261215`（`be38bbc20`，在飞） | 2026-12-15 | 冷却与历史截断修复（通用两修 + ask 专属两修） |

规模：Ask 专属前端约 7.7k 行（askDock 2752、askDialog 1268、askEditReview 722、canvasSelectionAsk 681、askTurnState 479、askPanel 108、askFab 115、askSid 44、selectionAsk 1515）+ `ask.css` 1390 行；后端 `core/ask` 合计 3079 行 + `WsAskHandlers.scala` 862 行；配套 51 个前端测试、13 个后端 spec、5 个门禁脚本。

### 1.8 现有内联差异审阅资产（diff edit 迁移来源）

| 资产 | 行数 | 现值 |
| --- | --- | --- |
| `src/main/scala/nebflow/core/ask/AskEditReviews.scala` | 560 | 审阅记录落盘、基线 rebase / 冲突检查、审阅状态广播与清理 |
| `src/main/scala/nebflow/core/tools/AskEditTools.scala` | 287 | `ask_edit` / `ask_write` 工具参数校验、路径权限与差异生成 |
| `src/main/resources/web/js/askEditReview.js` | 722 | 差异行渲染、逐块接受/拒绝、审阅帧交互 |
| `src/main/scala/nebflow/core/ask/AskPathBoundary.scala` | 137 | 文档路径边界判定（绑定文档路径判据可沿用其逻辑） |
| `src/main/scala/nebflow/gateway/WsAskHandlers.scala` | 862 | `askEdit*` 帧（约 `:640-783`） |

## 2. 设计问答（Q1–Q10）

### Q1 临时会话身份（引用标准 §2–§3）

- 身份：`sessionKind:"temp"` 的普通临时会话；通用绑定字段按标准 §2 固定为 `SessionMeta` 末尾追加的 `boundTarget`（`type:"doc"`、`ref`=规范化绝对路径、`device`、`name`=文档名、`anchor`=选区/锚点快照、`params`、`projectId`）。本方案不另定字段名。
- 文档类参数写入 `boundTarget.params`：`shortDocMaxChars=8000`、`selectionWindowChars`（默认 1000，上限 2000）。【裁定 1】
- 命名：「问 · 文件名」，按标准 §3 不落入 `DefaultTempNames`，自动标题不覆盖；仍可手动重命名。
- 复用：点 Ask → 该文档有未删除的绑定会话就进入，没有就新建；一次点击一步到位。要另起一段用会话头「新开问答」。【口径第 1 条】
- 活多久：遵循标准 §7；关画布、切卡、切文档都不结束；手动删除才结束。【口径第 1 条】【口径第 2 条】
- 关画布算不算结束：不算。【口径第 1 条】

### Q2 历史归档（引用标准 §5）

- 聚合：按文档规范化路径聚合该文档的所有绑定临时会话，按最近活动倒序；条目显示时间、首问摘要、轮次数。
- 入口：文档 Ask 按钮的次级动作，以及会话头的文档 chip（下拉）；点条目进入对应会话。【口径第 3c 条】
- 主会话列表：文档绑定临时会话默认不出现（主会话列表数据源 `messages.js:1343-1406` 过滤掉带 `boundTarget` 的 temp 会话），只能从文档入口进入。【口径第 3c 条】
- 过期清理：不自动清理（标准 §7）。删除会话后从历史消失。
- 旧 Ask 历史：文件只在盘上保留，界面不列（见 Q8、裁定 3）。

### Q3 上下文怎么带（引用标准 §6 文档类；裁定 1）

- **短文档（≤8000 字符）**：首问带文档路径、文件名、选区/锚点与**整篇正文**（`shortDocMaxChars=8000`），说明「需要修改或引用位置请用现有引用约定」。【裁定 1】
- **长文档（>8000 字符）**：首问只带文档路径、文件名、选区/锚点、**标题结构**（各级标题及行号）与**选区附近片段**（`selectionWindowChars` 默认前后各 1000 字符，上限 2000），并说明「其余内容按需用 Read/Grep 读取」；不整篇注入。【裁定 1】
- **PDF**：给页数/大纲结构与当前页（或选区页）附近文本，其余页用 `PdfPage` 按需读取。
- **后续**：同一会话内不重复整篇注入；选区变化时下一条消息附新的 `<selection>` 片段并更新 `boundTarget.anchor`。
- **切换文档**：进入另一份文档自己的绑定临时会话，上下文不混。
- **成本**：短文档最多 8000 字符；长文档常态约 1–4k tokens（现 Ask 最坏 38.6k 字符 ≈ 30k tokens）。

### Q4 工具与模型（引用标准 §9；裁定 2 + 把关补充）

- 工具：走临时会话工具面（`AskSessions.scala:64-65`）：Read/Glob/Grep/Bash/Write/Edit、WebSearch/WebFetch/AskUserQuestion/Pop、ChatHistorySearch/SocialRead/SendMessage/Card（图片生成开启时加 GenerateImage）；PDF 文档额外允许 `PdfPage`（沿用可问面白名单 `:144-177`）。临时会话工具面在绑定文档会话中的**唯一改动**：注入通用 `diff edit` 工具，并对绑定文档关闭普通 `Edit` 与 `Write`（把关补充）。旧 `ask_edit` / `ask_write` 不进入新会话。
- 模型与思考：temp 模型槽与 temp 思考槽（`ModelRoles.scala:63-68`、`:109`；`SchemePolicy.tempThinking` `:157`）；未配置 temp 槽时回落链与 bot-default 同链，成本档位不高于今天。【口径第 1 条】
- 与现 Ask 对比：

| 维度 | 现 Ask | 新绑定临时会话 |
| --- | --- | --- |
| 上下文 | 三路预注入，最坏 38600 字符 | ≤8000 整篇 / >8000 标题结构 + 选区附近；按需 Read/Grep |
| 工具 | Kernel 基础 + Ask 专属 + AskUserQuestion 被剔除 | temp 完整工具面 + PDF 时 PdfPage + 文档类 diff edit；绑定文档关闭普通 Edit/Write（把关补充） |
| 模型/思考 | bot-default 槽 | temp 槽（回落同链） |
| 文档修改 | ask_edit/ask_write + 旧差异审阅面板 | 通用 diff edit 工具 + Canvas 文档内联 diff 审阅（与入口改道同批上线） |
| 记忆/图谱预注入 | 有（10 分钟冷却重组装） | 无，由工具按需检索 |

### Q5 布局（引用标准 §4、§8）

- 桌面宽窗：沿用文档与聊天栏并排（`split.css:1202`）；点 Ask 只把聊天栏切到临时会话，文档留在画布。会话头显示文件名与选中范围（行/页/字数），点一下回到文档对应位置并高亮。【口径第 3a 条】【口径第 3b 条】
- 窄窗/浮层：文档为浮层时（`split.css:1218-1254`），进入问答先收起浮层，保证输入框不被遮挡；点会话头文档 chip 再次展开或回到原位置。【口径第 3a 条】
- 手机：canvas 是底 dock 独立整页（`mobile/navController.js:22-41`）；点 Ask 一步进入临时会话聊天页（`openSessionInMainWindow` 内部切聊天，`botMode.js:3293-3319`）；会话头「返回文档」一步回原 canvas 页与原标签。【口径第 3d 条】

### Q6 引用定位

- 复用统一引用与锚点体系：回答里的引用由主聊天渲染层转成可点 chip（`linkLayer.js:124-260`；链接过滤 `utils.js:145-215`），点击走 `reference.js:570-605` 的 `jumpRef` → `workspace-open-item` 带锚点 → `canvas.js:3654-3678` 消费 → `markdown.js:150-220` 或 PDF 翻页或行范围定位。【口径第 3b 条】
- 模型被要求用现有内部链接/chip 约定引用位置；找不到锚点时沿用现有提示（已打开来源文档，但未找到指定锚点）。

### Q7 退役清单：怎么下线、分几步、每步用户看到什么

| 步骤 | 动作 | 用户看到 |
| --- | --- | --- |
| 同批上线（折入裁定：绑定契约 + 入口改道 + 2a diff edit + 2b 好找） | Ask 按钮打开/创建文档绑定临时会话（旧问答面板不再被入口触发，代码暂留）；旧 `ask_edit`/`ask_write` 不进入新会话；通用 `diff_edit` 工具 + Canvas 文档内联 diff 审阅（逐块/全部接受拒绝、外部修改提示）**同批上线**，不设只读空窗；绑定文档普通 Edit/Write 关闭；按文档历史入口；手机一步进、一步回；入口开关 `features.askBoundTemp` 默认 ON，关掉回旧面板；旧 Ask 历史界面不列 | 点 Ask 出现聊天栏临时会话并与文档并排/手机上一步进；改文档时文档页内联出现 diff，逐块点接受或拒绝，像 Cursor；历史跟着文档走；不再弹独立问答窗口 |
| 第 3 步（第三期，未开始） | 删除旧代码与专门门禁（明细见第 4 节）；`AskEditReviews`/`AskEditTools`/`askEditReview.js` 迁移完成后的旧实现一并删除；记事本拆出保留 | 功能路径完全不变，只是不再有两套界面 |

- 保留：记事本 note（`askNote*` 帧，`WsAskHandlers.scala:783`；`askDock.js` 的 `.note-fab`/`.note-dock` 拆出独立模块）；主会话选区 Ask（`selectionAsk.js`、`askDialog.js`、`askPanel.js`、`askFab.js`、`AskService.scala` 内联 `/ask`）不在退役范围。
- 【口径第 2 条】【裁定 2】

### Q8 存量迁移（裁定 3）

- 事实：296 条绑定、203 份会话 json、181 份 `.ui.json`、252 个 ask 子目录，全部独立于主会话索引。
- 裁定（2026-12-15 18:51）：**文件只在盘上保留，界面不列**。文件只读保留、不导入新会话、界面不提供旧问答入口；不碰 `D:\stand-data`。理由：导入要重写 203 份转录，且要为旧形态长期保留第二套回放渲染，与「只留一套」相反；文件保留可查、可回滚。
- 【口径第 2 条】

### Q9 与在飞批次衔接（裁定 4）

- 分支 `fix/ask-history-slow-truncated-20261215` @ `be38bbc20`，基线 `6c0927904`，8 文件 +173/−24；工作树 `.stand/worktrees/ask-history-slow-truncated-20261215`。
- 裁定（2026-12-15 18:51）：**整支合入**，Ask 专属两修随旧面板退役一起删；通用两修保留（所有会话受益）。**合入由 caller 登记，本方不动该分支。**

| 改动 | 归属 | 处置 |
| --- | --- | --- |
| `AskGatewayServices` 组装冷却修复（`:102-165`） | ask 专属；旧面板退役后是死代码 | 合入后随面板退役一起删 |
| `WsAskHandlers` `askOpen` 取末尾 200 条（`:368` 两处） | ask 专属 | 合入后随面板退役一起删 |
| `AgentProcessing` 重试前发 `StreamReset` | 通用，所有会话受益（含 temp） | 保留 |
| `WebSocketRoutes` interrupted 落半截正文（`flushPartialAndClear`） | 通用，所有会话受益 | 保留 |
| `askDock.js` 消费 `streamReset` 清前端残文缓冲 | 挂在旧 Ask 面板；新方案没有该面板 | 随旧面板退役删除；主聊天如有对应清缓冲需求单列 |

### Q10 每条设计决定旁注口径/裁定

| 决定 | 口径/裁定 |
| --- | --- |
| D1 点 Ask 打开/进入该文档的绑定临时会话（标准 §1–§3） | 口径第 1 条 |
| D2 用主聊天界面，问答窗口退役 | 口径第 2 条 |
| D3 桌面并排；窄窗浮层收起不遮输入 | 口径第 3a 条 |
| D4 会话头文件名 + 选区，点击回文档（标准 §4） | 口径第 3b 条 |
| D5 按文档聚合历史，不散落在会话列表（标准 §5） | 口径第 3c 条 |
| D6 手机一进一出各一步（标准 §8） | 口径第 3d 条 |
| D7 上下文 ≤8000 整篇 / >8000 标题结构 + 选区附近，其余按需读 | 裁定 1 |
| D8 工具走 temp 面，模型/思考走 temp 槽 | 口径第 1 条、第 2 条 |
| D9 引用复用锚点点击回原文 | 口径第 3b 条 |
| D10 退役分三步：先改道、再上 diff edit/隐藏、后删码 | 口径第 2 条、裁定 2 |
| D11 旧数据只在盘上保留、界面不列 | 裁定 3 |
| D12 在飞分支整支合入，Ask 专属两修随退役删、通用两修保留，caller 登记 | 裁定 4 |
| D13 文档修改只走 diff edit，Canvas 文档内联 diff 审阅逐块接受/拒绝，仅绑定文档 temp 可用 | 裁定 2 |
| D14 绑定文档的普通 Edit/Write 关闭（防绕过） | 把关补充（作者原话未逐字说） |
| D15 diff edit 先于第三期删码上线；按作者折入裁定与入口改道同批上线，无只读空窗 | 裁定 2 + 折入裁定（作者 2026-12-15） |

## 3. diff edit 工具规格（裁定 2 + 把关补充）

> 定位：替代旧 `ask_edit` / `ask_write` 与旧差异面板的**通用**文档编辑工具；只对绑定该文档的临时会话开放。审阅界面挂在 Canvas 文档页内联，不在聊天栏里另开面板。

### 3.1 工具规格

| 项 | 规格 |
| --- | --- |
| 名称/注册 | 通用 `diff_edit`（不再带 `ask_` 前缀，不再属于 Ask 专属工具面）；只在绑定文档的临时会话工具面中出现 |
| 输入 | 必填：目标文档（`device` + 规范化路径，必须等于会话 `boundTarget.ref`/`device`）与修改集合（每项为 `oldText` → `newText` 替换块，可带 `anchor` 定位块/行/标题）；可选：块标签 |
| 输出 | 差异块列表（块 id、文档范围、删除行、新增行）+ 审阅入口标识（reviewId）与审阅链接/命令；**工具调用本身不直接改盘**，先进入待审阅态 |
| 写入时机 | 用户在接受/拒绝界面逐块决定后：接受的块合并写回文档并记录审计；拒绝的块丢弃；全部处理完后审阅态关闭 |
| 审阅界面 | Canvas 文档页内联渲染：文档原文位置覆盖显示删除/新增行（对标准 diff 配色），每个差异块带「接受」「拒绝」按钮；支持全部接受/全部拒绝；待审阅区间只读锁定，文档若被外部修改则 rebase 或提示重新生成 |
| 权限 | 仅 `sessionKind=="temp"` 且 `boundTarget.type=="doc"` 且对象与该文档匹配的会话可用；主会话、普通 temp 会话、其他文档的绑定会话都**不提供**该工具，调用亦拒绝 |
| 防绕过（把关补充） | 绑定文档的修改**只走** diff edit：对绑定文档，普通 `Edit` 与 `Write` 在该临时会话中关闭（工具面不注入/执行时按 `boundTarget.ref` 拒绝写）。作者原话未逐字说，此条为 caller 把关意见 |
| 审计与失败 | 每次接受/拒绝按审阅记录落盘（沿用 `AskEditReviews` 的落盘与状态广播思路）；写入失败回滚该块并保留审阅态 |

### 3.2 旧资产怎么处理：可复用 vs 重写

| 旧资产 | 处置 | 可复用 | 重写/新建 |
| --- | --- | --- | --- |
| `AskEditReviews.scala`（560 行） | 迁移为通用审阅记录模块（移出 `core/ask`） | 审阅记录落盘、基线 rebase/冲突检查、审阅状态广播、过期清理 | 权限判据从 ask 绑定表改为 `boundTarget`；审阅对象从 ask 会话改为「文档 + 临时会话」；帧/事件名去 `ask` 前缀；终态与文档写回衔接 |
| `AskEditTools.scala`（287 行） | 重做为通用 `diff_edit` 工具 | `ask_edit`/`ask_write` 的 Edit/Write 参数校验与差异生成思路、路径权限检查 | 工具名与注册通用化；只注入绑定文档临时会话；普通 Edit/Write 对绑定文档关闭的判定；输出改为差异块 + 审阅入口（不直接写盘） |
| `askEditReview.js`（722 行） | 重构为 Canvas 文档内联 diff 审阅组件 | 差异行渲染、逐块接受/拒绝的交互状态机、审阅帧收发 | 挂载点从 ask 面板改为 Canvas 文档页内联；按文档/审阅块而非 ask 会话渲染；全部接受/拒绝与锁定/滚动联动；节点样式改文档页样式 |
| `AskPathBoundary.scala`（137 行） | 复用逻辑后随 `core/ask` 退役迁出 | 路径规范化与边界判定 | 移到文档绑定权限判据（与 `boundTarget.ref` 等值校验） |
| `WsAskHandlers.scala` `askEdit*` 帧（约 600 行内） | 第三期与旧面板一起删 | 审阅事件的 JSON 形态可作参考 | 新 diff review 事件走通用会话通道，不带 `ask` 前缀 |

### 3.3 上线方式（作者折入裁定：同批上线，无只读空窗）

- **折入裁定（2026-12-15）**：原「第一期改道 → 第二期 2a diff edit」的分批排期与第一期只读空窗提示**作废**；改为**绑定契约、diff edit、Ask 入口改道同批上线**，中间不留只能读不能改的空窗；旧改文档能力保留到切换那一刻。
- **防绕过仍然成立**：绑定文档临时会话中普通 `Edit`/`Write` 对绑定文档关闭（工具面不注入 + 执行时按 `boundTarget.ref` 拒绝），修改绑定文档只走同批上线的 `diff_edit` 工具 + Canvas 内联审阅。
- **落地名（实施值）**：工具名 `diff_edit`（`core/docedit/DiffEditTool.scala`，注册于 `tools/registry.scala`）；审阅模块 `core/docedit/DocEditReviews.scala`；权限守卫 `core/docedit/BoundDocGuard.scala`；WS 帧 `diffEditPending` / `diffEditState` / `diffEditResolved` / `diffEditAccept` / `diffEditReject` / `diffEditDismiss`；前端内联审阅 `web/js/diffEditReview.js`；入口开关 `features.askBoundTemp`（默认 ON）。
- **旧资产**：`AskEditReviews.scala` / `AskEditTools.scala` / `askEditReview.js` 本批不删，留第三期（迁移/重做已完成，旧实现未删）。

## 4. 退役清单（文件与大致行数）

### 4.1 前端

| 文件 | 行数 | 处置 |
| --- | --- | --- |
| `src/main/resources/web/js/askDock.js` | 2752 | ask 面板部分（约 1900 行）退役；记事本 `.note-fab`/`.note-dock`（约 600–800 行）拆出保留 |
| `src/main/resources/web/js/askTurnState.js` | 479 | 退役（仅 askDock 用） |
| `src/main/resources/web/js/askSid.js` | 44 | 退役（仅 askDock 用） |
| `src/main/resources/web/js/askEditReview.js` | 722 | **不整体退役**：重构为 Canvas 文档内联 diff 审阅组件（复用差异行渲染与接受/拒绝交互，重写挂载点与权限语境，见 3.2）；旧文件在第三期删码时删 |
| `src/main/resources/web/css/ask.css` | 1390 | 其中 canvas ask dock 专属段退役；note 与 selection-dock 段保留 |
| `src/main/resources/web/js/canvasSelectionAsk.js` | 681 | 保留，改接绑定临时会话 |
| `src/main/resources/web/js/askDialog.js` | 1268 | 保留（主会话选区 Ask 仍用） |
| `src/main/resources/web/js/askPanel.js` | 108 | 保留（主会话选区 Ask） |
| `src/main/resources/web/js/askFab.js` | 115 | 保留（选区入口复用） |
| `src/main/resources/web/js/selectionAsk.js` | 1515 | 保留（主会话选区 Ask） |
| `src/main/resources/web/js/ws.js:749-757` | — | 去掉 `ask-` 会话帧的专属拦截面（随 ask 帧退役） |
| 新增（第二期 2a） | — | Canvas 文档内联 diff 审阅组件（如 `diffReview.js` / 文档查看器内挂载）与新测试 |

### 4.2 后端

| 文件 | 行数 | 处置 |
| --- | --- | --- |
| `src/main/scala/nebflow/gateway/WsAskHandlers.scala` | 862 | askOpen/askQuestion/askReply/askEdit* 等约 600 行退役；`askNote*` 保留 |
| `src/main/scala/nebflow/core/ask/AskSessions.scala` | 785 | 绑定/会话 id/冷却部分退役；可问面白名单 `:144-177`、工作目录解析 `:88-124`、工具面常量抽取后退役 |
| `src/main/scala/nebflow/core/ask/AskGatewayServices.scala` | 369 | 退役 |
| `src/main/scala/nebflow/core/ask/AskContextAssembler.scala` | 364 | 退役（上下文改为标准 §6 文档类规则：≤8000 整篇 / >8000 结构 + 选区附近） |
| `src/main/scala/nebflow/core/ask/AskEditReviews.scala` | 560 | **不整体退役**：迁移为通用 diff 审阅记录模块（移出 `core/ask`，见 3.2）；旧文件第三期删码时删 |
| `src/main/scala/nebflow/core/tools/AskEditTools.scala` | 287 | **不整体退役**：重做为通用 `diff_edit` 工具（见 3.2） |
| `src/main/scala/nebflow/core/ask/AskBashGuard.scala` | 446 | 退役 |
| `src/main/scala/nebflow/core/ask/AskPathBoundary.scala` | 137 | 复用逻辑后迁移到 diff edit 权限判据，旧文件随 `core/ask` 退役 |
| `src/main/scala/nebflow/core/ask/AskWriteAudit.scala` | 124 | 退役 |
| `src/main/scala/nebflow/core/ask/AskGitVizPrompt.scala` | 19 | 退役评估（gitviz ask 产品面零入口） |
| `src/main/scala/nebflow/core/ask/AskNotes.scala` | 238 | 保留（记事本） |
| `src/main/scala/nebflow/core/ask/AskService.scala` | 37 | 保留（主会话选区内联 `/ask`） |
| 新增（第二期 2a） | — | 通用 `diff_edit` 工具与审阅网关/事件（如 `core/docedit/`），及绑定文档权限与普通 Edit/Write 关闭判定 |

### 4.3 门禁与测试

| 类别 | 内容 | 处置 |
| --- | --- | --- |
| 专门门禁 | `scripts/check-ask-status.mjs`、`scripts/check-ask-write-scope.mjs`、`scripts/check-ask-time-divider.mjs`、`scripts/check-ask-todo-lifecycle.mjs`（`check-askpanel-facade.mjs` 视选区 Ask 去留） | 随对应代码退役，同步 `scripts/run-checks.mjs` |
| 前端测试 | `tests/ask-*.spec.mjs`、`tests/canvas-ask-*.spec.mjs`、`tests/askpanel-facade.test.mjs`、`tests/ask-workline.spec.mjs` 等共 51 个（其中面板专属退役，选区/记事本保留；差异审阅测试迁移改写成文档内联审阅测试） | 分文件判定 |
| 后端 spec | `src/test/scala/nebflow/core/ask/` 下 13 个 + 网关 ask 相关 spec（`AskEdit*` 相关用例迁移为 diff edit 权限、防绕过与审阅用例） | 随代码退役或迁移；新增绑定临时会话文档绑定 spec |

## 5. 分期路线

![分期路线：先用起来，再上 diff edit 与好找，最后瘦身](./figs/phases.svg)

| 期 | 交付 | 用户看到 |
| --- | --- | --- |
| 同批上线（已实现；折入裁定：绑定契约 + 入口改道 + 2a + 2b） | 点 Ask 开/进绑定临时会话（标准 §1–§4）；文档绑定与命名；并排/窄窗/手机进出；会话头（文件名 + 选区 + 上下文模式，点击回文档）；按文档历史；引用点击回原文；上下文 ≤8000 整篇 / >8000 标题结构 + 选区附近；通用 diff edit 工具 + Canvas 文档内联 diff 审阅（逐块/全部接受拒绝、外部修改提示）；仅绑定文档 temp 可用；绑定文档普通 Edit/Write 关闭；入口开关默认 ON 可回旧面板；旧历史只留盘上界面不列 | 不再出现问答窗口，聊天栏与文档并排；改文档有 Cursor 式内联 diff 审阅；历史跟着文档走；手机上一步进、一步回 |
| 第三期 · 瘦身（未开始） | 删除旧 ask 面板、旧 ask 专属历史加载/样式/发送停止钮、旧 ask 后端与门禁及迁移完成后的旧 AskEdit 实现；记事本独立 | 功能不变，只剩一套聊天界面 |

同批内容已实现并验收；第三期删码前先完成人工回归与只读保留检查。

## 6. 在飞分支衔接摘要（裁定 4）

分支 `fix/ask-history-slow-truncated-20261215` @ `be38bbc20`（基线 `6c0927904`）的 8 文件 +173/−24 **整支合入**；Ask 专属两修（组装冷却、`askOpen` 取末尾 200 条）随旧 Ask 面板退役一起删；通用两修（重试前 `StreamReset`、interrupted 落盘半截正文）保留，所有会话受益（含 temp）。合入由 caller 登记，本方不动该分支。完整拆分见 Q9。

## 7. 假设与待核实

- 数据统计取自 `D:\stand-data` 只读实测（2026-12-15），未写入。
- 手机「返回文档」一步回到原 canvas 页与标签：已核实并实现（`goToBoundDocument` 派发 `workspace-open-item` + `nf:canvas-open-intent`，手机 nav 从 chat 回到 canvas，见 Playwright 手机例）。
- 窄窗浮层进入问答时自动收起：已实现（`boundDocAsk.js` `collapseNarrowOverlay` → `canvas.closeCanvas`），Playwright 800px 窄窗例验证面板收起且输入框不被遮挡。
- 绑定元数据字段与文档类参数按标准 §2/§6 固定（`boundTarget`、`shortDocMaxChars=8000`、`selectionWindowChars`）；实施时只按 `SessionMeta` 末尾追加规则编码。
- diff edit 工具名/审阅帧名/挂载文件名按实施值落定：见第 9 节「实现落地对照」（`diff_edit`、`diffEditPending/State/Resolved/Accept/Reject/Dismiss`、`diffEditReview.js`、`features.askBoundTemp`）。
- 本批已按折入裁定实现第一期 + 2a（含 2b 历史/手机），`tasks.md` 已勾选并附证据；第三期删码未开始。

## 8. 作者裁定（5 条，已闭环）与把关补充

| # | 问题 | 作者裁定（2026-12-15 18:51） | 落点 |
| --- | --- | --- | --- |
| 1 | 上下文给法 | 短文档（≤8000 字）整篇，长文档给标题结构与选区附近，其余按需读 | Q3、标准 §6、`CATS-REQ-003` |
| 2 | diff edit 与内联差异审阅 | 保留，做成专门的 diff edit 工具；编辑完 Canvas 文档可见 diff 审阅（对标 Cursor）；只对文档 temp 开放 | 第 3 节、Q4、Q7、`CATS-REQ-008` |
| 3 | 旧 Ask 历史界面 | 只在盘上保留，界面不列 | Q8、`CATS-SCN-015` |
| 4 | 在飞分支 | 整支合入，随面板退役一起删（caller 登记） | Q9、第 6 节 |
| 5 | 方案通过后第一期排期 | 通过，折入裁定后开工第一期 | `tasks.md` 第一期、第 5 节 |

**把关补充（作者原话未逐字说，与作者原话无冲突）**：
1. 绑定文档的修改只走 diff edit，普通 Edit 与 Write 对该文档关闭；
2. diff edit 工具必须先于旧面板下线（第三期删码）落地（建议期位：第二期首位 2a）；
3. ~~第一期改道到 diff edit 上线前，绑定文档问答只读并在界面/回复给出明确提示~~ — **作者折入裁定作废**：绑定契约、diff edit、入口改道同批上线，不设只读空窗。


## 9. 实现落地对照（本批实际代码，2026-12-15）

| 主题 | 实际落点 |
| --- | --- |
| 绑定对象与参数 | `src/main/scala/nebflow/shared/BoundTarget.scala`（`BoundTarget`、`displaySessionName` =「问 · 文件名」、`shortDocMaxChars` 默认 8000 上限 8000、`selectionWindowChars` 默认 1000 上限 2000、`normalizeDocRef`） |
| 会话元数据/接口 | `SessionMeta.scala`（末尾 `boundTarget: Option[BoundTarget]`，无绑定时不写键）、`SessionStore.scala`（`createSession` 透传 + `updateSessionBoundTarget`）、`SessionService.scala`、`SessionRoutes.scala`（POST `/api/sessions` 解析 `boundTarget`，缺省名用 `displaySessionName`）、`SessionAutoTitleLeg.scala`（有绑定不自动改标题） |
| 上下文分发 | `src/main/scala/nebflow/core/docedit/BoundDocContext.scala`（`planInjection`：≤8000 首问整篇 `<document-content>`；>8000 标题大纲 + 选区附近片段，不出现全文；已注入后同锚不重复；锚变只附选区新快照；PDF 走 `PdfPage` 提示）、`AgentSessionExecution.scala`（`boundCtxResult` 注入 + `updateSessionBoundTarget` + `boundTargetUpdated` 广播；`buildToolList/buildAllowedToolSet/buildToolPlan` 接收 `boundTarget`） |
| 工具面与防绕过 | `AgentSessionExecution.scala` `buildAllowedToolSet` temp 分支：绑定 doc 时 `(tempTools - "Edit" - "Write") + "diff_edit"`（PDF 加 `PdfPage`）；`core/docedit/BoundDocGuard.scala`（`authorizeDiffEdit`、`ordinaryWriteDenied`、错误码 `DIFF_EDIT_FORBIDDEN/NO_BINDING/DEVICE_MISMATCH/PATH_MISMATCH`、`BOUND_DOC_WRITE_CLOSED`）；`EditTool.scala`/`WriteTool.scala` 守卫；`tools/registry.scala` 注册 `"diff_edit"`；`tools/types.scala` `ToolContext.boundTarget` |
| diff edit 工具与审阅记录 | `core/docedit/DiffEditTool.scala`（名 `diff_edit`，input `{path, device, edits:[{oldText,newText,label,anchor}]}`，调用只 propose 不写盘，WS 推 `diffEditPending`，回复 `OK:PENDING diff_edit review ... NOT changed yet`）、`core/docedit/DocEditReviews.scala`（propose/accept/reject/dismiss/reviewFor/resetForTest；接受合并原子写盘；外部修改 `staleCheck` 拒绝并提示 regenerate；`MaxFileChars=512K`）、`core/docedit/DocEditAudit.scala`（`<dataRoot>/docedit/audit.jsonl`，`injectTargetForTest`）、`core/docedit/DocPathBoundary.scala` |
| diff edit WS 帧 | `gateway/WsDiffEditHandlers.scala`（`diffEditState`/`diffEditAccept`/`diffEditReject`/`diffEditDismiss`；未授权会话 state 返回 `null`、动作返回 error `DIFF_EDIT_FORBIDDEN`）；`WsDispatch.scala` 注册；前端 `ws.js` GLOBAL_MSG_TYPES 加 `diffEditPending/State/Resolved`、`boundTargetUpdated`、`boundDocHistory` |
| 内联审阅前端 | `web/js/diffEditReview.js`（消费 `diffEditPending`/`diffEditState`/`diffEditResolved`；在 `canvas.findFileTabPane(path)` 文档页内插入 `#nf-de-review-<sid>`；删除/新增行、逐块接受拒绝、全部接受拒绝、`.nf-de-error` 错误条、部分接受与终态后 `refreshFileTabByPath(path,{force:true})` 刷新文档）；`web/css/boundDoc.css`；`canvas.js` 导出 `findFileTabPane` |
| 会话头 chip 与历史 | `web/js/boundSessionChrome.js`（桌面挂 `#header .header-center`、移动挂 `#chat .g2-chat-head` 且 `pointer-events:auto`；chip 显示文档名 + 选区/行页 + 上下文模式「整篇上下文/结构+选区/PDF 按页/选区更新」；点击走 `goToBoundDocument`；下拉与 `.bound-doc-history-pop` 支持按文档历史）；`boundDocAsk.js`（`formatAnchorRange`/`formatContextMode`/`getDocHistory`/`openBoundDocAsk`/`goToBoundDocument`/`captureSelectionAnchor`） |
| 按文档历史后端 | `core/docedit/BoundSessionHistory.scala`（temp+doc+ref+device 匹配，local/空等价，Windows 小写；首问摘要/轮次倒序，limit 30）；`gateway/WsBoundTempHandlers.scala`（`boundAnchorUpdate` 更新 `boundTarget.anchor` 并广播 `boundTargetUpdated`；`boundDocHistory` 返回 `{type,ref,device,sessions}`）；`WsDispatch.scala` 注册 |
| Ask 入口改道与开关 | `web/js/askDock.js`（fab click 在开关 ON 且当前文件 askable 时 `openBoundDocAsk`；contextmenu 与移动长按 550ms 触发 `nf:bound-doc-history` 次级历史入口；记事本 `.note-fab` 不变）；`featureFlags.js` `askBoundTempEnabled()`（`window.__NF_ASK_BOUND_TEMP__` 优先；`state.parsedConfig.features.askBoundTemp !== false` 默认 ON）；`index.html` 引入 `boundDoc.css`；`main.js` 引入 `boundSessionChrome.js` / `diffEditReview.js` |
| 布局与引用 | `boundDocAsk.js` `collapseNarrowOverlay`（窄窗 `body.canvas-overlay` 收起浮层）；`goToBoundDocument` 派发 `workspace-open-item` 带 anchor + 手机 `nf:canvas-open-intent`；`viewers/markdown.js` `applyJumpAnchor` 支持 `selection`/`range`（text 或 lineStart）定位与 `nf-jump-flash` 高亮 |
| 新增测试 | Scala：`src/test/scala/nebflow/core/docedit/{DocEditToolSpec,BoundDocContextSpec,BoundSessionHistorySpec}.scala`、`src/test/scala/nebflow/shared/SessionMetaBoundTargetSpec.scala`、`src/test/scala/nebflow/agent/BoundTempToolFaceSpec.scala`（共 34 例）；前端：`tests/bound-doc-ask-diff-edit.spec.mjs`（7 例，桌面/窄窗/手机/开关/历史/diff 审阅） |
| 实拍证据 | `D:/stand/stand/.stand/tmp/canvas-ask-bound-temp-diff-edit-20261215/evidence/*.png`（桌面亮/暗、手机亮/暗、绑定会话头、短/长上下文、diff pending/接受/拒绝/外部修改、手机进出、开关关闭旧面板、历史下拉） |
