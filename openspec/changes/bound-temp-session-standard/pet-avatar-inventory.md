# 宠物形象设计（Bot 宠物形象系统）：现状盘点与统一改造清单

> 只读盘点（2026-12-15）：只从本地 git refs 读提交与文件，未 checkout、未改任何在飞分支、未改宠物相关代码或文档。
> 对照标准：`design-language/references/frontend/bound-temp-session-spec.md`。
> 任务背景：总跟踪 #4868；B1（#4874）在合并队列，B3（#4879）至 B7 在飞或在队列。

![宠物形象设计：在飞批次与标准改动的文件重叠](./figs/pet-overlap.svg)

## 1. 本地可观察到的在飞批次

| 批 | 分支 / tip | 提交 | 内容 | 状态（按本地 refs） |
|---|---|---|---|---|
| B1 形象契约（#4874） | `delegate/delegate-nebflow-ce18b382` @ `dca6d8446` | `746091a72` + `859b048bc` | 后端契约：`BotPetConfig` / 精灵表路由 / temp 会话带 `botId` | 合并队列 |
| B3 气泡渲染（#4879） | `delegate/delegate-nebflow-6d25d569` @ `92d3c977a` | `52c13bfa8` | 语音气泡形象面：`petAssets.js` / `petOrb.js` / `micOrb.js` / `input.css` | 在飞 |
| B4 pet-creator 插件 | `delegate/delegate-nebflow-403d971b` @ `864d7bae5` | `80020b19e` … `864d7bae5` | `plugins/pet-creator`（SKILL + `pet_sheet.py` + `pet_apply.py`） | 在飞 |
| B5 bot-creator 插件 | `delegate/delegate-nebflow-0626094c` @ `9ebc3f917` | `30767cbab` … `9ebc3f917` | `plugins/bot-creator`（建 Bot；末尾指路 pet-creator） | 在飞 |
| B2 / B6 / B7 | 本地 refs 未见 pet 提交 | — | 按任务口径在飞或在队列；具体改动面不可观察，按未知风险处理 | 未知 |

## 2. 现状六问（入口 / 建会话 / 界面 / 上下文 / 落回 / 历史）

### 2.1 入口在哪

- 本地已提交链路里**没有专门的「设计宠物形象」按钮或页面**（B1/B3/B4/B5 均未新增入口 UI）。
- 现行路径：用户开一个 **temp 会话**，加载 `pet-creator` 插件技能，会话读 `plugins/pet-creator/skills/pet-creator/SKILL.md` 自己走 0–5 步（`SKILL.md:3` description、`:105` 工具面提示；`Plugin.md` 速览）。
- B1 在 API 层给了「temp 会话带目标 Bot」的能力：`POST /api/sessions` 新增可选 `botId`（`SessionRoutes.scala:245-272`），`promoteToBotSession(..., sessionKind = Some("temp"))` 保留 `kind=temp` 并写 `botId`（`SessionStore.scala:2024-2038`）；Bot 不存在回 400、不留无归属会话。
- 前端现有 `createTempSession`（`botMode.js:3368-3491`）只 POST `{name:'新对话', sessionKind:'temp'}`（`:3408`），未带 `botId` 或 `boundTarget`；B2/B6/B7 是否加入口、如何带 Bot 在本地 refs 不可见。

### 2.2 会话怎么建

- 现状：走普通临时会话创建（虚线气泡入口 `botMode.js:3596-3606` → `createTempSession`），或由未来入口走 B1 的 `botId` 路径。
- 没有绑定元数据：无 `boundTarget`，无「设计 · <Bot 名>」命名；名字停在默认「新对话」（自动标题会介入改名，`SessionAutoTitleLeg.scala:34` 默认名集合）。

### 2.3 有没有专属问答界面

