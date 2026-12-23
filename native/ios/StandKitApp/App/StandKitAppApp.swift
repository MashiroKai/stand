// Stand 独立 App（纯原生路线 B）—— @main 壳。
// B-1：真引擎在线对接——引擎地址/凭据走环境变量装配（EngineConfig.fromEnvironment，
// 值不打日志不落盘）；无凭据 = 显式离线降级态。DEMO 种子已随 B-1 移除：
// 空镜像 + 未同步 = 「还没有会话」空态，首次在线刷新后出现真实会话。
// B-2：WS 发送通道 + 发件箱（发送先写本地，重连按序补发，幂等键兜底）。
// 无凭据 = 不建通道（发件箱条目留本地，纯离线形态）。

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
            let m = SessionListModel(mirror: mirror, sync: sync, credentialConfigured: config.hasCredential)
            // E2E 脚手架（B-1）：STANDKIT_E2E_OPEN_DETAIL=<sessionId> → 镜像就绪后自动推详情。
            m.autoOpenDetailId = ProcessInfo.processInfo.environment["STANDKIT_E2E_OPEN_DETAIL"]
            // E2E 脚手架（B-2）：STANDKIT_E2E_RECALL=1 → 详情 .task 自动撤回最后一行（占位可见）。
            if ProcessInfo.processInfo.environment["STANDKIT_E2E_RECALL"] == "1" {
                m.e2eAutoRecallDetail = true
            }
            // B-2：有凭据才建 WS 发送通道 + 发件箱（无凭据 = 纯离线形态，零发送面）。
            let env = ProcessInfo.processInfo.environment
            var outbox: OutboxEngine?
            if config.hasCredential {
                let channel = EngineWebSocketChannel(config: config)
                let engine = OutboxEngine(mirror: mirror, channel: channel)
                outbox = engine
                m.attachOutbox(engine)
                engine.start() // 首次连接 kick：握手开 → connected → 发件箱按序补发
            }
            m.reload()
            model = m
            // 首启即在线刷新（无凭据/不可达时是显式降级态，镜像照常显示）。
            await m.refreshFromEngine()
            // B-2 E2E 脚手架：STANDKIT_E2E_OUTBOX_SESSION=<sid> + STANDKIT_E2E_OUTBOX_TEXT=<text>
            // → 自动入队一条（离线腿用引擎 URL 指向死端口；在线腿连真引擎观察补发）。
            if let sid = env["STANDKIT_E2E_OUTBOX_SESSION"],
               let text = env["STANDKIT_E2E_OUTBOX_TEXT"], let outbox {
                _ = try? outbox.enqueue(sessionId: sid, content: text)
                await outbox.flush()
                m.reload()
            }
        } catch {
            // 本地库打不开：保持加载态 + 控制台可见错误（真机首启不应走到）。
            NSLog("StandKit bootstrap failed: \(error)")
        }
    }
}
