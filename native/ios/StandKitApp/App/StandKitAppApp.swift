// Stand 独立 App（纯原生路线 B）—— @main 壳。
// B-1：真引擎在线对接——引擎地址/凭据走环境变量装配（EngineConfig.fromEnvironment，
// 值不打日志不落盘）；无凭据 = 显式离线降级态。DEMO 种子已随 B-1 移除：
// 空镜像 + 未同步 = 「还没有会话」空态，首次在线刷新后出现真实会话。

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
            m.reload()
            model = m
            // 首启即在线刷新（无凭据/不可达时是显式降级态，镜像照常显示）。
            await m.refreshFromEngine()
        } catch {
            // 本地库打不开：保持加载态 + 控制台可见错误（真机首启不应走到）。
            NSLog("StandKit bootstrap failed: \(error)")
        }
    }
}
