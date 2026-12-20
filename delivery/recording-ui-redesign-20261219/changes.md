# 录音界面改版 B 批（#5484）实现交付

## What（改了什么）

- **后端删除/重命名安全线**（B 批前一次提交 `7b5e61e2a`，同属本批范围）：
  - `RecordingRoutes.scala`：`DELETE /recordings/:id` 对非终态（running / queued）返回 `409 ALREADY_RUNNING`
    且不再 cancel 任务；终态才删除；`PATCH /recordings/:id` 改名接口（鉴权 → 归属 404 → payload/空/超长 400 →
    `trim` 后写 `title` + `updatedAtMs` → `saveAndBroadcast` → 200 `{ok, recording}`），**不移动、不改名音频文件**。
  - `RecordingStore.scala`：`TitleMaxLength = 120` 共享常量，`fresh` 与 PATCH 共用上限。
  - `recordingApi.js`：新增 `renameRecording(id, title)`。
  - `RecordingRoutesSpec.scala`：新增运行中拒删 + 终态可删 + PATCH 改名成功/非法/越权 + 改名后音频文件字节与目录不变断言。
- **前端共享层**：
  - 新 `js/recording/recordingActions.js`：录音行操作统一构造（重命名 / 交给智能体 / 导出 Markdown / 删除，
    含可用性判定：仅已转写完成可「交给智能体」，运行中 / 直录中禁删，提交走后端 PATCH / DELETE）。
  - `js/components/swipeActions.js`：支持等宽 N 钮横排（`swipe-actions--equal`，84px/钮）、图标 / 短标签 / danger tone、
    `data-swipe-action`、行内二次确认（取消 68 + 确认 112）与桌面右键/横拖接线。
  - `js/components/viewportFabs.js`：新增底部居中（bc）角位；`css/mobileLayer.css` `:has` 清单加入 `.stand-fab--bc`。
  - 图标统一：转发入口统一 lucide `forward`（`statusIcon('forward', …)`），手机左滑/长按/文稿胶囊/桌面右键/桌面 FAB 共用。
- **手机端**（`recordingMobile.js` + `recordingPanel.css` + `mobileLayer.css` + `glass.css`）：
  - 01 列表默认整改（去卡片盒、内距 16、单行省略），底部居中悬浮「开始录音」；
  - 02a 左滑三钮横排（重命名 / 交给智能体 / 删除危险色；运行中不出；另一行滑开自动合上；点空白收回；
    `prefers-reduced-motion` 无位移过渡）；
  - 03 行内删除确认（取消 68 + 确认删除 112，行高不变，无撤销）；
  - 04 直录锁态（直录期间禁删/禁操作）；
  - 05 文稿页右下悬浮胶囊（搜索圆钮 + 主按钮「交给智能体」曲线箭头），移除内联动作；
  - 06a / 06b 底部卡动作区统一 `.rm-sheet-actions`（次操作文字钮 + 主操作 sapphire 胶囊 72×40；
    引擎卡点选即生效，只有取消无完成）；
  - 08 长按原位菜单（整行替换、不带标题、占原行盒两侧 16、不透明 surface + 细边 + 浮影、4 钮、不压邻行）。
- **桌面 1440**（`recordingSidebar.js` + `recordingTranscriptTab.js`）：
  - 侧栏保留卡片盒；悬停 ⋯ 圆钮（28×28）；右键菜单 4 项；鼠标横拖三钮（3×36px 图标）；
    重命名居中玻璃卡（取消 / 保存）；删除居中玻璃确认卡；文稿页右下 `.recording-doc-fab` 曲线转发箭头。
- **文案**：`locales/{zh-CN,en}.js` 新增/调整 B 批中文简洁文案（无内部术语；引擎短名去括号，MOSS 不外露）。
- **规范登记 8 项**（`design-language/references/frontend/`）：
  - `panel-spec.md` §3.2 居中悬浮例外、§3.3 渐变遮罩；
  - `mobile-chrome-spec.md` #50 同步、viewportFabs bc 角位、`mobileLayer.css:662` `:has` 清单；
  - `flat-button-spec.md` 裸 600 → token、内距 16、applyFrame 排序；
  - 新增「长按原位菜单」规格与「底部卡动作栏统一」规格。
- **测试**：新 `tests/recording-ui-redesign.spec.mjs`（134 PASS）并注册到 `scripts/run-checks.mjs`；
  样机 `audit.mjs` 口径落成断言（长按菜单占满行盒且不压邻行、左滑行高恒定、居中 FAB 水平居中且不与 dock 相交、
  底部卡动作区类名统一、对比度阈值、无内部术语、无横向溢出）。

## Why（根因）

作者 2026-12-19 验收样机 26 张「通过，进入实现」并给出一系列裁定（左滑操作再加、不加撤销、桌面加鼠标横拖、
录音入口底部居中悬浮、三钮横排 / 保留底部卡 / 桌面保留卡片盒、转发图标统一、长按整行替换不带标题、
运行中与直录期间一律禁删且后端也拒绝）。改前：手机列表仍是卡片盒、无底部居中录音入口、无左滑/长按原位菜单，
删除为无保护直删且后端 DELETE 会 cancel 运行中任务（可能丢音频）；桌面无右键/横拖/玻璃确认卡；
转发入口图标多处不一致；文稿页有内联删除/重试动作且元信息外露引擎短名。

## Impact（影响）

- **数据安全**：DELETE 运行中对非终态一律 `409 ALREADY_RUNNING`（不再 cancel），直录/运行中在 UI 与后端双层禁删；
  改名走 PATCH 仅更新标题与 `updatedAtMs`，**音频文件路径与内容不变**（spec 断言字节/目录不变）。
- **手机端**：列表默认样式、左滑手势、长按菜单、底部卡动作区、文稿悬浮胶囊全部换新；旧「卡片盒 + 无手势」入口退役；
  直录期间操作锁定；`prefers-reduced-motion` 用户无位移过渡；`prefers-color-scheme: dark` 与 `data-theme` 暗色套用。
- **桌面端**：侧栏保留卡片盒布局，新增 hover ⋯ / 右键菜单 / 鼠标横拖 / 居中玻璃重命名与确认卡；
  文稿页右下 FAB 统一为曲线转发箭头，内联删除/重试移除。
- **既有测试**：`recording-panel-ui`（84 PASS）、`recording-title-capsule`（14 PASS）、
  `mobile-long-text-clamp`（52 PASS）、`mobile-conv-row-tap-vs-swipe`（4 passed）回归通过；
  `RecordingRoutesSpec` 8/8；新增 `recording-ui-redesign` 134 PASS。
- **未覆盖**：全量 `sbt test` 与 `check:frontend` 尚未运行（需作者许可，A+B 合成一次全量）。
