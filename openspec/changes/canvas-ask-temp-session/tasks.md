# 实施清单

> 作者折入裁定（2026-12-15，见交回 brief）：`proposal.md` 分期表与第一期「改道到工具上线前只读并提示」作废——**绑定契约、diff edit、Ask 入口改道同批上线**，中间不留只读空窗；旧改文档能力保留到切换那一刻。下列勾选项即有实现与验收证据（Scala 单测、Playwright 自足规格、实拍截图）。
> 通用机制遵循《绑定临时会话标准》`design-language/references/frontend/bound-temp-session-spec.md`；文档类参数与差异见 `design.md`。
> 实拍证据目录：`D:/stand/stand/.stand/tmp/canvas-ask-bound-temp-diff-edit-20261215/evidence/`。

![分期路线](./figs/phases.svg)

## 第一期 · 绑定契约 + 入口改道 + diff edit（同批上线；裁定 1 / 2 / 3 / 4 / 5）

- [x] 文档 Ask 入口改为打开/创建文档绑定临时会话（标准 §1–§3）：`sessionKind:"temp"`，`SessionMeta` 末尾追加 `boundTarget`（`type:"doc"`、规范化路径、设备、文档名、选区快照、`params:{shortDocMaxChars:8000, selectionWindowChars:1000}`、项目）；`POST /api/sessions` 可指定 `sessionKind` 与 `boundTarget`，缺省命名 `boundTarget.displaySessionName` =「问 · 文件名」；自动标题守卫 `meta.boundTarget.isEmpty`；已有未删除绑定会话则进入并更新 anchor。验收：`CATS-SCN-001`、`CATS-SCN-003`。
  - 实现：`src/main/scala/nebflow/shared/BoundTarget.scala`、`src/main/scala/nebflow/shared/SessionMeta.scala`、`src/main/scala/nebflow/core/SessionStore.scala`（`updateSessionBoundTarget`）、`src/main/scala/nebflow/gateway/SessionRoutes.scala`、`src/main/scala/nebflow/llm/decision/SessionAutoTitleLeg.scala`、`src/main/resources/web/js/boundDocAsk.js`、`src/main/resources/web/js/botMode.js`。
  - 证据：`SessionMetaBoundTargetSpec`（6 例）、`tests/bound-doc-ask-diff-edit.spec.mjs` 桌面首例（POST body 断言 / 复用不重复建会话 / anchor 更新）、`desktop-light-bound-chip.png`、`mobile-light-bound-chat.png`。
- [x] 主会话列表过滤带 `boundTarget` 的临时会话（`messages.js` `getBotAndTempSessions` `!(s.sessionKind === 'temp' && s.boundTarget)`）。验收：`CATS-SCN-004`。
  - 实现：`src/main/resources/web/js/messages.js:1400-1402`。
- [x] 会话头显示文件名与选中范围（行/页/字数）与上下文模式（整篇上下文 / 结构+选区）；点击定位文档对应位置并高亮（复用 `canvas.js` `tabAnchor`/`findFileTabPane`、`markdown.js` `applyJumpAnchor` 的 selection/range 分支）。验收：`CATS-SCN-002`。
  - 实现：`src/main/resources/web/js/boundSessionChrome.js`、`src/main/resources/web/css/boundDoc.css`、`src/main/resources/web/js/boundDocAsk.js`（`formatAnchorRange`/`goToBoundDocument`）、`src/main/resources/web/js/viewers/markdown.js:201-212`。
  - 证据：`tests/bound-doc-ask-diff-edit.spec.mjs` 桌面首例（chip `guide.md` + `选区 11 字`；调 `boundTargetUpdated` 后显示 `整篇上下文`/`结构+选区`；点 chip 后 `.nf-jump-flash` 命中）、`desktop-light-bound-chip.png`、`desktop-dark-bound-chip.png`、`desktop-light-short-context.png`、`desktop-light-long-context.png`、`desktop-dark-short-context.png`、`mobile-light-bound-chat.png`、`mobile-dark-bound-chat.png`。
