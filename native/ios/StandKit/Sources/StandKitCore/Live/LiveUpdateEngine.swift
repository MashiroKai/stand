// 流式 live 更新引擎（B-3）：消费引擎 WS 推帧（EngineEvent），维护每会话「在途轮次」
// 的内存态——流式文本增量 / 思考流 / 工具卡生命周期 / 注入行 / 收口标记。UI 把该态
// 拼在镜像行尾段渲染（在飞 AI 气泡 + 工具卡），收口（done/interrupted）后由调用方
// refresh() 落权威镜像行并 clear()。
//
// 选择 WS 而非轮询的理由（钉注）：
//   ① 引擎的流式增量只经 /ws 推送（AgentStreamPipelines.scala textDelta/toolEnd/done），
//     无增量 REST 端点——轮询只能拿全量行快照，没有「流式」可言；
//   ② B-2 已建 EngineWebSocketChannel（Bearer 握手 + 指数退避重连），事件流是零新增
//     传输层的加法扩展；发件箱补发与 live 共用一条连接；
//   ③ iOS 26 模拟器 WS 静默失败（Apple 层限制）不改变产品面选择——验证走 macOS 宿主
//     单测（真帧 fixture）+ wire E2E + 模拟器腿用 E2E 种子脚手架（README 同步）。
//
// 状态生命周期：首事件（textDelta/toolStart/injectedUser…）开轮 → 增量累计 →
// done/interrupted 标记 finished（快照保留供 UI 过渡）→ 调用方 refresh 落镜后
// clear(sessionId:)。streamReset 清文本缓冲（保留工具卡）。
//
// sessionList 推帧旁路：直接 upsert 进镜像（会话列表 live 更新）并经 changes 流
// 通知（sessionId == "" 表示会话列表有变）。activeId 同步写 sync_state。

import Foundation

/// askUser 卡 live 事件（B-4 作答通道；消费方 = 详情模型刷新腿 + App 通知路由）。
public enum AskLiveEvent: Equatable, Sendable {
    /// 卡到站（引擎 askUser 帧；requestId 可缺席 = 旧卡，仍可渲染但不可寻址作答）。
    case posed(sessionId: String, requestId: String?, question: String)
    /// 卡收口（askUserClosed 帧：根撤单 root-withdrew 等；作答收口另有落库行）。
    case closed(sessionId: String, requestId: String?, reason: String?)
}

/// 在飞工具卡（toolStart 开卡 running → toolEnd 收口）。
public struct LiveToolCard: Equatable, Sendable, Identifiable {
    public let id: String
    public let label: String
    public var summary: String
    public var content: String
    public var isError: Bool
    public var isRunning: Bool

    public init(id: String, label: String, summary: String = "", content: String = "",
                isError: Bool = false, isRunning: Bool = true) {
        self.id = id
        self.label = label
        self.summary = summary
        self.content = content
        self.isError = isError
        self.isRunning = isRunning
    }
}

/// 在途轮次快照（UI 消费面；hasContent = 是否值得渲染）。
public struct LiveTurnSnapshot: Equatable, Sendable {
    public var sessionId: String
    public var deltaText: String
    public var thinking: String
    public var toolCards: [LiveToolCard]
    /// 注入行（injectedUser 广播；refresh 落镜前临时显示）。
    public var injectedRows: [InjectedRow]
    public var isFinished: Bool
    public var startedAtMs: Int64
    public var lastEventAtMs: Int64

    public struct InjectedRow: Equatable, Sendable {
        public let text: String
        public let source: String?
        public let header: String?
    }

    public var hasContent: Bool {
        !deltaText.isEmpty || !thinking.isEmpty || !toolCards.isEmpty || !injectedRows.isEmpty
    }

    public static let empty = LiveTurnSnapshot(sessionId: "", deltaText: "", thinking: "",
                                               toolCards: [], injectedRows: [], isFinished: false,
                                               startedAtMs: 0, lastEventAtMs: 0)
}

