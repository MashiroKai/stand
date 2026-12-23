// 长会话性能基准（B-3 预算腿·单测面）：5000+ 行镜像的写入 / 尾窗读 / 全量读
// 读数（XCTest measure 输出留档；UI 滚动帧面另由 ScrollPerfProbe 探针 + 模拟器腿
// 实测，预算线见 native/ios/PERF-BUDGET.md）。

import XCTest
@testable import StandKitCore

final class LongSessionPerfTests: XCTestCase {

    private func makeMirror() throws -> (SessionMirror, URL) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("perf-\(UUID().uuidString)", isDirectory: true)
        let store = try SQLiteStore(url: dir.appendingPathComponent("mirror.sqlite3"))
        return (try SessionMirror(store: store), dir)
    }

    /// 5000 行种子（user/ai 交替 + tool 夹杂；rawJSON 带变体键；外键面先建会话行）。
    private func seed(_ mirror: SessionMirror, sessionId: String, count: Int) throws {
        try mirror.upsertSessions([SessionSummary(id: sessionId, name: "perf", createdAt: 1,
                                                  updatedAt: 2, hasUnread: false)])
        var rows: [String] = []
        rows.reserveCapacity(count)
        let now: Int64 = 1_797_996_000_000
        for i in 0..<count {
            let ts = now - Int64(count - i)
            if i % 10 == 3 {
                rows.append(#"{"type":"tool","label":"Read","summary":"读 #\#(i)","content":"x","isError":false,"input":"read"}"#)
            } else if i % 2 == 0 {
                rows.append(#"{"type":"user","text":"第 \#(i) 条","timestamp":\#(ts),"attachments":[]}"#)
            } else {
                rows.append(#"{"type":"ai","text":"回应 \#(i)","timestamp":\#(ts),"model":"glm-5.3-flash"}"#)
            }
        }
        var offset = 0
        while offset < rows.count {
            let end = min(offset + 500, rows.count)
            let slice = Array(rows[offset..<end])
            let dtos = slice.compactMap { raw -> UiMessageDTO? in
                guard let d = raw.data(using: .utf8),
                      let dto = try? JSONDecoder().decode(UiMessageDTO.self, from: d) else { return nil }
                return dto
            }
            try mirror.mergeMessages(sessionId: sessionId, offset: offset, messages: dtos, rawRows: slice)
            offset = end
        }
    }

    /// 尾窗读（详情默认窗 200 行）——滚动主腿的每次重读。
    func testTailWindowRead5000Rows() throws {
        let (mirror, _) = try makeMirror()
        let sid = "perf-5000"
        try seed(mirror, sessionId: sid, count: 5000)
        XCTAssertEqual(try mirror.messageCount(sessionId: sid), 5000)

        let tailOptions = XCTMeasureOptions()
        tailOptions.iterationCount = 5
        measure(options: tailOptions) {
            let rows = (try? mirror.messages(sessionId: sid, limit: 200)) ?? []
            XCTAssertEqual(rows.count, 200)
        }
    }

    /// 全量读（5000 行一次拉平——「加载更早」推满后的极限面）。
    func testFullRead5000Rows() throws {
        let (mirror, _) = try makeMirror()
        let sid = "perf-5000"
        try seed(mirror, sessionId: sid, count: 5000)

        let fullOptions = XCTMeasureOptions()
        // B-4 重校准：n=3→10。B-3 读数（993 冷启/126/68）样本过少，稳态口径模糊；
        // 10 迭代分布足以支撑「冷启分离」口径（首迭代 = 首解码+镜像构建预热，
        // 稳态 = 其余迭代带）——读数表见 PERF-BUDGET.md。
        fullOptions.iterationCount = 10
        measure(options: fullOptions) {
            let rows = (try? mirror.messages(sessionId: sid, limit: 5000)) ?? []
            XCTAssertEqual(rows.count, 5000)
        }
    }

    func testTailOverwriteOn5000RowMirror() throws {
        // 尾段覆盖（latest 腿）在大镜像上的写放大面：DELETE seq >= offset + 整页插回。
        let (mirror, _) = try makeMirror()
        let sid = "perf-overwrite"
        try seed(mirror, sessionId: sid, count: 5000)
        let page: [UiMessageDTO] = (0..<50).map { i in
            UiMessageDTO(type: "ai", text: "新页 \(i)", timestamp: 1_797_996_100_000 + Int64(i))
        }
        let raws = page.map { _ in #"{"type":"ai","text":"新页","model":"glm-5.3-flash"}"# }
        let options = XCTMeasureOptions()
        options.iterationCount = 3
        measure(options: options) {
            try? mirror.replaceMessages(sessionId: sid, offset: 4950, messages: page, rawRows: raws)
        }
        XCTAssertEqual(try mirror.messageCount(sessionId: sid), 5000)
    }

    func testResolvedAskScanCostOnWindow() throws {
        // 作答扫描（每次 reload 跑）在 200 行窗上的成本面。
        let (mirror, _) = try makeMirror()
        let sid = "perf-scan"
        try seed(mirror, sessionId: sid, count: 5000)
        let window = try mirror.messages(sessionId: sid, limit: 200)
        XCTAssertEqual(window.count, 200)
        measure {
            _ = MessageContent.resolvedAsks(from: window)
        }
    }
}
