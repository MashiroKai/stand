#!/usr/bin/env bash
# Self-test for the 8 built-in probe templates (ledger #5527).
# Runs each template against real fixtures on this machine (Windows Git Bash / macOS bash 3.2).
# Usage: bash scripts/probe-selftest.sh [probes-dir]
# Exit 0 = all checks passed; non-zero = at least one failure.
set -u
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
PROBES_DIR=${1:-"$REPO_ROOT/src/main/resources/probes"}

TMP=$(mktemp -d 2>/dev/null || mktemp -d "${TMPDIR:-/tmp}/probe-selftest.XXXXXX")
cleanup() {
  if [ -n "${SERVER_PID:-}" ]; then kill "$SERVER_PID" 2>/dev/null; fi
  rm -rf "$TMP" 2>/dev/null
}
trap cleanup EXIT

export STAND_DATA_ROOT="$TMP/root"
export STAND_PROBE_CURSOR_DIR="$TMP/root/event-tasks/probe-cursors"
mkdir -p "$STAND_PROBE_CURSOR_DIR" "$TMP/root/event-tasks/probe-scripts"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "PASS: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
expect_rc() { # name expected_rc actual_rc
  if [ "$2" -eq "$3" ]; then ok "$1 (exit $3)"; else bad "$1 (expected exit $2, got $3)"; fi
}
expect_out_contains() { # name needle file
  if grep -q -- "$2" "$3" 2>/dev/null; then ok "$1"; else bad "$1 (missing '$2')"; fi
}
run_capture() { # script args... ; stdout+stderr captured to $TMP/last.out, rc via $?
  bash "$PROBES_DIR/$1.sh" "${@:2}" >"$TMP/last.out" 2>&1
}

echo "== probes dir: $PROBES_DIR"
for s in branch-contains worktree-clean task-status port-listening http-health process-alive log-pattern-count file-present; do
  if [ ! -f "$PROBES_DIR/$s.sh" ]; then echo "FAIL: missing template $s.sh"; FAIL=$((FAIL + 1)); fi
done

# ---------- 1. branch-contains ----------
REPO="$TMP/repo"
mkdir -p "$REPO"
(
  cd "$REPO" || exit 1
  git init -q .
  git config user.email selftest@example.com
  git config user.name selftest
  echo v1 > a.txt
  git add a.txt
  git commit -q -m init
  git branch base
  echo v2 >> a.txt
  git add a.txt
  git commit -q -m second
) >/dev/null 2>&1
SHA1=$(git -C "$REPO" rev-list --max-parents=0 HEAD)
SHA2=$(git -C "$REPO" rev-parse HEAD)
CUR_BRANCH=$(git -C "$REPO" rev-parse --abbrev-ref HEAD)
run_capture branch-contains "$REPO" "$CUR_BRANCH" "$SHA1"; expect_rc "branch-contains: branch contains ancestor commit" 0 $?
run_capture branch-contains "$REPO" base "$SHA2"; expect_rc "branch-contains: branch lacks newer commit" 1 $?
expect_out_contains "branch-contains: reason on stdout" "does not contain" "$TMP/last.out"
run_capture branch-contains "$REPO" base; expect_rc "branch-contains: bad args" 2 $?
run_capture branch-contains "$TMP/no-such-repo" base "$SHA1"; expect_rc "branch-contains: missing repo" 2 $?

# ---------- 2. worktree-clean ----------
run_capture worktree-clean "$REPO"; expect_rc "worktree-clean: clean repo" 0 $?
echo dirty > "$REPO/dirty.tmp"
run_capture worktree-clean "$REPO"; expect_rc "worktree-clean: dirty repo" 1 $?
rm -f "$REPO/dirty.tmp"
run_capture worktree-clean "$TMP/no-such-repo"; expect_rc "worktree-clean: missing repo" 2 $?

# ---------- 3. task-status ----------
LEDGER="$STAND_DATA_ROOT/tasks-v2.json"
mkdir -p "$STAND_DATA_ROOT"
cat > "$LEDGER" <<'JSON'
{"version":1,"tasks":[{"id":"7","title":"demo","status":"open","phase":"build"}],"nextId":7}
JSON
run_capture task-status 7 status=open; expect_rc "task-status: status match" 0 $?
run_capture task-status 7 status=completed; expect_rc "task-status: status mismatch" 1 $?
run_capture task-status 7 phase=build; expect_rc "task-status: phase match" 0 $?
run_capture task-status 7 change; expect_rc "task-status: change baseline (first observe)" 1 $?
cat > "$LEDGER" <<'JSON'
{"version":1,"tasks":[{"id":"7","title":"demo","status":"completed","phase":"build"}],"nextId":7}
JSON
run_capture task-status 7 change; expect_rc "task-status: change after status transition" 0 $?
run_capture task-status 7 change; expect_rc "task-status: change unchanged second time" 1 $?
printf '{not-json' > "$LEDGER"
run_capture task-status 7 status=completed; expect_rc "task-status: corrupt ledger fail-closed" 2 $?
expect_out_contains "task-status: corrupt reason on stdout" "corrupt" "$TMP/last.out"

