# 设计：Canvas 文档问答改为临时会话

## 0. 结论先行

文档上的 Ask 按钮改为直接打开该文档的临时会话，问答界面、消息渲染、流式、卡片、工具调用全部复用主聊天。旧 Ask 问答窗口分三期退役；旧历史只读保留。

| 承诺 | 方案怎么保住 | 口径 |
| --- | --- | --- |
| 文档还在旁边 | 桌面沿用文档与聊天栏并排；点 Ask 只切聊天栏，不动画布 | 口径第 3a 条 |
| 看得出在问哪份文档 | 会话头显示文件名与选中范围，点一下回到文档对应位置 | 口径第 3b 条 |
| 按文档找回历史 | 从文档 Ask 入口/会话头文档 chip 打开该文档的问答历史；不进主会话列表 | 口径第 3c 条 |
| 手机一进一出各一步 | 点 Ask 一步进聊天页；会话头「返回文档」一步回原文档 | 口径第 3d 条 |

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
- 单次问答 token 量级：现 Ask 最坏 38600 字符 ≈ 30k tokens，加人设/输出规则/项目身份/PDF 补章与 18 个工具 schema；新方案常态 1–3k tokens（路径 + 选区窗口），更大内容由模型按需 Read/Grep。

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

## 2. 十个问题逐条回答

### Q1 临时会话身份

- 身份：`sessionKind:"temp"` 的普通临时会话；`SessionMeta` 末尾追加文档绑定（追加在末，保持位置构造兼容，`SessionMeta.scala:63-70`），记录规范化路径、设备、文档名、选区/锚点快照、项目。绑定键与字段名实施时定，语义固定。
- 命名：「问 · 文件名」。它不在 `DefaultTempNames`（`SessionAutoTitleLeg.scala:34`），自动标题不会覆盖；仍可手动重命名。
- 复用：点 Ask → 该文档有未删除的问答会话就进入，没有就新建；一次点击一步到位。要另起一段用会话头「新开问答」。【口径第 1 条】
- 活多久：跟随普通临时会话；关画布、切卡、切文档都不结束；手动删除才结束（不自动过期，见开放问题 4）。【口径第 1 条】【口径第 2 条】
- 关画布算不算结束：不算。【口径第 1 条】

### Q2 历史归档

- 聚合：按文档规范化路径聚合该文档的所有问答临时会话，按最近活动倒序；条目显示时间、首问摘要、轮次数。
- 入口：文档 Ask 按钮的次级动作，以及会话头的文档 chip（下拉）；点条目进入对应会话。【口径第 3c 条】
- 主会话列表：文档问答临时会话默认不出现（主会话列表数据源 `messages.js:1343-1406` 过滤掉带文档绑定的 temp 会话），只能从文档入口进入，符合「不散落在会话列表」。【口径第 3c 条】
- 过期清理：不自动清理（推荐，见开放问题 4）。删除会话后从历史消失。
- 旧 Ask 历史：只读保留，不列入新历史（见 Q8）。

### Q3 上下文怎么带

- 首次：首条用户消息带 `<doc_ask>` 围栏：文档路径（设备 + 绝对路径）、文件名、选区/锚点、选区窗口正文（选区前后各约 1000 字，上限 2000 字），并说明「需要更多用 Read/Grep」。不整篇注入。【口径第 1 条】
- 后续：同一会话内不重复带全文；选区变化时下一条消息附新的 `<selection>` 片段，并更新会话元数据的选区快照。
- 切换文档：进入另一份文档自己的临时会话，上下文不混。
- 大文档成本：常态 1–3k tokens（现 Ask 最坏 38.6k 字符 ≈ 30k tokens）；按需 Read/Grep 取更多。

### Q4 工具与模型

- 工具：走临时会话工具面（`AskSessions.scala:64-65`）：Read/Glob/Grep/Bash/Write/Edit、WebSearch/WebFetch/AskUserQuestion/Pop、ChatHistorySearch/SocialRead/SendMessage/Card（图片生成开启时加 GenerateImage）；PDF 文档额外允许 `PdfPage`（仅 PDF，沿用可问面白名单 `:144-177`）。不提供 `ask_edit` / `ask_write`（推荐退役，见开放问题 2）。【口径第 1 条】
- 模型与思考：temp 模型槽与 temp 思考槽（`ModelRoles.scala:63-68`、`:109`；`SchemePolicy.tempThinking` `:157`）；未配置 temp 槽时回落链与 bot-default 同链，成本档位不高于今天。【口径第 1 条】
- 与现 Ask 对比：

