#!/usr/bin/env bash
# Probe template: task-status <taskId> <status=VALUE|phase=VALUE|change>
# Reads the unified task ledger read-only; corrupt ledger is fail-closed (exit 2).
set -u
if [ "$#" -ne 2 ]; then
  echo "usage: task-status <taskId> <status=VALUE|phase=VALUE|change>" >&2
  echo "error: bad arguments"; exit 2
fi
task_id=$1; selector=$2
ledger="${STAND_TASK_LEDGER:-${STAND_DATA_ROOT:-$HOME/.stand}/tasks-v2.json}"
cursor_dir="${STAND_PROBE_CURSOR_DIR:-${STAND_DATA_ROOT:-$HOME/.stand}/event-tasks/probe-cursors}"
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 not found (needed for strict JSON ledger read)" >&2
  echo "error: python3 not available"; exit 2
fi
python3 - "$ledger" "$task_id" "$selector" "$cursor_dir" <<'PY'
import sys, json, os
ledger, task_id, selector, cursor_dir = sys.argv[1:5]
if not os.path.exists(ledger):
    print("task ledger not found: " + ledger)
    sys.exit(1)
try:
    with open(ledger, "r", encoding="utf-8") as f:
        data = json.load(f)
except Exception as e:
    sys.stderr.write("task ledger corrupt: %s\n" % e)
    print("error: task ledger unreadable/corrupt: %s" % e)
    sys.exit(2)
tasks = data.get("tasks") if isinstance(data, dict) else None
if not isinstance(tasks, list):
    sys.stderr.write("task ledger shape invalid: tasks list missing\n")
    print("error: task ledger shape invalid")
    sys.exit(2)
entry = None
for t in tasks:
    if isinstance(t, dict) and str(t.get("id")) == task_id:
        entry = t
        break
if entry is None:
    print("task #%s not found" % task_id)
    sys.exit(1)
status = entry.get("status") or ""
phase = entry.get("phase") or ""
if selector == "change":
    sig = "%s|%s" % (status, phase)
    try:
        os.makedirs(cursor_dir, exist_ok=True)
        path = os.path.join(cursor_dir, "task-status-" + task_id + ".cursor")
        prev = None
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                prev = f.read().strip()
        with open(path, "w", encoding="utf-8") as f:
            f.write(sig)
    except Exception as e:
        sys.stderr.write("cursor write failed: %s\n" % e)
        print("error: cursor write failed: %s" % e)
        sys.exit(2)
    if prev is None:
        print("baseline recorded: task #%s status=%s phase=%s" % (task_id, status, phase or "-"))
        sys.exit(1)
    if prev != sig:
        print("task #%s changed: %s -> %s" % (task_id, prev, sig))
        sys.exit(0)
    print("task #%s unchanged: %s" % (task_id, sig))
    sys.exit(1)
if "=" not in selector:
    sys.stderr.write("bad selector: %s\n" % selector)
    print("error: bad selector %s (use status=VALUE, phase=VALUE or change)" % selector)
    sys.exit(2)
field, expected = selector.split("=", 1)
if field == "status":
    if status == expected:
        print("task #%s status=%s" % (task_id, status)); sys.exit(0)
    print("task #%s status=%s (expected %s)" % (task_id, status or "-", expected)); sys.exit(1)
if field == "phase":
    if phase == expected:
        print("task #%s phase=%s" % (task_id, phase)); sys.exit(0)
    print("task #%s phase=%s (expected %s)" % (task_id, phase or "-", expected)); sys.exit(1)
sys.stderr.write("unknown selector field: %s\n" % field)
print("error: unknown selector field %s" % field)
sys.exit(2)
PY
exit $?
