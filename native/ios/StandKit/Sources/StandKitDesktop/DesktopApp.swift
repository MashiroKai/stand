// Stand 桌面原生 App（纯原生路线 B · B-6 macOS 先行）—— @main 壳。
// 零分叉复用 StandKitCore（契约层/本地镜像/同步/发件箱/live）+ StandKitUI
// （列表/详情视图）——契约①②随包继承，桌面壳只装配不实现。
// 桌面形态差异（相对 iOS 壳 StandKitAppApp）：
//   · 数据自有根 DesktopStorePaths（与引擎 ~/.stand 物理隔离；env
//     STANDKIT_DESKTOP_HOME = E2E 隔离注入面）；
//   · 凭据 DesktopFileCredential：env STANDKIT_GATEWAY_TOKEN 优先，缺席只读
//     ~/.stand/auth.json（同机引擎 file-token；值不打日志不落盘）；
//   · 引擎同机（缺省 http://127.0.0.1:6138）：WS 真直连——iOS 模拟器的 Apple 层
//     限制不存在于桌面，live 推帧/发件箱补发跑真通道；
//   · 分享扩展/后台刷新/重签更新安装 = iOS-only（桌面更新面走 D 系列安装形态）。
// B-8 桌面精修批新增装配：①主题令牌 .tint(DS.accent)（StandKitUI DS.* 令牌面
// 随视图生效）；②本地通知（DesktopNotificationScheduler + NotificationRouter：
// ask 卡到站→横幅，授权在 detached Task 不阻塞计时腿；STANDKIT_NOTIFICATIONS=0
// = E2E 关闭面）；③深链 stand://（DesktopRuntime.dispatchDeepLink 单点路由：
// 通知点按 / onOpenURL / E2E env 注入三入口共用）；④详情打开→收横幅
//（detailOpenedSink → router.clear）。
// E2E 读数行：B6BOOT（model-ready=镜像就绪，打在引擎刷新前——脚本量 spawn→本行）；
//   B6SYNC（refresh 收平：credential 布尔 + sessions 计数，只记计数不记内容）；
//   B6LIVE（sessions 计数变化 = sessionList 推帧落镜旁证；MainActor 轮询读模型
//   计数，不消费 changes 流——视图 observeListLive 保持唯一消费者）；
//   B6SEND（E2E 发送腿 flush 完成）；B7UPD（B-7 桌面更新通道：desktop.mac 槽位
//   检查结论，只记版本/结论不下载不安装）；B8NTF（通知面装配读数：auth 结果与
//   种子投递结论）；B8LINK（深链路由读数：source + 结论）。
// E2E 注入（环境变量，缺席 = 零开销）：STANDKIT_E2E_OPEN_DETAIL /
//   STANDKIT_E2E_OUTBOX_SESSION + STANDKIT_E2E_OUTBOX_TEXT（发送腿）/
//   STANDKIT_E2E_DEEP_LINK（深链腿：stand:// 全 URL）/ STANDKIT_E2E_NOTIFY_SEED=1
//   （通知种子腿：已授权时投一条演示决策）/ STANDKIT_NOTIFICATIONS（通知面开关，
//   缺省 1 = 生产装配；E2E 非通知腿传 0）。
// B-8 返工轮新增：STANDKIT_WINDOW=WxH（对照截图同尺寸腿；缺省 1280x800）+
//   STANDKIT_APPEARANCE=light|dark（显式外观档；缺席 = 跟随系统，与 web 出厂
//   行为一致）+ 读数行 B8APP。窗口形态 .hiddenTitleBar（web 控制台无窗框——
//   内容满窗、红绿灯浮于玻璃卡上）。

import SwiftUI
import StandKitCore
import StandKitUI
#if canImport(AppKit)
import AppKit
#endif

@main
struct StandKitDesktopApp: App {
    @State private var model: SessionListModel?
    /// B-8 通知路由（决策面在 Core NotificationRouter；scheduler = macOS UN 真面）。
    @State private var router: NotificationRouter?
    @Environment(\.scenePhase) private var scenePhase
    /// 初始窗口尺寸（STANDKIT_WINDOW=WxH；缺省 1280x800）。
    private let initialWindowSize: (width: Double, height: Double)

