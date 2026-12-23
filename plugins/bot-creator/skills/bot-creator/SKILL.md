---
name: bot-creator
description: 在对话里建 Bot——agent 起草 Bot 资料（名字/一句话介绍/soul/头像方式/形象描述/绑定候选）后调 mcp__bot-creator__create_bot_card 弹「创建 Bot」交互卡，用户在卡上就地改每个字段再「确认创建」，确认即经引擎正式 REST 建成并回读；动态头像接 pet-creator 链条（Bot Creator 卡版 2.0.0，2026-12-23）。用户说「建个 Bot / 帮我做一个助手 / 想要一个专门干 X 的 Bot」时用；给已有 Bot 配宠物形象直接用 pet-creator，改模型/安全档走设置页。
---

# bot-creator —— 在对话里把 Bot 建出来（交互卡版）

一句话：陪用户把 Bot 建出来——听清他要什么样的 → 起草案 → 弹「创建 Bot」交互卡 →
他在卡上**就地改**名字/介绍/soul/头像方式/绑定 → 点「确认创建」即建成 → 复述回读 → 按头像方式继续。

只做「建」。给已有 Bot 配宠物形象（动态头像）是 `pet-creator` 的事；改模型/安全档是设置页的事。

## 卡片怎么运作（先读这个再动手）

- 卡是 **MCP 交互卡**（`stand.mcp.card/v1`）：你把草案作为工具参数传进
  `mcp__bot-creator__create_bot_card`，宿主在对话里渲染原生卡；用户能就地编辑每个字段
  （改过的字段会显示新旧对比），然后点「确认创建」或「取消」。
- **确认 = 建成**。用户点「确认创建」后，卡服务器直接走引擎正式 REST 建 Bot 并回读——
  工具结果文本里有「已创建 Bot：<名字>  id=<id>」加完整回读摘要。你**不要再跑 `create`**，
  那会建出第二个。
- **取消 = 什么都没建**。按用户反馈修改草案，重新发一张卡（卡 id 每次都是新的）。
- 一张卡只确认一次；确认后的改动走 `update` 定点改（第六步）。
- **等结果，别自问自答**：卡在飞时工具调用是挂起的，用户操作完结果会回来；别在那之前替用户做决定。
- **Bot 会话里的第一问**：安全档是 confirm-edits（缺省）的 Bot 第一次调卡工具会先弹一次 MCP 权限
  询问（引擎 McpToolGate 对未声明工具恒审）——让用户点一次「允许」，本会话内记住；之后直接出卡。
  不想要这层询问，建向导 Bot 时把安全档设为 auto-all。这不是故障，别引导用户去找「设置里的开关」。
- 万一你手上没有 `mcp__bot-creator__*` 工具（插件没挂 MCP、或宿主不支持卡）→ 走第 0c 步的降级路径。

## 第 0 步 · 环境自检（必须在问需求之前做完，一条命令）

**0a. 找插件根 + 选解释器 + 环境自检 —— 一条命令做完，缺什么当场停**：

插件根 = 本文件所在目录的上两级（`<插件根>/skills/bot-creator/SKILL.md`）—— 你刚才读本文件时就知道它在哪；
不确定就靠下面这段找（找不到会**明确报错**，不会给你一个错的路径）。
解释器按固定顺序试 `python3 → py -3 → python`（Windows 上常常只有 `py` 或 `python`），取第一个
「能跑 + `sys.version_info >= (3, 8)`」的（本工具只用标准库，不需要查 Pillow）。

