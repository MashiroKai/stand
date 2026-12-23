// 发件箱引擎（B-2）：发送先写本地（立即可见）→ 尝试引擎发送 → 断网/拒发留发件箱
// → 重连按序补发。幂等键 = clientMessageId（UUID），同键重发被服务端
// AgentSession.checkDuplicate 去重并回 messageDuplicate 收据（先收过 ⇒ 视同送达）。
//
// 送达确认两条腿：
//   ① messageDuplicate 收据（重发场景的显式应答）；
//   ② 镜像对账：history 行的 messageId 键（引擎 withMessageId 回显）== clientMessageId
//      ⇒ 引擎已持久化该行（首发场景的确认）。
// 其余状态（sending 悬置）由下一次 flush/refresh 收口——镜像写语义（尾段覆盖）保证
// 引擎权威行最终落位，本地行只是过渡显示。

import Foundation

/// 发件箱引擎。无可变自有状态（全部落在锁保护的 mirror + channel 接线）⇒ @unchecked Sendable。
public final class OutboxEngine: @unchecked Sendable {
    public let mirror: SessionMirror
    public let channel: (any EngineSendChannel)?

    private var flushTask: Task<Void, Never>?
    private let flushLock = NSRecursiveLock()

    /// channel 收据流/连接流的消费任务（init 里启动；close 时取消）。
    private var wiringTasks: [Task<Void, Never>] = []

    public init(mirror: SessionMirror, channel: (any EngineSendChannel)?) {
        self.mirror = mirror
        self.channel = channel
        if let channel {
            wiringTasks.append(Task { [weak self] in
                for await _ in channel.connected {
                    guard let self else { return }
                    // 重连建立 ⇒ 按序补发（幂等键兜底，重复帧服务端去重）。
                    await self.flush()
                }
            })
            wiringTasks.append(Task { [weak self] in
                for await receipt in channel.receipts {
                    guard let self else { return }
                    self.handle(receipt)
                }
            })
        }
    }

    deinit {
        flushTask?.cancel()
        wiringTasks.forEach { $0.cancel() }
    }

    // MARK: 入队（发送先写本地）

    /// 入队一条待发送消息：写 outbox 行（pending）。**先写本地库**——UI 立即可见
    /// （SessionDetailModel.reload 把 pending 行拼到显示尾段），网络成败不影响本地在册。
    @discardableResult
    public func enqueue(sessionId: String, content: String, clientMessageId: String? = nil) throws -> OutboxEntry {
        try mirror.enqueueOutbox(sessionId: sessionId, content: content, clientMessageId: clientMessageId)
    }

    // MARK: 按序补发

    /// 全局按序补发（created_at_ms ASC，跨会话也按序；同一时刻至多一个 flush 在跑）。
    /// 传输失败 = 停在该条（保持 pending，last_error 记因）——通道已坏，后面的条目
    /// 也不必再试；下个 connected 事件（自动重连成功）会再触发 flush。
    public func flush() async {
        let started = flushLock.withLock {
            if flushTask != nil { return false }
            flushTask = Task { [weak self] in await self?.flushInner() }
            return true
        }
        guard started else { return }
        await flushTask?.value
        flushLock.withLock { flushTask = nil }
    }

    private func flushInner() async {
        guard let channel else { return } // 纯离线形态（B-0）：条目永久留发件箱
        guard (try? await channel.connect()) != nil else { return }
        let pending = (try? mirror.allPendingOutbox()) ?? []
        for entry in pending {
            // 已送达的（并发窗口里被收据/对账收口）跳过。
            guard (try? mirror.outboxEntry(clientMessageId: entry.clientMessageId))??.status
                != OutboxEntry.statusDelivered else { continue }
            try? mirror.markOutboxSending(clientMessageId: entry.clientMessageId)
            do {
                try await channel.sendUserText(
                    sessionId: entry.sessionId, content: entry.content,
                    clientMessageId: entry.clientMessageId)
                // 帧已写出：状态停在 sending，等确认腿
                //（messageDuplicate 收据 / 下一次 history 拉取对账）。
            } catch {
                try? mirror.markOutboxFailed(
                    clientMessageId: entry.clientMessageId,
                    error: String(describing: error))
                return // 通道坏 ⇒ 本轮补发到此为止
            }
        }
    }

    // MARK: 收据处理

    /// messageDuplicate = 先收过同键 ⇒ 已送达（不再起第二 turn）；workRefused/error =
    /// 留在发件箱（sending 条目回 pending，等待下轮补发）。
    public func handle(_ receipt: EngineSendReceipt) {
        switch receipt {
        case .duplicate(let cmid):
            try? mirror.markOutboxDelivered(clientMessageId: cmid)
        case .error(let message):
            backToPending(lastError: "engine error: \(message)")
        case .workRefused(let reason, let retryAfterMs):
            backToPending(lastError: "workRefused: \(reason) retryAfterMs=\(retryAfterMs)")
        case .recalled:
            break // 撤回应答走 channel.recallLastUserMessage 的续期物，不经此流
        }
    }

    private func backToPending(lastError: String) {
        let pending = (try? mirror.allPendingOutbox()) ?? []
        for entry in pending where entry.status == OutboxEntry.statusSending {
            try? mirror.markOutboxFailed(clientMessageId: entry.clientMessageId, error: lastError)
        }
    }

    // MARK: 镜像对账（送达确认腿 ②）

    /// 拉取历史后对账：mirror 里已有 client_message_id == cmid 的行 ⇒ 该发件箱条目已送达。
    /// 由 SessionDetailModel.refresh / 会话列表刷新后调用。
    public func reconcileDelivered(sessionId: String) {
        let ids = (try? mirror.mirroredClientMessageIds(sessionId: sessionId)) ?? []
        guard !ids.isEmpty else { return }
        for entry in (try? mirror.pendingOutbox(sessionId: sessionId)) ?? []
        where ids.contains(entry.clientMessageId) {
            try? mirror.markOutboxDelivered(clientMessageId: entry.clientMessageId)
        }
    }

    // MARK: 撤回（镜像失效处理）

    /// 撤回该会话最后一条用户消息：引擎删行（messageRecalled 应答）→ 镜像标占位
    ///（recalled=1）。引擎报未成（success=false）⇒ 镜像不动，调用方回读历史收平。
    /// 返回引擎是否删成。
    @discardableResult
    public func recallLastUserMessage(sessionId: String) async -> Bool {
        guard let channel else { return false }
        let success: Bool
        do {
            success = try await channel.recallLastUserMessage(sessionId: sessionId)
        } catch {
            return false
        }
        if success {
            _ = try? mirror.markLastUserMessageRecalled(sessionId: sessionId)
        }
        return success
    }
}
