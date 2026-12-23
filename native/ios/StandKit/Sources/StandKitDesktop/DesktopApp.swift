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
//   · iOS-only 面（本地通知/后台刷新/分享扩展/深链/重签更新安装）本批不装配，
//     登记 native/macos/README.md（桌面更新面将来走 D 系列安装形态）。
// E2E 读数行：B6BOOT（model-ready=镜像就绪，打在引擎刷新前——脚本量 spawn→本行）；
//   B6SYNC（refresh 收平：credential 布尔 + sessions 计数，只记计数不记内容）；
//   B6LIVE（sessions 计数变化 = sessionList 推帧落镜旁证；MainActor 轮询读模型
//   计数，不消费 changes 流——视图 observeListLive 保持唯一消费者）；
//   B6SEND（E2E 发送腿 flush 完成）；B7UPD（B-7 桌面更新通道：desktop.mac 槽位
//   检查结论，只记版本/结论不下载不安装）。
// E2E 注入（环境变量，缺席 = 零开销）：STANDKIT_E2E_OPEN_DETAIL / 
//   STANDKIT_E2E_OUTBOX_SESSION + STANDKIT_E2E_OUTBOX_TEXT（发送腿）。

import SwiftUI
import StandKitCore
import StandKitUI

@main
struct StandKitDesktopApp: App {
    @State private var model: SessionListModel?

    var body: some Scene {
        WindowGroup("Stand") {
            Group {
                if let model {
                    SessionListView(model: model)
                } else {
                    ProgressView("正在打开本地库…")
                }
            }
            .frame(minWidth: 760, minHeight: 520)
            .task { await bootstrap() }
        }
    }

    private func bootstrap() async {
        do {
            let env = ProcessInfo.processInfo.environment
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
            let liveEngine = LiveUpdateEngine(mirror: mirror)
            live = liveEngine
            if config.hasCredential {
                let channel = EngineWebSocketChannel(config: config)
                let engine = OutboxEngine(mirror: mirror, channel: channel)
                outbox = engine
                liveEngine.attach(channel)
                engine.start() // 首次连接 kick：握手开 → connected → 发件箱按序补发
            }

            let m = SessionListModel(mirror: mirror, sync: sync, credentialConfigured: config.hasCredential,
                                     outbox: outbox, live: live, attachmentResolver: resolver)
            if let outbox { m.attachOutbox(outbox) }
            if let live { m.attachLive(live) }

            m.autoOpenDetailId = env["STANDKIT_E2E_OPEN_DETAIL"]
            // 清单地址 → UpdateChecker（URL 平面映射后须 map 成 checker，与 iOS 壳同形）。
            m.updateChecker = env["STANDKIT_UPDATE_MANIFEST_URL"]
                .flatMap { URL(string: $0) }
                .map { UpdateChecker(manifestURL: $0) }
            m.appVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.1.0"

            m.reload()
            model = m
            NSLog("B6BOOT model-ready")

            // B6LIVE 旁证（桌面 live 面读数）：MainActor 轮询读模型计数，1s 粒度，
            // 只在变化时打行——不消费 changes 流（视图 observeListLive 是唯一消费者）。
            if live != nil {
                Task { @MainActor in
                    var last = liveBaseline
                    while !Task.isCancelled {
                        try? await Task.sleep(nanoseconds: 1_000_000_000)
                        let n = m.sessions.count
                        if n != last {
                            last = n
                            NSLog("B6LIVE sessions=\(n)")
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
        } catch {
            // 本地库打不开：保持加载态 + 控制台可见错误（正常首启不应走到）。
            NSLog("StandKitDesktop bootstrap failed: \(error)")
        }
    }
}
