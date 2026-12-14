---
name: pet-creator
description: 给某个 Bot 做一套会动的宠物形象（生图 → 切帧拼表 → 过闸 → 预览 → 写回 Bot）。用户想给 Bot 做/换/去掉形象、或问「怎么让 Bot 有个会动的宠物」时用；在 temp 会话里读本文件自己走完 0–5 步。
---

# 宠物形象制作（pet-creator）

你现在是在替用户给**某个 Bot** 做一套会动的形象：生图模型画网格图 → 切帧拼成精灵表 →
过闸 → 给用户看 → 写回这个 Bot 的形象配置（`pet`）。形象会落到**头像**和**语音气泡**上，
按语音气泡的九个状态选行播放（渲染面由后续批次落地，本流程只负责把声明与素材写对）。

用户口吻、中文、短句。不要解释工具链，只说他需要知道的（要不要发照片、画风对不对、哪个 Bot、什么时候能看见）。

---

## 铁律（先读完再动手）

1. **环境不过就停**：第 0 步那**一条** `preflight` 命令退出 0 才继续。缺什么就把它的「还差 N 项」原样转给用户（缺生图 = 「请先配置生图（imagegen）…」；缺 Pillow = 附可复制安装命令），**不要产生任何生图 job、不要拖到第 4 步才报**。
2. **目标 Bot 不许猜**：用户没说、会话首条消息也没带 ⇒ 用 `AskUserQuestion` 问，列出既有 Bot 让他点。
3. **只走文生图**：参考照片只用来**看**、用来写外观描述块；生图仍是文生图。**绝不许**说「照片直接变宠物」。
   对用户的建议原话：「可以发一张参考照片，我会看着照片把外观写清楚再生成（现在是文生图，不是照片直出）」。
4. **纯色底**：生图提示词必须指定纯品红 `#FF00FF`（或纯绿 `#00FF00`）+ 每格之间 1–2px 分隔带 + 主体不得出现该色 + 不要投影到背景。
   白底、透明底、渐变底都会被闸拒收。
5. **一次只出一个动作**：先出 `idle`，过闸 + 用户确认画风，再批量出其余。不要一口气烧六张废图。
6. **闸不过就重生，不许绕过**：脚本非零退出时把那句中文原因**照实转述**给用户，并说明你会怎么改提示词。
   禁止改脚本阈值、禁止手改产物去凑合。
7. **写回只走 REST**：用 `pet_apply.py`。绝不直写 `bots.json` / `Soul.md`。
8. **回读自证**：`apply` 真写之后会打印 ① / ② / ③；没有 ③ 就是没成功（`--dry-run` 例外，它本来就不写）。
9. **重做最多两轮**，每轮只重生**被否的那个动作**。
10. **不承诺渲染时间**：渲染面（头像/气泡播精灵）由后续批次落地；如实说「已经写进 Bot 配置，界面上看到要等渲染面那一批」。

---

## 第 0 步 · 环境检查（**一条命令**同时查运行时与生图，不过就此打住）

先定位插件根目录（`$PET_ROOT`）。**插件根 = 本文件所在目录的上两级**
（`<插件根>/skills/pet-creator/SKILL.md`）—— 你刚才读本文件时就知道它在哪，直接用它。
不确定就以此脚本找，找不到会**明确报错**（不会给你一个错的路径）：

```bash
PET_ROOT=""
for p in "$HOME/.stand/plugins/pet-creator" "$HOME/.stand/plugins-versions/pet-creator"/*/pet-creator \
         "$STAND_HOME/plugins/pet-creator" "$PWD/plugins/pet-creator"; do
  [ -f "$p/scripts/pet_sheet.py" ] && PET_ROOT="$p" && break
done
if [ -z "$PET_ROOT" ]; then
  echo "找不到 pet-creator 插件根：以上候选人目录里都没有 scripts/pet_sheet.py。"
  echo "问用户这个插件装在哪（或让他先安装/启用 pet-creator 插件），然后停。"
fi
echo "PET_ROOT=$PET_ROOT"; ls "$PET_ROOT/scripts"
```

**0a. 环境自检 —— 一条命令，同时查「运行时」与「生图」**：