```bash
# ① 插件根
BOT_ROOT=""
for p in "$HOME/.stand/plugins/bot-creator" "$HOME/.stand/plugins-versions/bot-creator"/*/bot-creator \
         "$STAND_HOME/plugins/bot-creator" "$PWD/plugins/bot-creator"; do
  [ -f "$p/scripts/bot_api.py" ] && BOT_ROOT="$p" && break
done
if [ -z "$BOT_ROOT" ]; then
  echo "找不到 bot-creator 插件根：以上候选人目录里都没有 scripts/bot_api.py。"
  echo "问用户这个插件装在哪（或让他先安装/启用 bot-creator 插件），然后停。"
  exit 1
fi
echo "BOT_ROOT=$BOT_ROOT"

# ② 选解释器（python3 → py -3 → python，第一个 ≥3.8 的通过）
PICK=""
for c in "python3" "py -3" "python"; do
  if $c -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >/dev/null 2>&1; then PICK="$c"; break; fi
done
if [ -z "$PICK" ]; then
  echo "这台机器上没有可用的 Python 3.8+（建 Bot 的小工具要用它，本期已知限制）。"
  echo "Windows：去 https://www.python.org/downloads/windows/ 装 Python 3.8+（安装时勾选 Add python.exe to PATH）；"
  echo "macOS / Linux：装 python3 即可。装好后再回来说一声就能继续。"
  exit 1
fi
BOT_EXE="$($PICK -c "import sys; print(sys.executable)")"
echo "当前解释器：$BOT_EXE"

# ③ 同一条命令查运行时（Python）与引擎可达性；退出 0 才继续
"$BOT_EXE" "$BOT_ROOT/scripts/bot_api.py" preflight
```

输出有两行要记下来：`BOT_ROOT=<插件根>` 与 `当前解释器：<解释器绝对路径>`（自检里还会再打一次「当前解释器：」）。
**每条工具调用都是全新 shell**：上一条里的变量、`export` 都不会带过来 —— 所以下面每条命令里的
`<BOT_ROOT>` 与 `<BOT_EXE>` 都要替换成这两串**字面路径**（照抄，带引号）—— 不要靠变量记解释器路径
（要省事可以在**同一条命令里**先 `BOT_EXE="<字面路径>"` 再 `"$BOT_EXE" …`）。

自检会给出「当前解释器：…」+ 两行读数（Python / 引擎）与一个结论：

- **退出 0**（「结论：全部就绪」）⇒ 进第 0b/0c 步。
- **退出 2**（「结论：还差 N 项」）⇒ 把结论之后的内容**原样**转给用户，然后**停在这里**：
  不许先问需求、不许先建 Bot、不许直写文件、不许自己找别的语言或库替它实现。
  用户回来说「装好了 / 弄好了」⇒ 用**同一个解释器**重跑这条命令，过了再继续。
- **退出 4** ⇒ 连不上本机引擎 / 没令牌：把那一行原因贴给用户（运行时那一行照样会打出来），然后停。
- 命令本身报 `command not found` ⇒ 连 `py` / `python` 都没有：用上面 `if [ -z "$PICK" ]`
  那段话回用户，然后停——**不要让用户自己猜为什么跑不起来**。

> 已知限制：本工具依赖本机 Python 3.8+（**只用标准库**，不用装 Pillow 之类的东西）。
> 把这类小工具搬进引擎（JVM 原生实现）记在下期待办里，**不对外承诺时间**——对用户只说
> 「这台机器上要先有 Python 3.8+」。

**0b. 其余三件事**（30 秒）

- **打哪个实例**：脚本按 `--port` > `$STAND_GATEWAY_PORT` > 实例配置 > 6138 定端口，
  按 `--home` > `$STAND_HOME` > `~/.stand` 定数据根，令牌读 `<数据根>/auth.json`。
  会话环境里这两个变量一般都有，**不必自己传**；连不上时脚本会告诉你缺什么。
- **先看一眼有没有重名**：`"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" list`。
  重名不会拦，但先问用户一句要不要换个名字，别默默建出第二个同名的。
- **步骤顺序**：下面六步是推荐顺序；把绑定候选的挑选提前也没问题，**唯一硬序**是
  「发卡 → 用户确认（即建成）」必须在一切写动作之前。

**0c. 卡工具在不在（30 秒）**

看你的工具列表里有没有 `mcp__bot-creator__create_bot_card`：

- **有** ⇒ 主路径（本 SKILL 的第一~六步）。
- **没有** ⇒ 降级路径（文末「没有卡工具时」节）：用 `AskUserQuestion` / 正文问询走同一份
  字段清单，用户确认后用 `bot_api.py create` 落地。别硬造一张「假卡」出来。

## 铁律（踩了就翻车）

