#!/usr/bin/env python3
"""Machine-level heavy-work quota (perf batch 2026-12-19).

Why: concurrent sbt builds / full gates on one machine starve each other (today's
frontend full gate timed out while a merge-train sbt was running; the box also
carried a 8.5 GB production JVM, several runaway java.exe processes and orphan
grep processes).  This script is the script-level governor the author asked for
(item 3a):

  * at most ``HEAVY_QUOTA_MAX_SBT`` (default 2) ``sbt`` holders at once;
  * ``full`` (full gate / land gate / full test) is exclusive: it requires zero
    holders and grants nothing else while held;
  * a waiting ``full`` blocks new ``sbt`` acquisitions (sbt yields to the gate);
  * every waiter registers in a pending list so status is observable;
  * waiters poll every second and exit with code 75 on timeout;
  * holders whose PID is gone are pruned automatically (stale lock recovery);
  * every transition is logged to stdout and ``<dir>/quota.log``.

The state file lives under the repository's shared ``.stand/tmp/heavy-quota``
(resolved from ``git rev-parse --git-common-dir`` so all worktrees of one repo
share one quota; override with ``HEAVY_QUOTA_DIR`` — used by unit tests).

Cross-platform:
  * Windows uses ``msvcrt.locking`` on ``quota.lock`` + ``OpenProcess`` for PID
    liveness (os.kill(pid, 0) is NOT safe on Windows — it can terminate a PID);
  * POSIX uses ``fcntl.flock`` and ``os.kill(pid, 0)``.

Usage:
  heavy-quota.py run --kind sbt|full [--timeout SEC] [--owner TEXT] -- CMD...
  heavy-quota.py run --kind sbt|full [--timeout SEC] [--owner TEXT] --shell 'STRING'
  heavy-quota.py status [--json]

Exit codes: child return code, 75 on quota timeout, 2 on usage error.
"""
from __future__ import annotations

import argparse
import ctypes
import datetime as dt
import json
import os
from pathlib import Path
import subprocess
import sys
import time

EXIT_TIMEOUT = 75
DEFAULT_MAX_SBT = 2
DEFAULT_TIMEOUT = 3600
POLL_SEC = float(os.environ.get("HEAVY_QUOTA_POLL_SEC", "1"))
WAIT_LOG_SEC = float(os.environ.get("HEAVY_QUOTA_WAIT_LOG_SEC", "15"))


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def find_repo_root() -> Path:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--git-common-dir"],
            cwd=str(Path(__file__).resolve().parent),
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
        if out:
            p = Path(out)
            if not p.is_absolute():
                p = (Path(__file__).resolve().parent / p).resolve()
            # <repo>/.git -> <repo>; a bare/common dir is used directly.
            return p.parent if p.name == ".git" else p
    except Exception:
        pass
    return Path(__file__).resolve().parent.parent


def quota_dir() -> Path:
    env = os.environ.get("HEAVY_QUOTA_DIR", "").strip()
    if env:
        return Path(env)
    return find_repo_root() / ".stand" / "tmp" / "heavy-quota"


def max_sbt() -> int:
    try:
        return max(1, int(os.environ.get("HEAVY_QUOTA_MAX_SBT", str(DEFAULT_MAX_SBT))))
    except ValueError:
        return DEFAULT_MAX_SBT


def pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    if os.name == "nt":
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return False
        try:
            code = ctypes.c_ulong(0)
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return False
            return code.value == STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


