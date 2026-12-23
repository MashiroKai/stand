// 发件箱存储层测试（B-2）：v1→v2 迁移保数据、入队/状态迁移、按序读出、
// 撤回占位标记、镜像幂等键集合。

import XCTest
@testable import StandKitCore

final class OutboxTests: XCTestCase {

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

    private func summary(id: String, updatedAt: Int64 = 1_000) -> SessionSummary {
        SessionSummary(id: id, name: "会话-\(id)", createdAt: updatedAt - 1, updatedAt: updatedAt, hasUnread: false)
    }

    private func userDTO(_ text: String, ts: Int64, mid: String? = nil) -> UiMessageDTO {
        UiMessageDTO(type: "user", text: text, timestamp: ts, messageId: mid)
    }

    // MARK: 迁移

    func testV1ToV2MigrationPreservesData() throws {
        // 手工建 v1 库（只跑 migrations[0]）并落数据 = 旧版 App 形态。
        // 注意：SessionMirror.init 会自动 migrate 到最新，所以 v1 数据必须用裸 store 落。
        let store = try SQLiteStore(url: tmpURL)
        // 真 v1 库由旧版 migrate() 建出：迁移账本表 + v1 账行都在。
        try store.exec("""
        CREATE TABLE IF NOT EXISTS schema_migrations(
          version INTEGER PRIMARY KEY,
          applied_at_ms INTEGER NOT NULL
        );
        """)
        try store.exec(LocalSchema.migrations[0])
        try store.run("INSERT INTO schema_migrations(version, applied_at_ms) VALUES(1, 0)")
        try store.run("""
        INSERT INTO sessions(id, name, created_at_ms, updated_at_ms, has_unread)
        VALUES('old', '旧会话', 0, 1000, 0)
        """)
        try store.run("""
        INSERT INTO messages(session_id, seq, type, text, timestamp_ms, raw_json)
        VALUES('old', 0, 'user', '旧消息', 1, '{}')
        """)

        // v2 迁移（新版本代码首启；B-9 起 latest = v3，迁移账本补跑至最新——
        // 断言钉 latestVersion 而非硬编码版本号，后续加版本不再炸此处）。
        try LocalSchema.migrate(store)
        XCTAssertEqual(try LocalSchema.appliedVersion(store), LocalSchema.latestVersion)

        // 旧数据完好 + 新列可用。
        let mirror = try SessionMirror(store: store) // 幂等：不再动 schema
        let msgs = try mirror.messages(sessionId: "old")
        XCTAssertEqual(msgs.map(\.text), ["旧消息"])
        XCTAssertNil(msgs[0].clientMessageId)
        XCTAssertEqual(msgs[0].recalled, false)
        // 幂等：重复迁移不炸（ALTER 不再重跑）。
        try LocalSchema.migrate(store)
        XCTAssertEqual(try LocalSchema.appliedVersion(store), LocalSchema.latestVersion)
    }

    func testNewDatabaseMigratesStraightToLatest() throws {
        let mirror = try makeMirror()
        let store = mirror.underlyingStore
        XCTAssertEqual(try LocalSchema.appliedVersion(store), LocalSchema.latestVersion)
        let tables = try store.rows("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
            .compactMap { $0.string("name") }
        XCTAssertTrue(tables.contains("outbox"))
    }

    // MARK: 入队与状态迁移

    func testEnqueueDefaultsPendingAndKeepsCustomId() throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([summary(id: "s1")])

        let e1 = try mirror.enqueueOutbox(sessionId: "s1", content: "第一条")
        XCTAssertEqual(e1.status, OutboxEntry.statusPending)
        XCTAssertFalse(e1.clientMessageId.isEmpty, "缺席 = UUID 幂等键")
        XCTAssertEqual(e1.attempts, 0)

        let e2 = try mirror.enqueueOutbox(sessionId: "s1", content: "第二条", clientMessageId: "fixed-cmid")
        XCTAssertEqual(e2.clientMessageId, "fixed-cmid")
        // 同键重复入队 = 幂等（不炸、不产生第二行）。
        _ = try mirror.enqueueOutbox(sessionId: "s1", content: "第二条", clientMessageId: "fixed-cmid")
        let pending = try mirror.pendingOutbox(sessionId: "s1")
        XCTAssertEqual(pending.count, 2)
    }

    func testStatusTransitionsAndAttempts() throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([summary(id: "s1")])
        let e = try mirror.enqueueOutbox(sessionId: "s1", content: "内容", clientMessageId: "cmid-1")

        try mirror.markOutboxSending(clientMessageId: "cmid-1")
        var row = try mirror.outboxEntry(clientMessageId: "cmid-1")
        XCTAssertEqual(row?.status, OutboxEntry.statusSending)
        XCTAssertEqual(row?.attempts, 1)

        // 失败回 pending，last_error 记因，attempts 累计。
        try mirror.markOutboxFailed(clientMessageId: "cmid-1", error: "transport: offline")
        row = try mirror.outboxEntry(clientMessageId: "cmid-1")
        XCTAssertEqual(row?.status, OutboxEntry.statusPending)
        XCTAssertEqual(row?.lastError, "transport: offline")