- **没有自建问答界面**（与标准 §1 一致）：交互全部在主聊天里：`AskUserQuestion` 问三件事（`SKILL.md:110-132`）、`GenerateImage` 生图、`Bash` 跑脚本、`Read` 看产物图（`:277`）、`Pop` 预览 `preview.html`（`:287`）。
- `pet_sheet.py` 生成的自包含 `preview.html`（`render_preview`，`pet_sheet.py:936`）是**产物预览件**，不是第二套问答界面，保留。
- B3 的 `petOrb.js`（`initPetOrb:361`、`build:255`、`refresh:318`）、`petAssets.js`（`PET_STATE_KEYS:22`、`fetchBotPet:129`、`petSheetUrl:170`、`resolvePetAction:204`）、`micOrb.js`（`petOn` `:1150/:1397/:1439`）、`main.js`（`initPetOrb` `:154/:4003`）、`input.css`（`.pet-sprite` `:1145/:1161`）是**渲染面**（头像/语音气泡播精灵），与设计入口无关。

### 2.4 上下文怎么带

- 技能正文经插件挂载尾上下文进入会话（`AgentSessionExecution.scala:1372` `SessionPluginMounts.tailContextFor`，`agentLoad` 时），不是 skillCatalog（temp 不注 skillCatalog，`ContextRefresher.scala:576`）。
- 生图工具 `GenerateImage` 只在生图开启时的 temp 工具面存在（`AskSessions.scala:68-69`），SKILL 让会话先检查工具面（`SKILL.md:105`）。
- 目标 Bot：靠会话首条消息或 `AskUserQuestion` 现场问（铁律 2，`SKILL.md:19`；选项来自 `pet_apply.py list`，`:110-132`）。虽可用 B1 的 `botId`，但未见消费。
- 工作目录固定在 `$HOME/.stand/tmp/pet-creator/<BOT_ID>`（`SKILL.md:225`）；产物不进入对象会话元数据。

### 2.5 产物怎么落回 Bot

- 生成：`pet_sheet.py build`（`:627`）产出 `sheet.png` / `pet.json` / `manifest.json` / `preview.html`，七道量化闸不过即非零退出。
- 写回：`pet_apply.py apply`（`:359-420`）只走 REST：
  1. `PUT /api/bots/<id>/pet/sheet.png`（JSON `{dataUrl}`，PNG，解码后 ≤4MB）
  2. `PUT /api/bots/<id>`（`{pet:{kind,frameSize,baseline,cols,rows,actions[],stateMap}}`）
  3. 回读 `GET /api/bots/<id>` 与 `GET /api/bots/<id>/pet/sheet.png?v=<updatedAt>` 自证。
- 清除：`pet_apply.py clear`（`:423`）→ `PUT /api/bots/<id>` `{pet:null}`。
- 引擎侧（B1，`dca6d8446`）：`BotPetConfig`/`BotPetAction`（`BotStore.scala:89-234`）、`BotRecord.pet` 末位可选（`:275`、解码 `:344`）、`botPetDir` `<dataRoot>/bots/<botId>/pet/`（`:378`）、`readBotPetFile`（`:381`）、`writeBotPetSheet`（`:393`）；路由 `GET /api/bots/:id/pet/<file>`、`PUT /api/bots/:id/pet/sheet.png`（`BotRoutes.scala` 约 `:620-690`）；`pet` 缺省省键、`null` 清空、写腿校验 400。

### 2.6 历史怎么存

- 会话转录：普通 temp 会话文件 `sessions/<uuid>.json` + `.ui.json`（无对象绑定）。
- 产物：`$HOME/.stand/tmp/pet-creator/<BOT_ID>/` 下 `job.json` / `out/`（`SKILL.md:225-296`）。
- Bot 配置：`bots.json` 的 `pet` 字段；资源 `<dataRoot>/bots/<botId>/pet/sheet.png`。
- **无按 Bot 聚合历史**、无对象历史入口；且因 `sessionKind=temp`，该会话仍会按 `messages.js:1343-1406` 的 `getBotAndTempSessions` 混入主会话列表（与标准 §5 相反）。

## 3. 逐条对照标准：改什么、不改什么

