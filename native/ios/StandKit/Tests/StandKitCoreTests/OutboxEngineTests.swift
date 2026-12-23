// 发件箱引擎测试（B-2）：发送先写本地、断网留发件箱、按序补发、乐观送达
//（帧写出批量收口）、有声回执纠偏（workRefused/error ⇒ pending）、幂等收据
//（messageDuplicate ⇒ 送达且不再重发）、撤回占位。
// 通道用桩实现（零网络），帧/收据的 wire 形由 SendFrameFactoryTests 单独钉。
// 送达语义锚点：immediateInput 帧无逐帧 ack，引擎「无声 = 受理」；拒发/错误
// 回执不带 cmid ⇒ 靠 sending 态行关联，只在 flush 期间可纠偏（flush 后不追溯，
// 与 web 前端乐观气泡同口径）。

import XCTest
@testable import StandKitCore

/// 桩发送通道：记录调用序列、可编程失败、可手投收据（wire 零依赖）。
final class StubSendChannel: EngineSendChannel, @unchecked Sendable {
    private let lock = NSLock()
    private(set) var sentFrames: [(sessionId: String, content: String, clientMessageId: String)] = []
    private(set) var recallCalls: [String] = []
    var failNextSends: Int = 0
    var failConnect: Bool = false
    var recallResult: Bool = true
    /// 收据/连接流的桩侧手柄。
    let receipts: AsyncStream<EngineSendReceipt>
    let connected: AsyncStream<Void>
    private let receiptsCont: AsyncStream<EngineSendReceipt>.Continuation
    private let connectedCont: AsyncStream<Void>.Continuation

    init() {
        let (rx, rc) = AsyncStream<EngineSendReceipt>.makeStream()
        let (cx, cc) = AsyncStream<Void>.makeStream()
        receipts = rx
        connected = cx
        receiptsCont = rc
        connectedCont = cc
    }

    func connect() async throws {
        if failConnect { throw EngineAPIError.transport("stub offline") }
    }

    func sendUserText(sessionId: String, content: String, clientMessageId: String) async throws {
        let fail = lock.withLock { () -> Bool in
            if failNextSends > 0 {
                failNextSends -= 1
                return true
            }
            return false
        }
        if fail { throw EngineAPIError.transport("stub offline") }
        lock.withLock { sentFrames.append((sessionId, content, clientMessageId)) }
    }

    func recallLastUserMessage(sessionId: String) async throws -> Bool {
        lock.withLock { recallCalls.append(sessionId) }
        return recallResult
    }

    func sendAskUserAnswer(sessionId: String, answers: [String], requestId: String) async throws {
        let fail = lock.withLock { () -> Bool in
            if failNextSends > 0 {
                failNextSends -= 1
                return true
            }
            return false
        }
        if fail { throw EngineAPIError.transport("stub offline") }
        lock.withLock {
            askAnswerCalls.append((sessionId, answers, requestId))
        }
    }

    /// askUser 作答调用记录（B-4 作答通道；零网络桩）。
    private(set) var askAnswerCalls: [(sessionId: String, answers: [String], requestId: String)] = []

    func close() {
        receiptsCont.finish()
        connectedCont.finish()
    }

    // 桩侧驱动
    func emit(_ r: EngineSendReceipt) { receiptsCont.yield(r) }
    func emitConnected() { connectedCont.yield(()) }

    func sentCount(clientMessageId: String) -> Int {
        lock.withLock { sentFrames.filter { $0.clientMessageId == clientMessageId }.count }
    }
}

private extension NSLock {
    func withLock<T>(_ body: () -> T) -> T {
        lock()
        defer { unlock() }
        return body()
    }
}

final class OutboxEngineTests: XCTestCase {

    private var tmpURL: URL!
    private var mirror: SessionMirror!

