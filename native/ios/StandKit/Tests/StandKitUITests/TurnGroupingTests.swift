// 回合分组与过程行折叠计划测试（B-10 ①）：web turnGroup.js 规格的机器判据。
// 覆盖：分段边界（普通 user / 注入 / 插话 midTurn / 作答条件化 / 注入劈段）、
// 摘要行段序列（✻ 字句 + 型号 + 工具 N 次 + 读写 K 文件；缺席段略）、终态判据
// （writer 戳 terminal 优先 / done 徽章 durationMs 启发回落）、中性摘要行
// （无终态混合段）、E6 平铺面（无终态全可折）、tuck 标（默认折叠 / 展开恢复）、
// 工具 input 文件路径去重（含数组面）、✻ 字句池（19 条、{d} 嵌时长、seed 稳定）。

import XCTest
@testable import StandKitCore
@testable import StandKitUI

final class TurnGroupingTests: XCTestCase {

    // MARK: 夹具

    private func user(_ text: String, seq: Int64, ts: Int64 = 0,
                      injected: Bool = false, midTurn: Bool = false,
                      answerOf: String? = nil) -> MirroredMessage {
        var obj: [String: Any] = ["type": "user", "text": text]
        if injected { obj["injected"] = true; obj["source"] = "mail" }
        if midTurn { obj["midTurn"] = true }
        if let answerOf { obj["answerOf"] = answerOf }
        let raw = (try? JSONSerialization.data(withJSONObject: obj)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return MirroredMessage(sessionId: "s1", seq: seq, type: "user", text: text,
                               timestampMs: ts, rawJSON: raw)
    }

    private func ai(_ text: String, seq: Int64, ts: Int64 = 0, thinking: String? = nil,
                    model: String? = nil, durationMs: Int64? = nil, terminal: Bool? = nil) -> MirroredMessage {
        var obj: [String: Any] = ["type": "ai", "text": text]
        if let thinking { obj["thinking"] = thinking }
        if let model { obj["model"] = model }
        if let durationMs { obj["durationMs"] = durationMs }
        if let terminal { obj["terminal"] = terminal }
        let raw = (try? JSONSerialization.data(withJSONObject: obj)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return MirroredMessage(sessionId: "s1", seq: seq, type: "ai", text: text,
                               timestampMs: ts, rawJSON: raw)
    }

    private func tool(_ label: String, seq: Int64, ts: Int64 = 0, input: String? = nil,
                      terminal: Bool? = nil) -> MirroredMessage {
        var obj: [String: Any] = ["type": "tool", "label": label, "summary": "", "content": "", "isError": false]
        if let input { obj["input"] = input }
        if let terminal { obj["terminal"] = terminal }
        let raw = (try? JSONSerialization.data(withJSONObject: obj)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return MirroredMessage(sessionId: "s1", seq: seq, type: "tool", text: label,
                               timestampMs: ts, rawJSON: raw)
    }

    // MARK: 分段边界

    func testUserOpensTurnAndTerminalConfirmsHeader() {
        let rows = [
            user("帮我查下", seq: 1),
            tool("Read", seq: 2),
            ai("查好了", seq: 3, model: "test-model", durationMs: 5000),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        let header = plan.first { $0.kind == .header }
        XCTAssertNotNil(header, "有过程行且有终态 ⇒ 摘要行立")
        XCTAssertEqual(header?.header?.segments.count, 3, "✻ 字句 + 型号 + 工具段")
        XCTAssertEqual(header?.header?.segments[1], "test-model")
        XCTAssertEqual(header?.header?.segments[2], "工具 1 次")
        // 折叠集：tool tucked、ai 正文可见、摘要行可见。
        let toolEl = plan.first { $0.message?.type == "tool" }
        XCTAssertEqual(toolEl?.tucked, true)
        let aiEl = plan.first { $0.kind == .aiText }
        XCTAssertEqual(aiEl?.tucked, false, "AI 正文 = 交付物，永折叠面外")
    }

    func testInjectedRowNeverSplitsUnsettledTurn() {
        let injected = user("邮件进来了", seq: 2, injected: true)
        let rows = [
            user("开始", seq: 1),
            injected,
            tool("Bash", seq: 3),
            ai("完成", seq: 4, durationMs: 1200, terminal: true),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        let headers = plan.filter { $0.kind == .header }
        XCTAssertEqual(headers.count, 1, "注入行不劈未终态段（2026-08-25 裁定）")
        let injectedEl = plan.first { $0.message?.id == injected.id }
        XCTAssertEqual(injectedEl?.tucked, false, "注入泡保持可见")
    }

    func testInjectedRowSplitsOnlyAfterTerminal() {
        let injected = user("通知", seq: 5, injected: true)
        let rows = [
            user("一", seq: 1),
            tool("Bash", seq: 2),
            ai("答一", seq: 3, durationMs: 800, terminal: true),
            injected,
            tool("Read", seq: 6),
            ai("答二", seq: 7, durationMs: 900, terminal: true),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        let headers = plan.filter { $0.kind == .header }
        XCTAssertEqual(headers.count, 2, "终态后的注入行开新段（#403 history side）")
    }

    func testMidTurnRowIsNotBoundary() {
        let rows = [
            user("主输入", seq: 1),
            tool("Read", seq: 2),
            user("回复中插话", seq: 3, midTurn: true),
            ai("终答", seq: 4, durationMs: 2000, terminal: true),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        let headers = plan.filter { $0.kind == .header }
        XCTAssertEqual(headers.count, 1, "插话行不是轮起点（2026-11-02 批）")
        XCTAssertEqual(headers.first?.header?.segments.filter { $0 == "工具 1 次" }.count, 1,
                       "插话行前后的工具同归一轮统计")
    }

    func testInferredMidTurnFromTimestamps() {
        // 旧行无 midTurn 键：T=1500 落在终态行窗口 (E-D, E] = (500, 2000] 内，
        // 紧邻上方是过程行 ⇒ 推断为插话（turnGroup.js:773-798）。
        let rows = [
            user("主输入", seq: 1),
            tool("Bash", seq: 2, ts: 900),
            user("回复中插话", seq: 3, ts: 1500),
            ai("终答", seq: 4, ts: 2000, durationMs: 1500, terminal: true),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        XCTAssertEqual(plan.filter { $0.kind == .header }.count, 1, "时间戳蕴含推断开轮外插话")
    }

    func testAnswerRowConditionalBoundary() {
        // 作答行上方段已终态 ⇒ 作答开新轮（两段各含过程行 ⇒ 各立一枚摘要行）。
        let answer = user("选项 B", seq: 5, answerOf: "req1")
        let rows = [
            user("问", seq: 1),
            tool("Read", seq: 2),
            ai("答", seq: 3, durationMs: 600, terminal: true),
            answer,
            tool("Read", seq: 6),
            ai("续答", seq: 7, durationMs: 700, terminal: true),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        XCTAssertEqual(plan.filter { $0.kind == .header }.count, 2, "settled 后作答 = 开轮")
    }

    // MARK: 摘要行段序列 / 数字口径

    func testFileCountDedupesAcrossToolInputs() {
        let rows = [
            user("批量改", seq: 1),
            tool("Edit", seq: 2, input: #"{"file_path": "/a/b.swift"}"#),
            tool("Edit", seq: 3, input: #"{"file_path": "/a/b.swift", "path": "/c/d.md"}"#),
            tool("Pop", seq: 4, input: #"{"filePath": ["/e/f.txt", "/e/f.txt"]}"#),
            ai("改完", seq: 5, durationMs: 4000, terminal: true),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        let header = plan.first { $0.kind == .header }?.header
        XCTAssertEqual(header?.segments.last, "读写 3 文件", "去重（字符串 + 数组成员）")
        XCTAssertEqual(header?.segments.filter { $0 == "工具 3 次" }.count, 1)
    }

    func testNeutralHeaderForUnsettledMixedSegment() {
        // 无终态无徽章 + 混合行 ⇒ 中性摘要行（无 ✻ 成功句、无型号）+ 折叠
        //（2026-11-04 过程泄漏修复批）。
        let rows = [
            user("断网前的输入", seq: 1),
            tool("Read", seq: 2),
            ai("正文（无终态戳）", seq: 3),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        let header = plan.first { $0.kind == .header }?.header
        XCTAssertNotNil(header)
        XCTAssertEqual(header?.unconfirmed, true)
        XCTAssertEqual(header?.segments, ["工具 1 次"], "中性段只有过程事实")
        XCTAssertEqual(plan.first { $0.message?.type == "tool" }?.tucked, true)
    }

    func testUnsettledAllTuckableGetsNeutralHeader() {
        // web summarizeSegment 顺序：!termRow && !badge 先于 E6——无终态无徽章段
        // 即使全可折也立**中性摘要行**（summarizeUnconfirmed：默认态不漏明细）。
        let rows = [
            user("问", seq: 1),
            tool("Read", seq: 2),
            ai("", seq: 3, thinking: "只想了一下"),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        let headers = plan.filter { $0.kind == .header }
        XCTAssertEqual(headers.count, 1, "中性摘要行（无成功句）")
        XCTAssertEqual(headers.first?.header?.unconfirmed, true)
    }

    func testBadgeAllTuckableWithoutTerminalStaysFlat() {
        // E6 启发面：有 done 徽章但无 writer 终态、段内全可折（不确定的旧读）
        // ⇒ 平铺不立行（turnGroup.js:873）。
        let rows = [
            user("问", seq: 1),
            ai("", seq: 2, thinking: "只想了一下", durationMs: 500),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        XCTAssertEqual(plan.filter { $0.kind == .header }.count, 0, "E6：徽章 + 全可折 ⇒ 不立行")
    }

    func testNoTuckableRowsNoHeader() {
        let rows = [
            user("闲聊", seq: 1),
            ai("好的", seq: 2, durationMs: 300),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        XCTAssertEqual(plan.filter { $0.kind == .header }.count, 0, "零过程行 = 无摘要行（E5）")
    }

    // MARK: 折叠/展开态

    func testDefaultCollapsedAndExpandRestores() {
        let rows = [
            user("查", seq: 1),
            tool("Read", seq: 2),
            ai("好", seq: 3, durationMs: 500, terminal: true),
        ]
        let collapsed = TurnGrouping.plan(messages: rows, expandedTurns: [])
        XCTAssertEqual(collapsed.first { $0.message?.type == "tool" }?.tucked, true)
        XCTAssertNil(collapsed.first { $0.kind == .aiThinking }, "无思考 ⇒ 无思考子元素")
        let key = collapsed.first { $0.kind == .header }?.header?.turnKey ?? ""
        let expanded = TurnGrouping.plan(messages: rows, expandedTurns: [key])
        XCTAssertEqual(expanded.first { $0.message?.type == "tool" }?.tucked, false)
        XCTAssertTrue(expanded.contains { $0.kind == .aiText })
    }

    func testThinkingSplitsIntoTuckableSubrow() {
        let rows = [
            user("想", seq: 1),
            ai("答案", seq: 2, thinking: "推理过程……", durationMs: 1000, terminal: true),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        let think = plan.first { $0.kind == .aiThinking }
        XCTAssertNotNil(think, "ai 行 thinking 拆成思考子行（web thinking-row 同位）")
        XCTAssertEqual(think?.tucked, true, "思考 = 折叠集成员")
        let text = plan.first { $0.kind == .aiText }
        XCTAssertEqual(text?.tucked, false)
        XCTAssertNotEqual(think?.id, text?.id, "思考/正文子元素 id 不同")
    }

    // MARK: ✻ 字句池

    func testPhrasePoolStableSeedEmbedsDuration() {
        let p1 = TurnGrouping.pickPhrase(durationMs: 5000, seed: 3)
        let p2 = TurnGrouping.pickPhrase(durationMs: 5000, seed: 3)
        XCTAssertEqual(p1, p2, "同 seed 同字句（native 稳定化；web 逐次随机=偏差登记）")
        XCTAssertTrue(p1?.hasPrefix("✻ ") == true)
        XCTAssertTrue(p1?.contains("5s") == true, "{d} 嵌时长")
        let p19 = TurnGrouping.pickPhrase(durationMs: 5000, seed: 19)
        let p0 = TurnGrouping.pickPhrase(durationMs: 5000, seed: 0)
        XCTAssertEqual(p19, p0, "环形取模（((seed%n)+n)%n）")
        XCTAssertNil(TurnGrouping.pickPhrase(durationMs: 0, seed: 1), "无时长 ⇒ 无字句段")
        XCTAssertEqual(TurnGrouping.thinkPhrases.count, 19, "web think.0-18 池同量")
    }

    func testDurationFormatMatchesWeb() {
        XCTAssertEqual(formatDuration(5000), "5s")
        XCTAssertEqual(formatDuration(93000), "1m 33s")
        XCTAssertNil(formatDuration(0))
    }

    // MARK: B-11 ③ 计数一致断言（B-10 未定项收口）

    /// 摘要行「工具 N 次」必须等于摘要行到下一枚摘要行之间渲染的 type=tool 行数
    /// （B-10 vault 文档曾把截图误读成「0 次 vs 5 行」——实证 9/9 一致；本断言把
    /// 目视读图升级为机器判据，计数面与渲染面读同一行集的契约从此钉死）。
    func testHeaderToolCountMatchesRenderedProcessRows() {
        let rows = [
            user("断网前的输入", seq: 1),
            tool("Bash", seq: 2),
            tool("Bash", seq: 3),
            user("这里有项目申请书", seq: 4),
            tool("Bash", seq: 5),
            tool("Bash", seq: 6),
            tool("Bash", seq: 7),
            tool("Bash", seq: 8),
            tool("Bash", seq: 9),
            tool("Bash", seq: 10),
            tool("Bash", seq: 11),
            tool("Bash", seq: 12),
            ai("项目申请书拿到了", seq: 13, model: "m", durationMs: 526_000, terminal: true),
            user("下一问", seq: 14),
            tool("Read", seq: 15),
            ai("答", seq: 16, durationMs: 900, terminal: true),
        ]
        let plan = TurnGrouping.plan(messages: rows, expandedTurns: [])
        // 轮组 = 摘要行到下一枚摘要行之间的元素（行序不动契约 ⇒ 组内行即同段行）。
        var groups: [[TurnPlanElement]] = []
        for el in plan {
            if el.kind == .header || groups.isEmpty { groups.append([el]) }
            else { groups[groups.count - 1].append(el) }
        }
        var checked = 0
        for g in groups {
            guard let h = g.first, h.kind == .header, let header = h.header else { continue }
            let toolsInGroup = g.filter { $0.message?.type == "tool" }.count
            let declared = header.segments.compactMap { seg -> Int? in
                guard seg.hasPrefix("工具 "), seg.hasSuffix(" 次") else { return nil }
                return Int(seg.dropFirst("工具 ".count).dropLast(" 次".count))
            }.first ?? 0
            XCTAssertEqual(declared, toolsInGroup,
                           "摘要行「工具 \(declared) 次」≠ 同轮组内 tool 行数 \(toolsInGroup)")
            checked += 1
        }
        XCTAssertEqual(checked, 3, "三段各出一枚计数断言（2 工具 + 8 工具 + 1 工具）")
    }
}
