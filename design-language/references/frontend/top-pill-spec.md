---
type: design-spec
status: active
task: "#5102"
date: 2026-12-17
tags: [design-spec, top-pill, live-view, cu, bu]
---

# 顶部胶囊分端规范 + CU / BU「查看」按需出现（Top Pill & Live View）

> 生效批次：#5102（2026-12-17）｜任务来源：#5094 设计稿《顶部胶囊分端与CU/BU查看按需出现》
> 关联规格：[[action-pill-group-spec]] · [[ui-kit-spec]] · [[mobile-chrome-spec]] · [[glass-spec]]
> 自动化门禁：`node scripts/check-top-pill-device.mjs`（S1/S2/S3/S5 静态检查，已接入 `npm run check:frontend` 与 `check:static`）

## §1 分端规则（顶部胶囊）

**端判定单源** = `body.mobile-layer`（由 `js/mobile/bootstrap.js` 的 `MOBILE_MQ (max-width: 768px)` 维护；禁 UA 嗅探、禁在顶部胶囊逻辑里再写 `innerWidth` 阈值）。

| 端 | 上限 | 溢出策略 | 样式规格 |
|---|---|---|---|
| 手机端（`body.mobile-layer`） | 整容器硬上限 **3 枚**（`#bot-mobile-topbar-pill` / `#temp-mobile-topbar-pill`） | 永不出现第 4 枚；不收「更多」；现场活跃时 P4 自动任务让位（`hidden`），空闲立即恢复 | 胶囊 48px · 子钮 36px · 图标 20px · 顶距/右距 16px + safe-area |
| 电脑端（非 `body.mobile-layer`） | 允许 **>3**（空闲 3 / 活跃 4 全显） | 当前 4 项以内不折叠；扩展位 >5 枚或超宽预算时收「更多」浮层（仅电脑端） | 胶囊 40px · 子钮 32px · 图标 18px |

**优先级 / 排序 / 显示条件（单源登记表）**

| 优先级 | 项（`data-pill-item`） | 电脑端 | 手机端（≤3） | 显示条件（单源谓词） |
|---|---|---|---|---|
| P1 | 现场查看 `live-view` | 按需显示，占最左位 | 活跃时占 1 槽 + 计数徽标，P4 让位 | `liveView.visible === true` |
| P2 | 后台智能体 `bg-agents` | 恒显（bot / temp 会话） | 恒显 | 会话种类 = bot / temp |
| P3 | 搜索 `search` | 恒显 | 恒显（具备搜索能力时） | `canUseChatSearch()` |
| P4 | 自动任务 `auto-tasks` | 恒显 | 空闲恒显；现场活跃时让位 | — |

- 视觉顺序固定：**现场(条件) → 搜索 → 自动任务 → 后台智能体 → 扩展位**。
- 可见性另按优先级裁剪：先定视觉顺序，再按优先级从低到高裁剪至该端上限。
- **禁止**使用设备无关的子序号截断（如 `.bot-topbar-pill .bot-pill-btn:nth-child(n+4){display:none}`）；每个胶囊按钮显式携带 `data-pill-item` + `data-pill-priority`，隐藏/让位一律走 `[hidden]`。
- 条件项 `live-view` 不作为 `disabled` 灰钮占位：无活跃现场时不渲染（无 DOM / 不可见）。

## §2 CU / BU「查看」按需出现（`liveView` 投影）

**核心原则**：显示谓词由引擎在 `liveSessions` WS 投影里**单点给出**（`liveSessionsResult.liveView`），前端零推导；出现本身不开签。

```json
"liveView": {
  "visible": true,
  "count": 2,
  "kinds": ["bu", "cu"],
  "targets": [
    { "kind": "bu", "taskSessionId": "s", "deviceId": "local", "targetKey": "b1:tab-1", "generation": 1,
      "stableId": "bu:s:local:b1:tab-1@1", "label": "论文检索页", "title": "论文检索页", "session": "b1", "tabId": "tab-1",
      "active": true, "viewable": true, "canObserve": true, "connection": "live", "controller": "agent" },
    { "kind": "cu", "taskSessionId": "s", "deviceId": "local", "targetKey": "hwnd:1:pid:2:start:3", "generation": 2,
      "stableId": "cu:s:local:hwnd:1:pid:2:start:3@2", "label": "记事本", "title": "记事本",
      "active": true, "viewable": true, "canObserve": true, "connection": "live", "controller": "agent" }
  ]
}
```

**判定条件**

| 谓词 | 判据 | 阈值 |
|---|---|---|
| `viewable` | `canObserve && connection === 'live'`（`last_frame` / `disconnected` / `closed` 不算） | 即时 |
| `active`（CU） | 动词**开始**与**结束**都刷新 `lastActiveAtMs`（`CuSessionTarget` 登记） | CU TTL 90s |
| `active`（BU） | 浏览器动词开始/结束刷新 `lastActiveAtMs`；在途接管请求（`pendingAskHostId`）或 `inFlightWrites` 亦视为活跃；轮询登记（`touchActive=false`）不刷活跃钟 | BU TTL 120s |
| 会话级可见 | `visible = targets.some(active && viewable)`；`count` = 去重后（`active && viewable`）数；`kinds ∈ {'cu','bu'}` | 出现 ≤1s · 消失 ≤3s |