    override func setUpWithError() throws {
        tmpURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("standkit-tests-\(UUID().uuidString)")
            .appendingPathComponent("mirror.sqlite3")
        mirror = try SessionMirror(store: SQLiteStore(url: tmpURL))
        try mirror.upsertSessions([
            SessionSummary(id: "s1", name: "会话", createdAt: 0, updatedAt: 1, hasUnread: false),
        ])
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tmpURL.deletingLastPathComponent())
        mirror = nil
    }

    private func makeEngine(_ channel: StubSendChannel?) -> OutboxEngine {
        OutboxEngine(mirror: mirror, channel: channel)
    }

    private func enqueue(_ id: String, _ content: String, at: Int64, session: String = "s1") throws {
        _ = try mirror.enqueueOutbox(sessionId: session, content: content, clientMessageId: id, nowMs: at)
    }

    // MARK: 发送先写本地

    func testEnqueueWritesLocalFirst() throws {
        let engine = makeEngine(nil) // 无通道 = 纯离线形态
        let entry = try engine.enqueue(sessionId: "s1", content: "先落本地")
        XCTAssertEqual(entry.status, OutboxEntry.statusPending)
        XCTAssertEqual(try mirror.pendingOutbox(sessionId: "s1").count, 1)
    }

    // MARK: 断网失败留发件箱

    func testOfflineSendStaysPending() async throws {
        let stub = StubSendChannel()
        stub.failNextSends = 10
        let engine = makeEngine(stub)
        _ = try engine.enqueue(sessionId: "s1", content: "断网消息", clientMessageId: "cmid-off")

        await engine.flush()

        let row = try mirror.outboxEntry(clientMessageId: "cmid-off")
        XCTAssertEqual(row?.status, OutboxEntry.statusPending, "断网 = 留发件箱")
        XCTAssertEqual(row?.attempts, 1)
        XCTAssertNotNil(row?.lastError)
        XCTAssertEqual(stub.sentFrames.count, 0)
    }

    func testOfflineConnectFailureKeepsPendingWithoutAttempts() async throws {
        let stub = StubSendChannel()
        stub.failConnect = true
        let engine = makeEngine(stub)
        _ = try engine.enqueue(sessionId: "s1", content: "连不上", clientMessageId: "cmid-nc")

        await engine.flush()

        let row = try mirror.outboxEntry(clientMessageId: "cmid-nc")
        XCTAssertEqual(row?.status, OutboxEntry.statusPending)
        XCTAssertEqual(row?.attempts, 0, "连接都没成，不算一次发送尝试")
    }

    // MARK: 按序补发 + 乐观送达

    func testOrderedFlushDeliversInOrder() async throws {
        let stub = StubSendChannel()
        let engine = makeEngine(stub)
        try enqueue("c", "第三", at: 300)
        try enqueue("a", "第一", at: 100)
        try enqueue("b", "第二", at: 200)

        await engine.flush()

        XCTAssertEqual(stub.sentFrames.map(\.clientMessageId), ["a", "b", "c"], "按 created_at_ms 按序补发")
        for id in ["a", "b", "c"] {
            let row = try mirror.outboxEntry(clientMessageId: id)
            XCTAssertEqual(row?.status, OutboxEntry.statusDelivered, "帧写出无拒发回执 = 乐观送达")
            XCTAssertEqual(row?.attempts, 1)
        }
    }

    func testDeliveredRowsAreNeverResent() async throws {
        let stub = StubSendChannel()
        let engine = makeEngine(stub)
        try enqueue("same", "重发不重复", at: 100)

        await engine.flush()
        XCTAssertEqual(stub.sentCount(clientMessageId: "same"), 1)
        // 幂等收据（重发场景服务端应答）⇒ 仍 delivered。
        engine.handle(.duplicate(clientMessageId: "same"))
        await engine.flush() // 重连再补发
        XCTAssertEqual(stub.sentCount(clientMessageId: "same"), 1, "同键重发不产生第二帧（幂等键防重复）")
    }

    func testMessageDuplicateReceiptMarksDelivered() throws {
        let stub = StubSendChannel()
        let engine = makeEngine(stub)
        try enqueue("dup-1", "排队中收到的重复回执", at: 100)
        try mirror.markOutboxSending(clientMessageId: "dup-1")
        engine.handle(.duplicate(clientMessageId: "dup-1"))
        XCTAssertEqual(try mirror.outboxEntry(clientMessageId: "dup-1")?.status, OutboxEntry.statusDelivered,
                       "先收过同键 ⇒ 视同送达（不再起第二 turn）")
    }

    // MARK: workRefused / error 回执纠偏

    func testWorkRefusedRevertsSendingRows() async throws {
        let engine = makeEngine(StubSendChannel())
        try enqueue("r1", "被拒", at: 100)
        try mirror.markOutboxSending(clientMessageId: "r1")

        engine.handle(.workRefused(reason: "busy", retryAfterMs: 5000))

        let row = try mirror.outboxEntry(clientMessageId: "r1")
        XCTAssertEqual(row?.status, OutboxEntry.statusPending, "拒发可重试，回 pending")
        XCTAssertTrue(row?.lastError?.contains("busy") ?? false)
    }

    func testErrorFrameRevertsSendingRows() async throws {
        let engine = makeEngine(StubSendChannel())
        try enqueue("e1", "错误", at: 100)
        try mirror.markOutboxSending(clientMessageId: "e1")
        engine.handle(.error(message: "boom"))
        XCTAssertEqual(try mirror.outboxEntry(clientMessageId: "e1")?.status, OutboxEntry.statusPending)
        XCTAssertTrue(try mirror.outboxEntry(clientMessageId: "e1")?.lastError?.contains("boom") ?? false)
    }

    func testRefusalDoesNotTouchPendingOrDeliveredRows() throws {
        let engine = makeEngine(StubSendChannel())
        try enqueue("p1", "未发出", at: 100)
        try enqueue("d1", "已送达", at: 200)
        try mirror.markOutboxDelivered(clientMessageId: "d1")

        engine.handle(.workRefused(reason: "busy", retryAfterMs: 0))

        XCTAssertEqual(try mirror.outboxEntry(clientMessageId: "p1")?.status, OutboxEntry.statusPending)
        XCTAssertEqual(try mirror.outboxEntry(clientMessageId: "d1")?.status, OutboxEntry.statusDelivered,
                       "回执不带 cmid，只纠偏 sending 行")
    }

    // MARK: 重连触发补发（connected 流接线）

    func testConnectedEventTriggersFlush() async throws {
        let stub = StubSendChannel()
        stub.failNextSends = 1 // 第一次 flush（模拟离线）失败
        let engine = makeEngine(stub)
        try enqueue("w1", "断网发出", at: 100)

        await engine.flush()
        XCTAssertEqual(try mirror.outboxEntry(clientMessageId: "w1")?.status, OutboxEntry.statusPending)

        // 重连建立（桩 emitConnected → 引擎接线任务 flush）→ 等待补发落地。
        stub.failNextSends = 0
        stub.emitConnected()
        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline {
            if (try? mirror.outboxEntry(clientMessageId: "w1"))??.status == OutboxEntry.statusDelivered { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(stub.sentCount(clientMessageId: "w1"), 1, "重连后按序补发")
        XCTAssertEqual(try mirror.outboxEntry(clientMessageId: "w1")?.status, OutboxEntry.statusDelivered)
    }

    // MARK: 撤回失效

    func testRecallSuccessTombstonesMirror() async throws {
        let stub = StubSendChannel()
        stub.recallResult = true
        let engine = makeEngine(stub)
        try mirror.replaceMessages(
            sessionId: "s1", offset: 0,
            messages: [UiMessageDTO(type: "user", text: "要撤回的", timestamp: 5)],
            rawRows: ["{}"])

        let ok = await engine.recallLastUserMessage(sessionId: "s1")
        XCTAssertTrue(ok)
        XCTAssertEqual(stub.recallCalls, ["s1"])
        let msgs = try mirror.messages(sessionId: "s1")
        XCTAssertEqual(msgs[0].recalled, true, "镜像标占位")
        XCTAssertEqual(msgs[0].text, "要撤回的", "占位语义：行保留")
    }

    func testRecallFailureLeavesMirrorIntact() async throws {
        let stub = StubSendChannel()
        stub.recallResult = false // 引擎报未成（如 AI 已回复）
        let engine = makeEngine(stub)
        try mirror.replaceMessages(
            sessionId: "s1", offset: 0,
            messages: [UiMessageDTO(type: "user", text: "撤不回的", timestamp: 5)],
            rawRows: ["{}"])

        let ok = await engine.recallLastUserMessage(sessionId: "s1")
        XCTAssertFalse(ok)
        XCTAssertEqual(try mirror.messages(sessionId: "s1")[0].recalled, false, "未成 = 镜像不动（调用方回读历史收平）")
    }

    func testRecallWithoutChannelIsNoOp() async throws {
        let engine = makeEngine(nil)
        let ok = await engine.recallLastUserMessage(sessionId: "s1")
        XCTAssertFalse(ok)
    }

    // MARK: askUser 作答通道（B-4 直发语义：不发件箱化，失败如实 false）

    func testAskAnswerSendsDirectlyWithoutOutbox() async throws {
        let stub = StubSendChannel()
        let engine = makeEngine(stub)
        let ok = await engine.sendAskUserAnswer(
            sessionId: "s1", answers: ["选项 A", "自由文本"], requestId: "rid-1")
        XCTAssertTrue(ok, "帧写出成功 = true")
        XCTAssertEqual(stub.askAnswerCalls.count, 1)
        XCTAssertEqual(stub.askAnswerCalls[0].sessionId, "s1")
        XCTAssertEqual(stub.askAnswerCalls[0].requestId, "rid-1")
        XCTAssertEqual(stub.askAnswerCalls[0].answers, ["选项 A", "自由文本"])
        // 直发语义：不发件箱化（outbox 表零新行）。
        XCTAssertEqual(try mirror.allPendingOutbox().count, 0)
    }

    func testAskAnswerWithoutChannelFails() async throws {
        let engine = makeEngine(nil)
        let ok = await engine.sendAskUserAnswer(sessionId: "s1", answers: ["x"], requestId: "rid-1")
        XCTAssertFalse(ok, "无通道 = 如实失败（卡保留可再答）")
    }

    func testAskAnswerTransportFailureReturnsFalse() async throws {
        let stub = StubSendChannel()
        stub.failNextSends = 1
        let engine = makeEngine(stub)
        let ok = await engine.sendAskUserAnswer(sessionId: "s1", answers: ["x"], requestId: "rid-1")
        XCTAssertFalse(ok, "传输失败 = false（不发件箱、不重试）")
        XCTAssertEqual(try mirror.allPendingOutbox().count, 0)
    }

    // MARK: 通道接线（收据流消费）

    func testReceiptWiringConsumesStream() async throws {
        let stub = StubSendChannel()
        let engine = makeEngine(stub)
        try enqueue("wire-1", "经流收据", at: 100)
        try mirror.markOutboxSending(clientMessageId: "wire-1")

        stub.emit(.duplicate(clientMessageId: "wire-1"))
        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline {
            if (try? mirror.outboxEntry(clientMessageId: "wire-1"))??.status == OutboxEntry.statusDelivered { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(try mirror.outboxEntry(clientMessageId: "wire-1")?.status, OutboxEntry.statusDelivered,
                       "接线任务消费收据流 → 送达落库")
    }
}