1. **只走脚本 / 正式 REST，决不直写 `bots.json` / `Soul.md`**（它们在 `<数据根>/bots/bots.json`、
   `<数据根>/bots/<id>/Soul.md`、头像 `<数据根>/bots/<id>/avatar`）。引擎对这些文件有
   mtime 缓存与稀疏键纪律，直写会让它和缓存漂移——用户看到的是旧值，你还以为自己写成功了。
   卡服务器建的 Bot 走的就是正式 REST，与脚本同一纪律。
2. **确认即建成，不许二次创建**。用户在卡上点「确认创建」后，Bot 已经存在（结果文本里有 id）；
   再跑 `create` 就是建出第二个。后续改动一律 `update` 定点改。
3. **插件名只能从 `list_binding_options`（或 `plugins` 清单）里挑**，不许手输、不许自己编。
   引擎只认 `bot` 型且未封禁的插件，手输名字只会换来 `Unknown or invalid bot plugin '…'`。
4. **头像 ≤ 200KB，只收 PNG / JPEG / WebP**。超了脚本当场拦下并给可行动建议；别自己找工具压图。
5. **问完就停住**。`AskUserQuestion` 是**非阻塞**的：调用后立刻返回，用户的答案稍后作为新消息
   回到会话里——等到那条消息再往下走。卡也一样：卡在飞时等工具结果回来再继续。
   （万一你手上既没有卡工具也没有 `AskUserQuestion`——比如被当成子代理在跑——就把问题一次性
   写在正文里问用户，同样等他回一条消息再继续。）
6. **旗标写在 verb 前面**：`"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" --json get <id>` 对，
   `"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" get <id> --json` 是用法错（退出码 1）。
7. **别一次成型地硬推**。用户随时能改主意：没建时改草案重发卡；建成了就地 `update`，
   不要「重来一遍」、更不要建出第二个。
8. **命令里写的是字面路径**：每条命令都用第 0 步记下的 `<BOT_EXE>` 与 `<BOT_ROOT>` 的字面值（带引号），
   别写 `python3` 这类命令名，也别指望上一条命令的变量还在。
9. **soul 没写进去时贴补写命令，不重跑创建**。结果文本里出现「⚠ soul 没写进去」时，Bot 已经建成，
   把补写命令原样贴给用户（或自己在有 Bash 的会话里照抄运行）。

## 第一步：听需求、查重名

问清这几件事（有 `AskUserQuestion` 就一次问完，没有就写在正文里问）：

- **这个 Bot 用来做什么？** 选项示例：日常答疑助理 / 项目协作搭档 / 某个领域的行家 / 写东西的搭子。
- **叫什么名字？** 开放式。
- **说话什么调子？** 选项示例：简洁直接 / 温和耐心 / 锋利爱吐槽 / 严谨专业。
- **头像怎么办？** 默认像素头像就行 / AI 生成图片头像 / AI 生成动态头像（宠物形象）。
- **要绑哪些插件、归属哪个项目？**（可以先不答，第二步拉了候选再挑。）

问完停住，等用户答复。同时查一眼重名：

```bash
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" list
```

## 第二步：起草 + 拉候选

按用户的回答起草：

- **soul**：第一人称，写「我是谁 / 我怎么说话 / 我在意什么 / 什么事我会拒绝」，几行就够
  （200~500 字很合适）。不要模板腔，不要功能清单，不要「作为一个 AI 助手」。
- **一句话介绍**：把 soul 压成一句（≤300 字上限，40 字以内最上相；这是文风要求不是引擎硬限）。
- **形象描述**：只有头像方式选了 AI 图片 / AI 动态头像才需要——写清长相、配色、气质、
  有没有固定符号（动态头像会按它出九态精灵表）。

然后拉绑定候选（发卡前必做，插件名只能从这里挑）：

- **有卡工具** ⇒ 调 `mcp__bot-creator__list_binding_options`，返回 `{plugins:[{id,name,description}], projects:[{name,description}]}`。
- **只有 Bash**（降级路径用）⇒ `"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" --json plugins` 和
  `"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" --json projects`。
- 清单是空的 → 如实说「现在没有可绑的插件/项目」，跳过这项，不影响继续建。
- 从清单里挑**和这个 Bot 相关的**候选传给卡（插件 ≤15 个）；用户在卡上还能自己勾/去勾。

