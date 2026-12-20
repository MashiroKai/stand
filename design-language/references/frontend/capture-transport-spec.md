---
type: spec
status: active
---

# 采集传输主控规范（Capture Transport Spec）

> 生效批次：`task-5112-record-ui-20261217`（2026-12-17，设计稿 #5108 经作者裁定按主推方案实施）
> 适用：录音 / 录制 / 语音采集等「采集会话」的桌面端与手机端传输控制界面（`body.mobile-layer` 同律；本批先落电脑端侧栏录音）。
> 权威视觉来源：Apple「语音备忘录」操作逻辑（常驻 toggle 主钮：开始 → 暂停 → 继续；停止独立且只在录制中出现；取消最次）。
> 关联标准：[[ui-kit-spec]] §1.7（顶栏动作胶囊槽）、[[action-pill-group-spec]] §1（胶囊组）、[[button-row-spec]] §1（`.ds-btn-row`）、[[flat-button-spec]] §2（六态）、[[focus-ring-spec]] §2.1（内缩焦点环）。
> 机器判据执行器：`scripts/check-action-pill-group.mjs`（§7 的静态可判项）+ `tests/recording-panel-ui.spec.mjs`（§7 的运行期行为/几何项）。

## 1. 一个 toggle 主钮（唯一常驻入口）

- 每个采集会话在**固定入口**（电脑端侧栏为 `.panel-header` 顶栏动作胶囊内的第一枚成员；手机端为顶栏/底部主控位）只放 **一枚 toggle 主钮**承载「开始 / 暂停 / 继续」，不并排放多枚传输钮。
- 三态与语义（文案键只允许复用既有 i18n，如 `recording.record.*`）：

| 会话态 | 图标 | `aria-pressed` | `title` / `aria-label` | 点击行为 |
|---|---|---|---|---|
| idle（未录） | `mic` | `false` | 开始录音（`recording.record.startBtn`） | 开始会话 |
| live（录音/采集中） | `pause`（两竖） | `true` | 暂停（`recording.record.pauseBtn`） | 暂停 |
| paused（已暂停） | `play`（三角） | `true` | 继续（`recording.record.resumeBtn`） | 继续 |
| busy（保存/收尾中） | 保持上一态外观 | 保持 | 保持 | 禁用点击 |

- 图标尺寸随所在容器档：胶囊成员 16px（主会话顶栏档）或 18px（`.ds-btn-row--icon` 档）；不得混用。
- `aria-pressed="true"` 语义 = 「当前处于一个已开启的采集会话中」，故 live 与 paused 均为 `true`，不以 `aria-pressed` 区分暂停；暂停状态由可见图标（`pause` ↔ `play`）与录制条标题共同表达。

## 2. 停止独立 + 取消最次

- **停止（Stop）**：独立按钮，**只在会话进行中（live / paused）出现**，置于录制条动作行 `.ds-btn-row.recording-capture-actions`；是动作行的**主操作**，必须用 `.ds-btn-row__item.ds-btn-row__item--icon.ds-btn-row__item--primary`（40×40 实底圆钮：`--btn-primary-bg` 底 / `--btn-primary-ink` 图标，图标为实心方块 18px），`title`/`aria-label` 用既有停止文案键。paused 态下停止与取消**位置不得移动**。
- **取消（Cancel）**：同一动作行的**最次**按钮，必须用文字钮 `.ds-btn-row__item`（高 32、padding `0 12`、`--ds-fs-btn` 12/500），置于动作行最右；默认透明底、不使用主操作类。
- **禁止**在录制条里再出现 pause / resume 按钮：暂停与继续只属于 toggle（同一动作不得在两处出现，见 [[panel-spec]] §7）。

## 3. 几何与材质（引用既有档，不新造）

- 顶栏 toggle 所在容器 = [[ui-kit-spec]] §1.7 动作胶囊槽：主会话顶栏档（高 32 / 内距 `0 3` / 缝 2 / 成员 26×26 / 图标 16）或 `.ui-pill-group` 档；**同一面板内只取一档**。成员不得兼挂 `.g2-fab` / `.stand-fab` / `.ui-fab`。
- 录制条动作行 = `.ds-btn-row`（`css/design-system.css`，玻璃单源 `css/glass.css`；padding 4 / gap 4 / 最小高 40；`--btn-shadow`）。
- 材质、圆角、投影、字号全部走既有 `--ds-*` / `--btn-*` / `--nf-*` 令牌；**禁字面量颜色/尺寸**；亮暗双主题只靠令牌自动适配，不写主题分支。

## 4. 六态与无障碍

