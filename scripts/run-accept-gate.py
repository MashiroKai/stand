#!/usr/bin/env python3
"""Unified Slice 1 acceptance gate: manifest pre-check + mandatory behavior tests on candidate M."""
import subprocess
import sys
from pathlib import Path

from toolchain import EXIT_TOOL_NOT_FOUND, ToolResolutionError, resolve_tool


def run(cmd, cwd):
    print(f"[accept-gate] running: {' '.join(cmd)}")
    try:
        proc = subprocess.run(cmd, cwd=str(cwd))
    except OSError as exc:
        print(f"[accept-gate] CONFIG ERROR: cannot launch {cmd[0]!r}: {exc}", file=sys.stderr)
        sys.exit(EXIT_TOOL_NOT_FOUND)
    if proc.returncode != 0:
        print(f"[accept-gate] FAILED (exit={proc.returncode}): {' '.join(cmd)}", file=sys.stderr)
        sys.exit(proc.returncode)


def main():
    root = Path(__file__).resolve().parent.parent
    run([sys.executable, "scripts/check-delivery.py", "--manifest-only"], root)
    try:
        sbt = resolve_tool("sbt")
    except ToolResolutionError as exc:
        print(f"[accept-gate] CONFIG ERROR: {exc}", file=sys.stderr)
        sys.exit(EXIT_TOOL_NOT_FOUND)
    run(
        [
            sbt,
            "testOnly nebflow.core.project.SpecRegressionGateSpec nebflow.core.project.DeliveryMergeCoordinatorSpec",
        ],
        root,
    )
    print("[accept-gate] PASSED (manifest pre-check + mandatory behavior tests)")


if __name__ == "__main__":
    main()
