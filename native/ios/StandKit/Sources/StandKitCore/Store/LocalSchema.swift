// 本地镜像 schema v1（路线 B-0）。加宽纪律：只加列/只加表，不改既有列语义；
// 迁移按版本号顺序执行并记录进 schema_migrations。

import Foundation

public enum LocalSchema {

    /// 当前最新版本号（新迁移 = 追加一段 DDL + 把此值 +1）。
    public static let latestVersion: Int64 = 3

    /// 按版本排列的迁移脚本（index+1 = 版本号）。
    public static let migrations: [String] = [
        // v1：sessions / messages / sync_state（B-0 镜像面）
        """
        CREATE TABLE IF NOT EXISTS sessions(
          id               TEXT PRIMARY KEY NOT NULL,
          name             TEXT NOT NULL DEFAULT '',
          created_at_ms    INTEGER NOT NULL DEFAULT 0,
          updated_at_ms    INTEGER NOT NULL DEFAULT 0,
          has_unread       INTEGER NOT NULL DEFAULT 0,
          agent_name       TEXT,
          model_ref        TEXT,
          folder_id        TEXT,
          session_kind     TEXT,
          pinned           INTEGER,
          archived         INTEGER NOT NULL DEFAULT 0,
          archived_at_ms   INTEGER,
          deleted_at_ms    INTEGER,
          safety_mode      TEXT,
          task_id          TEXT,
          task_title       TEXT,
          bot_id           TEXT,
          last_preview     TEXT,
          last_message_at_ms INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_updated_at ON sessions(updated_at_ms DESC);

        CREATE TABLE IF NOT EXISTS messages(
          session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          seq           INTEGER NOT NULL,
          type          TEXT NOT NULL,
          text          TEXT NOT NULL DEFAULT '',
          timestamp_ms  INTEGER NOT NULL DEFAULT 0,
          raw_json      TEXT NOT NULL DEFAULT '{}',
          PRIMARY KEY(session_id, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(session_id, timestamp_ms);

        CREATE TABLE IF NOT EXISTS sync_state(
          key    TEXT PRIMARY KEY NOT NULL,
          value  TEXT NOT NULL
        );
        """,
        // v2：发件箱（B-2）+ 消息表加列（client_message_id 关联 / recalled 撤回占位）。
        // 加宽纪律：只加表/只加列；旧行靠 DEFAULT 补齐。
        """
        CREATE TABLE IF NOT EXISTS outbox(
          client_message_id TEXT PRIMARY KEY NOT NULL,
          session_id        TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          content           TEXT NOT NULL,
          status            TEXT NOT NULL DEFAULT 'pending',
          created_at_ms     INTEGER NOT NULL DEFAULT 0,
          attempts          INTEGER NOT NULL DEFAULT 0,
          sent_at_ms        INTEGER,
          last_error        TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_outbox_session_status ON outbox(session_id, status, created_at_ms);

        ALTER TABLE messages ADD COLUMN client_message_id TEXT;
        ALTER TABLE messages ADD COLUMN recalled INTEGER NOT NULL DEFAULT 0;
        """,
        // v3（B-9）：会话未读计数列（web 控制台 botUnread.js 同语义——引擎 wire 对
        // bot 会话只携带 hasUnread 布尔，计数是客户端面）。加宽纪律：只加列。
        """
        ALTER TABLE sessions ADD COLUMN unread_count INTEGER NOT NULL DEFAULT 0;
        """,
    ]

    /// 幂等迁移：把库升到 latestVersion。新库直建全量；旧库补跑缺失版本。
    public static func migrate(_ store: SQLiteStore) throws {
        try store.exec("""
        CREATE TABLE IF NOT EXISTS schema_migrations(
          version INTEGER PRIMARY KEY,
          applied_at_ms INTEGER NOT NULL
        );
        """)
        let applied = try store.rows("SELECT version FROM schema_migrations")
            .compactMap { $0.int("version") }
        let appliedSet = Set(applied)
        for (idx, ddl) in migrations.enumerated() {
            let version = Int64(idx + 1)
            guard !appliedSet.contains(version) else { continue }
            try store.inTransaction {
                try store.exec(ddl)
                try store.run(
                    "INSERT INTO schema_migrations(version, applied_at_ms) VALUES(?, ?)",
                    [.int(version), .int(nowMs())])
            }
        }
    }

    /// 已应用版本（新库 = 0）。
    public static func appliedVersion(_ store: SQLiteStore) throws -> Int64 {
        try store.exec("""
        CREATE TABLE IF NOT EXISTS schema_migrations(
          version INTEGER PRIMARY KEY,
          applied_at_ms INTEGER NOT NULL
        );
        """)
        let rows = try store.rows("SELECT MAX(version) AS v FROM schema_migrations")
        return rows.first?.int("v") ?? 0
    }

    static func nowMs() -> Int64 {
        Int64(Date().timeIntervalSince1970 * 1000)
    }
}
