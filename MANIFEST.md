# B-6 桌面原生批 — 批记录

- 台账：#5956（独立 App 纯原生路线 B）
- 分支：`feat/app-native-b6-20261223`，自 feat/base 实测 tip `4a366af95`（B-5 合入点）切出
- 日期：2026-12-23
- 状态：实现与验证完成，E2E 11/11 全绿；不合入（留合入列车）

## 一、做了什么

macOS 原生桌面壳（SwiftUI），**零分叉复用** StandKitCore + StandKitUI（iOS 同一套装配面），
会话列表 + 详情 + 在线同步 + 发件箱补发 + live 推帧全通；附带修复 StandKitCore WS 通道
delegate 缺失根因（该修复同时惠及 iOS）。

### 改动表

| 文件 | 变化 | 行级要点 |
|---|---|---|
| `native/ios/StandKit/Package.swift` | +3 | `.executableTarget(name: "StandKitDesktop", dependencies: ["StandKitCore", "StandKitUI"])` |
| `Sources/StandKitCore/Engine/DesktopFileCredential.swift` | 新 ~51 行 | `#if os(macOS)`：token 装配 `STANDKIT_GATEWAY_TOKEN` 优先 → 缺席只读 `~/.stand/auth.json`（字符串主形态 + `{token\|value}` 对象兜底）→ `STANDKIT_NO_FILE_CREDENTIAL=1` 隔离面；值零打印 |
| `Sources/StandKitCore/Store/DesktopStorePaths.swift` | 新 ~60 行 | 自有根 `~/Library/Application Support/space.mystand.desktop/`（mirror.sqlite3）+ `~/Library/Caches/space.mystand.desktop`；`STANDKIT_DESKTOP_HOME` E2E 隔离注入 |
| `Sources/StandKitDesktop/DesktopApp.swift` | 新 @main ~130 行 | 桌面壳：读数行 B6BOOT（model-ready）/ B6SYNC（refresh-done credential+计数）/ B6LIVE（MainActor 轮询 sessions 计数变化，不抢 changes 流）/ B6SEND（发送腿 flush）；E2E env 透传 `STANDKIT_E2E_OPEN_DETAIL` + `OUTBOX_SESSION/TEXT`。UpdateChecker 装配链 `.flatMap { URL(string:) }.map { UpdateChecker(manifestURL:) }`（87-90 行） |
| `Sources/StandKitCore/Engine/EngineWebSocketChannel.swift` | **根因修复** | 原 `self.session = URLSession(configuration: cfg)` 无 delegate → didOpen/didClose/didComplete 永不回调 → isConnected 永假 → connect() 恒超时 → 发件箱恒不补发、live 推帧死。修法：session 保持 `let`，init 内 super.init() 前创建并挂 `WSDelegateBox`，super.init() 后回填 `delegateBox.channel`；三个 public delegate 方法改 fileprivate handler（handleDidOpen/Close/Complete）；文件尾 `private final class WSDelegateBox: NSObject, URLSessionWebSocketDelegate`（协议方法**不带 override**）。代理豁免（connectionProxyDictionary=[:]，Mac 系统代理 7890）保留 |
| `Tests/StandKitCoreTests/DesktopAssemblyTests.swift` | 新 6 用例 | 凭据 4（env 优先 / auth.json 字符串 / 对象兜底 / 隔离面）+ 路径 2（自有根 / 注入根），`#if os(macOS)` |
| `native/macos/README.md` | 新 | 复用面表、桌面形态契约、构建/E2E 用法、NOT-RUN 登记表 |
| `native/macos/scripts/make-desktop-app.sh` | 新 | swift build + 手工 .app bundle（Info.plist `space.mystand.desktop` / 0.1.0） |
| `native/macos/scripts/desktop-e2e.sh` | 新 ~200 行 | LEG-1 离线冷启动计时 / LEG-2 在线同步 / LEG-3 live 推帧（REST 建会话捕获真实 id）/ LEG-4 发件箱发送（闸门=B2WS didOpen+3s）/ LEG-5 离线降级 / cleanup（DELETE ?permanent=1）/ 共存读数 ×5 |
| `native/ios/StandKitApp/App/StandKitAppApp.swift` | 排序修正 | E2E 发件箱脚手架从 `await r.bootstrap()`（通知授权）之后移到之前——全新安装的授权弹框会挂住后续 await（B-5 注释已记载此坑；sim M6 复跑实证入队未执行）。env-gated，生产行为零变化；与 B-5 更新检查腿同一排序理由 |

## 二、验证读数（全部实测）

### 构建 / 单测（Mac 侧，scratch `~/stand-native-b6-20261223/`）

- `swift build` 全目标过（含 StandKitUI 首次 macOS 编译 + 桌面壳）；唯一 warning 为基线既有 `task` mutable 存储属性警告（非本批引入）。
- `swift test`：XCTest 160/0（154 基线 + 6 新）+ Swift Testing 12/12 = **172 全绿**，exit 0。

### 桌面 E2E 终轮（11/11 PASS，readings.jsonl 为证）

