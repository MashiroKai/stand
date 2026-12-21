# changes.md — 常驻进程统一批（2026-12-21 · 作者令）

作者令：「常驻进程是需要跟随 stand 启动而启动的」「自动任务面板里的常驻进程好像没什么用……统一起来」。

## What（英文摘要 for gate）/ Why / Impact

- **What**: unify the two "resident process" faces into one entry — the background-panel resident section; unseal the boot fan-out so resident processes auto-start with Stand (GatewayMain boot leg now unconditionally fans out `DaemonService.autoStartConfigs(ResidentBootPolicy.bootConfigs(...))`); retire the dead auto-task-panel daemon tab and the entry-less top-bar `#daemon-panel` (net −800 lines).
- **Why**: the auto-task-panel daemon tab never auto-started anything (double-sealed inside the ProcessSeal Mail gate + Heartbeat gate, both switches default false) — the author's "没什么用" root cause; and the author's hard requirement is that resident processes follow Stand boot.
- **Impact**: boot behavior change (resident processes now start with Stand by design); single UI entry for list/actions/logs/delete; auto-task panel returns to schedule/trigger-only duties; tests: new bg-resident-section spec (18 checks) + DaemonResidentBootSpec (3) green, adjacent specs updated.

## 事实查证（统一前）

| 面 | 载体 | 真相 |
| --- | --- | --- |
| 自动任务面板·常驻进程页签 | todoV2Panel.js 页签 → GET /api/daemons（PresenceRoutes.scala:4007-4055）→ DaemonStore(daemons.json) → DaemonService | 被 GatewayMain 的 ProcessSeal Mail 门 + Heartbeat 门**双重封存**（autoStart 双开关默认 false，Defaults.scala:2329-2344）→ 默认配置下**从不随启动拉起**，「没什么用」的根因 |
| 后台任务面板·服务型 | BashTool persistent（BashTool.scala:710）→ BgTaskRegistry **纯内存**（:151,:717-718） | 重启即亡（interrupted-by-restart，:780,:847-886），不满足「随启动而启动」 |
| 旧顶栏 #daemon-panel | index.html 面板 + daemons.js 半边 | **死面**：无 #daemon-btn 入口、无 WS daemonStatus 广播点 |

## 统一裁定

**常驻进程唯一入口 = 后台面板（#bg-dropdown）分节**；持久化定义沿用 DaemonService/daemons.json（命令/cwd/device/名称持久、随 boot 自动拉起、Running 短路零重复、失败状态可见）；自动任务面板回归单一职责（定时/条件触发任务转发）；后台面板「服务型」保留（agent 会话内的临时服务任务），二者口径边界写入 behavior.md。创建常驻进程仍走 agent 介导（本批不新增创建 UI）。

## 变更清单（28 改 + 3 新增，净 −800 行）

### 后端（boot 解封 + 单源策略）
- `src/main/scala/nebflow/gateway/GatewayMain.scala` — boot 腿重构（:3385-3424）：reclaimStaleOrphans → Mail 门{prepare} → **无条件** `daemonService.autoStartConfigs(ResidentBootPolicy.bootConfigs(configs, perceptionSealed = !ProcessSeal.Realm.Mail.enabled))` → Mail 门{handshake}；import :13。双封存移除，常驻进程随 Stand 启动拉起。
- `src/main/scala/nebflow/core/daemon/DaemonService.scala` — 拆出无封存门的扇出体 `autoStartConfigs`（:98）；`autoStart(store)`（:86）保留为 reclaim+load+fanout 组合。
- `src/main/scala/nebflow/core/daemon/DaemonModel.scala` — 新增 `ResidentBootPolicy`（:155-161）：`PerceptionEntryId="perception-daemon"` 单源 + `bootConfigs` 纯策略（autoStart 预筛；Mail 封存态剔除感知历史残留；感知在线时家族语义保留）。
- `src/main/scala/nebflow/gateway/PerceptionDaemonDock.scala` — EntryId 改引 ResidentBootPolicy.PerceptionEntryId（消灭字面量重复）。