    init() {
        initialWindowSize = Self.parseWindowSpec(
            ProcessInfo.processInfo.environment["STANDKIT_WINDOW"])
    }

    private static func parseWindowSpec(_ spec: String?) -> (width: Double, height: Double) {
        guard let spec, !spec.isEmpty else { return (1280, 800) }
        let parts = spec.split { $0 == "x" || $0 == "X" || $0 == "*" }
        guard parts.count == 2,
              let w = Double(parts[0]), let h = Double(parts[1]), w >= 400, h >= 300 else {
            return (1280, 800)
        }
        return (w, h)
    }

    var body: some Scene {
        WindowGroup("Stand") {
            shell
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: initialWindowSize.width, height: initialWindowSize.height)
    }

    private var shell: some View {
        Group {
            if let model {
                SessionListView(model: model)
            } else {
                ProgressView("正在打开本地库…")
            }
        }
        .frame(minWidth: 760, minHeight: 520)
        .tint(DS.accent)
        .task { await bootstrap() }
        .onOpenURL { url in
            DesktopRuntime.shared.dispatchDeepLink(url, source: "url")
        }
        .onChange(of: scenePhase) { _, phase in
            // 前台态回写通知路由（后台才打扰规则；桌面 active/inactive 二态）。
            router?.appIsActive = (phase == .active)
        }
    }