先按固定顺序找一个能用的 Python 解释器（`python3` → `py -3` → `python`；Windows 上常常只有 `py` 或 `python`），
再用它跑**同一条**自检命令：

```bash
PY=""
for c in "python3" "py -3" "python"; do
  if $c -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >/dev/null 2>&1; then PY="$c"; break; fi
done
if [ -z "$PY" ]; then
  echo "这台机器上没有可用的 Python 3.8+（切帧工具要用它，本期已知限制）。"
  echo "Windows：去 https://www.python.org/downloads/windows/ 装 Python 3.8+（安装时勾选 Add python.exe to PATH）；"
  echo "macOS / Linux：装 python3 即可。装好后再回来说一声就能继续。"
  exit 1
fi
$PY "$PET_ROOT/scripts/pet_apply.py" preflight
```

它会一次给出三行读数（Python / Pillow / 生图）与一个结论：

- **退出 0**（「结论：全部就绪」）⇒ 继续第 1 步。
- **退出 2** ⇒ 把输出里「结论：还差 N 项」之后的内容**原样**转给用户（它已经分项写好缺什么 +
  可直接复制的安装命令，例如 `py -m pip install pillow` / `python3 -m pip install pillow`），
  然后**停在这里**。**不许**调用生图工具试探、不许先建目录、不许产生任何 job、不许拖到第 4 步才报。
  用户回来说「装好了 / 配好了」⇒ 重跑这条命令，过了再继续。
- **退出 4** ⇒ 连不上本机引擎 / 没令牌：把那一行原因贴给用户，然后停。
- 命令本身报 `command not found` ⇒ 说明连 `py`/`python` 都没有：用上面 `if [ -z "$PY" ]` 那段话回用户，然后停。
  不要尝试用别的语言/别的库替它实现。

> 已知限制：切帧依赖本机 Python 3 + Pillow（本期如此）。把切帧搬进引擎（JVM 原生实现）记在
> 下期待办里，**不对外承诺时间** —— 对用户只说「现在这台机器上要先装 Pillow」。
> 单面排障：`$PY "$PET_ROOT/scripts/pet_apply.py" check-imagegen`（只看生图）、
> `$PY "$PET_ROOT/scripts/pet_sheet.py" doctor`（只看 Python + Pillow）。

**0b. 数一下工具面**：你的工具里应该有 `GenerateImage`（引擎内置，生图设置开着时 temp 会话就有）。没有 ⇒
告诉用户「请先在插件面板启用生图插件（imagegen）」，然后停（不要自己试着装）。

---

## 第 1 步 · 一次问全三件事

用**一次** `AskUserQuestion` 问三件（可补充，「其他」框用户会自己写）：

```json
{"questions":[
 {"id":"kind","question":"想做一只什么样的宠物？","options":[
   {"label":"奶白小猫","description":"圆脸、粉耳朵、黑豆眼，平涂插画风（最常见）"},
   {"label":"柴犬","description":"黄白双色、卷尾、竖耳，傻乎乎的平涂风"},
   {"label":"小恐龙","description":"绿色圆胖、短手短脚、背刺，卡通平涂"},
   {"label":"外星小球","description":"抽象圆滚生物、单眼或双眼、荧光配色（细节少，缩到 64px 最清楚）"}]},
 {"id":"ref","question":"有没有参考照片？（可选）","options":[
   {"label":"有，我发一张","description":"你发图我看，把外观写准再生成；生图仍是文生图，不是照片直出"},
   {"label":"没有，按我描述的来","description":"我按上面的选择 + 你的补充写外观描述块"}]},
 {"id":"bot","question":"这个形象给哪个 Bot 用？","options":[
   {"label":"<把 pet_apply.py list 列出的 Bot 逐个填进来>","description":"id：bot-xxxx"}]}
]}
```

- `bot` 这一问的选项来自 **`python3 "$PET_ROOT/scripts/pet_apply.py" list`** 的真实输出（每项 label 用 Bot 名字，description 放 id）。
- **首条消息里已经明确说了给哪个 Bot** ⇒ 这一问去掉，直接用它，并在回复里复述一遍确认。
- 用户答了「有，我发一张」⇒ 等他把图发来（**不要**自己猜路径）。收到后用 Read 看图。
- 用户只说「随便」「你定」⇒ 取第一项的默认（奶白小猫 + 无照片），但**目标 Bot 仍然必须问**。

