// 镜像层测试：schema 迁移幂等、会话 upsert/排序、消息 replaceMessages 的
// offset 尾段覆盖语义、sync_state 往返。

import XCTest
@testable import StandKitCore

final class LocalStoreTests: XCTestCase {

    private var tmpURL: URL!

    override func setUpWithError() throws {
        tmpURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("standkit-tests-\(UUID().uuidString)")
            .appendingPathComponent("mirror.sqlite3")
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tmpURL.deletingLastPathComponent())
    }

    private func makeMirror() throws -> SessionMirror {
        let store = try SQLiteStore(url: tmpURL)
        return try SessionMirror(store: store)
    }

    private func summary(
        id: String, name: String, updatedAt: Int64, kind: String? = nil,
        preview: String? = nil, unread: Bool = false
    ) -> SessionSummary {
        SessionSummary(
            id: id, name: name, createdAt: updatedAt - 1_000, updatedAt: updatedAt,
            hasUnread: unread, sessionKind: kind, lastPreview: preview)
    }

    func testMigrateCreatesSchemaAndIsIdempotent() throws {
        let store = try SQLiteStore(url: tmpURL)
        XCTAssertEqual(try LocalSchema.appliedVersion(store), 0)
        try LocalSchema.migrate(store)
        XCTAssertEqual(try LocalSchema.appliedVersion(store), LocalSchema.latestVersion)
        // 幂等：重复迁移不炸、版本不变。
        try LocalSchema.migrate(store)
        XCTAssertEqual(try LocalSchema.appliedVersion(store), LocalSchema.latestVersion)
        // 三表在场。
        let tables = try store.rows(
            "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
            .compactMap { $0.string("name") }
        XCTAssertTrue(tables.contains("sessions"))
        XCTAssertTrue(tables.contains("messages"))
        XCTAssertTrue(tables.contains("sync_state"))
        XCTAssertTrue(tables.contains("schema_migrations"))
    }

    func testUpsertSessionsRoundTripAndOrder() throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([
            summary(id: "a", name: "老会话", updatedAt: 1_000),
            summary(id: "b", name: "新会话", updatedAt: 2_000, kind: "bot", preview: "预览行", unread: true),
        ])
        var list = try mirror.sessions()
        XCTAssertEqual(list.map(\.id), ["b", "a"], "updated_at_ms DESC（与引擎 listSessions 同序）")
        XCTAssertEqual(list[0].lastPreview, "预览行")
        XCTAssertEqual(list[0].hasUnread, true)
        XCTAssertEqual(list[0].sessionKind, "bot")

        // upsert 更新（同名覆盖，不产生第二行）。
        try mirror.upsertSessions([summary(id: "a", name: "老会话改名", updatedAt: 3_000)])
        list = try mirror.sessions()
        XCTAssertEqual(list.count, 2)
        XCTAssertEqual(list.map(\.id), ["a", "b"])
        XCTAssertEqual(list[0].name, "老会话改名")
    }

    func testReplaceMessagesOffsetSemantics() throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([summary(id: "s1", name: "会话", updatedAt: 1_000)])

        // 首页：offset=0，3 行。
        try mirror.replaceMessages(
            sessionId: "s1", offset: 0,
            messages: [
                UiMessageDTO(type: "user", text: "一", timestamp: 1),
                UiMessageDTO(type: "ai", text: "二", timestamp: 2),
                UiMessageDTO(type: "user", text: "三", timestamp: 3),
            ],
            rawRows: ["{\"type\":\"user\"}", "{\"type\":\"ai\"}", "{\"type\":\"user\"}"])
        var msgs = try mirror.messages(sessionId: "s1")
        XCTAssertEqual(msgs.map(\.seq), [0, 1, 2])
        XCTAssertEqual(msgs.map(\.text), ["一", "二", "三"])

        // 尾段覆盖：offset=2 新页 2 行 → seq 0,1 保留，seq 2 起被替换。
        try mirror.replaceMessages(
            sessionId: "s1", offset: 2,
            messages: [
                UiMessageDTO(type: "ai", text: "三改", timestamp: 3),
                UiMessageDTO(type: "user", text: "四", timestamp: 4),
            ],
            rawRows: ["{}", "{}"])
        msgs = try mirror.messages(sessionId: "s1")
        XCTAssertEqual(msgs.map(\.seq), [0, 1, 2, 3])
        XCTAssertEqual(msgs.map(\.text), ["一", "二", "三改", "四"])
        XCTAssertEqual(msgs[2].type, "ai")

        // raw_json 无损落列。
        XCTAssertEqual(msgs[0].rawJSON, "{\"type\":\"user\"}")
    }

    func testSyncStateRoundTrip() throws {
        let mirror = try makeMirror()
        XCTAssertNil(try mirror.state("active_id"))
        try mirror.setState("active_id", value: "sess-9")
        try mirror.setState("active_id", value: "sess-10")
        XCTAssertEqual(try mirror.state("active_id"), "sess-10")
    }

    func testLastPulledAtDefaultsToZero() throws {
        let mirror = try makeMirror()
        XCTAssertEqual(try mirror.lastPulledAtMs(), 0)
    }

    func testMessagesCascadeOnSessionDelete() throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([summary(id: "gone", name: "会话", updatedAt: 1_000)])
        try mirror.replaceMessages(
            sessionId: "gone", offset: 0,
            messages: [UiMessageDTO(type: "user", text: "x", timestamp: 1)], rawRows: ["{}"])
        let store = mirror.underlyingStore
        try store.run("PRAGMA foreign_keys=ON")
        try store.run("DELETE FROM sessions WHERE id = 'gone'")
        let left = try mirror.messages(sessionId: "gone")
        XCTAssertTrue(left.isEmpty, "外键 ON DELETE CASCADE 应清掉消息行")
    }
}
