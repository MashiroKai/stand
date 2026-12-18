# email — 包根使用指导（Plugin.md）

> 本文件是包根使用指导件；逐条作业指令见 `skills/mail-usage/SKILL.md`（注入面权威，不一致以它为准并回改本文）。

## 速览

email 是**邮件 Bot 插件首版（E0–E3）**：一个 `type: "bot"` 插件包，内含 stdio MCP 服务端
`email_mcp_server.py`（纯 Python 标准库，≥3.10，手写 JSON-RPC 2.0 / MCP 2025-06-18 子集）。
它给 Bot 会话（0 级、有聊天面）提供五件工具：

- **读信三件（非交互，不出卡）**：`list_emails`、`search_emails`、`read_email`；
- **发信一件（交互性，必出确认卡）**：`send_email`——先返回 `stand.mcp.card/v1` 的
  `structured_confirm` 卡，作者点「确认发送」后才连接 SMTP，取消或超时一律不发送，失败不自动重试；
- **来信提醒检测工具**：`check_new_emails`（非交互，入参 `since_uid` 首次为空或 0，返回
  `{uids, max_uid, uidvalidity}`；将来由宿主按清单 `events` 声明预置的事件触发型自动任务调用，
  插件不存水位、不定时）。

首版**单账户**、**通用 IMAP / SMTP**、**只用 TLS**（证书校验不关）；**无后台定时器、无轮询、不跑 IDLE**——
只有 Bot 会话调工具时才连接邮箱。

## 安装与启用

- **不在 seed 分发内**（手工安装）：把本目录拷入实例数据根 `plugins/email/` 或在位信任后
  `stand plugin add <插件包目录>`；本包是 `type: "bot"`，在 Bot 设置里绑到 `BotRecord.plugins`
  即生效（`PUT /api/bots/:id`），无需重启。
- **安装不等于注入**：已开着的会话要等下一轮装配才拿到 `mcp__email__*` 工具。
- 凭据（作者经 secrets store 写入，`stand secrets list` 只见元数据）：
  - `email-address` → 环境变量 `EMAIL_ADDRESS`（发信收信的邮箱地址）；
  - `email-auth-code` → 环境变量 `EMAIL_AUTH_CODE`（授权码 / 应用专用密码）。
  `mcp.json` 里只写 `${secret:email-address}` / `${secret:email-auth-code}` 指针；缺任一个时引擎在
  `acquire` 阶段 fail-closed 报 `PLUGIN_MCP_START_FAILED`，服务端自身在缺环境变量时也直接退出（exit 2）。
- 服务端按邮箱域名自动选 IMAP / SMTP 预设（QQ / foxmail / 163 / 126 / Gmail / Outlook / iCloud /
  新浪 / 搜狐 / yeah / 阿里 / 中科大邮箱）。预设匹配规则：**先按完整域匹配**（`ustc.edu.cn` 与
  `mail.ustc.edu.cn` 两条都已登记）；未命中时**逐层去掉 `mail.` / `stu.` / `student.` / `email.` /
  `webmail.` 前缀后按基域再匹配一次**（例：`…@mail.ustc.edu.cn` → `ustc.edu.cn`，
  `…@stu.ustc.edu.cn` → `ustc.edu.cn`）。
- 中科大邮箱预设（2026-12-18 实测，MX 主机同时提供 IMAP 与 SMTP）：IMAP `smtp.ustc.edu.cn:993`
  隐式 TLS、SMTP `smtp.ustc.edu.cn:465` 隐式 TLS；**不是** `imap.ustc.edu.cn`。
- **未知域的可操作出路（显式覆盖项）**：插件配置（`mcp.json` 的 `env`，默认空串＝未覆盖）里可填
  服务器参数——`EMAIL_IMAP_HOST` / `EMAIL_IMAP_PORT` / `EMAIL_IMAP_IMPLICIT_TLS`（`true`/`false`，
  缺省按端口：993 隐式 TLS、143 STARTTLS）/ `EMAIL_SMTP_HOST` / `EMAIL_SMTP_PORT` /
  `EMAIL_SMTP_IMPLICIT_TLS`（缺省按端口：465 隐式 TLS、587 STARTTLS）。**有覆盖就用覆盖**（覆盖优先于预设）；
  覆盖项只放服务器参数，**不放邮箱地址与授权码**（凭据只走 `EMAIL_ADDRESS` / `EMAIL_AUTH_CODE` 的
  secrets 指针）。既无预设又无覆盖时，连接类工具不出原始异常，统一回一句可操作文本：
  「该邮箱域没有预设，请在插件配置里填 IMAP / SMTP 服务器」。