- 常态 / hover（仅 `@media (hover: hover)`）/ active / focus-visible / disabled / 锁存 `[aria-pressed="true"]`，逐项沿用 [[flat-button-spec]] §2 与 [[button-row-spec]] §1 / [[ui-kit-spec]] §1.7 的既有配方：
  - toggle：默认 `--color-frame-text-muted`；hover `--ds-control-bg-hover` + `--color-frame-text-bright`；active `scale(.94)`；锁存 `rgb(var(--sapphire) / 0.14)` 底 + `rgb(var(--sapphire))` 字（hover 底 `0.2`，`--btn-shadow`）；
  - 停止钮：hover `--btn-primary-bg-hover`；active `--btn-primary-bg-active` + `--btn-press-scale`；
  - 取消钮：hover `--btn-hover-bg`；active `--btn-press-bg` + `--btn-press-scale`；
  - 焦点（全部）：`:focus-visible { outline: var(--nf-focus-ring-w) solid var(--nf-focus-ring); outline-offset: calc(var(--nf-focus-ring-w) * -1); }`；
  - 禁用（busy）：`opacity: .5; cursor: not-allowed`，active `transform: none`。
- 状态可达性：录制条标题（正在录音 / 已暂停）与保存状态文本是可见文字，不被 `aria-hidden`；状态切换时容器可挂 `aria-live="polite"`（仅播报标题变化，不播报每秒计时）。按钮必须有 `title` 与 `aria-label`（纯图标钮）。

## 5. 唯一性与状态一致性

- 同一会话的同一动作只允许一个触发点：开始/暂停/继续 = toggle；停止 = 录制条停止钮；取消 = 录制条取消钮。禁止在别处再放「停止」「暂停」快捷入口。
- busy（保存/收尾）期间：toggle 与同槽其它动作禁用，录制条动作行收起，仅保留保存状态文案。
- 非 idle 时录制条必须显示状态点（live = `--color-danger`，paused = `--color-muted`）、标题、等宽计时（tabular-nums）与音量指示（paused 归零/灰）。

## 6. 亮 / 暗主题

- 无专用色：状态点 `--color-danger`；锁存 sapphire；停止钮 `--btn-primary-bg` / `--btn-primary-ink`；玻璃材质单源 `glass.css`；文字 `--color-frame-text-*` / `--ds-text-bright` / muted；分隔 `--glass-border` / `--ds-border`。禁 `#hex` / `rgba()` 字面量。

## 7. 机器判据

- C1：顶栏 `recording` 动作槽（`.panel-header` 动作槽 / `[data-capture-transport]`）内可见纯图标钮 `>= 2` 时必须已被登记胶囊容器包裹，且成员不挂 `.g2-fab` / `.stand-fab` / `.ui-fab`。
- C2：采集会话 toggle 必须带三态图标集合（`mic` / `pause` / `play`）、`aria-pressed` 随态更新、`title`/`aria-label` 与态一致；idle 的 `aria-pressed === "false"`。
- C3：录制条动作行 `.recording-capture-actions` 内不得出现 `data-rec-capture="pause"` / `resume`；必须存在 `stop`（挂 `--icon` + `--primary`）与 `cancel`（文字钮、排在最右）。
- C4：同文档内不得有两枚元素共享同一采集动作（停止/取消/暂停/继续各至多 1 处）。
- C5：源文件中不得出现新增的 `#hex` / `rgba(` 字面量色（引令牌）。

执行分工：C1（胶囊包裹与成员禁挂单钮族）与 C3/C4 的源码模板判据、C5 字面量扫描由 `scripts/check-action-pill-group.mjs` 静态执行（C2 的源码态表常量同批静态校验）；C2/C3/C4 的运行期行为与几何（三态切换、`aria-pressed`、toggle/停止/取消尺寸与次序、无 pause/resume 文字钮）由 `tests/recording-panel-ui.spec.mjs` 在真 Chromium 中逐项断言。

## 8. 现有侧栏录音落地对照（设计 → 实施核对）

| 现状（批 2） | 本规范落地（#5112） |
|---|---|
| 顶栏 `.panel-header` 内两枚 `.g2-fab` 独立 40px 圆钮 | 单枚 32px 毛玻璃胶囊（主会话 `#header-actions-pill` 档），成员 `[toggle][import]`，26×26/图标 16 |
| `#recording-record-btn` 录制中画 `square`（停止） | 三态 `mic` → `pause`（live）→ `play`（paused）；`aria-pressed` live/paused 为 `true` |
| 录制条三枚文字钮：pause/resume + stop(--primary) + cancel | 两枚：stop（主操作墨色实底 40×40 圆钮 + 方块 18）+ cancel（文字钮 32 高，最右） |
| 点击委托 pause/resume 走 `togglePauseCapture()` | 点击 toggle 按态分派：idle → 开始，live/paused → `togglePauseCapture()` |
| 复用 `recording.record.*` i18n 键 | 不新增键 |
