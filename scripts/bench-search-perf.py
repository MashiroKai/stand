#!/usr/bin/env python3
"""控制台消息检索 SQL 基准（只读；2026-12-17 检索提速批）。

用法（请对 memory.db 的**只读副本**运行，避免争用生产库）：
    python scripts/bench-search-perf.py --db /path/to/memory.db [--sid <session_id>]

对比项：
  1. ETag 代数：旧 `COUNT(*) messages` vs 新 `MAX(id) messages + attachments`；
  2. FTS5 全文查询（中文 bigram 短语 / ASCII 逐字符短语）计数 + 首页取回；
  3. 单字 CJK 的 LIKE 兜底；
  4. 邻句窗口：旧整会话 `ROW_NUMBER() OVER (PARTITION BY …)` vs 新键集范围查
     （`idx_messages_session(session_id, ts, id)`）。
脚本以 SQLite `mode=ro` 打开，零写入。
"""

import argparse
import os
import sqlite3
import statistics
import time


CJK_RANGES = ((0x4E00, 0x9FFF), (0x3400, 0x4DBF), (0x3040, 0x30FF), (0xAC00, 0xD7AF), (0xF900, 0xFAFF))


def is_cjk(ch: str) -> bool:
    o = ord(ch)
    return any(lo <= o <= hi for lo, hi in CJK_RANGES)


def is_ascii_alnum(ch: str) -> bool:
    return ("0" <= ch <= "9") or ("a" <= ch <= "z") or ("A" <= ch <= "Z")


def fts_expr(query: str) -> str:
    """RecallEngine.ftsQuery 的 andExpr 复刻（够基准样本用）。"""
    parts = []
    run = []
    buf = []

    def flush_ascii():
        if buf:
            tok = "".join(c for c in buf if is_ascii_alnum(c))
            if tok:
                parts.append('"' + " ".join(tok) + '"')
            buf.clear()

    def flush_cjk():
        if run:
            p = "".join(run)
            if len(p) >= 2:
                toks = [p[i : i + 2] for i in range(len(p) - 1)]
                parts.append('"' + " ".join(toks) + '"')
            run.clear()

    for ch in query:
        if ch.isspace():
            flush_ascii()
            flush_cjk()
        elif is_cjk(ch):
            flush_ascii()
            run.append(ch)
        else:
            flush_cjk()
            buf.append(ch)
    flush_ascii()
    flush_cjk()
    return " ".join(parts)


def bench(conn, sql, params=(), repeat=5):
    cur = conn.execute(sql, params)
    rows = cur.fetchall()
    cur.close()
    samples = []
    for _ in range(repeat):
        t0 = time.perf_counter()
        cur = conn.execute(sql, params)
        cur.fetchall()
        cur.close()
        samples.append((time.perf_counter() - t0) * 1000.0)
    return statistics.median(samples), len(rows)