        try mirror.markOutboxSending(clientMessageId: "cmid-1")
        row = try mirror.outboxEntry(clientMessageId: "cmid-1")
        XCTAssertEqual(row?.attempts, 2, "重发一次 = attempts 2")

        try mirror.markOutboxDelivered(clientMessageId: "cmid-1", sentAtMs: 123_456)
        row = try mirror.outboxEntry(clientMessageId: "cmid-1")
        XCTAssertEqual(row?.status, OutboxEntry.statusDelivered)
        XCTAssertEqual(row?.sentAtMs, 123_456)
        // 送达后不再出现在 pending 面。
        XCTAssertTrue(try mirror.pendingOutbox(sessionId: "s1").isEmpty)
        XCTAssertTrue(try mirror.allPendingOutbox().isEmpty)
        // last_error 被送达清场（sending 时清）。
        XCTAssertNil(row?.lastError)
    }

    func testPendingOrderingByCreatedAt() throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([summary(id: "a"), summary(id: "b")])
        try mirror.enqueueOutbox(sessionId: "a", content: "a1", clientMessageId: "a1", nowMs: 300)
        try mirror.enqueueOutbox(sessionId: "b", content: "b1", clientMessageId: "b1", nowMs: 100)
        try mirror.enqueueOutbox(sessionId: "a", content: "a2", clientMessageId: "a2", nowMs: 200)

        let all = try mirror.allPendingOutbox()
        XCTAssertEqual(all.map(\.clientMessageId), ["b1", "a2", "a1"], "全局按 created_at_ms ASC")
        XCTAssertEqual(try mirror.pendingOutbox(sessionId: "a").map(\.clientMessageId), ["a2", "a1"])
    }

    func testEnqueueFailsOnUnknownSession() throws {
        let mirror = try makeMirror() // sessions 空
        XCTAssertThrowsError(try mirror.enqueueOutbox(sessionId: "ghost", content: "x"),
                             "外键 ON：未知会话不可入队")
    }

    // MARK: 撤回占位

    func testMarkLastUserMessageRecalledTombstonesOnlyLastUserRow() throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([summary(id: "s1")])
        try mirror.replaceMessages(
            sessionId: "s1", offset: 0,
            messages: [
                userDTO("用户一", ts: 1),
                UiMessageDTO(type: "ai", text: "回答", timestamp: 2),
                userDTO("用户二", ts: 3, mid: "cmid-2"),
            ],
            rawRows: ["{}", "{}", "{}"])

        let hit = try mirror.markLastUserMessageRecalled(sessionId: "s1")
        XCTAssertTrue(hit)
        let msgs = try mirror.messages(sessionId: "s1")
        XCTAssertEqual(msgs[0].recalled, false, "更早的 user 行不受影响")
        XCTAssertEqual(msgs[2].recalled, true, "最后一条 user 行标占位")
        XCTAssertEqual(msgs[2].text, "用户二", "占位语义：行保留、文本原样（渲染层换占位文案）")
        XCTAssertEqual(msgs[2].clientMessageId, "cmid-2", "幂等键关联保留")
    }

    func testMarkLastUserMessageRecalledNoUserRowReturnsFalse() throws {
        let mirror = try makeMirror()
        try mirror.upsertSessions([summary(id: "s1")])
        try mirror.replaceMessages(
            sessionId: "s1", offset: 0,
            messages: [UiMessageDTO(type: "ai", text: "只有 AI", timestamp: 1)],
            rawRows: ["{}"])
        XCTAssertFalse(try mirror.markLastUserMessageRecalled(sessionId: "s1"))
        XCTAssertFalse(try mirror.markLastUserMessageRecalled(sessionId: "empty"))
    }

    // MARK: 幂等键镜像列

    func testMirrorStoresClientMessageIdFromDTO() throws {
        // /history REST 行实测不带 messageId（2026-12-23 探针）；列面为加宽容忍：
        // 引擎若回带该键则落列，缺席安全为 nil。
        let mirror = try makeMirror()
        try mirror.upsertSessions([summary(id: "s1")])
        try mirror.replaceMessages(
            sessionId: "s1", offset: 0,
            messages: [userDTO("带键", ts: 1, mid: "cmid-9"), UiMessageDTO(type: "ai", text: "x", timestamp: 2)],
            rawRows: ["{}", "{}"])
        let msgs = try mirror.messages(sessionId: "s1")
        XCTAssertEqual(msgs[0].clientMessageId, "cmid-9")
        XCTAssertNil(msgs[1].clientMessageId)
        // 解码容忍：无 messageId 键的历史行照常落库。
        try mirror.replaceMessages(
            sessionId: "s1", offset: 2,
            messages: [UiMessageDTO(type: "user", text: "无键", timestamp: 3)],
            rawRows: ["{}"])
        XCTAssertEqual(try mirror.messages(sessionId: "s1").count, 3)
    }
}
