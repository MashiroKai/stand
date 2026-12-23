// 发送帧构造/收据解析测试（B-2）：JSON 键面钉引擎 wire 实形（改一侧必看另一侧），
// 解析宽严（未知帧忽略、缺键不炸、未知键加宽不炸）。

import XCTest
@testable import StandKitCore

final class SendFrameFactoryTests: XCTestCase {

    // MARK: 发送帧

    func testUserTextFrameShape() throws {
        let raw = SendFrameFactory.userText(sessionId: "s1", content: "你好", clientMessageId: "cmid-1")
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: String])
        XCTAssertEqual(obj["type"], "immediateInput", "真人 WS 直投腿（fromUser=true 口径）")
        XCTAssertEqual(obj["sessionId"], "s1")
        XCTAssertEqual(obj["content"], "你好")
        XCTAssertEqual(obj["clientMessageId"], "cmid-1")
    }

    func testRecallFrameShape() throws {
        let raw = SendFrameFactory.recall(sessionId: "s1")
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: String])
        XCTAssertEqual(obj["type"], "recallMessage")
        XCTAssertEqual(obj["sessionId"], "s1")
    }

    // MARK: 收据解析

    func testParseDuplicateReceipt() {
        let r = SendFrameFactory.parseReceipt(
            #"{"type":"messageDuplicate","sessionId":"s1","clientMessageId":"cmid-9"}"#)
        XCTAssertEqual(r, .duplicate(clientMessageId: "cmid-9"))
    }

    func testParseDuplicateWithoutKeyIsIgnored() {
        // 缺 clientMessageId ⇒ nil（不炸、不误标记）。
        XCTAssertNil(SendFrameFactory.parseReceipt(#"{"type":"messageDuplicate","sessionId":"s1"}"#))
    }

    func testParseRecalledReceipt() {
        XCTAssertEqual(
            SendFrameFactory.parseReceipt(#"{"type":"messageRecalled","sessionId":"s1","success":true}"#),
            .recalled(sessionId: "s1", success: true))
        XCTAssertEqual(
            SendFrameFactory.parseReceipt(#"{"type":"messageRecalled","sessionId":"s1","success":false}"#),
            .recalled(sessionId: "s1", success: false))
        // 缺 success 键 ⇒ false（引擎应答恒写出；缺席按未成处理，安全侧）。
        XCTAssertEqual(
            SendFrameFactory.parseReceipt(#"{"type":"messageRecalled","sessionId":"s1"}"#),
            .recalled(sessionId: "s1", success: false))
    }

    func testParseWorkRefusedReceipt() {
        XCTAssertEqual(
            SendFrameFactory.parseReceipt(
                #"{"type":"workRefused","reason":"overloaded","retryAfterMs":5000}"#),
            .workRefused(reason: "overloaded", retryAfterMs: 5000))
        // retryAfterMs 缺席 ⇒ 0（可重试语义不变）。
        XCTAssertEqual(
            SendFrameFactory.parseReceipt(#"{"type":"workRefused","reason":"x"}"#),
            .workRefused(reason: "x", retryAfterMs: 0))
    }

    func testParseErrorReceipt() {
        XCTAssertEqual(
            SendFrameFactory.parseReceipt(#"{"type":"error","message":"boom"}"#),
            .error(message: "boom"))
    }

    func testNonReceiptFramesIgnored() {
        // 渲染/流面帧族（B-2 不消费）全部忽略。
        XCTAssertNil(SendFrameFactory.parseReceipt(#"{"type":"aiChunk","text":"流式"}"#))
        XCTAssertNil(SendFrameFactory.parseReceipt(#"{"type":"sessionList","sessions":[]}"#))
        XCTAssertNil(SendFrameFactory.parseReceipt(#"{"type":"bridgeUser","sessionId":"s1","text":"x"}"#))
        XCTAssertNil(SendFrameFactory.parseReceipt("not json at all"))
    }

    func testExtraKeysAreTolerated() {
        // 加宽纪律：未知键在场不炸。
        let r = SendFrameFactory.parseReceipt(
            #"{"type":"messageDuplicate","sessionId":"s1","clientMessageId":"c","futureKey":{"a":1}}"#)
        XCTAssertEqual(r, .duplicate(clientMessageId: "c"))
    }

    // MARK: askUser 作答帧（B-4；引擎锚点 WsSessionChatHandlers.handleAskUserAnswer）

    func testAskUserAnswerFrameKeyFace() throws {
        let text = SendFrameFactory.askUserAnswer(
            sessionId: "s1", answers: ["选项 A", "自由文本"], requestId: "rid-9")
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        XCTAssertEqual(obj["type"] as? String, "askUserAnswer")
        XCTAssertEqual(obj["sessionId"] as? String, "s1")
        XCTAssertEqual(obj["requestId"] as? String, "rid-9")
        XCTAssertEqual(obj["answers"] as? [String], ["选项 A", "自由文本"])
        // 恰四键（引擎按键取值，多键无害但契约面钉死防漂移）。
        XCTAssertEqual(Set(obj.keys), ["type", "sessionId", "answers", "requestId"])
    }

    func testAskUserAnswerFrameEmptyRequestIdStillEmitted() throws {
        // 旧卡无 requestId：引擎 getOrElse("") ⇒ 空串仍要写出（键在值空）。
        let text = SendFrameFactory.askUserAnswer(sessionId: "s1", answers: ["x"], requestId: "")
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        XCTAssertEqual(obj["requestId"] as? String, "")
        XCTAssertEqual(obj["answers"] as? [String], ["x"])
    }

    func testAskUserAnswerFrameEmptyAnswersArray() throws {
        // 空数组也是合法 answers（引擎 mkString("\n") = 空 注入；客户端 UI 已闸，
        // 传输层不二次判——契约面钉「数组键恒在」）。
        let text = SendFrameFactory.askUserAnswer(sessionId: "s1", answers: [], requestId: "r")
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        XCTAssertEqual(obj["answers"] as? [String], [])
    }

    func testParseReceiptDoesNotConsumeAskUserAnswer() {
        // 作答帧是入站请求（引擎消费），不是收据族——解析器不得误吞。
        XCTAssertNil(SendFrameFactory.parseReceipt(
            SendFrameFactory.askUserAnswer(sessionId: "s1", answers: ["x"], requestId: "r")))
    }
}