**聚合与清理**

- 同一目标 N 次调用按身份键 `(kind, taskSessionId, deviceId, targetKey)` 原地刷新，不新增条目/入口。
- 同一会话内永远 1 枚按钮 + 计数徽标（>99 显示 `99+`）；选择层 1 行 / 目标。
- 目标关闭 / 窗口销毁 / `browser_close` / 页签关闭 / 空闲页签回收 → `invalidateTarget`（`invalidateByTargetKey` / `invalidateByTargetPrefix`）立即执行；前端轮询 ≤3s 兜底。
- 空闲超 TTL 降 `active=false`；会话终态批量失效（`invalidateForTaskSession`）；引擎重启登记表清空 ⇒ 按钮自然消失。
- WS 断线按钮立即隐藏（fail-closed）；ticket 失败：toast + 占位签内明确失败态/重试（不开空签、不空白页）。

**状态机**

| 状态 | 含义 | 进入 / 退出 |
|---|---|---|
| S0 无活跃现场 | `liveView.visible=false`，不渲染按钮 | 条件成立 → S1 |
| S1 出现条件成立 | `active && viewable ≥ 1`，≤1s 内占槽出现 | → S2 |
| S2 已显示 | 1 枚按钮 + 计数徽标 N（按身份键去重） | 单目标点击 → S3a；多目标 → S3b |
| S3a 单目标查看页 | 前台聚焦只读页（改掉 `background:true` + 未读点）；已开签幂等聚焦 | 失活 → S7 |
| S3b 多目标选择层 | 桌面锚定浮层 `role=menu` / 手机底部面板（`mobileSheetBack` 返回钮 + 标题胶囊「本会话现场（N）」） | 选中 → S3a |
| S4 宽限等待 | 空轮询连续 2 次或 >5s | 宽限内恢复保持；到期仍空 → S5 |
| S5 失活 / 超时退出 | TTL 到或 `inFlight` 结束 → `active=false`；全目标失活 → S0（≤3s） | 已开页 → S7 |
| S6 强制清理 | invalidate / 断线 / 重启 → S0 | 清理完成 → S0 |
| S7 末帧存档 | 已开查看页保留末帧 + 横幅「已失活 · 末帧存档（非直播）」 | 不冒充直播 |

**点击与乐观打开**（作者 2026-12-17 08:42 补充裁定）

- 点击「查看」（单目标行 / 选择层行）**立即**在 Canvas 开标签页（不等后端/实时通道就绪），先显示加载占位（`renderProgressPane`），ticket 到达后填充实时画面（范式同 `openOptimisticFile`）。
- ticket 失败 / 超时 / 连接失败：在同一占位签内给可读失败态 + 重试（`failWatchTab` / `renderProgressFailure`），并 toast；不空白页、不静默。
- CU 查看签键 = **每目标固定槽** `cu-watch:<taskSessionId>:<deviceId>:<targetKey>`（去掉 `@generation`）；代次变化仅在用户显式点击后替换旧末帧签。

## §3 交互 / 动效 / 无障碍

- 出现/消失/徽标变化/让位：160ms ease-out；`prefers-reduced-motion: reduce` 直接切换（无动画/无过渡）。
- 活跃状态点：6px 圆点，主色 `--color-primary`；计数徽标：min-height 16px 胶囊，主色软底 + 主色字，`aria-hidden="true"`。
- `aria-label` 含数量：如「查看现场（2 个活跃目标）」；多目标按钮 `aria-haspopup="menu"`（桌面）/ `"dialog"`（手机）+ `aria-expanded`。
- 选择层键盘：↑↓ 移动、Enter 选中、Escape 关闭并把焦点归还触发按钮；失活行置灰显示「已失活」，不打开查看页。
- 文案走 i18n key（`liveSessions.*`）。

## §4 静态门禁（`scripts/check-top-pill-device.mjs`）

| 编号 | 检查 | 级别 |
|---|---|---|
| S1 | CSS 中不得存在未限设备作用域的顶部胶囊数量截断规则（`nth-child(n+4)` / `:nth-child(4)` 隐藏写法） | 静态 |
| S2 | 解析分端登记表（`data-pill-item` / `data-pill-priority`）：手机端任意条件组合可见项 ≤3；电脑端允许 >3 | 静态 |
| S3 | 每个胶囊按钮携带 `data-pill-item` 与 `data-pill-priority`；条件项 `live-view` 登记 `liveView.visible` 谓词且无 `disabled` 占位 | 静态 |
| S5 | 端判定只允许 `body.mobile-layer`（禁 UA 嗅探、禁在顶部胶囊逻辑写 `innerWidth` 阈值） | 静态 |
| S4 | 运行时测试（Playwright）：1440 / 1024 / 390 宽度 × 空闲/活跃；桌面空闲 3 / 活跃 4；手机 ≤3、48px 胶囊、无溢出、无重叠 | `tests/top-pill-live-view.spec.mjs` |
