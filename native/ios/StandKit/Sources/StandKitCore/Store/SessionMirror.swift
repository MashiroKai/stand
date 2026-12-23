// 会话镜像域层：引擎数据的本地 SQLite 镜像读写（离线先读的原点）。
// 写语义与引擎分页对齐：replaceMessages(offset:) 保留 offset 之前的旧行、
// 用新页覆盖 [offset, offset+n) 尾段——与引擎 history「只增不减」出口同构。

import Foundation

/// 镜像读出的会话行（UI 消费面；与 SessionSummary 字段对应）。Hashable：E2E 脚手架
/// 的 navigationDestination(item:) 需要（B-1）。
public struct MirroredSession: Equatable, Hashable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let createdAtMs: Int64
    public let updatedAtMs: Int64
    public let hasUnread: Bool
    public let agentName: String?
    public let sessionKind: String?
    public let pinned: Bool?
    public let archived: Bool
    public let safetyMode: String?
    public let lastPreview: String?
    public let lastMessageAtMs: Int64?

    public init(
        id: String,
        name: String,
        createdAtMs: Int64,
        updatedAtMs: Int64,
        hasUnread: Bool,
        agentName: String? = nil,
        sessionKind: String? = nil,
        pinned: Bool? = nil,
        archived: Bool = false,
        safetyMode: String? = nil,
        lastPreview: String? = nil,
        lastMessageAtMs: Int64? = nil
    ) {
        self.id = id
        self.name = name
        self.createdAtMs = createdAtMs
        self.updatedAtMs = updatedAtMs
        self.hasUnread = hasUnread
        self.agentName = agentName
        self.sessionKind = sessionKind
        self.pinned = pinned
        self.archived = archived
        self.safetyMode = safetyMode
        self.lastPreview = lastPreview
        self.lastMessageAtMs = lastMessageAtMs
    }
}

/// 镜像读出的消息行。
public struct MirroredMessage: Equatable, Sendable, Identifiable {
    public let sessionId: String
    public let seq: Int64
    public let type: String
    public let text: String
    public let timestampMs: Int64
    public let rawJSON: String

    public var id: String { "\(sessionId)#\(seq)" }

    public init(sessionId: String, seq: Int64, type: String, text: String, timestampMs: Int64, rawJSON: String) {
        self.sessionId = sessionId
        self.seq = seq
        self.type = type
        self.text = text
        self.timestampMs = timestampMs
        self.rawJSON = rawJSON
    }
}

/// 镜像门面（读写经 SQLiteStore 内部锁串行化；upsert 走事务保证整批原子）。
/// 无可变自有状态（全部落在锁保护的 store）⇒ @unchecked Sendable。
public final class SessionMirror: @unchecked Sendable {
    private let store: SQLiteStore

    public init(store: SQLiteStore) throws {
        self.store = store
        try LocalSchema.migrate(store)
    }

    public var underlyingStore: SQLiteStore { store }

    // MARK: 会话写

    /// upsert 会话列表（快照覆盖语义：新增/更新在场会话；不删本端不认识的行——
    /// 删除面（deletedAt/归档）走引擎 tombstone 字段，B-1 再接。整批一个事务）。
    public func upsertSessions(_ sessions: [SessionSummary]) throws {
        try store.inTransaction {
            for s in sessions {
            try store.run("""
            INSERT INTO sessions(id, name, created_at_ms, updated_at_ms, has_unread,
                                 agent_name, model_ref, folder_id, session_kind, pinned,
                                 archived, archived_at_ms, deleted_at_ms, safety_mode, task_id, task_title,
                                 bot_id, last_preview, last_message_at_ms)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              name=excluded.name,
              created_at_ms=excluded.created_at_ms,
              updated_at_ms=excluded.updated_at_ms,
              has_unread=excluded.has_unread,
              agent_name=excluded.agent_name,
              model_ref=excluded.model_ref,
              folder_id=excluded.folder_id,
              session_kind=excluded.session_kind,
              pinned=excluded.pinned,
              archived=excluded.archived,
              deleted_at_ms=excluded.deleted_at_ms,
              safety_mode=excluded.safety_mode,
              task_id=excluded.task_id,
              task_title=excluded.task_title,
              bot_id=excluded.bot_id,
              last_preview=excluded.last_preview,
              last_message_at_ms=excluded.last_message_at_ms
            """, [
                .text(s.id), .text(s.name), .int(s.createdAt), .int(s.updatedAt),
                .int(s.hasUnread ? 1 : 0),
                s.agentName.map(SQLiteValue.text) ?? .null,
                s.modelRef.map(SQLiteValue.text) ?? .null,
                s.folderId.map(SQLiteValue.text) ?? .null,
                s.sessionKind.map(SQLiteValue.text) ?? .null,
                s.pinned.map { SQLiteValue.int($0 ? 1 : 0) } ?? .null,
                .int((s.archived ?? false) ? 1 : 0),
                s.archivedAt.map(SQLiteValue.int) ?? .null,
                s.deletedAt.map(SQLiteValue.int) ?? .null,
                s.safetyMode.map(SQLiteValue.text) ?? .null,
                s.taskId.map(SQLiteValue.text) ?? .null,
                s.taskTitle.map(SQLiteValue.text) ?? .null,
                s.botId.map(SQLiteValue.text) ?? .null,
                s.lastPreview.map(SQLiteValue.text) ?? .null,
                s.lastMessageAt.map(SQLiteValue.int) ?? .null,
                ])
            }
        }
    }

