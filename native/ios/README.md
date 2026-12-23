# native/ios — Stand 独立 App 纯原生路线 B（iOS 起步）

路线 B 第一片（B-0 地基批）落位。与 `mobile/`（Capacitor 壳，路线 A / 冻结纪律下不动）完全独立；本目录是**纯原生** iOS 面。

## 结构

```
native/ios/
  StandKit/                    Swift Package（零第三方依赖；契约层 + 本地库 + 同步 + SwiftUI 界面）
    Sources/StandKitCore/      业务逻辑与状态存取（A 稿 :194 契约①：不进界面层）
      Engine/                  引擎 API 客户端契约层（契约②：DTO 逐字段对齐引擎 wire 实形）
      Store/                   本地 SQLite 镜像（schema v1：sessions / messages / sync_state）
      Sync/                    拉取→镜像同步引擎 + 发件箱
      Media/                   媒体附件离线缓存（B-3：AttachmentCache + MediaAttachmentResolver）
      Live/                    流式 live 更新（B-3：LiveUpdateEngine，WS 事件流状态机）
      Render/                  渲染内容层（B-3：MessageContent 变体解析 + MarkdownLite 子集）
    Sources/StandKitUI/        SwiftUI 界面（只渲染与输入；B-3：MessageViews 消息卡片子集 + ScrollPerfProbe）
    Tests/StandKitCoreTests/   契约解码 / 镜像往返 / 同步语义 / 渲染解析 / 缓存 / live / 性能基准测试
  StandKitApp/                 最小 App 工程（@main 壳；模拟器可跑，会话列表读本地库；E2ESeed 种子脚手架）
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

- 无签名/打包（B-5）；askUser 选项卡**只读渲染**（作答入口后续批次接——B-2 发送通道只有 userText/recall 两帧）；ask 卡与 askUser 卡的已答面来自历史行扫描（answerOf），mid-turn 实时作答面后续批。
- 离线先读：镜像数据永不因网络失败被清；「加载更早」按引擎正向 `limit/offset` 分页（合并不删）+ 显示窗增长，下拉刷新走 `latest=true` 尾段覆盖。
- Markdown 子集不含数学/表格/HTML（如实降级为纯文本段落）；工具卡正文不内嵌图片（`🖼 ×N` 语义在原生面由折叠全文承载）。
