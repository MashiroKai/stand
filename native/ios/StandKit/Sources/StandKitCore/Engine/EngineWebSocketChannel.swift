// 发送通道的 URLSessionWebSocketTask 实现（B-2；零第三方依赖）。
//
// 生命周期：connect() 幂等开握手（Bearer 轨）并等 didOpen（超时 = timeoutSeconds）
// → yield connected（发件箱按序补发触发点）→ receive 循环解析收据流。断线 =
// didClose/didComplete → 指数退避自动重连（2s 起、×2、封顶 30s）；close() 停止一切。
//
// Swift 6 并发口径：锁内只管 task/续期物等可变柄；async 面（connect/send/receive
// 循环）都在 Task 上推进。@unchecked Sendable = 锁保护的可变柄 + 不可变接线。
// 风格钉：withLock 闭包一律显式 return 表达式；Task 闭包末句显式丢弃——避免
// 多语句闭包返回类型推断踩 Swift 6 的 ()? / T 歧义。

import Foundation

public final class EngineWebSocketChannel: NSObject, EngineSendChannel {
    private let config: EngineConfig
    /// 会话面（init 内一次装配）。B-6 修复：此前 URLSession(configuration:) 不带
    /// delegate——didOpen/didClose/didComplete 永不回调 ⇒ isConnected 永假 ⇒
    /// connect() 恒超时、发件箱恒不补发（桌面 E2E 实证；iOS sim M6「静默失败」
    /// 同根因，B-3/B-5 的「Apple 层模拟器限制」归因据此修订——sim 腿复跑复核见回执）。
    /// delegate 走 WSDelegateBox（session 是 let 须在 super.init() 前建，而
    /// delegate:self 只能 super.init() 后引用——盒先建、后回填弱引用转发）。
    private let session: URLSession
    private let lock = NSRecursiveLock()

    private var task: URLSessionWebSocketTask?
    private var isClosed = false
    private var isConnected = false
    private var reconnectAttempt = 0
    private var reconnectTask: Task<Void, Never>?
    private var receiveTask: Task<Void, Never>?
    /// 在飞撤回（同一会话单槽）：sessionId → messageRecalled 应答续期物。
    private var recallPending: [String: CheckedContinuation<Bool, Never>] = [:]

    public let receipts: AsyncStream<EngineSendReceipt>
    private let receiptsCont: AsyncStream<EngineSendReceipt>.Continuation
    public let connected: AsyncStream<Void>
    private let connectedCont: AsyncStream<Void>.Continuation
    /// 渲染/流事件流（B-3）：收据族之外的引擎推帧（textDelta/toolEnd/done/injectedUser/
    /// sessionList/…）。与 receipts 分流：每帧先试收据解析，再试事件解析。
    public let events: AsyncStream<EngineEvent>
    private let eventsCont: AsyncStream<EngineEvent>.Continuation

