// 渲染内容解析测试（B-3）：引擎 wire 行实形 → MessageContent（渲染快照的解析锚点）。
// 每变体钉：必键面、可选键缺席、未知类型/坏 JSON 兜底。

import XCTest
@testable import StandKitCore

final class MessageContentTests: XCTestCase {

    func testUserRowWithAttachmentsAndQuote() throws {
        let raw = """
        {"type":"user","text":"看这张图","timestamp":1797996000000,
         "attachments":[{"name":"a.png","type":"image","path":"/tmp/a.png"},{"name":"b.log","type":"file","path":null}],
         "quote":{"refMessageId":"m1","excerpt":"上轮结论","senderRole":"user","senderName":"Mashiro"}}
        """
        guard case let .user(text, atts, quote, injected, source, header) =
            MessageContent.parse(rawJSON: raw, fallbackType: "user", fallbackText: "")
        else { return XCTFail("expected user") }
        XCTAssertEqual(text, "看这张图")
        XCTAssertEqual(atts.count, 2)
        XCTAssertEqual(atts[0].kind, "image")
        XCTAssertTrue(atts[0].isImage)
        XCTAssertFalse(atts[1].isImage)
        XCTAssertNil(atts[1].path)
        XCTAssertEqual(quote?.excerpt, "上轮结论")
        XCTAssertEqual(quote?.senderName, "Mashiro")
        XCTAssertFalse(injected)
        XCTAssertNil(source)
        XCTAssertNil(header)
    }

    func testInjectedUserRow() throws {
        let raw = #"{"type":"user","text":"日程注入","injected":true,"source":"schedule","header":"SCHEDULE · X"}"#
        guard case let .user(_, atts, quote, injected, source, header) =
            MessageContent.parse(rawJSON: raw, fallbackType: "user", fallbackText: "")
        else { return XCTFail("expected user") }
        XCTAssertTrue(injected)
        XCTAssertEqual(source, "schedule")
        XCTAssertEqual(header, "SCHEDULE · X")
        XCTAssertEqual(atts, [])
        XCTAssertNil(quote)
    }

    func testAiRowWithModelAndDuration() throws {
        let raw = #"{"type":"ai","text":"好的","model":"glm-5.3-flash","durationMs":5200}"#
        guard case let .ai(text, model, durationMs, thinking) =
            MessageContent.parse(rawJSON: raw, fallbackType: "ai", fallbackText: "")
        else { return XCTFail("expected ai") }
        XCTAssertEqual(text, "好的")
        XCTAssertEqual(model, "glm-5.3-flash")
        XCTAssertEqual(durationMs, 5200)
        XCTAssertNil(thinking)
    }

    func testToolRowEngineShape() throws {
        // 引擎 tool 行实形：label/summary/content/isError/input 恒写（无 toolName/status）。
        let raw = #"{"type":"tool","label":"Bash","summary":"列目录","content":"total 0","isError":false,"input":"ls"}"#
        guard case let .tool(label, summary, content, isError, input) =
            MessageContent.parse(rawJSON: raw, fallbackType: "tool", fallbackText: "")
        else { return XCTFail("expected tool") }
        XCTAssertEqual(label, "Bash")
        XCTAssertEqual(summary, "列目录")
        XCTAssertEqual(content, "total 0")
        XCTAssertFalse(isError)
        XCTAssertEqual(input, "ls")
    }

    func testAskRowQuestionAnswer() throws {
        let raw = #"{"type":"ask","question":"预算线？","answer":"24ms","durationMs":3100}"#
        guard case let .ask(question, answer, model, durationMs) =
            MessageContent.parse(rawJSON: raw, fallbackType: "ask", fallbackText: "")
        else { return XCTFail("expected ask") }
        XCTAssertEqual(question, "预算线？")
        XCTAssertEqual(answer, "24ms")
        XCTAssertNil(model)
        XCTAssertEqual(durationMs, 3100)
    }

