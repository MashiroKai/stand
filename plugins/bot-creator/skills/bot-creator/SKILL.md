---
name: bot-creator
description: 引导式建 Bot——问用户想要什么样的 Bot、写一版 soul 给他看、一句话介绍、拾头像、从已装插件与已挂载项目里挑绑定，再用引擎正式 REST 接口建成并回读复述（Bot 动态头像系统 B5 批 2026-12-15）。用户说「建个 Bot / 帮我做一个助手 / 想要一个专门干 X 的 Bot」时用；改已有 Bot 的动态头像用 pet-creator，改模型/安全档走设置页。
---

# bot-creator —— 引导用户建出一个 Bot

一句话：陪用户把 Bot 建出来 —— 问清他要什么样的 → 写一版 soul 给他看 → 一句话介绍 → 拾头像 →
绑插件/项目 → 建 → 回读复述 → 告诉他去哪看。

只做「建」。改已有 Bot 的动态头像是 `pet-creator` 的事；改它的模型/安全档是设置页的事。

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

- **退出 0**（「结论：全部就绪」）⇒ 进第 1 步。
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
- **步骤顺序**：六步就是推荐顺序；把 `plugins` / `projects`（第五步）提前到第一步之后一起问也
  没问题，**唯一硬序**是 `create` 必须在最后。

## 铁律（踩了就翻车）

1. **只走脚本，决不直写 `bots.json` / `Soul.md`**（它们在 `<数据根>/bots/bots.json`、
   `<数据根>/bots/<id>/Soul.md`、头像 `<数据根>/bots/<id>/avatar`）。引擎对这些文件有
   mtime 缓存与稀疏键纪律，直写会让它和缓存漂移——用户看到的是旧值，你还以为自己写成功了。
2. **插件名只能从 `plugins` 清单里挑**，不许手输、不许自己编。引擎只认 `bot` 型且未封禁的插件
   （清单已经过滤过一遍），手输名字只会换来 `Unknown or invalid bot plugin '…'`。
3. **头像 ≤ 200KB，只收 PNG / JPEG / WebP**。超了脚本当场拦下并给可行动建议；别自己找工具压图。
4. **问完就停住**。`AskUserQuestion` 是**非阻塞**的：调用后立刻返回，用户的答案稍后作为新消息
   回到会话里——等到那条消息再往下走，别自问自答往下推。（万一你手上没有这个工具——比如被
   当成子代理在跑——就把问题一次性写在正文里问用户，同样等他回一条消息再继续。）
5. **旗标写在 verb 前面**：`"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" --json get <id>` 对，
   `"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" get <id> --json` 是用法错（退出码 1）。
6. **别一次成型地硬推**。用户随时能改主意，改了就地改，不要「重来一遍」、更不要建出第二个。
7. **命令里写的是字面路径**：每条命令都用第 0 步记下的 `<BOT_EXE>` 与 `<BOT_ROOT>` 的字面值（带引号），
   别写 `python3` 这类命令名，也别指望上一条命令的变量还在。

## 第一步：一次问全

一次 `AskUserQuestion` 调用问完这几件事（每问都给选项，用户还能自由补充）：

- **这个 Bot 用来做什么？** 选项示例：日常答疑助理 / 项目协作搭档 / 某个领域的行家 / 写东西的搭子。
- **叫什么名字？** 开放式（不给选项也行）。
- **说话什么调子？** 选项示例：简洁直接 / 温和耐心 / 锋利爱吐槽 / 严谨专业。
- **现在要配头像吗？** 要 / 先不配，用默认的。

问完停住，等用户答复。

## 第二步：soul（最多两轮）

按用户的回答代写一版 soul，**贴给他看**：

- 第一人称，写「我是谁 / 我怎么说话 / 我在意什么 / 什么事我会拒绝」，几行就够
  （200~500 字很合适）。不要模板腔，不要功能清单，不要「作为一个 AI 助手」。
- 贴出来问：「就这样 / 要改（说改哪里）」。
- 用户说改 → 定点改完再贴一次（这就是第二轮，也是最后一轮）。还没定就按当前版本往下走，别拖第三轮。

## 第三步：介绍（一句话）

把 soul 压成**一句话**（40 字以内，显示在 Bot 卡片上；这是文风要求不是引擎硬限，别写成长段落），
问用户确认。

## 第四步：头像

- 用户给图了 → 把**路径原样**交给脚本（Windows 正斜杠最稳）。超 200KB 或格式不对 →
  **把脚本的原话贴给用户**，让他换一张，或者这次先跳过。
- 没给 / 跳过 → 不传头像参数。建好告诉他：「默认头像，之后在 Bot 资料卡里随时能换」。

## 第五步：绑插件、绑项目（只从清单里选）

```bash
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" plugins     # 能绑给 Bot 的插件（只有 bot 型能绑；清单已过滤掉封禁/非 bot 型）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" projects    # 已挂载的项目
```

- **清单是空的** → 如实说「现在没有可绑的插件/项目」，跳过这项，不影响继续建。
- **有** → 把清单摆给用户挑（`AskUserQuestion`，带选项、可多选）。
- 项目名用清单里显示的那个名字（引擎也收项目 id；它**原样**存进 `projectIds`，名字更好核对）。
- 万一名字不认（比如用户硬要手输）→ 把脚本的报错贴给他，别自己猜原因。

## 第六步：建 → 回读 → 指路