- [x] 上下文按裁定 1 与标准 §6 文档类：≤8000 字符首问带整篇正文；>8000 字符只带标题结构 + 选区附近片段（`selectionWindowChars` 默认 1000 上限 2000）+「其余按需 Read/Grep」说明；不整篇注入长文档；同一会话不重复注入；选区变化下一条消息附新片段并更新 `boundTarget.anchor`；切换文档进入该文档自己的会话。验收：`CATS-SCN-005`、`CATS-SCN-006`。
  - 实现：`src/main/scala/nebflow/core/docedit/BoundDocContext.scala`、`src/main/scala/nebflow/agent/AgentSessionExecution.scala`（`boundCtxResult` 注入 + `updateSessionBoundTarget` + `boundTargetUpdated` 广播）、`src/main/scala/nebflow/gateway/WsBoundTempHandlers.scala`（`boundAnchorUpdate`）。
  - 证据：`BoundDocContextSpec`（6 例：短整篇 / 长结构+选区 / 不重复注入 / PDF / 窗口上限 / 追加到最后真实用户消息）、`tests/bound-doc-ask-diff-edit.spec.mjs` 桌面/手机入口测试（表单/参数/上下文模式徽标）。
- [x] 工具与模型：临时会话工具面 + temp 模型槽/思考槽；PDF 文档额外允许 `PdfPage`；不带入旧 `ask_edit`/`ask_write`；绑定文档临时会话注入 `diff_edit` 并对绑定文档关闭普通 `Edit`/`Write`。验收：`CATS-SCN-007`、`CATS-SCN-018`。
  - 实现：`src/main/scala/nebflow/agent/AgentSessionExecution.scala`（`buildAllowedToolSet` temp 分支）、`src/main/scala/nebflow/core/docedit/BoundDocGuard.scala`、`src/main/scala/nebflow/core/tools/EditTool.scala`、`src/main/scala/nebflow/core/tools/WriteTool.scala`、`src/main/scala/nebflow/core/tools/registry.scala`。
  - 证据：`BoundTempToolFaceSpec`（5 例：注册 / 绑定 doc 授予 diff_edit 并关闭 Edit/Write / PDF 加 PdfPage / 未绑定 temp 保持原面 / 主会话与 ask 不授予）、`DocEditToolSpec`（`ordinary Edit and Write are closed...`、`remains available in a non-bound context`）。
- [x] 布局：桌面并排（文档留在画布，聊天栏切会话）；窄窗文档浮层进入问答时收起，不遮输入框。验收：`CATS-SCN-010`、`CATS-SCN-012`。
  - 实现：`src/main/resources/web/js/boundDocAsk.js`（`collapseNarrowOverlay`）、`src/main/resources/web/js/canvas.js`（`findFileTabPane`）。
  - 证据：`tests/bound-doc-ask-diff-edit.spec.mjs` 桌面首例（`canvas-open` true / `canvas-overlay` false）与窄窗例（`canvas-overlay`/`canvas-open` 均移除，面板宽 ≤2 / opacity 0，输入框可见且不与面板相交）。
- [x] 引用定位：回答中文档引用 chip 由主聊天渲染层呈现，点击回到原文锚点并高亮；锚点不存在时给出提示。验收：`CATS-SCN-013`。
  - 实现：复用 `reference.js` `jumpRef` / `canvas.js` `openWorkspaceItem` anchor 消费 / `markdown.js` `applyJumpAnchor`（新增 selection/range 分支 `:201-212`）；会话头 chip 走同一 `workspace-open-item` 锚点通道（桌面首例断言 `.nf-jump-flash`）。