| 标准条款 | 现状 | 结论 | 文件级落点 | 与在飞批重叠 |
|---|---|---|---|---|
| §1 适用判据 / 入口 | 对象明确、对话式制作、产物落回 Bot，符合判据；无自建问答界面（已符合） | **入口改**：补一个正式入口，点它打开/进入「绑定该 Bot 的临时会话」；不再要求在会话里现场问目标 Bot | 入口文件取决于 B2/B6/B7（可能在 Bot 资料页/形象区或 `botMode.js`）；`botMode.js:3368-3491` | 风险：B2/B6/B7 未可见 |
| §2 绑定 | 只有 API 可选 `botId`；无 `boundTarget`、无 `device/name/anchor/params` | **改**：写入 `SessionMeta.boundTarget`（`type:"bot"`, `ref:botId`, `device:null`, `name:Bot 名`, `anchor:{field:"pet"}`, `params:{botTask:"pet-design"}`）；`POST /api/sessions` 接 `boundTarget`，保留 B1 `botId` 兼容（映射为 `type:"bot"`） | `SessionMeta.scala`、`SessionRoutes.scala:245-272`、`SessionStore.scala:2024`、`botMode.js` `createTempSession` | **直接重叠 B1**（SessionRoutes / SessionStore） |
| §3 命名 | 默认「新对话」，会被自动标题改名 | **改**：入口创建时命名「设计 · <Bot 名>」；不在 `DefaultTempNames`，自动标题不覆盖 | `botMode.js` 入口/createTempSession；`SessionAutoTitleLeg.scala:34` 无需改 | 风险：B2/B6/B7 |
| §4 会话头 | 只有通用会话名（`#session-name`），无对象 chip | **改**：会话头显示 Bot 名 + 形象区范围；点击回 Bot 资料/形象区 | `botMode.js` `syncMainSessionChrome`、`mobile/chatChrome.js`、Bot 资料页（`profileFace.js`/`profileCardKit.js`） | 风险：B2/B6/B7 |
| §5 历史 | 不按 Bot 聚合；temp 会话会混入主会话列表 | **改**：主会话列表过滤绑定 temp 会话（`messages.js:1343-1406`）；Bot 资料/形象区与会话头 chip 提供按 Bot 历史 | `messages.js`、Bot 资料页、`botMode.js`/`mobile/chatChrome.js` | 风险：B2/B6/B7；messages.js 无已观察重叠 |
| §6 上下文（bot 类） | 仅 SKILL 文本 + 现场问 Bot；无绑定上下文规则 | **改**：首问带 Bot id、名称与当前 pet 摘要（有/无、更新时间）；SKILL 优先读绑定目标，未绑定才 `AskUserQuestion` | `plugins/pet-creator/skills/pet-creator/SKILL.md:19/:110-132`；引擎绑定上下文注入点 | **直接重叠 B4**（SKILL.md） |
| §6 末条 diff edit | 宠物形象设计不改文档，产物走 Bot REST | **不改** | — | 无 |
| §7 生命周期 | 普通 temp 会话，无自动过期、手动删 | **不改**（已符合） | — | 无 |
| §8 手机 | 手机可进 temp 聊天（`focusMobileChatDock`），但无对象 chip 可一步回 Bot | **改**：绑定后会话头对象 chip 返回到 Bot 资料/形象区一步 | `mobile/chatChrome.js`、`botMode.js`、Bot 资料页 | 风险：B2/B6/B7 |

## 4. 文件级改造清单汇总

### 要改

| 文件 | 改什么 | 重叠风险 |
|---|---|---|
| `src/main/scala/nebflow/shared/SessionMeta.scala` | 末尾追加 `boundTarget` 字段（编码/解码/构造），旧文件无键可读 | 无已观察 pet 提交；注意与 B1 落地后的尾部字段顺序对齐 |
| `src/main/scala/nebflow/gateway/SessionRoutes.scala` | `POST /api/sessions` 收 `boundTarget`；保留 B1 `botId` 兼容并映射 | **B1 已改 `:245-272`** |
| `src/main/scala/nebflow/core/SessionStore.scala` | 创建/提升时保存 `boundTarget`（temp 保持 temp） | **B1 已改 `:2024` `promoteToBotSession`** |
| `src/main/resources/web/js/botMode.js` | `createTempSession` 支持 `boundTarget` 与「设计 · Bot 名」；会话头联动；入口跳转 | 风险：B2/B6/B7（预计入口/资料面在动） |
| `src/main/resources/web/js/messages.js` | 主会话列表过滤绑定 temp 会话（`getBotAndTempSessions` `:1343-1406`） | 无已观察；仍需防 B2 列表改动 |
| `src/main/resources/web/js/mobile/chatChrome.js` + Bot 资料页（`profileFace.js` / `profileCardKit.js`） | 会话头对象 chip 与「按 Bot 历史」入口、手机一步返回 | 风险：B2/B6/B7（B2 头像面可能改资料页） |
| `plugins/pet-creator/skills/pet-creator/SKILL.md` | 目标 Bot 优先从 `boundTarget` 读；未绑定才 `AskUserQuestion`；命名/历史提示 | **B4 在飞 `:19/:110-132`** |
| 新增测试（独立新文件） | 绑定 schema 编解码、temp+Bot 带绑定创建、列表过滤、宠物入口与历史 e2e | 无（新文件） |