- 覆盖项在插件进程启动（`acquire`）时与 `${secret:…}` 指针一并读取并定死；改覆盖项或换授权码后需重绑 Bot
  或重启引擎 / 会话重新 `acquire`（同「密钥轮换」口径）。
- 解释器：`mcp.json` 统一写 `command: "python3"`、`args: ["${PLUGIN_ROOT}/email_mcp_server.py"]`
  （`PluginMcpManager` 只展开 args / env / cwd，不展开 command）。若某台机器只有 `python` 命令，
  把 `mcp.json` 的 `command` 改为本机可用的解释器名（或把 `python3` 加进 `PATH`）——只改这一行。
- 授权码轮换：环境变量在 `acquire` 时注入一次；换值后需重绑 Bot 或重启引擎 / 会话重新 `acquire`。

## 工具面

| 工具 | 交互性 | 入参 | 返回 | 出卡 |
|---|---|---|---|---|
| `list_emails` | 非交互 | `folder`（默认 INBOX）、`limit`（默认 20，上限 50）、`unread_only`、`before`（uid 游标分页） | 每封一行：`uid`、发件人、主题、时间、未读标记、有无附件、大小；带 `cached` / `next_before` | 否 |
| `search_emails` | 非交互 | `query`（主题 / 发件人 / 正文关键词）、`limit`（默认 20，上限 50）、`max_chars` | 同列表摘要行，另标 `mode=server` 或 `mode=local`；本地回落标 `scanned` 与截断说明 | 否 |
| `read_email` | 非交互 | `uid`、`max_chars`（正文截断上限，默认 4000） | 头部（发件 / 收件 / 抄送 / 主题 / 时间）加正文纯文本；附件只列文件名与大小 | 否 |
| `send_email` | **交互性** | `to`（≤20 项）、`cc`（≤20 项）、`subject`（≤200 字）、`body`（≤16384 字）、`attachments`（可选，`${PLUGIN_DATA}/attachments` 内相对路径） | 确认后回 `messageId`；取消 / 超时回「未发送」 | **必出** |
| `check_new_emails` | 非交互 | `since_uid`（首次为空或 0） | JSON：`{uids, max_uid, uidvalidity}`（只回这三项，不取头部与正文） | 否 |

取信与搜索口径：

- 每次读信工具调用即时连 IMAP；`list_emails` 与 `search_emails` 带进程内 60 秒结果缓存，命中回
  `cached: true`（调用侧刷新判断，不是后台定时器）。
- `search_emails` 优先服务端 `UID SEARCH CHARSET UTF-8`（SUBJECT / FROM / BODY）；服务器回 `NO` / `BAD`
  或不接受中文关键词时回落本地过滤最近最多 200 封、单次总耗时上限 20 秒，到限即截断并写明说明。
- `read_email` 只取正文纯文本部件；附件按 BODYSTRUCTURE 列文件名与大小，不下载附件数据。

## 发信确认卡

- 协议版本 `stand.mcp.card/v1`，状态 `pending_user_action`，类型 `structured_confirm`，
  `cardId` 形如 `email-<8 位十六进制>`，`revision` 1，`timeoutSec` 默认 600（`EMAIL_CARD_TIMEOUT_SEC` 可注入）。
- 卡字段五件逐项可见：`to`（`email_list`，必填，≤20 项）、`cc`（`email_list`，可选，≤20 项）、
  `subject`（`text`，必填，≤200 字）、`body`（`textarea`，必填，≤16384 字）、`attachments`
  （`text`，可选，每行一项 `相对路径 (字节数 bytes)`）。
- 出卡前校验：缺必填字段、地址无效、超 20 项、超长、附件越界 / 不存在 / 单附件 >5 MB / 合计 >10 MB
  一律直接返回错误，不出卡、不连 SMTP。
- 三种决定：**confirm** 按引擎回传的权威 `finalValues`（不信任此前入参）重新校验后连 SMTP 发一次，
  成功回 `messageId`；**cancel** 回「用户已取消发送邮件」，不发信；**timeout** 回 `isError`
  「邮件确认卡片已超时过期，未发送邮件」。同一 `cardId` 重复 confirm 只提示已发过，不重发。
