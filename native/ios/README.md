# native/ios — Stand 独立 App 纯原生路线 B（iOS 起步）

路线 B 第一片（B-0 地基批）落位。与 `mobile/`（Capacitor 壳，路线 A / 冻结纪律下不动）完全独立；本目录是**纯原生** iOS 面。

## 结构

```
native/ios/
  StandKit/                    Swift Package（零第三方依赖；契约层 + 本地库 + 同步 + SwiftUI 界面）
    Sources/StandKitCore/      业务逻辑与状态存取（A 稿 :194 契约①：不进界面层）
      Engine/                  引擎 API 客户端契约层（契约②：DTO 逐字段对齐引擎 wire 实形）
      Store/                   本地 SQLite 镜像（schema v1：sessions / messages / sync_state）
      Sync/                    拉取→镜像同步引擎
    Sources/StandKitUI/        SwiftUI 界面（只渲染与输入）
    Tests/StandKitCoreTests/   契约解码 / 镜像往返 / 同步语义测试
  StandKitApp/                 最小 App 工程（@main 壳；模拟器可跑，会话列表读本地库）
```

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

## 边界（本片不做什么）

- 不连真引擎（B-1）；无发件箱（B-2）；无消息详情页（B-3）；无签名/打包（B-5）。
- App 工程首启种 demo 数据（代码内标注 `DEMO SEED`），真数据面等 B-1。
