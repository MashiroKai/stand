// 消息渲染内容解析（B-3）：镜像 rawJSON（引擎 wire 行原文）→ 类型化 MessageContent。
// 对齐锚点：nebflow/shared/protocol.scala given Encoder[UiMessage]（变体键「缺席即不落
// 键」）——每变体的必键/条件键照 Encoder 抄；解析加宽纪律：缺键缺省、未知类型不炸。
//
// 变体面（本渲染子集）：
//   user   必键 type/text/attachments（恒写）；条件 timestamp/injected/source/header/
//          quote{refMessageId,excerpt,senderRole,senderName?,ts?}/answerOf
//   ai     必键 type/text；条件 durationMs/model/thinking/timestamp
//   tool   必键 type/label/summary/content/isError/input；条件 terminal
//   ask    必键 type/question/answer；条件 durationMs/model/timestamp
//   askUser 必键 type/items[{question,options[{label[,description]}]}]；条件 requestId
//   agent  必键 type/agentId/text；askPermission 必键 type/toolName/summary/input；
//   system 必键 type/content；mcpCard 必键 type/toolName/status/isError(+resultSummary)
//   其余/未知 → .unknown(type)（加宽纪律：渲染占位，不炸）。

import Foundation

/// user 行附件元素（引擎实形恰三键 name/type/path）。
public struct ParsedAttachment: Equatable, Sendable {
    public let name: String
    public let kind: String   // "image" | "file"
    public let path: String?

    public init(name: String, kind: String, path: String?) {
        self.name = name
        self.kind = kind
        self.path = path
    }

    public var isImage: Bool { kind == "image" }
}

/// 引用快照（user 行 quote：{refMessageId, excerpt≤80, senderRole, senderName?, ts?}）。
public struct ParsedQuote: Equatable, Sendable {
    public let refMessageId: String?
    public let excerpt: String
    public let senderRole: String?
    public let senderName: String?

    public init(refMessageId: String?, excerpt: String, senderRole: String?, senderName: String?) {
        self.refMessageId = refMessageId
        self.excerpt = excerpt
        self.senderRole = senderRole
        self.senderName = senderName
    }
}

/// askUser 卡选项（label 必有；description 可选）。
public struct ParsedAskOption: Equatable, Sendable, Identifiable {
    public let label: String
    public let detail: String?
    public var id: String { label }
}

/// askUser 卡问题项。
public struct ParsedAskItem: Equatable, Sendable, Identifiable {
    public let question: String
    public let options: [ParsedAskOption]
    public var id: String { question }
}

/// 渲染面类型化消息内容（按行判别展开）。
public enum MessageContent: Equatable, Sendable {
    case user(text: String, attachments: [ParsedAttachment], quote: ParsedQuote?,
              injected: Bool, source: String?, header: String?)
    case ai(text: String, model: String?, durationMs: Int64?, thinking: String?)
    case tool(label: String, summary: String, content: String, isError: Bool, input: String?)
    case ask(question: String, answer: String, model: String?, durationMs: Int64?)
    case askUser(requestId: String?, items: [ParsedAskItem])
    case agent(agentId: String, text: String)
    case askPermission(toolName: String, summary: String, input: String?)
    case system(content: String)
    case mcpCard(toolName: String, status: String, isError: Bool, resultSummary: String?)
    case unknown(type: String, text: String)

