# bot-creator — 包根使用指导（Plugin.md）

> 本文件是包根使用指导件；逐条作业指令见 `skills/bot-creator/SKILL.md`（注入面权威，不一致以它为准并回改本文）。

## 速览

bot-creator 是**建 Bot** 的技能包（Bot 宠物形象系统 B5 批，2026-12-15）：任何会话（尤其是用户随手开的
temp 会话）加载本包后，读 `skills/bot-creator/SKILL.md` 就能自己把「问用户 → 写 soul → 介绍 → 头像 →
绑插件/项目 → 建 → 回读 → 指路」走完，**不需要任何专门的会话提示词**。

它不持有写权限旁路：所有写动作都打在引擎正式 REST 路由上（`POST /api/bots`、
`PUT /api/bots/:id`、`PUT /api/bots/:id/soul`、`PUT /api/bots/:id/avatar`），空口凭据是本机
`<数据根>/auth.json` 的既有令牌。**直写 `bots.json` / `Soul.md` 一律禁止** —— 引擎对这两个面有
mtime 缓存与稀疏键纪律（`BotStore` 的 Encoder 只写 `Some` 字段），直写会与缓存漂移。

## 安装与启用

- **不在 seed 分发内**（与 `imagegen` 同档，手工安装）：把本目录拷入实例数据根 `plugins/bot-creator/` 即在位。
- 会话侧加载 = 挂载/分配（面板或 `stand plugin mount bot-creator`）。**安装不等于注入**：已开着的会话
  不会因为装了包就多出技能，要新会话（或重新分配）才读到。
- 前提：引擎在跑（脚本按 `--port` > `$STAND_GATEWAY_PORT` > 实例配置 > 6138 解析端口），
  本机有 **Python 3.8+**（解释器序 `python3` → `py -3` → `python`，只找第一个通过的；只用标准库，
  不需要 Pillow）。两件事都由 SKILL 第 0 步的 `preflight` 一并查出来。

## 组件面

- `skills/bot-creator/SKILL.md`：第 0 步环境自检 + 六步引导流程，注入面权威。
- `scripts/bot_api.py`：纯 stdlib 的 REST 客户端（`preflight` / `plugins` / `projects` / `list` /
  `create` / `update` / `soul` / `avatar` / `get`）。零第三方依赖，零凭据持有（读实例自己的
  `auth.json`）。`preflight` 退出码与 B4 `pet-creator` 同一套：0 就绪 / 2 缺项 / 4 连不上引擎或没令牌。
- 头像：只做 **200KB 上限 + PNG/JPEG/WebP 格式**校验并给可读报错；**不做缩放/裁剪**（网页控制台那条
  路是在浏览器里 canvas 裁剪重编码，脚本侧不另造图像库——后续批次有切帧工具可共用）。

## 边界

- 给已有 Bot 配宠物形象 → `pet-creator`（本包只在 SKILL 末尾指路，不碰 `pet` 字段）。
- Bot 的模型 / 安全档 / 社交渠道 → 设置页与资料卡，本包不做。
- 插件名与项目名**只能来自脚本列出的清单**：引擎只接受 `type: bot` 且未封禁的插件
  （`BotRoutes.validateBotPlugins`），手输名字只会换来 `Unknown or invalid bot plugin`。

## 停用

面板「更多 → 封禁该插件」/ `POST /api/plugins/bot-creator/revoke`；或从数据根 `plugins/` 下移除本目录。

## 维护约定

- SKILL.md 里出现的每条 `bot_api.py` 子命令都必须在脚本 `VERBS` 里存在——`tests/test_bot_api.py`
  有一条机械校验盯着这件事（文档漂移即红）。
- 引擎路由/字段改名时，同步改 `scripts/bot_api.py` 与 SKILL.md 的对照表，再跑单测：
  `"<解释器的绝对路径>" plugins/bot-creator/tests/test_bot_api.py` —— 解释器用 SKILL 第 0 步
  选中的那个（Windows 上没有 `python3` 命令就换 `py -3` / `python`；选法与判据见 SKILL 0a 段）。
