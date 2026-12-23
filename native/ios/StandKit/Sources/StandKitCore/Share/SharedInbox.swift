// 分享收件箱（B-4 分享扩展面）：App Group 共享存储——分享扩展（StandShareExtension）
// 写入，主 App 前台 drain 预填撰写面。存储 = App Group UserDefaults（JSON 行数组）；
// suite 注入可测（macOS 宿主单测用普通 UserDefaults）。
//
// 契约①：读写语义在 Core；扩展与 App 两侧只调本模块。条目四键（name/text/ts）：
//   name = 分享来源建议名（可空）；text = 文本内容；ts = 落箱时刻。

import Foundation

public struct SharedInboxEntry: Equatable, Sendable, Identifiable {
    public let name: String
    public let text: String
    public let tsMs: Int64
    public var id: String { "\(tsMs)#\(name)#\(text.hashValue)" }

    public init(name: String, text: String, tsMs: Int64) {
        self.name = name
        self.text = text
        self.tsMs = tsMs
    }
}

public final class SharedInbox: @unchecked Sendable {

    /// App Group suite（真机/模拟器面；扩展与 App 同组）。
    public static let appGroupSuite = "group.space.mystand.native.shared"
    static let key = "b4_shared_inbox"

    let defaults: UserDefaults
    private let lock = NSLock()

    /// suite 缺席（单测/预览）= standard。
    public init(suiteName: String? = SharedInbox.appGroupSuite) {
        self.defaults = suiteName.map { UserDefaults(suiteName: $0) ?? .standard } ?? .standard
    }

    /// 入箱（分享扩展调用；追加，保序）。
    public func add(name: String, text: String) {
        guard !text.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        var entries = Self.decode(defaults.string(forKey: Self.key))
        entries.append(SharedInboxEntry(name: name, text: text,
                                        tsMs: Int64(Date().timeIntervalSince1970 * 1000)))
        // 防涨：至多保留 20 条（新的在后，丢最旧）。
        if entries.count > 20 { entries.removeFirst(entries.count - 20) }
        defaults.set(Self.encode(entries), forKey: Self.key)
    }

    /// 取全部并清空（App 前台 drain；一次性消费）。
    public func drain() -> [SharedInboxEntry] {
        lock.lock(); defer { lock.unlock() }
        let entries = Self.decode(defaults.string(forKey: Self.key))
        if !entries.isEmpty {
            defaults.removeObject(forKey: Self.key)
        }
        return entries
    }

    // MARK: 编解码（JSON 行；坏行跳过——加宽纪律）

    static func encode(_ entries: [SharedInboxEntry]) -> String {
        let rows: [[String: Any]] = entries.map { [
            "name": $0.name,
            "text": $0.text,
            "ts": Double($0.tsMs),
        ] }
        guard JSONSerialization.isValidJSONObject(rows),
              let data = try? JSONSerialization.data(withJSONObject: rows) else { return "[]" }
        return String(data: data, encoding: .utf8) ?? "[]"
    }

    static func decode(_ raw: String?) -> [SharedInboxEntry] {
        guard let raw, let data = raw.data(using: .utf8),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
        else { return [] }
        return rows.map { row in
            SharedInboxEntry(
                name: (row["name"] as? String) ?? "",
                text: (row["text"] as? String) ?? "",
                tsMs: Int64((row["ts"] as? Double) ?? 0))
        }.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
}
