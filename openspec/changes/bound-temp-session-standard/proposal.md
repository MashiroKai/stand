# 绑定临时会话标准（入口功能 → 绑定对象的临时会话）

**一句话**：把「入口功能不自建问答界面，而是打开或进入一个绑定了对象的临时会话」抽成跨功能标准，落到 `design-language` 正文，Canvas 文档 Ask 与宠物形象设计都按它对齐。

![绑定临时会话标准：一条路径](./figs/standard-flow.svg)

## 结论

- 标准正文落在 `design-language/references/frontend/bound-temp-session-spec.md`（design-language 是前端设计规范正文的唯一真源，按该目录既有「frontmatter + 单主题单文件 + README 索引」写法）。【作者令 2026-12-15 18:38】
- 标准的 8 条规则：适用判据、绑定字段（`SessionMeta.boundTarget`）、命名「动词 · 对象名」、会话头对象名 + 范围、按对象聚合历史、按对象类型的上下文规则、生命周期同临时会话、手机一进一出。
- 文档类上下文按作者裁定：短文档（≤ 8000 字符）整篇，长文档只给标题结构 + 选区附近，其余按需读。【作者裁定 2026-12-15 18:51 第 1 条】
- Canvas 文档 Ask 方案改为引用本标准，不再自定一套机制。
- 宠物形象设计（在飞批 B1/B3/B4/B5 等）现状盘点见 `pet-avatar-inventory.md`；给出文件级改造清单与在飞重叠，本次不碰任何在飞分支与宠物代码/文档。

## 为什么单开一份 openspec 变更（而不是并入 Canvas Ask）

按仓内惯例，`design-language/` 存设计规范正文，OpenSpec 变更存可验收的能力契约（先例：`canvas-button-unify`、`ui-unify-panels` 等设计规范批）。

本标准同时服务 Canvas 文档 Ask 与宠物形象设计（以及后续图片、任务等对象），能力归属独立于 `canvas-ask-temp-session`。单开 `bound-temp-session-standard` 使两份方案都可引用稳定的 `BTS-*` 需求编号，Canvas 方案只保留文档类参数与工具差异，不把通用机制写两遍。

## 改什么

1. 新增 `design-language/references/frontend/bound-temp-session-spec.md`（标准正文，含绑定字段表、类型登记表、上下文规则表）。
2. 更新 `design-language/README.md` 的目录索引与相关链接。
3. 新增本 OpenSpec 变更的契约与验收场景（`BTS-REQ-*` / `BTS-SCN-*`）。
4. 不改业务代码、不动 `plugins/pet-creator`、不动任何宠物分支；本 change 只出标准与盘点清单。

## 范围

- 标准覆盖：适用判据、绑定 schema、命名、会话头、历史、上下文、生命周期、手机进出、文档类编辑走 diff edit 的约束。
- 不在本变更：具体功能实现（Canvas 文档 Ask 在 `canvas-ask-temp-session`；宠物形象设计统一在后续批按盘点清单落地）。
- 旧的无绑定临时会话（含现有 Ask 历史）不回溯改造；Ask 历史文件只读保留、界面不列。
