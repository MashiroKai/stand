#!/usr/bin/env python3
"""Unit tests for scripts/heavy-quota.py (perf batch 2026-12-19).

Uses a temp HEAVY_QUOTA_DIR so the real repo quota is never touched.  Each test
uses lightweight python child processes — no sbt, no browser, no gate.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]
QUOTA = SCRIPTS / "heavy-quota.py"


class HeavyQuota(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.env = os.environ.copy()
        self.env["HEAVY_QUOTA_DIR"] = str(self.dir)
        self.env["HEAVY_QUOTA_POLL_SEC"] = "0.2"
        self.env["HEAVY_QUOTA_WAIT_LOG_SEC"] = "0.5"
        self.env.pop("HEAVY_QUOTA_HELD", None)

    def tearDown(self):
        self.tmp.cleanup()

    def _popen(self, *args):
        return subprocess.Popen(
            [sys.executable, str(QUOTA), *args],
            env=self.env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )

    def _run(self, *args, timeout=30):
        p = subprocess.run(
            [sys.executable, str(QUOTA), *args],
            env=self.env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=timeout,
        )
        return p.returncode, p.stdout

    def _status(self):
        rc, out = self._run("status", "--json")
        self.assertEqual(rc, 0, out)
        data = json.loads(out)
        return data["state"]

    def _wait_status(self, pred, deadline_sec=10.0):
        end = time.time() + deadline_sec
        while time.time() < end:
            st = self._status()
            if pred(st):
                return st
            time.sleep(0.2)
        self.fail(f"status predicate not reached; last={st}")

    def test_third_sbt_waits_and_times_out(self):
        sleeper = [sys.executable, "-c", "import time; time.sleep(2.5)"]
        p1 = self._popen("run", "--kind", "sbt", "--timeout", "20", "--owner", "t1", "--", *sleeper)
        p2 = self._popen("run", "--kind", "sbt", "--timeout", "20", "--owner", "t2", "--", *sleeper)
        try:
            st = self._wait_status(lambda s: len(s["holders"]) == 2)
            self.assertTrue(all(h["kind"] == "sbt" for h in st["holders"]))
            rc, out = self._run("run", "--kind", "sbt", "--timeout", "1", "--owner", "t3", "--shell",
                                f'"{sys.executable}" -c "print(1)"')
            self.assertEqual(rc, 75, out)
            self.assertIn("WAITING", out)
            self.assertIn("TIMEOUT", out)
            self.assertEqual(p1.wait(timeout=15), 0)
            self.assertEqual(p2.wait(timeout=15), 0)
            st = self._status()
            self.assertEqual(len(st["holders"]), 0)
            self.assertEqual(len(st["pending"]), 0)
        finally:
            for p in (p1, p2):
                if p.poll() is None:
                    p.kill()
                    p.wait()

    def test_full_exclusive_and_yields_pending_full(self):
        sleeper = [sys.executable, "-c", "import time; time.sleep(4.0)"]
        s = self._popen("run", "--kind", "sbt", "--timeout", "20", "--owner", "sbt-hold", "--", *sleeper)
        full = None
        try:
            self._wait_status(lambda st: len(st["holders"]) == 1)
            full = self._popen("run", "--kind", "full", "--timeout", "20", "--owner", "gate",
                               "--shell", f'"{sys.executable}" -c "print(42)"')
            self._wait_status(lambda st: any(r["kind"] == "full" for r in st["pending"]))
            # New sbt yields to the pending full gate.
            rc, out = self._run("run", "--kind", "sbt", "--timeout", "1", "--owner", "late-sbt",
                                "--shell", f'"{sys.executable}" -c "print(1)"')
            self.assertEqual(rc, 75, out)
            self.assertEqual(full.wait(timeout=20), 0, full.stdout.read() if full.stdout else "")
            self.assertEqual(s.wait(timeout=20), 0)
            st = self._status()
            self.assertEqual(len(st["holders"]), 0)
        finally:
            for p in (s, full):
                if p is not None and p.poll() is None:
                    p.kill()
                    p.wait()

    def test_stale_dead_pid_holder_is_pruned(self):
        state = {
            "holders": [{"token": "stale", "pid": 999999, "kind": "sbt", "owner": "dead", "since": 1}],
            "pending": [{"token": "stale-p", "pid": 999998, "kind": "sbt", "owner": "dead", "since": 1}],
        }
        (self.dir / "state.json").write_text(json.dumps(state), encoding="utf-8")
        rc, out = self._run("run", "--kind", "full", "--timeout", "5", "--owner", "me",
                            "--shell", f'"{sys.executable}" -c "print(7)"')
        self.assertEqual(rc, 0, out)
        self.assertIn("ACQUIRED kind=full", out)
        st = self._status()
        self.assertEqual(st["holders"], [])
        self.assertEqual(st["pending"], [])

    def test_exit_code_propagation_in_argv_and_shell_modes(self):
        rc, out = self._run("run", "--kind", "sbt", "--timeout", "10", "--owner", "rc-argv", "--",
                            sys.executable, "-c", "import sys; sys.exit(7)")
        self.assertEqual(rc, 7, out)
        rc, out = self._run("run", "--kind", "sbt", "--timeout", "10", "--owner", "rc-shell",
                            "--shell", f'"{sys.executable}" -c "import sys; sys.exit(3)"')
        self.assertEqual(rc, 3, out)
        st = self._status()
        self.assertEqual(st["holders"], [])

    def test_nested_full_passes_through_without_deadlock(self):
        env = self.env.copy()
        env["HEAVY_QUOTA_HELD"] = "full"
        p = subprocess.run(
            [sys.executable, str(QUOTA), "run", "--kind", "full", "--timeout", "1", "--owner", "nested",
             "--shell", f'"{sys.executable}" -c "print(9)"'],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=10,
        )
        self.assertEqual(p.returncode, 0, p.stdout)
        self.assertIn("NESTED", p.stdout)
        self.assertNotIn("ACQUIRED", p.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
