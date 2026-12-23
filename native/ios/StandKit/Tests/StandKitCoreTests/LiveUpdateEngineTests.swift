// live 更新引擎状态机测试（B-3）：流式增量累计 / 工具卡生命周期 / 收口与清态 /
// streamReset / 全局中断 / 注入行 / sessionList 落镜像。

import XCTest
@testable import StandKitCore

final class LiveUpdateEngineTests: XCTestCase {

    private func makeEngine() throws -> (LiveUpdateEngine, SessionMirror, URL) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("live-\(UUID().uuidString)", isDirectory: true)
        let store = try SQLiteStore(url: dir.appendingPathComponent("mirror.sqlite3"))
        let mirror = try SessionMirror(store: store)
        return (LiveUpdateEngine(mirror: mirror), mirror, dir)
    }

    func testTextDeltaAccumulatesAndSnapshotHasContent() throws {
        let (engine, _, _) = try makeEngine()
        engine.ingest(.textDelta(sessionId: "s1", delta: "正在", round: 1, block: 1))
        engine.ingest(.textDelta(sessionId: "s1", delta: "生成", round: 1, block: 1))
        let snap = engine.snapshot(sessionId: "s1")
        XCTAssertEqual(snap?.deltaText, "正在生成")
        XCTAssertEqual(snap?.isFinished, false)
        XCTAssertEqual(snap?.hasContent, true)
    }

    func testThinkingAndAskDeltasLandSeparately() throws {
        let (engine, _, _) = try makeEngine()
        engine.ingest(.thinkingDelta(sessionId: "s1", delta: "先查"))
        engine.ingest(.askTextDelta(sessionId: "s1", delta: "答案增量"))
        let snap = engine.snapshot(sessionId: "s1")
        XCTAssertEqual(snap?.thinking, "先查")
        XCTAssertEqual(snap?.deltaText, "答案增量")
    }

    func testToolLifecycleStartArgEnd() throws {
        let (engine, _, _) = try makeEngine()
        engine.ingest(.toolStart(sessionId: "s1", label: "Bash"))
        engine.ingest(.toolArgDelta(sessionId: "s1", toolName: "Bash", delta: "ls "))
        engine.ingest(.toolArgDelta(sessionId: "s1", toolName: "Bash", delta: "-la"))
        var snap = engine.snapshot(sessionId: "s1")
        XCTAssertEqual(snap?.toolCards.count, 1)
        XCTAssertEqual(snap?.toolCards[0].isRunning, true)
        XCTAssertEqual(snap?.toolCards[0].content, "ls -la")

        engine.ingest(.toolEnd(sessionId: "s1", label: "Bash", summary: "列目录",
                               content: "total 0", isError: false))
        snap = engine.snapshot(sessionId: "s1")
        XCTAssertEqual(snap?.toolCards[0].isRunning, false)
        XCTAssertEqual(snap?.toolCards[0].summary, "列目录")
        XCTAssertEqual(snap?.toolCards[0].content, "total 0")
        XCTAssertFalse(snap!.toolCards[0].isError)
    }

    func testToolEndWithoutStartLandsFinalCard() throws {
        // 重连丢帧：无 start 的收口直接落终卡。
        let (engine, _, _) = try makeEngine()
        engine.ingest(.toolEnd(sessionId: "s1", label: "Read", summary: "读文件",
                               content: "…", isError: true))
        let snap = engine.snapshot(sessionId: "s1")
        XCTAssertEqual(snap?.toolCards.count, 1)
        XCTAssertEqual(snap?.toolCards[0].isRunning, false)
        XCTAssertEqual(snap?.toolCards[0].isError, true)
    }

    func testDoneMarksFinishedAndClearRemoves() throws {
        let (engine, _, _) = try makeEngine()
        engine.ingest(.textDelta(sessionId: "s1", delta: "完", round: nil, block: nil))
        engine.ingest(.done(sessionId: "s1", model: "glm-5.3-flash", finalText: nil))
        XCTAssertEqual(engine.snapshot(sessionId: "s1")?.isFinished, true)
        // 收口对账后 clear：快照归 nil（UI 在飞行让位镜像权威行）。
        engine.clear(sessionId: "s1")
        XCTAssertNil(engine.snapshot(sessionId: "s1"))
    }

    func testInterruptedWithSessionMarksFinished() throws {
        let (engine, _, _) = try makeEngine()
        engine.ingest(.textDelta(sessionId: "s1", delta: "x", round: nil, block: nil))
        engine.ingest(.interrupted(sessionId: "s1"))
        XCTAssertEqual(engine.snapshot(sessionId: "s1")?.isFinished, true)
    }

    func testGlobalInterruptedFinishesAllActiveTurns() throws {
        let (engine, _, _) = try makeEngine()
        engine.ingest(.textDelta(sessionId: "s1", delta: "a", round: nil, block: nil))
        engine.ingest(.textDelta(sessionId: "s2", delta: "b", round: nil, block: nil))
        engine.ingest(.interrupted(sessionId: nil))
        XCTAssertEqual(engine.snapshot(sessionId: "s1")?.isFinished, true)
        XCTAssertEqual(engine.snapshot(sessionId: "s2")?.isFinished, true)
    }

    func testStreamResetClearsTextKeepsToolCards() throws {
        let (engine, _, _) = try makeEngine()
        engine.ingest(.textDelta(sessionId: "s1", delta: "被截断的文本", round: nil, block: nil))
        engine.ingest(.toolStart(sessionId: "s1", label: "Bash"))
        engine.ingest(.streamReset(sessionId: "s1", reason: "retry"))
        let snap = engine.snapshot(sessionId: "s1")
        XCTAssertEqual(snap?.deltaText, "")
        XCTAssertEqual(snap?.toolCards.count, 1, "工具卡跨重试保留")
    }

    func testInjectedUserRowsAccumulate() throws {
        let (engine, _, _) = try makeEngine()
        engine.ingest(.injectedUser(sessionId: "s1", text: "日程注入", source: "schedule", header: "H"))
        engine.ingest(.injectedUser(sessionId: "s1", text: "邮件注入", source: "mail", header: nil))
        let snap = engine.snapshot(sessionId: "s1")
        XCTAssertEqual(snap?.injectedRows.count, 2)
        XCTAssertEqual(snap?.injectedRows[0].text, "日程注入")
        XCTAssertEqual(snap?.injectedRows[1].source, "mail")
    }

    func testSessionListUpsertsMirrorAndSignalsEmptyChannel() throws {
        let (engine, mirror, _) = try makeEngine()
        let summary = SessionSummary(id: "s-live", name: "live 列表", createdAt: 1, updatedAt: 2,
                                     hasUnread: false, safetyMode: "confirm-edits")
        engine.ingest(.sessionList(sessions: [summary], activeId: "s-live"))
        let sessions = try mirror.sessions()
        XCTAssertEqual(sessions.map(\.id), ["s-live"])
        XCTAssertEqual(try mirror.state("active_id"), "s-live")
        // "" 通道信号（列表 reload 触发面）经 changes 流验证。
        let exp = expectation(description: "changes yields empty sid")
        Task {
            for await sid in engine.changes {
                if sid.isEmpty { exp.fulfill(); break }
            }
        }
        wait(for: [exp], timeout: 2)
    }

    func testChangesStreamYieldsSessionIdOnDelta() async throws {
        let (engine, _, _) = try makeEngine()
        let got = expectation(description: "changes yields sid")
        let task = Task {
            for await sid in engine.changes where sid == "s9" {
                got.fulfill()
                break
            }
        }
        engine.ingest(.textDelta(sessionId: "s9", delta: "x", round: nil, block: nil))
        await fulfillment(of: [got], timeout: 2)
        task.cancel()
    }
}
