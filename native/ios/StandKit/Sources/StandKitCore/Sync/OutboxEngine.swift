// 发件箱引擎（B-2）：发送先写本地（立即可见）→ 尝试引擎发送 → 断网/拒发留发件箱
// → 重连按序补发。幂等键 = clientMessageId（UUID），同键重发被服务端
// AgentSession.checkDuplicate 去重并回 messageDuplicate 收据（先收过 ⇒ 视同送达）。
//
// 送达语义（乐观确认 + 有声回执纠偏，与 web 前端同契约）：
//   · immediateInput 帧无逐帧 ack——引擎契约：帧被受理后**无回执 = 已受理**；
//     有声回执只有三种：messageDuplicate（先收过）/ workRefused（拒发，可重试）/
//     error（引擎错误）。⇒ 帧写出成功即置 delivered；收到拒发/错误回执回 pending
//     （下轮重连补发，幂等键兜底不重复）。
//   · 注：/history REST 行不带 messageId（实测 2026-12-23 探针：user 行键面
//     attachments/text/timestamp/type）——镜像对账腿不存在，幂等确认全靠收据族。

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

    // MARK: 启动

    /// 首次连接 kick：connected 事件只在握手开后 yield，而握手要有人先发起——
    /// App 装配处调用一次；失败由通道自身指数退避重连兜底（无需调用方重试）。
    public func start() {
        guard let channel else { return }
        Task { [weak self] in
            _ = try? await channel.connect()
            _ = self // 显式持有期仅为延长 wiringTasks 生命周期语义
        }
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
        var wroteAny = false
        for entry in pending {
            // 已送达的（并发窗口里被收据收口）跳过。
            guard (try? mirror.outboxEntry(clientMessageId: entry.clientMessageId))??.status
                != OutboxEntry.statusDelivered else { continue }
            try? mirror.markOutboxSending(clientMessageId: entry.clientMessageId)
            do {
                try await channel.sendUserText(
                    sessionId: entry.sessionId, content: entry.content,
                    clientMessageId: entry.clientMessageId)
                wroteAny = true
            } catch {
                try? mirror.markOutboxFailed(
                    clientMessageId: entry.clientMessageId,
                    error: String(describing: error))
                return // 通道坏 ⇒ 本轮补发到此为止
            }
        }
        // 全部帧写出且本轮无有声回执纠偏 ⇒ 批量乐观送达（workRefused/error 回执
        // 不带 cmid，靠「sending 态行」关联：纠偏只在 flush 期间可达；flush 后到达
        // 的拒发不追溯——与 web 前端乐观气泡同口径）。
        if wroteAny { commitSendingAsDelivered() }
    }

    /// sending 性行批量置 delivered（flush 收口）。
    private func commitSendingAsDelivered() {
        let rows = (try? mirror.allPendingOutbox()) ?? []
        for entry in rows where entry.status == OutboxEntry.statusSending {
            try? mirror.markOutboxDelivered(clientMessageId: entry.clientMessageId)
        }
    }

    // MARK: 收据处理

    /// messageDuplicate = 先收过同键 ⇒ 已送达（不再起第二 turn，幂等确认的另一条腿）；
    /// workRefused/error = 拒发/错误 ⇒ sending 条目回 pending（下轮补发）。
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

    // MARK: askUser 作答通道（B-4）

    /// askUser 卡作答帧直发：即时交互帧，**不发件箱化**——作答语义与 web 同口径
    ///（卡在站才有作答意义，无「离线补发作答」语义；通道未连 = 如实 false，
    /// 卡保留可再答）。权威面 = 引擎落库的作答行（user 行 answerOf=requestId），
    /// 由调用方刷新收平；本方法只负责帧写出。
    @discardableResult
    public func sendAskUserAnswer(sessionId: String, answers: [String], requestId: String) async -> Bool {
        guard let channel else { return false }
        do {
            try await channel.sendAskUserAnswer(
                sessionId: sessionId, answers: answers, requestId: requestId)
            return true
        } catch {
            return false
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
