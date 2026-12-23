// 会话导出与导入面单测（B-4 文件导入导出）：Markdown 渲染变体覆盖 + 导入护栏。

import XCTest
@testable import StandKitCore

final class TransferTests: XCTestCase {

    // MARK: 导出

    func testExportMarkdownHeadAndVariants() {
        let msgs = [
            MirroredMessage(sessionId: "s1", seq: 1, type: "user", text: "帮我部署",
                            timestampMs: 1_700_000_000_000,
                            rawJSON: #"{"type":"user","text":"帮我部署","attachments":[{"name":"a.png","type":"image","path":"/x/a.png"}]}"#),
            MirroredMessage(sessionId: "s1", seq: 2, type: "askUser",
                            text: "", timestampMs: 1_700_000_001_000,
                            rawJSON: #"{"type":"askUser","requestId":"r1","items":[{"question":"继续？","options":[{"label":"是"},{"label":"否"}]}]}"#),
            MirroredMessage(sessionId: "s1", seq: 3, type: "unknownX", text: "神秘行",
                            timestampMs: 1_700_000_002_000, rawJSON: #"{"type":"unknownX"}"#),
        ]
        let md = ConversationExporter.markdown(sessionTitle: "部署核对", messages: msgs)
        XCTAssertTrue(md.hasPrefix("# 部署核对"))
        XCTAssertTrue(md.contains("👤 帮我部署"), "user 行渲染")
        XCTAssertTrue(md.contains("- 附件[image] a.png"), "附件行")
        XCTAssertTrue(md.contains("🙋 提问卡片"), "askUser 卡")
        XCTAssertTrue(md.contains("- 继续？：是 / 否"), "选项面")
        XCTAssertTrue(md.contains("unknownX：神秘行"), "未知类型占位")
        XCTAssertTrue(md.contains("3 行"), "行数注")
    }

    func testExportEmptyAndFileName() {
        let md = ConversationExporter.markdown(sessionTitle: "t", messages: [])
        XCTAssertTrue(md.contains("0 行"))
        let name = ConversationExporter.fileName(sessionTitle: "a/b:c 测试")
        XCTAssertFalse(name.contains("/"))
        XCTAssertFalse(name.contains(":"))
        XCTAssertTrue(name.hasSuffix(".md"))
    }

    // MARK: 导入

    func testImportPassthroughAndCleanup() {
        let r = ImportedDraft.from(data: Data("\u{feff}第一行\r\n第二行\r\r\n".utf8),
                                   suggestedName: "note.md")
        XCTAssertFalse(r.truncated)
        XCTAssertEqual(r.text, "第一行\n第二行")
    }

    func testImportTruncationGuard() {
        let big = Data(repeating: UInt8(ascii: "x"), count: ImportedDraft.maxBytes + 10)
        let r = ImportedDraft.from(data: big, suggestedName: "big.txt")
        XCTAssertTrue(r.truncated)
        XCTAssertTrue(r.text.contains("已截断"))
        XCTAssertLessThanOrEqual(r.text.utf8.count, ImportedDraft.maxBytes + 120)
    }

    func testImportSupportedNames() {
        XCTAssertTrue(ImportedDraft.isSupported(fileName: "notes.TXT"))
        XCTAssertTrue(ImportedDraft.isSupported(fileName: "readme.md"))
        XCTAssertFalse(ImportedDraft.isSupported(fileName: "pic.png"))
        XCTAssertFalse(ImportedDraft.isSupported(fileName: "doc.pdf"))
    }

    // MARK: 后台刷新规划

    func testBackgroundRefreshScheduling() {
        let now: Int64 = 1_800_000_000_000
        // 从未跑过 = 立即可排。
        XCTAssertEqual(BackgroundRefreshPlanner.nextEarliestBeginDateMs(lastRunMs: nil, nowMs: now), now)
        XCTAssertTrue(BackgroundRefreshPlanner.shouldSubmit(lastRunMs: nil, nowMs: now))
        // 10 分钟前跑过 = 节流（不提交），最早 = last + 20min。
        let tenMinAgo = now - 10 * 60 * 1000
        XCTAssertFalse(BackgroundRefreshPlanner.shouldSubmit(lastRunMs: tenMinAgo, nowMs: now))
        XCTAssertEqual(BackgroundRefreshPlanner.nextEarliestBeginDateMs(lastRunMs: tenMinAgo, nowMs: now),
                       tenMinAgo + 20 * 60 * 1000)
        // 30 分钟前 = 可再提交。
        let thirtyMinAgo = now - 30 * 60 * 1000
        XCTAssertTrue(BackgroundRefreshPlanner.shouldSubmit(lastRunMs: thirtyMinAgo, nowMs: now))
    }

    func testBackgroundRefreshTopSessions() {
        let mk = { (id: String, updated: Int64) in
            MirroredSession(id: id, name: id, createdAtMs: 0, updatedAtMs: updated, hasUnread: false)
        }
        let sessions = [mk("old", 100), mk("new", 900), mk("mid", 500), mk("n2", 800),
                        mk("n3", 700), mk("n4", 600), mk("n5", 400)]
        XCTAssertEqual(BackgroundRefreshPlanner.topSessionIds(sessions),
                       ["new", "n2", "n3", "n4", "mid"], "按 updated_at 降序取前 5")
    }
}
