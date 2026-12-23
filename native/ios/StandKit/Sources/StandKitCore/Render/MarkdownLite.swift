// 轻量 Markdown 解析（B-3 渲染面）：AI 消息的 SwiftUI 渲染子集。
// web 参照面 = marked v12（breaks/gfm）+ KaTeX + hljs——原生面不追像素一致，
// 取主流结构面：标题(#~######)、段落、围栏代码(``` 带语言)、无序/有序列表(含嵌套
// 缩进)、引用(>)、分隔线(---)、行内 **粗体** / *斜体* / `行内码` / [文本](链接)。
// 数学/表格/HTML 标签不在子集（按纯文本段落渲染，如实降级——README 登记）。
//
// 纯函数零依赖；解析产物 = 块序列，UI 逐块映射 SwiftUI。行内 span 递归结构，
// AttributedString 装配在 UI 层（本文件不 import SwiftUI/UIColor）。

import Foundation

public enum MDSpan: Equatable, Sendable {
    case text(String)
    case bold([MDSpan])
    case italic([MDSpan])
    case code(String)
    case link(url: String, label: String)
}

public enum MDBlock: Equatable, Sendable {
    case heading(level: Int, spans: [MDSpan])
    case paragraph(spans: [MDSpan])
    case codeFence(lang: String?, text: String)
    case listItem(marker: String, indent: Int, spans: [MDSpan])
    case blockquote(spans: [MDSpan])
    case divider
}

public enum MarkdownLite {

    /// 块级解析（行驱动；围栏优先吞行）。
    public static func parse(_ markdown: String) -> [MDBlock] {
        var blocks: [MDBlock] = []
        var paragraphLines: [String] = []
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")

        func flushParagraph() {
            guard !paragraphLines.isEmpty else { return }
            let joined = paragraphLines.joined(separator: "\n")
            paragraphLines.removeAll()
            if !joined.trimmingCharacters(in: .whitespaces).isEmpty {
                blocks.append(.paragraph(spans: parseInline(joined)))
            }
        }

        var i = 0
        while i < lines.count {
            let raw = lines[i]
            let line = raw.trimmingCharacters(in: .whitespaces)

            // 围栏代码（``` / ~~~；吞到闭合或文末）
            if let fence = Self.fenceMarker(line) {
                flushParagraph()
                var body: [String] = []
                i += 1
                while i < lines.count, Self.fenceMarker(lines[i].trimmingCharacters(in: .whitespaces)) == nil {
                    body.append(lines[i])
                    i += 1
                }
                i += 1 // 闭合行（或缺席）
                blocks.append(.codeFence(lang: fence, text: body.joined(separator: "\n")))
                continue
            }

            // 空行 = 段落结束
            if line.isEmpty {
                flushParagraph()
                i += 1
                continue
            }

            // 分隔线（--- *** ___）
            if Self.isDivider(line) {
                flushParagraph()
                blocks.append(.divider)
                i += 1
                continue
            }

            // 标题（#~######）
            if let (level, rest) = Self.headingMarker(line) {
                flushParagraph()
                blocks.append(.heading(level: level, spans: parseInline(rest)))
                i += 1
                continue
            }

            // 引用（连续 > 行合一块）
            if line.hasPrefix(">") {
                flushParagraph()
                var quoteLines: [String] = []
                while i < lines.count {
                    let l = lines[i].trimmingCharacters(in: .whitespaces)
                    guard l.hasPrefix(">") else { break }
                    var body = l.dropFirst()
                    if body.hasPrefix(" ") { body = body.dropFirst() }
                    quoteLines.append(String(body))
                    i += 1
                }
                blocks.append(.blockquote(spans: parseInline(quoteLines.joined(separator: "\n"))))
                continue
            }

            // 列表（- * + / 1. 2) ；嵌套按前导空格 2+ 算一层；传原始行保缩进）。
            if let item = Self.listItem(raw) {
                flushParagraph()
                blocks.append(.listItem(marker: item.marker, indent: item.indent, spans: parseInline(item.rest)))
                i += 1
                continue
            }

            paragraphLines.append(raw)
            i += 1
        }
        flushParagraph()
        return blocks
    }

    // MARK: 行内 span 解析（单遍扫描 + 定界符栈；不追求全 GFM 强调语义，子集够用）