| 维度 | 现 Ask | 新临时会话 |
| --- | --- | --- |
| 上下文 | 三路预注入，最坏 38600 字符 | 路径 + 选区窗口，按需 Read/Grep |
| 工具 | Kernel 基础 + Ask 专属 + AskUserQuestion 被剔除 | temp 完整工具面（含 AskUserQuestion/Pop/WebSearch/WebFetch）+ PDF 时 PdfPage |
| 模型/思考 | bot-default 槽 | temp 槽（回落同链） |
| 专属编辑 | ask_edit/ask_write 内联差异审阅 | 普通 Edit/Write（推荐） |
| 记忆/图谱预注入 | 有（10 分钟冷却重组装） | 无，由工具按需检索 |

### Q5 布局

- 桌面宽窗：沿用文档与聊天栏并排（`split.css:1202`）；点 Ask 只把聊天栏切到临时会话，文档留在画布。会话头显示文件名与选中范围（行/页/字数），点一下回到文档对应位置并高亮。【口径第 3a 条】【口径第 3b 条】
- 窄窗/浮层：文档为浮层时（`split.css:1218-1254`），进入问答先收起浮层，保证输入框不被遮挡；点会话头文档 chip 再次展开或回到原位置。【口径第 3a 条】
- 手机：canvas 是底 dock 独立整页（`mobile/navController.js:22-41`）；点 Ask 一步进入临时会话聊天页（`openSessionInMainWindow` 内部切聊天，`botMode.js:3293-3319`）；会话头「返回文档」一步回原 canvas 页与原标签。【口径第 3d 条】

### Q6 引用定位

- 复用统一引用与锚点体系：回答里的引用由主聊天渲染层转成可点 chip（`linkLayer.js:124-260`；链接过滤 `utils.js:145-215`），点击走 `reference.js:570-605` 的 `jumpRef` → `workspace-open-item` 带锚点 → `canvas.js:3654-3678` 消费 → `markdown.js:150-220` 或 PDF 翻页或行范围定位。【口径第 3b 条】
- 模型被要求用现有内部链接/chip 约定引用位置；找不到锚点时沿用现有提示（已打开来源文档，但未找到指定锚点）。

### Q7 退役清单：怎么下线、分几步、每步用户看到什么

| 步骤 | 动作 | 用户看到 |
| --- | --- | --- |
| 第 1 步（第一期） | 入口改道：Ask 按钮打开临时会话；旧问答面板不再被入口触发（代码暂留） | 点 Ask 出现聊天栏临时会话，不再弹独立问答窗口 |
| 第 2 步（第二期） | 隐藏旧历史入口与专属外观；记事本拆出保留；手机端走新路径 | 界面只有一套聊天样式；手机一步进、一步回；文档历史可找回 |
| 第 3 步（第三期） | 删除代码与专门门禁（明细见第 3 节） | 功能路径完全不变，只是不再有两套界面 |

- 保留：记事本 note（`askNote*` 帧，`WsAskHandlers.scala:783`；`askDock.js` 的 `.note-fab`/`.note-dock` 拆出独立模块）；主会话选区 Ask（`selectionAsk.js`、`askDialog.js`、`askPanel.js`、`askFab.js`、`AskService.scala` 内联 `/ask`）不在退役范围。
- 【口径第 2 条】

### Q8 存量迁移

- 事实：296 条绑定、203 份会话 json、181 份 `.ui.json`、252 个 ask 子目录，全部独立于主会话索引。
- 推荐：文件只读保留、不导入新会话、界面不列旧问答；不碰 `D:\stand-data`。理由：导入要重写 203 份转录，且要为旧形态长期保留第二套回放渲染，与「只留一套」相反；文件保留可查、可回滚。
- 备选：若要在界面查旧问答，第二期可加「旧问答（只读）」分组（需保留旧回放只读面），代价是退役不彻底。
- 【口径第 2 条】

### Q9 与在飞批次衔接

- 分支 `fix/ask-history-slow-truncated-20261215` @ `be38bbc20`，基线 `6c0927904`，8 文件 +173/−24；工作树 `.stand/worktrees/ask-history-slow-truncated-20261215`。已令其只收尾交回、不加范围。

| 改动 | 归属 | 建议 |
| --- | --- | --- |
| `AskGatewayServices` 组装冷却修复（`:102-165`） | ask 专属；Ask 退役后是死代码 | 不合 / 丢弃 |
| `WsAskHandlers` `askOpen` 取末尾 200 条（`:368` 两处） | ask 专属 | 不合 / 丢弃 |
| `AgentProcessing` 重试前发 `StreamReset` | 通用，所有会话受益（含 temp） | 摘出独立小批合入 |
| `WebSocketRoutes` interrupted 落半截正文（`flushPartialAndClear`） | 通用，所有会话受益 | 摘出独立小批合入 |
| `askDock.js` 消费 `streamReset` 清前端残文缓冲 | 挂在 Ask 面板；新方案没有该面板 | 主聊天对应清缓冲单列，不随 ask 面板走 |

