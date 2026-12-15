# 实施清单

> 本 change 只出设计，以下全部未勾选；实施在各自期开工时展开，勾选前必须有对应 Scenario 的验收证据。
> 前置：作者裁定 `design.md` 第 7 节的开放问题（带推荐项）。

![分期路线](./figs/phases.svg)

## 第一期 · 能用（口径 1 / 2 / 3a / 3b）

- [ ] 文档 Ask 入口改为打开/创建文档临时会话：`sessionKind:"temp"`，`SessionMeta` 末尾追加文档绑定（规范化路径、设备、选区快照、项目），命名「问 · 文件名」；已有未删除会话则进入。验收：`CATS-SCN-001`、`CATS-SCN-003`。
- [ ] 主会话列表过滤带文档绑定的临时会话（`messages.js` `getBotAndTempSessions`）。验收：`CATS-SCN-004`。
- [ ] 会话头显示文件名与选中范围（行/页/字数）；点击定位文档对应位置并高亮（复用 `canvas.js` `tabAnchor`、`reference.js` `jumpRef`、`markdown.js` `applyJumpAnchor`）。验收：`CATS-SCN-002`。
- [ ] 首问上下文：路径 + 选区窗口（选区前后各约 1000 字，上限 2000 字）+「需要更多用 Read/Grep」说明；不整篇注入；选区变化时下一条消息附新片段并更新元数据快照；切换文档进入该文档自己的会话。验收：`CATS-SCN-005`、`CATS-SCN-006`。
- [ ] 工具与模型：临时会话工具面 + temp 模型槽/思考槽；PDF 文档额外允许 `PdfPage`；不提供 `ask_edit`/`ask_write`（按开放问题 2 裁定）。验收：`CATS-SCN-007`。
- [ ] 布局：桌面并排（文档留在画布，聊天栏切会话）；窄窗文档浮层进入问答时收起，不遮输入框。验收：`CATS-SCN-010`、`CATS-SCN-012`。
- [ ] 引用定位：回答中文档引用 chip 由主聊天渲染层呈现，点击回到原文锚点并高亮；锚点不存在时给出提示。验收：`CATS-SCN-013`。
- [ ] 入口改道：文档 Ask 入口不再触发旧问答面板；记事本（note）功能保留可用。验收：`CATS-SCN-014`。

## 第二期 · 好找（口径 3c / 3d）

- [ ] 按文档聚合历史：按规范化路径列出该文档全部文档临时会话（最近活动倒序，显示时间、首问摘要、轮次数）；入口 = 文档 Ask 次级动作 + 会话头文档 chip。验收：`CATS-SCN-008`、`CATS-SCN-009`。
- [ ] 手机端：点 Ask 一步进入文档临时会话聊天页；会话头「返回文档」一步回到原 canvas 页与原标签。验收：`CATS-SCN-011`。
- [ ] 旧 Ask 历史只读保留核对（旧会话文件、`.ui.json`、`<dataRoot>/ask/index.json` 原样可读、不导入）；若开放问题 3 选择列出，再加「旧问答（只读）」分组。验收：`CATS-SCN-015`。

## 第三期 · 瘦身（口径 2）

- [ ] 删除 Ask 面板 ask 部分（`askDock.js` ask 段；记事本拆出独立模块保留）、`askTurnState.js`、`askSid.js`；按开放问题 2 决定 `askEditReview.js` 去留。
- [ ] 删除 ask 专属后端：`WsAskHandlers.scala` 的 ask 帧（保留 `askNote*`）、`core/ask` 的绑定/组装/编辑审阅/Bash 护栏/路径边界/写审计；抽取可问面白名单与工作目录解析。
- [ ] 删除 `ask.css` 的 ask dock 专属段（保留 note 与 selection-dock）；移除 `ws.js` 的 `ask-` 会话拦截面。
- [ ] 退役对应门禁与面板专属测试（同步 `scripts/run-checks.mjs`），补文档临时会话与历史聚合测试。
- [ ] 在飞分支处置：摘通用两修（`StreamReset` 重试与 interrupted 落半截正文）为独立小批；ask 专属两修不合。
- [ ] 第三期人工回归：四承诺（口径 3a–3d）逐条核对，旧 Ask 文件只读核对。
