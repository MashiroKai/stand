// B-1 镜像一致性测试：引擎 wire 帧（JSON 字符串，照引擎 Encoder 实形）→ 契约解码
// → 同步落镜像 → 逐字段与引擎帧比对。钉四件事——
// ① 会话列表帧（含 wire-only 增列/可选键缺席）落镜像不变形；
// ② 历史帧（含引擎新增的 archivedCount 等本端未解码键）解码不炸、镜像逐帧一致；
// ③ 增量刷新（引擎追加一条）= 尾段覆盖，旧行不重复不丢失；
// ④ raw_json 现语义 = 公共键规范化重编码（type/text/timestamp；变体键留 B-3 全行捕获）。

import XCTest
@testable import StandKitCore

final class MirrorConsistencyTests: XCTestCase {

    private var tmpURL: URL!

    override func setUpWithError() throws {
        tmpURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("standkit-consistency-\(UUID().uuidString)")
            .appendingPathComponent("mirror.sqlite3")
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tmpURL.deletingLastPathComponent())
    }

    private func makeMirror() throws -> SessionMirror {
        try SessionMirror(store: SQLiteStore(url: tmpURL))
    }

    private let listJSON = """
    {
      "sessions": [
        {"id":"sess-main","name":"主会话","createdAt":1700000000000,"updatedAt":1700003600000,
         "hasUnread":false,"safetyMode":"confirm-edits","pinned":true,
         "lastPreview":"引擎 wire 预览","lastMessageAt":1700003500000},
        {"id":"sess-bot","name":"后台任务","createdAt":1700000100000,"updatedAt":1700003000000,
         "hasUnread":true,"agentName":"Auto","sessionKind":"bot","safetyMode":"confirm-edits",
         "lastPreview":"正在跑…"}
      ],
      "activeId": "sess-main"
    }
    """

    /// 引擎 history 出口实形：messages/total/sessionId/latestApplied/offset/limit/hasMore/
    /// truncated/byteCap + 本端未解码的新键（archivedCount/lostBeforeUnknown）——出现不得炸。
    private func historyJSON(offset: Int, rows: [[String]]) -> String {
        let msgArray = rows.map { row in
            """
            {"type":"\(row[0])","text":"\(row[1])","timestamp":\(row[2]),"extraVariantKey":{"n":1}}
            """
        }.joined(separator: ",")
        return """
    {
      "messages": [\(msgArray)],
      "total": \(offset + rows.count),
      "sessionId": "sess-main",
      "latestApplied": false,
      "offset": \(offset),
      "limit": \(rows.count),
      "hasMore": false,
      "truncated": false,
      "byteCap": 131072,
      "archivedCount": 0,
      "lostBeforeUnknown": false
    }
    """
    }

    func testSessionListFrameMirrorsFieldByField() throws {
        let mirror = try makeMirror()
        let page = try JSONDecoder().decode(SessionListPage.self, from: Data(listJSON.utf8))
        try mirror.upsertSessions(page.sessions)

        let list = try mirror.sessions()
        XCTAssertEqual(list.count, 2)
        let main = list.first { $0.id == "sess-main" }!
        XCTAssertEqual(main.name, "主会话")
        XCTAssertEqual(main.createdAtMs, 1_700_000_000_000)
        XCTAssertEqual(main.updatedAtMs, 1_700_003_600_000)
        XCTAssertEqual(main.hasUnread, false)
        XCTAssertEqual(main.safetyMode, "confirm-edits")
        XCTAssertEqual(main.pinned, true)
        XCTAssertEqual(main.lastPreview, "引擎 wire 预览")
        XCTAssertEqual(main.lastMessageAtMs, 1_700_003_500_000)
        XCTAssertEqual(main.sessionKind, nil, "标准会话无 kind 键 → 镜像 NULL")
        let bot = list.first { $0.id == "sess-bot" }!
        XCTAssertEqual(bot.agentName, "Auto")
        XCTAssertEqual(bot.sessionKind, "bot")
        XCTAssertEqual(bot.hasUnread, true)
    }

    func testHistoryFrameMirrorsMessagesExactly() throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([SessionSummary(
            id: "sess-main", name: "主会话", createdAt: 1, updatedAt: 2, hasUnread: false)])

        let json = historyJSON(offset: 3, rows: [
            ["user", "第一问", "1700001000000"],
            ["ai", "第一答", "1700001005000"],
            ["tool", "工具卡片", "1700001010000"],
        ])
        let page = try JSONDecoder().decode(HistoryPage.self, from: Data(json.utf8))

        // 未知变体键（extraVariantKey）不得炸解码。
        XCTAssertEqual(page.messages.count, 3)
        let sync = SessionSyncEngine(api: StubAPI(), mirror: mirror)
        let rawRows = page.messages.map { sync.encodeRaw($0) }
        try mirror.replaceMessages(sessionId: "sess-main", offset: page.offset, messages: page.messages, rawRows: rawRows)

        let msgs = try mirror.messages(sessionId: "sess-main")
        XCTAssertEqual(msgs.map(\.seq), [3, 4, 5], "seq = offset + 页内序")
        for (i, m) in msgs.enumerated() {
            let f = page.messages[i]
            XCTAssertEqual(m.type, f.type, "type 与引擎帧一致")
            XCTAssertEqual(m.text, f.text, "text 与引擎帧一致")
            XCTAssertEqual(m.timestampMs, f.timestamp, "timestamp 与引擎帧一致")
        }
        // raw_json 现语义：公共键规范化（sortedKeys），变体键不在（B-3 全行捕获）。
        XCTAssertEqual(msgs[0].rawJSON, "{\"text\":\"第一问\",\"timestamp\":1700001000000,\"type\":\"user\"}")
    }

    func testIncrementalRefreshAppendsWithoutDuplication() async throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([SessionSummary(
            id: "sess-main", name: "主会话", createdAt: 1, updatedAt: 2, hasUnread: false)])

        let sync = SessionSyncEngine(api: ScriptedAPI(pages: [
            HistoryPage(
                messages: [
                    UiMessageDTO(type: "user", text: "问1", timestamp: 10),
                    UiMessageDTO(type: "ai", text: "答1", timestamp: 20),
                ],
                total: 2, sessionId: "sess-main", latestApplied: true,
                offset: 0, limit: 50, hasMore: false, truncated: false, byteCap: 131_072),
            // 增量刷新：引擎追加一条 → 窗口 [0,3)（小会话 offset 仍 0）。
            HistoryPage(
                messages: [
                    UiMessageDTO(type: "user", text: "问1", timestamp: 10),
                    UiMessageDTO(type: "ai", text: "答1", timestamp: 20),
                    UiMessageDTO(type: "user", text: "问2", timestamp: 30),
                ],
                total: 3, sessionId: "sess-main", latestApplied: true,
                offset: 0, limit: 50, hasMore: false, truncated: false, byteCap: 131_072),
        ]), mirror: mirror)

        _ = try await sync.pullLatestHistory(sessionId: "sess-main")
        XCTAssertEqual(try mirror.messageCount(sessionId: "sess-main"), 2)
        _ = try await sync.pullLatestHistory(sessionId: "sess-main")
        let msgs = try mirror.messages(sessionId: "sess-main")
        XCTAssertEqual(msgs.map(\.text), ["问1", "答1", "问2"], "增量 = 尾段覆盖，无重复")
        XCTAssertEqual(msgs.map(\.seq), [0, 1, 2])
    }

    /// 序列桩：按调用次序回放帧（协议方法非 mutating ⇒ final class）。
    private final class ScriptedAPI: EngineAPI, @unchecked Sendable {
        private let pages: [HistoryPage]
        private var index = 0
        init(pages: [HistoryPage]) { self.pages = pages }
        func sessionList() async throws -> SessionListPage { SessionListPage(sessions: [], activeId: nil) }
        func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage {
            defer { index += 1 }
            return pages[min(index, pages.count - 1)]
        }
        // B-3 媒体面桩（本文件测试不触媒体）。
        func mintMediaTickets(sessionId: String, paths: [String]) async throws -> [MediaTicket] { [] }
        func fetchMediaObject(cid: String, name: String, width: Int?) async throws -> Data { Data() }
        func fetchMediaByTicket(path: String, ticket: String) async throws -> Data { Data() }
    }

    /// 直呼 history 用的空桩（不经同步序列）。
    private final class StubAPI: EngineAPI, @unchecked Sendable {
        func sessionList() async throws -> SessionListPage { SessionListPage(sessions: [], activeId: nil) }
        func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage {
            HistoryPage(messages: [], total: 0, sessionId: sessionId, latestApplied: true,
                        offset: 0, limit: 0, hasMore: false, truncated: false, byteCap: 0)
        }
        // B-3 媒体面桩（本文件测试不触媒体）。
        func mintMediaTickets(sessionId: String, paths: [String]) async throws -> [MediaTicket] { [] }
        func fetchMediaObject(cid: String, name: String, width: Int?) async throws -> Data { Data() }
        func fetchMediaByTicket(path: String, ticket: String) async throws -> Data { Data() }
    }
}
