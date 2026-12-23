// 镜像检索测试（B-10 头部「搜索」数据面）：跨会话 LIKE 查询（会话名 join）、
// 空白 query 空结果、LIKE 通配符转义（% _ \）、recalled 行排除、ts 倒序 + limit。

import XCTest
@testable import StandKitCore

final class MirrorSearchTests: XCTestCase {

    private func makeMirror() throws -> (SessionMirror, URL) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("search-\(UUID().uuidString)", isDirectory: true)
        let store = try SQLiteStore(url: dir.appendingPathComponent("mirror.sqlite3"))
        return (try SessionMirror(store: store), dir)
    }

    private func row(_ sid: String, seq: Int64, text: String, ts: Int64, type: String = "user") -> (
        UiMessageDTO, String
    ) {
        let dto = UiMessageDTO(type: type, text: text, timestamp: ts)
        let raw = #"{"type":"\#(type)","text":"\#(text)"}"#
        return (dto, raw)
    }

    func testSearchAcrossSessionsWithNames() throws {
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([
            SessionSummary(id: "s1", name: "采购群", createdAt: 1, updatedAt: 1, hasUnread: false),
            SessionSummary(id: "s2", name: "周报", createdAt: 1, updatedAt: 1, hasUnread: false),
        ])
        let (d1, r1) = row("s1", seq: 1, text: "发票抬头写哪个", ts: 100)
        let (d2, r2) = row("s2", seq: 1, text: "发票复印一份", ts: 200)
        try mirror.replaceMessages(sessionId: "s1", offset: 0, messages: [d1], rawRows: [r1])
        try mirror.replaceMessages(sessionId: "s2", offset: 0, messages: [d2], rawRows: [r2])
        let hits = try mirror.searchMessages(query: "发票")
        XCTAssertEqual(hits.count, 2)
        XCTAssertEqual(hits.first?.sessionId, "s2", "ts 倒序")
        XCTAssertEqual(hits.first?.sessionName, "周报")
    }

    func testEmptyAndBlankQuery() throws {
        let (mirror, _) = try makeMirror()
        XCTAssertTrue(try mirror.searchMessages(query: "").isEmpty)
        XCTAssertTrue(try mirror.searchMessages(query: "   ").isEmpty)
    }

    func testLikeWildcardsAreEscaped() throws {
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([
            SessionSummary(id: "s1", name: "n", createdAt: 1, updatedAt: 1, hasUnread: false),
        ])
        let (d, r) = row("s1", seq: 1, text: "100% 完成", ts: 10)
        try mirror.replaceMessages(sessionId: "s1", offset: 0, messages: [d], rawRows: [r])
        // % 字面匹配：query "0%5" 不应把 "0% 完成" 当作 0…5 通配命中。
        XCTAssertTrue(try mirror.searchMessages(query: "0%5").isEmpty)
        XCTAssertEqual(try mirror.searchMessages(query: "100%").count, 1)
        // 下划线字面：query "a_b" 不命中 "axb"。
        let (d2, r2) = row("s1", seq: 2, text: "axb 模式", ts: 20)
        try mirror.mergeMessages(sessionId: "s1", offset: 1, messages: [d2], rawRows: [r2])
        XCTAssertTrue(try mirror.searchMessages(query: "a_b").isEmpty)
    }

    func testRecalledRowsExcluded() throws {
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([
            SessionSummary(id: "s1", name: "n", createdAt: 1, updatedAt: 1, hasUnread: false),
        ])
        let (d, r) = row("s1", seq: 1, text: "机密内容", ts: 10)
        try mirror.replaceMessages(sessionId: "s1", offset: 0, messages: [d], rawRows: [r])
        XCTAssertTrue(try mirror.markLastUserMessageRecalled(sessionId: "s1"))
        XCTAssertTrue(try mirror.searchMessages(query: "机密").isEmpty, "recalled 行不进检索")
    }

    func testLimitRespected() throws {
        let (mirror, _) = try makeMirror()
        try mirror.upsertSessions([
            SessionSummary(id: "s1", name: "n", createdAt: 1, updatedAt: 1, hasUnread: false),
        ])
        var dtos: [UiMessageDTO] = []
        var raws: [String] = []
        for i in 0..<30 {
            let (d, r) = row("s1", seq: Int64(i + 1), text: "重复词 \(i)", ts: Int64(i))
            dtos.append(d)
            raws.append(r)
        }
        try mirror.replaceMessages(sessionId: "s1", offset: 0, messages: dtos, rawRows: raws)
        XCTAssertEqual(try mirror.searchMessages(query: "重复词", limit: 5).count, 5)
    }
}