    public static func parseInline(_ text: String) -> [MDSpan] {
        var spans: [MDSpan] = []
        var plain = ""
        var idx = text.startIndex

        func flushPlain() {
            if !plain.isEmpty {
                spans.append(.text(plain))
                plain = ""
            }
        }

        while idx < text.endIndex {
            let rest = String(text[idx...])

            // 行内码 `…`（优先级最高，内部不解析强调）
            if rest.hasPrefix("`"), let close = text[idx...].dropFirst().firstIndex(of: "`") {
                flushPlain()
                let content = String(text[text.index(after: idx)..<close])
                spans.append(.code(content))
                idx = text.index(after: close)
                continue
            }
            // 图片 ![alt](url) → 链接 span（alt 为 label；原生面图片走附件面/如实降级）
            if rest.hasPrefix("!["), let close = Self.closingParen(text, from: idx) {
                if let (label, url) = Self.linkParts(text, open: idx, close: close) {
                    flushPlain()
                    spans.append(.link(url: url, label: label))
                    idx = text.index(after: close)
                    continue
                }
            }
            // 链接 [text](url)
            if rest.hasPrefix("["), let close = Self.closingParen(text, from: idx) {
                if let (label, url) = Self.linkParts(text, open: idx, close: close) {
                    flushPlain()
                    spans.append(.link(url: url, label: label))
                    idx = text.index(after: close)
                    continue
                }
            }
            // 粗体 **…** / __…__
            if rest.hasPrefix("**") || rest.hasPrefix("__") {
                let marker = String(rest.prefix(2))
                if let close = text[idx...].dropFirst(2).range(of: marker)?.lowerBound {
                    flushPlain()
                    let inner = String(text[text.index(idx, offsetBy: 2)..<close])
                    spans.append(.bold(parseInline(inner)))
                    idx = text.index(close, offsetBy: 2)
                    continue
                }
            }
            // 斜体 *…* / _…_（排除被 ** 吃掉的情况；空/空白内文不吃——"a ** b" 如实保留字面）
            if rest.hasPrefix("*") || rest.hasPrefix("_") {
                let marker = String(rest.prefix(1))
                let afterOpen = text.index(after: idx)
                if afterOpen < text.endIndex,
                   let close = text[afterOpen...].firstIndex(of: Character(marker)) {
                    let inner = String(text[afterOpen..<close])
                    if !inner.trimmingCharacters(in: .whitespaces).isEmpty {
                        flushPlain()
                        spans.append(.italic(parseInline(inner)))
                        idx = text.index(after: close)
                        continue
                    }
                }
            }

            plain.append(text[idx])
            idx = text.index(after: idx)
        }
        flushPlain()
        return spans
    }

    // MARK: 行首标记识别

    static func fenceMarker(_ line: String) -> String? {
        if line.hasPrefix("```") { return String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces) }
        if line.hasPrefix("~~~") { return String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces) }
        return nil
    }

    static func isDivider(_ line: String) -> Bool {
        guard line.count >= 3 else { return false }
        let set = Set(line)
        return set.isSubset(of: ["-", "*", "_"]) && set.count == 1
    }

    static func headingMarker(_ line: String) -> (Int, String)? {
        var level = 0
        for ch in line {
            guard ch == "#" else { break }
            level += 1
        }
        guard level >= 1, level <= 6, line.count > level,
              line[line.index(line.startIndex, offsetBy: level)] == " " else { return nil }
        let rest = String(line.dropFirst(level + 1))
        return (level, rest)
    }

    static func listItem(_ line: String) -> (marker: String, indent: Int, rest: String)? {
        let leading = line.count - line.drop(while: { $0 == " " }).count
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        for prefix in ["- ", "* ", "+ "] where trimmed.hasPrefix(prefix) {
            return (marker: "•", indent: leading / 2, rest: String(trimmed.dropFirst(2)))
        }
        // 有序：1. 2) 3．
        let digits = trimmed.prefix(while: { $0.isNumber })
        if !digits.isEmpty, digits.count <= 4, trimmed.count > digits.count + 1 {
            let after = trimmed[trimmed.index(trimmed.startIndex, offsetBy: digits.count)]
            if after == "." || after == ")" || after == "．" {
                let rest = String(trimmed.dropFirst(digits.count + 1)).trimmingCharacters(in: .whitespaces)
                return (marker: String(digits) + ".", indent: leading / 2, rest: rest)
            }
        }
        return nil
    }

    /// `[text](url)` / `![alt](url)` 的收尾 `)` 匹配（label 内允许 ] 前置转义忽略——子集）。
    static func closingParen(_ text: String, from open: String.Index) -> String.Index? {
        var depth = 0
        var idx = open
        while idx < text.endIndex {
            let ch = text[idx]
            if ch == "(" { depth += 1 }
            if ch == ")" {
                depth -= 1
                if depth == 0 { return idx }
            }
            idx = text.index(after: idx)
        }
        return nil
    }

    /// 从 open（`[` 或 `![` 起点）到 close（`)`）拆 label/url。
    static func linkParts(_ text: String, open: String.Index, close: String.Index) -> (String, String)? {
        guard let bracketStart = text[open...].firstIndex(of: "["),
              let bracketEnd = text[bracketStart...].firstIndex(of: "]"),
              bracketEnd < close else { return nil }
        let label = String(text[text.index(after: bracketStart)..<bracketEnd])
        guard text[text.index(after: bracketEnd)] == "(" else { return nil }
        let url = String(text[text.index(after: bracketEnd)..<close].dropFirst())
        guard !url.isEmpty else { return nil }
        return (label, url)
    }
}