- [x] 入口改道：文档 Ask 入口不再触发旧问答面板；记事本（note）功能保留可用；开关 `features.askBoundTemp`（默认 ON，`window.__NF_ASK_BOUND_TEMP__` 可覆盖）关闭时回旧问答面板。验收：`CATS-SCN-014`。
  - 实现：`src/main/resources/web/js/featureFlags.js:188-198`、`src/main/resources/web/js/askDock.js:850-866`、`src/main/resources/web/js/boundDocAsk.js`。
  - 证据：`tests/bound-doc-ask-diff-edit.spec.mjs`「flag off」例（不建绑定会话、`.ask-fab.open` + `.ask-dock:not(.closed)` 可见）、`desktop-light-flag-off-legacy-panel.png`。
- [x] 窄窗/手机：点 Ask 一步进入绑定临时会话聊天页；会话头 chip 一步回到原 canvas 页与原标签。验收：`CATS-SCN-011`。
  - 实现：`src/main/resources/web/js/boundDocAsk.js`（`goToBoundDocument` + `nf:canvas-open-intent`）、`src/main/resources/web/js/boundSessionChrome.js`（移动端挂 `.g2-chat-head` + `pointer-events:auto`）。
  - 证据：`tests/bound-doc-ask-diff-edit.spec.mjs` 手机例（390×844 isMobile/hasTouch：nav top `canvas → chat → canvas`，chip 唯一且在 `.g2-chat-head`，再次点 Ask 不新建会话）、`mobile-light-bound-chat.png`、`mobile-dark-bound-chat.png`、`mobile-light-back-to-doc.png`、`mobile-dark-back-to-doc.png`。
- [x] 按文档聚合历史：按规范化路径列出该文档全部绑定临时会话（最近活动倒序，显示时间、首问摘要、轮次数）；入口 = 文档 Ask 次级动作（contextmenu/长按）+ 会话头文档 chip 下拉。验收：`CATS-SCN-008`、`CATS-SCN-009`。
  - 实现：`src/main/scala/nebflow/core/docedit/BoundSessionHistory.scala`、`src/main/scala/nebflow/gateway/WsBoundTempHandlers.scala`（`boundDocHistory`）、`src/main/resources/web/js/boundSessionChrome.js`（下拉 + popover）、`src/main/resources/web/js/askDock.js:867-895`、`src/main/resources/web/js/boundDocAsk.js`（`getDocHistory`）。
  - 证据：`BoundSessionHistorySpec`（4 例）、`tests/bound-doc-ask-diff-edit.spec.mjs`「per-document history」例（chip 下拉请求 `boundDocHistory`、2 行渲染、点击进入 `bound-older`；fab contextmenu 打开 popover）、`desktop-light-history-dropdown.png`。
- [x] 旧 Ask 历史只读保留核对（裁定 3）：旧会话文件、`.ui.json`、`<dataRoot>/ask/index.json` 原样可读、不导入、界面不列旧问答。本批未触碰、未迁移、未删除旧 Ask 数据。
- [ ] 在飞分支处置（裁定 4，由 caller 登记合入）：`fix/ask-<redacted>` @ `be38bbc20` 整支合入；通用两修保留；Ask 专属两修标记为随旧面板退役删除的项（不在本批删旧码）。**本方未触碰该分支，合入由 caller 登记。**

## 第二期 · 2a diff edit（与入口改道同批上线；裁定 2 + 把关补充）

- [x] 通用 `diff_edit` 工具：输入 = 目标文档（`device` + 规范化路径，须等于会话 `boundTarget.ref`/`device`）与修改集合（`oldText`→`newText`，可带 label/anchor）；输出 = 差异块（块 id、范围、删除行、新增行、reviewId）与审阅入口；调用不直接写盘，进入待审阅态并通过 WS `diffEditPending` 推送；拉取 `diffEditState`。验收：`CATS-SCN-017`。
  - 实现：`src/main/scala/nebflow/core/docedit/DiffEditTool.scala`、`src/main/scala/nebflow/core/docedit/DocEditReviews.scala`、`src/main/scala/nebflow/core/docedit/DocEditAudit.scala`（`<dataRoot>/docedit/audit.jsonl`、可测试注入目标）、`src/main/scala/nebflow/core/docedit/DocPathBoundary.scala`。
  - 证据：`DocEditToolSpec`（`diff_edit proposes diff blocks and a review id without writing the document`、`propose rejects non-unique / missing / identical / empty oldText blocks`、`propose rejects overlapping blocks`）。
