// 会话导出（B-4 文件导入导出面）：镜像行 → Markdown 纪要纯函数。零系统依赖
//（macOS 宿主单测钉）；投递面（ShareLink / 文件落盘）在 UI/App 层。

import Foundation

public enum ConversationExporter {

    /// 导出一整个会话为 Markdown 文本。头 = 会话名 + 导出时间；正文 = 逐行变体
    /// 渲染（MessageContent.parse 同一解析面；未知类型原样占位）。
    public static func markdown(sessionTitle: String, messages: [MirroredMessage], now: Date = Date()) -> String {
        var out: [String] = []
        out.append("# \(sessionTitle.isEmpty ? "会话" : sessionTitle)")
        out.append("")
        out.append("> 导出自 Stand 原生 App · \(Self.timestamp(now)) · \(messages.count) 行")
        out.append("")
        for m in messages {
            out.append(contentsOf: Self.render(m))
            out.append("")
        }
        return out.joined(separator: "\n")
    }

    /// 单行渲染（行头时间戳 + 变体正文；空行正文 = 仅行头）。
    static func render(_ m: MirroredMessage) -> [String] {
        let head = "**\(timestampLabel(m.timestampMs))**"
        var body: [String]
        switch MessageContent.parse(rawJSON: m.rawJSON, fallbackType: m.type, fallbackText: m.text) {
        case let .user(text, atts, quote, injected, source, _):
            let tag = injected ? "（注入 · \(source ?? "system")）" : ""
            var lines = ["\(head) 👤\(tag) \(text)"]
            for a in atts {
                lines.append("  - 附件[\(a.kind)] \(a.name)\(a.path.map { "（\($0)）" } ?? "")")
            }
            if let quote {
                lines.append("  > 引用 \(quote.senderRole ?? "?")：\(quote.excerpt)")
            }
            body = lines
        case let .ai(text, model, durationMs, thinking):
            var lines = ["\(head) 🤖"]
            if let thinking, !thinking.isEmpty {
                lines.append("  <details>思考：\(thinking.replacingOccurrences(of: "\n", with: " "))</details>")
            }
            lines.append(contentsOf: text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init))
            if model != nil || durationMs != nil {
                var foot = "  （"
                if let model { foot += model }
                if let d = durationMs { foot += model != nil ? " · \(d)ms" : "\(d)ms" }
                foot += "）"
                lines.append(foot)
            }
            body = lines
        case let .tool(label, summary, content, isError, _):
            let flag = isError ? " ⚠️" : ""
            body = ["\(head) 🔧 \(label)\(flag)：\(summary)",
                    "  ```",
                    content.isEmpty ? "  （无输出）" : "  " + content.replacingOccurrences(of: "\n", with: "\n  "),
                    "  ```"]
        case let .ask(question, answer, model, durationMs):
            body = ["\(head) ❓ \(question)",
                    "  ↳ \(answer)\(durationMs.map { "（\($0)ms）" } ?? "")\(model.map { " · \($0)" } ?? "")"]
        case let .askUser(_, items):
            var lines = ["\(head) 🙋 提问卡片"]
            for item in items {
                if item.options.isEmpty {
                    lines.append("  - \(item.question)（自由作答）")
                } else {
                    lines.append("  - \(item.question)：\(item.options.map(\.label).joined(separator: " / "))")
                }
            }
            body = lines
        case let .agent(agentId, text):
            body = ["\(head) 👥 子代理 \(agentId)：\(text)"]
        case let .askPermission(toolName, summary, _):
            body = ["\(head) 🔐 权限请求 \(toolName)：\(summary)"]
        case .system(let content):
            body = ["\(head) ℹ️ \(content)"]
        case let .mcpCard(toolName, status, isError, resultSummary):
            body = ["\(head) 🧩 MCP \(toolName)（\(status)\(isError ? " ⚠️" : "")）：\(resultSummary ?? "")"]
        case let .unknown(type, text):
            body = ["\(head) · \(type)：\(text)"]
        }
        return body
    }

    static func timestamp(_ date: Date) -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd HH:mm"
        return f.string(from: date)
    }

    /// 行头时间标签（Core 自带，不依赖 UI 层 MessageTime）。
    static func timestampLabel(_ ms: Int64) -> String {
        let f = DateFormatter()
        f.dateFormat = "MM-dd HH:mm"
        return f.string(from: Date(timeIntervalSince1970: TimeInterval(ms) / 1000))
    }

    /// 导出文件名（分享面板建议名）：会话名清洗 + 日期。
    public static func fileName(sessionTitle: String, now: Date = Date()) -> String {
        let cleaned = sessionTitle
            .replacingOccurrences(of: "/", with: "-")
            .replacingOccurrences(of: ":", with: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let base = cleaned.isEmpty ? "会话" : cleaned
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmm"
        return "\(base)-\(f.string(from: now)).md"
    }
}
