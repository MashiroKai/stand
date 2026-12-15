# changes — 「用其他编辑器打开」只在本机控制台显示（local-only-open-in-editor-20261216）

## What

作者令（2026-12-16 01:27）：「我们的项目现在不是可以在其他编辑器打开吗？这个功能应该只有在本机时才会显示。
因为如果在其他电脑上打开控制台，在本地编辑器打开是没有意义的，只能使用内置浏览器打开」。

1. **单一「本机控制台」判据（引擎侧，客户端不可伪造）**
   - `src/main/scala/nebflow/gateway/LocalConsole.scala:38-39`：
     `isLocal(req) = LoopbackLeg.isLoopback(req) && !TunnelOriginMark.isMarked(req)`。
     - `LoopbackLeg.isLoopback`（`src/main/scala/nebflow/gateway/LoopbackLeg.scala:33-34`）：`req.remoteAddr`
       归一（含 v4-mapped）后 ∈ {127.0.0.1, ::1}；`remoteAddr=None`（中继 HTTP 隧道桥进程内请求）判非本机。
     - `TunnelOriginMark.isMarked`（`src/main/scala/nebflow/shared/TunnelOriginMark.scala:69-73`）：
       中继 WS 隧道腿虽真拨环回 socket，但桥注入进程自签标记头 ⇒ 判非本机。
     - 因此：直连本机（127.0.0.1 / localhost / ::1）= 本机；中继（HTTP/WS 两腿）、局域网/公网直连
       （另一台电脑/手机）= 非本机；保守边界：本机浏览器经中继未走近路直连也按非本机处理。
   - 稳定拒绝载荷：`code = "local-console-only"`、`error = "Only available from the local console"`，
     HTTP 403 JSON（`LocalConsole.scala:41-50`）。
2. **能力标记端点** `GET /api/console-origin` → `{"local": bool}`（需鉴权、只读无副作用）
   - `LocalConsole.scala:52-59`，挂载 `RestApiRoutes.scala:111`。
   - 前端单点读取：`src/main/resources/web/js/localConsole.js:11-52`（模块单飞 + 4s 超时 + 失败/非 2xx ⇒ 非本机）。
3. **服务端动作门（非本机 403 且不执行任何探测/进程启动）**
   - 项目域（`ProjectsRoutes.scala`）：
     - `GET /api/project-open-apps`（:87-95）、`GET /api/project-open-apps/:id/icon`（:98-121）、
       `POST /api/projects/:name/open-in-app`（:125-130，门在 `req.as[Json]` 之前：不读 body、不探测、不启动）。
   - Office 域（`NfOfficeRoutes.scala`）：
     - `GET /api/office-open-apps`（:521-523）、`GET /api/office-open-apps/:id/icon`（:535-537）、
       `POST /api/office/open-in-app`（:560-563，门在读 body 之前）。
4. **前端隐藏入口（隐藏，不是置灰；保留内置浏览器打开）**
   - 项目卡（`src/main/resources/web/js/projectTab.js`）：
     - 渲染前先取能力标记（:751）；卡片判定 `showLocalApps = showWorkspaceOpen && isLocalConsole() && !isMobileLayer()`（:1165-1166）；
       `showLocalApps` 为假时输出 `.project-open-split.is-builtin-only` 且**不渲染 caret 下拉按钮**（:1191-1197）。
     - `updateProjectOpenSplit` 对 `is-builtin-only` 强制显示「内置」+ 内置图标，忽略 localStorage 里持久化的旧编辑器偏好（:1370-1390）。
     - 动作兜底：`openWorkspaceWithSelection` 非本机只走 `openExplorerAt`（内置浏览器），绝不 POST `open-in-app`（:1397-1400）；
       `showProjectOpenMenu` 在非本机/手机层直接返回（:1541）。
   - Office 外壳（`src/main/resources/web/js/viewers/officeShell.js`）：
     - 标记到达前 `split` 先隐身（:169-172）；非本机 `split.remove()` 且不探测/不调用本地应用（:336-343）；
       `launchExternal` 在未放行时直接返回（:218）。
   - 手机层（`src/main/resources/web/css/mobileLayer.css:536-540`）：
     - `body.mobile-layer .project-open-split:not(.is-builtin-only)` 隐藏 ⇒ 手机层保留「内置浏览器打开」一枚，本地编辑器入口不出现。
   - 既有 `p.local === false`（跨设备项目）行为不变：仍整枚不渲染（`showWorkspaceOpen`）。
5. **测试**
   - 新增 `src/test/scala/nebflow/gateway/LocalConsoleRoutesSpec.scala:119-237`（判据矩阵、`/api/console-origin` 四来源、
     项目域动作门：本机 200 / 越界 400，LAN、remote-less、隧道标记 403 code=local-console-only，LAN icon 403）。
   - 扩展 `src/test/scala/nebflow/gateway/nf/NfOfficeRoutesSpec.scala:379`（Office 域 LAN / 隧道 HTTP / 隧道标记环回 / LAN POST 均 403 且不启动）。
     该 spec 既有 `get/postJson` 显式带 `LoopbackV4`（本机控制台），保持既有本机断言不变。
   - 新增 `tests/local-only-open-in-editor.spec.mjs`（L1 桌面本机、L2 桌面非本机+旧偏好、L3 手机 390×844 本机/非本机、L4 Office 外壳）。
   - 既有项目卡/Office stub 增补 `'/api/console-origin': { local: true }`：`tests/project-open-contract.test.mjs`、
     `tests/project-open-detect.spec.mjs`、`tests/light-office-e2e.spec.mjs`。

## Why

- 作者原话：从其他电脑/手机（经 link.mystand.space 中继或局域网）打开控制台时，在「本地编辑器打开」没有意义，
  只应保留内置浏览器打开；本机控制台行为保持不变。
- 必须服务端同源门：仅前端隐藏可被直接调用接口绕过（触发宿主探测/启动本机进程）；判定必须取引擎侧不可伪造的
  连接来源（socket 对端地址 + 中继隧道标记），而不是前端 `location.hostname` / `protocol`（手机、局域网、桌面 wrapper 易误判）。
- 手机层原有 `hideOpenWorkspace = p.local === false || isMobileLayer()` 会把内置浏览器入口也藏掉；按作者「只能使用内置浏览器打开」，
  非本机与手机层统一保留 builtin-only 入口。

## Impact

- **本机控制台**：桌面本机行为不变（卡片 split 带 caret，菜单/探测/启动原路）；`/api/console-origin` = `{"local":true}`。
- **非本机控制台（LAN / 中继 / 公网）**：桌面仅余「内置」主按钮（无 caret、无菜单、无本地应用探测/启动）；
  Office 外壳移除外部打开入口；对应服务端接口一律 403 `local-console-only` 且不执行任何本机进程/编辑器启动。
- **手机 390×844**：两种来源都显示「内置浏览器打开」一枚，不显示本地编辑器入口。
- **跨设备项目 `local:false`**：既有整枚不渲染不变（无回归）。
- **未改动**：无新增文案键（locale zh/en 无改动）；`RevealPathRoutes`（`/api/reveal-path`，文件管理器定位）不在本次「编辑器打开」范围，未改；
  会话类型（主/bot/temp 会话）前端共用同一 `projectCardHtml`/`openProjectsTab` 路径，无需分支改动。