## 第三步：发卡（主交互）

调 `mcp__bot-creator__create_bot_card`，参数 = 你的草案 + 候选：

```json
{
  "name": "日报助手",
  "intro": "每天早上给你汇总待办与进展",
  "soul": "我是日报助手。我说话直接，先给结论再给细节……",
  "avatarMode": "dynamic",
  "appearance": "圆滚滚的橘猫工程师，戴安全帽，配色橙白",
  "pluginOptions": [{"id": "pet-creator", "name": "pet-creator", "description": "给已有 Bot 配九态宠物形象"}],
  "pluginsSelected": [],
  "projectOptions": [{"name": "stand", "description": "…"}],
  "projectsSelected": []
}
```

卡上用户可以：就地改名字/介绍/soul/头像方式/形象描述、勾选绑定插件与归属项目、看每处改动的新旧对比，
然后「确认创建」或「取消」。默认面只露**名字/一句话介绍/Soul 人设/头像**四件事；形象描述与
「允许使用插件/归属项目」开关收在「更多选项」折叠里，改动折叠内字段时它会自动展开。
**发完卡就停**，等工具结果。

## 第四步：结果落地与复述

工具结果文本分三种：

- **确认**：里面有「已创建 Bot：<名字>  id=<id>」+ 回读摘要 + 末尾一行 JSON
  （`{"decision":"confirm","botId":…,"changedCount":…,"values":{…}}`）。
  把回读摘要**原样复述**给用户（名字/介绍/头像/插件/项目/soul 字数），然后指路：
  > 去 Bot 页面就能看到它（侧栏的 Bot 列表里），点开是资料卡。
- **取消**：什么都没建。按用户在取消时给的反馈（或再问一句）修改草案，回第三步重发卡。
- **超时/失败**：把可读原因贴给用户；失败（卡片显示「执行失败」）时按原因修草案重发卡，
  别盲目重试。

## 第五步：头像（按卡上最终确认的 avatarMode）

- **default（默认像素头像）** → 什么都不用做，告诉用户「默认头像，之后在 Bot 资料卡里随时能换」。
- **image（AI 生成图片头像）** → 需要 `imagegen` 插件的 `GenerateImage` 工具：
  按「形象描述」生成一张方形头像图 → 存成 PNG（≤200KB，超了让 imagegen 出小图或压缩）→
  `"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" avatar <id> --file "<图片绝对路径>"`。
  没有 imagegen / 没配生图 → 如实说，这次先跳过（默认头像顶上）。
- **dynamic（AI 生成动态头像）** → 需要 `pet-creator`：
  看你手上的技能清单（或 `<数据根>/plugins/` 下）有没有 `pet-creator`——
  **有** → 按它的 SKILL 流程给这个 Bot 做九态形象：目标 Bot = 第四步拿到的 id，
  外观描述块直接用卡上确认的「形象描述」，不必再问用户一遍；
  生图（`GenerateImage`）→ 拼表过闸 → `pet_apply.py apply` 写回 → 预览确认。
  **没有** → 如实说「动态头像要 `pet-creator` 插件，还没装」，跳过（默认头像顶上）。
- 任何情况下都**不要自己往 `pet` 字段里塞东西**，也不要自己生图拼图——那套形状与闸是
  `pet-creator` 的活，`bot_api.py` 也没有任何写 `pet` 的入口。

## 第六步：改主意与收尾

- **还没建**（还没确认）→ 改草案，重新发卡。
- **已经建了** → 用 `update` 定点改，别重建成第二个（没给的字段保持原样）：

```bash
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" update <id> --name "<新名字>"
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" update <id> --intro "<新介绍>"
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" update <id> --plugins "<插件>" --projects "<项目>"
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" soul <id> --file "<新的 soul 文件>"
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" avatar <id> --file "<新头像路径>"
```

最后复述一遍现状（`get` 回读）并指路 Bot 页面。

## 没有卡工具时（降级路径）

宿主不支持卡 / 插件只装了 skill 时，用同一份字段清单走问答：

