#!/usr/bin/env python3
"""Tests for scripts/toolchain.py and the sbt launch path of scripts/run-accept-gate.py.

Synthetic git repo + fake sbt (no real sbt is started; hermetic like test-delivery.py).
"""
import importlib.util
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]


def load_toolchain():
    spec = importlib.util.spec_from_file_location("toolchain", SCRIPTS / "toolchain.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


TOOLCHAIN = load_toolchain()


class ResolveToolTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def fake_file(self, name="sbt"):
        path = self.root / name
        path.write_text("fake\n", encoding="utf-8")
        return path

    def test_which_hit(self):
        got = TOOLCHAIN.resolve_tool(
            "sbt", env={}, platform_name="linux",
            which=lambda name: "/usr/local/bin/sbt" if name == "sbt" else None,
            candidates=[],
        )
        self.assertEqual(got, "/usr/local/bin/sbt")

    def test_explicit_env_beats_which(self):
        explicit = self.fake_file("explicit-sbt")

        def boom(name):
            raise AssertionError("which must not be called when explicit config is valid")

        got = TOOLCHAIN.resolve_tool(
            "sbt",
            env={"NEBFLOW_RESTART_SBT_BIN": str(explicit)},
            platform_name="win32",
            which=boom,
            candidates=[],
        )
        self.assertEqual(got, str(explicit))

        got2 = TOOLCHAIN.resolve_tool(
            "sbt",
            env={"SBT_BIN": str(explicit)},
            platform_name="win32",
            which=boom,
            candidates=[],
        )
        self.assertEqual(got2, str(explicit))

    def test_explicit_env_missing_is_actionable(self):
        missing = str(self.root / "no-such-sbt")
        with self.assertRaises(TOOLCHAIN.ToolResolutionError) as ctx:
            TOOLCHAIN.resolve_tool(
                "sbt",
                env={"NEBFLOW_RESTART_SBT_BIN": missing},
                platform_name="win32",
                which=lambda name: None,
                candidates=[],
            )
        msg = str(ctx.exception)
        self.assertIn("NEBFLOW_RESTART_SBT_BIN", msg)
        self.assertIn(missing, msg)
        self.assertIn("Fix:", msg)

    def test_which_miss_falls_back_to_known_candidate(self):
        candidate = self.fake_file("sbt.bat")
        got = TOOLCHAIN.resolve_tool(
            "sbt", env={}, platform_name="win32",
            which=lambda name: None,
            candidates=[self.root / "absent.bat", candidate],
        )
        self.assertEqual(got, str(candidate))

    def test_all_miss_is_actionable(self):
        with self.assertRaises(TOOLCHAIN.ToolResolutionError) as ctx:
            TOOLCHAIN.resolve_tool(
                "sbt", env={}, platform_name="win32",
                which=lambda name: None,
                candidates=[self.root / "absent-sbt.bat"],
            )
        msg = str(ctx.exception)
        self.assertIn("sbt not found", msg)
        self.assertIn("PATH via shutil.which", msg)
        self.assertIn("NEBFLOW_RESTART_SBT_BIN", msg)
        self.assertIn("absent-sbt.bat", msg)
        self.assertEqual(TOOLCHAIN.EXIT_TOOL_NOT_FOUND, 127)

    def test_candidate_paths_platform_conventions(self):
        env = {"STAND_HOME": str(self.root)}
        win = TOOLCHAIN.candidate_paths("sbt", env=env, platform_name="win32")
        self.assertIn(self.root / "bin" / "sbt.bat", win)
        self.assertIn(Path("D:/stand-cache/toolchain/sbt/sbt/bin/sbt.bat"), win)
        posix = TOOLCHAIN.candidate_paths("sbt", env=env, platform_name="linux")
        self.assertIn(self.root / "bin" / "sbt", posix)
        self.assertEqual(TOOLCHAIN.candidate_paths("node", env=env, platform_name="win32"), [])

    def test_non_sbt_tool_uses_which(self):
        got = TOOLCHAIN.resolve_tool(
            "node", env={}, platform_name="linux",
            which=lambda name: "/usr/bin/node" if name == "node" else None,
            candidates=[],
        )
        self.assertEqual(got, "/usr/bin/node")


class RunAcceptGateIntegrationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("config", "user.name", "Fixture")
        (self.repo / "README").write_text("base\n", encoding="utf-8")
        (self.repo / "scripts").mkdir()
        for name in ("run-accept-gate.py", "check-delivery.py", "toolchain.py"):
            shutil.copy2(SCRIPTS / name, self.repo / "scripts" / name)
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")

        fake_dir = self.root / "fakebin"
        fake_dir.mkdir()
        if sys.platform.startswith("win"):
            self.fake_sbt = fake_dir / "fake-sbt.bat"
            self.fake_sbt.write_text("@echo off\r\necho FAKE_SBT %*\r\n", encoding="utf-8")
        else:
            self.fake_sbt = fake_dir / "fake-sbt"
            self.fake_sbt.write_text('#!/bin/sh\necho "FAKE_SBT $@"\n', encoding="utf-8")
            self.fake_sbt.chmod(self.fake_sbt.stat().st_mode | stat.S_IEXEC)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True)

    def run_gate(self, **env_overrides):
        env = os.environ.copy()
        env.pop("NEBFLOW_RESTART_SBT_BIN", None)
        env.pop("SBT_BIN", None)
        env.update(env_overrides)
        return subprocess.run(
            [sys.executable, str(self.repo / "scripts" / "run-accept-gate.py")],
            cwd=self.repo, env=env, capture_output=True, text=True,
        )

    def test_gate_uses_explicit_sbt_and_passes(self):
        result = self.run_gate(NEBFLOW_RESTART_SBT_BIN=str(self.fake_sbt))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("[accept-gate] PASSED", result.stdout)
        self.assertIn("SKIP temporary manifest", result.stdout)
        self.assertIn("FAKE_SBT", result.stdout)
        self.assertIn(
            "testOnly nebflow.core.project.SpecRegressionGateSpec nebflow.core.project.DeliveryMergeCoordinatorSpec",
            result.stdout,
        )

    def test_missing_explicit_sbt_is_actionable_and_has_no_traceback(self):
        missing = str(self.root / "missing-sbt")
        result = self.run_gate(NEBFLOW_RESTART_SBT_BIN=missing)
        self.assertEqual(result.returncode, TOOLCHAIN.EXIT_TOOL_NOT_FOUND)
        self.assertIn("[accept-gate] CONFIG ERROR", result.stderr)
        self.assertIn("NEBFLOW_RESTART_SBT_BIN", result.stderr)
        self.assertIn(missing, result.stderr)
        self.assertNotIn("Traceback", result.stderr)


if __name__ == "__main__":
    unittest.main()