先把 soul 草稿落成 UTF-8 临时文件（用写文件工具写，别用 shell echo 拼中文），再一条命令建：

```bash
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" create \
  --name "<名字>" --intro "<一句话介绍>" \
  --plugins "<插件A>,<插件B>" --projects "<项目名>" \
  --avatar "<头像绝对路径>" --soul-file "<soul 临时文件绝对路径>"
```

没拿到的项**整条省掉**，不要传空串。

脚本会打印 `已创建 Bot：<名字>  id=<id>` 加一份摘要：

- `soul` 没写进去时会打 `⚠ soul 没写进去：…` 并给出**能照抄运行**的补写命令（它用的是当前解释器的
  绝对路径 + 脚本绝对路径）—— 把它贴给用户。千万**别重跑 `create`**（那会建出第二个 Bot）。
  Bot 已经建成了，补写只补 soul。
- 任何非 0 退出：别自己编原因，把脚本原话贴给用户。

回读确认（拿上一步的 id）：

```bash
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" get <id>
```

它回名字 / 介绍 / 头像 / 插件 / 项目 / soul（正文开头一截）。把这些原样复述给用户，
然后指路：

> 去 Bot 页面就能看到它（侧栏的 Bot 列表里），点开是资料卡。

## 形象（可选，交给 pet-creator）

用户想给它配动态头像时：

- 看 `<数据根>/plugins/` 下有没有 `pet-creator`（或你自己手上的技能清单里有没有它）。
- **有** → 告诉他接着说就行，形象那套由它接管。
- **没有** → 如实说「动态头像要等后续批次（`pet-creator` 技能还没装）」，**跳过**。
- 任何情况下都**不要自己往 `pet` 字段里塞东西**，也不要自己生图拼图。引擎确实收
  `pet`（B1 契约：`kind/frameSize/baseline/cols/rows/actions/stateMap`），但那套形状是
  `pet-creator` 的活；本技能的 `bot_api.py` 也**没有**任何写 `pet` 的入口。

## 用户中途改主意

- **还没建** → 改上面那些参数，重新贴一次给他看。
- **已经建了** → 用 `update` 定点改，别重建成第二个（没给的字段保持原样）：

```bash
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" update <id> --name "<新名字>"
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" update <id> --intro "<新介绍>"
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" update <id> --plugins "<插件>" --projects "<项目>"
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" soul <id> --file "<新的 soul 文件>"
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" avatar <id> --file "<新头像路径>"
```

## 出错对照表

| 脚本说 | 意思 | 你怎么办 |
|---|---|---|
| 退出码 1（用法错 / 找不到鉴权文件 / 头像太大 / 参数缺失） | **本地**问题，不是引擎拒 | 照它给的那句改：补参数、换 --home、换张图 |
| 退出码 2「引擎拒绝（HTTP 4xx）：…」 | 引擎的原话 | 原话贴给用户 + 说下一步，别翻译成自己的猜测 |
| 退出码 2「引擎拒绝（HTTP 403）：Unauthorized」 | 令牌对不上这个端口——打到了另一个数据根 | 让 `--port` 与 `--home` 指同一个实例，别当"引擎坏了" |
| 退出码 2 后面带「这个端口回的不是引擎 JSON…」 | 不是引擎，端口被别的东西占了 | 确认端口；别把那段 HTML 当引擎错误讲给用户 |
| 退出码 3「连不上本机引擎」 | 引擎没跑或端口不对 | 让用户确认引擎在跑；别自己换端口瞎试 |
| 退出码 4（**只有 `preflight` 会出**） | 连不上引擎或没令牌（运行时读数照样打了） | 把原因那行贴给用户并停在第 0 步 |
| 「头像太大：… 有 244KB，上限是 200KB」 | 超硬限 | 让用户换图或这次跳过 |
| 「头像格式不支持：… 不是 PNG / JPEG / WebP」 | 格式不收 | 让用户转格式或跳过 |
| 「Unknown or invalid bot plugin 'x'」 | 名字不可信/不存在 | 回第五步清单里重选 |
| 「Plugin 'x' has type 'project'…」 | 那不是 bot 型插件 | 换一个 bot 型的，或者跳过 |
| 「⚠ soul 没写进去：…」+ 补写命令 | Bot 建成了，soul 没落 | 把补写命令贴给用户；不要重跑 create |
| 「这个端口回的不是引擎 JSON…」 | 端口打到了别的东西上 | 确认 `--port` / `$STAND_GATEWAY_PORT` 是本实例端口 |

## 用法速查

（`<BOT_EXE>` / `<BOT_ROOT>` 换成第 0 步记下的两串**字面路径**，带引号。）

```bash
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" preflight                       # 第 0 步：环境自检（runtime + 引擎）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" list                            # 现有 Bot
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" plugins                         # 可绑插件（bot 型）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" projects                        # 已挂载项目
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" create --name N …               # 建（可带 --intro/--plugins/--projects/--avatar/--soul-file）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" update <id> …                   # 定点改（--name/--intro/--plugins/--projects/--avatar）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" soul <id> --file <path>         # 写 soul（短内容可用 --text）
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" avatar <id> --file <path>       # 换头像
"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" get <id>                        # 回读 bot + soul
```

全局旗标（**必须写在 verb 前面**）：`--port N` / `--home DIR`（指实例）、`--json`（原始 JSON，给自己解析用）。