- 失败面：认证失败 / 收件人被拒 / 连接失败 / SMTP 异常都回固定的明确错误文本（不带授权码与完整地址），
  **不自动重试**。
- 已确认但回合中断 / 实例重启：由引擎卡库记 `failed` 与 `unknown-outcome`，插件不重发，作者到发件箱核对。

## 凭据纪律

- 服务端只从环境变量 `EMAIL_ADDRESS` / `EMAIL_AUTH_CODE` 读凭据；工具返回、错误文本、确认卡字段、
  日志都不含授权码；日志里的地址掩码为 `a***@<domain>`。
- 传输只用 TLS：IMAP 用 `IMAP4_SSL`（993，隐式 TLS）或 STARTTLS（143），SMTP 用 `SMTP_SSL`（465）
  或 STARTTLS（587），证书校验开启（`ssl.create_default_context()`），不提供关闭开关。

## 来信提醒 = 宿主按 events 声明预置的事件任务；插件不存水位、不定时

- 插件侧只做两件事：① 非交互检测工具 `check_new_emails`；② 在 `plugin.json` 的
  `extensions["org.nebflow/bot"]` 下声明 `events` 数组（`id: "mail-arrival"`、
  `detector.tool: "check_new_emails"`、`detector.args: {"since_uid": "${watermark}"}`、
  `result: {"list": "uids", "max": "max_uid", "resetKey": "uidvalidity"}`、
  `minIntervalSec: 60`、`taskTemplate`：标题「邮件来信提醒」、正文与 `quietHours: null`）。
- `check_new_emails` 口径：入参 `since_uid`（首次为空或 0；`${watermark}` 由宿主替换为当前水位），
  返回 `{uids, max_uid, uidvalidity}`——`uids` 是比水位新的 uid 列表，`max_uid` 是当前最大 uid，
  `uidvalidity` 是文件夹版本标识（变化即 uid 重新编号、水位要重置）；只回这三项，
  不取头部与正文、不缓存、不出卡。
- **将来由宿主的自动任务调用**：宿主按 `events` 声明在 Bot 绑定插件时预置一条事件触发型任务，
  到点经 MCP 调 `check_new_emails`，自己保存水位、判断首次基线与 `uidvalidity` 重置、
  有新 `uid` 才注入 Bot 会话（注入文本不带发件人 / 主题 / 正文）；失败退避与告警也在宿主侧。
- **插件不存水位、不定时**：服务端不注册任何后台定时器、不轮询、不跑 IDLE，只在被调用时连邮箱；
  `send_email` 永不参与事件检测。事件任务引擎与面板由引擎侧另一批实现，本包只提供声明与检测工具。

## 协议升级后补声明

- 今天（协议批 B3 未落地）：清单按现有字段写——`type: "bot"` 加 `extensions["org.nebflow/bot"]`
  的 `prompt` / `capabilities`；引擎只读这些。
- 新协议要的声明（`for bot` 段 + 工具级交互性标记）已预先写成草案放在包内
  `docs/protocol-declaration-draft.json`（**引擎不读取**；`for delegate` 为 `null`，本包只给 Bot 用，
  1 / 2 级拿不到任何一件工具；`send_email` 标 `interactive: true`，其余四件 `interactive: false`）。
- B3 落地后按 Spider 通知把草案里的声明迁进 `plugin.json` 的 `extensions` 声明块，并删换本段说明；
  字段形态以 B3 的清单 schema 为准。

## 停用

- 面板「更多 → 封禁该插件」/ `POST /api/plugins/email/revoke`，或从 Bot 设置里解绑本包；
  或从数据根 `plugins/` 下移除本目录。

## 维护约定

- 离线测试（不起 sbt、不需要引擎、只用标准库）：
  `python3 plugins/email/tests/run_tests.py`（本地假 IMAP / SMTP 服务端 + JSON-RPC 协议级用例）。
- 包结构校验：`python3 -B <stand-plugin-creator 的 skills/stand-plugin-creator/scripts/check_plugin.py> check plugins/email`
  （包根多出的 `email_mcp_server.py` / `tests/` / `docs/` 只会有 unknown entry 的 WARN）。
- 工具名 / 入参 / 上限改动时同步改 `email_mcp_server.py` 的 `TOOLS`、`skills/mail-usage/SKILL.md` 与
  `tests/test_email_mcp_server.py`（测试覆盖上限与出卡字段）。
