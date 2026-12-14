# screenshots — 交付配置面板（project-delivery-config-20261214）

viewports
: 1440×900（桌面，浅色档 + 深色档 + 拒绝态）。真实项目名（stand / TokenWorks / BP）与
  真实数字（主检出 `D:\stand\stand` 的 git 实读：448 本地分支 / 255 工作树）；
  真实策略快照（`D:\stand\stand\.nebflow\branch-policy.json`：v1，feat/base → feat/base，
  保护 main / release*，门禁未配置）。零占位数据。

scenario
: 打开 Project 页签 → 统一挂载的交付配置面板（项目 pills + 两数字 + 模式开关 +
  四项配置 + 保存）→ ① 浅色常态；② 深色常态；③ 切 B（门禁未配）→ 保存 →
  切换被拒框（✕ 图标 +「切换被拒绝：A → B」+ 一句人话原因 +「配置没改，还是 A」；
  无 HTTP 码 / error code / 文件名）。

fixture or command
: `node "D:/stand/stand/.stand/tmp/task-4801-5e15fce1/delivery/shot-after.mjs"`
  （装置 = `scripts/lib/visual-harness.mjs` 零端口 page.route 打桩；`/api/projects`
  真实三名、`/api/projects/stand/delivery-config` 真实策略快照 + 真实 git 数字，
  A→B 校验语义与后端 `DeliveryConfigStore` 同一条人话）。改造前对照 =
  `D:/stand/stand/.stand/tmp/task-4801-5e15fce1/delivery/shot-before.mjs`。
  行为断言见 `tests/delivery-config-panel.test.mjs`（4 用例全绿）。

## before.png — 改造前：统一交付面板（旧队列形态，feat/base @ 8904cf74）

旧 changeQueuePanel：队列 / Git 双 tab、四格 KPI 条、策略条（口径灰字）、
队列筛选 + 条目列表、cleanup 预演条。项目名 / KPI / change 记录均真实
（chg-adc0a30b，stand / TokenWorks / BP）。

## after.png — 改造后：交付配置面板（1440×900 浅色）

「交付配置」+ 项目 pills（stand 激活）+ 刷新；两格数字 **448 本地分支 / 255 工作树**
（无口径灰字）；模式开关 A·手动开发（激活）+ 一句话说明；基线 developmentLine =
feat/base、目标 integrationLine = feat/base（真实策略值）；门禁 acceptCheck
留空（占位「单行命令，留空 = 未配置」）；保护目标 chips main / release*（只读）；
保存钮。旧「v1 保存即版本号+1」灰字与「生效结果」行已随作者裁定删除。

## after-1440-dark.png — 深色档（1440×900）

同态深色：全部颜色走 `--ds-*` / `--color-*` token 映射，零硬编码色值。

## after-1440-reject.png — 切换被拒态（1440×900 浅色）

模式切到 B·Auto FIFO Merge（说明句随切换换为 B 版一句）→ 保存 → 409 拒绝框：
✕ 图标 +「切换被拒绝：A → B」+「门禁还没配，B 模式的自动合入用不了；先填一条
acceptCheck 门禁命令」+「配置没改，还是 A」。草稿保留（B 态 + 已填项不动），
便于补门禁后直接重存；服务端配置未动。
