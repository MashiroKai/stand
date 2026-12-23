// 会话详情模型（B-1：history 真分页 + 镜像）。契约①：状态读写不进视图。
//
// 分页语义（与引擎 `GET /api/sessions/{id}/history` 出口对齐）：
//   · 打开/下拉 = latest=true（引擎回填 offset）→ 镜像**尾段覆盖** replaceMessages；
//   · 「加载更早」= 正向腿 limit+offset，游标 = max(0, minSeq - pageSize) →
//     镜像**合并不删** mergeMessages（引擎历史行落定后不变，不能清掉已镜像的较新行）；
//   · 「还有更早」判据 = 本次请求 offset > 0（引擎 hasMore 键是向后续页语义，
//     对「更早」方向恒指已持有的行，不用作本游标——见 MirrorConsistencyTests 钉注）；
//   · 网络失败不动镜像（离线先读），状态行如实降级。

import Foundation
import StandKitCore

@MainActor
@Observable
public final class SessionDetailModel {
    public let sessionId: String
    public let title: String
    public private(set) var messages: [MirroredMessage] = []
    /// 镜像游标以下（更早方向）是否可能还有行。
    public private(set) var hasMoreOlder: Bool
    public private(set) var isLoadingOlder = false
    public private(set) var isRefreshing = false
    /// 状态行文案（离线/失败），空 = 无事。
    public private(set) var statusText: String?

    private let sync: SessionSyncEngine?
    private let mirror: SessionMirror
    private let pageSize: Int

    public init(
        mirror: SessionMirror,
        sync: SessionSyncEngine?,
        sessionId: String,
        title: String,
        pageSize: Int = 50
    ) {
        self.mirror = mirror
        self.sync = sync
        self.sessionId = sessionId
        self.title = title
        self.pageSize = pageSize
        // 本地知识启发：镜像 minSeq > 0 ⇒ 上次同步是从非零 offset 起镜像的 ⇒ 下面还有旧行。
        let localMin = (try? mirror.minSeq(sessionId: sessionId)) ?? 0
        self.hasMoreOlder = localMin > 0
    }

    /// 镜像重读（零网络；离线先读的显示原点）。
    public func reload() {
        messages = (try? mirror.messages(sessionId: sessionId, limit: Int64(pageSize * 4))) ?? []
    }

    /// 下拉刷新：拉最新一页（latest=true）尾段覆盖镜像。
    public func refresh() async {
        guard let sync else {
            statusText = "离线：显示本地镜像"
            return
        }
        guard !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        do {
            let page = try await sync.pullLatestHistory(sessionId: sessionId, limit: pageSize)
            reload()
            // 引擎回填 offset>0 ⇒ 窗口之前还有更早的行。
            hasMoreOlder = page.offset > 0
            statusText = nil
        } catch {
            statusText = "引擎不可达：显示本地镜像"
        }
    }

    /// 「加载更早」：游标 = max(0, minSeq - pageSize)，合并不删。
    public func loadOlder() async {
        guard let sync, hasMoreOlder, !isLoadingOlder else { return }
        guard let minSeq = try? mirror.minSeq(sessionId: sessionId), minSeq > 0 else {
            hasMoreOlder = false
            return
        }
        isLoadingOlder = true
        defer { isLoadingOlder = false }
        let offset = max(0, Int(minSeq) - pageSize)
        do {
            let page = try await sync.pullHistoryPage(sessionId: sessionId, limit: pageSize, offset: offset)
            reload()
            // 本页之前是否还有行 = 请求 offset > 0（引擎行落定后不变，页前游标只看这个）。
            hasMoreOlder = offset > 0
            statusText = nil
            _ = page // 页字段在 MirrorConsistencyTests 钉；此处游标自持
        } catch {
            statusText = "加载更早失败：显示本地镜像"
        }
    }
}