---

## 第 2 步 · 写「外观描述块」

这是一段**冻结文本**，之后每一张生图提示词都要原样带它。按这七项写，一句一项，别写形容词堆砌：

```
外观描述块（示例结构，不是范例文案）：
品种/原型：<…>；体型：<胖瘦/比例/腿长>；毛色与花纹位置：<底色 + 花纹在哪>；
耳朵与尾巴：<形状/大小/朝向>；眼睛：<形状/颜色/眼神>；配饰：<有就写，没有写"无">；
画风：<平涂/描边粗细/配色倾向/明暗处理>。
```

- **有参考照片**：先用 Read 看图，把「底色、花纹位置、耳朵形状、眼睛颜色、配饰」逐项按**照片里实际看到的**写，
  不写照片里没有的；看不清的项写「无」。
- **没有照片**：按用户的选择 + 补充写。
- 写完用**一句话**向用户复述确认（不要贴整段，除非他要求）：
  「我按这样画：奶白短毛小猫、粉内耳和腮红、黑豆眼、粗描边平涂，四肢短没有尾巴 —— 对吗？」
- 用户改了口径 ⇒ 改完这一段再往下，**不要**边画边改。

---

## 第 3 步 · 逐动作生图（每个动作一张 4 列 × 2 行的网格图）

### 3.1 默认动作集

| 动作 | 画什么 | 帧数（用几格） | 每帧毫秒 | 只播一次 |
|---|---|---|---|---|
| `idle` **必做** | 站立待机：呼吸起伏、眨眼、耳朵轻动 | 8 | 400 | 否 |
| `walk` **默认做** | 四足交替走动（侧面 3/4 视角也行，但整张图视角要一致） | 8 | 120 | 否 |
| `jump` **默认做** | 起跳 → 腾空 → 落下（首尾都站立，便于衔接） | 8 | 90 | 是 |
| `sleep` **默认做** | 趴下闭眼、均匀呼吸 | 8 | 600 | 否 |
| `sit`（可选） | 坐下、尾巴收好 | 8 | 400 | 否 |
| `blink`（可选） | 单独闭眼一瞬（只在 idle 之外想加时做） | 4 | 110 | 是 |

**这一步先只出 `idle`**，走完第 4 步给用户看了画风，再回来补其余动作。

### 3.2 生图提示词模板（照抄填空，不要自己精简）

```
纯色底精灵表：4 列 × 2 行共 8 格，每格一帧，从左到右、从上到下按顺序播放同一个动作。
动作：<动作名 + 分镜，例如「站立待机：轻微呼吸起伏，第 5-6 帧眨眼，耳朵偶尔抖一下；首尾可循环」>
外观：<外观描述块，逐字粘>
构图：每格主体完整落在格内、大小与位置一致、脚底在同一水平线上、四周留白；格与格之间留 2px 纯品红分隔带。
背景：纯品红 #FF00FF 平涂；主体内不得出现品红/洋红/玫红；不要投影到背景、不要渐变、不要纸纹。
禁止：文字、数字、水印、边框、格线以外的装饰。
风格：平涂插画、粗描边、色块干净，缩到 64px 仍能认出。
```

调 `GenerateImage` 时：

- `prompt` = 上面这段（填好）；
- `size` 优先 `1536x1024`（每格接近方形）；模型不支持就退 `1024x1024`；
- 不传 `provider`（用默认）；`quality` 可不传。
- **一次一个动作**，一次只发**一个** `GenerateImage` 调用。

拿到返回的落盘路径（绝对路径）就记下来，后面写进 `job.json` 的 `source.path`。

### 3.3 记录来源（manifest 要）

每个动作记住这四个值，稍后填进 `job.json`：

```
path       = 生图返回的绝对路径
prompt     = 你实际发出去的那段提示词全文
provider   = 生图返回里的 provider（没有就写 defaults）
model      = 生图返回里的 model（没有就写 unknown）
generatedAt= 当前时间（ISO，例如 2026-12-15T01:20:00+08:00）
```

