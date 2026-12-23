// Stand 独立 App（纯原生路线 B）—— @main 壳。
// B-0：本地库离线先读 + DEMO 种子；B-1 接真引擎（EngineConfig + 凭据）后：
//   ① 移除 seedDemoIfEmpty 调用与本文件 DEMO 段 ② 注入 SessionSyncEngine。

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
            .task { bootstrap() }
        }
    }

    private func bootstrap() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("StandKit", isDirectory: true)
        let url = base.appendingPathComponent("mirror.sqlite3")
        do {
            let store = try SQLiteStore(url: url)
            let mirror = try SessionMirror(store: store)
            seedDemoIfEmpty(mirror)
            let m = SessionListModel(mirror: mirror)
            m.reload()
            model = m
        } catch {
            // 本地库打不开：保持加载态 + 控制台可见错误（真机首启不应走到）。
            NSLog("StandKit bootstrap failed: \(error)")
        }
    }

    // MARK: DEMO 段（B-1 移除）

    private func seedDemoIfEmpty(_ mirror: SessionMirror) {
        do {
            try SessionDemoSeed.seedIfEmpty(mirror)
        } catch {
            NSLog("StandKit demo seed failed: \(error)")
        }
    }
}
