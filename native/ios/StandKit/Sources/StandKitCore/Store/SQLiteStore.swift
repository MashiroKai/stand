// 系统 SQLite3 的最小封装（零第三方依赖）。actor 串行化 + WAL；
// 只暴露本镜像层需要的面：exec / run（带绑定）/ rows（带绑定）/ 事务。

import Foundation
import SQLite3

/// 绑定值（查询与写入共用）。
public enum SQLiteValue: Equatable, Sendable {
    case int(Int64)
    case real(Double)
    case text(String)
    case blob(Data)
    case null
}

/// 查询结果行（列名 → 值）。
public struct SQLiteRow: Sendable {
    public private(set) var values: [String: SQLiteValue] = [:]
    public private(set) var order: [String] = []

    subscript(_ column: String) -> SQLiteValue? { values[column] }

    /// 构建期写入（rows() 组装用；读面只读）。
    public mutating func set(_ column: String, _ value: SQLiteValue) {
        values[column] = value
        order.append(column)
    }

    public func int(_ column: String) -> Int64? {
        if case .int(let v)? = values[column] { return v }
        if case .real(let v)? = values[column] { return Int64(v) }
        return nil
    }
    public func string(_ column: String) -> String? {
        if case .text(let v)? = values[column] { return v }
        return nil
    }
    public func bool(_ column: String) -> Bool? {
        int(column).map { $0 != 0 }
    }
}

/// 存储层错误。
public enum StoreError: Error, Equatable, Sendable {
    case openFailed(String)
    case execFailed(String)
    case prepareFailed(String)
    case bindFailed(Int32)
    case stepFailed(String)
}

/// SQLite 连接（NSRecursiveLock 串行化 + SQLITE_OPEN_FULLMUTEX 连接；可跨线程调用，
/// 事务经 inTransaction 原子）。不用 actor：镜像层是同步小语句面，actor 隔离会迫使
/// 全调用链异步化（B-0 无此必要）。
public final class SQLiteStore {
    private var handle: OpaquePointer?
    private let lock = NSRecursiveLock()
    public let path: String

    /// 打开（不存在则建库）并设 pragmas：WAL + 外键 + busy 超时。
    public init(url: URL) throws {
        self.path = url.path
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        var db: OpaquePointer?
        guard sqlite3_open_v2(path, &db, flags, nil) == SQLITE_OK else {
            let msg = db.map { String(cString: sqlite3_errmsg($0)) } ?? "open failed"
            if let db { sqlite3_close_v2(db) }
            throw StoreError.openFailed(msg)
        }
        handle = db
        try exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")
    }

    deinit {
        if let handle { sqlite3_close_v2(handle) }
    }

    /// 最近一次 run/exec 影响的行数（sqlite3_changes；串行锁内调用语义安全）。
    public var changesCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return Int(sqlite3_changes(handle))
    }

    /// 多语句脚本（DDL/迁移用）。
    public func exec(_ sql: String) throws {
        lock.lock()
        defer { lock.unlock() }
        var err: UnsafeMutablePointer<CChar>?
        guard sqlite3_exec(handle, sql, nil, nil, &err) == SQLITE_OK else {
            let msg = err.map { String(cString: $0) } ?? "exec failed"
            sqlite3_free(err)
            throw StoreError.execFailed(msg)
        }
    }

    /// 单语句 + 绑定（INSERT/UPDATE/DELETE）。
    public func run(_ sql: String, _ binds: [SQLiteValue] = []) throws {
        lock.lock()
        defer { lock.unlock() }
        let stmt = try prepare(sql, binds)
        defer { sqlite3_finalize(stmt) }
        let rc = sqlite3_step(stmt)
        guard rc == SQLITE_DONE || rc == SQLITE_ROW else {
            throw StoreError.stepFailed(String(cString: sqlite3_errmsg(handle)))
        }
    }

    /// 查询（SELECT）→ 行数组。
    public func rows(_ sql: String, _ binds: [SQLiteValue] = []) throws -> [SQLiteRow] {
        lock.lock()
        defer { lock.unlock() }
        let stmt = try prepare(sql, binds)
        defer { sqlite3_finalize(stmt) }
        let colCount = sqlite3_column_count(stmt)
        var names: [String] = []
        for i in 0..<colCount {
            names.append(String(cString: sqlite3_column_name(stmt, i)))
        }
        var out: [SQLiteRow] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            var row = SQLiteRow()
            for i in 0..<Int(colCount) {
                let c = Int32(i)
                let v: SQLiteValue
                switch sqlite3_column_type(stmt, c) {
                case SQLITE_INTEGER:
                    v = .int(sqlite3_column_int64(stmt, c))
                case SQLITE_FLOAT:
                    v = .real(sqlite3_column_double(stmt, c))
                case SQLITE_TEXT:
                    v = .text(String(cString: sqlite3_column_text(stmt, c)))
                case SQLITE_BLOB:
                    if let bytes = sqlite3_column_blob(stmt, c) {
                        let n = Int(sqlite3_column_bytes(stmt, c))
                        v = .blob(Data(bytes: bytes, count: n))
                    } else {
                        v = .blob(Data())
                    }
                default:
                    v = .null
                }
                row.set(names[i], v)
            }
            out.append(row)
        }
        return out
    }

    /// 事务：抛错即回滚（语句级 BEGIN/COMMIT；内部 exec/run 重入锁，递归安全）。
    public func inTransaction(_ body: () throws -> Void) throws {
        lock.lock()
        defer { lock.unlock() }
        try exec("BEGIN IMMEDIATE")
        do {
            try body()
            try exec("COMMIT")
        } catch {
            try? exec("ROLLBACK")
            throw error
        }
    }

    // MARK: 内部

    private func prepare(_ sql: String, _ binds: [SQLiteValue]) throws -> OpaquePointer {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(handle, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else {
            throw StoreError.prepareFailed(String(cString: sqlite3_errmsg(handle)))
        }
        for (idx, value) in binds.enumerated() {
            let i = Int32(idx + 1)
            let rc: Int32
            switch value {
            case .int(let v): rc = sqlite3_bind_int64(stmt, i, v)
            case .real(let v): rc = sqlite3_bind_double(stmt, i, v)
            case .text(let v): rc = sqlite3_bind_text(stmt, i, v, -1, SQLITE_TRANSIENT)
            case .blob(let data):
                rc = data.withUnsafeBytes { buf in
                    sqlite3_bind_blob(stmt, i, buf.baseAddress, Int32(buf.count), SQLITE_TRANSIENT)
                }
            case .null: rc = sqlite3_bind_null(stmt, i)
            }
            guard rc == SQLITE_OK else { throw StoreError.bindFailed(rc) }
        }
        return stmt
    }
}

private let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
