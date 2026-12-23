# native/ios — Stand 独立 App 纯原生路线 B（iOS 起步）

路线 B 第一片（B-0 地基批）落位。与 `mobile/`（Capacitor 壳，路线 A / 冻结纪律下不动）完全独立；本目录是**纯原生** iOS 面。

## 结构

```
native/ios/
  StandKit/                    Swift Package（零第三方依赖；契约层 + 本地库 + 同步 + SwiftUI 界面）
    Sources/StandKitCore/      业务逻辑与状态存取（A 稿 :194 契约①：不进界面层）
      Engine/                  引擎 API 客户端契约层（契约②：DTO 逐字段对齐引擎 wire 实形）
      Store/                   本地 SQLite 镜像（schema v2：sessions / messages / sync_state / outbox）
      Sync/                    拉取→镜像同步引擎 + 发件箱 + 后台刷新规划（B-4 BackgroundRefreshPlanner）
      Media/                   媒体附件离线缓存（B-3：AttachmentCache + MediaAttachmentResolver）
      Live/                    流式 live 更新（B-3；B-4 +askEvents 作答事件流）
      Notify/                  本地通知（B-4：Planner 决策 + Router + UN 投递抽象）
      DeepLink/                stand:// 深链（B-4：session/compose 解析构造）
      Transfer/                文件导入导出（B-4：Markdown 导出 + 文本导入护栏）
      Share/                   分享收件箱（B-4：App Group SharedInbox）
      Render/                  渲染内容层（B-3：MessageContent 变体解析 + MarkdownLite 子集）
      Update/                  检查更新（B-5：UpdateChecker 读发布清单 artifacts.ios.app 槽位）
    Sources/StandKitUI/        SwiftUI 界面（只渲染与输入；B-3 消息卡片 + 探针；B-4 askUser 交互作答 + 导入导出 toolbar + MemoryProbe；B-5 草稿持久化 + 检查更新菜单）
    Tests/StandKitCoreTests/   契约解码 / 镜像往返 / 同步语义 / 渲染解析 / 缓存 / live / 性能基准 / 通知 / 深链 / 导入导出 / 收件箱 / 更新检查 / 草稿
  StandKitApp/                 最小 App 工程（@main 壳；B-4：通知路由 + 深链 + BGTask + 分享收件箱 drain；B-5：图标/启动屏 + B5BOOT 冷启动读数行）
    Assets.xcassets            AppIcon（官方墨牌方角 1024）+ 启动屏（墨底 + 居中纸标；B-5）
    ShareExtension/            分享扩展（B-4：文本/URL → App Group 收件箱，无 UI 直通）
  scripts/                     Mac 侧脚本（B-5：resign-loop.sh 7 天重签循环 / device-matrix.sh 矩阵 sim 腿编排）
  e2e/                         wire E2E（b1 在线 / b2 发件箱 / b3 流式 / b4 askUser 作答通道）
  REAL-DEVICE-MATRIX.md        真机验收矩阵（B-5：A 稿 :215-227 八项落点 + 读数 + 缺项登记）
```

## B-3 会话视图完整化（本批）

