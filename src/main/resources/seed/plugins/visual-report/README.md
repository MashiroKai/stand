# visual-report

可视化报告工具：按场景出图并产出人读报告。用专业工具（graphviz / matplotlib / schemdraw / wavedrom / rdkit 等）真实渲染成 SVG 落盘，交付文本给绝对路径；结构图与流程图走 graphviz，mermaid 只给主会话聊天、不进交付文档。

## 场景与共享模块

- `skills/` 下含 17 个场景 skill 与共享模块（`core/` 公共规范、`motion-toolkit/` 动效、`wiki-docs/` 文档纪律与校验器 `check_wiki_docs.py`）。场景目录与选场景决策树见 `Plugin.md` 与各 `skills/<scene>/SKILL.md`。
- 含人读交付体例、图预算与项目文档库（vault）校验器；2.0.3 在图件四要素硬规范基础上新增「一句话人话翻译 + 对比速记表」硬要求。

## 使用边界

- 图必须由工具真实渲染后嵌入；mermaid 仅用于聊天回复，不进文档。
- 本包只有 skills、无 `mcp.json`，挂载后不会多出工具；词条能力走 `stand terms` CLI 与 `check_wiki_docs.py`。
- 不适用于界面视觉风格设计与展示本身（展示归 Nebula）。

## 文档

- 包根说明：`Plugin.md`
- 公共规范与场景增量：`skills/core/SKILL.md`、`skills/<scene>/SKILL.md`
- 项目文档库校验：`skills/wiki-docs/SKILL.md`
