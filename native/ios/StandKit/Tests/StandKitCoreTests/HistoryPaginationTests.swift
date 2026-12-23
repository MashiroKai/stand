// B-1 history 真分页测试：桩实现按引擎 wire 形返回多页帧，钉三件事——
// ① latest 腿尾段覆盖；② 「更早」腿合并不删 + 游标推进（max(0, minSeq-limit)）；
// ③ 覆盖式语义不吞掉已合并的更早页（引擎截断场景）。

import XCTest
@testable import StandKitCore

/// 分页桩：按 (latest, offset) 记录请求并回放引擎页帧；带请求轨迹断言。
final class PagedStubEngineAPI: EngineAPI, @unchecked Sendable {
    struct Call: Equatable {
        var limit: Int?
        var offset: Int?
        var latest: Bool
    }

    private(set) var calls: [Call] = []
    /// 引擎侧全量帧（seq 0..<count，文本 msg-<seq>），分页按引擎语义切片。
    var total: Int
    var pageSize: Int
    /// latest=true 应答的 offset（引擎回填 total-limit）。
    var latestOffset: Int { max(0, total - pageSize) }

    init(total: Int, pageSize: Int = 50) {
        self.total = total
        self.pageSize = pageSize
    }

    func sessionList() async throws -> SessionListPage {
        SessionListPage(sessions: [], activeId: nil)
    }

    func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage {
        calls.append(Call(limit: limit, offset: offset, latest: latest))
        if latest {
            let start = latestOffset
            let msgs = engineRows(start..<total)
            return HistoryPage(
                messages: msgs, total: total, sessionId: sessionId, latestApplied: true,
                offset: start, limit: pageSize, hasMore: false, truncated: false, byteCap: 131_072)
        }
        let start = offset ?? 0
        let end = min(total, start + (limit ?? 50))
        let msgs = engineRows(start..<end)
        return HistoryPage(
            messages: msgs, total: total, sessionId: sessionId, latestApplied: false,
            offset: start, limit: limit ?? 50, hasMore: end < total, truncated: false, byteCap: 131_072)
    }

    private func engineRows(_ range: Range<Int>) -> [UiMessageDTO] {
        range.map { UiMessageDTO(type: $0 % 2 == 0 ? "user" : "ai", text: "msg-\($0)", timestamp: Int64(1_000 + $0)) }
    }

    // B-3 媒体面桩（本文件测试不触媒体；空实现保协议一致性）。
    func mintMediaTickets(sessionId: String, paths: [String]) async throws -> [MediaTicket] { [] }
    func fetchMediaObject(cid: String, name: String, width: Int?) async throws -> Data { Data() }
    func fetchMediaByTicket(path: String, ticket: String) async throws -> Data { Data() }
}

final class HistoryPaginationTests: XCTestCase {

    private var tmpURL: URL!

