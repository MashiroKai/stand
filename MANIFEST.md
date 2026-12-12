# Worktree Manifest — editor-auto-detect-20261212

- Branch: `fix/editor-auto-detect-20261212`
- Base: `437710ecc` (local `feat/base`), worktree `task-4659-fa8e1042`
- Task: 项目卡「打开方式」下拉改为**自动检测本机已安装编辑器**（作者原话：「这个选择编辑器打开应该自动检测而不是用户指定。」）
- Scope: 后端跨平台编辑器探测（Windows/macOS/Linux 候选表 + PATH 加固 + JetBrains Toolbox/独立安装 + 去重 + TTL 缓存 + `?refresh=1`）+ 前端下拉直接列出探测项、手输路径区退役、空态 + 「重新检测」+ 三平台单测与 Playwright 合同。**不合入 `feat/base`（本批红线），未 push。**

## 根因（漏检成因）

旧 `ProjectOpenApps.detect()` 在 Windows 上**只查 `PATH`**（`onPath("code.cmd")` / `onPath("cursor.cmd")` /
`onPath("wt.exe")`；`ProjectOpenApps.scala@437710ecc:239-245`）。VS Code / Cursor / Windsurf / Trae /
Sublime / Notepad++ / JetBrains 的安装器默认**不写 PATH**（VS Code 用户版落在
`%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe`，Cursor 落在 `%LOCALAPPDATA%\Programs\cursor\Cursor.exe`），
因此探测结果近乎为空，下拉只剩「内置」，用户只能手输可执行文件路径。前端侧的
「选择其他编辑器…」+「输入本机编辑器可执行文件路径」表单是这条漏检的绕行方案。

## Modified / Added Files

### Backend（`src/main/scala/nebflow/gateway/`）
- `ProjectOpenApps.scala` (+400/−30):
  - `App` 增补 `kind/path/source`（`ProjectOpenApps.scala:15-24`）；探测面 `Probe`（`:248-263`，`RealProbe` 为唯一生产实现）
  - `HostOs` + `hostOs()`（`:265-283`）、`expandTemplate()` 模板展开（`:289-297`，缺环境变量即整条作废）
  - 编辑器家族表 `editors`（`:311-423`：VS Code / VS Code Insiders / Cursor / Windsurf / Trae / Antigravity / Zed / ZCode / Sublime Text / Notepad++，含 Windows 安装目录、PATH 名、mac `.app`、Linux bin）
  - JetBrains 家族 `jetbrainsProducts`（`:424-436`）与 `jetbrainsWindows()`（Toolbox `scripts\<ide>.cmd` + `%ProgramFiles%\JetBrains\*\bin\<ide>64.exe`）
  - `systemEntries()`（`:529-568`）保留文件管理器/终端（Windows 增 `%SYSTEMROOT%\explorer.exe` 直连回落）
  - `detectEditors()`（`:571-579`）+ `dedupe()`（按 `toRealPath` 归一、Windows 忽略大小写去重）
  - `detect(force)`（`:587-604`）60s TTL 缓存 + `clearDetectionCache()`；`appsJson()`（`:607-621`）为 API 返回结构单源
  - 零子进程：不调 `reg.exe`/`where.exe`（无控制台窗口闪烁），全程文件系统探测
- `ProjectsRoutes.scala` (+6/−6):`GET /api/project-open-apps` 支持 `?refresh=1` 并复用 `appsJson`（`:87-91`）；
  `POST open-in-app` 删除 `custom`/`customPath` 第二解析分支（`:118-133`，id 必须来自探测结果）

### Frontend
- `src/main/resources/web/js/projectTab.js` (+85/−126):`fetchInstalledOpenApps()`（`:1408`）、
  `buildProjectOpenAppItem()`（`:1424`）、`showProjectOpenMenu()`（`:1456`）改为「内置 + 探测项 + 重新检测」，
  空态 `.project-open-empty` + `[data-rescan-open-apps]`（`:1472-1490`）；退役手输路径表单、
  `shortEditorLabel`、`customPath` 偏好字段；旧 `custom` 偏好在 `loadSelectedProjectApp()` 回落「内置」（`:1313`）
- `src/main/resources/web/css/projectPanel.css` (+30):`.project-open-empty*` / `.project-open-rescan`（`:261-287`）
  （`.project-custom-editor-*` 保留——`viewers/officeShell.js` 的 Office 面板仍复用同一族样式）

### Tests
- `src/test/scala/nebflow/gateway/ProjectOpenAppsSpec.scala` (+194/−4)：假文件系统 `FakeProbe`，覆盖
  Windows 安装目录探测、PATH shim（`cmd /c`）、不存在路径过滤、同一真实路径去重、mac `.app`/Linux bin、
  JetBrains Toolbox/独立安装、`HostOs` 分类与模板展开严格性、`appsJson` 结构、宿主实探测的缓存/刷新/不编造
- `tests/project-open-detect.spec.mjs`（新增）：D1 自动检测列表 / D2 手输路径区不存在 / D3 点选即打开并持久化 /
  D4 空态 + `?refresh=1` 重新检测 / D5 旧 `custom` 偏好回落（浅/深双主题 + 截图）
- `tests/panel-restructure.spec.mjs`（+45/−26）：真实例 e2e 的「打开方式」腿改判自动检测（无手输区、含重新检测入口、
  点选探测项 200 + 持久化）

## Verification

- `sbt -batch "testOnly nebflow.gateway.ProjectOpenAppsSpec"`：**12 passed / 0 failed**（`Total 12`）。
- `sbt -batch scalafmtCheckAll`：**PASS**（无 `isn't formatted properly` 输出）。
- `npm run build`：**OK**（assets/app-GQBVGFE5.js、294 lazy chunks、61 css）。
- `node tests/project-open-detect.spec.mjs`：**33 pass / 0 fail**（浅/深 × D1–D3 + D4 + D5）。
- `node tests/project-open-contract.test.mjs`：**PASS**（浅/深各 20 次迭代的菜单元数据不变）。
- `node tests/panel-restructure.spec.mjs`（隔离实例，真后端）：**25/25 passed，exit 0**；其中打开方式腿
  真机探测结果 = `file-manager`(system) + `zcode`(editor)，点选 ZCode 得 200 + 持久化 `{"id":"zcode"}`。
  该 spec 的 `.cq-inline-notice` 等待改为 `state:'attached'`（行内提示已由 canvasNotify 统一接管并隐藏为
  toast；同一断言在未改动的基线 worktree@437710ecc 上同样超时，非本批回归）。
- 门禁：`check-dropdown.mjs` PASS / `check-ui-kit.mjs` PASS / `check-css-structure.mjs` PASS /
  `check-selector-standard.mjs` PASS / `check-no-hover-radius-morph.mjs` PASS / `check-js-types.mjs` exit 0。

## Evidence

- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-light.png`（卡片 + 下拉，亮色）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-dark.png`（暗色）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-menu-light.png` / `-menu-dark.png`（下拉本体）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-empty.png`（空态 + 重新检测）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-realhost-light.png`
  （**真后端 + 真机探测**：隔离实例上本机实检结果 `File manager` + `ZCode`）