### 不改（保留现状）

| 文件 / 面 | 理由 |
|---|---|
| `src/main/scala/nebflow/core/BotStore.scala`、`src/main/scala/nebflow/gateway/BotRoutes.scala` | B1 pet 契约（配置、校验、资源路由、写回）原样保留 |
| `plugins/pet-creator/scripts/pet_apply.py`、`pet_sheet.py`、`tests/*` | 写回链路与量化闸原样；标准不改变产物落回接口 |
| `plugins/pet-creator/Plugin.md`、`plugin.json` | 入口文案如需改另批（B4 在飞，不动） |
| `src/main/resources/web/js/petAssets.js`、`petOrb.js`、`micOrb.js`、`input.css`、`main.js` | B3 渲染面原样，与标准无冲突 |
| `plugins/bot-creator/**` | B5 只在 SKILL 末尾指路 pet-creator，边界不变 |
| `tests/pet-orb-b3.spec.mjs`、`BotPetConfigSpec.scala`、pet-creator 测试 | 既有验收不动，新增测试放新文件 |

## 5. 与在飞批的文件级撞车结论

1. **直接重叠（等合入后再动，或在其上增量）**：
   - `SessionRoutes.scala` / `SessionStore.scala` / `SessionMeta.scala` ↔ **B1（`dca6d8446`，合并队列）**：B1 已改 `POST /api/sessions`、`promoteToBotSession` 与 `BotRecord`；绑定字段追加必须等 B1 落 `feat/base` 后做，按 B1 的 `botId` 兼容映射而不是重写。
   - `plugins/pet-creator/skills/pet-creator/SKILL.md` ↔ **B4（`864d7bae5`，在飞）**：SKILL 正在改动，目标 Bot 读取顺序的调整排到 B4 合入后。
2. **风险区（在飞批文件不可见）**：B2/B6/B7 未在本地 refs 提交；`botMode.js`、`messages.js`、`mobile/chatChrome.js`、Bot 资料页/头像区（`profileFace.js` / `profileCardKit.js`）在动前必须重查在飞分支与本清单。
3. **无冲突**：B3 渲染面（`petAssets.js` / `petOrb.js` / `micOrb.js` / `input.css` / `main.js`）、B1 的 `BotStore.scala` / `BotRoutes.scala`、pet-creator 的 Python 脚本与测试、B5 的 bot-creator 插件。

## 6. 建议落地顺序（只给建议，不在本次执行）

| 步骤 | 时机 | 内容 |
|---|---|---|
| P0 | B1 合入 `feat/base` 后 | 引擎绑定契约：`SessionMeta.boundTarget` 追加 + `POST /api/sessions` 接绑定（兼容 `botId`）+ 单元测试 |
| P1 | B2/B6/B7 落地或确认后 | 宠物形象设计正式入口、命名「设计 · Bot 名」、会话头对象 chip、主列表过滤、按 Bot 历史入口、手机一步返回 |
| P2 | B4 合入后 | `pet-creator` SKILL 优先读 `boundTarget`，未绑定才问目标 Bot；入口文案对齐 |
| 不做 | — | 不改 B3/B5 与任何渲染、写回契约 |

> 未知项：B2/B6/B7 的入口与头像面落点以本地 refs 不可见为准，落地前需按新 tip 重盘一次。
