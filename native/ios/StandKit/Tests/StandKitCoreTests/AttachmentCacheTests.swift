// 附件离线缓存测试（B-3）：内容寻址键 / 磁盘往返 / LRU 逐出至预算 / 离线命中 /
// 元信息 sidecar 往返。

import XCTest
@testable import StandKitCore

final class AttachmentCacheTests: XCTestCase {

    private func tempDir(_ name: String) -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("attcache-\(name)-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    func testKeyPrefersSha256ThenCidThenPathHash() {
        XCTAssertEqual(AttachmentCache.key(sha256: "abc", cid: "c1", enginePath: "/x/a.png"), "s-abc")
        XCTAssertEqual(AttachmentCache.key(sha256: nil, cid: "c1", enginePath: "/x/a.png"), "c-c1")
        let byPath = AttachmentCache.key(sha256: nil, cid: nil, enginePath: "/x/a.png")
        XCTAssertTrue(byPath.hasPrefix("p-"))
        // 同路径回落键稳定（离线重取命中）。
        XCTAssertEqual(byPath, AttachmentCache.key(sha256: nil, cid: nil, enginePath: "/x/a.png"))
        // 不同路径不同键。
        XCTAssertNotEqual(byPath, AttachmentCache.key(sha256: nil, cid: nil, enginePath: "/x/b.png"))
    }

    func testStoreAndReadRoundtripWithMeta() throws {
        let cache = AttachmentCache(directory: tempDir("roundtrip"))
        let data = Data("图字节".utf8)
        try cache.store(data, forKey: "s-abc", kind: "image", fileName: "a.png")
        XCTAssertEqual(cache.cachedData(forKey: "s-abc"), data)
        let media = cache.cachedMedia(forKey: "s-abc")
        XCTAssertEqual(media?.data, data)
        XCTAssertEqual(media?.kind, "image")
        XCTAssertEqual(media?.fileName, "a.png")
        // 未命中 = nil（离线如实降级）。
        XCTAssertNil(cache.cachedData(forKey: "s-missing"))
    }

    func testLRUEvictionToBudget() throws {
        // 预算 300B、逐出线 90% = 270B：三块 100B → 存第三块时应逐出最旧的一块。
        let cache = AttachmentCache(directory: tempDir("lru"), byteCap: 300)
        try cache.store(Data(repeating: 1, count: 100), forKey: "s-a")
        Thread.sleep(forTimeInterval: 0.02) // atime 时钟分辨率兜底
        try cache.store(Data(repeating: 2, count: 100), forKey: "s-b")
        Thread.sleep(forTimeInterval: 0.02)
        // 触碰 s-a（命中 → LRU 时钟更新）：s-b 成最旧。
        _ = cache.cachedData(forKey: "s-a")
        Thread.sleep(forTimeInterval: 0.02)
        try cache.store(Data(repeating: 3, count: 100), forKey: "s-c")
        // s-b 被逐出（最旧未用），s-a/s-c 存活。
        XCTAssertNil(cache.cachedData(forKey: "s-b"))
        XCTAssertNotNil(cache.cachedData(forKey: "s-a"))
        XCTAssertNotNil(cache.cachedData(forKey: "s-c"))
    }

    func testZeroBudgetClearsAll() throws {
        // 预算 0 = 无留存：写入即清（evictToCap 在 store 后立即触发）。
        let cache = AttachmentCache(directory: tempDir("zero"), byteCap: 0)
        try cache.store(Data("x".utf8), forKey: "s-a")
        XCTAssertNil(cache.cachedData(forKey: "s-a"), "预算 0：不留存任何字节")
        XCTAssertEqual(cache.evictToCap(), 0, "已无内容可逐出")
    }

    func testCurrentBytesTracksCache() throws {
        let cache = AttachmentCache(directory: tempDir("bytes"))
        XCTAssertEqual(cache.currentBytes(), 0)
        try cache.store(Data(repeating: 7, count: 512), forKey: "s-a")
        XCTAssertEqual(cache.currentBytes(), 512)
    }

    func testResolverFallsBackToPathKeyOfflineHit() async {
        // 离线可读腿：回落键（p-路径哈希）在盘 → resolver 零网络命中。
        let dir = tempDir("offline")
        let cache = AttachmentCache(directory: dir)
        let path = "/engine/side/a.png"
        let key = AttachmentCache.key(sha256: nil, cid: nil, enginePath: path)
        try? cache.store(Data("缓存字节".utf8), forKey: key)
        // resolver 持 nil API？——协议要求非 nil；用会失败的桩 API 验证「不触网」：
        let failing = FailingMediaAPI()
        let resolver = MediaAttachmentResolver(api: failing, cache: cache)
        let data = await resolver.resolve(enginePath: path, sessionId: "s1")
        XCTAssertEqual(data, Data("缓存字节".utf8))
        XCTAssertEqual(failing.calls, 0, "磁盘命中不得触网")
    }

    func testResolverNilTicketReturnsNil() async {
        let cache = AttachmentCache(directory: tempDir("nohit"))
        let resolver = MediaAttachmentResolver(api: FailingMediaAPI(), cache: cache)
        let data = await resolver.resolve(enginePath: "/engine/missing.png", sessionId: "s1")
        XCTAssertNil(data)
    }
}

/// 会失败的桩 API（触网计数；验证离线腿不触网）。
private final class FailingMediaAPI: EngineAPI, @unchecked Sendable {
    var calls = 0

    func sessionList() async throws -> SessionListPage {
        calls += 1
        throw EngineAPIError.transport("offline-stub")
    }

    func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage {
        calls += 1
        throw EngineAPIError.transport("offline-stub")
    }

    func mintMediaTickets(sessionId: String, paths: [String]) async throws -> [MediaTicket] {
        calls += 1
        throw EngineAPIError.transport("offline-stub")
    }

    func fetchMediaObject(cid: String, name: String, width: Int?) async throws -> Data {
        calls += 1
        throw EngineAPIError.transport("offline-stub")
    }

    func fetchMediaByTicket(path: String, ticket: String) async throws -> Data {
        calls += 1
        throw EngineAPIError.transport("offline-stub")
    }
}
