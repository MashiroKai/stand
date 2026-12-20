# design-spec

设计规格书方法包。节点获得「只设计不实现」的两端纪律：上游产出 UI/UX 设计规格书（检索成熟范式 → 写规格 → 冻结），下游做视觉评审（实现截图对照规格书逐项核对，PASS/FAIL 附证据）。

## Skills

- `skills/design-spec/SKILL.md` — 角色边界、四道防线工作流（设计先行 → 规格化实现 → 双重验收 → 教训沉淀）、规格书模板 §0-9、权威范式检索源清单、PASS/FAIL 二值化硬约束。

## 使用边界

- 只设计不写产品代码（写权限仅用于规格书/评审报告/案例库条目）；视觉评审必须截图证据与 DOM 断言交叉验证。
- 视觉铁律与设计案例库另配 `frontend-dev` 插件；HTML 卡片规范见 `design-cards` 插件；图表可视化另配 `visual-report` 插件。

## 文档

- 包根使用指导：`Plugin.md`
- 逐 skill 指令：`skills/design-spec/SKILL.md`
