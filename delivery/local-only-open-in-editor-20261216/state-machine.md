# state-machine — 打开工作区入口状态（local-only-open-in-editor-20261216）

## Before（feat/base @ f2338de4）

前端只按 `p.local === false || isMobileLayer()` 决定是否渲染整枚入口；服务端开放接口无「本机控制台」判据。
本地编辑器入口对任何来源（LAN / 中继）的桌面浏览器都显示；手机层连内置入口也消失。

```mermaid
stateDiagram-v2
    [*] --> ProjectCard
    ProjectCard --> Hidden: p.local === false 或 手机层
    ProjectCard --> FullSplit: 桌面 且 p.local !== false
    note right of FullSplit
        before: 任何来源（LAN / 中继 / 公网）的桌面浏览器
        都显示 内置 + 下拉 caret（本地应用入口）
        服务端探测/启动接口无来源门（谁都能 POST）
    end note
    FullSplit --> DetectLocalApps: 点 caret
    DetectLocalApps --> LaunchLocalApp: POST open-in-app
    Hidden --> [*]
    LaunchLocalApp --> [*]
```

## After

新增单点判据 `LocalConsole.isLocal(req)`（环回 socket ∧ 非中继隧道标记）+ 能力标记 `GET /api/console-origin`；
前端按标记渲染：非本机/手机层只剩 `.is-builtin-only`（内置浏览器打开），桌面本机仍是 FullSplit。
服务端在 6 个本地应用接口前加同一判据：非本机 403 `local-console-only`、不探测不启动。

```mermaid
stateDiagram-v2
    [*] --> ProjectCard
    ProjectCard --> Hidden: p.local === false（不变）
    ProjectCard --> AwaitOrigin: 桌面 且 p.local !== false
    AwaitOrigin --> FullSplit: local === true（真实环回且无隧道标记）
    AwaitOrigin --> BuiltinOnly: local === false（LAN / 中继 / 探测失败）
    ProjectCard --> BuiltinOnly: 手机层（本机/非本机都只留内置）
    BuiltinOnly --> OpenInBuiltinBrowser: 点击 内置（openExplorerAt，无 POST）
    FullSplit --> DetectLocalApps: 点 caret
    DetectLocalApps --> Blocked403: 非本机直接调用探测/启动接口
    DetectLocalApps --> LaunchLocalApp: 本机 POST open-in-app（服务端门放行）
    Blocked403 --> [*]
    OpenInBuiltinBrowser --> [*]
    LaunchLocalApp --> [*]

    note right of BuiltinOnly
        after: 卡片只渲染 .project-open-split.is-builtin-only
        （无 caret；持久化旧编辑器偏好被忽略）
        Office 外壳非本机直接 split.remove()
    end note
```

## 未变状态（unchanged states）

- `p.local === false`（跨设备项目）：仍整枚不渲染（`showWorkspaceOpen = p.local !== false`）。
- 桌面本机（`local: true`）且非手机层：FullSplit 显示 caret，下拉菜单 / 探测 / 启动路径不变。
- `RevealPathRoutes`（`/api/reveal-path`）不在本次范围，状态不变。