---

## 第 4 步 · 切帧拼表 → 过闸 → 预览 → 用户确认

### 4.1 建工作目录 + 写 job.json

```bash
BOT_ID="<第 1 步选定的 Bot id>"
PET_WORK="$HOME/.stand/tmp/pet-creator/$BOT_ID"
mkdir -p "$PET_WORK"
```

`<PET_WORK>/job.json`。**只放这次要做的动作**（第一轮只有 idle），
`stateMap` 里的值**只能指向已声明的动作名**，否则脚本直接拒（exit 3）—— 所以第一轮这样写：

```json
{
  "kind": "pet",
  "frameSize": 128,
  "baseline": 124,
  "appearance": "<外观描述块原文>",
  "actions": [
    {"name":"idle","grid":{"cols":4,"rows":2},"count":8,"frameMs":400,"once":false,
     "source":{"path":"<生图绝对路径>","prompt":"<提示词全文>","provider":"<provider>",
               "model":"<model>","generatedAt":"<ISO 时间>"}}
  ],
  "stateMap": {"idle":"idle","listening":"idle","processing":"idle","nebula-busy":"idle",
               "bg-agents":"idle","frozen":"idle","frozen-error":"idle","mic-error":"idle","offline":"idle"}
}
```

补完全部动作后（第二轮），把 `actions` 补齐、`stateMap` 换成下面的默认映射：

```json
"stateMap": {"idle":"idle","listening":"idle","processing":"walk","nebula-busy":"jump",
             "bg-agents":"walk","frozen":"sleep","frozen-error":"sleep","mic-error":"sleep",
             "offline":"sit"}
```

没做的动作**不要**出现在 `stateMap` 里 —— 只做 idle/walk/jump/sleep 时，`offline` 指向 `idle`
（或干脆不写这个键；渲染面会回落到 idle）。

- `frameSize` 固定 128（显示基准 64 的 2 倍）。
- `baseline` 写 124：帧内**脚底线**的 y 坐标（脚底贴帧底、下面留 4px ≈ 3% 安全边）；
  脚本会让**所有动作所有帧**共用这一个基线，不是每帧各算一个。
- `count` = 这套动作实际用几格（默认 8）；不够 8 格就写实际数（例如 `blink` 用 4）。
- **`job.json` 里不要写 `version`**：版本信息只留在 `manifest.json`，`pet.json` 里没有这个字段。

### 4.2 跑闸

```bash
python3 "$PET_ROOT/scripts/pet_sheet.py" build --spec "$PET_WORK/job.json" --out "$PET_WORK/out"
```

- 退出 0 ⇒ 看它打印的「动作 … 帧 …」与产物三件 + `preview.html`。
- 非零 ⇒ 按第 6 步处置（把中文原因转述用户 + 改提示词重生该动作）。
- 想先只验不写文件：加 `--check-only`。

### 4.3 自己先看一遍（不要直接甩给用户）

1. **读产物图**：`Read "$PET_WORK/out/sheet.png"` —— 人眼过一遍：**每格都是同一只、动作连贯、没有突变、没有半截主体**。
2. **对着外观描述块比**（有参考照片时逐项比：毛色、花纹位置、耳朵形状、眼睛颜色）：
   明显不符（换了个物种 / 花纹位置反了 / 颜色差一档）⇒ 重生该动作，**不要**把错的给用户看。
3. `manifest.json` 里确认每个动作（动作名在 `actions[i].action.name`，是个对象不是字符串）的
   `gates.inkRatios`、`gates.centerJitter`、`source.grid.detected == source.grid.declared` 都是正常读数。

### 4.4 给用户看

```text
Pop <PET_WORK>/out/preview.html
```

配一句话：「画风先这样，暗底是刻意的（看边缘干不干净）。要改就告诉我改哪儿。」

然后 `AskUserQuestion` 问：

```json
{"questions":[{"id":"ok","question":"这个形象就用这套吗？","options":[
  {"label":"就用这个","description":"我接着把其余动作做完并写进 <Bot 名>"},
  {"label":"重做","description":"告诉我改哪里（颜色/胖瘦/眼睛/耳朵/画风），我只重生被否的动作"},
  {"label":"换一个完全不同的宠物","description":"从头改外观描述块（会丢弃这批草图）"}]}]}
```

