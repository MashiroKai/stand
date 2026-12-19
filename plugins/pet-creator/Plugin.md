# pet-creator — 包根使用指导（Plugin.md）

> 本文件是包根使用指导件（spawn 注入面）；**逐 skill 作业指令见 `skills/pet-creator/SKILL.md`**，
> 那是注入面权威 —— 不一致以它为准并回改本文。

## 速览

pet-creator 让一个 temp 会话端到端做完「给某个 Bot 做一套动态头像」：

```
问清想要什么宠物（可选看参考照片）→ 逐态生图（九态各一张 4×2 网格、纯色底，默认全态出齐）
→ 检测网格 + 抠底 + 切帧拼表 + 七道量化闸 → 预览给用户确认
→ 写回该 Bot 的 pet 声明（动态头像动画面 / 语音气泡共用同一份 + 静态形象供静态场景）
```

产物四件：`sheet.png`（动态头像精灵表：行 = 状态动作、列 = 帧）、`static.png`（**静态形象**：
idle 首帧，转发 / footer / 通知等静态场景必用）、`pet.json`（动作表 + 九态映射）、
`manifest.json`（每张来源 prompt / 外观描述块 / 模型 / 各闸读数）。
外加 `preview.html`（自包含，暗底九态切换，用来肉眼验边缘）。

## 组件面

| 文件 | 作用 |
|---|---|
| `skills/pet-creator/SKILL.md` | **作业指令（权威）**：0–5 步全流程、提示词模板、命令、失败处置 |
| `scripts/pet_sheet.py` | 切帧拼表 + 过闸（`doctor` / `build`），一条命令行，无网络 |
| `scripts/pet_apply.py` | 环境自检 + 写回 Bot（`preflight` / `check-imagegen` / `list` / `apply` / `clear`），只走 REST |
| `tests/` | 真图夹具 + 三类坏输入的回归（`make_fixtures.py` / `run_tests.py`） |

没有 `mcp.json`：本包**不提供工具**，会话用既有 `Bash / Read / Write / AskUserQuestion / Pop`
加上生图工具就够了 —— 少一层常驻进程，少一层要维护的协议面。

## 前提（缺一条就停，别硬走）

1. **第 0 步一条命令做完三件事**：找插件根 + 两段式选解释器 + `pet_apply.py preflight`
   （先取 `python3 → py -3 → python` 里第一个「能跑 + ≥3.8 + `import PIL` 成功」的；都没有再取第一个
   「能跑 + ≥3.8」的，由自检报缺 Pillow；自检会打印「当前解释器：<绝对路径>」，之后每条命令都用这串
   字面路径、带引号）。退出 0 才继续；退出 2 = 有缺项（分项列出 + 一行可复制安装命令
   **用当前这个解释器自己的可执行文件**：`"<绝对路径>" -m pip install pillow`，OS 默认拼法只作备选；
   生图缺项原话 **「请先配置生图（imagegen）」**）—— **在问需求/出图之前就停下**，不产生任何生图 job；
   退出 4 = 连不上引擎/没令牌。
2. **已知限制（本期）**：切帧依赖本机 Python 3 + Pillow；把它搬进引擎（JVM 原生实现）记入
   下期待办，不对外承诺时间。
3. **目标 Bot 明确**：用户没说、会话首条消息也没带 ⇒ 必须 `AskUserQuestion` 问，**不许猜**。
4. **逐态对照（默认全态出图）**：语音气泡的九态
   `idle / listening / processing / nebula-busy / bg-agents / frozen / frozen-error / mic-error / offline`
   各配一个自己的动作/形态（`listening` = 「聚精会神听你讲话」），默认一次全出齐；
   用户嫌多可裁，`stateMap` 只写已出图的键 —— 缺的状态回落到 `idle`（安全，只是没辨识度）。

## 写回契约（只走 REST，禁止直写盘）

顺序照引擎 B1 契约 —— **先写字节，再写声明**（声明一落地前端就会去取图，反序有一个取不到图的窗口）：

```
PUT /api/bots/<id>/pet/sheet.png      {"dataUrl": "data:image/png;base64,…"}   # 动态精灵表，只收 PNG，解码后 ≤ 4MB
PUT /api/bots/<id>/pet/static.png     {"dataUrl": "data:image/png;base64,…"}   # 静态形象（必产，同版本）
PUT /api/bots/<id>                    {"pet": {kind,frameSize,baseline,cols,rows,actions[],stateMap}}
GET /api/bots/<id>                    回读 pet（pet.sheet 恒为 null，派生式）
GET /api/bots/<id>/pet/sheet.png?v=<updatedAt>    回读动态精灵表字节（带版本号破缓存）
GET /api/bots/<id>/pet/static.png?v=<updatedAt>   回读静态形象字节（同版本号破缓存）
清除形象 = PUT /api/bots/<id> {"pet": null}      （缺 pet 键 = 不动存量）
```

- `pet.json` 里**没有 version**（版本只留 `manifest.json`）；每个动作是
  「第几行 `row` + 帧数 `count` + 每帧毫秒 `frameMs` + 是否单次 `once`」，不是起止帧。
- `stateMap` 的值必须是 `actions` 里声明过的动作名，否则引擎 400。
- 鉴权：`Authorization: Bearer <dataRoot>/auth.json` 里的本机令牌（与 `stand bots` CLI 同一条路）。
- **不要**直接写 `bots.json` / `Soul.md`：引擎有 mtime 缓存与稀疏键纪律，直写会被吞或丢字段。
- 动作帧数只认显式 `count`，不要用「表宽 ÷ 帧宽」去推。

## 停用

面板「更多 → 封禁该插件」。已写进 Bot 的形象不会因此消失 —— 关掉形象请用
`"<当前解释器>" scripts/pet_apply.py clear --bot <id>`（没有形象配置 = 关）。

## 维护约定

- 契约字段以引擎 `src/main/scala/nebflow/core/BotStore.scala` 的 `BotPetConfig` 为唯一权威；
  那边加字段，这里改 `pet_sheet.py` 的输出与 `pet_apply.py` 的提交，并同步 SKILL.md。
- 阈值全部集中在 `scripts/pet_sheet.py` 顶部常量，改阈值必须同时改 `tests/` 的期望与本文的
  闸清单一节（读写两侧不许漂）。
- 改完跑：`python3 tests/make_fixtures.py && python3 tests/run_tests.py`（应全绿）。