/// live 更新引擎。可变态全部落在锁保护字典 + 流续期物 ⇒ @unchecked Sendable。
public final class LiveUpdateEngine: @unchecked Sendable {
    /// 会话级 live 态变更通知：yield 受影响 sessionId；"" = 会话列表有变（sessionList 帧）。
    public let changes: AsyncStream<String>
    private let changesCont: AsyncStream<String>.Continuation

    /// askUser 卡事件流（B-4 作答通道）：posed = 卡到站（触发详情刷新 + 后台通知），
    /// closed = 卡收口（根撤单等）。与 changes 分流：changes 是渲染节拍，askEvents
    /// 是作答面专属事件（App 层通知路由 / 详情模型刷新腿共用）。
    public let askEvents: AsyncStream<AskLiveEvent>
    private let askEventsCont: AsyncStream<AskLiveEvent>.Continuation

    private let mirror: SessionMirror
    private let lock = NSRecursiveLock()
    private var turns: [String: LiveTurnSnapshot] = [:]
    private var consumeTask: Task<Void, Never>?
    // MARK: B-9 未读计数面（web botUnread.js 同规则的 ingest 侧落点）
    /// 聚焦会话（详情正在看 = 不计未读；web focused = activeSessionId + document
    /// visible——桌面端前台常显，可见性维度偏差登记回执）。UI 选中变化时写。
    private var focusedSessionId: String?
    /// askUser 去重（web main.js:2181-2190 dedup key `ask:<requestId>`；本运行期集合）。
    private var seenAskKeys: Set<String> = []
    /// B-9 文件面板 dirListing 分发口（单槽后到覆盖；nil = 无消费方）。
    private var dirListingHandler: (@Sendable (DirListingFrame) -> Void)?
    /// B-10 定时面板 eventTaskList 分发口（单槽后到覆盖；nil = 无消费方）。
    private var eventTaskListHandler: (@Sendable ([EventTaskDTO]) -> Void)?

    public init(mirror: SessionMirror) {
        self.mirror = mirror
        let (rx, rc) = AsyncStream<String>.makeStream(bufferingPolicy: .unbounded)
        self.changes = rx
        self.changesCont = rc
        let (ax, ac) = AsyncStream<AskLiveEvent>.makeStream(bufferingPolicy: .unbounded)
        self.askEvents = ax
        self.askEventsCont = ac
    }

    deinit {
        consumeTask?.cancel()
        changesCont.finish()
        askEventsCont.finish()
    }

    /// 接线：消费通道事件流（App 壳装配；重复 attach 忽略）。
    public func attach(_ channel: EngineWebSocketChannel) {
        lock.lock()
        guard consumeTask == nil else {
            lock.unlock()
            return
        }
        lock.unlock()
        consumeTask = Task { [weak self] () -> Void in
            for await event in channel.events {
                guard let self else { return }
                self.ingest(event)
            }
        }
    }

    /// 读某会话在途态（无在途 = nil）。
    public func snapshot(sessionId: String) -> LiveTurnSnapshot? {
        lock.lock()
        defer { lock.unlock() }
        return turns[sessionId]
    }

    /// 聚焦会话写入（UI 选中/详情打开变化时调；nil = 无聚焦——所有会话都可计未读）。
    public func setFocusedSession(_ id: String?) {
        lock.lock()
        focusedSessionId = id
        lock.unlock()
    }

    /// B-9 文件面板 dirListing 分发口（面板模型注册；单槽后到覆盖）。
    public func setDirListingHandler(_ handler: (@Sendable (DirListingFrame) -> Void)?) {
        lock.lock()
        dirListingHandler = handler
        lock.unlock()
    }

    /// B-10 定时面板 eventTaskList 分发口（面板模型注册；单槽后到覆盖）。
    public func setEventTaskListHandler(_ handler: (@Sendable ([EventTaskDTO]) -> Void)?) {
        lock.lock()
        eventTaskListHandler = handler
        lock.unlock()
    }