    /// 解析入口：rawJSON 优先（变体键全量）；坏 JSON / 空行退回镜像列兜底
    /// （type = messages.type 列、text = messages.text 列）。
    public static func parse(rawJSON: String, fallbackType: String, fallbackText: String) -> MessageContent {
        guard let data = rawJSON.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return .unknown(type: fallbackType, text: fallbackText) }
        let type = (obj["type"] as? String) ?? fallbackType
        let text = (obj["text"] as? String) ?? fallbackText
        switch type {
        case "user":
            return .user(
                text: text,
                attachments: Self.attachments(obj["attachments"]),
                quote: Self.quote(obj["quote"]),
                injected: (obj["injected"] as? Bool) ?? false,
                source: obj["source"] as? String,
                header: obj["header"] as? String)
        case "ai":
            return .ai(text: text,
                       model: obj["model"] as? String,
                       durationMs: Self.int64(obj["durationMs"]),
                       thinking: obj["thinking"] as? String)
        case "tool":
            return .tool(label: (obj["label"] as? String) ?? "tool",
                         summary: (obj["summary"] as? String) ?? "",
                         content: (obj["content"] as? String) ?? "",
                         isError: (obj["isError"] as? Bool) ?? false,
                         input: obj["input"] as? String)
        case "ask":
            return .ask(question: (obj["question"] as? String) ?? text,
                        answer: (obj["answer"] as? String) ?? "",
                        model: obj["model"] as? String,
                        durationMs: Self.int64(obj["durationMs"]))
        case "askUser":
            return .askUser(requestId: obj["requestId"] as? String,
                            items: Self.askItems(obj["items"]))
        case "agent":
            return .agent(agentId: (obj["agentId"] as? String) ?? "", text: text)
        case "askPermission":
            return .askPermission(toolName: (obj["toolName"] as? String) ?? "",
                                  summary: (obj["summary"] as? String) ?? "",
                                  input: obj["input"] as? String)
        case "system":
            return .system(content: (obj["content"] as? String) ?? text)
        case "mcpCard":
            return .mcpCard(toolName: (obj["toolName"] as? String) ?? "",
                            status: (obj["status"] as? String) ?? "",
                            isError: (obj["isError"] as? Bool) ?? false,
                            resultSummary: obj["resultSummary"] as? String)
        default:
            return .unknown(type: type, text: text)
        }
    }

    // MARK: 行集扫描（askUser 卡已答面）

    /// user 行 answerOf 扫描：requestId → 作答文本（askUser 卡已答面；显示窗内扫）。
    public static func resolvedAsks(from rows: [MirroredMessage]) -> [String: String] {
        var out: [String: String] = [:]
        for row in rows where row.type == "user" {
            guard let data = row.rawJSON.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let requestId = obj["answerOf"] as? String, !requestId.isEmpty
            else { continue }
            out[requestId] = row.text
        }
        return out
    }

    // MARK: 元素解析

    static func attachments(_ any: Any?) -> [ParsedAttachment] {
        guard let rows = any as? [[String: Any]] else { return [] }
        return rows.map { row in
            ParsedAttachment(name: (row["name"] as? String) ?? "",
                             kind: (row["type"] as? String) ?? "file",
                             path: row["path"] as? String)
        }
    }

    static func quote(_ any: Any?) -> ParsedQuote? {
        guard let q = any as? [String: Any] else { return nil }
        let excerpt = (q["excerpt"] as? String) ?? ""
        guard !excerpt.isEmpty || q["refMessageId"] != nil else { return nil }
        return ParsedQuote(refMessageId: q["refMessageId"] as? String,
                           excerpt: excerpt,
                           senderRole: q["senderRole"] as? String,
                           senderName: q["senderName"] as? String)
    }

    static func askItems(_ any: Any?) -> [ParsedAskItem] {
        guard let rows = any as? [[String: Any]] else { return [] }
        return rows.map { row in
            let options: [ParsedAskOption] = ((row["options"] as? [[String: Any]]) ?? []).map { opt in
                ParsedAskOption(label: (opt["label"] as? String) ?? "",
                                detail: opt["description"] as? String)
            }
            return ParsedAskItem(question: (row["question"] as? String) ?? "", options: options)
        }
    }

    static func int64(_ any: Any?) -> Int64? {
        switch any {
        case let n as Int64: return n
        case let n as Int: return Int64(n)
        case let d as Double: return d == d.rounded() ? Int64(d) : nil
        default: return nil
        }
    }
}
