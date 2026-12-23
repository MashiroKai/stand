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
    /// 客户端面未读计数（v3 加列；引擎 wire 对 bot 会话只有 hasUnread 布尔——
    /// 计数按 web botUnread.js 同规则在客户端累计，重启后退化为基线 1 = web
    /// localStorage 为空时的同款语义）。
    public let unreadCount: Int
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
        unreadCount: Int = 0,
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
        self.unreadCount = unreadCount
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
    /// 引擎侧幂等键回读（v2 加列；历史行 `messageId` 键 → 发件箱送达对账用）。
    public let clientMessageId: String?
    /// 撤回占位（v2 加列）：true = 已撤回（渲染占位行，引擎行已删）。
    public let recalled: Bool

    public var id: String { "\(sessionId)#\(seq)" }

    public init(sessionId: String, seq: Int64, type: String, text: String, timestampMs: Int64, rawJSON: String,
                clientMessageId: String? = nil, recalled: Bool = false) {
        self.sessionId = sessionId
        self.seq = seq
        self.type = type
        self.text = text
        self.timestampMs = timestampMs
        self.rawJSON = rawJSON
        self.clientMessageId = clientMessageId
        self.recalled = recalled
    }
}

/// 发件箱行（B-2）：发送先写本地再尝试发出；status 走 pending/sending/delivered。
public struct OutboxEntry: Equatable, Sendable, Identifiable {
    public static let statusPending = "pending"
    public static let statusSending = "sending"
    public static let statusDelivered = "delivered"

    public let clientMessageId: String
    public let sessionId: String
    public let content: String
    public let status: String
    public let createdAtMs: Int64
    public let attempts: Int64
    public let sentAtMs: Int64?
    public let lastError: String?

    public var id: String { clientMessageId }

    public init(clientMessageId: String, sessionId: String, content: String, status: String,
                createdAtMs: Int64, attempts: Int64 = 0, sentAtMs: Int64? = nil, lastError: String? = nil) {
        self.clientMessageId = clientMessageId
        self.sessionId = sessionId
        self.content = content
        self.status = status
        self.createdAtMs = createdAtMs
        self.attempts = attempts
        self.sentAtMs = sentAtMs
        self.lastError = lastError
    }
}

/// 镜像门面（读写经 SQLiteStore 内部锁串行化；upsert 走事务保证整批原子）。
/// 无可变自有状态（全部落在锁保护的 store）⇒ @unchecked Sendable。
public final class SessionMirror: @unchecked Sendable {
    private let store: SQLiteStore
    /// 本运行期已本地递增过计数的会话（web botUnread.js `locallyIncrementedSessions`
    /// 同语义）：保护 done/askUser 增量不被「陈旧列表帧的 hasUnread=false」清掉。
    /// 打开会话（clearUnread）时移除。NSLock 保护（store 锁之外的独立小态）。
    private let unreadStateLock = NSLock()
    private var locallyIncremented: Set<String> = []

    public init(store: SQLiteStore) throws {
        self.store = store
        try LocalSchema.migrate(store)
    }

    public var underlyingStore: SQLiteStore { store }

    // MARK: 会话写

