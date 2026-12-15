# 实施清单

> 本 change 只出设计，以下全部未勾选；作者 2026-12-15 18:51 已通过方案并令「折入裁定后开工第一期」，实施在开工时按任务逐条勾选，勾选前必须有对应 Scenario 的验收证据。
> 通用机制遵循《绑定临时会话标准》`design-language/references/frontend/bound-temp-session-spec.md`；文档类参数与差异见 `design.md`。

![分期路线](./figs/phases.svg)

## 第一期 · 能用（口径 1 / 2 / 3a / 3b；裁定 1 / 3 / 4 / 5）

- [ ] 文档 Ask 入口改为打开/创建文档绑定临时会话：遵循标准 §1–§3，`sessionKind:"temp"`，`SessionMeta` 末尾追加 `boundTarget`（`type:"doc"`、规范化路径、设备、文档名、选区快照、`params:{shortDocMaxChars:8000, selectionWindowChars}`、项目）；命名「问 · 文件名」不被自动标题覆盖；已有未删除会话则进入。验收：`CATS-SCN-001`、`CATS-SCN-003`。
- [ ] 主会话列表过滤带 `boundTarget` 的临时会话（`messages.js` `getBotAndTempSessions`）。验收：`CATS-SCN-004`。
- [ ] 会话头显示文件名与选中范围（行/页/字数）；点击定位文档对应位置并高亮（复用 `canvas.js` `tabAnchor`、`reference.js` `jumpRef`、`markdown.js` `applyJumpAnchor`）。验收：`CATS-SCN-002`。
- [ ] 上下文按裁定 1 与标准 §6 文档类：≤8000 字符首问带整篇正文；>8000 字符只带标题结构 + 选区附近片段（`selectionWindowChars` 默认前后各 1000 上限 2000）+「其余按需 Read/Grep」说明；不整篇注入长文档；选区变化时下一条消息附新片段并更新 `boundTarget.anchor`；切换文档进入该文档自己的会话。验收：`CATS-SCN-005`、`CATS-SCN-006`。
- [ ] 工具与模型：临时会话工具面 + temp 模型槽/思考槽；PDF 文档额外允许 `PdfPage`；不带入旧 `ask_edit`/`ask_write`。验收：`CATS-SCN-007`。
- [ ] 第一期空窗（文档修改暂只读，把关补充）：绑定文档临时会话中普通 `Edit`/`Write` 对绑定文档关闭；请求修改时界面/回复提示「文档修改暂不可用，将随第二期 diff edit 上线」；用户可改走主会话或其他普通会话。验收：`CATS-SCN-019`。
- [ ] 布局：桌面并排（文档留在画布，聊天栏切会话）；窄窗文档浮层进入问答时收起，不遮输入框。验收：`CATS-SCN-010`、`CATS-SCN-012`。
- [ ] 引用定位：回答中文档引用 chip 由主聊天渲染层呈现，点击回到原文锚点并高亮；锚点不存在时给出提示。验收：`CATS-SCN-013`。
- [ ] 入口改道：文档 Ask 入口不再触发旧问答面板；记事本（note）功能保留可用。验收：`CATS-SCN-014`。
- [ ] 在飞分支处置（裁定 4，由 caller 登记合入）：`fix/ask-history-slow-truncated-20261215` @ `be38bbc20` 整支合入；通用两修保留；Ask 专属两修标记为随旧面板退役删除的项（不在第一期删旧码）。

## 第二期 · 2a diff edit（裁定 2 + 把关补充，必须先于第三期删码）

- [ ] 通用 `diff edit` 工具：输入 = 目标文档（device + 规范化路径，须等于会话 `boundTarget.ref`/`device`）与修改集合（`oldText`→`newText` 替换块，可带锚点）；输出 = 差异块（块 id、范围、删除行、新增行）与审阅入口；调用不直接写盘，进入待审阅态。验收：`CATS-SCN-017`。
- [ ] 工具与审阅记录从旧 Ask 资产迁移/重做：`AskEditReviews.scala` 的落盘/rebase/广播思路迁出 `core/ask` 改为按文档绑定权限；`AskEditTools.scala` 重做为通用工具并只注入绑定文档的临时会话；`askEditReview.js` 的差异行渲染与接受/拒绝交互迁入 Canvas 文档页（见 `design.md` 3.2）。
- [ ] 权限：仅 `sessionKind=="temp"` 且 `boundTarget.type=="doc"` 且指向该文档的会话可见并可调用；主会话、其他普通 temp 会话、其他文档绑定会话均不提供且调用拒绝。验收：`CATS-SCN-016`。
- [ ] 审阅界面：Canvas 文档页内联显示 diff 删除/新增行，每个差异块带「接受」「拒绝」，支持全部接受/全部拒绝；接受的块写回文档并审计，拒绝不写入；外部修改时 rebase 或提示重新生成。验收：`CATS-SCN-017`。
- [ ] 防绕过（把关补充）：绑定文档的普通 `Edit`/`Write` 在该临时会话关闭（工具面不注入，执行时按 `boundTarget.ref` 拒绝写）；绑定文档修改只走 diff edit。验收：`CATS-SCN-018`。
- [ ] 第二期回归：2a 全绿后再进入 2b；旧编辑面板不开放，旧 Ask 代码仍不删除（留第三期）。

## 第二期 · 2b 好找（口径 3c / 3d；裁定 3）

- [ ] 按文档聚合历史：按规范化路径列出该文档全部绑定临时会话（最近活动倒序，显示时间、首问摘要、轮次数）；入口 = 文档 Ask 次级动作 + 会话头文档 chip。验收：`CATS-SCN-008`、`CATS-SCN-009`。
- [ ] 手机端：点 Ask 一步进入文档绑定临时会话聊天页；会话头「返回文档」一步回到原 canvas 页与原标签。验收：`CATS-SCN-011`。
- [ ] 旧 Ask 历史只读保留核对（裁定 3）：旧会话文件、`.ui.json`、`<dataRoot>/ask/index.json` 原样可读、不导入、界面不列旧问答。验收：`CATS-SCN-015`。

## 第三期 · 瘦身（口径 2；裁定 2 / 4）

- [ ] 删除 Ask 面板 ask 部分（`askDock.js` ask 段；记事本拆出独立模块保留）、`askTurnState.js`、`askSid.js`；旧 `askEditReview.js` 在文档内联审阅组件迁移验收后删除。
- [ ] 删除 ask 专属后端：`WsAskHandlers.scala` 的 ask 帧（保留 `askNote*`）、`core/ask` 的绑定/组装/Bash 护栏/路径边界/写审计；旧 `AskEditReviews.scala` / `AskEditTools.scala` 在通用 diff edit 迁移验收后删除；抽取可问面白名单与工作目录解析。
- [ ] 删除 `ask.css` 的 ask dock 专属段（保留 note 与 selection-dock）；移除 `ws.js` 的 `ask-` 会话拦截面。
- [ ] 退役对应门禁与面板专属测试（同步 `scripts/run-checks.mjs`），补文档绑定临时会话、上下文、历史聚合与 diff edit 测试。
- [ ] 在飞分支 Ask 专属两修随旧面板退役一起删（`AskGatewayServices` 组装冷却、`WsAskHandlers` `askOpen` 取末尾 200 条）；通用两修不在删除范围。
- [ ] 第三期人工回归：四承诺（口径 3a–3d）、裁定 1–5 与把关补充逐条核对，旧 Ask 文件只读核对，diff edit 权限与防绕过核对。
