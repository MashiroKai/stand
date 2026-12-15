# behavior — 本机 vs 非本机控制台的打开入口（local-only-open-in-editor-20261216）

## Before（feat/base @ f2338de4）

```mermaid
flowchart LR
    A[项目卡 / Office 外壳] -->|桌面 任意来源| B[内置 + 编辑器下拉入口显示]
    A -->|手机层 或 p.local=false| C[整枚入口隐藏（内置也没了）]
    B --> D[GET /api/project-open-apps\nPOST open-in-app\n无来源门]
    B --> E[GET /api/office-open-apps\nPOST office/open-in-app\n无来源门]
```

## After

```mermaid
flowchart LR
    A[项目卡 / Office 外壳] --> Q{GET /api/console-origin\nengine: Loopback ∧ !TunnelMark}
    Q -->|local=true 且桌面| B[内置 + 编辑器下拉入口显示\n（本机行为不变）]
    Q -->|local=false 或 手机层| C[仅「内置浏览器打开」\n无 caret / 菜单 / 本地应用请求]
    C --> O[openExplorerAt 内置浏览器打开\n不发 open-in-app POST]
    B -->|本机| D[GET/POST 本地应用接口\n服务端门放行 200]
    X[非本机直接调用接口] --> Y[403 local-console-only\n不探测 / 不启动任何本机进程]
```

## 对比说明（before → after）

| 场景 | Before | After |
| --- | --- | --- |
| 桌面 本机（127.0.0.1） | 显示内置 + caret，可探测/启动本机应用 | 不变（`local:true`，同一路径） |
| 桌面 非本机（LAN / 中继） | 显示内置 + caret，可点开本机应用（无效/越权） | 仅显示「内置」主按钮；不发本地应用探测/启动请求 |
| 手机 390×844 | 整枚入口隐藏（内置也不可用） | 仅显示「内置浏览器打开」一枚，无编辑器入口 |
| 非本机直接调接口 | 未拦截（可触发探测/启动） | 403 `{"error":"Only available from the local console","code":"local-console-only"}`，不执行动作 |
| 跨设备项目 `p.local=false` | 整枚不渲染 | 不变 |
| Office 外壳「打开方式」 | 任意来源均显示，并探测本地应用 | 非本机移除入口且不请求 `/api/office-open-apps`；本机不变 |