    func testAskUserCardItems() throws {
        let raw = """
        {"type":"askUser","requestId":"ask-req-1",
         "items":[{"question":"采样时长？","options":[{"label":"8 秒","description":"默认"},{"label":"15 秒"}]}]}
        """
        guard case let .askUser(requestId, items) =
            MessageContent.parse(rawJSON: raw, fallbackType: "askUser", fallbackText: "")
        else { return XCTFail("expected askUser") }
        XCTAssertEqual(requestId, "ask-req-1")
        XCTAssertEqual(items.count, 1)
        XCTAssertEqual(items[0].question, "采样时长？")
        XCTAssertEqual(items[0].options.map(\.label), ["8 秒", "15 秒"])
        XCTAssertEqual(items[0].options[0].detail, "默认")
        XCTAssertNil(items[0].options[1].detail)
    }

    func testMinorVariants() throws {
        guard case let .agent(agentId, text) =
            MessageContent.parse(rawJSON: #"{"type":"agent","agentId":"p1","text":"完成"}"#,
                                 fallbackType: "agent", fallbackText: "")
        else { return XCTFail("expected agent") }
        XCTAssertEqual(agentId, "p1")
        XCTAssertEqual(text, "完成")

        guard case let .askPermission(toolName, summary, input) =
            MessageContent.parse(rawJSON: #"{"type":"askPermission","toolName":"Bash","summary":"要执行","input":"ls"}"#,
                                 fallbackType: "askPermission", fallbackText: "")
        else { return XCTFail("expected askPermission") }
        XCTAssertEqual(toolName, "Bash")
        XCTAssertEqual(summary, "要执行")

        guard case let .system(content) =
            MessageContent.parse(rawJSON: #"{"type":"system","content":"已镜像"}"#,
                                 fallbackType: "system", fallbackText: "")
        else { return XCTFail("expected system") }
        XCTAssertEqual(content, "已镜像")

        guard case let .mcpCard(toolName, status, isError, resultSummary) =
            MessageContent.parse(rawJSON: #"{"type":"mcpCard","toolName":"read_file","status":"done","isError":false,"resultSummary":"87 行"}"#,
                                 fallbackType: "mcpCard", fallbackText: "")
        else { return XCTFail("expected mcpCard") }
        XCTAssertEqual(toolName, "read_file")
        XCTAssertEqual(status, "done")
        XCTAssertFalse(isError)
        XCTAssertEqual(resultSummary, "87 行")
    }

    func testUnknownTypeFallsBackGracefully() {
        // 加宽纪律：未来新类型 → .unknown 占位不炸。
        guard case let .unknown(type, text) =
            MessageContent.parse(rawJSON: #"{"type":"futureKind","text":"新行"}"#,
                                 fallbackType: "futureKind", fallbackText: "新行")
        else { return XCTFail("expected unknown") }
        XCTAssertEqual(type, "futureKind")
        XCTAssertEqual(text, "新行")
    }

    func testMalformedJSONFallsBackToMirrorColumns() {
        guard case let .unknown(type, text) =
            MessageContent.parse(rawJSON: "{broken", fallbackType: "user", fallbackText: "镜像列文本")
        else { return XCTFail("expected unknown") }
        XCTAssertEqual(type, "user")
        XCTAssertEqual(text, "镜像列文本")
    }

    func testResolvedAskScanFromRows() {
        let rows = [
            MirroredMessage(sessionId: "s", seq: 0, type: "askUser", text: "", timestampMs: 1,
                            rawJSON: #"{"type":"askUser","requestId":"r1","items":[]}"#),
            MirroredMessage(sessionId: "s", seq: 1, type: "user", text: "8 秒", timestampMs: 2,
                            rawJSON: #"{"type":"user","text":"8 秒","attachments":[],"answerOf":"r1"}"#),
            MirroredMessage(sessionId: "s", seq: 2, type: "user", text: "普通行", timestampMs: 3,
                            rawJSON: #"{"type":"user","text":"普通行","attachments":[]}"#),
        ]
        XCTAssertEqual(MessageContent.resolvedAsks(from: rows), ["r1": "8 秒"])
    }
}