### 前端（唯一入口 = 后台面板分节）
- `src/main/resources/web/js/bgMergedPanel.js` — :157-165 建 `.bg-section-daemons` 骨架（签 `.mh-bg-grp` + 列表 `.bg-daemon-list`，与两节同构）；syncBgMergedChrome 数 `.bg-daemon-row`、0 行整节 hidden、bothEmpty 计入 daemonRows（:96-108）。
- `src/main/resources/web/js/daemons.js` — 重写：保留 REST 客户端（apiCall/fetchDaemons/refreshDaemons/toggleDaemonAutoStart/runDaemonAction/removeDaemon/getDaemons/subscribeDaemons/openDaemonConfig）；删除死面板半边（DAEMON_CSS/renderList/openPanel/initDaemons/死 WS 监听）；新增 `initBgResidentSection`（:313-339）：渲染分节 + **启动即取数**（refreshDaemons fire-and-forget，不等 5s 轮询）+ 开面才轮询（`!carrier.classList.contains('hidden')`，开合真源=.hidden）+ 日志弹层（body 级，惰性创建/关闭即移除，Escape 退出）+ 行动作（start/stop/restart/autostart/log/delete 走 `window.__showConfirm`）。
- `src/main/resources/web/js/todoV2Panel.js` — 删常驻进程页签/分节/renderDaemonRow/renderLogModal/daemon 事件分支/5s 轮询/seg-bar（全文件 0 处 daemon 引用，587 行）；单一职责=定时/条件触发任务。
- `src/main/resources/web/js/main.js` — import 改 `initBgResidentSection`（:273），调用点 :6232（initBgMergedPanel :6149 之后）。
- `src/main/resources/web/index.html` — 删 #daemon-panel 死面块（保留 #daemon-config-overlay，daemonPanel.js 的 openDaemonConfig 仍在用）。
- `src/main/resources/web/js/i18n.js` + `locales/zh-CN.js`/`en.js` — 新增 `bg.sectionDaemons`/`bg.daemon.*`（running/starting/stopped/crashed/autoStart/autoOn/autoOff/lastOutput/log/logTitle/logClose/noOutput）；删死键 daemons.title/pollEvery/empty/emptyHint×3/restartFirst；deleteConfirm 改「删除常驻进程」。
- `src/main/resources/web/js/mobile/bootstrap.js` — 删 daemonFace 接线；`js/mobile/daemonFace.js` **git rm**（手机层常驻进程页 = 同一 #bg-dropdown 载体，页面化即达）。
- CSS：`chat.css` 新增 `.bg-daemon-*`（行/状态点/pill/端口链/cmd/控件/日志弹层，全 token 复用）；`mobileLayer.css`/`glass.css`/`split.css`/`todo-v2.css` 删死面规则簇（#daemon-panel/.daemon-btn*/.v2-daemon-dot/.v2-log-*/.v2-ico-btn.is-primary 等）。

### 测试
- 新增 `tests/bg-resident-section.spec.mjs`（18 检查全绿）：R1 分节在场+签文案 / R2 行渲染 / R2b 端口链 / R3 失败可见（异常退出 (1)）/ R4 动作链路（POST /api/daemons/:id/stop + 回读）/ R5 自动任务面板零常驻痕迹 / R6 空节收节 / R7 手机层同载体。腿间夹具 structuredClone 隔离。
- 新增 `src/test/scala/nebflow/core/daemon/DaemonResidentBootSpec.scala`（3/3 绿）：bootConfigs 策略钉 / 重启模拟自动拉起+重复扇出零重复 spawn / 端口被外部占用零重复 spawn。
- 邻接面更新：autotask-panel-redesign（删 DAEMONS 帧/页签块，30/0 绿）、autotask-visual（FAMILY_SEL/SHELL_SEL/RADIUS_NEEDLES 去 .v2-log-dialog）、dialog-unify（T3/T4 改走后台面板行删除链路，断言「删除常驻进程」；assertConfirmOnTop 去死面 z 读数）、button-unify-20261204（删 #daemon-btn/#daemon-panel 块+WS listDaemons 死协议）、uifix-glass（ids 去 daemon-panel，五面→四面）、workbench-panel-chrome（去 daemon case）、mobile-avatar-chip-title-gap（去 daemon 行）、corner-chrome-autotask（CONTENT_SEL 去 .v2-seg-wrap/.v2-seg-bar）、mobile-p4-daemons.spec.mjs **git rm**。

## 取舍
1. **载体选择**：常驻进程持久化沿用 DaemonService/daemons.json，而非给 BashTool persistent 任务做持久化——前者已有自愈/健康检查/收尸/端口预检全套生命周期，后者定位是会话内临时任务（interrupted-by-restart 语义对临时任务是正确行为）。
2. **创建入口**：本批只做「唯一展示/操作入口 + 随启动拉起」，不新增创建 UI；创建仍走 agent 介导（写 daemons.json）。
3. **boot 解封范围**：仅解 daemon 家族的 boot 扇出；ProcessSeal Mail 门对本体的封存语义不变（感知内置条目在封存态被 bootConfigs 剔除，历史残留不许复活）。
