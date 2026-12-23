# 系统能力面 · 壳宿主桥对照清单（B-4 · 契约③）

> 契约③（路线图 §1）：宿主桥按原生也能实现来定义——原生能力面与壳 `ShellBridge`
> **同语义清单**，逐项标明壳/原生实现状态；缺项登记不静默。
> 壳侧清单实测自 `feat/base` tip `cb8e0df3a` 的 `mobile/ios-plugin/ShellBridge/Sources/ShellBridgePlugin.swift`
> （619 行）与 `mobile/android/.../ShellBridgePlugin.java`（736 行）；本文只读对照，不改壳代码。

## 1. 壳桥既有语义 ↔ 原生对应物（17 项）

| # | 语义 | 壳（Capacitor ShellBridge） | 原生 B（StandKit） | 原生状态 |
|---|---|---|---|---|
| 1 | 壳版本上报 `info()` | ✓ 两端 | bundle 版本面 + `EngineConfig` 装配 | 已实现（形态不同：原生无「壳」概念，版本在 bundle） |
| 2 | 引擎探活 `probe({url})` | ✓ 原生 GET /api/health | `SessionSync.pullSessionList` 探活 + 显式降级态（B-1） | 已实现（语义等价：可达性探测） |
| 3 | 更新检查 `checkUpdate(...)` | ✓ POST /api/update/client-check | ✓ **已实现（B-5）**：`UpdateChecker` 读统一发布清单 `artifacts.ios.app` 槽位（缺槽位显式降级不回退，同桌面 rollout 政策语义）+ 列表工具栏「检查更新」菜单；发射端 `publish-update.py --ios-app`。差异登记：原生读**发布清单**（官网 manifest），不走引擎 `POST /api/update/client-check`——清单是版本权威（段 1 ③口径） | Core `Update/UpdateChecker.swift` + UI 菜单 |
| 4 | 通用原生 GET `getJson({url})` | ✓ | `URLSessionEngineAPI` 全量 REST 客户端（超集：类型化 DTO + 凭据注入） | 已实现（超集） |
| 5 | WS 开 `wsOpen({id,url})` | ✓ | `EngineWebSocketChannel.connect()`（Bearer 轨 + 指数退避自动重连） | 已实现（超集） |
| 6 | WS 发 `wsSend({id,data})` | ✓ | `sendUserText` / `sendAskUserAnswer` / `recallLastUserMessage`（类型化帧面） | 已实现（超集） |
| 7 | WS 关 `wsClose({id,...})` | ✓ 幂等 | `close()` + 断线自动收口 | 已实现 |
| 8 | WS 事件 `wsEvent` | ✓（单通道复用） | `receipts` + `events` 双流分流（B-3） | 已实现（超集：收据/渲染分流） |
| 9-13 | 麦克风采集 `micSupport/micStart/micPause/micResume/micStop/micCancel` | ✓ 两端（16k PCM16 分块） | — | **缺项登记**：语音采集面归后续批（B-4 不做；壳侧已出货可先用） |
| 14-16 | 麦克风事件 `micChunk/micLevel/micError` | ✓ | — | 同上，缺项登记 |

## 2. B-4 系统能力面（壳侧全缺 = 段3 backlog；原生本批交付）