1. 按**第二步**起草 soul 与介绍，**贴给用户看**：「就这样 / 要改（说改哪里）」；说改就定点改完再贴
   （最多两轮，还没定就按当前版本往下走，别拖第三轮）。
2. 用 `AskUserQuestion` 把名字确认 + 绑定候选（插件/项目，可多选）+ 头像方式一次问完。
3. 确认后把 soul 落成 UTF-8 临时文件（用写文件工具写，别用 shell echo 拼中文），建：

```bash
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" create \
  --name "<名字>" --intro "<一句话介绍>" \
  --plugins "<插件A>,<插件B>" --projects "<项目名>" \
  --avatar "<头像绝对路径>" --soul-file "<soul 临时文件绝对路径>"
```

没拿到的项**整条省掉**，不要传空串。soul 没写进去时贴补写命令、别重跑 `create`。
回读（`get <id>`）复述 + 指路，头像按**第五步**同样处理。

## 出错对照表

| 脚本/卡片说 | 意思 | 你怎么办 |
|---|---|---|
| 退出码 1（用法错 / 找不到鉴权文件 / 头像太大 / 参数缺失） | **本地**问题，不是引擎拒 | 照它给的那句改：补参数、换 --home、换张图 |
| 退出码 2「引擎拒绝（HTTP 4xx）：…」 | 引擎的原话 | 原话贴给用户 + 说下一步，别翻译成自己的猜测 |
| 退出码 2「引擎拒绝（HTTP 403）：Unauthorized」 | 令牌对不上这个端口——打到了另一个数据根 | 让 `--port` 与 `--home` 指同一个实例，别当"引擎坏了" |
| 退出码 2 后面带「这个端口回的不是引擎 JSON…」 | 不是引擎，端口被别的东西占了 | 确认端口；别把那段 HTML 当引擎错误讲给用户 |
| 退出码 3「连不上本机引擎」 | 引擎没跑或端口不对 | 让用户确认引擎在跑；别自己换端口瞎试 |
| 退出码 4（**只有 `preflight` 会出**） | 连不上引擎或没令牌（运行时读数照样打了） | 把原因那行贴给用户并停在第 0 步 |
| 卡片工具结果 `isError` / 卡片显示「执行失败」 | 确认腿的 REST 被引擎拒了 | 把原因贴给用户，修好草案重发卡；**不要**自己再跑 `create` |
| 「建 Bot 失败：Unknown or invalid bot plugin 'x'」 | 绑定名单里有清单外的名字 | 回第二步清单里重选，重发卡 |
| 「⚠ soul 没写进去：…」+ 补写命令 | Bot 建成了，soul 没落 | 把补写命令贴给用户；不要重跑创建 |
| 「头像太大：… 有 244KB，上限是 200KB」 | 超硬限 | 让用户换图或这次跳过 |
| 「头像格式不支持：… 不是 PNG / JPEG / WebP」 | 格式不收 | 让用户转格式或跳过 |
| 「这个端口回的不是引擎 JSON…」 | 端口打到了别的东西上 | 确认 `--port` / `$STAND_GATEWAY_PORT` 是本实例端口 |

## 用法速查

（`<BOT_EXE>` / `<BOT_ROOT>` 换成第 0 步记下的两串**字面路径**，带引号。）

```bash
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" preflight                       # 第 0 步：环境自检（runtime + 引擎）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" list                            # 现有 Bot
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" plugins                         # 可绑插件（bot 型）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" projects                        # 已挂载项目
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" create --name N …               # 建（降级路径；可带 --intro/--plugins/--projects/--avatar/--soul-file）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" update <id> …                   # 定点改（--name/--intro/--plugins/--projects/--avatar）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" soul <id> --file <path>         # 写 soul（短内容可用 --text）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" avatar <id> --file <path>       # 换头像
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" get <id>                        # 回读 bot + soul
```

MCP 工具（有卡工具时的主路径）：`mcp__bot-creator__list_binding_options`（拉候选）、
`mcp__bot-creator__create_bot_card`（发卡；确认即建成）。

全局旗标（**必须写在 verb 前面**）：`--port N` / `--home DIR`（指实例）、`--json`（原始 JSON，给自己解析用）。
