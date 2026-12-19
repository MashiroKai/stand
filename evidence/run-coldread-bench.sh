#!/usr/bin/env bash
# 批2 会话历史冷读基准：在指定 worktree 跑合成会话基准并抽取 BENCH_RESULT 行。
# 用法：evidence/run-coldread-bench.sh [输出日志路径，默认 evidence/bench-after-raw.log]
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:-evidence/bench-after-raw.log}"
mkdir -p evidence target
sbt -batch "testOnly nebflow.gateway.session.UiHistoryColdReadBenchSpec" > "$out" 2>&1
grep '^BENCH_RESULT ' "$out" | sed 's/^BENCH_RESULT //' > "${out%.log}.jsonl"
cat "${out%.log}.jsonl"