- 去留建议：按本方案第一期启动退役 → 不合整支，只摘通用两修；若退役延期且分支全绿 → 可整支合入止损。【口径第 4 条】

### Q10 每条设计决定旁注口径

| 决定 | 口径 |
| --- | --- |
| D1 点 Ask 打开/进入该文档的临时会话 | 口径第 1 条 |
| D2 用主聊天界面，问答窗口退役 | 口径第 2 条 |
| D3 桌面并排；窄窗浮层收起不遮输入 | 口径第 3a 条 |
| D4 会话头文件名 + 选区，点击回文档 | 口径第 3b 条 |
| D5 按文档聚合历史，不散落在会话列表 | 口径第 3c 条 |
| D6 手机一进一出各一步 | 口径第 3d 条 |
| D7 路径 + 选区窗口 + 按需 Read，不整篇注入 | 口径第 1 条 |
| D8 工具走 temp 面，模型/思考走 temp 槽 | 口径第 1 条、第 2 条 |
| D9 引用复用锚点点击回原文 | 口径第 3b 条 |
| D10 退役分三步：先改道、再隐藏、后删码 | 口径第 2 条 |
| D11 旧数据只读保留、不导入界面 | 口径第 2 条 |
| D12 在飞分支只摘通用两修 | 口径第 4 条 |

## 3. 退役清单（文件与大致行数）

### 3.1 前端

| 文件 | 行数 | 处置 |
| --- | --- | --- |
| `src/main/resources/web/js/askDock.js` | 2752 | ask 面板部分（约 1900 行）退役；记事本 `.note-fab`/`.note-dock`（约 600–800 行）拆出保留 |
| `src/main/resources/web/js/askTurnState.js` | 479 | 退役（仅 askDock 用） |
| `src/main/resources/web/js/askSid.js` | 44 | 退役（仅 askDock 用） |
| `src/main/resources/web/js/askEditReview.js` | 722 | 若 `ask_edit`/`ask_write` 退役则退役（推荐） |
| `src/main/resources/web/css/ask.css` | 1390 | 其中 canvas ask dock 专属段退役；note 与 selection-dock 段保留 |
| `src/main/resources/web/js/canvasSelectionAsk.js` | 681 | 保留，改接临时会话 |
| `src/main/resources/web/js/askDialog.js` | 1268 | 保留（主会话选区 Ask 仍用） |
| `src/main/resources/web/js/askPanel.js` | 108 | 保留（主会话选区 Ask） |
| `src/main/resources/web/js/askFab.js` | 115 | 保留（选区入口复用） |
| `src/main/resources/web/js/selectionAsk.js` | 1515 | 保留（主会话选区 Ask） |
| `src/main/resources/web/js/ws.js:749-757` | — | 去掉 `ask-` 会话帧的专属拦截面（随 ask 帧退役） |

### 3.2 后端

| 文件 | 行数 | 处置 |
| --- | --- | --- |
| `src/main/scala/nebflow/gateway/WsAskHandlers.scala` | 862 | askOpen/askQuestion/askReply/askEdit* 等约 600 行退役；`askNote*` 保留 |
| `src/main/scala/nebflow/core/ask/AskSessions.scala` | 785 | 绑定/会话 id/冷却部分退役；可问面白名单 `:144-177`、工作目录解析 `:88-124`、工具面常量抽取后退役 |
| `src/main/scala/nebflow/core/ask/AskGatewayServices.scala` | 369 | 退役 |
| `src/main/scala/nebflow/core/ask/AskContextAssembler.scala` | 364 | 退役（上下文改为路径 + 选区窗口） |
| `src/main/scala/nebflow/core/ask/AskEditReviews.scala` | 560 | 若 `ask_edit`/`ask_write` 退役则退役 |
| `src/main/scala/nebflow/core/tools/AskEditTools.scala` | 287 | 同上 |
| `src/main/scala/nebflow/core/ask/AskBashGuard.scala` | 446 | 退役 |
| `src/main/scala/nebflow/core/ask/AskPathBoundary.scala` | 137 | 退役 |
| `src/main/scala/nebflow/core/ask/AskWriteAudit.scala` | 124 | 退役 |
| `src/main/scala/nebflow/core/ask/AskGitVizPrompt.scala` | 19 | 退役评估（gitviz ask 产品面零入口） |
| `src/main/scala/nebflow/core/ask/AskNotes.scala` | 238 | 保留（记事本） |
| `src/main/scala/nebflow/core/ask/AskService.scala` | 37 | 保留（主会话选区内联 `/ask`） |

### 3.3 门禁与测试

