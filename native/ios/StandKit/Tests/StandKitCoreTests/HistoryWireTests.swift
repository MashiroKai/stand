// history 应答原文行捕获测试（B-3 无损镜像）：变体键保真 + 缺 messages/坏 JSON 回退。

import XCTest
@testable import StandKitCore

final class HistoryWireTests: XCTestCase {

    func testRawRowCapturePreservesVariantKeys() throws {
        let json = """
        {
          "messages": [
            {"type":"user","text":"带附件","timestamp":1797996000000,
             "attachments":[{"name":"a.png","type":"image","path":"/tmp/a.png"}]},
            {"type":"tool","label":"Bash","summary":"列目录","content":"total 0","isError":false,"input":"ls"},
            {"type":"askUser","requestId":"r1","items":[{"question":"Q?","options":[{"label":"A"}]}]},
            {"type":"ai","text":"结论","model":"glm-5.3-flash","durationMs":5200}
          ],
          "total": 4, "sessionId": "s1", "latestApplied": true,
          "offset": 0, "limit": 50, "hasMore": false, "truncated": false, "byteCap": 131072
        }
        """
        let rawRows = HistoryWire.rawMessageRows(from: Data(json.utf8))
        XCTAssertEqual(rawRows.count, 4)
        // 变体键逐字保真（sortedKeys 规范化，但键不丢）：
        XCTAssertTrue(rawRows[0].contains("\"attachments\""))
        XCTAssertTrue(rawRows[0].contains("/tmp/a.png"))
        XCTAssertTrue(rawRows[1].contains("\"label\""))
        XCTAssertTrue(rawRows[1].contains("\"isError\""))
        XCTAssertTrue(rawRows[2].contains("\"requestId\""))
        XCTAssertTrue(rawRows[2].contains("\"options\""))
        XCTAssertTrue(rawRows[3].contains("\"durationMs\""))
        // 行可被 MessageContent 解析成对应变体（镜像→渲染链路自洽）。
        guard case .tool = MessageContent.parse(rawJSON: rawRows[1], fallbackType: "tool", fallbackText: "")
        else { return XCTFail("tool variant expected") }
        guard case .askUser = MessageContent.parse(rawJSON: rawRows[2], fallbackType: "askUser", fallbackText: "")
        else { return XCTFail("askUser variant expected") }
    }

    func testMissingMessagesReturnsEmpty() {
        XCTAssertTrue(HistoryWire.rawMessageRows(from: Data("{}".utf8)).isEmpty)
        XCTAssertTrue(HistoryWire.rawMessageRows(from: Data("not-json".utf8)).isEmpty)
        XCTAssertTrue(HistoryWire.rawMessageRows(from: Data()).isEmpty)
    }

    func testSyncLayerPersistsRawRowsIntoMirror() async throws {
        // 会话同步引擎走 rawRows 落镜像（pullLatestHistory 无损腿）。
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("wire-\(UUID().uuidString)", isDirectory: true)
        let store = try SQLiteStore(url: dir.appendingPathComponent("mirror.sqlite3"))
        let mirror = try SessionMirror(store: store)
        try mirror.upsertSessions([SessionSummary(id: "s1", name: "wire", createdAt: 1, updatedAt: 2, hasUnread: false)])
        let stub = StubHistoryAPI(rawJSON: """
        {"messages":[{"type":"tool","label":"Bash","summary":"s","content":"c","isError":false,"input":"ls"}],
         "total":1,"sessionId":"s1","latestApplied":true,"offset":0,"limit":50,"hasMore":false,"truncated":false,"byteCap":131072}
        """)
        let sync = SessionSyncEngine(api: stub, mirror: mirror)
        _ = try await sync.pullLatestHistory(sessionId: "s1", limit: 50)
        let rows = try mirror.messages(sessionId: "s1", limit: 10)
        XCTAssertEqual(rows.count, 1)
        XCTAssertTrue(rows[0].rawJSON.contains("\"label\""), "变体键须无损进镜像 raw_json")
        XCTAssertTrue(rows[0].rawJSON.contains("\"input\""))
    }
}

/// history 桩（返回原文 JSON；rawRows 由 URLSession 捕获——桩面直接给 typed 页 +
/// rawRows 同形验证 sync 落库逻辑）。
private struct StubHistoryAPI: EngineAPI {
    let rawJSON: String

    func sessionList() async throws -> SessionListPage {
        SessionListPage(sessions: [], activeId: nil)
    }

    func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage {
        let page = try JSONDecoder().decode(HistoryPage.self, from: Data(rawJSON.utf8))
        var typed = page
        typed.rawRows = HistoryWire.rawMessageRows(from: Data(rawJSON.utf8))
        return typed
    }

    func mintMediaTickets(sessionId: String, paths: [String]) async throws -> [MediaTicket] { [] }
    func fetchMediaObject(cid: String, name: String, width: Int?) async throws -> Data { Data() }
    func fetchMediaByTicket(path: String, ticket: String) async throws -> Data { Data() }
}
