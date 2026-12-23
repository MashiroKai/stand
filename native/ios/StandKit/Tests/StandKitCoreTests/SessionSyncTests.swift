// 同步语义测试：桩实现 EngineAPI（不触网）；钉三件事——
// 拉列表落镜像 + activeId；拉历史按引擎 offset 尾段覆盖；**拉取失败镜像不动**。

import XCTest
@testable import StandKitCore

/// 测试桩：固定应答序列。
struct StubEngineAPI: EngineAPI {
    var listPage: SessionListPage?
    var historyPage: HistoryPage?
    var error: Error?

    func sessionList() async throws -> SessionListPage {
        if let error { throw error }
        return listPage!
    }

    func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage {
        if let error { throw error }
        return historyPage!
    }

    // B-3 媒体面桩（本文件测试不触媒体；空实现保协议一致性）。
    func mintMediaTickets(sessionId: String, paths: [String]) async throws -> [MediaTicket] { [] }
    func fetchMediaObject(cid: String, name: String, width: Int?) async throws -> Data { Data() }
    func fetchMediaByTicket(path: String, ticket: String) async throws -> Data { Data() }
}

final class SessionSyncTests: XCTestCase {

    private var tmpURL: URL!

    override func setUpWithError() throws {
        tmpURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("standkit-sync-\(UUID().uuidString)")
            .appendingPathComponent("mirror.sqlite3")
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tmpURL.deletingLastPathComponent())
    }

    private func makeMirror() throws -> SessionMirror {
        let store = try SQLiteStore(url: tmpURL)
        return try SessionMirror(store: store)
    }

    func testPullSessionListWritesMirrorAndActiveId() async throws {
        let mirror = try makeMirror()
        let api = StubEngineAPI(listPage: SessionListPage(
            sessions: [
                SessionSummary(id: "s1", name: "主会话", createdAt: 1, updatedAt: 200, hasUnread: false),
                SessionSummary(id: "s2", name: "Bot 会话", createdAt: 2, updatedAt: 100, hasUnread: true,
                               sessionKind: "bot", lastPreview: "预览"),
            ],
            activeId: "s1"))
        let sync = SessionSyncEngine(api: api, mirror: mirror)

        let count = try await sync.pullSessionList()
        XCTAssertEqual(count, 2)
        let list = try mirror.sessions()
        XCTAssertEqual(list.map(\.id), ["s1", "s2"])
        XCTAssertEqual(try mirror.state("active_id"), "s1")
        XCTAssertGreaterThan(try mirror.lastPulledAtMs(), 0)
    }

    func testPullLatestHistoryUsesEngineOffset() async throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([SessionSummary(id: "s1", name: "主会话", createdAt: 1, updatedAt: 2, hasUnread: false)])
        let api = StubEngineAPI(historyPage: HistoryPage(
            messages: [
                UiMessageDTO(type: "user", text: "旧问题", timestamp: 10),
                UiMessageDTO(type: "ai", text: "新回答", timestamp: 20),
            ],
            total: 120, sessionId: "s1", latestApplied: true,
            offset: 70, limit: 50, hasMore: false, truncated: false, byteCap: 131_072))
        let sync = SessionSyncEngine(api: api, mirror: mirror)

        let page = try await sync.pullLatestHistory(sessionId: "s1", limit: 50)
        XCTAssertEqual(page.messages.count, 2)
        XCTAssertEqual(page.offset, 70)
        let msgs = try mirror.messages(sessionId: "s1")
        XCTAssertEqual(msgs.map(\.seq), [70, 71], "seq = 引擎回填 offset + 页内序")
        XCTAssertEqual(msgs.map(\.type), ["user", "ai"])
    }

    func testFailedPullLeavesMirrorIntact() async throws {
        let mirror = try makeMirror()
        // 先落一份已同步数据。
        try mirror.upsertSessions([
            SessionSummary(id: "keep", name: "已同步会话", createdAt: 1, updatedAt: 2, hasUnread: false),
        ])
        // 再拉失败（离线）。
        let api = StubEngineAPI(error: EngineAPIError.transport("offline"))
        let sync = SessionSyncEngine(api: api, mirror: mirror)

        do {
            _ = try await sync.pullSessionList()
            XCTFail("应抛错")
        } catch {
            // 预期路径
        }
        let list = try mirror.sessions()
        XCTAssertEqual(list.map(\.id), ["keep"], "拉取失败不得清掉本地镜像（离线先读原点）")
        XCTAssertNil(try mirror.state("last_pulled_at_ms"))
    }

    func testEncodeRawIsStableAndSorted() throws {
        let sync = SessionSyncEngine(
            api: StubEngineAPI(), mirror: try makeMirror())
        let raw = sync.encodeRaw(UiMessageDTO(type: "ai", text: "回", timestamp: 42))
        XCTAssertEqual(raw, "{\"text\":\"回\",\"timestamp\":42,\"type\":\"ai\"}", "键序稳定（sortedKeys）")
    }
}
