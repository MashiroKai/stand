// 本地通知决策面单测（B-4）：规则矩阵 + 幂等键 + 深链构造。纯函数零系统依赖。

import XCTest
@testable import StandKitCore

final class NotificationPlannerTests: XCTestCase {

    func testAskDecisionWhenBackgrounded() {
        let d = NotificationPlanner.decisionForAsk(
            sessionId: "s1", sessionTitle: "部署核对", requestId: "rid-1",
            question: "继续部署吗？", appIsActive: false, alreadyNotified: [])
        XCTAssertNotNil(d)
        XCTAssertEqual(d?.title, "需要你作答")
        XCTAssertEqual(d?.body, "部署核对：继续部署吗？")
        XCTAssertEqual(d?.identifier, "ask-rid-1")
        XCTAssertEqual(d?.deepLink, "stand://session/s1?ask=rid-1")
        XCTAssertEqual(d?.sessionId, "s1")
    }

    func testAskSuppressedWhenAppActive() {
        // 前台卡面即见：不打扰。
        XCTAssertNil(NotificationPlanner.decisionForAsk(
            sessionId: "s1", sessionTitle: "t", requestId: "rid-1", question: "q?",
            appIsActive: true, alreadyNotified: []))
    }

    func testAskDedupByRequestId() {
        let seen: Set<String> = ["rid-1"]
        XCTAssertNil(NotificationPlanner.decisionForAsk(
            sessionId: "s1", sessionTitle: "t", requestId: "rid-1", question: "q?",
            appIsActive: false, alreadyNotified: seen))
        // 不同 requestId 不受压制。
        XCTAssertNotNil(NotificationPlanner.decisionForAsk(
            sessionId: "s1", sessionTitle: "t", requestId: "rid-2", question: "q?",
            appIsActive: false, alreadyNotified: seen))
    }

    func testAskWithoutRequestIdDedupsBySession() {
        // 旧卡不可寻址：去重键退化为 ask@<sessionId>（同会话至多一条在站）。
        let first = NotificationPlanner.decisionForAsk(
            sessionId: "s1", sessionTitle: "", requestId: nil, question: "旧卡问题",
            appIsActive: false, alreadyNotified: [])
        XCTAssertEqual(first?.identifier, "ask-ask@s1")
        XCTAssertEqual(first?.body, "旧卡问题", "无会话名 = 仅问题文本")
        XCTAssertEqual(first?.deepLink, "stand://session/s1", "无 rid = 深链不带 ask 参数")
        // 同会话第二条被压制（去重键 ask@<sessionId>）。
        XCTAssertNil(NotificationPlanner.decisionForAsk(
            sessionId: "s1", sessionTitle: "", requestId: nil, question: "再一条",
            appIsActive: false, alreadyNotified: ["ask@s1"]))
    }

    func testAskBlankRequestIdSameAsAbsent() {
        let d = NotificationPlanner.decisionForAsk(
            sessionId: "s1", sessionTitle: "", requestId: "  ", question: "q",
            appIsActive: false, alreadyNotified: [])
        XCTAssertEqual(d?.identifier, "ask-ask@s1")
    }

    func testDeepLinkEncodesSpecialCharacters() {
        let d = NotificationPlanner.decisionForAsk(
            sessionId: "a/b c", sessionTitle: "", requestId: "rid x/1", question: "q",
            appIsActive: false, alreadyNotified: [])
        XCTAssertEqual(d?.deepLink, "stand://session/a%2Fb%20c?ask=rid%20x%2F1")
    }
}