    public init(config: EngineConfig) {
        self.config = config
        // 直连引擎面：显式绕过系统代理。实测（2026-12-23，Mac 系统代理 127.0.0.1:7890）：
        // REST 走代理豁免表正常，而 URLSessionWebSocketTask 的升级请求被代理吞掉
        // （无 101、无 didOpen、也无 didComplete——永久悬挂）；WS 通道是本机/局域网
        // 直连语义，代理不在链路上。
        let cfg = URLSessionConfiguration.default
        cfg.connectionProxyDictionary = [:]
        let delegateBox = WSDelegateBox()
        self.session = URLSession(configuration: cfg, delegate: delegateBox, delegateQueue: nil)
        let (rx, rc) = AsyncStream<EngineSendReceipt>.makeStream(bufferingPolicy: .unbounded)
        self.receipts = rx
        self.receiptsCont = rc
        let (cx, cc) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(8))
        self.connected = cx
        self.connectedCont = cc
        let (ex, ec) = AsyncStream<EngineEvent>.makeStream(bufferingPolicy: .unbounded)
        self.events = ex
        self.eventsCont = ec
        super.init()
        // 回填弱引用（self 只在 super.init() 后可用）——delegate 链自此完整：
        // didOpen → isConnected=true → connected 流 → 发件箱补发触发点。
        delegateBox.channel = self
    }

    deinit {
        receiptsCont.finish()
        connectedCont.finish()
        eventsCont.finish()
    }

    // MARK: 契约面

    /// 连接（幂等）。已开 = 立即返回；在飞/重试到成功/超时抛错。
    public func connect() async throws {
        let existing = lock.withLock { () -> URLSessionWebSocketTask? in
            return task
        }
        guard existing == nil else { return }
        let closed = lock.withLock { () -> Bool in
            return isClosed
        }
        guard !closed else { return }
        try await openHandshake()
        let deadline = Date().addingTimeInterval(config.timeoutSeconds)
        while !(lock.withLock { () -> Bool in return isConnected }) {
            if Date() > deadline {
                lock.withLock { () -> Void in
                    task = nil
                }
                throw EngineAPIError.transport("engine handshake timeout")
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    public func sendUserText(sessionId: String, content: String, clientMessageId: String) async throws {
        try await sendFrame(SendFrameFactory.userText(
            sessionId: sessionId, content: content, clientMessageId: clientMessageId))
    }

    public func sendAskUserAnswer(sessionId: String, answers: [String], requestId: String) async throws {
        try await sendFrame(SendFrameFactory.askUserAnswer(
            sessionId: sessionId, answers: answers, requestId: requestId))
    }

    public func recallLastUserMessage(sessionId: String) async throws -> Bool {
        try await sendFrame(SendFrameFactory.recall(sessionId: sessionId))
        // 同会话在飞撤回串行化：槽位被占 = 前一撤回未落定，本调用以「未成」收束
        // （B-2 不做撤回队列；失败方镜像由下一次刷新收平）。
        return await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            let occupied = self.lock.withLock { () -> Bool in
                return recallPending[sessionId] != nil
            }
            if occupied {
                c.resume(returning: false)
            } else {
                self.lock.withLock { () -> Void in
                    recallPending[sessionId] = c
                }
            }
        }
    }

    /// B-9 面板数据面（文件树 listDir 等事件帧写出）。fire-frame 语义：写出成功
    /// ≠ 应答必达——应答经 events 流的 dirListing 帧回流。
    public func sendEventFrame(_ text: String) async throws {
        try await sendFrame(text)
    }

    public func close() {
        let pending: [CheckedContinuation<Bool, Never>] = lock.withLock { () -> [CheckedContinuation<Bool, Never>] in
            isClosed = true
            reconnectTask?.cancel()
            reconnectTask = nil
            receiveTask?.cancel()
            receiveTask = nil
            task?.cancel(with: .goingAway, reason: nil)
            task = nil
            isConnected = false
            let p = Array(recallPending.values)
            recallPending.removeAll()
            return p
        }
        pending.forEach { $0.resume(returning: false) }
        connectedCont.finish()
        receiptsCont.finish()
        eventsCont.finish()
    }

    // MARK: 内部 —— 握手/发送/接收/重连

    private func openHandshake() async throws {
        guard var comps = URLComponents(url: config.baseURL, resolvingAgainstBaseURL: true) else {
            throw EngineAPIError.invalidURL
        }
        comps.scheme = (config.baseURL.scheme == "https") ? "wss" : "ws"
        comps.path = comps.path.hasSuffix("/") ? comps.path + "ws" : comps.path + "/ws"
        guard let url = comps.url else { throw EngineAPIError.invalidURL }
        var req = URLRequest(url: url, timeoutInterval: config.timeoutSeconds)
        switch config.credential {
        case .none:
            break
        case .bearer(let token):
            // 出站瞬间拼头；不落任何日志（secrets 铁律）。
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        let t = session.webSocketTask(with: req)
        lock.withLock { () -> Void in
            task = t
            isConnected = false
            reconnectAttempt = 0
        }
        // 事件级诊断（只记事件种类与主机端口，绝不记头/凭据/载荷）。
        NSLog("B2WS handshake → \(url.host ?? "?"):\(url.port ?? 0)\(url.path)")
        t.resume()
        startReceiveLoop(t)
    }

    private func sendFrame(_ text: String) async throws {
        let pair = lock.withLock { () -> (URLSessionWebSocketTask?, Bool) in
            return (task, isConnected)
        }
        guard let t = pair.0, pair.1 else {
            throw EngineAPIError.transport("send channel not connected")
        }
        do {
            try await t.send(.string(text))
        } catch {
            scheduleReconnect()
            throw EngineAPIError.transport(String(describing: error))
        }
    }

    private func startReceiveLoop(_ t: URLSessionWebSocketTask) {
        let loop = Task { [weak self] () -> Void in
            await self?.receiveLoop(t)
            return
        }
        lock.withLock { () -> Void in
            receiveTask = loop
        }
    }

    private func receiveLoop(_ t: URLSessionWebSocketTask) async {
        while !Task.isCancelled {
            let msg: URLSessionWebSocketTask.Message
            do {
                msg = try await t.receive()
            } catch {
                handleDisconnect(t)
                return
            }
            if case .string(let text) = msg {
                if let receipt = SendFrameFactory.parseReceipt(text) {
                    ingest(receipt)
                } else if let event = EngineEventFrame.parse(text) {
                    // 渲染/流事件面（B-3）：收据族之外的推帧分流到 events。
                    eventsCont.yield(event)
                }
            }
        }
    }

    private func ingest(_ receipt: EngineSendReceipt) {
        switch receipt {
        case .recalled(let sid, let success):
            let cont = lock.withLock { () -> CheckedContinuation<Bool, Never>? in
                return recallPending.removeValue(forKey: sid)
            }
            cont?.resume(returning: success)
        case .duplicate, .workRefused, .error:
            receiptsCont.yield(receipt)
        }
    }

    /// 断线收口：清撤回槽（在飞撤回视为未成）、安排重连。身份不符 = 旧任务残响，忽略。
    private func handleDisconnect(_ deadTask: URLSessionWebSocketTask) {
        let pending: [CheckedContinuation<Bool, Never>] = lock.withLock { () -> [CheckedContinuation<Bool, Never>] in
            guard task === deadTask, !isClosed else {
                return []
            }
            isConnected = false
            task = nil
            let p = Array(recallPending.values)
            recallPending.removeAll()
            return p
        }
        pending.forEach { $0.resume(returning: false) }
        scheduleReconnect()
    }

    private func scheduleReconnect() {
        lock.withLock { () -> Void in
            guard !isClosed, reconnectTask == nil else {
                return
            }
            reconnectAttempt += 1
            let delay = min(30.0, pow(2.0, Double(min(reconnectAttempt, 6)))) // 2,4,8,16,30,30…
            reconnectTask = Task { [weak self] () -> Void in
                _ = try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                guard let self = self, !Task.isCancelled else {
                    return
                }
                let stale = self.lock.withLock { () -> (Bool, Bool) in
                    return (self.task != nil, self.isClosed)
                }
                self.lock.withLock { () -> Void in
                    self.reconnectTask = nil
                }
                guard stale == (false, false) else {
                    return
                }
                _ = try? await self.openHandshake()
            }
        }
    }

    // MARK: 握手开/关事件（WSDelegateBox 转发；原 URLSessionWebSocketDelegate 面）

    fileprivate func handleDidOpen(_ wsTask: URLSessionWebSocketTask) {
        let shouldYield: Bool = lock.withLock { () -> Bool in
            guard task === wsTask else {
                return false
            }
            let was = isConnected
            isConnected = true
            return !was
        }
        if shouldYield {
            NSLog("B2WS didOpen")
            connectedCont.yield(())
        }
    }

    fileprivate func handleDidClose(_ wsTask: URLSessionWebSocketTask,
                                    code: URLSessionWebSocketTask.CloseCode) {
        NSLog("B2WS didClose code=\(code.rawValue)")
        handleDisconnect(wsTask)
    }

    fileprivate func handleDidComplete(_ wsTask: URLSessionTask, error: Error?) {
        if let ws = wsTask as? URLSessionWebSocketTask {
            NSLog("B2WS didComplete err=\(error.map { String(describing: $0) } ?? "nil")")
            handleDisconnect(ws)
        }
    }
}

/// URLSession 回调转发盒：session 是 let（须在 super.init() 前创建）而
/// delegate:self 只能 super.init() 后引用——盒在 init 内先建、super.init() 后回填
/// 弱引用转发。盒由 URLSession 强持有（delegate 强引用语义），通道持有 session，
/// 盒弱引用通道 ⇒ 无环。
private final class WSDelegateBox: NSObject, URLSessionWebSocketDelegate {
    weak var channel: EngineWebSocketChannel?

    // 协议要求（非 NSObject 覆写）：不带 override。
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didOpenWithProtocol protocol: String?) {
        channel?.handleDidOpen(webSocketTask)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        channel?.handleDidClose(webSocketTask, code: closeCode)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        channel?.handleDidComplete(task, error: error)
    }
}

extension NSRecursiveLock {
    fileprivate func withLock<T>(_ body: () -> T) -> T {
        lock()
        defer { unlock() }
        return body()
    }
}
