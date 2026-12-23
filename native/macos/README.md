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

## B-8 桌面精修批（2026-12-23 批）

web 控制台设计令牌逐项对账（作者 22:37 令「原生桌面端 手机端都要保留 stand 的设计
风格」落地批）+ 桌面通知/深链 macOS 专调 + 桌面观感精修（B-6/B-7 NOT-RUN 表中
「本地通知/深链」桌面面的清账批）：

| 件 | 落地面 |
|---|---|
| **设计令牌层**（主项） | `StandKitUI/DesignTokens.swift`（新）：web `--ds-*` 令牌表逐项镜像——色板 22 项亮暗双档（base.css 两块）/ 字阶 9 档（§②）/ 圆角 9 档（§⑤）/ 间距 11 档（§④ 4px 栅格 + 半步例外档）。对账机器判据 = `Tests/StandKitUITests/DesignTokenParityTests.swift`（夹具钉 web 取值，断言 DS 账本逐项相等；改值三处同步：web 表 → 夹具 → 账本） |
| **视图接线** | SessionList 行（头像 40 / 标题 13.5·500 / 预览 12 muted / 时间 11 muted，= web 会话行统一令牌）；user 泡（#95ec69 右贴 + 底右 badge 4 小角 + 14.5px 字）/ AI 泡（surface 左贴 + radius 16）/ 工具卡状态色（--status-success/error-icon 双档）/ askUser 卡/权限卡 warn 档；根 `.tint(DS.accent)` 品牌绿（原 SwiftUI 默认蓝） |
| **桌面双栏** | macOS `NavigationSplitView`（侧栏列表 + 主栏详情，对齐 web 控制台桌面形态）；iOS 保持 NavigationStack 推移形态 |
| **桌面通知** | `StandKitDesktop/DesktopNotifications.swift`（新）：`DesktopNotificationScheduler`（UN 真面）+ `NotificationRouter`（Core 决策面零分叉）装配：ask 卡到站→横幅；横幅点按→深链开会话；进详情收横幅（detailOpenedSink→clear）；前台态 scenePhase 回写。授权在 detached Task（永不阻塞计时腿）；`STANDKIT_NOTIFICATIONS=0` = E2E 关闭面 |
| **深链 stand://** | Info.plist `CFBundleURLTypes`（scheme = stand，与 iOS 同语义）；路由单点 `DesktopRuntime.dispatchDeepLink`：通知点按 / `onOpenURL`（安装形态 LS 路由）/ E2E env `STANDKIT_E2E_DEEP_LINK` 三入口共用。读数行 `B8LINK` |
| **E2E +LEG-7** | `desktop-e2e.sh`：LEG-7 深链路由腿（`stand://session/<sid>` → `B8LINK opened=<sid>` + 通知面装配读数 `B8NTF auth=`，informational）；非通知腿一律 `STANDKIT_NOTIFICATIONS=0` |

```bash
# Mac 全管线不变；深链腿读数：
#   B8LINK source=e2e opened=<sid>   # 深链路由（通知点按/onOpenURL 同函数）
#   B8NTF auth=1 presented=1         # 通知装配 + 种子投递（informational）
```

## B-7 桌面打包形态（2026-12-23 批）

xcodeproj / 签名 / dmg / 更新通道四件打包面（B-6 NOT-RUN 表中前四项的落地批）：