def main():
    ap = argparse.ArgumentParser(description="Read-only SQLite search benchmark for memory.db")
    ap.add_argument("--db", required=True, help="path to a copy of memory.db")
    ap.add_argument("--sid", default=None, help="session id for neighbor benchmark (defaults to largest session)")
    ap.add_argument("--repeat", type=int, default=5)
    args = ap.parse_args()

    if not os.path.isfile(args.db):
        raise SystemExit(f"db not found: {args.db}")
    size_mb = os.path.getsize(args.db) / (1024 * 1024)
    conn = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    conn.execute("PRAGMA busy_timeout=5000")

    def scalar(sql, params=()):
        cur = conn.execute(sql, params)
        row = cur.fetchone()
        cur.close()
        return row[0] if row else None

    msgs = scalar("SELECT COUNT(*) FROM messages")
    sessions = scalar("SELECT COUNT(*) FROM sessions")
    atts = scalar("SELECT COUNT(*) FROM attachments")
    chars = scalar("SELECT COALESCE(SUM(LENGTH(text)),0) FROM messages")
    print(f"# memory.db {size_mb:.1f} MB | sessions={sessions} messages={msgs} attachments={atts} chars={chars}")
    has_ingest = bool(scalar("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='session_ingest'"))
    print(f"# session_ingest table present: {has_ingest}")

    results = []

    def run(name, shape, sql, params=()):
        avg_ms, rows = bench(conn, sql, params, args.repeat)
        results.append((name, shape, avg_ms, rows))

    # 1) ETag generation
    run("db_generation", "old COUNT(*) messages", "SELECT COUNT(*) FROM messages")
    run(
        "db_generation",
        "new MAX(id) messages+attachments",
        "SELECT (SELECT COALESCE(MAX(id),0) FROM messages) m, (SELECT COALESCE(MAX(id),0) FROM attachments) a",
    )

    # 2) FTS queries
    kinds_sql = "('main-current','main-compacted','main-legacy','override','chat-bridge','bot','temp','canvas-ask')"
    for term in ("测试", "召回", "消息检索", "planning", "上下文压缩"):
        expr = fts_expr(term)
        if not expr:
            continue
        cnt_sql = (
            "SELECT COUNT(*) FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid "
            f"JOIN sessions s ON s.session_id=m.session_id WHERE s.kind IN {kinds_sql} AND messages_fts MATCH ?"
        )
        fetch_sql = (
            "SELECT m.id, m.session_id, m.ts, m.role, m.text FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid "
            f"JOIN sessions s ON s.session_id=m.session_id WHERE s.kind IN {kinds_sql} AND messages_fts MATCH ? "
            "ORDER BY m.ts DESC, m.id DESC LIMIT 50"
        )
        run(f"fts '{term}'", f"count [{expr}]", cnt_sql, (expr,))
        run(f"fts '{term}'", "fetch 50 rows", fetch_sql, (expr,))

    # 3) single-CJK LIKE fallback
    run(
        "like '测'",
        "old COUNT(*) LIKE",
        "SELECT COUNT(*) FROM messages m JOIN sessions s ON s.session_id=m.session_id "
        f"WHERE s.kind IN {kinds_sql} AND m.text LIKE ?",
        ("%测%",),
    )

    # 4) neighbors old vs new
    sid = args.sid
    hit = None
    if sid:
        row = conn.execute(
            "SELECT id, session_id, ts FROM messages WHERE session_id=? ORDER BY ts DESC, id DESC LIMIT 1", (sid,)
        ).fetchone()
        hit = (row[1], row[0], row[2]) if row else None
    if hit is None:
        row = conn.execute("SELECT id, session_id, ts FROM messages ORDER BY ts DESC, id DESC LIMIT 1").fetchone()
        hit = (row[1], row[0], row[2]) if row else None
    if hit:
        h_sid, h_id, h_ts = hit
        old_seq = (
            "WITH ord AS (SELECT id, ts, role, text, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY ts, id) seq "
            "FROM messages WHERE session_id=?) SELECT id, ts, role, text, seq FROM ord WHERE id=?"
        )
        old_byseq = old_seq.replace("WHERE id=?", "WHERE seq=?")
        new_prev = (
            "SELECT role, ts, text FROM messages WHERE session_id=? AND (ts < ? OR (ts = ? AND id < ?)) "
            "ORDER BY ts DESC, id DESC LIMIT 1"
        )
        new_next = (
            "SELECT role, ts, text FROM messages WHERE session_id=? AND (ts > ? OR (ts = ? AND id > ?)) "
            "ORDER BY ts ASC, id ASC LIMIT 1"
        )

        # old neighbor sequence (seq + 2 offset lookups)
        t_old = []
        seq_val = None
        for i in range(args.repeat):
            t0 = time.perf_counter()
            r = conn.execute(old_seq, (h_sid, h_id)).fetchone()
            seq_val = r[4]
            for d in (1, -1):
                conn.execute(old_byseq, (h_sid, seq_val + d)).fetchone()
            if i > 0:
                t_old.append((time.perf_counter() - t0) * 1000.0)
        t_new = []
        for i in range(args.repeat):
            t0 = time.perf_counter()
            conn.execute("SELECT ts FROM messages WHERE session_id=? AND id=?", (h_sid, h_id)).fetchone()
            conn.execute(new_prev, (h_sid, h_ts, h_ts, h_id)).fetchall()
            conn.execute(new_next, (h_sid, h_ts, h_ts, h_id)).fetchall()
            if i > 0:
                t_new.append((time.perf_counter() - t0) * 1000.0)
        results.append(("neighbors", "old ROW_NUMBER window + seq", statistics.median(t_old), 3))
        results.append(("neighbors", "new keyset prev/next", statistics.median(t_new), 3))

    if has_ingest:
        run(
            "ingest_hints",
            "session_ingest watermark join",
            "SELECT session_id, main_fp, main_cursor, compaction_last, ui_fp, ui_cursor FROM session_ingest LIMIT 400",
        )

    conn.close()

    print()
    print("| benchmark | shape | median ms | rows |")
    print("|---|---|---:|---:|")
    for name, shape, avg_ms, rows in results:
        print(f"| {name} | {shape} | {avg_ms:.2f} | {rows} |")


if __name__ == "__main__":
    main()