- 「重做」⇒ 记录用户要改什么 → 改**外观描述块**或该动作的分镜 → 只重生被否的动作 → 回到 4.1。
  **最多两轮**；第三轮还不行就说「这版模型画不到你要的效果，建议换画风或换生图 provider」，让用户决定。
- 用户确认画风后，**回到第 3 步补 `walk` / `jump` / `sleep`**（每个动作一次生图），把 `job.json` 的 `actions`
  补齐（`count` / `frameMs` / `once` 用 3.1 的表），再跑一次 4.2（这次是全量），4.3 自检后直接进第 5 步（不再问画风）。

---

## 第 5 步 · 写回目标 Bot（只走 REST）

```bash
python3 "$PET_ROOT/scripts/pet_apply.py" apply \
  --bot "$BOT_ID" --pet "$PET_WORK/out/pet.json" --sheet "$PET_WORK/out/sheet.png"
```

- 脚本按契约顺序做：① `PUT /api/bots/<id>/pet/sheet.png`（先写字节）→ ② `PUT /api/bots/<id>`（再写 `pet` 声明）
  → ③ 回读 `GET /api/bots/<id>` 与 `GET /api/bots/<id>/pet/sheet.png?v=<updatedAt>`。
- 三条 `① / ② / ③` 都打印出来才算成功。
- 想在真写之前先看一眼要发什么：`--dry-run` 是**全局参数，必须写在子命令前面**：

  ```bash
  python3 "$PET_ROOT/scripts/pet_apply.py" --dry-run apply --bot "$BOT_ID" \
    --pet "$PET_WORK/out/pet.json" --sheet "$PET_WORK/out/sheet.png"
  ```

  它只打印两条要发的请求（`pet` 全文 + `dataUrl` 的字符数）与「未实际写入。」，
  **不会**有 ① / ② / ③ —— 那是真写才有的回读自证，别把 dry-run 的输出当成失败。
- `PET_NOT_STORED` ⇒ 这个引擎还不认 `pet` 字段（契约批没合入）——如实告诉用户「形象做好了，但这版引擎还不能存」，
  **不要说已生效**，并把 `pet.json` / `sheet.png` 的路径留给他。

### 5.1 告诉用户什么会变（照实说）

> 已经写进「<Bot 名>」的形象配置：**头像**会换成这只宠物，**语音气泡**里也会按它的状态播
> （待机呼吸、思考时走动、忙起来跳、睡着表示冻结/离线）。
> 现在这版界面还没接形象渲染（渲染面是后续批次），所以**头像和气泡暂时还是原样**，等那一批落地就自动出现。
> 不想要了随时说一声，我清掉就能恢复原样。

### 5.2 清除形象（用户说「不要了/恢复原样」时）

```bash
python3 "$PET_ROOT/scripts/pet_apply.py" clear --bot "$BOT_ID"
```

回读里 `pet` 为空才算清掉了（脚本会自证）。这是**关闭形象的唯一方式**：没有形象配置 = 关。

---

## 第 6 步 · 出错了怎么处置（把机器码翻成人话）

