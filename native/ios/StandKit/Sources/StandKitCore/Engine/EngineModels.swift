// 引擎 API 契约 DTO —— 逐字段对齐引擎 wire 实形（A 稿 :194 契约②：协议是长期契约）。
//
// 对齐锚点（改一侧必看另一侧）：
//   - SessionSummary / SessionListPage  ← src/main/scala/nebflow/shared/SessionMeta.scala（Encoder）
//                                          + nebflow/gateway/SessionRoutes.scala `GET /api/sessions`
//                                          （应答壳 {"sessions":[…],"activeId":…}；safetyMode 由出口
//                                            overlay 恒写出；lastPreview/lastMessageAt 为 wire-only 增列）
//   - HistoryPage                        ← SessionRoutes.scala `GET /api/sessions/{id}/history`
//                                          （应答键 messages/total/sessionId/latestApplied/offset/
//                                            limit/hasMore/truncated/byteCap；只增不减）
//   - UiMessageDTO                       ← nebflow/shared/protocol.scala `given Encoder[UiMessage]`
//                                          （公共键 type/text/timestamp；其余为变体键）
// 加宽纪律：新键一律可选、本端忽略；未知键出现不得炸（测试钉住）。

import Foundation

// MARK: - GET /api/sessions

/// `GET /api/sessions` 应答壳。
public struct SessionListPage: Codable, Equatable, Sendable {
    public var sessions: [SessionSummary]
    /// 引擎当前激活会话 id（可空）。
    public var activeId: String?

    public init(sessions: [SessionSummary], activeId: String?) {
        self.sessions = sessions
        self.activeId = activeId
    }
}

/// 引擎 `SessionMeta` 出口 wire 形的镜像。必键 = 引擎 Encoder 恒写出的键；
/// 其余为「缺席即不落键」的可选键（加宽纪律：缺省安全）。
public struct SessionSummary: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let createdAt: Int64
    public let updatedAt: Int64
    public let hasUnread: Bool
    // 可选键（引擎「缺席即不落键」面）
    public let agentName: String?
    public let modelRef: String?
    public let folderId: String?
    /// 出口 overlay 恒写出（有效档位 = 应用级全局值）；老快照缺键 → 缺省。
    public let safetyMode: String?
    public let gitBranch: String?
    public let flowName: String?
    public let sessionKind: String?   // "temp" / "bot" / nil = 标准会话
    public let pinned: Bool?
    public let archived: Bool?
    public let archivedAt: Int64?
    public let deletedAt: Int64?
    public let taskId: String?
    public let taskTitle: String?
    public let botId: String?
    /// wire-only 增列（Bot/Temp 会话预览）：`SessionMeta.withLastPreviews`。
    public let lastPreview: String?
    public let lastMessageAt: Int64?

    public init(
        id: String,
        name: String,
        createdAt: Int64,
        updatedAt: Int64,
        hasUnread: Bool,
        agentName: String? = nil,
        modelRef: String? = nil,
        folderId: String? = nil,
        safetyMode: String? = nil,
        gitBranch: String? = nil,
        flowName: String? = nil,
        sessionKind: String? = nil,
        pinned: Bool? = nil,
        archived: Bool? = nil,
        archivedAt: Int64? = nil,
        deletedAt: Int64? = nil,
        taskId: String? = nil,
        taskTitle: String? = nil,
        botId: String? = nil,
        lastPreview: String? = nil,
        lastMessageAt: Int64? = nil
    ) {
        self.id = id
        self.name = name
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.hasUnread = hasUnread
        self.agentName = agentName
        self.modelRef = modelRef
        self.folderId = folderId
        self.safetyMode = safetyMode
        self.gitBranch = gitBranch
        self.flowName = flowName
        self.sessionKind = sessionKind
        self.pinned = pinned
        self.archived = archived
        self.archivedAt = archivedAt
        self.deletedAt = deletedAt
        self.taskId = taskId
        self.taskTitle = taskTitle
        self.botId = botId
        self.lastPreview = lastPreview
        self.lastMessageAt = lastMessageAt
    }

    enum CodingKeys: String, CodingKey {
        case id, name, createdAt, updatedAt, hasUnread
        case agentName, modelRef, folderId, safetyMode, gitBranch, flowName
        case sessionKind, pinned, archived, archivedAt, deletedAt
        case taskId, taskTitle, botId, lastPreview, lastMessageAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
        hasUnread = try c.decodeIfPresent(Bool.self, forKey: .hasUnread) ?? false
        agentName = try c.decodeIfPresent(String.self, forKey: .agentName)
        modelRef = try c.decodeIfPresent(String.self, forKey: .modelRef)
        folderId = try c.decodeIfPresent(String.self, forKey: .folderId)
        safetyMode = try c.decodeIfPresent(String.self, forKey: .safetyMode)
        gitBranch = try c.decodeIfPresent(String.self, forKey: .gitBranch)
        flowName = try c.decodeIfPresent(String.self, forKey: .flowName)
        sessionKind = try c.decodeIfPresent(String.self, forKey: .sessionKind)
        pinned = try c.decodeIfPresent(Bool.self, forKey: .pinned)
        archived = try c.decodeIfPresent(Bool.self, forKey: .archived)
        archivedAt = try c.decodeIfPresent(Int64.self, forKey: .archivedAt)
        deletedAt = try c.decodeIfPresent(Int64.self, forKey: .deletedAt)
        taskId = try c.decodeIfPresent(String.self, forKey: .taskId)
        taskTitle = try c.decodeIfPresent(String.self, forKey: .taskTitle)
        botId = try c.decodeIfPresent(String.self, forKey: .botId)
        lastPreview = try c.decodeIfPresent(String.self, forKey: .lastPreview)
        lastMessageAt = try c.decodeIfPresent(Int64.self, forKey: .lastMessageAt)
    }
}

