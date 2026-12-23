// 引擎事件帧解析测试（B-3）：真帧 fixture（对齐锚点 AgentStreamPipelines.scala /
// InjectionChannel.scala / SessionService.scala / WebSocketRoutes.scala）——
// 钉三件事：实形可解、缺键安全、未知帧不炸（收据族不越界）。

import XCTest
@testable import StandKitCore

final class EngineEventFrameTests: XCTestCase {

    private func parse(_ json: String) -> EngineEvent? {
        EngineEventFrame.parse(json)
    }

    func testTextDeltaParsesWithRoundBlock() {
        let event = parse(#"{"type":"textDelta","sessionId":"s1","delta":"正在看构建","round":1,"block":2}"#)
        XCTAssertEqual(event, .textDelta(sessionId: "s1", delta: "正在看构建", round: 1, block: 2))
    }

    func testTextDeltaWithoutRoundBlockToleratesAbsence() {
        let event = parse(#"{"type":"textDelta","sessionId":"s1","delta":"增量"}"#)
        XCTAssertEqual(event, .textDelta(sessionId: "s1", delta: "增量", round: nil, block: nil))
    }

    func testTextDeltaDoubleRoundTolerated() {
        // 引擎 JSON number 落 Double 的宽容面（round: 1.0）。
        let event = parse(#"{"type":"textDelta","sessionId":"s1","delta":"x","round":1.0}"#)
        XCTAssertEqual(event, .textDelta(sessionId: "s1", delta: "x", round: 1, block: nil))
    }

    func testThinkingDeltaAndAskTextDelta() {
        XCTAssertEqual(parse(#"{"type":"thinkingDelta","sessionId":"s1","delta":"先查"}"#),
                       .thinkingDelta(sessionId: "s1", delta: "先查"))
        XCTAssertEqual(parse(#"{"type":"askTextDelta","sessionId":"s1","delta":"答案"}"#),
                       .askTextDelta(sessionId: "s1", delta: "答案"))
    }

    func testToolLifecycleFrames() {
        XCTAssertEqual(parse(#"{"type":"toolStart","sessionId":"s1","label":"Bash"}"#),
                       .toolStart(sessionId: "s1", label: "Bash"))
        XCTAssertEqual(parse(#"{"type":"toolArgDelta","sessionId":"s1","toolName":"Bash","delta":"ls -"}"#),
                       .toolArgDelta(sessionId: "s1", toolName: "Bash", delta: "ls -"))
        XCTAssertEqual(parse(
            #"{"type":"toolEnd","sessionId":"s1","label":"Bash","summary":"列目录","content":"total 0","isError":false}"#),
            .toolEnd(sessionId: "s1", label: "Bash", summary: "列目录", content: "total 0", isError: false))
    }

    func testDoneFrameWithOptionalKeys() {
        XCTAssertEqual(parse(#"{"type":"done","sessionId":"s1"}"#),
                       .done(sessionId: "s1", model: nil, finalText: nil))
        XCTAssertEqual(parse(
            #"{"type":"done","sessionId":"s1","model":"glm-5.3-flash","finalText":"完"}"#),
            .done(sessionId: "s1", model: "glm-5.3-flash", finalText: "完"))
    }

    func testStreamResetAndInterrupted() {
        XCTAssertEqual(parse(#"{"type":"streamReset","sessionId":"s1","reason":"retry"}"#),
                       .streamReset(sessionId: "s1", reason: "retry"))
        XCTAssertEqual(parse(#"{"type":"streamReset"}"#),
                       .streamReset(sessionId: nil, reason: nil))
        XCTAssertEqual(parse(#"{"type":"interrupted","sessionId":"s1"}"#),
                       .interrupted(sessionId: "s1"))
        XCTAssertEqual(parse(#"{"type":"interrupted"}"#),
                       .interrupted(sessionId: nil))
    }

    func testInjectedUserRowFrame() {
        let event = parse(
            #"{"type":"user","text":"日程注入","injected":true,"source":"schedule","sessionId":"s1","header":"SCHEDULE · X"}"#)
        XCTAssertEqual(event, .injectedUser(sessionId: "s1", text: "日程注入",
                                            source: "schedule", header: "SCHEDULE · X"))
    }

    func testNonInjectedUserFrameIgnored() {
        // 普通 user 帧不广播（防炸防御面）：不产出事件。
        XCTAssertNil(parse(#"{"type":"user","text":"普通行","sessionId":"s1"}"#))
    }

    func testSessionListFrameDecodesSessions() {
        let event = parse("""
        {"type":"sessionList","sessions":[
          {"id":"s1","name":"主","createdAt":1,"updatedAt":2,"hasUnread":false,"safetyMode":"confirm-edits"},
          {"id":"temp-9","name":"临","createdAt":3,"updatedAt":4,"hasUnread":true,"sessionKind":"temp","lastPreview":"跑…","lastMessageAt":5}
        ],"folders":[],"activeId":"s1","foldersWithRules":[]}
        """)
        guard case let .sessionList(sessions, activeId) = event else {
            return XCTFail("expected sessionList, got \(String(describing: event))")
        }
        XCTAssertEqual(sessions.count, 2)
        XCTAssertEqual(sessions[0].id, "s1")
        XCTAssertEqual(sessions[1].sessionKind, "temp")
        XCTAssertEqual(sessions[1].lastPreview, "跑…")
        XCTAssertEqual(activeId, "s1")
    }

    func testAttachmentsSavedFrame() {
        let event = parse(
            #"{"type":"attachmentsSaved","sessionId":"s1","attachments":[{"name":"a.png","type":"image","path":"/tmp/a.png"},{"name":"b.log","type":"file","path":null}]}"#)
        XCTAssertEqual(event, .attachmentsSaved(sessionId: "s1", attachments: [
            MessageAttachment(name: "a.png", kind: "image", path: "/tmp/a.png"),
            MessageAttachment(name: "b.log", kind: "file", path: nil),
        ]))
    }

    func testReceiptFamilyFramesDoNotLeakIntoEvents() {
        // 收据族归 SendFrameFactory（OutboxEngine 消费）——事件解析器不碰。
        XCTAssertNil(parse(#"{"type":"messageDuplicate","sessionId":"s1","clientMessageId":"c1"}"#))
        XCTAssertNil(parse(#"{"type":"messageRecalled","sessionId":"s1","success":true}"#))
        XCTAssertNil(parse(#"{"type":"workRefused","reason":"busy","retryAfterMs":500}"#))
        XCTAssertNil(parse(#"{"type":"error","message":"boom"}"#))
    }

    // MARK: askUser 卡事件帧（B-4 作答通道）

    func testAskUserCardFrame() {
        let event = parse(
            #"{"type":"askUser","sessionId":"s1","requestId":"rid-7","items":[{"question":"选哪个？","options":[{"label":"A","description":"方案甲"},{"label":"B"}]},{"question":"自由输入？","options":[]}]}"#)
        guard case let .askUserCard(sid, rid, items) = event else {
            return XCTFail("期望 askUserCard，实得 \(String(describing: event))")
        }
        XCTAssertEqual(sid, "s1")
        XCTAssertEqual(rid, "rid-7")
        XCTAssertEqual(items.count, 2)
        XCTAssertEqual(items[0].question, "选哪个？")
        XCTAssertEqual(items[0].options.map(\.label), ["A", "B"])
        XCTAssertEqual(items[0].options[0].detail, "方案甲")
        XCTAssertEqual(items[0].options[1].detail, nil)
        XCTAssertEqual(items[1].options.count, 0)
    }

    func testAskUserCardFrameMissingRequestIdIsNilNotCrash() {
        // 旧卡无 requestId（案 B 宽松落库同律）：卡仍到站（渲染只读），rid = nil。
        guard case let .askUserCard(_, rid, items) = parse(
            #"{"type":"askUser","sessionId":"s1","items":[{"question":"q","options":[]}]}"#)
        else { return XCTFail("期望 askUserCard") }
        XCTAssertNil(rid)
        XCTAssertEqual(items.count, 1)
    }

    func testAskUserCardFrameBlankRequestIdNormalizesToNil() {
        // 空白 requestId 与缺席同态（引擎侧 requestId.filter(_.nonEmpty) 对齐）。
        guard case .askUserCard(_, nil, _) = parse(
            #"{"type":"askUser","sessionId":"s1","requestId":"  ","items":[]}"#)
        else { return XCTFail("期望 askUserCard") }
    }

    func testAskUserCardFrameMissingSessionIdIgnored() {
        // 不可寻址帧（缺 sessionId）忽略，不炸。
        XCTAssertNil(parse(#"{"type":"askUser","items":[]}"#))
        XCTAssertNil(parse(#"{"type":"askUserClosed","requestId":"r"}"#))
    }

    func testAskUserClosedFrame() {
        let event = parse(
            #"{"type":"askUserClosed","sessionId":"s1","requestId":"rid-7","sourceSession":"s2","reason":"root-withdrew"}"#)
        XCTAssertEqual(event, .askUserClosed(sessionId: "s1", requestId: "rid-7", reason: "root-withdrew"))
        // 缺 requestId/reason = nil（加宽纪律）。
        XCTAssertEqual(parse(#"{"type":"askUserClosed","sessionId":"s1"}"#),
                       .askUserClosed(sessionId: "s1", requestId: nil, reason: nil))
    }

    func testUnknownFutureFrameYieldsUnknownNotCrash() {
        // 加宽纪律：未来新帧留名不炸。
        XCTAssertEqual(parse(#"{"type":"futureFrame","x":1}"#), .unknown(type: "futureFrame"))
        XCTAssertNil(parse("not-json"))
        XCTAssertNil(parse(#"{"noType":true}"#))
    }
}