| 类别 | 内容 | 处置 |
| --- | --- | --- |
| 专门门禁 | `scripts/check-ask-status.mjs`、`scripts/check-ask-write-scope.mjs`、`scripts/check-ask-time-divider.mjs`、`scripts/check-ask-todo-lifecycle.mjs`（`check-askpanel-facade.mjs` 视选区 Ask 去留） | 随对应代码退役，同步 `scripts/run-checks.mjs` |
| 前端测试 | `tests/ask-*.spec.mjs`、`tests/canvas-ask-*.spec.mjs`、`tests/askpanel-facade.test.mjs`、`tests/ask-workline.spec.mjs` 等共 51 个（其中面板专属退役，选区/记事本保留） | 分文件判定 |
| 后端 spec | `src/test/scala/nebflow/core/ask/` 下 13 个 + 网关 ask 相关 spec | 随代码退役；新增临时会话文档绑定 spec |

## 4. 分期路线

![分期路线：先用起来，再好找，最后瘦身](./figs/phases.svg)

| 期 | 交付 | 用户看到 |
| --- | --- | --- |
| 第一期 · 能用 | 点 Ask 开/进临时会话；会话元数据文档绑定；并排布局；会话头（文件名 + 选区，点击回文档）；引用点击回原文 | 不再出现问答窗口，聊天栏与文档并排，问答像普通聊天 |
| 第二期 · 好找 | 按文档聚合历史入口；手机一进一出；旧历史只读入口（若开放问题 3 选择列出） | 历史跟着文档走；手机上一步进、一步回 |
| 第三期 · 瘦身 | 删除 ask 面板、ask 专属历史加载/样式/发送停止钮、ask 专属后端与门禁；记事本独立 | 功能不变，只剩一套聊天界面 |

每期独立可交付、可回退；第三期删码前先完成人工回归与只读保留检查。

## 5. 在飞分支衔接摘要

分支 `fix/ask-history-slow-truncated-20261215` @ `be38bbc20`（基线 `6c0927904`）的 8 文件 +173/−24 拆成两类：ask 专属两修（组装冷却、`askOpen` 取末尾 200 条）随 Ask 退役成为死代码，不合；通用两修（重试前 `StreamReset`、interrupted 落盘半截正文）对所有会话有益，摘出为独立小批合入。若 Ask 退役延期且分支全绿，可整支合入止损。完整拆分见 Q9。【口径第 4 条】

## 6. 假设与待核实

- 数据统计取自 `D:\stand-data` 只读实测（2026-12-15），未写入。
- 手机「返回文档」一步回到原 canvas 页与标签，需要现有手机返回栈保留 canvas 页状态；实施前核实。
- 窄窗浮层进入问答时自动收起，需核对 `canvas.js` 布局模式（`:1145-1245`）与 `split.css:1218-1254` 的现有状态机。
- 文档绑定的元数据键名、选区锚点字段名在实施时按 `SessionMeta` 末尾追加规则确定。
- 本 change 只出设计：`tasks.md` 全部未勾选；`trace.json` 全部用人工复核记录（实现尚未开始）。

## 7. 需要作者裁的开放问题（每条带推荐）

| # | 问题 | 选项 | 推荐与理由 |
| --- | --- | --- | --- |
| 1 | 上下文给法 | A 路径 + 选区窗口 + 按需 Read；B 沿用整篇注入（32000 字符）；C 路径 + 选区窗口 + 自动检索片段 | **推荐 A**：常态 1–3k tokens（B 最坏约 30k tokens），大文档不截断；C 多一层索引与注入维护 |
| 2 | 是否保留 `ask_edit` / `ask_write` 与内联差异审阅 | A 退役；B 保留 | **推荐 A**：编辑走普通 Edit/Write；退役可少维护 `AskEditReviews.scala` 560 行、`AskEditTools.scala` 287 行、`askEditReview.js` 722 行；B 需把审阅界面迁进主聊天 |
| 3 | 旧 Ask 历史是否在界面可查 | A 文件只读保留、界面不列；B 文档历史里增加「旧问答（只读）」分组 | **推荐 A**：只留一套界面；B 要长期保留旧回放只读面，退役不彻底 |
| 4 | 文档问答临时会话是否自动过期 | A 不自动过期、手动删除；B 30 天无活动自动清理 | **推荐 A**：普通临时会话现无 TTL，文档问答需要可回访；B 引入新的清理任务与误删风险 |
| 5 | 在飞分支 `fix/ask-history-slow-truncated-20261215` 去留 | A 只摘通用两修为独立小批合入、放弃 ask 专属两修；B 整支合入止损 | **推荐 A**：Ask 退役后 ask 专属两修是死代码；仅当 Ask 退役延期且分支全绿时选 B |