| 件 | 落地面 |
|---|---|
| **xcodeproj 工程化** | `scripts/make-xcodeproj.py`（python3 stdlib，零依赖；确定性 UUID 重跑 diff 稳定）。生成 `project/StandKit.xcodeproj`：app target `StandKitDesktop`（macOS 14+，bundle `space.mystand.desktop`）直编 `Sources/StandKitDesktop/*.swift`，`XCLocalSwiftPackageReference` 包裹本地 SPM 包并链接 `StandKitCore`/`StandKitUI` 包产品（包内 executableTarget 不被引用不构建，与 @main 无冲突）。共享 scheme 随生成 |
| **Info.plist / entitlements** | `app/Info.plist`（显示名 Stand Desktop / 版本戳由发布脚本 PlistBuddy 注入）+ `app/StandKitDesktop.entitlements`（App Sandbox 关 + network.client；沙盒裁定 = D 系列） |
| **签名** | ad-hoc：`scripts/make-release-bundle.sh`（生成工程 → xcodebuild → 版本戳 → `codesign --sign - --options runtime` + entitlements → `codesign -v` 校验；`spctl` rejected 为无 Developer ID 的预期读数）。**Developer ID 签名 + 公证 = NOT-RUN**（需作者证书/App Store Connect API key） |
| **dmg** | `scripts/make-dmg.sh`：staging（.app + /Applications 软链）→ `hdiutil create UDZO` → 只读挂载回验（app 在位 + 签名仍有效）。产物名 `stand-desktop-<ver>-mac.dmg` 形合 `publish-update.py --desktop-mac` 命名约定 |
| **更新通道（等价面）** | 清单面：`artifacts.desktop.mac` 槽位（B-7 起 `publish-update.py --desktop-*` 槽位带 `version`，与 ios 槽同形）；Swift 面：`UpdateChecker.checkMac`（StandKitCore，宽进解码 + 旧形清单显式降级）；壳面：`DesktopApp` 读数行 `B7UPD`（env `STANDKIT_UPDATE_MANIFEST_URL` 复用 B-5 面；只读数不下载不安装）；E2E：`desktop-e2e.sh` LEG-6（本地清单源 fixture） |
| **Sparkle 交换路径（骨架）** | `make-xcodeproj.py --sparkle`（挂远程包引用，前置 Mac 可达 github 或本地包缓存）+ `scripts/make-appcast.py`（Sparkle 2 形 appcast.xml，EdDSA 签名槽位占位）。**实接 = NOT-RUN**（Mac 无出网 + EdDSA 私钥面）；实接时 Info.plist 需加 `SUFeedURL` + `SUEnableAutomaticChecks` 两键 |

B-7 附带：`UpdateChecker` 加桌面槽解码（`DesktopAppSlot`/`DesktopArtifacts`，version 可缺
席——旧形清单显式降级不猜不回退）+ 4 个单测；`publish-update.py` 桌面槽补 `version`
键（additive，`stand-desktop-rollout resolve_slot` 用 `.get()` 读关键三字段不受影响）。

```bash
# Mac 全管线（构建 → dmg → appcast 占位）：
native/macos/scripts/make-release-bundle.sh -v 0.1.0 -b 1
native/macos/scripts/make-dmg.sh -v 0.1.0 .build/release-app/StandKitDesktop.app
python3 native/macos/scripts/make-appcast.py --dmg <dmg> --base-url https://…/ --version 0.1.0
```

## 本批 NOT-RUN 登记（不静默）

| 项 | 前置 | 归属 |
|---|---|---|
| Windows 原生壳 | B-6 后续切片（路线图口径「Windows 原生后续」） | B-6 续批 |
| xcodeproj / dmg / 桌面更新通道 | **B-7 已落地**（见上 §B-7） | — |
| Developer ID 签名 + 公证（notarization） | 作者 Apple Developer 证书 + App Store Connect API key（notarytool 凭据）；前置腿需作者 GUI/凭据面。ad-hoc 产物本机可跑，Gatekeeper `spctl` rejected 为预期读数 | 证书面（NOT-RUN） |
| Sparkle 实接（框架 + EdDSA 签名 feed） | Mac 无出网（github 000，实测）无法拉远程包；EdDSA 签名需 `sign_update` 工具 + 私钥。交换面已备（`make-xcodeproj.py --sparkle` + `make-appcast.py`） | Mac 出网/本地包缓存 + 私钥面（NOT-RUN） |
| 应用图标（.icns / AssetCatalog） | 需设计源图；Info.plist 已备 CFBundleIconFile 追加位 | 设计/后续批 |
| 桌面更新「下载+安装」动作面 | 下载/安装 = Sparkle 实接或 D 系列安装器语义（本批只读数） | Sparkle/D 系列 |
| 本地通知 / 深链 | **B-8 已落地**（UN 真面 + stand:// 深链 + 横幅点按路由，见上 §B-8） | — |
| 后台刷新 / 分享扩展 | iOS-only 语义（无 BGTask 桌面对应物；Services 面研究） | B-6 续批 |
| composer 人工发送腿（键鼠注入） | 无自动化注入面；E2E 发送腿走发件箱真通道（LEG-4） | 真人复核 |
| 引擎 REST 建会话的跨连接 live 广播 | 引擎侧能力（`sendSessionList` 现为按连接发送；已核触发点） | 引擎批（登记） |
