// 文件导入面（B-4 文件导入导出）：导入文件 → 撰写草稿文本。纯解析零 IO——
// 字节读入由 UI 层 fileImporter 完成，本模块只做内容规整与护栏。
//
// 支持面（B-4 最小诚实面）：
//   · text/plain / markdown（.txt .md）→ 文本直通（清洗 BOM / 行尾统一 / 尾部空行收敛）
//   · 长度护栏：> 256 KiB 截断并加注（发件面后续由发送通道闸兜底）
//   · 其他类型（.pdf/.docx 等二进制面）：本批不解析——如实落占位说明（缺项登记
//     SYSTEM-CAPABILITIES.md；引擎侧富文本导入等后续批）

import Foundation

public enum ImportedDraft {

    /// 导入护栏上限（256 KiB）。
    public static let maxBytes = 256 * 1024

    /// 导入结果（text = 规整后的草稿文本；truncated = 是否被护栏截断）。
    public struct Result: Equatable, Sendable {
        public let text: String
        public let truncated: Bool
    }

    /// 从字节构造导入草稿。非 UTF-8 文本按容错解码（替换损坏序列），不炸。
    public static func from(data: Data, suggestedName: String?) -> Result {
        var text = String(decoding: data.prefix(maxBytes), as: UTF8.self)
        let truncated = data.count > maxBytes
        // 清洗：BOM / CRLF→LF / 结尾空行全收敛（含单个尾 \n）。
        if text.hasPrefix("\u{feff}") { text.removeFirst() }
        text = text.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        while text.hasSuffix("\n") { text.removeLast() }
        if truncated {
            text += "\n\n[已截断：导入超过 \(maxBytes / 1024) KiB 上限，仅载入前段]"
        }
        return Result(text: text, truncated: truncated)
    }

    /// 支持的导入类型（fileImporter 的 allowedContentTypes 用；纯文本族）。
    public static func isSupported(fileName: String) -> Bool {
        let lower = fileName.lowercased()
        return lower.hasSuffix(".txt") || lower.hasSuffix(".md")
            || lower.hasSuffix(".markdown") || lower.hasSuffix(".log")
    }
}
