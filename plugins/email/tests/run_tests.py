#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""email 插件离线测试入口（纯标准库，不需要引擎、不起 sbt）。

    python3 plugins/email/tests/run_tests.py [-v]

退出码：0 全绿；1 有用例失败。
"""

from __future__ import annotations

import os
import sys
import unittest

sys.dont_write_bytecode = True  # 别把 __pycache__ 写进插件包（digest / 校验面保持干净）

HERE = os.path.dirname(os.path.abspath(__file__))
PACKAGE_DIR = os.path.dirname(HERE)


def main() -> int:
    for path in (HERE, PACKAGE_DIR):
        if path not in sys.path:
            sys.path.insert(0, path)
    verbosity = 2 if "-v" in sys.argv or "--verbose" in sys.argv else 1
    loader = unittest.TestLoader()
    suite = loader.discover(start_dir=HERE, pattern="test_*.py", top_level_dir=HERE)
    runner = unittest.TextTestRunner(verbosity=verbosity, stream=sys.stderr)
    result = runner.run(suite)
    print(f"RESULT run={result.testsRun} passed={result.testsRun - len(result.failures) - len(result.errors)} "
          f"failures={len(result.failures)} errors={len(result.errors)}")
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