    /// 消息页落镜像：清掉 [offset, ∞) 尾段后整页插入（与引擎 offset 语义对齐）。
    /// 用于 latest=true 的**尾段覆盖**（新页即最新窗口）。
    public func replaceMessages(sessionId: String, offset: Int, messages: [UiMessageDTO], rawRows: [String]) throws {
        try store.inTransaction {
            try store.run("DELETE FROM messages WHERE session_id = ? AND seq >= ?",
                          [.text(sessionId), .int(Int64(offset))])
            for (i, m) in messages.enumerated() {
                let raw = i < rawRows.count ? rawRows[i] : "{}"
                try store.run("""
                INSERT OR REPLACE INTO messages(session_id, seq, type, text, timestamp_ms, raw_json)
                VALUES(?,?,?,?,?,?)
                """, [
                    .text(sessionId),
                    .int(Int64(offset) + Int64(i)),
                    .text(m.type),
                    .text(m.text),
                    .int(m.timestamp),
                    .text(raw),
                ])
            }
        }
    }

    /// 消息页落镜像（**合并不删**）：只覆盖写入 [offset, offset+n)，不动其后的已镜像行。
    /// 用于「更早」分页（正向 limit+offset 腿）：引擎历史行落定后不变，页前滚动不能
    /// 像 replaceMessages 那样清尾段——那会把已镜像的较新行一并删掉。
    public func mergeMessages(sessionId: String, offset: Int, messages: [UiMessageDTO], rawRows: [String]) throws {
        try store.inTransaction {
            for (i, m) in messages.enumerated() {
                let raw = i < rawRows.count ? rawRows[i] : "{}"
                try store.run("""
                INSERT OR REPLACE INTO messages(session_id, seq, type, text, timestamp_ms, raw_json)
                VALUES(?,?,?,?,?,?)
                """, [
                    .text(sessionId),
                    .int(Int64(offset) + Int64(i)),
                    .text(m.type),
                    .text(m.text),
                    .int(m.timestamp),
                    .text(raw),
                ])
            }
        }
    }

    // MARK: 会话读

    /// 某会话已镜像消息的最小 seq（空会话 = nil）——「更早」分页游标的原点。
    public func minSeq(sessionId: String) throws -> Int64? {
        let rows = try store.rows(
            "SELECT MIN(seq) AS s FROM messages WHERE session_id = ?", [.text(sessionId)])
        return rows.first?.int("s")
    }

    /// 某会话已镜像消息条数。
    public func messageCount(sessionId: String) throws -> Int {
        let rows = try store.rows(
            "SELECT COUNT(*) AS n FROM messages WHERE session_id = ?", [.text(sessionId)])
        return Int(rows.first?.int("n") ?? 0)
    }

    /// 会话列表（updated_at_ms DESC，与引擎 listSessions 同序）。
    public func sessions() throws -> [MirroredSession] {
        let rows = try store.rows("""
        SELECT id, name, created_at_ms, updated_at_ms, has_unread, agent_name, session_kind,
               pinned, archived, safety_mode, last_preview, last_message_at_ms
        FROM sessions
        ORDER BY updated_at_ms DESC
        """)
        return rows.map { r in
            MirroredSession(
                id: r.string("id") ?? "",
                name: r.string("name") ?? "",
                createdAtMs: r.int("created_at_ms") ?? 0,
                updatedAtMs: r.int("updated_at_ms") ?? 0,
                hasUnread: r.bool("has_unread") ?? false,
                agentName: r.string("agent_name"),
                sessionKind: r.string("session_kind"),
                pinned: r.int("pinned").map { $0 != 0 },
                archived: (r.int("archived") ?? 0) != 0,
                safetyMode: r.string("safety_mode"),
                lastPreview: r.string("last_preview"),
                lastMessageAtMs: r.int("last_message_at_ms")
            )
        }
    }

    /// 某会话最新一段消息（seq ASC；缺省 50 条）。
    public func messages(sessionId: String, limit: Int64 = 50) throws -> [MirroredMessage] {
        let rows = try store.rows("""
        SELECT session_id, seq, type, text, timestamp_ms, raw_json
        FROM messages
        WHERE session_id = ?
        ORDER BY seq DESC
        LIMIT ?
        """, [.text(sessionId), .int(limit)])
        return rows
            .map { r in
                MirroredMessage(
                    sessionId: r.string("session_id") ?? "",
                    seq: r.int("seq") ?? 0,
                    type: r.string("type") ?? "",
                    text: r.string("text") ?? "",
                    timestampMs: r.int("timestamp_ms") ?? 0,
                    rawJSON: r.string("raw_json") ?? "{}")
            }
            .reversed() // seq ASC 返回
    }

    // MARK: sync_state

    public func setState(_ key: String, value: String) throws {
        try store.run("""
        INSERT INTO sync_state(key, value) VALUES(?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
        """, [.text(key), .text(value)])
    }

    public func state(_ key: String) throws -> String? {
        let rows = try store.rows("SELECT value FROM sync_state WHERE key = ?", [.text(key)])
        return rows.first?.string("value")
    }

    public func lastPulledAtMs() throws -> Int64 {
        Int64(try state("last_pulled_at_ms") ?? "0") ?? 0
    }
}
