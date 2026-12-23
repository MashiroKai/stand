// 媒体附件离线缓存（B-3）：图片等附件本地磁盘缓存 + 离线可读。
//
// 缓存键 = 内容寻址：nf-ticket 应答的 sha256（服务端自算，不信客户端）；
// sha256 缺席（大件/不可读回落腿）退化为「p- + 引擎路径的 SHA256」——同路径
// 重取命中、内容变更不换键（回落腿语义如实接受，注明于 README）。
//
// 清理策略（写清，README 同步）：
//   · 上限：默认 200 MiB 字节预算（byteCap），超出按 **LRU（最近使用时间）**
//     逐出至 ≤ 90% 预算；逐出在每次写入后触发。
//   · LRU 时钟 = 文件 atime：命中时显式 utimes 触碰（读盘本身在部分卷上不保
//     atime，显式触碰保证确定性）；写入时间不参与排序。
//   · 生命周期：随 App 缓存目录（Caches/StandKitAttachments）——系统磁盘紧张
//     可整目录回收，可再拉；不含任何会话数据（仅附件字节）。
//
// 离线可读：resolve 先查磁盘（零网络）；未命中且在线才走票签发 + 拉取
// （MediaAttachmentResolver）；拉取失败 = 如实返回 nil（UI 占位），缓存永不
// 因网络失败被清。

import Foundation
import CryptoKit

/// 缓存读出的附件（字节 + 类型面；kind = "image"|"file"）。
public struct CachedMedia: Equatable, Sendable {
    public let data: Data
    public let kind: String
    public let fileName: String?

    public init(data: Data, kind: String, fileName: String?) {
        self.data = data
        self.kind = kind
        self.fileName = fileName
    }
}

public final class AttachmentCache: @unchecked Sendable {
    public static let defaultByteCap = 200 * 1024 * 1024

    private let directory: URL
    private let byteCap: Int
    private let lock = NSRecursiveLock()

    public init(directory: URL, byteCap: Int = AttachmentCache.defaultByteCap) {
        self.directory = directory
        self.byteCap = max(0, byteCap)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    public var directoryURL: URL { directory }

    // MARK: 键

    /// 内容寻址键：sha256 优先；缺席退化为「p-+路径哈希」（回落腿，同路径命中）。
    public static func key(sha256: String?, cid: String?, enginePath: String) -> String {
        if let sha256, !sha256.isEmpty { return "s-\(sha256)" }
        if let cid, !cid.isEmpty { return "c-\(cid)" }
        let digest = SHA256.hash(data: Data(enginePath.utf8))
        return "p-" + digest.map { String(format: "%02x", $0) }.joined()
    }

    // MARK: 读（离线可读）

    /// 磁盘命中读出（零网络）；命中触碰 atime（LRU 时钟）。
    public func cachedData(forKey key: String) -> Data? {
        guard !key.isEmpty else { return nil }
        let url = Self.fileURL(directory: directory, key: key)
        lock.lock()
        defer { lock.unlock() }
        guard let data = try? Data(contentsOf: url) else { return nil }
        Self.touch(url)
        return data
    }

    // MARK: 写（写入后逐出至预算内）

    public func store(_ data: Data, forKey key: String) throws {
        guard !key.isEmpty, !data.isEmpty else { return }
        let url = Self.fileURL(directory: directory, key: key)
        lock.lock()
        defer { lock.unlock() }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
        evictToCapLocked()
    }

    /// 附带元信息写入（kind/fileName 供读面直接还原；缺省无 sidecar）。
    public func store(_ data: Data, forKey key: String, kind: String, fileName: String?) throws {
        try store(data, forKey: key)
        guard let fileName else { return }
        let meta: [String: String] = ["kind": kind, "fileName": fileName]
        if JSONSerialization.isValidJSONObject(meta),
           let d = try? JSONSerialization.data(withJSONObject: meta) {
            try? d.write(to: Self.metaURL(directory: directory, key: key), options: .atomic)
        }
    }

    /// 读出 + 元信息（sidecar 缺席时 kind 缺省 "file"）。
    public func cachedMedia(forKey key: String) -> CachedMedia? {
        guard let data = cachedData(forKey: key) else { return nil }
        var kind = "file"
        var fileName: String?
        if let d = try? Data(contentsOf: Self.metaURL(directory: directory, key: key)),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: String] {
            kind = obj["kind"] ?? kind
            fileName = obj["fileName"]
        }
        return CachedMedia(data: data, kind: kind, fileName: fileName)
    }

    // MARK: 预算与逐出

    /// 当前缓存字节数（缓存目录全部缓存文件；扫描实现，测试/诊断用）。
    public func currentBytes() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return Self.scanEntries(directory: directory).reduce(0) { $0 + $1.size }
    }

    /// 逐出至 ≤ 90% 预算（LRU：atime 升序删除）。预算 0 = 全清（测试用）。
    @discardableResult
    public func evictToCap() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return evictToCapLocked()
    }

    /// 清空（测试隔离用）。
    public func removeAll() {
        lock.lock()
        defer { lock.unlock() }
        for e in Self.scanEntries(directory: directory) {
            try? FileManager.default.removeItem(at: e.url)
        }
    }

    // MARK: 内部

    private func evictToCapLocked() -> Int {
        guard byteCap > 0 else {
            let entries = Self.scanEntries(directory: directory)
            for e in entries { try? FileManager.default.removeItem(at: e.url) }
            return entries.count
        }
        let budget = Int(Double(byteCap) * 0.9)
        var entries = Self.scanEntries(directory: directory)
        var total = entries.reduce(0) { $0 + $1.size }
        guard total > budget else { return 0 }
        entries.sort { $0.accessed < $1.accessed } // 最久未用在前
        var evicted = 0
        for e in entries where total > budget {
            try? FileManager.default.removeItem(at: e.url)
            total -= e.size
            evicted += 1
        }
        return evicted
    }

    private struct Entry {
        let url: URL
        let size: Int
        let accessed: Date
    }

    private static func scanEntries(directory: URL) -> [Entry] {
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: [
            .fileSizeKey, .contentAccessDateKey,
        ]) else { return [] }
        return items.compactMap { url in
            guard url.pathExtension != "meta" else { return nil } // sidecar 不单独计费/逐出
            let values = try? url.resourceValues(forKeys: [.fileSizeKey, .contentAccessDateKey])
            let size = values?.fileSize ?? 0
            guard size > 0 else { return nil }
            let accessed = values?.contentAccessDate ?? Date.distantPast
            return Entry(url: url, size: size, accessed: accessed)
        }
    }

    /// 显式触碰 atime（LRU 时钟；mtime 同步更新无害——逐出只看 atime）。
    private static func touch(_ url: URL) {
        try? FileManager.default.setAttributes(
            [.creationDate: Date(), .modificationDate: Date()], ofItemAtPath: url.path)
        // contentAccessDate 在部分卷不随读更新——用未来值保险排序时不被误逐出。
        try? (url as NSURL).setResourceValue(Date(), forKey: .contentAccessDateKey)
    }

    static func fileURL(directory: URL, key: String) -> URL {
        directory.appendingPathComponent(key + ".bin")
    }

    static func metaURL(directory: URL, key: String) -> URL {
        directory.appendingPathComponent(key + ".meta")
    }
}