# ---------- 4. port-listening + 5. http-health ----------
PORT_FILE="$TMP/port.txt"
python3 - "$PORT_FILE" <<'PY' &
import sys, json, time
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({"status": "ok", "nested": {"value": 42}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *a):
        pass
srv = HTTPServer(("127.0.0.1", 0), H)
with open(sys.argv[1], "w", encoding="utf-8") as f:
    f.write(str(srv.server_port))
srv.timeout = 0.2
deadline = time.time() + 60
while time.time() < deadline:
    srv.handle_request()
PY
SERVER_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  [ -s "$PORT_FILE" ] && break
  sleep 0.2
done
PORT=$(cat "$PORT_FILE" 2>/dev/null || echo 0)
if [ "$PORT" -gt 0 ]; then
  run_capture port-listening 127.0.0.1 "$PORT"; expect_rc "port-listening: listening port" 0 $?
  run_capture port-listening 127.0.0.1 1; expect_rc "port-listening: closed port" 1 $?
  run_capture port-listening 127.0.0.1 notaport; expect_rc "port-listening: invalid port" 2 $?
  URL="http://127.0.0.1:$PORT/health"
  run_capture http-health "$URL"; expect_rc "http-health: 200 ok" 0 $?
  run_capture http-health "$URL" --expect-status 2xx; expect_rc "http-health: 2xx class" 0 $?
  run_capture http-health "$URL" --expect-status 201; expect_rc "http-health: status mismatch" 1 $?
  run_capture http-health "$URL" --field status=ok; expect_rc "http-health: json field match" 0 $?
  run_capture http-health "$URL" --field nested.value=42; expect_rc "http-health: nested json field" 0 $?
  run_capture http-health "$URL" --field status=bad; expect_rc "http-health: json field mismatch" 1 $?
  run_capture http-health "$URL" --contains nested; expect_rc "http-health: body contains" 0 $?
  run_capture http-health "$URL" --contains missing-token; expect_rc "http-health: body lacks token" 1 $?
  run_capture http-health "http://127.0.0.1:1/nope"; expect_rc "http-health: unreachable" 1 $?
  run_capture http-health "not-a-url"; expect_rc "http-health: invalid url" 2 $?
else
  bad "http server failed to start (port file empty)"
fi
kill "$SERVER_PID" 2>/dev/null
unset SERVER_PID

# ---------- 6. process-alive ----------
run_capture process-alive "$$"; expect_rc "process-alive: current pid alive" 0 $?
run_capture process-alive 999999; expect_rc "process-alive: dead pid" 1 $?
run_capture process-alive abc; expect_rc "process-alive: bad pid" 2 $?
run_capture process-alive; expect_rc "process-alive: bad args" 2 $?
case "$(uname -s 2>/dev/null)" in
  MINGW*|MSYS*|CYGWIN*) PAT="bash.exe" ;;
  *) PAT="bash" ;;
esac
run_capture process-alive --name "$PAT"; expect_rc "process-alive: --name alive" 0 $?

# ---------- 7. log-pattern-count ----------
LOG="$TMP/app.log"
printf 'INFO start\nERROR one\nERROR two\n' > "$LOG"
run_capture log-pattern-count "$LOG" 'ERROR'; expect_rc "log-pattern-count: initial scan finds existing errors" 0 $?
expect_out_contains "log-pattern-count: reason line" "matched 2 new line" "$TMP/last.out"
run_capture log-pattern-count "$LOG" 'ERROR'; expect_rc "log-pattern-count: no new lines" 1 $?
printf 'INFO more\nERROR three\n' >> "$LOG"
run_capture log-pattern-count "$LOG" 'ERROR' --min 1; expect_rc "log-pattern-count: appended match" 0 $?
run_capture log-pattern-count "$LOG" 'ERROR' --min 2; expect_rc "log-pattern-count: below --min" 1 $?
# rotation: old file rotated away, new file with one new ERROR line
mv "$LOG" "$LOG.1"
printf 'INFO fresh\nERROR after-rotate\n' > "$LOG"
run_capture log-pattern-count "$LOG" 'ERROR' --min 1; expect_rc "log-pattern-count: rotation resets cursor" 0 $?
expect_out_contains "log-pattern-count: rotation count" "matched 1 new line" "$TMP/last.out"
run_capture log-pattern-count "$TMP/missing.log" 'ERROR'; expect_rc "log-pattern-count: missing log file" 1 $?
run_capture log-pattern-count "$LOG" 'ERROR' --min abc; expect_rc "log-pattern-count: bad --min" 2 $?
# custom cursor key isolates state
run_capture log-pattern-count "$LOG" 'ERROR' --cursor custom-key; expect_rc "log-pattern-count: custom cursor key" 0 $?
run_capture log-pattern-count "$LOG" 'ERROR' --cursor custom-key; expect_rc "log-pattern-count: custom cursor key unchanged" 1 $?

# ---------- 8. file-present ----------
TARGET="$TMP/ready.flag"
run_capture file-present "$TARGET"; expect_rc "file-present: missing file" 1 $?
printf 'one\n' > "$TARGET"
run_capture file-present "$TARGET"; expect_rc "file-present: file exists" 0 $?
run_capture file-present "$TARGET" --changed; expect_rc "file-present: --changed first observe" 0 $?
run_capture file-present "$TARGET" --changed; expect_rc "file-present: --changed unchanged" 1 $?
printf 'one\ntwo\n' > "$TARGET"
run_capture file-present "$TARGET" --changed; expect_rc "file-present: --changed detects change" 0 $?
run_capture file-present "$TARGET" --bogus; expect_rc "file-present: unknown argument" 2 $?
run_capture file-present; expect_rc "file-present: bad args" 2 $?

echo "== probe-selftest summary: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
