// Stand 独立 App（纯原生路线 B）—— @main 壳。
// B-1：真引擎在线对接——引擎地址/凭据走环境变量装配（EngineConfig.fromEnvironment，
// 值不打日志不落盘）；无凭据 = 显式离线降级态。DEMO 种子已随 B-1 移除：
// 空镜像 + 未同步 = 「还没有会话」空态，首次在线刷新后出现真实会话。
// B-2：WS 发送通道 + 发件箱（发送先写本地，重连按序补发，幂等键兜底）。
// 无凭据 = 不建通道（发件箱条目留本地，纯离线形态）。
// B-3：媒体附件离线缓存（AttachmentCache + MediaAttachmentResolver）+ 流式 live
// 更新（LiveUpdateEngine 挂同一 WS 通道的事件流）+ E2E 种子脚手架（E2ESeed.swift，
// 环境变量驱动；缺席 = 零开销）。

import SwiftUI
import StandKitCore
import StandKitUI

@main
struct StandKitAppApp: App {
    @State private var model: SessionListModel?

    var body: some Scene {
        WindowGroup {
            Group {
                if let model {
                    SessionListView(model: model)
                } else {
                    ProgressView("正在打开本地库…")
                }
            }
            .task { await bootstrap() }
        }
    }

    private func bootstrap() async {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("StandKit", isDirectory: true)
        let url = base.appendingPathComponent("mirror.sqlite3")
        do {
            let store = try SQLiteStore(url: url)
            let mirror = try SessionMirror(store: store)
            let config = EngineConfig.fromEnvironment()
            let api = URLSessionEngineAPI(config: config)
            let sync = SessionSyncEngine(api: api, mirror: mirror)
            let env = ProcessInfo.processInfo.environment

            // B-3 媒体面：附件磁盘缓存（Caches/StandKitAttachments）+ 解析器
            // （有凭据才建网络腿；纯离线只吃磁盘缓存）。
            let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            let cache = AttachmentCache(directory: caches.appendingPathComponent("StandKitAttachments",
                                                                            isDirectory: true))
            let resolver: MediaAttachmentResolver? = config.hasCredential
                ? MediaAttachmentResolver(api: api, cache: cache) : nil

            // B-2/B-3：有凭据才建 WS 通道（发件箱补发 + live 推帧共用一条连接）；
            // live 引擎常建（无通道 = 纯状态机：E2E 种子注入/测试面可用，零网络开销）。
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

            // E2E 脚手架（B-1/B-2/B-3）：环境变量驱动的镜像种子与自动开详情。
            m.autoOpenDetailId = env["STANDKIT_E2E_OPEN_DETAIL"]
            if env["STANDKIT_E2E_RECALL"] == "1" {
                m.e2eAutoRecallDetail = true
            }
            if let sid = E2ESeed.renderSeedIfRequested(env, mirror: mirror), m.autoOpenDetailId == nil {
                m.autoOpenDetailId = sid
            }
            if let sid = E2ESeed.perfSeedIfRequested(env, mirror: mirror), m.autoOpenDetailId == nil {
                m.autoOpenDetailId = sid
                m.e2ePerfProbe = true
            }

            m.reload()
            model = m
            // 首启即在线刷新（无凭据/不可达时是显式降级态，镜像照常显示）。
            await m.refreshFromEngine()
            // E2E 脚手架（B-2）：自动入队一条（离线腿用死端口；在线腿连真引擎观察补发）。
            if let sid = env["STANDKIT_E2E_OUTBOX_SESSION"],
               let text = env["STANDKIT_E2E_OUTBOX_TEXT"], let outbox {
                _ = try? outbox.enqueue(sessionId: sid, content: text)
                await outbox.flush()
                m.reload()
            }
            // E2E 脚手架（B-3）：live 在飞种子（流式面截图腿；模拟器 WS 静默失败的绕行）。
            E2ESeed.liveSeedIfRequested(env, live: live)
        } catch {
            // 本地库打不开：保持加载态 + 控制台可见错误（真机首启不应走到）。
            NSLog("StandKit bootstrap failed: \(error)")
        }
    }
}