// MARK: - GET /api/sessions/{id}/history

/// `GET /api/sessions/{id}/history` 应答（键集照引擎「只增不减」出口）。
public struct HistoryPage: Codable, Equatable, Sendable {
    public var messages: [UiMessageDTO]
    public var total: Int
    public var sessionId: String
    public var latestApplied: Bool
    /// 本页起始 offset（`latest=true` 时 = 引擎回填的 total-limit；truncated 时已含丢弃数）。
    public var offset: Int
    public var limit: Int
    public var hasMore: Bool
    public var truncated: Bool
    public var byteCap: Int
    /// 每条消息行的**原文 JSON**（B-3 无损捕获：attachments / tool / ask / askUser 等
    /// 变体键保真，渲染面按行展开）。非 wire 键——由 URLSessionEngineAPI 从应答原文
    /// 捕获后附上；解码器不产出（缺省 []）。rawRows 与 messages 按下标配对。
    public var rawRows: [String]

    public init(
        messages: [UiMessageDTO],
        total: Int,
        sessionId: String,
        latestApplied: Bool,
        offset: Int,
        limit: Int,
        hasMore: Bool,
        truncated: Bool,
        byteCap: Int,
        rawRows: [String] = []
    ) {
        self.messages = messages
        self.total = total
        self.sessionId = sessionId
        self.latestApplied = latestApplied
        self.offset = offset
        self.limit = limit
        self.hasMore = hasMore
        self.truncated = truncated
        self.byteCap = byteCap
        self.rawRows = rawRows
    }

    enum CodingKeys: String, CodingKey {
        case messages, total, sessionId, latestApplied, offset, limit
        case hasMore, truncated, byteCap
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messages = try c.decodeIfPresent([UiMessageDTO].self, forKey: .messages) ?? []
        total = try c.decodeIfPresent(Int.self, forKey: .total) ?? 0
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        latestApplied = try c.decodeIfPresent(Bool.self, forKey: .latestApplied) ?? false
        offset = try c.decodeIfPresent(Int.self, forKey: .offset) ?? 0
        limit = try c.decodeIfPresent(Int.self, forKey: .limit) ?? 0
        hasMore = try c.decodeIfPresent(Bool.self, forKey: .hasMore) ?? false
        truncated = try c.decodeIfPresent(Bool.self, forKey: .truncated) ?? false
        byteCap = try c.decodeIfPresent(Int.self, forKey: .byteCap) ?? 0
        rawRows = [] // 非 wire 键：由 URLSessionEngineAPI 从应答原文捕获后附上
    }
}

/// 引擎 `UiMessage` 行的公共键镜像（type 判别 + text + timestamp）。
/// `messageId` = 引擎侧幂等键回显（protocol.scala withMessageId：带 clientMessageId
/// 持久化的 user 行回写该键）——发件箱送达对账的关联键（B-2）。
/// 变体专属键（attachments/quote/tool 卡片等）由同步层以 rawJSON 无损镜像，B-3 渲染面再展开。
public struct UiMessageDTO: Codable, Equatable, Sendable {
    /// 行判别："user" / "ai" / "tool" / "ask" / …（引擎 UiMessage.typeName）。
    public var type: String
    public var text: String
    public var timestamp: Int64
    /// 幂等键回显（缺席即不落键；加宽纪律：decodeIfPresent）。
    public var messageId: String?

    public init(type: String, text: String, timestamp: Int64, messageId: String? = nil) {
        self.type = type
        self.text = text
        self.timestamp = timestamp
        self.messageId = messageId
    }

    enum CodingKeys: String, CodingKey { case type, text, timestamp, messageId }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = try c.decode(String.self, forKey: .type)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        timestamp = try c.decodeIfPresent(Int64.self, forKey: .timestamp) ?? 0
        messageId = try c.decodeIfPresent(String.self, forKey: .messageId)
    }
}

// MARK: - 应答原文行捕获（B-3 渲染面）

/// history 应答的无损行捕获：变体键（attachments/label/summary/content/isError/input/
/// question/answer/items/quote/fileChanges/…）不经中间 DTO 直达镜像 raw_json。
public enum HistoryWire {
    /// 从 history 应答原文提取每条消息行的原始 JSON（键序规范化 sortedKeys，
    /// 数组序 = 应答 messages 序）。应答缺 messages / 非 JSON ⇒ 空数组（调用方回退旧编码）。
    public static func rawMessageRows(from data: Data) -> [String] {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = obj["messages"] as? [[String: Any]] else { return [] }
        return rows.map { row in
            guard JSONSerialization.isValidJSONObject(row),
                  let d = try? JSONSerialization.data(
                    withJSONObject: row, options: [.sortedKeys, .withoutEscapingSlashes]),
                  let s = String(data: d, encoding: .utf8) else { return "{}" }
            return s
        }
    }
}
