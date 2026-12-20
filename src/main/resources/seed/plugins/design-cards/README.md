# design-cards

卡片与社交图设计制作包。节点获得 HTML 卡片视觉规范执行（颜色/字体/圆角/SVG 嵌入/暗色模式）与社交媒体图集生成能力（小红书图文、公众号封面；杂志风与瑞士国际主义两套排版系统）。

## Skills

- `skills/card-design/SKILL.md` — Card 工具 HTML 输出视觉规范：CSS 变量配色、SVG 嵌入两策略、自包含 HTML 纪律、Canvas 直答回传按钮规范。
- `skills/guizang-social-card-skill/SKILL.md` — 社交图集生产管线：intake → 提炼故事 → 选风格模式 → 逐页规划 → 种子模板复制 → 渲染导出 → 交付；附版式库 `references/`、双风格种子模板与背景资产 `assets/`、自动校验脚本 `validate-social-deck.mjs`（R1-R7）。

## 包纪律

- HTML 一律自包含（样式内联、禁外部 CSS/JS、图表用 SVG 不用栅格 `<img>`）；同一图集内两种视觉系统不混用；本包借用的上游风格系统与外来源 skill 永不回改。
- 设计规格书另配 `design-spec` 插件；图表可视化另配 `visual-report` 插件。

## 文档

- 包根使用指导：`Plugin.md`
- 逐 skill 指令：各 `skills/<skill>/SKILL.md`