- **消息类型渲染面**：user（文本/附件媒体行/引用块/注入行徽）、ai（MarkdownLite 子集渲染 + 思考行 5 行限高 + model/时长脚注）、tool（默认折叠单行，展开全文 + 失败态）、ask（问/答行）、askUser（选项卡只读渲染，`answerOf` 作答扫描出已答面）、agent / askPermission / system / mcpCard 次要变体 + 未知类型占位（加宽纪律）。行变体键经 history 应答**原文行捕获**（`HistoryWire.rawMessageRows`）无损进镜像 `raw_json`——`MessageContent.parse` 按行展开，单测钉（MessageContentTests / HistoryWireTests）。
- **流式 live 更新 = WS（复用/扩展 B-2 EngineWebSocketChannel）**。理由：① 引擎流式增量（textDelta/thinkingDelta/toolStart/toolArgDelta/toolEnd/done，AgentStreamPipelines.scala）只经 `/ws` 推送，无增量 REST 端点——轮询只能拿全量行快照，没有流式可言；② B-2 已建 WS 传输 + 指数退避重连，事件流是零新增传输层的加法扩展（收据族与事件帧按类型分流，发件箱与 live 共用一条连接）；③ iOS 26 模拟器 WS 静默失败（Apple 层限制）不改变产品面选择——验证走 macOS 宿主单测（真帧 fixture）+ wire E2E（`e2e/b3-live-streaming.mjs`）+ 模拟器腿用 `STANDKIT_E2E_LIVE_SEED=1` 种子（见下）补流式面截图。`LiveUpdateEngine` 维护会话在途态（增量文本/思考/工具卡/注入行），收口后 refresh 落权威镜像行并 clear。
- **媒体附件离线缓存**：`AttachmentCache`（磁盘，键 = nf-ticket 应答 sha256 内容寻址；缺席回落路径哈希）+ `MediaAttachmentResolver`（`POST /api/nf-ticket` 签发 → 优先 `GET /api/nf-obj/<cid>/<name>?w=` 内容寻址腿，cid 缺席回落 `GET /api/nf-file?path=&ticket=`）。**清理策略**：默认 200 MiB 字节预算；超预算按 LRU（atime，命中显式触碰）逐出至 ≤90%；缓存随 App Caches 目录（系统紧张可整目录回收）。离线可读：resolve 先查磁盘（零网络），失败如实占位。
- **长列表性能**：详情改 ScrollView + LazyVStack（仅可见行进渲染）；「加载更早」双腿——镜像游标 > 0 拉引擎页（合并不删）+ **显示窗增长**（displayLimit += pageSize，已镜像旧行直接进窗）。预算与实测读数见 [PERF-BUDGET.md](PERF-BUDGET.md)（单测基准 + 模拟器 ScrollPerfProbe 探针）。
- **E2E 种子脚手架**（simctl 无法注入点按；缺席 = 零开销）：
  - `STANDKIT_E2E_RENDER_SEED=1`：种「B-3 渲染样例」会话（每主流类型一行，wire 实形）并自动打开；
  - `STANDKIT_E2E_PERF_SEED=<n>`：种 n 行长会话并自动打开 + 跑滚动探针（读数落 App tmp + NSLog `B3PERF`）；
  - `STANDKIT_E2E_LIVE_SEED=1`：向 live 引擎注入在飞轮次（流式面截图腿；真帧面由单测 + wire E2E 钉）。

## B-4 系统能力面（本批）

- **askUser 作答通道**（B-3 收尾建议并入项）：askUser 卡从只读渲染升级为**交互作答**——可寻址卡（requestId 在）未答时显示选项单选/自由输入 + 提交按钮；作答帧 `{"type":"askUserAnswer","sessionId":…,"answers":[…],"requestId":…}` 直发 WS（不发件箱化——卡在站才有作答意义，与 web 同口径），落库收平走 `answerOf` 扫描（轮询 3×600ms）。帧形对齐锚点：引擎 `WsSessionChatHandlers.handleAskUserAnswer`（answers 逐题、引擎侧 `mkString("\n")` 拼注入；requestId 旧卡空串）。live 面：`EngineEventFrame` 新增 `askUser`（卡到站）与 `askUserClosed`（根撤单等收口）解析 → `LiveUpdateEngine.askEvents` 流 → 详情模型刷新腿 + 通知路由。wire E2E `e2e/b4-ask-answer.mjs` 钉三腿（卡帧到达 / 作答帧→落库行 answerOf / closed 软读数）。
- **本地通知**（推送等证书，缺项登记）：`NotificationPlanner` 纯决策（askUser 卡到站 → 「需要你作答」；仅 App 非前台打扰；requestId 幂等去重，旧卡退化为同会话单条）+ `NotificationRouter`（@MainActor 路由，消费 `askEvents`）+ `UNLocalNotificationScheduler`（授权/投递/清横幅）+ 前台横幅 delegate + 点按深链回链。流式面（textDelta/done）不通知（噪声，B-4 口径）。
- **深链 `stand://`**：`stand://session/<id>[?ask=<rid>]` 开详情、`stand://compose?text=` 预填撰写；`StandDeepLink` parse/build 往返单测钉住；Info.plist 注册 scheme；通知点按、simctl 演示共用一条路由。
- **文件导入导出**：导出 = `ConversationExporter`（镜像显示窗 → Markdown 纪要，变体渲染子集）+ 详情工具栏 ShareLink（存文件/发走）；导入 = `.fileImporter`（.txt/.md/.log 文本族，256KiB 护栏）→ 撰写框预填。二进制面不解析（缺项登记 SYSTEM-CAPABILITIES.md）。
- **后台刷新**：`BackgroundRefreshPlanner` 纯规划（节流 20min、每次 top5 会话预算，单测钉）+ `BGAppRefreshTask`（`space.mystand.native.refresh`）注册/提交/执行体（只读拉取：列表 + top N history 尾段覆盖）。模拟器可演示注册/提交读数；OS 触发拉起归 B-5 真机矩阵（缺项登记）。
- **分享扩展**：`StandShareExtension`（文本/URL → App Group `group.space.mystand.native.shared` 收件箱，无 UI 直通 + 3s 超时兜底）+ `SharedInbox`（suite 注入可测：20 条上限、drain 一次性消费、坏行跳过）+ App 前台 drain → 撰写预填（`[分享 ×N]` 头）。simctl 无法起分享面板：演示走 `STANDKIT_E2E_SHARED_INBOX=1` 种子腿。
- **真机腿预备（内存采样）**：`MemoryProbe`（`task_vm_info.phys_footprint`，NSLog `B4MEM` + JSON 落 tmp）+ `STANDKIT_E2E_MEM_PROBE=1` 三时点采样（启动/中段/稳态）+ ScrollPerfProbe 读数携带 `footprintKB`（滚动收口足迹）。模拟器读数 = 回归基线；Instruments 真机腿 B-5 补（B-3 留档的内存腿开放项由本批收口预备面）。
- **E2E 种子新增**：`STANDKIT_E2E_SHARED_INBOX=1`（分享收件箱种子）、`STANDKIT_E2E_MEM_PROBE=1`（内存三时点采样）；既有 RENDER_SEED / PERF_SEED / LIVE_SEED / OPEN_DETAIL / RECALL / OUTBOX_* 不变。

