// 会话详情模型（B-1：history 真分页 + 镜像；B-2：发件箱发送 + 撤回失效）。
// 契约①：状态读写不进视图。
//
// 分页语义（与引擎 `GET /api/sessions/{id}/history` 出口对齐）：
//   · 打开/下拉 = latest=true（引擎回填 offset）→ 镜像**尾段覆盖** replaceMessages；
//   · 「加载更早」= 正向腿 limit+offset，游标 = max(0, minSeq - pageSize) →
//     镜像**合并不删** mergeMessages（引擎历史行落定后不变，不能清掉已镜像的较新行）；
//   · 「还有更早」判据 = 本次请求 offset > 0（引擎 hasMore 键是向后续页语义，
//     对「更早」方向恒指已持有的行，不用作本游标——见 MirrorConsistencyTests 钉注）；
//   · 网络失败不动镜像（离线先读），状态行如实降级。
//
// 发送语义（B-2 发件箱）：send() 先写本地发件箱（pending 条立即拼进显示尾段），
// 再走 WS 通道发送；断网/拒发条目留发件箱，重连按序补发（幂等键 clientMessageId
// 兜底）。送达 = 乐观确认（帧写出即受理；引擎有声回执 workRefused/error 纠偏回
// pending，messageDuplicate 收据钉已送达）——历史 REST 行不带 messageId（实测），
// 发送后轮询拉取直到同文行落镜，气泡从「待发送」无缝换成权威行。

import Foundation
import StandKitCore

/// 发件箱待发/在途条的显示行（pending/sending；与镜像行分列，视图分别渲染状态面）。
public struct PendingSendDisplay: Equatable, Sendable, Identifiable {
    public let id: String
    public let text: String
    public let createdAtMs: Int64
    public let status: String
    public let attempts: Int64
    public let lastError: String?
}

@MainActor
@Observable
public final class SessionDetailModel {
    public let sessionId: String
    public let title: String
    public private(set) var messages: [MirroredMessage] = []
    /// 发件箱未送达条（pending/sending），拼在 messages 尾段显示。
    public private(set) var pendingSends: [PendingSendDisplay] = []
    /// 镜像游标以下（更早方向）是否可能还有行。
    public private(set) var hasMoreOlder: Bool
    public private(set) var isLoadingOlder = false
    public private(set) var isRefreshing = false
    /// 状态行文案（离线/失败），空 = 无事。
    public private(set) var statusText: String?
    /// 撤回在飞（按钮态）。
    public private(set) var isRecalling = false
    /// E2E 脚手架（B-2）：置位 = 详情 .task 里自动撤回最后一行（占位可见性腿）。
    /// App 壳从 STANDKIT_E2E_RECALL 装配经 makeDetailModel 传入；缺席 = false。
    public var e2eAutoRecall = false

    private let sync: SessionSyncEngine?
    private let outbox: OutboxEngine?
    private let mirror: SessionMirror
    private let pageSize: Int

    public init(
        mirror: SessionMirror,
        sync: SessionSyncEngine?,
        outbox: OutboxEngine? = nil,
        sessionId: String,
        title: String,
        pageSize: Int = 50
    ) {
        self.mirror = mirror
        self.sync = sync
        self.outbox = outbox
        self.sessionId = sessionId
        self.title = title
        self.pageSize = pageSize
        // 本地知识启发：镜像 minSeq > 0 ⇒ 上次同步是从非零 offset 起镜像的 ⇒ 下面还有旧行。
        let localMin = (try? mirror.minSeq(sessionId: sessionId)) ?? 0
        self.hasMoreOlder = localMin > 0
    }

    /// 显示重读（零网络）：镜像行 + 发件箱未送达条（已送达条被镜像权威行取代）。
    public func reload() {
        messages = (try? mirror.messages(sessionId: sessionId, limit: Int64(pageSize * 4))) ?? []
        let entries = (try? mirror.pendingOutbox(sessionId: sessionId)) ?? []
        pendingSends = entries.map { e in
            PendingSendDisplay(
                id: e.clientMessageId,
                text: e.content,
                createdAtMs: e.createdAtMs,
                status: e.status,
                attempts: e.attempts,
                lastError: e.lastError)
        }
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

    // MARK: 发送（B-2 发件箱）

    /// 发送一条文本：**先写本地发件箱**（立即显示 pending 条）→ 触发补发。
    /// 帧写出 = 引擎受理（乐观确认）；随后轮询拉取直到该行落进镜像（气泡从
    /// 「待发送」无缝换成权威行）。发送失败留发件箱（重连按序补发）。
    /// 返回入队的幂等键。
    @discardableResult
    public func send(_ text: String) async -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let outbox else { return nil }
        let entry: OutboxEntry
        do {
            entry = try outbox.enqueue(sessionId: sessionId, content: trimmed)
        } catch {
            statusText = "本地库写入失败：\(error)"
            return nil
        }
        reload() // 本地先见
        await outbox.flush()
        await awaitLanded(entry.clientMessageId, text: trimmed)
        return entry.clientMessageId
    }

    /// 送达收口：轮询（拉 latest + 重读）直到该条离开发件箱且镜像尾窗出现同文行；
    /// 条目回 pending（发送失败）⇒ 立即停手留显示（重连补发）；8s 未落也如实停
    /// （下次刷新自然收平）。
    private func awaitLanded(_ cmid: String, text: String) async {
        for _ in 0..<16 {
            if let entry = try? mirror.outboxEntry(clientMessageId: cmid),
               entry.status == OutboxEntry.statusPending {
                reload()
                return
            }
            if (try? mirror.pendingOutbox(sessionId: sessionId))?.isEmpty == true {
                let landed = (try? mirror.messages(sessionId: sessionId, limit: Int64(pageSize)))?
                    .contains { $0.type == "user" && $0.text == text }
                if landed == true {
                    reload()
                    return
                }
            }
            await refresh()
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        reload()
    }

    /// 撤回该会话最后一条用户消息：引擎删行 → 镜像标占位；未成 ⇒ 回读历史收平。
    public func recallLastUserMessage() async {
        guard let outbox, !isRecalling else { return }
        isRecalling = true
        defer { isRecalling = false }
        let success = await outbox.recallLastUserMessage(sessionId: sessionId)
        if success {
            reload() // 占位行立即可见
        } else {
            statusText = "撤回未成：显示本地镜像"
            await refresh()
        }
    }

    /// 有在途/待发条时轻轮询（重连补发流的 UI 收口：状态推进 + 送达后拉取落镜）。
    /// pending 清零后停走——常态零开销。
    public func pollWhilePending() async {
        for _ in 0..<60 { // 至多 60s：E2E/慢网兜底上限
            guard let pending = try? mirror.pendingOutbox(sessionId: sessionId), !pending.isEmpty else {
                return
            }
            reload()
            await refresh()
            try? await Task.sleep(nanoseconds: 1_000_000_000)
        }
    }
}
