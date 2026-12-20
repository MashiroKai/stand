# document-production

文档制作包。节点获得 Word/PDF/PPT/Excel 四类交付件的制作、编辑与成稿能力，外加交付前的成稿页级视觉验收关卡。

## Skills

- `skills/docx/SKILL.md` — DOCX 制作、编辑与分析：Task/Scene 双路由器、封面配方 R1-R7、双层后检（含 `postcheck.py`）、公式与图表模板。
- `skills/pdf/SKILL.md` — PDF 工作台四产线：报告（ReportLab）、创意视觉（HTML→PDF）、学术 LaTeX（Tectonic）、既有 PDF 处理（合并/拆分/表单/提取）。
- `skills/pptx/SKILL.md` — 幻灯片设计规范与 pptxgenjs 文件级制作：配色模型、版式与图文叠放、avoid list、常见坑。
- `skills/xlsx/SKILL.md` — 电子表格制作与分析：Pre-Flight 意图门、Scene Router、设计原则与质量门、`xlsx.py` 工具。
- `skills/visual-acceptance/SKILL.md` — 成稿页级视觉验收：交付件渲染逐页 PNG、每页三项判、JSON 判据输出、打回重渲染节拍。

## 使用边界

- 四产线各走各的 skill，交付前一律过 `visual-acceptance` 页级过目；程序化自检跑绿不能替代验收。
- 单图与可视化汇报另配 `visual-report` 插件；插件封装另配 `stand-dev` 引擎章 plugin-creator。

## 文档

- 包根使用指导：`Plugin.md`
- 逐 skill 指令：各 `skills/<skill>/SKILL.md`（配套件按各 SKILL 路由表按需 Read）