## B-5 打包分发与真机矩阵（本批）

- **免费签名 7 天重签循环（裁定④）**：`scripts/resign-loop.sh`——`cycle`（build→archive→install→标 GOOD）/ `status`（到期看板：描述文件 ExpirationDate + 剩余天数 + 设备在位）/ `rollback`（重装最近 GOOD 档案）/ `build-only`（无签名编译腿）。上一枚安装成功档案永远保留（`.sign-archive/GOOD` 指针），cycle 任一腿失败不动 GOOD，覆盖安装不清本地数据。用法与 7 天纪律见脚本头注与 [REAL-DEVICE-MATRIX.md](REAL-DEVICE-MATRIX.md)。
- **图标/启动屏**：Assets.xcassets——AppIcon = 官方墨牌**满幅方角** 1024（iOS 系统自上超椭圆蒙版，方角源是硬要求）；启动屏 = 墨底（LaunchBackground）+ 居中纸标（LaunchLogo，UILaunchScreen 字典）。来源 = 方案 A「官网单色版」（`stand-app-icon-dark.svg` 逐字节同源；图标方案三选一稿作者未裁定，取官方为缺省——换案 = 换 SVG 源重跑渲染脚本，一处 asset 目录替换）。
- **真机矩阵**：`REAL-DEVICE-MATRIX.md`（A 稿 :215-227 八项逐项落点 + 本批读数 + 缺项登记）；sim 可跑腿编排 = `scripts/device-matrix.sh`（M1 冷启动 B5BOOT 读数 / M2 安全区截图 / M3 滚动探针 / M4 草稿恢复 B5DRAFT / M6 断线补发（凭据腿）/ M7 更新检查 B5UPDATE 双态 / BG 注册行；下拉长按返回扫、媒体离线、设备列表等真机腿逐条登记）。
- **检查更新面**：Core `UpdateChecker`（读统一发布清单 `artifacts.ios.app` 槽位；缺槽位显式降级不猜、不回退——与桌面 rollout 同政策语义；本端不下载不安装）+ 列表工具栏「检查更新」菜单（结果走状态行）。发射端：`scripts/publish-update.py --ios-app stand-native-<ver>.ipa`（schema=1 加法扩展，OSS 回读门同形，无旗标逐字节兼容）。**IPA 实际发布 = 另批派工**（需签名产物 + 发布授权）。
- **新 E2E 种子**：`STANDKIT_E2E_DRAFT_SEED=1`（种会话 + 写持久草稿）、`STANDKIT_E2E_UPDATE_CHECK=1`（启动即跑一次检查更新）+ 环境变量 `STANDKIT_UPDATE_MANIFEST_URL`（清单地址，缺席 = 状态行显式降级）。
- **B-4 收尾并入腿**：Instruments 真机内存腿（xctrace 口径登记，需真机）、BGTask 真机触发腿（sim 采注册行，触发登记真机）、推送证书面立项记录（免费签名无 APNs entitlement——付费账号面另议，见矩阵文档）。