| 脚本说 | 真实含义 | 你要做的 |
|---|---|---|
| `SOURCE_TRANSPARENT` | 图自带透明底 | 重生该动作，提示词强调「纯品红 #FF00FF 平涂背景，不要透明背景」 |
| `BG_NOT_CHROMA` | 底不是品红/纯绿（常见：白底、米色底） | 重生，把「背景：纯品红 #FF00FF 平涂」写到提示词最前面，并加「不要白色背景」 |
| `BG_IMPURE` | 底有渐变、投影、纸纹 | 重生，加「背景绝对平涂，不要渐变/阴影/纹理/投影到背景」 |
| `GRID_MISMATCH` | 格数不对（实测几列几行会写在原因里） | 重生，强调「严格 4 列 × 2 行，每格之间 2px 纯品红分隔带」；两轮不行 ⇒ 改做 4 格（`count:4`，`grid 2×2`） |
| `FRAME_OVERFLOW` | 某帧主体太大/装不进帧 | 重生，强调「每格主体大小一致、四肢不要伸出格线、四周留白」 |
| `INK_OUT_OF_RANGE` | 某格几乎空白或糊满 | 重生，强调「每格都要画完整的一帧，不要空格」 |
| `SIZE_VARIANCE` / `CENTER_JITTER` | 帧间忽大忽小 / 左右跳 | 重生，强调「每格主体等大、居中一致」 |
| `EMPTY_CELL` | 某格没内容 | 重生，`count` 改成实际画到的帧数 |
| `SHEET_TOO_BIG` | 表超 4MB（脚本会先自动降采样） | 减动作数或帧数 |
| `NO_BOT` / `HTTP_404` | Bot id 不存在 | 重新 `list`，让用户选 |
| `HTTP_403` | 令牌不对/过期 | 告诉用户「本机令牌失效，重启引擎后再试」 |
| `NO_TOKEN` / `CONNECT` | 引擎没跑 / 数据根不对 | 告诉用户连不上本机引擎，停 |

**永远不要**为了让脚本通过而改 `scripts/` 里的阈值或手改 `pet.json` 的数字。

---

## 附 · 命令速查

```bash
PET_ROOT=<插件根>                       # 见第 0 步
PY=<python3 | py -3 | python>            # 第 0 步那段循环选出来的解释器
$PY $PET_ROOT/scripts/pet_apply.py preflight                       # 第 0 步唯一入口：运行时 + 生图一起查
$PY $PET_ROOT/scripts/pet_apply.py check-imagegen                  # 只看生图（排障用，零成本）
$PY $PET_ROOT/scripts/pet_sheet.py doctor                          # 只看 Python + Pillow（排障用）
python3 $PET_ROOT/scripts/pet_apply.py list                        # 既有 Bot（id/名字/有没有形象）
python3 $PET_ROOT/scripts/pet_sheet.py build --spec job.json --out out [--check-only]
python3 $PET_ROOT/scripts/pet_apply.py apply --bot <id> --pet out/pet.json --sheet out/sheet.png
python3 $PET_ROOT/scripts/pet_apply.py --dry-run apply --bot <id> --pet out/pet.json --sheet out/sheet.png
python3 $PET_ROOT/scripts/pet_apply.py clear --bot <id>
```

（`--dry-run` 是全局参数，必须写在 `apply` / `clear` / `list` **前面**。）

产物（`--out` 目录）：`sheet.png`（RGBA，行 = 动作、列 = 帧，左对齐尾空透明）·
`pet.json`（`kind/frameSize/baseline/cols/rows/actions[]/stateMap`，**无 version**）·
`manifest.json`（每张来源的 prompt / 外观描述块 / 模型 / 各闸读数 / 阈值 / 工具版本）·
`preview.html`（自包含，九态切换，暗底看边缘）。

九态默认映射（`stateMap` 的键是「何时播」，动作名是「画什么」，两层不许混）：

```
idle→idle   listening→idle   processing→walk   nebula-busy→jump   bg-agents→walk
frozen→sleep   frozen-error→sleep   mic-error→sleep   offline→sit
```

没画的动作不要出现在 `stateMap` 里 —— 渲染面会自动回落到 `idle`。

## 附 · 交付前自检清单（逐条打勾再回话）

- [ ] 第 0 步 `preflight` 退出 0（或在它报缺项时已**原样转述 + 停下**，没产生 job）
- [ ] 目标 Bot 是**问出来/首条消息明确给出**的，不是我猜的
- [ ] 外观描述块写过、向用户复述确认过；有照片时是「看图写的」
- [ ] 先 idle → 用户确认画风 → 才批量出其余动作
- [ ] `manifest.json` 里每个动作 `detected == declared`、`inkRatios` 都在区间内
- [ ] 我自己 Read 过 `sheet.png`，每格是同一只、动作连贯
- [ ] `Pop` 过 `preview.html`，用户点过「就用这个」
- [ ] `apply` 打印了 ① ② ③ 三条（含回读自证）
- [ ] 告诉过用户「头像/气泡会变」与「渲染面还没落地，暂时看不到」