    override func setUpWithError() throws {
        tmpURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("standkit-paging-\(UUID().uuidString)")
            .appendingPathComponent("mirror.sqlite3")
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tmpURL.deletingLastPathComponent())
    }

    private func makeMirror() throws -> SessionMirror {
        let store = try SQLiteStore(url: tmpURL)
        let mirror = try SessionMirror(store: store)
        try mirror.upsertSessions([SessionSummary(id: "s1", name: "长会话", createdAt: 1, updatedAt: 2, hasUnread: false)])
        return mirror
    }

    /// 最新一页（latest=true）：镜像 = 引擎最新窗口，seq 对齐引擎回填 offset。
    func testLatestPullMirrorsEngineTailWindow() async throws {
        let mirror = try makeMirror()
        let api = PagedStubEngineAPI(total: 120)
        let sync = SessionSyncEngine(api: api, mirror: mirror)

        let page = try await sync.pullLatestHistory(sessionId: "s1", limit: 50)
        XCTAssertEqual(page.offset, 70)
        XCTAssertEqual(try mirror.messageCount(sessionId: "s1"), 50)
        let msgs = try mirror.messages(sessionId: "s1")
        XCTAssertEqual(msgs.map(\.seq), Array(70..<120))
        XCTAssertEqual(msgs.first?.text, "msg-70")
        XCTAssertEqual(msgs.last?.text, "msg-119")
    }

    /// 更早分页：游标推进 + 合并不删，最终镜像与引擎全量逐帧一致。
    func testOlderPagesMergeUntilComplete() async throws {
        let mirror = try makeMirror()
        let api = PagedStubEngineAPI(total: 120)
        let sync = SessionSyncEngine(api: api, mirror: mirror)

        _ = try await sync.pullLatestHistory(sessionId: "s1", limit: 50)
        // 第 1 页更早：offset = max(0, 70-50) = 20。
        _ = try await sync.pullHistoryPage(sessionId: "s1", limit: 50, offset: 20)
        // 读数显式放宽 limit（messages() 缺省只回最新 50 行）。
        var seqs = try mirror.messages(sessionId: "s1", limit: 500).map(\.seq)
        XCTAssertEqual(seqs, Array(20..<120), "更早页合并进窗口前，不删已有行")

        // 第 2 页更早：offset = 0，补齐全量。
        _ = try await sync.pullHistoryPage(sessionId: "s1", limit: 50, offset: 0)
        let msgs = try mirror.messages(sessionId: "s1", limit: 500)
        seqs = msgs.map(\.seq)
        XCTAssertEqual(seqs, Array(0..<120), "游标补齐后镜像 = 引擎全量 seq 连续")
        XCTAssertEqual(msgs.map(\.text), (0..<120).map { "msg-\($0)" }, "逐帧一致（type/text/timestamp）")
    }

    /// 游标钳制：minSeq < pageSize 时 offset 落 0（不出现负 offset 请求）。
    func testOffsetClampsToZero() async throws {
        let mirror = try makeMirror()
        let api = PagedStubEngineAPI(total: 30, pageSize: 50)
        let sync = SessionSyncEngine(api: api, mirror: mirror)

        _ = try await sync.pullLatestHistory(sessionId: "s1", limit: 50)
        XCTAssertEqual(try mirror.minSeq(sessionId: "s1"), 0, "latest 窗口即全量，minSeq=0")
        XCTAssertEqual(try mirror.messageCount(sessionId: "s1"), 30)
        // 模型层游标公式：max(0, minSeq - pageSize) = 0。
        let cursor = max(0, Int(try mirror.minSeq(sessionId: "s1")!) - 50)
        XCTAssertEqual(cursor, 0)
        _ = try await sync.pullHistoryPage(sessionId: "s1", limit: 50, offset: cursor)
        let page = api.calls.last!
        XCTAssertEqual(page.offset, 0, "钳到 0，不发负 offset")
        XCTAssertEqual(page.latest, false)
    }

    /// 引擎截断（byteCap 丢最旧行 → offset 前移）时，latest 尾段覆盖不得吞掉已合并的更早页。
    func testTruncatedLatestPullKeepsOlderMergedPages() async throws {
        let mirror = try makeMirror()
        let api = PagedStubEngineAPI(total: 120)
        let sync = SessionSyncEngine(api: api, mirror: mirror)

        _ = try await sync.pullLatestHistory(sessionId: "s1", limit: 50)
        _ = try await sync.pullHistoryPage(sessionId: "s1", limit: 50, offset: 20)
        XCTAssertEqual(try mirror.messageCount(sessionId: "s1"), 100)

        // 引擎窗口后移（等价截断/追加后的回填）：offset 70→80，窗口 [80,120)。
        // 直接以显式帧覆盖 latest 应答（truncated=true）。
        let shifted = HistoryPage(
            messages: (80..<120).map { UiMessageDTO(type: "ai", text: "msg-\($0)", timestamp: Int64(1_000 + $0)) },
            total: 120, sessionId: "s1", latestApplied: true,
            offset: 80, limit: 40, hasMore: false, truncated: true, byteCap: 131_072)
        let probe = RecordingAPI(first: shifted)
        let sync2 = SessionSyncEngine(api: probe, mirror: mirror)
        _ = try await sync2.pullLatestHistory(sessionId: "s1", limit: 40)

        let seqs = try mirror.messages(sessionId: "s1", limit: 500).map(\.seq)
        XCTAssertEqual(seqs, Array(20..<80) + Array(80..<120), "尾段覆盖只清 [80,∞)，已合并的 [20,80) 原样保留")
        XCTAssertEqual(try mirror.messageCount(sessionId: "s1"), 100)
    }

    /// 单帧记录桩（覆盖 latest 回填语义用）。
    private struct RecordingAPI: EngineAPI {
        let first: HistoryPage
        func sessionList() async throws -> SessionListPage { SessionListPage(sessions: [], activeId: nil) }
        func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage {
            first
        }
        // B-3 媒体面桩（本文件测试不触媒体）。
        func mintMediaTickets(sessionId: String, paths: [String]) async throws -> [MediaTicket] { [] }
        func fetchMediaObject(cid: String, name: String, width: Int?) async throws -> Data { Data() }
        func fetchMediaByTicket(path: String, ticket: String) async throws -> Data { Data() }
    }
}
