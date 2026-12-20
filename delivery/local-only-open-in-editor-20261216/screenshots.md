# screenshots — 「用其他编辑器打开」只在本机控制台显示（local-only-open-in-editor-20261216）

## Viewport

- `before.png` / `after.png`：**1280×844**（桌面，浅色档）。
- `before-mobile.png` / `after-mobile.png`：**390×844**（手机层 `body.mobile-layer`，浅色档）。
- 隔离实例实拍（证据，不入库）同为 1280×844 与 390×844：见下方路径。

## Scenario

同一场景：Project 页签 → `Example` 项目卡（`/api/console-origin` 返回 `local:false`，即从非本机来源打开控制台）。

- **before.png**（feat/base @ f2338de4）：桌面项目卡显示 `project-open-split`（内置 + 下拉 caret ▾），
  本地编辑器入口对非本机来源仍然出现（probe：`hasCaret:true, builtinOnly:false`）。
- **after.png**：桌面项目卡只显示 `project-open-split is-builtin-only`「内置」主按钮，
  无 caret、无下拉菜单（probe：`hasCaret:false, builtinOnly:true`）。
- **before-mobile.png**：手机 390×844 在 `local:false` 下整枚入口被 `hideOpenWorkspace` 藏掉（无 split，内置入口也没有）。
- **after-mobile.png**：手机 390×844 仅显示 `.project-open-split.is-builtin-only`「内置」一枚（作者令「只能使用内置浏览器打开」）。

隔离实例实拍（真实引擎 + 真实登录链，四个状态；证据目录
`D:/stand/stand/.stand/tmp/local-only-open-in-editor-20261216/evidence/`）：

| 文件 | 来源 | `/api/console-origin` | 项目卡探针 |
| --- | --- | --- | --- |
| `desktop-local-1280x844.png` | http://127.0.0.1:{port}（真实回环） | `{"local":true}` | split 无 `is-builtin-only`，label=内置，`hasCaret:true`（caret 可见） |
| `desktop-nonlocal-1280x844.png` | http://100.65.27.162:{port}（WLAN 地址，非环回） | `{"local":false}` | split `is-builtin-only`，label=内置，`hasCaret:false` |
| `mobile-local-390x844.png` | http://127.0.0.1:{port} + 390×844 | `{"local":true}` | `is-builtin-only`，label=内置，`hasCaret:false`（手机层只留内置） |
| `mobile-nonlocal-390x844.png` | http://100.65.27.162:{port} + 390×844 | `{"local":false}` | `is-builtin-only`，label=内置，`hasCaret:false` |

说明：非本机实拍的登录用 file Bearer 头（`context.setExtraHTTPHeaders({Authorization: Bearer …})`），
因为 `?ticket=` 铸出的 `local-ticket` 会话按设计只在环回腿有效（`GatewayAuth.localTicketOnLeg`），
从 WLAN 地址重放本就会被拒；页面读取到的 `local:false` 由服务端按真实 `remoteAddr=100.65.27.162` 计算。
隔离实例回收自证：`ps` 无该实例 home 进程、`netstat` 端口无 LISTEN、临时根已删，宿主端口命中
`hostHits:[0,0]`（末次实拍后 harness `rmSync` 曾因 `delegates.db` EBUSY 失败，确认进程已退后手工删除
临时根；如实读数见 `evidence/close-proof.json` 与 `evidence/capture-readings.json`）。

## Fixture or command

- before/after 交付图：`scripts/lib/visual-harness.mjs` 零端口 `page.route` 打桩（与 `tests/local-only-open-in-editor.spec.mjs` 同夹具）：
  `/api/projects` = `{projects:[{name:'Example',workspace:'D:/projects/Example',description:'Example workspace',local:true}]}`、
  `/api/console-origin` = `{local:false}`、`/api/project-open-apps` = `{apps:[file-manager, vscode]}`、`/api/canvas-writer`、`/api/canvas-tabs`。
  before 树 = `git archive f2338de4 src/main/resources/web`（`NEBFLOW_WEB_ROOT=D:/stand-tmp/lo-base-web-src/src/main/resources/web`），
  after 树 = 当前分支 `src/main/resources/web`；命令 `NEBFLOW_WEB_ROOT=<tree> node D:/stand-tmp/lo-delivery-shot.mjs <outDir> before|after`。
- 隔离实例四态实拍：`node D:/stand-tmp/lo-capture.mjs`（`startIsolatedInstance({tag:'lo-evidence', seedFromHost:false})`
  + `openIsolatedBrowser`，隔离 home 写 `projects/Example/project.json` 指向临时 workspace；桌面走
  `import('/js/projectTab.js').openProjectsTab()`，手机走真实 dock 入口「工作台 → 项目」）。
- 行为用例：`node tests/local-only-open-in-editor.spec.mjs`（L1–L4 全 PASS）、`node tests/project-open-detect.spec.mjs`（58 pass / 0 fail）、
  `node tests/project-open-contract.test.mjs`（light/dark 20 iterations PASS）。
