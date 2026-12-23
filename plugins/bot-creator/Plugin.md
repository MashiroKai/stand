# bot-creator — 包根使用指导（Plugin.md）

> 本文件是包根使用指导件；逐条作业指令见 `skills/bot-creator/SKILL.md`（注入面权威，不一致以它为准并回改本文）。

## 速览

bot-creator 是**在对话里建 Bot** 的引导插件（交互卡版 2.0.0，2026-12-23；前身 = Bot 宠物形象系统 B5 批
2026-12-15 的纯问答技能包）。任何会话（用户会话、temp 会话，或把它绑给一个 Bot 当「Bot Creator」向导）
加载本包后：agent 听需求、起草（名字/一句话介绍/soul/头像方式/形象描述），调 MCP 交互卡工具
`mcp__bot-creator__create_bot_card` 弹「创建 Bot」确认卡——用户**在卡上就地改**每个字段（改动有新旧对比），
点「确认创建」即经引擎正式 REST 建成并回读，点「取消」就改稿重发。绑定候选（可绑插件/归属项目）由
`mcp__bot-creator__list_binding_options` 现拉。

它不持有写权限旁路：所有写动作都打在引擎正式 REST 路由上（`POST /api/bots`、
`PUT /api/bots/:id`、`PUT /api/bots/:id/soul`、`PUT /api/bots/:id/avatar`），空口凭据是本机
`<数据根>/auth.json` 的既有令牌。**直写 `bots.json` / `Soul.md` 一律禁止** —— 引擎对这两个面有
mtime 缓存与稀疏键纪律（`BotStore` 的 Encoder 只写 `Some` 字段），直写会与缓存漂移。

## 安装与启用

- **不在 seed 分发内**（与 `imagegen` 同档，手工安装）：把本目录拷入实例数据根 `plugins/bot-creator/` 即在位
  （「在位即信任」，未封禁即可用）。
- 会话侧加载 = 挂载/分配（面板或 `stand plugin mount bot-creator`），或建 Bot 时在「Bot 型插件」里绑定它
  （本包 `type: bot`，绑定后其 `org.nebflow/bot` 人设注入该 Bot）。**安装不等于注入**：已开着的会话
  不会因为装了包就多出技能，要新会话（或重新分配）才读到。
- 前提：引擎在跑（脚本按 `--port` > `$STAND_GATEWAY_PORT` > 实例配置 > 6138 解析端口），
  本机有 **Python 3.8+** 且 `python` 在 PATH 上（卡服务器经 mcp.json 的 `command: python` 拉起；
  解释器序 `python3` → `py -3` → `python` 的探测只用于脚本侧）。两件事都由 SKILL 第 0 步的
  `preflight` 一并查出来。

## 组件面

- `skills/bot-creator/SKILL.md`：第 0 步环境自检 + 卡驱动六步引导 + 无卡降级路径，注入面权威。
- `mcp.json`：stdio MCP 服务器（`stand.mcp.card/v1`）——`scripts/bot_creator_card_server.py`，
  两个工具：`list_binding_options`（拉绑定候选）、`create_bot_card`（弹确认卡；**确认即建成**——
  服务器在 `mcp/card_action` 里直接走 REST 建 Bot 并回读，取消/超时不建）。纯 stdlib，零第三方依赖。
- `scripts/bot_api.py`：纯 stdlib 的 REST 客户端（`preflight` / `plugins` / `projects` / `list` /
  `create` / `update` / `soul` / `avatar` / `get`）。零第三方依赖，零凭据持有（读实例自己的
  `auth.json`）。卡服务器复用它的客户端与端口/数据根解析——单一 REST 实现。`preflight` 退出码
  与 B4 `pet-creator` 同一套：0 就绪 / 2 缺项 / 4 连不上引擎或没令牌。
- 头像：只做 **200KB 上限 + PNG/JPEG/WebP 格式**校验并给可读报错；**不做缩放/裁剪**（网页控制台那条
  路是在浏览器里 canvas 裁剪重编码，脚本侧不另造图像库）。

## 边界

- 给已有 Bot 配宠物形象（动态头像）→ `pet-creator`（本包卡片选了「AI 生成动态头像」时，按 SKILL
  第五步把目标 Bot 与形象描述交给它的链条；本包不碰 `pet` 字段，`bot_api.py` 也没有写 `pet` 的入口）。
- **Bot 会话里**（本包绑给 Bot 时）：卡 + 建成 + 复述完整可用；「AI 图片头像 / 动态头像」两步要
  在本机跑生图与脚本（Bash），Bot 会话没有 Bash——SKILL 会如实指路到有 Bash 的会话或资料卡上传。
- Bot 的模型 / 安全档 / 社交渠道 → 设置页与资料卡，本包不做。
- 插件名与项目名**只能来自清单**：引擎只接受 `type: bot` 且未封禁的插件
  （`BotRoutes.validateBotPlugins`），手输名字只会换来 `Unknown or invalid bot plugin`。

## 停用

面板「更多 → 封禁该插件」/ `POST /api/plugins/bot-creator/revoke`；或从数据根 `plugins/` 下移除本目录。

## 维护约定

- SKILL.md 里出现的每条 `bot_api.py` 子命令都必须在脚本 `VERBS` 里存在——`tests/test_bot_api.py`
  有一条机械校验盯着这件事（文档漂移即红）；卡服务器同样有单测（卡载荷形状、确认腿 REST 契约、
  JSON-RPC 循环、mcp.json 指向）。
- 引擎路由/字段改名时，同步改 `scripts/bot_api.py`、`scripts/bot_creator_card_server.py` 与
  SKILL.md 的对照表，再跑单测：`"<解释器的绝对路径>" plugins/bot-creator/tests/test_bot_api.py`
  —— 解释器用 SKILL 第 0 步选中的那个（Windows 上没有 `python3` 命令就换 `py -3` / `python`）。
- 卡协议变更以 `contracts/mcp-card/v1/`（规范 + 插件作者指南）为权威。