| 腿 | 结果 | 读数 |
|---|---|---|
| LEG-1 离线冷启动 | PASS | spawn→B6BOOT **2280ms**（20ms 轮询上限口径；历史轮 3994/2512/3195） |
| LEG-2 在线同步 | PASS | `B6SYNC refresh-done credential=true sessions=15`（真实引擎会话全镜像） |
| LEG-3 live 推帧 | PASS | `B6LIVE sessions=16`；REST 建会话无跨连接广播（引擎侧登记），WS 初始推送落镜为真 |
| LEG-4 发件箱发送 | PASS | `B6SEND flushed session=dde23abd-e22f-4626-a22e-b5551842b8ff`，**engineRows=1**（幂等键 exactly-once）；发送腿触发真 agent 回合，live 流式响应回桌面 |
| LEG-5 离线降级 | PASS | credential=false，镜像留存 16 会话照常显示 |
| cleanup | DELETE 200 | `?permanent=1` |
| 共存 ×5 | PASS | 引擎 health 200/200；引擎 PID 2445 前后不变；auth.json mtime 未变（App 只读）；App 零监听端口（纯客户端）；持久态全在自有注入根（3 文件） |

### Bonus：iOS sim M6 复跑（验证 WS delegate 修复回溯惠及 iOS）

- 修复后重构建 42s BUILD SUCCEEDED；iPhone 16 Pro sim（BF0C51BA）安装启动：
  - `B5BOOT model-ready` → `B2WS handshake → 127.0.0.1:6138/ws` → **`B2WS didOpen`（握手→开 56ms）**；
  - 镜像同步 **13 会话**（= 当时引擎真实计数，token + REST 同步在 sim 上全通）；
  - 发件箱：入队 → **status=delivered，attempts=1**（exactly-once）；
  - 引擎侧 history total=12，markerRows=1（`"B-6 sim M6 复跑(修复后) 204819"`，type=user）；
  - 清理：会话 DELETE 200，sim App 卸载。
- **归因修订**：B-3/B-5 的「Apple 层模拟器限制」不成立——sim 从未受限，是两个 bug 叠加：
  ① WS 通道 delegate 缺失（本批根因修复）；② E2E 发件箱脚手架排在通知授权弹框之后
  （本批排序修正，B-5 注释已记载弹框挂住 await 的坑）。sim 复跑后两 bug 均消除，全链路通。

### 引擎侧零残留

早期三轮 E2E 的 cleanup 删错 id（引擎用自生成 id，硬编码 id 不存在），REST 所建 3 个
「B6 桌面 live 样例」残留会话已按真实 id 全数 DELETE 200 permanent；加 probe 会话与各轮
E2E 会话清扫后，引擎 `engineSessions=12, b6Residue=0`。

## 三、NOT-RUN 登记

| 项 | 原因 |
|---|---|
| Windows 原生壳（WinUI/Win32） | B-6 范围 = macOS 先行；D 系列 |
| xcodeproj 工程化 / 签名 / 公证 dmg / Sparkle 更新 | D 系列（本批手工 .app bundle 已够 E2E） |
| 桌面通知 / 深链 macOS 面 | 装配面已在（NotificationRouter/深链路由），桌面专调留后续批 |
| UpdateChecker 桌面端 manifest 检查 E2E 腿 | 装配链已通（87-90 行），无远端 manifest 测试源；单测面已盖 |
| 引擎 REST 建会话跨连接 live 广播 | 引擎侧行为（sendSessionList 按连接发送）；引擎批候选，非 App 侧可修 |

## 四、下一批建议

1. **B-7（建议）**：桌面打包形态——xcodeproj 化 + 签名/公证 + dmg + Sparkle 更新腿（接 B-5 检查更新面）。
2. **引擎批候选**：REST 建会话的跨连接 live 广播（会话列表多处同开的真实场景）。
3. **B-3/B-5 归因回写**：sim「Apple 层限制」结论修订为「WS delegate 缺失 + E2E 脚手架顺序」双因（台账注记）。
4. 桌面通知/深链 macOS 专调批。

## 五、红线遵守

- 不 push、不打 tag、不改 VERSION、不重启 :6138 服务、不合入 feat/base。
- 凭据零打印：日志全部 `<redacted>`，token 只经环境变量/子 shell 插值，值未落任何文件/日志。
- 主检出（D:\stand\stand）只读；全部构建/测试经 `Bash(device="Mashiros-MacBook-Pro")`。
- 临时文件服务器（Mac :17399 / Windows :6399）交付前关闭。

## 六、证据索引

- `D:\stand\stand\.stand\tmp\app-native-b6-20261223\evidence\evidence\`：
  - 截图 ×5：`b6-leg1-offline-empty.png` / `b6-leg2-online-list.png` / `b6-leg3-live-list.png` / `b6-leg4-send-detail.png` / `b6-leg5-offline-mirror.png`
  - 腿日志 ×5 + `readings.jsonl`（11 腿读数）+ `create.json`（LEG-3 真实 id 捕获）
- Mac scratch：`~/stand-native-b6-20261223/`（构建产物与 evidence 原始目录）
