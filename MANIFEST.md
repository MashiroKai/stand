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
- `src/main/resources/web/js/openAppIcons.js`（新增，+131）：**各编辑器专属标志的单源**（`EDITOR_ICONS`
  `:55-121` 覆盖 VS Code/Insiders/Cursor/Windsurf/Trae/Antigravity/Zed/ZCode/Sublime/Notepad++/JetBrains 十字家；
  `openAppIconSvg()` `:123-129` 对 builtin/file-manager 出文件夹面、terminal 出终端面、未登记 id 回落
  `GENERIC_SVG` `:51`；VS Code 用的是官方 24 网格标志路径等比缩放进方块，不重画）。零依赖叶子模块、
  零外网请求、零运行时解码。
- `src/main/resources/web/js/projectTab.js`：`fetchInstalledOpenApps()`（`:1402`，固定 `?refresh=1`，每次打开
  下拉即静默重探）、`buildProjectOpenAppItem()`（`:1420`，首列改 `openAppIconSvg(app.id)`，真实应用图标 URL 仍优先）、
  `showProjectOpenMenu()`（`:1451`，**已删除「重新检测」按钮与分隔线**）、空态单行文案（`:1466-1472`）、
  已选编辑器在卡片按钮上沿用同一标志（`:1367-1376`）；退役手输路径表单、`shortEditorLabel`、`customPath`
  偏好字段；旧 `custom` 偏好在 `loadSelectedProjectApp()` 回落「内置」（`:1313`）
- `src/main/resources/web/css/projectPanel.css`：`.project-open-empty` 收敛为单行提示（`:259-267`）；
  删除 `.project-open-empty-title` / `-hint` / `.project-open-rescan*` 三条已死规则
  （`.project-custom-editor-*` 保留——`viewers/officeShell.js` 的 Office 面板仍复用同一族样式）。

### Tests
- `src/test/scala/nebflow/gateway/ProjectOpenAppsSpec.scala` (+194/−4)：假文件系统 `FakeProbe`，覆盖
  Windows 安装目录探测、PATH shim（`cmd /c`）、不存在路径过滤、同一真实路径去重、mac `.app`/Linux bin、
  JetBrains Toolbox/独立安装、`HostOs` 分类与模板展开严格性、`appsJson` 结构、宿主实探测的缓存/刷新/不编造
- `tests/project-open-detect.spec.mjs`（新增）：D1 自动检测列表 + 无「重新检测」按钮 + 打开即静默重探 /
  D2 手输路径区不存在 / D3 点选即打开、持久化、按钮沿用同一标志 / D4 单行空态（无按钮）+ 重开即刷新 /
  D5 旧 `custom` 偏好回落 / D6 **每个编辑器各自专属图标、互不相同、未知回落通用面**（浅/深双主题 + 截图）。
  未知 id 也走断言（`future-editor` → `generic`），防「新编辑器借别人家标志」。
- `tests/panel-restructure.spec.mjs`（+70/−30）：真实例 e2e 的「打开方式」腿改判自动检测（无手输区、
  无「重新检测」按钮、内置仍是文件夹图标、探测项各有专属图标、点选探测项 200 + 持久化）。

## Verification

- `sbt -batch "testOnly nebflow.gateway.ProjectOpenAppsSpec"`：**12 passed / 0 failed**（`Total 12`）。
- `sbt -batch scalafmtCheckAll`：**PASS**（无 `isn't formatted properly` 输出）。
- `npm run build`：**exit 0**（385 js sources、298 registered outputs、61 css；新增 openAppIcons.js 已在图内）。
- `node tests/project-open-detect.spec.mjs`：**49 pass / 0 fail**（浅/深 × D1–D3 + D6 + D4 + D5）。
- `node tests/project-open-contract.test.mjs`：**PASS**（浅/深各 20 次迭代的菜单元数据不变）。
- `node tests/panel-restructure.spec.mjs`（隔离实例，真后端）：**28/28 passed，exit 0**；其中打开方式腿
  真机探测结果 = `file-manager`(folder) + `zcode`(zcode)，点选 ZCode 得 200 + 持久化 `{"id":"zcode"}`。
  该 spec 的 `.cq-inline-notice` 等待改为 `state:'attached'`（行内提示已由 canvasNotify 统一接管并隐藏为
  toast；同一断言在未改动的基线 worktree@437710ecc 上同样超时，非本批回归）。
- 门禁：`check-dropdown.mjs` PASS / `check-ui-kit.mjs` PASS / `check-css-structure.mjs` PASS /
  `check-selector-standard.mjs` PASS / `check-no-hover-radius-morph.mjs` PASS / `check-js-types.mjs` exit 0。

## Evidence

- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-light.png`（卡片 + 下拉，亮色）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-dark.png`（暗色）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-menu-light.png` / `-menu-dark.png`（下拉本体）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-empty.png`（空态单行提示，无按钮）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-{light,dark}-chosen.png`
  （已选编辑器在卡片按钮上沿用同一专属标志）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\open-app-icons-{light,dark}.png`
  （全部编辑器标志的 16px / 48px 对照图，暗/亮两版）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-realhost-light.png`
  （**真后端 + 真机探测**：隔离实例上本机实检结果 `File manager` + `ZCode`，各自带专属标志）
