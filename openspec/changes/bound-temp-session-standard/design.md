# 设计：绑定临时会话标准

## D1 — 正文与契约的分工

- **标准正文**（唯一一份）= `design-language/references/frontend/bound-temp-session-spec.md`，按该目录既有写法：YAML frontmatter（`type: spec` / `status: active`）+ 单主题单文件 + `design-language/README.md` 索引；图片放同目录 `figs/bound-temp-session/` 并用相对路径内嵌。
- **可验收契约** = 本 OpenSpec 变更（`specs/bound-temp-session/spec.md` 的 `BTS-REQ/SCN` + `trace.json`）。两者关系沿用 `canvas-button-unify` / `ui-unify-panels` 先例：正文管「怎么设计」，OpenSpec 管「验收场景与映射」。
- 单开本变更的理由：标准跨功能（Canvas 文档 Ask、宠物形象设计、后续图片/任务），不与 `canvas-ask-temp-session` 共用能力归属；两份方案引用同一组 `BTS` 编号。

![绑定临时会话标准：一条路径](./figs/standard-flow.svg)

## D2 — 绑定字段一次定死

`SessionMeta` 末尾追加 `boundTarget`（追加在末保持位置构造兼容，遵循 `SessionMeta.scala:63-70` 的既有纪律），字段：

| 字段 | 规则 |
|---|---|
| `type` | `doc` / `bot` / `image` / `task`；新类型先登记再使用 |
| `ref` | `doc`=规范化绝对路径；`image`=路径或 id；`bot`=botId；`task`=taskId |
| `device` | 对象所在设备名；本机 `null`；路径类对象必填（`null` 即本机） |
| `name` | 对象显示名，用于命名与会话头 |
| `anchor` | 选区/锚点快照，结构沿用 `web/js/reference.js` 的 anchor（block/heading/line/page/cell/range/selection）；无位置为 `null` |
| `params` | 对象类型参数（键必须在标准类型表登记）；缺省 `{}` |
| `projectId` | 对象所属项目（可选） |

为什么不写入现有 `bridges`：`bridges` 是外部渠道绑定（如 `neblink-group`），语义是「消息从哪来」；`boundTarget` 是「对象是谁」，分开避免两套键混用与稀疏键污染。

## D3 — 适用判据

按标准 §1：针对单一对象的对话式问答/制作/调整、需要按对象回访、产物能落回对象 → 走绑定临时会话；常驻、多对象并排对比、纯表单、一次性确认、专用可视化编辑器 → 不走。入口不自建问答界面。

## D4 — 其余规则落点

| 规则 | 标准正文 | 要点 |
|---|---|---|
| 命名 | §3 | 「动词 · 对象名」；不在 `DefaultTempNames`，自动标题不覆盖 |
| 会话头 | §4 | 对象名 + 范围；点击回对象对应位置；次级动作开对象历史 |
| 历史 | §5 | 按 `(type, ref)` 聚合；不进主会话列表 |
| 生命周期 | §7 | 同临时会话：关画布/切页/切对象不结束；不自动过期；手动删除 |
| 手机 | §8 | 一进一出各一步 |
| 文档类编辑 | §6 末条 | 只走 diff edit 工具，仅绑定该文档的临时会话可用，普通 Edit/Write 对该文档关闭 |

## D5 — 上下文规则（按对象类型）

- `doc`：**短文档整篇、长文档给结构**。≤ 8000 字符整篇；> 8000 字符只给标题结构 + 选区附近（`selectionWindowChars` 默认 1000、上限 2000），其余按需 `Read`/`Grep`。作者裁定 2026-12-15 18:51 第 1 条，已回填、无「待裁」。
- `bot`：首问带 Bot id、名称、当前状态摘要（如是否已有 pet）；详情走工具。
- `image`：路径/设备 + 区域锚点 + 尺寸/格式；像素按需读取。
- `task`：任务 id + 状态/摘要；明细按需读取。

## D6 — 文档类编辑（diff edit）

标准只钉边界：文档类绑定会话修改文档只走 diff edit，普通 Edit/Write 关闭。工具输入/输出/审阅界面/权限/分期的完整规格在 `openspec/changes/canvas-ask-temp-session/design.md`（D-diff 节）。作者 2026-12-15 18:51 裁定 2 保留文档编辑能力；「普通 Edit/Write 关闭」为把关补充，非作者原话。

## D7 — 两个消费者与在飞重叠

| 消费者 | 现状对齐 | 改造落点 |
|---|---|---|
| Canvas 文档 Ask | 方案改为引用本标准（`canvas-ask-temp-session`） | 绑定 `type=doc`、会话头、历史、上下文按 §6、diff edit 按 §6 末条 |
| 宠物形象设计 | 详见 `pet-avatar-inventory.md` | 绑定 `type=bot`、命名「设计 · Bot 名」、会话头与按 Bot 历史、入口 obj 回 Bot 资料/形象区 |

![宠物形象设计：在飞批次与标准改动的文件重叠](./figs/pet-overlap.svg)

## D8 — 验证与缺口

- 本变更只出标准与清单：`tasks.md` 全部未勾选；`trace.json` 全部用人工复核记录。
- 尚无自动机检闸：可执行面缺口已写入 `design-language/README.md` 的「已知检查项缺口」口径；跟进项 = 按 `design-language` 先例补绑定字段与登记表检查。
- 宠物在飞分支（B1 `dca6d844` 合并队列；B3 `92d3c977`、B4 `864d7bae`、B5 `9ebc3f91` 在飞）不碰、不改；重叠文件见盘点清单。
