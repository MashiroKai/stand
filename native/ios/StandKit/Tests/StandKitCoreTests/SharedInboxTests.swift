// 分享收件箱单测（B-4 分享扩展面）：入箱/drain 往返 + 护栏（空文本/上限/坏行）。
// suite 注入（UserDefaults 自定义 domain）——零 App Group 依赖（宿主单测可跑）。

import XCTest
@testable import StandKitCore

final class SharedInboxTests: XCTestCase {

    private var suite: String!
    private var inbox: SharedInbox!

    override func setUp() {
        super.setUp()
        suite = "b4-shared-inbox-\(UUID().uuidString)"
        inbox = SharedInbox(suiteName: suite)
    }

    override func tearDown() {
        if let suite { UserDefaults().removePersistentDomain(forName: suite) }
        suite = nil
        inbox = nil
        super.tearDown()
    }

    func testAddDrainRoundTrip() {
        inbox.add(name: "memo.txt", text: "分享内容甲")
        let drained = inbox.drain()
        XCTAssertEqual(drained.count, 1)
        XCTAssertEqual(drained[0].name, "memo.txt")
        XCTAssertEqual(drained[0].text, "分享内容甲")
        XCTAssertGreaterThan(drained[0].tsMs, 0)
        // drain 一次性消费：再取 = 空。
        XCTAssertTrue(inbox.drain().isEmpty)
    }

    func testEmptyTextNotStored() {
        inbox.add(name: "x", text: "")
        XCTAssertTrue(inbox.drain().isEmpty)
    }

    func testOrderAndCap() {
        for i in 0..<25 {
            inbox.add(name: "n\(i)", text: "t\(i)")
        }
        let drained = inbox.drain()
        XCTAssertEqual(drained.count, 20, "至多保留 20 条（丢最旧）")
        XCTAssertEqual(drained.first?.text, "t5", "保序：丢的是最旧的 t0..t4")
        XCTAssertEqual(drained.last?.text, "t24")
    }

    func testCorruptStoreYieldsEmptyNotCrash() {
        UserDefaults().set("not json at all", forKey: "b4_shared_inbox")
        // 坏存储 = 空读（加宽纪律），drain 不清不炸。
        XCTAssertTrue(inbox.drain().isEmpty)
    }

    func testDecodeSkipsBadRows() {
        let raw = #"[{"name":"a","text":"ok","ts":123},{"broke":true},{"text":"  "},{"name":"c","text":"ok2","ts":456}]"#
        let entries = SharedInbox.decode(raw)
        XCTAssertEqual(entries.count, 2, "坏行与空文本行跳过")
        XCTAssertEqual(entries[0].text, "ok")
        XCTAssertEqual(entries[1].text, "ok2")
    }
}