## Mac 上构建与测试（本机无 Xcode，验证在 Mac 做）

```bash
cd native/ios/StandKit
swift build            # macOS 宿主编译
swift test             # 契约/镜像/同步测试（macOS 宿主）
xcodebuild -scheme StandKitCore -destination 'generic/platform=iOS' build      # iOS SDK 编译核验
xcodebuild -scheme StandKitUI   -destination 'generic/platform=iOS' build      # SwiftUI 对 iOS SDK
# 模拟器跑 App：
xcodebuild -project ../StandKitApp/StandKitApp.xcodeproj -scheme StandKitApp \
  -destination 'platform=iOS Simulator,name=iPhone 16 Pro' build
```

## 契约对齐锚点（改引擎 wire 必看）

| Swift DTO | 引擎锚点 |
|---|---|
| `SessionSummary` / `SessionListPage` | `src/main/scala/nebflow/shared/SessionMeta.scala`（Encoder 字段序）+ `SessionRoutes.scala` `GET /api/sessions` 应答壳 `{"sessions":[…],"activeId"}` |
| `HistoryPage` / `UiMessageDTO` | `SessionRoutes.scala` `GET /api/sessions/{id}/history` 应答键（`messages/total/offset/limit/hasMore/truncated/byteCap/latestApplied`）+ `protocol.scala` `given Encoder[UiMessage]`（公共键 `type/text/timestamp`） |
| 鉴权 | 引擎 `GatewayAuth` token 面；B-0 只留 `EngineCredential` 注入点，B-1 接 console-ticket 真链路 |

加宽纪律（A 稿 :194 契约②）：新键一律可选、旧端忽略；DTO 解码测试里钉「未知新键出现不炸」。

## 鉴权（B-1）

- 跨机腿（模拟器/真机 → 另一台机器上的引擎）：`Authorization: Bearer <file-token>`（引擎数据根 `auth.json` 的值）。App 侧经环境变量装配：`STANDKIT_ENGINE_URL`（缺省 `http://127.0.0.1:6138`）+ `STANDKIT_GATEWAY_TOKEN`；值只经请求头出站瞬间，不打日志、不落盘、不进仓库。
- 无凭据 = 显式离线降级态（不发注定 403 的请求，状态行如实说明；本地镜像照常显示）。
- console-ticket 兑换链（`GET /?ticket=…` → 会话 cookie）是**环回腿**语义（引擎 `GatewayAuth.localTicketOnLeg`）：只在 App 与引擎同机时可用，等 B-6 桌面原生再接；`native/ios/e2e/b1-engine-online.mjs` 腿 4 对签发链有只读证明。
- 引擎自伺服是 plain HTTP：App 工程以 `NSAllowsLocalNetworking` 放行本地网络面（不放行任意外网明文）。

## 边界（本片不做什么）

- 签名/打包：**重签循环脚本化已落（B-5）**，但 IPA 出包与发布（上传 OSS + 合清单）需签名产物 + 发布授权——实际发布另批；推送（APNs）**等证书**（本地通知先行，缺项登记见 [SYSTEM-CAPABILITIES.md](SYSTEM-CAPABILITIES.md)）；askUser 作答通道已交互化（B-4），作答附件腿（/api/askuser/attachments 上传）未接；ask 卡与 askUser 卡的已答面来自历史行扫描（answerOf）。
- 离线先读：镜像数据永不因网络失败被清；「加载更早」按引擎正向 `limit/offset` 分页（合并不删）+ 显示窗增长，下拉刷新走 `latest=true` 尾段覆盖；askUser 作答帧不发件箱化（卡在站才有作答意义，通道未连 = 如实失败可再答）。
- Markdown 子集不含数学/表格/HTML（如实降级为纯文本段落）；工具卡正文不内嵌图片（`🖼 ×N` 语义在原生面由折叠全文承载）；文件导入只吃文本族（.txt/.md/.log），二进制面不解析。
