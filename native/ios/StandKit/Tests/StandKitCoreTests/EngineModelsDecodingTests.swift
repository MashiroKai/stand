// 契约解码测试：夹具 = 引擎 wire 实形（照 SessionMeta.scala Encoder 与
// SessionRoutes.scala 应答键逐字段手抄）；钉两件事——实形可解、未知新键不炸。

import XCTest
@testable import StandKitCore

final class EngineModelsDecodingTests: XCTestCase {

    private let decoder = JSONDecoder()

    // MARK: GET /api/sessions

    func testSessionListPageDecodesEngineWireShape() throws {
        // 夹具字段序照 SessionMeta.given Encoder：必键 id/name/createdAt/updatedAt/hasUnread，
        // safetyMode 由出口 overlay 恒写出；可选键「缺席即不落键」；lastPreview/lastMessageAt
        // 为 Bot/Temp 会话 wire-only 增列。
        let json = """
        {
          "sessions": [
            {
              "id": "sess-main-1",
              "name": "主会话",
              "createdAt": 1797000000000,
              "updatedAt": 1797990000000,
              "hasUnread": false,
              "safetyMode": "confirm-edits",
              "modelRef": "glm-5.3-flash"
            },
            {
              "id": "bot-abc12345",
              "name": "Mashiro 的 Bot",
              "createdAt": 1797100000000,
              "updatedAt": 1797995000000,
              "hasUnread": true,
              "safetyMode": "confirm-edits",
              "sessionKind": "bot",
              "botId": "bot-abc12345",
              "agentName": "Auto",
              "lastPreview": "正在跑构建…",
              "lastMessageAt": 1797994900000,
              "pinned": true
            },
            {
              "id": "temp-7f2a",
              "name": "临时会话",
              "createdAt": 1797996000000,
              "updatedAt": 1797996500000,
              "hasUnread": false,
              "safetyMode": "auto-all",
              "sessionKind": "temp",
              "taskId": "task-5931",
              "taskTitle": "迁移三裁定"
            }
          ],
          "activeId": "sess-main-1"
        }
        """
        let page = try decoder.decode(SessionListPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.sessions.count, 3)
        XCTAssertEqual(page.activeId, "sess-main-1")

        let main = page.sessions[0]
        XCTAssertEqual(main.id, "sess-main-1")
        XCTAssertEqual(main.name, "主会话")
        XCTAssertEqual(main.createdAt, 1_797_000_000_000)
        XCTAssertEqual(main.updatedAt, 1_797_990_000_000)
        XCTAssertEqual(main.hasUnread, false)
        XCTAssertEqual(main.safetyMode, "confirm-edits")
        XCTAssertEqual(main.modelRef, "glm-5.3-flash")
        XCTAssertNil(main.agentName)
        XCTAssertNil(main.sessionKind)

        let bot = page.sessions[1]
        XCTAssertEqual(bot.sessionKind, "bot")
        XCTAssertEqual(bot.botId, "bot-abc12345")
        XCTAssertEqual(bot.lastPreview, "正在跑构建…")
        XCTAssertEqual(bot.lastMessageAt, 1_797_994_900_000)
        XCTAssertEqual(bot.pinned, true)
        XCTAssertEqual(bot.hasUnread, true)

        let temp = page.sessions[2]
        XCTAssertEqual(temp.sessionKind, "temp")
        XCTAssertEqual(temp.taskId, "task-5931")
        XCTAssertEqual(temp.taskTitle, "迁移三裁定")
    }

    /// 加宽纪律：未知新键出现 → 解码不炸、旧端忽略。
    func testSessionListIgnoresUnknownNewKeys() throws {
        let json = """
        {
          "sessions": [
            {
              "id": "s1", "name": "n", "createdAt": 1, "updatedAt": 2, "hasUnread": false,
              "someFutureKey": {"nested": [1, 2, 3]},
              "anotherFutureKey": "x"
            }
          ],
          "activeId": "s1",
          "futurePageKey": 42
        }
        """
        let page = try decoder.decode(SessionListPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.sessions.count, 1)
        XCTAssertEqual(page.sessions[0].id, "s1")
    }

    /// 缺键降级：老快照缺 safetyMode / 必键缺省安全。
    func testSessionSummaryToleratesMissingOptionalKeys() throws {
        let json = """
        {"id": "s2", "name": "n2", "createdAt": 5, "updatedAt": 6, "hasUnread": true}
        """
        let s = try decoder.decode(SessionSummary.self, from: Data(json.utf8))
        XCTAssertEqual(s.safetyMode, nil)
        XCTAssertEqual(s.hasUnread, true)
        XCTAssertEqual(s.archived, nil)
    }

    // MARK: GET /api/sessions/{id}/history

    func testHistoryPageDecodesEngineWireShape() throws {
        // 应答键照 SessionRoutes.scala history 出口（只增不减全集）；
        // 消息行公共键照 protocol.scala given Encoder[UiMessage]（user 行带 timestamp、
        // ai 行 timestamp 在场；type 判别）。
        let json = """
        {
          "messages": [
            {"type": "user", "text": "帮我看看构建日志", "timestamp": 1797996000000, "attachments": []},
            {"type": "ai", "text": "好的，正在看。", "timestamp": 1797996001500, "model": "glm-5.3-flash", "durationMs": 1500},
            {"type": "user", "text": "注入行", "injected": true, "source": "schedule", "header": "SCHEDULE · PROJECT · SUBJECT · STATE"}
          ],
          "total": 3,
          "sessionId": "sess-main-1",
          "latestApplied": true,
          "offset": 0,
          "limit": 50,
          "hasMore": false,
          "truncated": false,
          "byteCap": 131072
        }
        """
        let page = try decoder.decode(HistoryPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.total, 3)
        XCTAssertEqual(page.sessionId, "sess-main-1")
        XCTAssertEqual(page.latestApplied, true)
        XCTAssertEqual(page.offset, 0)
        XCTAssertEqual(page.limit, 50)
        XCTAssertEqual(page.hasMore, false)
        XCTAssertEqual(page.truncated, false)
        XCTAssertEqual(page.byteCap, 131_072)

        XCTAssertEqual(page.messages.count, 3)
        XCTAssertEqual(page.messages[0].type, "user")
        XCTAssertEqual(page.messages[0].text, "帮我看看构建日志")
        XCTAssertEqual(page.messages[0].timestamp, 1_797_996_000_000)
        XCTAssertEqual(page.messages[1].type, "ai")
        XCTAssertEqual(page.messages[2].timestamp, 0, "无 timestamp 键的行缺省 0（加宽纪律）")
    }

    /// 分页中页：offset/hasMore 语义（引擎历史分页批）。
    func testHistoryPagePagingKeys() throws {
        let json = """
        {
          "messages": [{"type": "tool", "text": "工具行"}],
          "total": 1600,
          "sessionId": "s9",
          "latestApplied": false,
          "offset": 100,
          "limit": 50,
          "hasMore": true,
          "truncated": true,
          "byteCap": 131072
        }
        """
        let page = try decoder.decode(HistoryPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.offset, 100)
        XCTAssertEqual(page.hasMore, true)
        XCTAssertEqual(page.truncated, true)
        XCTAssertEqual(page.messages[0].type, "tool")
    }
}