- [x] 工具与审阅记录迁移/重做：按文档绑定权限的 `DocEditReviews`（propose/accept/reject/dismiss；接受合并写盘原子替换；外部修改 stale 检查拒绝并提示；审阅落盘与审计）；新内联审阅组件挂 Canvas 文档页。旧 `AskEditReviews.scala`/`AskEditTools.scala`/`askEditReview.js` 保留至第三期删除。
  - 实现：`src/main/scala/nebflow/gateway/WsDiffEditHandlers.scala`（`diffEditState`/`diffEditAccept`/`diffEditReject`/`diffEditDismiss`，授权校验 temp+doc 绑定）、`src/main/resources/web/js/diffEditReview.js`（消费 `diffEditPending`/`diffEditState`/`diffEditResolved`，逐块/全部接受拒绝，部分接受后刷新文档）、`src/main/resources/web/css/boundDoc.css`。
  - 证据：`DocEditToolSpec`（逐块接受/拒绝、全部接受、全部拒绝、外部修改、pending 阻塞第二次提案、审计）。
- [x] 权限：仅 `sessionKind=="temp"` 且 `boundTarget.type=="doc"` 且指向该文档的会话可见并可调用；主会话、其他普通 temp 会话、其他文档绑定会话均不提供且调用拒绝（`DIFF_EDIT_FORBIDDEN` / `NO_BINDING` / `PATH_MISMATCH` / `DEVICE_MISMATCH`）；WS 帧对未授权会话返回 error / state null。验收：`CATS-SCN-016`。
  - 实现：`src/main/scala/nebflow/core/docedit/BoundDocGuard.scala`、`src/main/scala/nebflow/gateway/WsDiffEditHandlers.scala`。
  - 证据：`DocEditToolSpec` 权限三例、`BoundTempToolFaceSpec`。
- [x] 审阅界面：Canvas 文档页内联显示 diff 删除/新增行，每个差异块带「接受」「拒绝」，支持全部接受/全部拒绝；接受的块写回文档并审计，拒绝不写入；外部修改时提示重新生成（`.nf-de-error`）并保留审阅；部分接受后刷新文档视图。验收：`CATS-SCN-017`。
  - 证据：`tests/bound-doc-ask-diff-edit.spec.mjs` 两个 diff edit 例（pending 内联挂载于 `.canvas-tab-pane`、逐块接受 b0 后文档刷新为 `HELLO WORLD` 且剩 b1、逐块拒绝 b1 后审阅关闭且文档保留 `- beta`、全部拒绝不改文档、全部接受两块写入、外部修改错误条）、`desktop-light-diff-pending.png`、`desktop-dark-diff-pending.png`、`desktop-light-diff-after-accept.png`、`desktop-light-diff-after-reject.png`、`desktop-light-diff-external-error.png`。
- [x] 防绕过（把关补充）：绑定文档普通 `Edit`/`Write` 在该临时会话关闭（工具面不注入，执行时 `BoundDocGuard.ordinaryWriteDenied` 按 `boundTarget.ref` 拒绝 `BOUND_DOC_WRITE_CLOSED`）；绑定文档修改只走 diff edit。验收：`CATS-SCN-018`。
  - 证据：`DocEditToolSpec`（`ordinary Edit and Write are closed for the bound document in the bound temp session`、`ordinary Edit/Write remains available in a non-bound context`）、`BoundTempToolFaceSpec`。
