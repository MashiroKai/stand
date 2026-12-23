# Stand 桌面原生（路线 B · B-6 macOS 先行）

路线图台账 #5956 批 **B-6「桌面原生」**（macOS SwiftUI 复用 `StandKitCore` 先行、
Windows 原生后续；与自带引擎安装形态 D 系列对齐为后续批）——本支落地**首个桌面切片**：
macOS 壳装配 + 会话列表/详情 + 在线同步跑通 + 共存契约。

## 复用面（零分叉）

| 层 | 复用 | 说明 |
|---|---|---|
| 契约层 | `StandKitCore/Engine`（EngineAPI DTO / WS 通道 / 请求工厂） | 与 iOS 同一套 wire 对齐与解码测试 |
| 本地镜像 | `StandKitCore/Store`（SQLiteStore / SessionMirror） | 离线先读；桌面自有根路径见下 |
| 同步/发件箱/live | `StandKitCore/Sync` + `Live` | 会话列表/详情在线同步、WS 补发、sessionList 推帧落镜 |
| 界面 | `StandKitUI`（SessionListView / SessionDetailView / MessageViews） | 视图零改动复用（B-0 起按 macOS 宿主编译面写） |
| 桌面壳 | `Sources/StandKitDesktop/DesktopApp.swift`（@main） | 只装配：路径/凭据/通道/读数行 |

包目标（`native/ios/StandKit/Package.swift`）：`.executableTarget(name: "StandKitDesktop")`
（macOS 14+；iOS xcodebuild 腿只编 Core/UI scheme 不受影响）。

## 桌面形态契约

- **数据自有根**：`~/Library/Application Support/space.mystand.desktop/`（镜像
  `mirror.sqlite3`）+ `~/Library/Caches/space.mystand.desktop/`（附件缓存）。
  与引擎数据根 `~/.stand` **物理分离**；env `STANDKIT_DESKTOP_HOME` = E2E 隔离注入面。
- **凭据**（`DesktopFileCredential`）：env `STANDKIT_GATEWAY_TOKEN` 优先（E2E 注入面），
  缺席**只读** `~/.stand/auth.json`（引擎 `GatewayClient.readToken` 同源同形：JSON
  字符串主形态 + `{token|value}` 对象兜底）。值只进请求头出站瞬间，不打日志不落盘；
  env `STANDKIT_NO_FILE_CREDENTIAL=1` = 纯无凭据形态（E2E 离线腿确定性）。
- **引擎地址**：缺省同机 `http://127.0.0.1:6138`（`STANDKIT_ENGINE_URL` 可覆盖）。
  桌面与引擎同机 = WS 真直连，iOS 模拟器的 Apple 层限制不存在。
- **共存判据**（`desktop-e2e.sh` 内置读数）：引擎 health 只读 200 前后不变；
  `:6138` 监听者 PID 前后不变；`auth.json` mtime 不被改写（只读面）；
  App 进程**零监听端口**（纯客户端）；App 持久态全在自有根。

## 构建 / 运行 / E2E（Mac）

```bash
native/macos/scripts/make-desktop-app.sh            # swift build + .app bundle 装配
open .build/desktop-app/StandKitDesktop.app          # 或直接跑 Contents/MacOS 二进制
native/macos/scripts/desktop-e2e.sh --app <app> --token-from ~/.stand/auth.json --out <evidence-dir>
```

E2E 腿：LEG-1 离线先读冷启动（spawn→B6BOOT 计时）/ LEG-2 在线同步（真会话镜像）/
LEG-3 live 推帧（WS `sessionList` 落镜；REST 建会话若引擎无跨连接广播则走重连初始推送腿）/
LEG-4 发件箱真通道发送（引擎 history 复核）/ LEG-5 离线降级显示 + 共存读数 + 沙盒会话
DELETE 清理。App 读数行：`B6BOOT` / `B6SYNC` / `B6LIVE` / `B6SEND`（同 iOS 壳 B5* 纪律：
只记计数与结论，凭据零打印）。

## 本批 NOT-RUN 登记（不静默）

| 项 | 前置 | 归属 |
|---|---|---|
| Windows 原生壳 | B-6 后续切片（路线图口径「Windows 原生后续」） | B-6 续批 |
| xcodeproj / 图标 / 代码签名 / 公证 / dmg | D 系列安装形态批（本切片用手工 bundle 壳 + arm64 ad-hoc） | D 系列 |
| 桌面更新检查装配 | 发布清单桌面槽位（本批代码面已备：`STANDKIT_UPDATE_MANIFEST_URL` 传入即生效） | 发布批 |
| 本地通知 / 后台刷新 / 分享扩展 / 深链 | iOS-only 面的 macOS 对应物（UN 桌面适配 / 无 BGTask 语义 / Services 面研究） | B-6 续批 |
| composer 人工发送腿（键鼠注入） | 无自动化注入面；E2E 发送腿走发件箱真通道（LEG-4） | 真人复核 |
| 引擎 REST 建会话的跨连接 live 广播 | 引擎侧能力（`sendSessionList` 现为按连接发送；已核触发点） | 引擎批（登记） |
