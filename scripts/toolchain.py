#!/usr/bin/env python3
"""Resolve external tool executables before spawning them from Python.

Why this module exists
----------------------
On Windows, ``subprocess.run(["sbt", ...])`` calls ``CreateProcess`` with a bare
program name. CreateProcess appends only ``.exe`` while searching; it does not
apply ``PATHEXT`` (``.BAT`` / ``.CMD``). On this repo's Windows hosts sbt is
installed as ``sbt.BAT`` next to the POSIX ``sbt`` launcher script, so the bare
name fails with ``FileNotFoundError [WinError 2]`` even though ``where sbt`` and
``shutil.which("sbt")`` resolve ``sbt.BAT``. Resolving to an absolute path (and
passing that path to subprocess) fixes it without shell quoting games.

Resolution order for a tool:
  1. explicit configuration item — existing repo names only (no new env var):
       sbt: NEBFLOW_RESTART_SBT_BIN (ops/stand-restart.sh:331 injection point)
            SBT_BIN (same script's variable name)
  2. shutil.which(name) on PATH
  3. repo-known local locations:
       ~/.stand/bin/<name>[.bat|.cmd|.exe]   deployment shim convention
                                             (ops/README.md:43)
       Windows only: D:/stand-cache/toolchain/sbt/sbt/bin/sbt.bat
                     (repo CI toolchain path, .github/workflows/ci.yml:437)
  4. ToolResolutionError carrying every location that was tried and which config
     item to set; callers print it and exit with EXIT_TOOL_NOT_FOUND (127).
"""
from __future__ import annotations

import os
from pathlib import Path
import shutil
import sys

EXIT_TOOL_NOT_FOUND = 127

# Existing repo names for the sbt executable (do not invent a second env var).
EXPLICIT_ENV = {
    "sbt": ("NEBFLOW_RESTART_SBT_BIN", "SBT_BIN"),
}

WINDOWS_SBT_TOOLCHAIN_DIRS = (
    Path("D:/stand-cache/toolchain/sbt/sbt/bin"),
)


class ToolResolutionError(RuntimeError):
    """The requested tool cannot be resolved to an existing executable file."""


def _is_windows(platform_name: str) -> bool:
    return platform_name.startswith("win")


def _stand_home(env) -> Path:
    home = env.get("STAND_HOME") or env.get("NEBFLOW_HOME")
    if home:
        return Path(home)
    return Path.home() / ".stand"


def candidate_paths(name: str, env=None, platform_name: str | None = None) -> list[Path]:
    """Repo-known local locations for *name*, in priority order."""
    env = os.environ if env is None else env
    platform_name = sys.platform if platform_name is None else platform_name
    shim_dir = _stand_home(env) / "bin"
    out: list[Path] = []
    if name == "sbt":
        if _is_windows(platform_name):
            out.extend(shim_dir / leaf for leaf in ("sbt.bat", "sbt.cmd", "sbt.exe", "sbt"))
            for directory in WINDOWS_SBT_TOOLCHAIN_DIRS:
                out.extend(directory / leaf for leaf in ("sbt.bat", "sbt.exe", "sbt.cmd"))
        else:
            out.append(shim_dir / "sbt")
    return out


def _missing_message(name: str, tried: list[str]) -> str:
    fix = (
        "Fix: set NEBFLOW_RESTART_SBT_BIN to the absolute path of the sbt executable "
        "(existing repo sbt-bin config item; see ops/stand-restart.sh), or add the "
        "sbt bin directory to PATH."
        if name == "sbt"
        else f"Fix: add {name} to PATH or set the tool's explicit config item."
    )
    return f"{name} not found. Tried: {'; '.join(tried)}. {fix}"


def resolve_tool(
    name: str,
    *,
    env=None,
    platform_name: str | None = None,
    which=None,
    candidates=None,
) -> str:
    """Return an absolute path for *name* or raise ToolResolutionError.

    ``which`` and ``candidates`` are injectable for tests; production callers
    use the defaults.
    """
    env = os.environ if env is None else env
    platform_name = sys.platform if platform_name is None else platform_name
    which = shutil.which if which is None else which
    tried: list[str] = []

    for key in EXPLICIT_ENV.get(name, ()):
        raw = env.get(key)
        if raw is not None and raw.strip():
            value = raw.strip().strip('"')
            tried.append(f"${key}={value}")
            path = Path(value)
            if path.is_file():
                return str(path)
            raise ToolResolutionError(
                _missing_message(name, tried)
                + f" Note: ${key} is set but does not point to a file."
            )
    tried.append(f"explicit config ({', '.join(EXPLICIT_ENV.get(name, ())) or 'none'})")

    tried.append("PATH via shutil.which")
    found = which(name)
    if found:
        return found

    if candidates is None:
        candidates = candidate_paths(name, env=env, platform_name=platform_name)
    for candidate in candidates:
        tried.append(str(candidate))
        if Path(candidate).is_file():
            return str(candidate)

    raise ToolResolutionError(_missing_message(name, tried))