- [x] 同批上线（作者折入裁定）：不设第一期只读空窗；绑定契约、diff edit、Ask 入口改道一次切换；旧改文档能力保留至切换时刻。验收对应 `CATS-SCN-019`（已改写为同批口径）。
- [x] 第二期回归：旧编辑面板/旧 Ask 代码仍不删除（留第三期）；新路径回归全绿。

## 第二期 · 2b 好找（口径 3c / 3d；裁定 3）

- [x] 按文档聚合历史（见第一期历史条）。
- [x] 手机端：点 Ask 一步进入文档绑定临时会话聊天页；会话头「返回文档」一步回到原 canvas 页与原标签。验收：`CATS-SCN-011`。
  - 证据：`tests/bound-doc-ask-diff-edit.spec.mjs` 手机例 + `mobile-light-bound-chat.png`、`mobile-dark-bound-chat.png`、`mobile-light-back-to-doc.png`、`mobile-dark-back-to-doc.png`。
- [x] 旧 Ask 历史只读保留核对（裁定 3）：本批未改旧 Ask 数据与界面入口；旧问答在文档入口不再被触发，旧历史界面不列。

## 第三期 · 瘦身（未开始；本批不删旧码）

- [ ] 删除 Ask 面板 ask 部分（`askDock.js` ask 段；记事本拆出独立模块保留）、`askTurnState.js`、`askSid.js`；旧 `askEditReview.js` 在文档内联审阅组件迁移验收后删除。
- [ ] 删除 ask 专属后端：`WsAskHandlers.scala` 的 ask 帧（保留 `askNote*`）、`core/ask` 的绑定/组装/Bash 护栏/路径边界/写审计；旧 `AskEditReviews.scala` / `AskEditTools.scala` 在通用 diff edit 迁移验收后删除；抽取可问面白名单与工作目录解析。
- [ ] 删除 `ask.css` 的 ask dock 专属段（保留 note 与 selection-dock）；移除 `ws.js` 的 `ask-` 会话拦截面。
- [ ] 退役对应门禁与面板专属测试（同步 `scripts/run-checks.mjs`），补文档绑定临时会话、上下文、历史聚合与 diff edit 测试。
- [ ] 在飞分支 Ask 专属两修随旧面板退役一起删（`AskGatewayServices` 组装冷却、`WsAskHandlers` `askOpen` 取末尾 200 条）；通用两修不在删除范围。
- [ ] 第三期人工回归：四承诺（口径 3a–3d）、裁定 1–5 与把关补充逐条核对，旧 Ask 文件只读核对，diff edit 权限与防绕过核对。

## 同批新增文件/测试清单（供交回核对）

- 后端新增：`BoundTarget.scala`、`core/docedit/{DocEditAudit,DocPathBoundary,DocEditReviews,BoundDocGuard,DiffEditTool,BoundDocContext,BoundSessionHistory}.scala`、`gateway/WsDiffEditHandlers.scala`、`gateway/WsBoundTempHandlers.scala`。
- 后端修改：`SessionMeta.scala`、`SessionStore.scala`、`SessionService.scala`、`SessionRoutes.scala`、`SessionAutoTitleLeg.scala`、`AgentSessionExecution.scala`、`tools/types.scala`、`EditTool.scala`、`WriteTool.scala`、`tools/registry.scala`、`WsDispatch.scala`。
- 前端新增：`boundDocAsk.js`、`boundSessionChrome.js`、`diffEditReview.js`、`css/boundDoc.css`、`tests/bound-doc-ask-diff-edit.spec.mjs`。
- 前端修改：`index.html`、`featureFlags.js`、`botMode.js`、`messages.js`、`ws.js`、`main.js`、`askDock.js`、`canvas.js`、`viewers/markdown.js`。
- 后端测试：`DocEditToolSpec`、`BoundDocContextSpec`、`BoundSessionHistorySpec`、`SessionMetaBoundTargetSpec`、`BoundTempToolFaceSpec`。