| # | 能力 | 壳（ShellBridge） | 原生 B | 落点 |
|---|---|---|---|---|
| 1 | 本地通知 | ✗ 桥内无方法 | **已实现**：`NotificationPlanner`（纯决策：后台才打扰 + requestId 幂等）+ `NotificationRouter` + `UNLocalNotificationScheduler`（授权/投递/清横幅）+ App 通知 delegate（前台横幅 + 点按深链） | Core `Notify/` ×3 + App ×2 |
| 2 | 推送（APNs） | ✗（Android push 不可用） | **缺项登记——等证书**：裁定④免费签名无推送证书；本地通知先行（上项），证书面另议 | — |
| 3 | 分享扩展 | ✗ | **已实现**：`StandShareExtension`（无 UI 直通：文本/URL → App Group 收件箱，3s 超时兜底）+ `SharedInbox`（suite 注入可测）+ App 前台 drain → 撰写预填 | App `ShareExtension/` ×4 + Core `Share/SharedInbox.swift` |
| 4 | 文件导出 | ✗（仅 `getJson` HTTP 只读） | **已实现**：`ConversationExporter`（镜像行 → Markdown 纪要）+ 详情工具栏 `ShareLink`（存文件/发走） | Core `Transfer/ConversationExporter.swift` + UI toolbar |
| 5 | 文件导入 | ✗ | **已实现**：`ImportedDraft`（文本族 .txt/.md/.log 规整 + 256KiB 护栏）+ `.fileImporter` → 撰写框预填；**缺项登记**：二进制面（.pdf/.docx）不解析，后续批 | Core `Transfer/ImportedDraft.swift` + UI toolbar |
| 6 | 后台刷新 | ✗ | **已实现**：`BackgroundRefreshPlanner`（节流 20min + 会话预算 top5，单测钉）+ `BGAppRefreshTask` 注册/提交/执行体（只读拉取腿 `backgroundRefreshPull`）。**缺项登记**：系统触发的拉起在模拟器不可演示（OS 调度语义），注册/提交读数已有，真机执行腿归 B-5 矩阵 | Core `Sync/BackgroundRefreshPlanner.swift` + App `BackgroundRefresh.swift` |
| 7 | 深链 `stand://` | ✗ 无任何注册 | **已实现**：`StandDeepLink`（session/compose 两面，parse/build 往返单测）+ Info.plist scheme + `.onOpenURL` 路由 + 通知点按回链 | Core `DeepLink/StandDeepLink.swift` + App 壳 |
| 8 | askUser 作答通道 | ✗（壳内 web 面走引擎自有 UI） | **已实现**：`SendFrameFactory.askUserAnswer`（帧形对齐 `WsSessionChatHandlers.handleAskUserAnswer`：`{type,sessionId,answers,requestId}`）+ 协议/通道/发件箱直发 + `AskUserCardView` 交互作答（选项单选 + 自由输入）+ `answerOf` 落库收平 + `askUserCard/askUserClosed` live 事件 | Core `Engine/` ×2 + `Live/` + UI `MessageViews.swift` + wire E2E `e2e/b4-ask-answer.mjs` |

## 3. 缺项登记汇总（不静默）

| 项 | 归属 | 说明 |
|---|---|---|
| 推送（APNs） | **立项（B-5）** | 裁定④免费签名无推送证书（无 `aps-environment` entitlement）；本地通知已先行覆盖 ask 卡打扰面。解锁面 = 付费 Apple Developer Program（$99/年）+ App ID/证书链——作者裁定待做，见 REAL-DEVICE-MATRIX.md 立项记录 |
| ~~更新检查面~~ | **✅ 已落（B-5）** | `UpdateChecker` + `artifacts.ios.app` 槽位（见 §1 行 3）；**IPA 实际发布 = 另批派工**（需签名产物 + 发布授权） |
| 麦克风采集面（6 方法 + 3 事件） | 后续批 | 壳侧已出货可用；原生面排队在 B-6 桌面原生前的能力批 |
| 二进制文件导入（pdf/docx） | 后续批 | B-4 文本族先行；引擎侧富文本导入面依赖未定 |
| ~~后台刷新系统触发腿~~ | **真机登记（B-5）** | 注册/提交/节流已实现；sim 采到 `B4BG registered` 行，OS 触发拉起 simctl 不可脚本化——真机腿登记（REAL-DEVICE-MATRIX.md） |
| 通知横幅「后台到站」演示 | 真机登记（B-5） | 前台横幅（willPresent）已演示（B-4）；后台到站腿 = 真机（simctl 限制不变） |
| 重签循环装机腿（build→sign→install→GOOD） | **脚本已落（B-5）**，装机腿待真机 | `resign-loop.sh` 四子命令 + GOOD/回滚机械已实测；签名/装机腿需 Apple ID 登录 Xcode + 实体 iPhone（7 天循环即为此而设） |
| 矩阵 M3 手势真机腿 / M5 媒体离线真机腿 / M8 设备列表手机端 | 真机/引擎另批 | M3 = simctl 无法注入触控（系统组件语义）；M5 = 缺带附件沙盒会话源（单测盖缓存离线读）；M8 = 引擎设备模型属段 1 ④（引擎零改动红线） |
| Instruments 真机内存腿 | 真机登记（B-5） | xctrace 口径已登记（REAL-DEVICE-MATRIX.md）；B-4 MemoryProbe 真机直跑可用 |
