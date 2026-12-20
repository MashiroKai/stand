#!/usr/bin/env python3
"""Generate the batch-2 cold-read benchmark summary JSON and comparison figure.

Reads evidence/bench-baseline.jsonl and evidence/bench-after.jsonl (raw BENCH_RESULT
lines extracted from the sbt runs), computes before/after + no-sidecar/sidecar ratios,
and renders a tool-generated chart into the vault figs directory.
"""
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = Path(__file__).resolve().parent
BASE = HERE / "bench-baseline.jsonl"
AFTER = HERE / "bench-after.jsonl"
SUMMARY = HERE / "cold-read-b2-summary.json"
FIG = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "cold-read-b2-bench.png"

ORDER = ["5MB", "50MB", "350MB", "680MB"]
MODES = ["no-sidecar", "sidecar"]


def load(path):
    rows = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        r = json.loads(line)
        rows[(r["size"], r["mode"])] = r
    return rows


before = load(BASE)
after = load(AFTER)
rows = []
for size in ORDER:
    for mode in MODES:
        b = before[(size, mode)]
        a = after[(size, mode)]
        rows.append(
            {
                "size": size,
                "mode": mode,
                "fileBytes": a["fileBytes"],
                "messages": a["messages"],
                "samples": a["samples"],
                "beforeP50Ms": b["p50ms"],
                "beforeP95Ms": b["p95ms"],
                "afterP50Ms": a["p50ms"],
                "afterP95Ms": a["p95ms"],
                "speedupP50": round(b["p50ms"] / a["p50ms"], 2),
                "speedupP95": round(b["p95ms"] / a["p95ms"], 2),
            }
        )

pair = {}
for size in ORDER:
    a_no = after[(size, "no-sidecar")]
    a_side = after[(size, "sidecar")]
    b_no = before[(size, "no-sidecar")]
    b_side = before[(size, "sidecar")]
    pair[size] = {
        "noSidecarToSidecarP50": round(a_no["p50ms"] / a_side["p50ms"], 1),
        "noSidecarToSidecarP95": round(a_no["p95ms"] / a_side["p95ms"], 1),
        "beforeNoSidecarToAfterNoSidecarP50": round(b_no["p50ms"] / a_no["p50ms"], 2),
        "beforeNoSidecarToAfterNoSidecarP95": round(b_no["p95ms"] / a_no["p95ms"], 2),
        "sidecarBeforeToAfterP50": round(b_side["p50ms"] / a_side["p50ms"], 2),
    }

summary = {"rows": rows, "pairs": pair}
SUMMARY.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

# Chart: p50 grouped bars (log y) per size, three series.
plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False
fig, ax = plt.subplots(figsize=(10.2, 5.4), dpi=160)
width = 0.26
xs = list(range(len(ORDER)))
series = [
    ("改前 · 无侧车（整文件扫描）", [before[(s, "no-sidecar")]["p50ms"] for s in ORDER], "#8a8f98"),
    ("改后 · 无侧车（尾向流式扫描）", [after[(s, "no-sidecar")]["p50ms"] for s in ORDER], "#5e6ad2"),
    ("改后 · 有侧车（v2 索引直读）", [after[(s, "sidecar")]["p50ms"] for s in ORDER], "#c4c4c4"),
]
for i, (label, vals, color) in enumerate(series):
    off = (i - 1) * width
    bars = ax.bar([x + off for x in xs], vals, width=width, label=label, color=color, edgecolor="#1b1e26", linewidth=0.6)
    for b, v in zip(bars, vals):
        ax.text(b.get_x() + b.get_width() / 2, v * 1.12, f"{v:.1f}", ha="center", va="bottom", fontsize=8, color="#1b1e26")

ax.set_yscale("log")
ax.set_xticks(xs)
ax.set_xticklabels([f"{s}\n({after[(s, 'no-sidecar')]['fileBytes'] / 1048576:.0f} MiB / {after[(s, 'no-sidecar')]['messages']} 条)" for s in ORDER])
ax.set_ylabel("冷读 p50（ms，对数轴）")
ax.set_xlabel("合成会话大小（.ui.json 实际字节 / 消息条数）")
ax.spines["top"].set_visible(False)
ax.spines["right"].set_visible(False)
ax.tick_params(direction="in", length=4)
ax.legend(frameon=False, fontsize=8.5, loc="upper left", ncol=1)
fig.tight_layout()
FIG.parent.mkdir(parents=True, exist_ok=True)
fig.savefig(FIG, bbox_inches="tight", facecolor="white")
print(f"wrote {SUMMARY}")
print(f"wrote {FIG}")
