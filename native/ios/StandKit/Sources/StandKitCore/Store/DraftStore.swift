// B-5 本地留存腿（真机矩阵 M4「本地留存：重载后草稿恢复」）：撰写草稿按会话
// 持久。UserDefaults 承载（suite 注入可测）；键 = standkit.draft.<sessionId>。
// 护栏：单条草稿 ≤ 64KiB（超长截断——草稿是未发送文本，不是档案）。
// 契约①：持久化读写在本类（Core），视图只经 SessionDetailModel 触达。

import Foundation

public final class DraftStore: @unchecked Sendable {
    public static let sizeLimitBytes = 64 * 1024
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public static func key(sessionId: String) -> String {
        "standkit.draft.\(sessionId)"
    }

    /// 读草稿（无草稿 = 空串）。
    public func draft(sessionId: String) -> String {
        defaults.string(forKey: Self.key(sessionId: sessionId)) ?? ""
    }

    /// 存草稿（空串 = 清除；超 64KiB 按 UTF-8 字符边界截断）。
    public func save(_ text: String, sessionId: String) {
        let key = Self.key(sessionId: sessionId)
        guard !text.isEmpty else {
            defaults.removeObject(forKey: key)
            return
        }
        var value = text
        let bytes = Array(value.utf8)
        if bytes.count > Self.sizeLimitBytes {
            // 回退到字符边界（断点字节不是续字节 0b10xxxxxx 才可切）。
            var limit = Self.sizeLimitBytes
            while limit > 0 && (bytes[limit] & 0xC0) == 0x80 { limit -= 1 }
            value = String(decoding: bytes.prefix(limit), as: UTF8.self)
        }
        defaults.set(value, forKey: key)
    }

    /// 清除草稿。
    public func clear(sessionId: String) {
        defaults.removeObject(forKey: Self.key(sessionId: sessionId))
    }
}