class FileLock:
    """Exclusive cross-platform lock on a single byte of ``<dir>/quota.lock``."""

    def __init__(self, path: Path, wait_sec: float = 10.0):
        self.path = path
        self.wait_sec = wait_sec
        self.fh = None

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.fh = open(self.path, "a+b")
        deadline = time.time() + self.wait_sec
        while True:
            try:
                if os.name == "nt":
                    import msvcrt

                    if self.path.stat().st_size == 0:
                        self.fh.write(b"\0")
                        self.fh.flush()
                    self.fh.seek(0)
                    msvcrt.locking(self.fh.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(self.fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                return self
            except OSError:
                if time.time() >= deadline:
                    raise TimeoutError(f"could not lock {self.path} within {self.wait_sec}s")
                time.sleep(0.05)

    def __exit__(self, exc_type, exc, tb):
        if self.fh is not None:
            try:
                if os.name == "nt":
                    import msvcrt

                    self.fh.seek(0)
                    msvcrt.locking(self.fh.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(self.fh.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            self.fh.close()
            self.fh = None
        return False


def _state_path(d: Path) -> Path:
    return d / "state.json"


def read_state(d: Path) -> dict:
    p = _state_path(d)
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("state is not an object")
        data.setdefault("holders", [])
        data.setdefault("pending", [])
        return data
    except FileNotFoundError:
        return {"holders": [], "pending": []}
    except Exception:
        return {"holders": [], "pending": []}


def write_state(d: Path, state: dict) -> None:
    p = _state_path(d)
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)


def prune_dead(state: dict) -> dict:
    state["holders"] = [
        h for h in state.get("holders", []) if pid_alive(int(h.get("pid", 0)))
    ]
    state["pending"] = [
        r for r in state.get("pending", []) if pid_alive(int(r.get("pid", 0)))
    ]
    return state


def log_event(d: Path, event: str, **fields) -> None:
    parts = [f"[{now_iso()}] {event}"]
    for k, v in fields.items():
        if v is not None:
            parts.append(f"{k}={v}")
    line = " ".join(parts)
    print(line, flush=True)
    try:
        d.mkdir(parents=True, exist_ok=True)
        with open(d / "quota.log", "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except Exception:
        pass


def summarize(state: dict, lim: int) -> str:
    holders = state.get("holders", [])
    pending = state.get("pending", [])
    sbt_n = sum(1 for h in holders if h.get("kind") == "sbt")
    full_h = [h for h in holders if h.get("kind") == "full"]
    full_txt = full_h[0].get("owner", "?") if full_h else "none"
    pend_txt = ",".join(f"{r.get('kind')}:{r.get('owner', '?')}" for r in pending) or "none"
    return f"sbt={sbt_n}/{lim} full={full_txt} holders={len(holders)} pending={pend_txt}"


def eligible(state: dict, token: str, kind: str, lim: int) -> bool:
    holders = state.get("holders", [])
    pending = state.get("pending", [])
    other_pending = [r for r in pending if r.get("token") != token]
    if kind == "full":
        if holders:
            return False
        # FIFO among pending: full must be the earliest pending request.
        mine = next((r for r in pending if r.get("token") == token), None)
        if mine is not None and other_pending:
            earliest = min(other_pending, key=lambda r: (r.get("since", 0), r.get("seq", 0)))
            if (earliest.get("since", 0), earliest.get("seq", 0)) < (mine.get("since", 0), mine.get("seq", 0)):
                return False
        return True
    # sbt
    if any(h.get("kind") == "full" for h in holders):
        return False
    if any(r.get("kind") == "full" for r in pending if r.get("token") != token):
        return False
    sbt_n = sum(1 for h in holders if h.get("kind") == "sbt")
    return sbt_n < lim


def remove_pending(d: Path, token: str) -> None:
    with FileLock(d / "quota.lock"):
        state = prune_dead(read_state(d))
        state["pending"] = [r for r in state["pending"] if r.get("token") != token]
        write_state(d, state)


def try_acquire(d: Path, token: str, kind: str, owner: str, cmd_desc: str, lim: int) -> tuple[bool, dict]:
    with FileLock(d / "quota.lock"):
        state = prune_dead(read_state(d))
        # Keep (or register) our pending entry before evaluating eligibility so
        # FIFO for full and the "sbt yields to pending full" rule stay visible
        # on every poll without a gap where the pending entry disappears.
        if not any(r.get("token") == token for r in state["pending"]):
            state["pending"].append(
                {
                    "token": token,
                    "pid": os.getpid(),
                    "kind": kind,
                    "owner": owner,
                    "since": time.time(),
                    "seq": time.time_ns(),
                }
            )
        if eligible(state, token, kind, lim):
            state["pending"] = [r for r in state["pending"] if r.get("token") != token]
            state["holders"].append(
                {
                    "token": token,
                    "pid": os.getpid(),
                    "kind": kind,
                    "owner": owner,
                    "since": time.time(),
                    "startedAt": now_iso(),
                    "cmd": cmd_desc[:200],
                }
            )
            write_state(d, state)
            return True, state
        write_state(d, state)
        return False, state


def release(d: Path, token: str, kind: str, owner: str) -> dict:
    with FileLock(d / "quota.lock"):
        state = prune_dead(read_state(d))
        state["holders"] = [h for h in state["holders"] if h.get("token") != token]
        state["pending"] = [r for r in state["pending"] if r.get("token") != token]
        write_state(d, state)
        return state


def cmd_status(args) -> int:
    d = quota_dir()
    with FileLock(d / "quota.lock"):
        state = prune_dead(read_state(d))
        write_state(d, state)
    lim = max_sbt()
    if args.json:
        print(json.dumps({"dir": str(d), "maxSbt": lim, "state": state}, indent=2, ensure_ascii=False))
    else:
        print(f"quota dir: {d}")
        print(f"  {summarize(state, lim)}")
        for h in state.get("holders", []):
            print(f"  HOLDER kind={h.get('kind')} owner={h.get('owner')} pid={h.get('pid')} since={h.get('startedAt')}")
        for r in state.get("pending", []):
            print(f"  PENDING kind={r.get('kind')} owner={r.get('owner')} pid={r.get('pid')}")
    return 0


def _describe_command(shell: str | None, argv: list[str] | None) -> str:
    if shell:
        return shell
    return " ".join(argv or [])


def cmd_run(args) -> int:
    kind = args.kind
    owner = args.owner or f"pid-{os.getpid()}"
    timeout_sec = float(args.timeout)
    lim = max_sbt()
    d = quota_dir()
    d.mkdir(parents=True, exist_ok=True)
    token = f"{os.getpid()}-{time.time_ns()}"
    cmd_desc = _describe_command(args.shell, args.argv)

    if not args.shell and not args.argv:
        print("heavy-quota: no command given (use -- CMD... or --shell STRING)", file=sys.stderr)
        return 2

    # Re-entrant: a child invoked from inside a full holder (e.g. land --gate-cmd
    # -> npm run check:frontend) already sits inside the exclusive ticket.
    held = os.environ.get("HEAVY_QUOTA_HELD", "")
    if held == "full" or (held == "sbt" and kind == "sbt"):
        log_event(d, "NESTED", kind=kind, owner=owner, held=held, pid=os.getpid())
        return _spawn_child(args)

    # Fast path: try to acquire immediately (registers pending only when busy).
    start_wait = time.time()
    ok, state = try_acquire(d, token, kind, owner, cmd_desc, lim)
    if not ok:
        log_event(d, "WAITING", kind=kind, owner=owner, pid=os.getpid(), timeout=f"{int(timeout_sec)}s", state=summarize(state, lim))
        deadline = start_wait + timeout_sec
        last_log = time.time()
        while True:
            if time.time() >= deadline:
                remove_pending(d, token)
                with FileLock(d / "quota.lock"):
                    state = prune_dead(read_state(d))
                log_event(d, "TIMEOUT", kind=kind, owner=owner, pid=os.getpid(), waited=f"{int(timeout_sec)}s", state=summarize(state, lim))
                return EXIT_TIMEOUT
            time.sleep(POLL_SEC)
            ok, state = try_acquire(d, token, kind, owner, cmd_desc, lim)
            if ok:
                break
            if time.time() - last_log >= WAIT_LOG_SEC:
                last_log = time.time()
                log_event(d, "WAITING", kind=kind, owner=owner, pid=os.getpid(), waited=f"{int(time.time() - start_wait)}s", state=summarize(state, lim))
    log_event(d, "ACQUIRED", kind=kind, owner=owner, pid=os.getpid(), state=summarize(state, lim))
    try:
        return _spawn_child(args, held_env=kind)
    finally:
        state = release(d, token, kind, owner)
        log_event(d, "RELEASED", kind=kind, owner=owner, pid=os.getpid(), state=summarize(state, lim))


def _spawn_child(args, held_env: str | None = None) -> int:
    env = os.environ.copy()
    if held_env:
        env["HEAVY_QUOTA_HELD"] = held_env
    child = None
    try:
        if args.shell:
            child = subprocess.Popen(args.shell, shell=True, env=env)
        else:
            child = subprocess.Popen(args.argv, env=env)
        while True:
            try:
                rc = child.wait()
                break
            except KeyboardInterrupt:
                try:
                    child.terminate()
                except Exception:
                    pass
                try:
                    child.wait(timeout=5)
                except Exception:
                    try:
                        child.kill()
                    except Exception:
                        pass
                rc = 130
                break
        if rc < 0:
            return 128 + (-rc)
        return rc
    except FileNotFoundError as exc:
        print(f"heavy-quota: command not found: {exc}", file=sys.stderr)
        return 127
    except Exception as exc:
        print(f"heavy-quota: failed to run command: {exc}", file=sys.stderr)
        return 1
    finally:
        if child is not None and child.poll() is None:
            try:
                child.kill()
            except Exception:
                pass


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Machine-level heavy-work quota for sbt/full gates")
    sub = ap.add_subparsers(dest="command", required=True)
    p_run = sub.add_parser("run", help="acquire a quota ticket then run a command")
    p_run.add_argument("--kind", choices=["sbt", "full"], required=True)
    p_run.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT)
    p_run.add_argument("--owner", default=None)
    p_run.add_argument("--shell", default=None, help="command string executed through the shell")
    p_run.add_argument("rest", nargs=argparse.REMAINDER, help="-- CMD ARGS...")
    p_status = sub.add_parser("status", help="show current holders and pending requests")
    p_status.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    if args.command == "status":
        return cmd_status(args)
    rest = list(args.rest or [])
    if rest and rest[0] == "--":
        rest = rest[1:]
    args.argv = rest
    return cmd_run(args)


if __name__ == "__main__":
    sys.exit(main())
