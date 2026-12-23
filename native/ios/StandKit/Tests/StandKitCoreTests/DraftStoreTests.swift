// B-5 DraftStore 单测（M4 本地留存草稿腿）：往返/清除/超限截断/UTF-8 边界。

import Foundation
import Testing
@testable import StandKitCore

@Suite("DraftStore")
struct DraftStoreTests {
    private func makeStore() -> (DraftStore, UserDefaults) {
        let name = "draft-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        return (DraftStore(defaults: defaults), defaults)
    }

    @Test("写读往返 + 空串清除")
    func roundTrip() {
        let (store, defaults) = makeStore()
        store.save("草稿样例 A", sessionId: "s1")
        #expect(store.draft(sessionId: "s1") == "草稿样例 A")
        store.save("", sessionId: "s1")
        #expect(store.draft(sessionId: "s1") == "")
        #expect(defaults.object(forKey: DraftStore.key(sessionId: "s1")) == nil, "空串 = 键移除")
    }

    @Test("会话键隔离")
    func isolation() {
        let (store, _) = makeStore()
        store.save("A", sessionId: "s1")
        store.save("B", sessionId: "s2")
        #expect(store.draft(sessionId: "s1") == "A")
        #expect(store.draft(sessionId: "s2") == "B")
        store.clear(sessionId: "s1")
        #expect(store.draft(sessionId: "s1") == "")
        #expect(store.draft(sessionId: "s2") == "B", "清除 s1 不影响 s2")
    }

    @Test("无草稿会话读空串")
    func emptyRead() {
        let (store, _) = makeStore()
        #expect(store.draft(sessionId: "none") == "")
    }

    @Test("超 64KiB 截断 + UTF-8 边界（中文不切半个字）")
    func sizeLimit() {
        let (store, _) = makeStore()
        let cjk = String(repeating: "标", count: 40_000) // 3 字节/字 = 120KiB
        store.save(cjk, sessionId: "big")
        let restored = store.draft(sessionId: "big")
        #expect(restored.utf8.count <= DraftStore.sizeLimitBytes)
        #expect(restored.hasPrefix("标标标"), "截断起点完好")
        #expect(restored.hasSuffix("标"), "UTF-8 边界收口（尾字完整）")
        #expect(restored.count <= DraftStore.sizeLimitBytes / 3 + 1)
    }

    @Test("键形钉死（迁移面锚点）")
    func keyShape() {
        #expect(DraftStore.key(sessionId: "abc") == "standkit.draft.abc")
    }
}
