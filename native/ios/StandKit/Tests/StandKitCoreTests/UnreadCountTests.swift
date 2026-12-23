// 未读计数数据面测试（B-9 ②）：web botUnread.js 同语义的机器判据。
// 覆盖三块：
//   ① 镜像层规则（SessionMirror）：列表基线（hasUnread=true 且无计数 ⇒ 1；false ⇒ 0）、
//     本地递增 + 陈旧列表帧保护（locallyIncremented）、服务端布尔帧应用
//     （true ⇒ max(1,current) / false ⇒ 清 0）、打开清零（clearUnread + 布尔归零）、
//     求和（totalUnreadCount）、schema v3 迁移列在位。
//   ② live 引擎规则（LiveUpdateEngine）：done 收口非聚焦增量（≥1）/ 聚焦不增量 /
//     askUser 去重（ask:<requestId>）/ sessionUnreadChanged 应用。
//   ③ 帧解析（EngineEventFrame）：sessionUnreadChanged / dirListing 宽严。

import XCTest
@testable import StandKitCore

final class UnreadCountTests: XCTestCase {

    // MARK: 夹具

    private func makeMirror() throws -> (SessionMirror, URL) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("unread-\(UUID().uuidString)", isDirectory: true)
        let store = try SQLiteStore(url: dir.appendingPathComponent("mirror.sqlite3"))
        return (try SessionMirror(store: store), dir)
    }

    private func summary(_ id: String, hasUnread: Bool) -> SessionSummary {
        SessionSummary(id: id, name: "会话 \(id)", createdAt: 1, updatedAt: 1, hasUnread: hasUnread)
    }

    // MARK: ① 镜像层规则

    func testSchemaV3UnreadCountColumnExists() throws {
        let (mirror, _) = try makeMirror()
        XCTAssertEqual(try LocalSchema.appliedVersion(mirror.underlyingStore),
                       LocalSchema.latestVersion)
        try mirror.upsertSessions([summary("s1", hasUnread: true)])
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 1)
    }

    func testListBaselineTrueSetsOneFalseClears() throws {
        // web syncBotUnreadFromSessions：true 且无计数 ⇒ 1；false ⇒ 清。
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([summary("s1", hasUnread: true)])
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 1)
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 0)
    }

    func testListBaselineTrueKeepsExistingLocalCount() throws {
        // true 且已有本地计数 ⇒ 保留（不回写 1）。
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([summary("s1", hasUnread: true)])
        try mirror.bumpUnread(sessionId: "s1", by: 2)
        try mirror.upsertSessions([summary("s1", hasUnread: true)])
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 3)
    }

    func testStaleListFrameDoesNotClearLocallyIncremented() throws {
        // 本地递增后 arrives hasUnread=false 的陈旧列表帧 ⇒ 保留（保护集）；
        // 打开会话（clearUnread）解除保护后同帧 ⇒ 清 0。
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        try mirror.bumpUnread(sessionId: "s1", by: 1)
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 1)
        try mirror.clearUnread(sessionId: "s1")
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 0)
    }

    func testServerUnreadFrameAppliesMaxOneAndClear() throws {
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        try mirror.applyServerSessionUnread(sessionId: "s1", unread: true)
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 1)
        try mirror.bumpUnread(sessionId: "s1", by: 4)
        try mirror.applyServerSessionUnread(sessionId: "s1", unread: true)
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 5)
        try mirror.applyServerSessionUnread(sessionId: "s1", unread: false)
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 0)
    }

    func testClearUnreadZeroesCountAndBool() throws {
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([summary("s1", hasUnread: true)])
        try mirror.bumpUnread(sessionId: "s1", by: 3)
        try mirror.clearUnread(sessionId: "s1")
        let row = try mirror.sessions().first { $0.id == "s1" }
        XCTAssertEqual(row?.unreadCount, 0)
        XCTAssertEqual(row?.hasUnread, false)
    }

    func testBumpUnknownSessionIgnoredAndTotalSums() throws {
        let (mirror, _) = try makeMirror()
        try mirror.bumpUnread(sessionId: "ghost", by: 1) // 不在镜像 = 忽略不炸
        try mirror.upsertSessions([summary("a", hasUnread: true), summary("b", hasUnread: false)])
        try mirror.bumpUnread(sessionId: "a", by: 2)
        try mirror.bumpUnread(sessionId: "b", by: 1)
        // a：列表 true 无计数 ⇒ 基线 1，+2 → 3；b：0 +1 → 1；ghost 未入镜像被忽略。
        XCTAssertEqual(try mirror.totalUnreadCount(), 4)
    }

    func testMirroredSessionCarriesCount() throws {
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([summary("s1", hasUnread: true)])
        try mirror.bumpUnread(sessionId: "s1", by: 41)
        let row = try mirror.sessions().first { $0.id == "s1" }
        XCTAssertEqual(row?.unreadCount, 42)
    }

    // MARK: ② live 引擎规则

    private func makeEngine() throws -> (LiveUpdateEngine, SessionMirror) {
        let (mirror, _) = try makeMirror()
        return (LiveUpdateEngine(mirror: mirror), mirror)
    }

    func testDoneBumpsUnreadWhenNotFocused() throws {
        let (engine, mirror) = try makeEngine()
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        engine.ingest(.textDelta(sessionId: "s1", delta: "回答", round: nil, block: nil))
        engine.ingest(.toolStart(sessionId: "s1", label: "Bash"))
        engine.ingest(.done(sessionId: "s1", model: nil, finalText: nil))
        // 行数 = 文本行 1 + 工具卡 1 = 2（web turnRows 同近似口径）。
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 2)
    }

    func testDoneDoesNotBumpFocusedSession() throws {
        let (engine, mirror) = try makeEngine()
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        engine.setFocusedSession("s1")
        engine.ingest(.textDelta(sessionId: "s1", delta: "回答", round: nil, block: nil))
        engine.ingest(.done(sessionId: "s1", model: nil, finalText: nil))
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 0)
    }

    func testDoneWithoutPriorEventsStillBumpsOne() throws {
        // 无在飞快照的收口（重连丢帧）也至少 +1（web max(1, turnRows) 同口径）。
        let (engine, mirror) = try makeEngine()
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        engine.ingest(.done(sessionId: "s1", model: nil, finalText: nil))
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 1)
    }

    func testAskUserBumpsOncePerRequestId() throws {
        let (engine, mirror) = try makeEngine()
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        let card = EngineEvent.askUserCard(sessionId: "s1", requestId: "rq-1", items: [])
        engine.ingest(card)
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 1)
        engine.ingest(card) // 同 requestId 重推 = 去重不重复计
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 1)
        engine.ingest(EngineEvent.askUserCard(sessionId: "s1", requestId: "rq-2", items: []))
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 2)
    }

    func testAskUserDoesNotBumpFocusedOrLegacyNilRequestId() throws {
        let (engine, mirror) = try makeEngine()
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        engine.setFocusedSession("s1")
        engine.ingest(.askUserCard(sessionId: "s1", requestId: "rq-1", items: []))
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 0)
        engine.setFocusedSession(nil)
        // 缺 requestId 的旧卡不可去重 → 宁缺勿假（不计数）。
        engine.ingest(.askUserCard(sessionId: "s1", requestId: nil, items: []))
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 0)
    }

    func testSessionUnreadChangedFrameApplies() throws {
        let (engine, mirror) = try makeEngine()
        try mirror.upsertSessions([summary("s1", hasUnread: false)])
        engine.ingest(.sessionUnreadChanged(sessionId: "s1", hasUnread: true))
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 1)
        engine.ingest(.sessionUnreadChanged(sessionId: "s1", hasUnread: false))
        XCTAssertEqual(try mirror.unreadCount(sessionId: "s1"), 0)
    }

    // MARK: ③ 帧解析宽严

    func testSessionUnreadChangedFrameParse() {
        let frame = EngineEventFrame.parse(
            #"{"type":"sessionUnreadChanged","sessionId":"s1","hasUnread":true}"#)
        XCTAssertEqual(frame, .sessionUnreadChanged(sessionId: "s1", hasUnread: true))
        // hasUnread 非布尔（缺席/字符串）= 帧面不合（web typeof === 'boolean' 守卫）。
        XCTAssertNil(EngineEventFrame.parse(#"{"type":"sessionUnreadChanged","sessionId":"s1"}"#))
        XCTAssertNil(EngineEventFrame.parse(
            #"{"type":"sessionUnreadChanged","sessionId":"s1","hasUnread":"yes"}"#))
    }

    func testDirListingFrameParse() {
        let frame = EngineEventFrame.parse(
            #"{"type":"dirListing","path":".","resolvedPath":"/home/u/proj","entries":"# +
            #"[{"name":"src","type":"dir"},{"name":"a.txt","type":"file","size":3,"broken":false}]}"#)
        guard case let .dirListing(f) = frame else {
            return XCTFail("expected dirListing frame")
        }
        XCTAssertEqual(f.resolvedPath, "/home/u/proj")
        XCTAssertEqual(f.entries.count, 2)
        XCTAssertEqual(f.entries[0].isDir, true)
        XCTAssertEqual(f.entries[1].size, 3)
        XCTAssertNil(f.error)
        // 本地错误帧：无 path 键 + error 带原因 + entries 空。
        guard case let .dirListing(err) = EngineEventFrame.parse(
            #"{"type":"dirListing","error":"path outside project root"}"#) else {
            return XCTFail("expected dirListing error frame")
        }
        XCTAssertEqual(err.error, "path outside project root")
        XCTAssertTrue(err.entries.isEmpty)
    }
}
