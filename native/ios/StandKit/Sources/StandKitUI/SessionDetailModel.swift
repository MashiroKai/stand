// 会话详情模型（B-1：history 真分页 + 镜像；B-2：发件箱发送 + 撤回失效；
// B-3：live 流式集成 + 显示窗口增长 + askUser 作答扫描 + 附件缓存键）。
// 契约①：状态读写不进视图。
//
// 分页语义（与引擎 `GET /api/sessions/{id}/history` 出口对齐）：
//   · 打开/下拉 = latest=true（引擎回填 offset）→ 镜像**尾段覆盖** replaceMessages；
//   · 「加载更早」= 正向腿 limit+offset，游标 = max(0, minSeq - pageSize) →
//     镜像**合并不删** mergeMessages；同时**显示窗口增长**（displayLimit += pageSize）——
//     镜像已镜像的旧行直接进显示窗（长会话滚动主腿），镜像游标到 0 后不再拉网；
//   · 「还有更早」判据 = (minSeq > 0) ||（镜像行数 > 显示窗口）；
//   · 网络失败不动镜像（离线先读），状态行如实降级。
//
// 发送语义（B-2 发件箱）：send() 先写本地发件箱（pending 条立即拼进显示尾段），
// 再走 WS 通道发送；断网/拒发条目留发件箱，重连按序补发（幂等键 clientMessageId
// 兜底）。送达 = 乐观确认——发送后轮询拉取直到同文行落镜。
//
// live 语义（B-3）：observeLive() 消费 LiveUpdateEngine.changes（本会话事件）——
// 在途轮次快照拼显示尾段（流式 AI 气泡 + 工具卡）；done/interrupted 收口后等一拍
// 拉权威行并 clear()（在飞行让位给镜像权威行）。会话列表 live 更新走 "" 通道，
// 由 SessionListModel 消费。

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
    /// 状态行写入（B-4 导入面反馈等；视图层唯一的 statusText 写入口）。
    public func setStatusText(_ text: String?) {
        statusText = text
    }
    /// 撤回在飞（按钮态）。
    public private(set) var isRecalling = false
    /// 在途轮次快照（live 流式面；拼显示尾段；收口对账后为 nil）。
    public private(set) var liveTurn: LiveTurnSnapshot?
    /// askUser 卡已答面：requestId → 作答文本（显示窗内 user 行 answerOf 扫描）。
    public private(set) var resolvedAsks: [String: String] = [:]
    /// askUser 作答在飞（requestId 集合；卡面提交按钮态 + 防双击）。
    public private(set) var isSubmittingAsk: Set<String> = []
    /// 附件存取（磁盘缓存优先；nil = 纯离线且无缓存面）。
    public let attachmentStore: AttachmentStore?
    /// E2E 脚手架（B-2）：置位 = 详情 .task 里自动撤回最后一行（占位可见性腿）。
    public var e2eAutoRecall = false
    /// E2E 脚手架（B-3）：置位 = 详情就位后跑滚动性能探针（读数落盘 + NSLog）。
    public var e2ePerfProbe = false
    /// E2E 脚手架（B-10）：回合折叠腿模式（"expand" = 全摘要行展开；nil = 关）。
    public var e2eTurnMode: String?
    /// 待预填撰写文本（B-4 导入/分享腿：列表工厂下发后清空；详情视图置入 composer）。
    public var pendingComposerText: String?
    /// 撰写草稿（B-5 M4 本地留存：改动即持久 DraftStore，重载/重开恢复；
    /// init 期赋值不触发 didSet——恢复读数在 init 显式打）。
    public var composerDraft: String {
        didSet { drafts.save(composerDraft, sessionId: sessionId) }
    }

    private let drafts: DraftStore
    private let sync: SessionSyncEngine?
    private let outbox: OutboxEngine?
    private let live: LiveUpdateEngine?
    private let mirror: SessionMirror
    private let pageSize: Int
    /// 显示窗口（尾窗行数；「加载更早」增长——长会话滚动主腿）。
    private var displayLimit: Int

    public init(
        mirror: SessionMirror,
        sync: SessionSyncEngine?,
        outbox: OutboxEngine? = nil,
        live: LiveUpdateEngine? = nil,
        attachmentStore: AttachmentStore? = nil,
        sessionId: String,
        title: String,
        pageSize: Int = 50,
        draftStore: DraftStore = DraftStore()
    ) {
        self.mirror = mirror
        self.sync = sync
        self.outbox = outbox
        self.live = live
        self.attachmentStore = attachmentStore
        self.sessionId = sessionId
        self.title = title
        self.pageSize = pageSize
        self.drafts = draftStore
        self.displayLimit = pageSize * 4
        // 本地知识启发：镜像 minSeq > 0 ⇒ 上次同步是从非零 offset 起镜像的 ⇒ 下面还有旧行。
        let localMin = (try? mirror.minSeq(sessionId: sessionId)) ?? 0
        self.hasMoreOlder = localMin > 0
        // B-5 M4 本地留存：恢复上次草稿（init 赋值不触发 didSet，持久面见 DraftStore）。
        self.composerDraft = draftStore.draft(sessionId: sessionId)
        if !composerDraft.isEmpty {
            NSLog("B5DRAFT restored session=\(sessionId) len=\(composerDraft.count)")
        }
    }

    /// 显示重读（零网络）：镜像行（显示窗）+ 发件箱未送达条 + askUser 作答扫描。
    public func reload() {
        messages = (try? mirror.messages(sessionId: sessionId, limit: Int64(displayLimit))) ?? []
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
        resolvedAsks = MessageContent.resolvedAsks(from: messages)
        // 窗口外可能还有已镜像行（长会话滚动腿）。
        let count = (try? mirror.messageCount(sessionId: sessionId)) ?? 0
        let localMin = (try? mirror.minSeq(sessionId: sessionId)) ?? 0
        hasMoreOlder = localMin > 0 || count > messages.count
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
            hasMoreOlder = page.offset > 0 || page.messages.count < (try? mirror.messageCount(sessionId: sessionId)) ?? 0
            statusText = nil
        } catch {
            statusText = "引擎不可达：显示本地镜像"
        }
    }

    /// 「加载更早」：镜像游标 > 0 先拉引擎页（合并不删），再扩显示窗（已镜像旧行直接进窗）。
    public func loadOlder() async {
        guard hasMoreOlder, !isLoadingOlder else { return }
        isLoadingOlder = true
        defer { isLoadingOlder = false }
        if let sync, let minSeq = try? mirror.minSeq(sessionId: sessionId), minSeq > 0 {
            let offset = max(0, Int(minSeq) - pageSize)
            do {
                _ = try await sync.pullHistoryPage(sessionId: sessionId, limit: pageSize, offset: offset)
                statusText = nil
            } catch {
                statusText = "加载更早失败：显示本地镜像"
            }
        }
        displayLimit += pageSize
        reload()
    }

    // MARK: live（B-3 流式面）

    /// 消费 live 变更（详情 .task 常驻循环；视图消失 = 任务取消 = 流迭代退出）。
    public func observeLive() async {
        guard let live else { return }
        var reconciled = false
        for await sid in live.changes where sid == sessionId {
            let snap = live.snapshot(sessionId: sessionId)
            liveTurn = (snap?.hasContent == true) ? snap : nil
            guard let snap, snap.isFinished, !reconciled else { continue }
            // 收口对账（一次性）：等一拍让引擎持久化终行 → 拉权威行 → 清在飞态。
            reconciled = true
            try? await Task.sleep(nanoseconds: 400_000_000)
            await refresh()
            live.clear(sessionId: sessionId)
            liveTurn = nil
            reconciled = false
        }
    }

    /// askUser 卡事件消费（B-4 作答通道）：posed/closed 都触发一次刷新——posed 让
    /// 卡面落镜像行立即可答；closed（根撤单等）收平卡面状态。视图消失 = 任务取消。
    public func observeAsks() async {
        guard let live else { return }
        for await event in live.askEvents {
            let sid: String
            switch event {
            case .posed(let s, _, _): sid = s
            case .closed(let s, _, _): sid = s
            }
            guard sid == sessionId else { continue }
            await refresh()
        }
    }

    // MARK: 发送（B-2 发件箱）

    /// 发送一条文本：**先写本地发件箱**（立即显示 pending 条）→ 触发补发。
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

    // MARK: askUser 作答通道（B-4）

    /// 作答一张 askUser 卡：answers 逐项 = 卡面逐题作答（引擎侧 mkString("\n") 拼注入）。
    /// 发送直发（不发件箱化——卡在站才有作答意义）；写出成功后轮询拉取作答落库行
    ///（user 行 answerOf=requestId，AskAnswerPlacement 落提问会话）至 resolvedAsks
    /// 命中（至多 3×600ms；未命中也停手——下一次刷新自然收平）。返回是否写出成功。
    @discardableResult
    public func answerAsk(requestId: String, answers: [String]) async -> Bool {
        guard let outbox, !isSubmittingAsk.contains(requestId) else { return false }
        isSubmittingAsk.insert(requestId)
        defer { isSubmittingAsk.remove(requestId) }
        let sent = await outbox.sendAskUserAnswer(
            sessionId: sessionId, answers: answers, requestId: requestId)
        guard sent else {
            statusText = "作答未发出：引擎通道未连接"
            return false
        }
        for _ in 0..<3 {
            try? await Task.sleep(nanoseconds: 600_000_000)
            await refresh()
            if resolvedAsks[requestId] != nil { return true }
        }
        return true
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