    /// upsert 会话列表（快照覆盖语义：新增/更新在场会话；不删本端不认识的行——
    /// 删除面（deletedAt/归档）走引擎 tombstone 字段，B-1 再接。整批一个事务）。
    ///
    /// 未读计数同步规则 = web botUnread.js `syncBotUnreadFromSessions`（B-9 逐条对齐）：
    ///   · wire hasUnread=true 且现计数 0 ⇒ 置 1（服务端布尔基线）；
    ///   · wire hasUnread=true 且现计数 >0 ⇒ 保留现计数（本地增量不被覆盖）；
    ///   · wire hasUnread=false ⇒ 清 0——除非本会话在本运行期被本地递增过
    ///     （locallyIncremented 保护，防陈旧列表帧吃掉刚发生的增量）。
    public func upsertSessions(_ sessions: [SessionSummary]) throws {
        try store.inTransaction {
            for s in sessions {
                let existing = try store.rows(
                    "SELECT unread_count FROM sessions WHERE id = ?", [.text(s.id)])
                let current = Int(existing.first?.int("unread_count") ?? 0)
                let isLocal = unreadStateLock.withLock { () -> Bool in
                    return locallyIncremented.contains(s.id)
                }
                let newCount: Int
                if s.hasUnread {
                    newCount = max(current, 1)
                } else if isLocal {
                    newCount = current
                } else {
                    newCount = 0
                }
            try store.run("""
            INSERT INTO sessions(id, name, created_at_ms, updated_at_ms, has_unread, unread_count,
                                 agent_name, model_ref, folder_id, session_kind, pinned,
                                 archived, archived_at_ms, deleted_at_ms, safety_mode, task_id, task_title,
                                 bot_id, last_preview, last_message_at_ms)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              name=excluded.name,
              created_at_ms=excluded.created_at_ms,
              updated_at_ms=excluded.updated_at_ms,
              has_unread=excluded.has_unread,
              unread_count=excluded.unread_count,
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
                .int(Int64(newCount)),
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

    // MARK: 未读计数（B-9；web botUnread.js 同语义的客户端面）

    /// 服务端未读布尔帧（sessionUnreadChanged）应用：true ⇒ max(1, 现计数)；
    /// false ⇒ 清 0（引擎侧已置已读 = 权威真值，连带解除本地递增保护）。
    public func applyServerSessionUnread(sessionId: String, unread: Bool) throws {
        if unread {
            let current = try unreadCount(sessionId: sessionId) ?? 0
            try store.run(
                "UPDATE sessions SET unread_count = ? WHERE id = ?",
                [.int(Int64(max(current, 1))), .text(sessionId)])
        } else {
            unreadStateLock.lock()
            locallyIncremented.remove(sessionId)
            unreadStateLock.unlock()
            try store.run(
                "UPDATE sessions SET unread_count = 0 WHERE id = ?", [.text(sessionId)])
        }
    }

    /// 本地递增（done 收口 / askUser 到站，非聚焦会话）：计数 += by（下限 1），
    /// 并登记本运行期递增保护。会话不在镜像 = 忽略（列表帧稍后带基线进）。
    public func bumpUnread(sessionId: String, by: Int) throws {
        guard let current = try unreadCount(sessionId: sessionId) else { return }
        unreadStateLock.lock()
        locallyIncremented.insert(sessionId)
        unreadStateLock.unlock()
        try store.run(
            "UPDATE sessions SET unread_count = ? WHERE id = ?",
            [.int(Int64(current + max(1, by))), .text(sessionId)])
    }

    /// 打开会话（web：open → count=0 + POST /read）：清计数 + hasUnread 布尔归零
    ///（布尔由引擎经 sessionUnreadChanged 回推，本端先落本地态供即时渲染）。
    public func clearUnread(sessionId: String) throws {
        unreadStateLock.lock()
        locallyIncremented.remove(sessionId)
        unreadStateLock.unlock()
        try store.run(
            "UPDATE sessions SET unread_count = 0, has_unread = 0 WHERE id = ?",
            [.text(sessionId)])
    }

    /// 某会话现计数（不在镜像 = nil）。
    public func unreadCount(sessionId: String) throws -> Int? {
        let rows = try store.rows(
            "SELECT unread_count FROM sessions WHERE id = ?", [.text(sessionId)])
        return rows.first?.int("unread_count").map(Int.init)
    }

    /// 未读计数总和（消息图标栏徽标 = web totalUnread 同口径：会话计数求和）。
    public func totalUnreadCount() throws -> Int {
        let rows = try store.rows("SELECT COALESCE(SUM(unread_count), 0) AS t FROM sessions")
        return Int(rows.first?.int("t") ?? 0)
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
                INSERT OR REPLACE INTO messages(session_id, seq, type, text, timestamp_ms, raw_json, client_message_id, recalled)
                VALUES(?,?,?,?,?,?,?,0)
                """, [
                    .text(sessionId),
                    .int(Int64(offset) + Int64(i)),
                    .text(m.type),
                    .text(m.text),
                    .int(m.timestamp),
                    .text(raw),
                    m.messageId.map(SQLiteValue.text) ?? .null,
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
                INSERT OR REPLACE INTO messages(session_id, seq, type, text, timestamp_ms, raw_json, client_message_id, recalled)
                VALUES(?,?,?,?,?,?,?,0)
                """, [
                    .text(sessionId),
                    .int(Int64(offset) + Int64(i)),
                    .text(m.type),
                    .text(m.text),
                    .int(m.timestamp),
                    .text(raw),
                    m.messageId.map(SQLiteValue.text) ?? .null,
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
        SELECT id, name, created_at_ms, updated_at_ms, has_unread, unread_count, agent_name,
               session_kind, pinned, archived, safety_mode, last_preview, last_message_at_ms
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
                unreadCount: Int(r.int("unread_count") ?? 0),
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
        SELECT session_id, seq, type, text, timestamp_ms, raw_json, client_message_id, recalled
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
                    rawJSON: r.string("raw_json") ?? "{}",
                    clientMessageId: r.string("client_message_id"),
                    recalled: (r.int("recalled") ?? 0) != 0)
            }
            .reversed() // seq ASC 返回
    }

    /// 撤回某会话最后一条 user 行的占位标（见 markLastUserMessageRecalled 上下文）。
    public struct SearchHit: Equatable, Sendable, Identifiable {
        public let sessionId: String
        public let sessionName: String
        public let seq: Int64
        public let type: String
        public let text: String
        public let timestampMs: Int64

        public var id: String { "\(sessionId)#\(seq)" }
    }

    /// 跨会话消息检索（B-10 头部「搜索」数据面）：本地镜像 LIKE 查询——web
    /// chatSearch.js 的数据面 = REST 拉全量历史客户端过滤；桌面原生同语义在镜像
    /// 收口（离线可搜、零网络）。query 空白 = 空结果；LIKE 通配符转义；ts 倒序。
    public func searchMessages(query: String, limit: Int = 50) throws -> [SearchHit] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        // LIKE 转义：\ % _ 三个字面前置反斜杠（ESCAPE '\'）。
        let escaped = trimmed
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "%", with: "\\%")
            .replacingOccurrences(of: "_", with: "\\_")
        let rows = try store.rows("""
        SELECT m.session_id AS sid, m.seq AS seq, m.type AS type, m.text AS text,
               m.timestamp_ms AS ts, s.name AS sname
        FROM messages m JOIN sessions s ON s.id = m.session_id
        WHERE m.recalled = 0 AND m.text LIKE ? ESCAPE '\\'
        ORDER BY m.timestamp_ms DESC, m.seq DESC
        LIMIT ?
        """, [.text("%\(escaped)%"), .int(Int64(limit))])
        return rows.map { r in
            SearchHit(
                sessionId: r.string("sid") ?? "",
                sessionName: r.string("sname") ?? "",
                seq: r.int("seq") ?? 0,
                type: r.string("type") ?? "",
                text: r.string("text") ?? "",
                timestampMs: r.int("ts") ?? 0)
        }
    }

    /// 撤回失效（占位语义）：把该会话最后一条 user 行标记 recalled=1。
    /// 引擎真删（recallMessage 帧 → deleteLastUserMessage）；镜像不删行、标占位，
    /// 下一次 latest 尾段覆盖会用引擎真形（该行已不在）自然收平。
    /// 返回是否命中了一行（无 user 行 = false）。
    @discardableResult
    public func markLastUserMessageRecalled(sessionId: String) throws -> Bool {
        try store.run("""
        UPDATE messages SET recalled = 1
        WHERE session_id = ? AND seq = (
          SELECT MAX(seq) FROM messages WHERE session_id = ? AND type = 'user'
        )
        """, [.text(sessionId), .text(sessionId)])
        return store.changesCount > 0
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

    // MARK: outbox（B-2 发件箱：发送先写本地再尝试发出）

    /// 入队一条待发送消息（status=pending）。clientMessageId 缺席时生成 UUID——
    /// 幂等键全程同值重发，服务端 recentMessageIds 去重 + messageDuplicate 回执兜底。
    @discardableResult
    public func enqueueOutbox(sessionId: String, content: String, clientMessageId: String? = nil,
                              nowMs: Int64? = nil) throws -> OutboxEntry {
        let cmid = clientMessageId ?? UUID().uuidString
        let ts = nowMs ?? LocalSchema.nowMs()
        try store.run("""
        INSERT INTO outbox(client_message_id, session_id, content, status, created_at_ms)
        VALUES(?,?,?,?,?)
        ON CONFLICT(client_message_id) DO NOTHING
        """, [.text(cmid), .text(sessionId), .text(content),
              .text(OutboxEntry.statusPending), .int(ts)])
        let rows = try store.rows(
            "SELECT * FROM outbox WHERE client_message_id = ?", [.text(cmid)])
        guard let r = rows.first else {
            throw StoreError.execFailed("outbox enqueue readback failed")
        }
        return Self.outboxEntry(r)
    }

    /// 发件箱行读出（status：pending/sending/delivered/failed）。
    public func outboxEntry(clientMessageId: String) throws -> OutboxEntry? {
        let rows = try store.rows(
            "SELECT * FROM outbox WHERE client_message_id = ?", [.text(clientMessageId)])
        return rows.first.map(Self.outboxEntry)
    }

    /// 某会话待处理（pending+sending）发件箱行，created_at_ms ASC（按序补发的序）。
    public func pendingOutbox(sessionId: String) throws -> [OutboxEntry] {
        let rows = try store.rows("""
        SELECT * FROM outbox
        WHERE session_id = ? AND status IN (?, ?)
        ORDER BY created_at_ms ASC, client_message_id ASC
        """, [.text(sessionId), .text(OutboxEntry.statusPending), .text(OutboxEntry.statusSending)])
        return rows.map(Self.outboxEntry)
    }

    /// 全局待处理发件箱行（重连补发扫描用），created_at_ms ASC（跨会话也按序）。
    public func allPendingOutbox() throws -> [OutboxEntry] {
        let rows = try store.rows("""
        SELECT * FROM outbox
        WHERE status IN (?, ?)
        ORDER BY created_at_ms ASC, client_message_id ASC
        """, [.text(OutboxEntry.statusPending), .text(OutboxEntry.statusSending)])
        return rows.map(Self.outboxEntry)
    }

    /// 状态迁移：pending → sending（发出尝试开始，attempts+1）。
    public func markOutboxSending(clientMessageId: String) throws {
        try store.run("""
        UPDATE outbox SET status = ?, attempts = attempts + 1, last_error = NULL
        WHERE client_message_id = ?
        """, [.text(OutboxEntry.statusSending), .text(clientMessageId)])
    }

    /// 送达：帧已被引擎受理（messageDuplicate 回执 = 先前已受理；或 flush 收口乐观送达）。
    public func markOutboxDelivered(clientMessageId: String, sentAtMs: Int64? = nil) throws {
        try store.run("""
        UPDATE outbox SET status = ?, sent_at_ms = ?
        WHERE client_message_id = ?
        """, [.text(OutboxEntry.statusDelivered), .int(sentAtMs ?? LocalSchema.nowMs()), .text(clientMessageId)])
    }

    /// 尝试失败：回 pending 留发件箱（断网/拒发都停在这里），last_error 记录原因。
    public func markOutboxFailed(clientMessageId: String, error: String) throws {
        try store.run("""
        UPDATE outbox SET status = ?, last_error = ?
        WHERE client_message_id = ?
        """, [.text(OutboxEntry.statusPending), .text(error), .text(clientMessageId)])
    }

    private static func outboxEntry(_ r: SQLiteRow) -> OutboxEntry {
        OutboxEntry(
            clientMessageId: r.string("client_message_id") ?? "",
            sessionId: r.string("session_id") ?? "",
            content: r.string("content") ?? "",
            status: r.string("status") ?? OutboxEntry.statusPending,
            createdAtMs: r.int("created_at_ms") ?? 0,
            attempts: r.int("attempts") ?? 0,
            sentAtMs: r.int("sent_at_ms"),
            lastError: r.string("last_error"))
    }
}