    private func currentFocused() -> String? {
        lock.lock()
        defer { lock.unlock() }
        return focusedSessionId
    }

    /// 收口落镜后清态（UI 在飞行让位给权威镜像行）。
    public func clear(sessionId: String) {
        lock.lock()
        turns.removeValue(forKey: sessionId)
        lock.unlock()
        changesCont.yield(sessionId)
    }

    // MARK: 事件摄入（public：测试与 E2E 种子注入同面）

    public func ingest(_ event: EngineEvent) {
        switch event {
        case .textDelta(let sid, let delta, _, _):
            mutate(sid) { $0.deltaText += delta }
            changesCont.yield(sid)

        case .thinkingDelta(let sid, let delta):
            mutate(sid) { $0.thinking += delta }
            changesCont.yield(sid)

        case .askTextDelta(let sid, let delta):
            // ask 模式流式增量同面累计（渲染按 ai 气泡同形）。
            mutate(sid) { $0.deltaText += delta }
            changesCont.yield(sid)

        case .toolStart(let sid, let label):
            mutate(sid) { s in
                // 同 label 在飞卡不重复开（引擎重试腿的重复 toolStart 防御）。
                if !s.toolCards.contains(where: { $0.label == label && $0.isRunning }) {
                    s.toolCards.append(LiveToolCard(
                        id: "\(label)#\(s.toolCards.count)", label: label))
                }
            }
            changesCont.yield(sid)

        case .toolArgDelta(let sid, let toolName, let delta):
            mutate(sid) { s in
                if let idx = s.toolCards.lastIndex(where: { $0.label == toolName && $0.isRunning }) {
                    s.toolCards[idx].content += delta
                }
            }
            changesCont.yield(sid)

        case .toolEnd(let sid, let label, let summary, let content, let isError):
            mutate(sid) { s in
                if let idx = s.toolCards.lastIndex(where: { $0.label == label && $0.isRunning }) {
                    s.toolCards[idx].summary = summary
                    if !content.isEmpty { s.toolCards[idx].content = content }
                    s.toolCards[idx].isError = isError
                    s.toolCards[idx].isRunning = false
                } else {
                    // 无 start 的收口（重连丢帧）：直接落终卡。
                    s.toolCards.append(LiveToolCard(
                        id: "\(label)#\(s.toolCards.count)", label: label, summary: summary,
                        content: content, isError: isError, isRunning: false))
                }
            }
            changesCont.yield(sid)

        case .done(let sid, _, _):
            mutate(sid) { $0.isFinished = true }
            // B-9 未读增量（web main.js:1803-1810 同规则）：轮次收口且**非聚焦**
            // 会话 ⇒ 计数 += max(1, 轮次产出行数)。行数近似 = 文本行(1) + 工具卡数
            // （web 按 turn DOM 行数计；ask 卡另走 askUser 腿，不在此重复计）。
            if sid != currentFocused() {
                let rows: Int = {
                    lock.lock()
                    defer { lock.unlock() }
                    guard let s = turns[sid] else { return 0 }
                    return (s.deltaText.isEmpty ? 0 : 1) + s.toolCards.count
                }()
                try? mirror.bumpUnread(sessionId: sid, by: max(1, rows))
                changesCont.yield("") // 列表面重读（计数徽标面）
            }
            changesCont.yield(sid)

        case .interrupted(let sidOpt):
            if let sid = sidOpt {
                mutate(sid) { $0.isFinished = true }
                changesCont.yield(sid)
            } else {
                // 无 sessionId 的中断帧 = 全局广播：所有在途轮次按收口处理。
                for sid in activeTurnIds() {
                    mutate(sid) { $0.isFinished = true }
                    changesCont.yield(sid)
                }
            }

        case .streamReset(let sidOpt, _):
            let resetBody: (inout LiveTurnSnapshot) -> Void = { s in
                s.deltaText = ""
                s.thinking = ""
            }
            if let sid = sidOpt {
                mutate(sid, resetBody)
                changesCont.yield(sid)
            } else {
                for sid in activeTurnIds() {
                    mutate(sid, resetBody)
                    changesCont.yield(sid)
                }
            }

        case .injectedUser(let sid, let text, let source, let header):
            mutate(sid) { s in
                s.injectedRows.append(.init(text: text, source: source, header: header))
            }
            changesCont.yield(sid)

        case .sessionList(let sessions, let activeId):
            // 会话列表 live 更新：upsert 镜像 + 通知列表面（sessionId == ""）。
            if !sessions.isEmpty {
                try? mirror.upsertSessions(sessions)
            }
            if let activeId {
                try? mirror.setState("active_id", value: activeId)
            }
            changesCont.yield("")

        case .askUserCard(let sid, let rid, let items):
            // askUser 卡到站（B-4）：渲染权威面 = 引擎落库行（refresh 收平）；本处只
            // 发节拍 + ask 事件（详情刷新腿 + App 通知路由共用）。question 取首题。
            changesCont.yield(sid)
            askEventsCont.yield(.posed(sessionId: sid, requestId: rid,
                                       question: items.first?.question ?? ""))
            // B-9 未读增量（web main.js:2181-2190 同规则）：非聚焦会话的 askUser 卡
            // ⇒ +1，requestId 去重（同卡重推不重复计；缺 requestId 的旧卡不计数——
            // web dedup key `ask:<requestId>` 对缺键卡同样不可去重，宁缺勿假）。
            if sid != currentFocused(), let rid {
                let key = "ask:\(rid)"
                let fresh = lock.withLock { () -> Bool in
                    if seenAskKeys.contains(key) { return false }
                    seenAskKeys.insert(key)
                    return true
                }
                if fresh {
                    try? mirror.bumpUnread(sessionId: sid, by: 1)
                    changesCont.yield("")
                }
            }

        case .askUserClosed(let sid, let rid, let reason):
            changesCont.yield(sid)
            askEventsCont.yield(.closed(sessionId: sid, requestId: rid, reason: reason))

        case .sessionUnreadChanged(let sid, let unread):
            // 服务端未读布尔帧（B-9）：引擎权威面（本端 POST /read 后的回推也走这里，
            // 幂等）。落镜像 + 通知列表面。
            try? mirror.applyServerSessionUnread(sessionId: sid, unread: unread)
            changesCont.yield(sid)
            changesCont.yield("")

        case .dirListing(let frame):
            // B-9 文件面板取数腿：分发到注册消费方（无消费方 = 丢弃）。
            lock.lock()
            let handler = dirListingHandler
            lock.unlock()
            handler?(frame)

        case .eventTaskList(let tasks):
            // B-10 定时面板取数腿：分发到注册消费方（无消费方 = 丢弃）。
            lock.lock()
            let tasksHandler = eventTaskListHandler
            lock.unlock()
            tasksHandler?(tasks)

        case .attachmentsSaved, .unknown:
            break // 附件落盘由 refresh 落镜收平；未知帧忽略
        }
    }

    // MARK: 内部

    /// 锁内变更某会话在途态（不存在则开轮；触碰 lastEventAtMs）。
    private func mutate(_ sessionId: String, _ body: (inout LiveTurnSnapshot) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        var s = turns[sessionId] ?? freshTurn(sessionId)
        s.lastEventAtMs = Int64(Date().timeIntervalSince1970 * 1000)
        body(&s)
        turns[sessionId] = s
    }

    private func freshTurn(_ sessionId: String) -> LiveTurnSnapshot {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        return LiveTurnSnapshot(sessionId: sessionId, deltaText: "", thinking: "", toolCards: [],
                                injectedRows: [], isFinished: false, startedAtMs: nowMs, lastEventAtMs: nowMs)
    }

    private func activeTurnIds() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return turns.filter { !$0.value.isFinished }.map(\.key)
    }
}
