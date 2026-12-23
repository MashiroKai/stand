// 会话列表模型（A 稿 :194 契约①：状态读写不进视图）。
// 离线先读：reload() 只读本地镜像（零网络，秒出）；refreshFromEngine() 是 B-1 的
// 在线腿接缝——本批 api == nil 时不发请求、只更新状态行。

import Foundation
import StandKitCore

@MainActor
@Observable
public final class SessionListModel {
    public private(set) var sessions: [MirroredSession] = []
    public private(set) var activeId: String?
    /// 状态行文案（离线/错误/上次拉取时间），空 = 无事。
    public private(set) var statusText: String?

    /// B-0 为 nil（纯离线）；B-1 接真引擎后注入。
    private var sync: SessionSyncEngine?
    private let mirror: SessionMirror

    public init(storeURL: URL, sync: SessionSyncEngine? = nil) throws {
        let store = try SQLiteStore(url: storeURL)
        self.mirror = try SessionMirror(store: store)
        self.sync = sync
    }

    /// 供 App 壳/测试/预览注入既有镜像（App 首启先种子后建模型时用）。
    public init(mirror: SessionMirror, sync: SessionSyncEngine? = nil) {
        self.mirror = mirror
        self.sync = sync
    }

    /// 本地镜像重读（离线先读腿，零网络）。
    public func reload() {
        do {
            sessions = try mirror.sessions()
            activeId = try mirror.state("active_id")
        } catch {
            statusText = "本地库读取失败：\(error)"
        }
    }

    /// 在线刷新腿（B-1 接真引擎；B-0 无 api 时保持静默、镜像不动）。
    public func refreshFromEngine() async {
        guard let sync else {
            statusText = "离线：显示上次同步的本地数据"
            return
        }
        do {
            _ = try await sync.pullSessionList()
            reload()
            statusText = nil
        } catch {
            statusText = "同步失败，保留本地数据：\(String(describing: error))"
        }
    }
}
