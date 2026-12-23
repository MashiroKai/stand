// stand:// 深链单测（B-4）：解析 + 构造往返 + 加宽纪律（未知/缺参 = nil 不炸）。

import XCTest
@testable import StandKitCore

final class StandDeepLinkTests: XCTestCase {

    func testParseSessionWithAsk() throws {
        let url = try XCTUnwrap(URL(string: "stand://session/s1?ask=rid-9"))
        XCTAssertEqual(StandDeepLink.parse(url), .session(id: "s1", askId: "rid-9"))
    }

    func testParseSessionWithoutAsk() throws {
        let url = try XCTUnwrap(URL(string: "stand://session/s1"))
        XCTAssertEqual(StandDeepLink.parse(url), .session(id: "s1", askId: nil))
    }

    func testParseSessionPercentEncoded() throws {
        let url = try XCTUnwrap(URL(string: "stand://session/a%2Fb%20c?ask=rid%20x"))
        XCTAssertEqual(StandDeepLink.parse(url), .session(id: "a/b c", askId: "rid x"))
    }

    func testParseCompose() throws {
        let url = try XCTUnwrap(URL(string: "stand://compose?text=%E4%BD%A0%E5%A5%BD"))
        XCTAssertEqual(StandDeepLink.parse(url), .compose(text: "你好"))
        // 无 text = 空 compose（合法）。
        let bare = try XCTUnwrap(URL(string: "stand://compose"))
        XCTAssertEqual(StandDeepLink.parse(bare), .compose(text: ""))
    }

    func testParseRejectsForeignSchemeAndUnknownHost() throws {
        XCTAssertNil(StandDeepLink.parse(try XCTUnwrap(URL(string: "https://example.com/session/s1"))))
        XCTAssertNil(StandDeepLink.parse(try XCTUnwrap(URL(string: "stand://unknown/x"))))
        XCTAssertNil(StandDeepLink.parse(try XCTUnwrap(URL(string: "stand://session/"))), "缺 id = nil")
    }

    func testBuildParseRoundTrip() throws {
        let links: [StandDeepLink] = [
            .session(id: "s1", askId: "rid-9"),
            .session(id: "a/b c", askId: nil),
            .compose(text: "你好 world"),
            .compose(text: ""),
        ]
        for link in links {
            let url = try XCTUnwrap(StandDeepLink.build(link))
            XCTAssertEqual(StandDeepLink.parse(url), link, "往返一致：\(url.absoluteString)")
        }
    }

    func testPlannerDeepLinkParsesBack() throws {
        // planner 产出的深链必须可被本解析器吃回（两面的契约缝）。
        let d = NotificationPlanner.decisionForAsk(
            sessionId: "s-7", sessionTitle: "t", requestId: "rid 3", question: "q",
            appIsActive: false, alreadyNotified: [])
        let url = try XCTUnwrap(d.map { URL(string: $0.deepLink) } ?? nil)
        XCTAssertEqual(StandDeepLink.parse(url), .session(id: "s-7", askId: "rid 3"))
    }
}