    private func bootstrap() async {
        do {
            let env = ProcessInfo.processInfo.environment
            // B8APP 读数（外观档 + 窗口尺寸；E2E 对照截图腿的装配旁证）。
            if let appearanceName = env["STANDKIT_APPEARANCE"] {
                #if canImport(AppKit)
                NSApp.appearance = NSAppearance(named: appearanceName == "dark" ? .darkAqua : .aqua)
                #endif
            }
            NSLog("B8APP appearance=\(env["STANDKIT_APPEARANCE"] ?? "system") window=\(Int(initialWindowSize.width))x\(Int(initialWindowSize.height))")

            // B8WIN：defaultSize 在该壳实测被覆盖（探针 900×572，1512×982 屏）——
            // 直接 setFrame 强制主窗到 STANDKIT_WINDOW 尺寸并居中（对照截图腿
            // 需要 web CDP 同口径 1440x900）。非阻塞重试至窗口就位（≤6s）。
            let wantW = initialWindowSize.width, wantH = initialWindowSize.height
            Task { @MainActor in
                for _ in 0..<24 {
                    if let win = NSApp.windows.first(where: { $0.isVisible && $0.contentViewController != nil }) {
                        let vis = NSScreen.main?.visibleFrame
                            ?? win.screen?.visibleFrame
                            ?? NSRect(x: 0, y: 0, width: wantW, height: wantH)
                        win.setFrame(NSRect(x: vis.midX - wantW / 2, y: vis.midY - wantH / 2,
                                            width: wantW, height: wantH), display: true)
                        NSLog("B8WIN forced \(Int(wantW))x\(Int(wantH))")
                        return
                    }
                    try? await Task.sleep(nanoseconds: 250_000_000)
                }
                NSLog("B8WIN no-window-timeout")
            }

            // B9SHOT：应用内自渲染截图（B-9 对照截图腿）。系统 screencapture 在
            // 无头/TCC 重置上下文只出空图（B-8 E2E 实证；macOS 升级重置授权后
            // 区域捕获整腿挂起）——本腿渲染**自有** contentView（不涉 Screen
            // Recording 权限），矢量 PDF → @2x 栅格 = web CDP 2880x1800 同口径。
            // STANDKIT_SHOT_OUT=<abs.png> 启用；STANDKIT_SHOT_DELAY_MS 取数落窗
            // 兜底（默认 4000；截图腿闸门 = B9SHOT wrote= 行）。
            if let shotPath = env["STANDKIT_SHOT_OUT"], !shotPath.isEmpty {
                let shotDelayMs = Double(env["STANDKIT_SHOT_DELAY_MS"] ?? "4000") ?? 4000
                let shotURL = URL(fileURLWithPath: shotPath)
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: UInt64(shotDelayMs * 1_000_000))
                    guard let win = NSApp.windows.first(where: { $0.isVisible && $0.contentViewController != nil }),
                          let content = win.contentView else {
                        NSLog("B9SHOT error=no-window")
                        return
                    }
                    let bounds = content.bounds
                    let pdf = content.dataWithPDF(inside: bounds)
                    guard let img = NSImage(data: pdf) else {
                        NSLog("B9SHOT error=pdf-render")
                        return
                    }
                    let scale: CGFloat = 2
                    guard let rep = NSBitmapImageRep(
                        bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * scale),
                        pixelsHigh: Int(bounds.height * scale), bitsPerSample: 8,
                        samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
                        NSLog("B9SHOT error=bitmap")
                        return
                    }
                    rep.size = bounds.size
                    NSGraphicsContext.saveGraphicsState()
                    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
                    img.draw(in: NSRect(origin: .zero, size: bounds.size))
                    NSGraphicsContext.restoreGraphicsState()
                    guard let png = rep.representation(using: .png, properties: [:]) else {
                        NSLog("B9SHOT error=png-encode")
                        return
                    }
                    do {
                        try png.write(to: shotURL)
                        NSLog("B9SHOT wrote=\(shotPath) px=\(Int(bounds.width * scale))x\(Int(bounds.height * scale))")
                    } catch {
                        NSLog("B9SHOT error=write \(error.localizedDescription)")
                    }
                }
            }

            let support = DesktopStorePaths.appSupportDirectory()
            try FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
            let store = try SQLiteStore(url: DesktopStorePaths.mirrorURL())
            let mirror = try SessionMirror(store: store)

            // 凭据装配：env 优先，缺席只读 ~/.stand/auth.json（值不打日志不落盘）。
            var config = EngineConfig.fromEnvironment()
            if !config.hasCredential, let fileToken = DesktopFileCredential.token(environment: env) {
                config = EngineConfig(baseURL: config.baseURL, credential: .bearer(fileToken))
            }
            let api = URLSessionEngineAPI(config: config)
            let sync = SessionSyncEngine(api: api, mirror: mirror)

            // B-3 媒体面（自有根 Caches）：有凭据才建解析网络腿；纯离线只吃磁盘缓存。
            let caches = DesktopStorePaths.cachesDirectory()
            try? FileManager.default.createDirectory(at: caches, withIntermediateDirectories: true)
            let cache = AttachmentCache(directory: caches.appendingPathComponent("Attachments",
                                                                            isDirectory: true))
            let resolver: MediaAttachmentResolver? = config.hasCredential
                ? MediaAttachmentResolver(api: api, cache: cache) : nil

            // B-2/B-3：有凭据才建 WS 通道（发件箱补发 + live 推帧共用一条连接）；
            // live 引擎常建（无通道 = 纯状态机，零网络开销）。
            // B6LIVE 基线在 attach 前采样（B-7 修复 B-6 埋点竞态）：推帧最早到达点 =
            // attach 之后，基线取其前的镜像计数 ⇒ 之后任何落镜（WS 初始推送/REST 刷新）
            // 必然构成计数变化。原实现基线在轮询 Task 体启动时采样，release 构建时序下
            // WS 初始推送可先于首读落镜（基线被吃成 13）⇒ B6LIVE 永不触发（B-7 E2E 实证）。
            let liveBaseline = (try? mirror.sessions())?.count ?? -1
            var outbox: OutboxEngine?
            var live: LiveUpdateEngine?
            var wsChannel: EngineWebSocketChannel?
            let liveEngine = LiveUpdateEngine(mirror: mirror)
            live = liveEngine
            if config.hasCredential {
                let channel = EngineWebSocketChannel(config: config)
                wsChannel = channel
                let engine = OutboxEngine(mirror: mirror, channel: channel)
                outbox = engine
                liveEngine.attach(channel)
                engine.start() // 首次连接 kick：握手开 → connected → 发件箱按序补发
            }

            let m = SessionListModel(mirror: mirror, sync: sync, credentialConfigured: config.hasCredential,
                                     outbox: outbox, live: live, attachmentResolver: resolver)
            if let outbox { m.attachOutbox(outbox) }
            if let live { m.attachLive(live) }
            // B-9 面板数据面装配：八面板取数走同一引擎 API 契约 + 文件树 WS 通道 +
            // 端点读数（仅 host:port，不含任何凭据值）。
            m.panelAPI = api
            m.wsChannel = wsChannel
            if let host = config.baseURL.host {
                m.engineEndpoint = "\(host):\(config.baseURL.port ?? 6138)"
            }
            m.e2eAutoPanel = env["STANDKIT_E2E_PANEL"]
            // B-10 E2E 脚手架：头部右簇自动开浮层 + 回合折叠腿模式。
            m.e2eAutoHeader = env["STANDKIT_E2E_HEADER"]
            m.e2eTurnDetail = env["STANDKIT_E2E_TURN"]
            // B-11 E2E 脚手架：录音导入真腿注入路径（绕过文件选择器）。
            m.e2eRecImportPath = env["STANDKIT_E2E_REC_IMPORT"]
            m.e2eRecCapture = env["STANDKIT_E2E_REC_CAPTURE"] == "1"
            // B-12 E2E 脚手架：多 chunk 直录腿（分块秒数 + 自动收音毫秒）。
            m.e2eRecChunkSecs = env["STANDKIT_E2E_REC_CHUNK_SECS"] ?? ""
            m.e2eRecCaptureMs = env["STANDKIT_E2E_REC_CAPTURE_MS"] ?? ""
            // B-12 E2E 脚手架：usage 分时曲线自动点开腿。
            m.e2eUsageCurve = env["STANDKIT_E2E_USAGE_CURVE"] == "1"
            // B-13 E2E 脚手架：usage 模型级联 + 点格下钻自动腿。
            m.e2eUsageCascade = env["STANDKIT_E2E_USAGE_CASCADE"] == "1"
            m.e2eUsageDrill = env["STANDKIT_E2E_USAGE_DRILL"] == "1"

            // B-8 通知路由：授权 + ask 流消费走 detached Task（不 await 主流程——
            // 首次授权框永不阻塞 B6BOOT/B6SYNC 计时腿）。STANDKIT_NOTIFICATIONS=0 =
            // E2E 离线腿关闭面（零弹框零打扰）；通知腿显式缺省（=1 生产装配）。
            let notificationsEnabled = env["STANDKIT_NOTIFICATIONS"] != "0"
            let r = NotificationRouter(scheduler: DesktopNotificationScheduler())
            router = r
            // 进详情收横幅（split view 选中/深链打开两形态都经 detailOpenedSink）。
            m.detailOpenedSink = { sid in
                Task { await r.clear(sessionId: sid) }
            }

            m.autoOpenDetailId = env["STANDKIT_E2E_OPEN_DETAIL"]
            // 清单地址 → UpdateChecker（URL 平面映射后须 map 成 checker，与 iOS 壳同形）。
            m.updateChecker = env["STANDKIT_UPDATE_MANIFEST_URL"]
                .flatMap { URL(string: $0) }
                .map { UpdateChecker(manifestURL: $0) }
            m.appVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.1.0"

            m.reload()
            model = m
            DesktopRuntime.shared.listModel = m
            NSLog("B6BOOT model-ready")

            // B8NTF/B8LINK E2E 腿（深链 env 注入走 DesktopRuntime 单点 = 通知点按/onOpenURL
            // 同一路由函数；在 model-ready 后立即派发，读数行先于刷新完成也可判）。
            if let link = env["STANDKIT_E2E_DEEP_LINK"], let url = URL(string: link) {
                DesktopRuntime.shared.dispatchDeepLink(url, source: "e2e")
            }

            // B6LIVE 旁证（桌面 live 面读数）：MainActor 轮询读模型计数，1s 粒度，
            // 只在变化时打行——不消费 changes 流（视图 observeListLive 是唯一消费者）。
            // B9UNREAD（B-9 未读计数面读数）：totalUnread 变化即打行（E2E 未读腿闸门）。
            if live != nil {
                Task { @MainActor in
                    var last = liveBaseline
                    var lastUnread = -1
                    while !Task.isCancelled {
                        try? await Task.sleep(nanoseconds: 1_000_000_000)
                        let n = m.sessions.count
                        if n != last {
                            last = n
                            NSLog("B6LIVE sessions=\(n)")
                        }
                        let unread = m.totalUnread
                        if unread != lastUnread {
                            lastUnread = unread
                            NSLog("B9UNREAD total=\(unread)")
                        }
                    }
                }
            }

            // 首启在线刷新（无凭据/不可达 = 显式降级态，镜像照常显示）。
            await m.refreshFromEngine()
            let count = (try? mirror.sessions())?.count ?? -1
            NSLog("B6SYNC refresh-done credential=\(config.hasCredential) sessions=\(count)")

            // B-7 桌面更新通道读数：desktop.mac 槽位检查（清单地址 env 复用 B-5 面
            // STANDKIT_UPDATE_MANIFEST_URL）。只记版本/结论，不下载不安装——下载安装
            // = Sparkle 实接 / D 系列后续（native/macos/README.md §B-7）。checker 未
            // 配置 = 零开销（生产装配面不变）。
            if let checker = m.updateChecker {
                let outcome = await checker.checkMac(currentVersion: m.appVersion)
                switch outcome {
                case .available(let offer):
                    NSLog("B7UPD update-available version=\(offer.version) sizeBytes=\(offer.sizeBytes) channel=\(offer.channel ?? "-")")
                case .upToDate(let current, let slot):
                    NSLog("B7UPD up-to-date current=\(current) slot=\(slot)")
                case .noDesktopSlot(let current):
                    NSLog("B7UPD no-desktop-slot current=\(current)")
                case .noIOSlot:
                    break // checkMac 不产 ios 槽位读数（ios 面归 B-5 横幅装配）
                case .unreachable(let reason):
                    NSLog("B7UPD unreachable reason=\(reason)")
                }
            }

            // E2E 发送腿：env 注入 → 发件箱入队 → flush（真 WS 通道；幂等键兜底）。
            if let sid = env["STANDKIT_E2E_OUTBOX_SESSION"],
               let text = env["STANDKIT_E2E_OUTBOX_TEXT"], let outbox {
                _ = try? outbox.enqueue(sessionId: sid, content: text)
                await outbox.flush()
                m.reload()
                NSLog("B6SEND flushed session=\(sid) len=\(text.count)")
            }

            // B-8 通知面（detached：授权框/投递永不阻塞上方计时腿读数）。
            if notificationsEnabled {
                let liveEngine = live
                let mirror = mirror
                Task {
                    await r.bootstrap()
                    NSLog("B8NTF auth=\(r.authorized ? 1 : 0)")
                    if let liveEngine {
                        let titleOf: @Sendable (String) -> String = { sid in
                            (try? mirror.sessions())?.first { $0.id == sid }?.name ?? ""
                        }
                        await r.consume(liveEngine.askEvents, titleOf: titleOf)
                    }
                }
                // 通知种子腿（E2E 演示面）：绕过前台压制直接投一条决策——planner 决策面
                //（后台才打扰/幂等）由单测钉；授权未决/被拒 = 不投（零打扰），读数如实。
                if env["STANDKIT_E2E_NOTIFY_SEED"] == "1" {
                    Task {
                        try? await Task.sleep(nanoseconds: 1_500_000_000) // 等 bootstrap 授权落定
                        guard r.authorized else {
                            NSLog("B8NTF presented=0 auth=0")
                            return
                        }
                        if let d = NotificationPlanner.decisionForAsk(
                            sessionId: "e2e-ask-seed", sessionTitle: "B-8 桌面通知样例",
                            requestId: "e2e-notif-\(Int(Date().timeIntervalSince1970))",
                            question: "演示：桌面本地通知横幅", appIsActive: false, alreadyNotified: []) {
                            await r.scheduler.present(d)
                            NSLog("B8NTF presented=1")
                        }
                    }
                }
            }
        } catch {
            // 本地库打不开：保持加载态 + 控制台可见错误（正常首启不应走到）。
            NSLog("StandKitDesktop bootstrap failed: \(error)")
        }
    }
}
