#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pet_sheet.py — 生图网格图 → 宠物精灵表（pet-creator 插件 B4 的切帧拼表腿）。

一条命令行，无 SPA、无常驻进程、无网络：

    python3 pet_sheet.py doctor
    python3 pet_sheet.py build --spec job.json --out out/pet [--check-only]

蓝本 `C:\\Users\\admin\\.stand\\projects\\desktop-pet-cat\\build_from_ai.py` 的硬伤在此
逐条修掉（报告 §H5 的 2/3/4/5/6/7/8/11/13/14/17/18 号）：
  · 网格**检测**而不是假定：按底色分隔带找分割线，容忍 1–2px；检测不出或与声明
    不符就**拒收**（说清实测几列几行、期望几列几行），绝不静默错乱。
  · 帧数只来自显式元数据（spec 的 `count`），于是「行左对齐 + 尾空」不会播到
    透明帧（蓝本 14 号硬伤）。
  · 抠底不是白底阈值：要求纯品红 / 纯绿底，按**色彩溢出量**（spill）线性求
    alpha，再按 alpha 反预乘还原真彩 + 残溢压制 —— 浅色毛与半透明边缘都保住，
    暗底无白边无彩边（蓝本 5/6 号硬伤）。
  · 缩放基准取「各动作高度中位数的中位数」，再对整表最高帧做一次贴顶约束；
    不再是「只取 A 表最大值」（蓝本 7 号硬伤）。
  · 每格先独立抠图裁剪，再按 alpha 质心水平对齐、脚底贴基线 —— 连通块不再跨格
    偷取（蓝本 4 号硬伤），也不同新角色每次手调 dy（8 号）。
  · 全部闸量化并写进 manifest.json，任何一项不过 ⇒ 非零退出 + 一句人能读的中文
    原因（蓝本 17 号）；输出参数化、无绝对路径（18 号）。

输出（`--out` 目录）：
  sheet.png      RGBA，行 = 动作，列 = 帧，左对齐尾空透明（动态头像精灵表）
  static.png     RGBA，单帧静态形象（idle 动作首帧；转发 / footer / 通知等静态场景必用）
  pet.json       {version, kind, frameSize, baseline, cols, rows, actions[], stateMap}
  manifest.json  每张来源 prompt / 外观描述块 / 模型 provider / 生成时间 / 各闸读数
  preview.html   自包含（内嵌 base64 表），九态切换，暗色底下也要干净

退出码：0 通过；1 闸/网格拒收；2 运行时依赖缺失；3 用法或 spec 错误。
"""

import argparse
import base64
import datetime
import json
import math
import os
import sys
import warnings

TOOL_VERSION = "1.0.0"
PET_JSON_VERSION = 1

# ── 阈值（单点定义，manifest 逐条回读，便于事后对账） ─────────────────────────
EDGE_BAND_FRAC = 0.02       # 边缘带厚度（占短边比例）
CORNER_MAX_TOL = 24         # 四角底色与主色的最大通道偏差上限
EDGE_P95_TOL = 18           # 边缘带底色偏差 p95 上限
CHROMA_MIN_SPILL = 120      # 实测底色的「可抠色键强度」下限（纯色 255；真生图模型常 150–200）
ALPHA_FLOOR = 0.12          # 噪声地板下限：算出来的 alpha 低于它按 0 处理（底色的抖动不留半透雾）
ALPHA_NOISE = 26            # 底色抖动的幅度（spill 级）：地板同时取 ALPHA_NOISE/spillRef
GRID_BG_TOL = 18            # 判「这列/这行是不是分隔带」时的底色容差
GUTTER_FRAC = 0.985         # 一行/列 ≥98.5% 是底色 ⇒ 视作分隔带
SPECK_FRAC = 0.01           # 窄于 1% 的内容碎片当噪声忽略（读数入 manifest）
SAFE_PAD_FRAC = 0.03        # 帧内安全边（占帧尺寸比例，要求 2–4%）
EDGE_RING_ALPHA = 40        # 格边环上「算作有内容」的 alpha 阈值
EDGE_RING_FRAC = 0.02       # 格边环上超阈像素占比上限（超过 ⇒ 主体贴边/被裁）
INK_MIN, INK_MAX = 0.02, 0.85   # 每格墨量比（不透明像素占比）区间
CENTER_JITTER = 0.06        # 格间 alpha 质心水平偏移上限（占帧尺寸）
SIZE_VAR = 0.45             # 同动作内帧宽/高的相对极差上限
SHEET_MAX_BYTES = 4 * 1024 * 1024

CHROMA = {"magenta": (255, 0, 255), "green": (0, 255, 0)}
CHROMA_HEX = {"magenta": "#FF00FF", "green": "#00FF00"}

def dep_hint():
    """缺依赖时的人话：安装命令用**当前这个解释器**自己的可执行文件拼（带引号）。

    选中的解释器与安装命令必须是同一个 Python，否则用户装完还是缺。
    操作系统默认拼法只作「备选」附在后面。
    """
    exe = sys.executable or "python"
    alt = ("py -m pip install pillow（没有 py 启动器就用 python -m pip install pillow）"
           if os.name == "nt" else "python3 -m pip install pillow")
    return ("切帧拼表工具缺少运行时依赖：需要 Python 3.8+ 与 Pillow（图片库）。\n"
            "修法（复制这一行，装进当前这个解释器）：\n"
            '  "%s" -m pip install pillow\n'
            "备选（上面那条的 pip 用不了时）：%s\n"
            '装好后重跑："%s" pet_sheet.py doctor。' % (exe, alt, exe))


class Reject(Exception):
    """闸拒收：带机器码 + 一句人能读的中文原因。"""

    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code
        self.msg = msg


class Usage(Exception):
    pass


# ── 依赖 ─────────────────────────────────────────────────────────────────────


def load_pil():
    global Image, ImageChops
    try:
        from PIL import Image as _Image, ImageChops as _ImageChops
    except Exception as e:  # noqa: BLE001 — 缺依赖就是只回一句人话
        sys.stderr.write(dep_hint() + "\n（底层报错：%s）\n" % e)
        raise SystemExit(2)
    Image, ImageChops = _Image, _ImageChops
    warnings.filterwarnings("ignore", category=DeprecationWarning)
    return Image, ImageChops


def _px(img):
    """Pillow 13 起 `getdata` 弃用（14 移除）；两种 API 都吃，别让告警糊住 stderr。"""
    f = getattr(img, "get_flattened_data", None)
    if f is not None:
        return list(f())
    return list(img.getdata())


def cmd_doctor(_args):
    if sys.version_info < (3, 8):
        sys.stderr.write("Python 版本过低：%s，需要 3.8+\n" % sys.version.split()[0])
        return 2
    try:
        from PIL import Image, ImageChops  # noqa: F401
        import PIL
    except Exception as e:  # noqa: BLE001
        sys.stderr.write(dep_hint() + "\n（底层报错：%s）\n" % e)
        return 2
    print("OK  python=%s  Pillow=%s  pet_sheet=%s" % (sys.version.split()[0], PIL.__version__, TOOL_VERSION))
    return 0


# ── 小工具 ───────────────────────────────────────────────────────────────────


def _median(vals):
    s = sorted(vals)
    n = len(s)
    if not n:
        return 0.0
    m = n // 2
    return float(s[m]) if n % 2 else (s[m - 1] + s[m]) / 2.0


def _cheb(p, q):
    return max(abs(int(p[0]) - int(q[0])), abs(int(p[1]) - int(q[1])), abs(int(p[2]) - int(q[2])))


def _round_half(x):
    return int(math.floor(x + 0.5))


def _now_iso():
    return datetime.datetime.now(datetime.timezone.utc).astimezone().isoformat(timespec="seconds")


# ── spec ─────────────────────────────────────────────────────────────────────


# 逐态对照：一个状态一个同名动作（九态 = 九动作）。spec 没写 stateMap 时的默认值。
DEFAULT_STATE_MAP = {
    "idle": "idle",
    "listening": "listening",
    "processing": "processing",
    "nebula-busy": "nebula-busy",
    "bg-agents": "bg-agents",
    "frozen": "frozen",
    "frozen-error": "frozen-error",
    "mic-error": "mic-error",
    "offline": "offline",
}
# 旧口径（九个状态共用 idle/walk/jump/sleep/sit）的回落表：同名动作没声明时兜底，
# 让旧 job.json 仍能跑（但看不出状态差异）。
LEGACY_STATE_MAP = {
    "listening": "idle", "processing": "walk", "nebula-busy": "jump", "bg-agents": "walk",
    "frozen": "sleep", "frozen-error": "sleep", "mic-error": "sleep", "offline": "sit",
}
STATE_KEYS = list(DEFAULT_STATE_MAP.keys())


def load_spec(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except OSError as e:
        raise Usage("读不到 spec：%s（%s）" % (path, e))
    except ValueError as e:
        raise Usage("spec 不是合法 JSON：%s（%s）" % (path, e))
    if not isinstance(raw, dict):
        raise Usage("spec 顶层必须是对象")

    frame_size = int(raw.get("frameSize") or 128)
    if frame_size < 32 or frame_size > 512 or frame_size % 2:
        raise Usage("frameSize 必须是 32..512 之间的偶数（收到 %r）" % raw.get("frameSize"))
    pad = max(2, _round_half(frame_size * SAFE_PAD_FRAC))
    baseline = raw.get("baseline")
    baseline = int(baseline) if baseline is not None else frame_size - pad

    kind = str(raw.get("kind") or "pet")

    acts = raw.get("actions")
    if not isinstance(acts, list) or not acts:
        raise Usage("spec.actions 不能为空")
    actions = []
    seen = set()
    for i, a in enumerate(acts):
        if not isinstance(a, dict):
            raise Usage("spec.actions[%d] 不是对象" % i)
        name = str(a.get("name") or "").strip()
        if not name:
            raise Usage("spec.actions[%d].name 不能为空" % i)
        if name in seen:
            raise Usage("spec.actions 里动作名重复：%s" % name)
        seen.add(name)
        grid = a.get("grid") or {}
        cols = int(grid.get("cols", a.get("cols", 4)))
        rows = int(grid.get("rows", a.get("rows", 2)))
        if cols <= 0 or rows <= 0:
            raise Usage("%s：grid 的 cols/rows 必须为正（收到 %r×%r）" % (name, cols, rows))
        count = int(a.get("count", cols * rows))
        if count <= 0 or count > cols * rows:
            raise Usage("%s：count=%d 必须落在 1..%d（= cols×rows）" % (name, count, cols * rows))
        frame_ms = int(a.get("frameMs", 200))
        if frame_ms <= 0:
            raise Usage("%s：frameMs 必须为正（收到 %r）" % (name, a.get("frameMs")))
        src = a.get("source") or {}
        if not isinstance(src, dict) or not src.get("path"):
            raise Usage("%s：source.path 必填（这张网格图的绝对路径）" % name)
        actions.append(
            {
                "name": name,
                "cols": cols,
                "rows": rows,
                "count": count,
                "frameMs": frame_ms,
                "once": bool(a.get("once", False)),
                "source": {
                    "path": str(src.get("path")),
                    "prompt": src.get("prompt") or "",
                    "provider": src.get("provider") or "",
                    "model": src.get("model") or "",
                    "generatedAt": src.get("generatedAt") or "",
                },
            }
        )

    state_map = raw.get("stateMap")
    if state_map is None:
        state_map = {}
        for k in STATE_KEYS:
            if k in seen:
                state_map[k] = k
            elif LEGACY_STATE_MAP.get(k) in seen:
                state_map[k] = LEGACY_STATE_MAP[k]
    if not isinstance(state_map, dict):
        raise Usage("stateMap 必须是对象")
    clean_map = {}
    for k in STATE_KEYS:
        if k in state_map:
            v = str(state_map[k]).strip()
            if v not in seen:
                raise Usage("stateMap['%s'] -> '%s' 不是 spec 里声明过的动作名" % (k, v))
            clean_map[k] = v
    extra = sorted(set(state_map) - set(STATE_KEYS))
    if extra:
        raise Usage("stateMap 出现未知状态键：%s（只认 %s）" % (", ".join(extra), ", ".join(STATE_KEYS)))

    return {
        "frameSize": frame_size,
        "baseline": baseline,
        "kind": kind,
        "actions": actions,
        "stateMap": clean_map,
        "appearance": str(raw.get("appearance") or ""),
    }


# ── 底色与网格 ───────────────────────────────────────────────────────────────


def estimate_bg(rgb):
    w, h = rgb.size
    band = max(2, _round_half(min(w, h) * EDGE_BAND_FRAC))
    boxes = [(0, 0, band, band), (w - band, 0, w, band), (0, h - band, band, h), (w - band, h - band, w, h)]
    px = []
    for b in boxes:
        px.extend(_px(rgb.crop(b)))
    return tuple(int(round(_median([p[i] for p in px]))) for i in range(3))


def purity_readings(rgb, bg):
    """四角偏差 p98 +  máxima + 边缘带颜色偏差 p95（蓝本「白底不是纯白」那条硬伤的量化判据）。

    四角判据用 **p98** 而不是 max：真实生图模型给出的「纯色底」带 ±20~30 级抖动噪点，
    max 会被单点噪声打挂；渐变/阴影会让一半以上的角像素偏，p98 照样拒。
    """
    w, h = rgb.size
    band = max(2, _round_half(min(w, h) * EDGE_BAND_FRAC))
    corner_devs = []
    for box in [(0, 0, band, band), (w - band, 0, w, band), (0, h - band, band, h), (w - band, h - band, w, h)]:
        for p in _px(rgb.crop(box)):
            corner_devs.append(_cheb(p, bg))
    corner_devs.sort()
    n = len(corner_devs)
    corner_max = corner_devs[-1] if n else 0
    corner_p98 = corner_devs[min(n - 1, int(n * 0.98))] if n else 0
    strips = [rgb.crop((0, 0, w, band)), rgb.crop((0, h - band, w, h)),
              rgb.crop((0, 0, band, h)), rgb.crop((w - band, 0, w, h))]
    devs = []
    for s in strips:
        data = _px(s)
        step = max(1, len(data) // 4000)
        for p in data[::step]:
            devs.append(_cheb(p, bg))
    devs.sort()
    p95 = devs[min(len(devs) - 1, int(len(devs) * 0.95))] if devs else 0
    return {"bg": "#%02X%02X%02X" % bg, "cornerP98": corner_p98, "cornerMax": corner_max,
            "edgeP95": p95, "edgeSamples": len(devs)}


def classify_bg(bg):
    """→ (最近的原色键, 与它的距离, 这张底的 spill 强度)。

    判据是 **spill 强度**（抠底真正用的那个量），不是与 #FF00FF 的十六进制距离：
    真生图模型的「纯色底」常是 #12C100 / #00C300 这类不满溢的色，距离纯色 60–70 级，
    但 spill 强度 150–200，照样是合格的可抠色键。
    """
    kind = min(CHROMA, key=lambda k: _cheb(bg, CHROMA[k]))
    if kind == "magenta":
        spill = min(bg[0], bg[2]) - bg[1]
    else:
        spill = bg[1] - max(bg[0], bg[2])
    return kind, _cheb(bg, CHROMA[kind]), spill


def bg_mask(rgb, bg, tol=GRID_BG_TOL):
    diff = ImageChops.difference(rgb, Image.new("RGB", rgb.size, tuple(bg)))
    r, g, b = diff.split()
    mx = ImageChops.lighter(ImageChops.lighter(r, g), b)
    return mx.point(lambda v: 255 if v <= tol else 0)


def axis_fractions(mask, axis):
    w, h = mask.size
    small = mask.resize((w, 1), Image.BOX) if axis == "col" else mask.resize((1, h), Image.BOX)
    return [v / 255.0 for v in _px(small)]


def detect_spans(frac, thr=GUTTER_FRAC, speck=SPECK_FRAC):
    n = len(frac)
    spans = []
    start = None
    for i, f in enumerate(frac):
        isbg = f >= thr
        if not isbg and start is None:
            start = i
        elif isbg and start is not None:
            spans.append((start, i))
            start = None
    if start is not None:
        spans.append((start, n))
    minw = max(2, _round_half(n * speck))
    keep = [s for s in spans if (s[1] - s[0]) >= minw]
    return keep, len(spans) - len(keep)


def cell_bounds(spans, total):
    """由内容跨度推出格边界：相邻跨度之间取分隔带中点 ⇒ 每格自带半条分隔带当安全边。"""
    bounds = [0]
    for i in range(len(spans) - 1):
        bounds.append((spans[i][1] + spans[i + 1][0]) // 2)
    bounds.append(total)
    return bounds


# ── 抠底（纯色底 + spill 线性 alpha + 反预乘 + 残溢压制） ─────────────────────


def key_cell(cell_rgb, bg, chroma_kind):
    """返回 (RGBA 图, 读数)。浅色毛/半透明边缘靠反预乘保住，暗底不留彩边。

    spill 分母取**这张图实测底色**的 spill（纯品红/纯绿时正好 255）：真生图模型的
    「纯色底」常是 (0,195,0) 这类不满溢的色，按 255 算会把整片底留成 24% 半透明。
    算出的 alpha 若低于 ALPHA_FLOOR（底色抖动噪声）直接按 0 处理，否则整格会糊一层半数透明雾。
    """
    w, h = cell_rgb.size
    bx, by, bz = float(bg[0]), float(bg[1]), float(bg[2])
    raw_ref = (min(bx, bz) - by) if chroma_kind == "magenta" else (by - max(bx, bz))
    spill_ref = max(1.0, raw_ref)
    floor = max(ALPHA_FLOOR, ALPHA_NOISE / spill_ref)
    out = []
    semi = 0
    fully = 0
    for p in _px(cell_rgb):
        r, g, b = float(p[0]), float(p[1]), float(p[2])
        if chroma_kind == "magenta":
            spill = min(r, b) - g          # 纯品红 = 255；主体（不含品红）= ≤0
        else:
            spill = g - max(r, b)          # 纯绿 = 255
        a = 1.0 - (spill / spill_ref) if spill > 0 else 1.0
        if a < floor:                # 底色抖动只剩一层薄雾：按全透明处理
            out.append((0, 0, 0, 0))
            continue
        if a > 1.0:
            a = 1.0
        if a < 1.0:
            semi += 1
            # 反预乘：obs = a*F + (1-a)*B  ⇒  F = (obs - (1-a)*B) / a
            ia = 1.0 / a
            inv = 1.0 - a
            fr = (r - inv * bx) * ia
            fg = (g - inv * by) * ia
            fb = (b - inv * bz) * ia
            # 残溢压制：边缘上仍偏底色的那一份直接扣掉（只动近边像素，不动内部）
            if chroma_kind == "magenta":
                left = min(fr, fb) - fg
                if left > 0:
                    fr -= left
                    fb -= left
            else:
                left = fg - max(fr, fb)
                if left > 0:
                    fg -= left
            r, g, b = max(0.0, min(255.0, fr)), max(0.0, min(255.0, fg)), max(0.0, min(255.0, fb))
        else:
            fully += 1
        av = a if a < 1.0 else 1.0
        out.append((int(r + 0.5), int(g + 0.5), int(b + 0.5), int(av * 255 + 0.5)))
    img = Image.new("RGBA", (w, h))
    img.putdata(out)
    total = max(1, w * h)
    return img, {"semiPixels": semi, "opaquePixels": fully, "semiRatio": round(semi / total, 4),
                 "spillRef": round(spill_ref, 1), "spillRefRaw": round(raw_ref, 1)}


def edge_ring_readings(cell_rgba):
    """格边 1px 环上「有内容」的像素比例 —— 主体贴边/被裁的唯一判据。"""
    w, h = cell_rgba.size
    a = cell_rgba.getchannel("A")
    px = a.load()
    ring = []
    for x in range(w):
        ring.append(px[x, 0])
        ring.append(px[x, h - 1])
    for y in range(1, h - 1):
        ring.append(px[0, y])
        ring.append(px[w - 1, y])
    hot = sum(1 for v in ring if v > EDGE_RING_ALPHA)
    return {"edgeHotRatio": round(hot / max(1, len(ring)), 4), "edgeAlphaMax": max(ring) if ring else 0}


# ── 组帧 ─────────────────────────────────────────────────────────────────────


def frame_metrics(fr):
    """RGBA 帧 → 不透明像素数 / 质心 / 包围盒。"""
    w, h = fr.size
    a = fr.getchannel("A").load()
    n = 0
    sx = sy = 0
    x0, y0, x1, y1 = w, h, -1, -1
    for y in range(h):
        for x in range(w):
            if a[x, y] > 127:
                n += 1
                sx += x
                sy += y
                if x < x0:
                    x0 = x
                if y < y0:
                    y0 = y
                if x > x1:
                    x1 = x
                if y > y1:
                    y1 = y
    if n == 0:
        return {"ink": 0.0, "n": 0}
    return {
        "ink": round(n / float(w * h), 4),
        "n": n,
        "cx": sx / float(n),
        "cy": sy / float(n),
        "bbox": (x0, y0, x1 + 1, y1 + 1),
        "w": x1 + 1 - x0,
        "h": y1 + 1 - y0,
    }


def compose_frame(src_rgba, scale, frame_size, baseline, pad):
    """按统一比例缩放，水平按 alpha 质心对齐、脚底贴基线。

    返回 (帧, 读数, 溢出描述或 None)。溢出 = 放大后装不进帧（会被裁）—— 这是
    「主体出框」的量化判据，**不裁不提**，交给上层带上下文报错。
    """
    m = frame_metrics(src_rgba)
    if m["n"] == 0:
        raise Reject("EMPTY_FRAME", "裁剪后这一格是空的（没有不透明像素）")
    nw = max(1, _round_half(src_rgba.width * scale))
    nh = max(1, _round_half(src_rgba.height * scale))
    art = src_rgba.resize((nw, nh), Image.LANCZOS)
    py = baseline - nh
    px = _round_half(frame_size / 2.0 - m["cx"] * scale)
    canvas = Image.new("RGBA", (frame_size, frame_size), (0, 0, 0, 0))
    canvas.alpha_composite(art, (px, py))
    over = None
    if py < 1:
        over = "高 %dpx 从 y=%d 起（基线 %d）顶到帧边界，连 1px 安全边都没有" % (nh, py, baseline)
    elif px < 1 or px + nw > frame_size - 1:
        over = "宽 %dpx 从 x=%d 起（帧宽 %d）顶到帧边界，连 1px 安全边都没有" % (nw, px, frame_size)
    return canvas, {"scale": round(scale, 4), "srcSize": [src_rgba.width, src_rgba.height],
                    "placedAt": [px, py], "scaledSize": [nw, nh]}, over


# ── 主流程 ───────────────────────────────────────────────────────────────────


def process_source(action, frame_size, baseline):
    """一张网格图 → [(trimmed RGBA, cell readings)]；任何一步不过就 Reject。"""
    name = action["name"]
    src = action["source"]
    path = src["path"]
    if not os.path.isfile(path):
        raise Reject("SOURCE_MISSING", "%s：来源图不存在 —— %s" % (name, path))
    try:
        im = Image.open(path)
        im.load()
    except Exception as e:  # noqa: BLE001
        raise Reject("SOURCE_UNREADABLE", "%s：来源图读不出来（%s）" % (name, e))

    has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
    if has_alpha:
        a = im.convert("RGBA").getchannel("A")
        hist = a.histogram()
        # 只在**真的有透明区域**时拒收；生图模型常给一个几乎全不透明的 alpha
        # 通道（全 255 或零星 248 的编码噪声），那不是「透明底」。
        transparent_ratio = sum(hist[:200]) / float(max(1, sum(hist)))
        if transparent_ratio > 0.002:
            raise Reject(
                "SOURCE_TRANSPARENT",
                "%s：这张图自带透明底（%.1f%% 的像素 alpha<200）。本流程要求**纯色底**"
                "（品红 #FF00FF 或绿 #00FF00），请重出图并去掉透明底、改用纯色底。"
                % (name, transparent_ratio * 100),
            )
    rgb = im.convert("RGB")
    W, H = rgb.size

    bg = estimate_bg(rgb)
    purity = purity_readings(rgb, bg)
    kind, chroma_dist, bg_spill = classify_bg(bg)
    readings = {
        "source": path,
        "imageSize": [W, H],
        "bg": purity,
        "bgChroma": kind,
        "bgChromaDist": chroma_dist,
        "bgSpill": bg_spill,
        "grid": {"declared": [action["cols"], action["rows"]]},
    }

    if bg_spill < CHROMA_MIN_SPILL:
        raise Reject(
            "BG_NOT_CHROMA",
            "%s：底色不是纯品红（#FF00FF）也不是纯绿（#00FF00）—— 实测主色 %s，可抠色键强度 %d（下限 %d）。"
            "提示词里要写明「背景为纯品红 #FF00FF 平涂，主体不得出现该色」。"
            % (name, purity["bg"], bg_spill, CHROMA_MIN_SPILL),
        )
    if purity["cornerP98"] > CORNER_MAX_TOL or purity["edgeP95"] > EDGE_P95_TOL:
        raise Reject(
            "BG_IMPURE",
            "%s：底色不纯 —— 四角偏差 p98 %d 级（上限 %d，最大 %d）、边缘带偏差 p95 %d 级（上限 %d）。"
            "多半是渐变/阴影/纸纹/棋盘格底。要求平涂纯色底、不要投影到背景。"
            % (name, purity["cornerP98"], CORNER_MAX_TOL, purity["cornerMax"], purity["edgeP95"], EDGE_P95_TOL),
        )

    mask = bg_mask(rgb, bg)
    col_spans, col_dropped = detect_spans(axis_fractions(mask, "col"))
    row_spans, row_dropped = detect_spans(axis_fractions(mask, "row"))
    readings["grid"].update({
        "detected": [len(col_spans), len(row_spans)],
        "colSpans": [list(s) for s in col_spans],
        "rowSpans": [list(s) for s in row_spans],
        "ignoredSpeckSpans": [col_dropped, row_dropped],
    })
    cols, rows = action["cols"], action["rows"]
    if len(col_spans) != cols or len(row_spans) != rows:
        raise Reject(
            "GRID_MISMATCH",
            "%s：网格检测失败 —— 实测 %d 列 × %d 行（竖向分隔带 %d 条、横向 %d 条；被当作杂散碎片忽略 %d 条），"
            "期望 %d 列 × %d 行（spec 声明）。请让生图严格按 %d 列 × %d 行排布，每格之间留 1–2px 纯色分隔带、四周留白。"
            % (name, len(col_spans), len(row_spans), max(0, len(col_spans) - 1), max(0, len(row_spans) - 1),
               col_dropped + row_dropped, cols, rows, cols, rows),
        )

    xb = cell_bounds(col_spans, W)
    yb = cell_bounds(row_spans, H)
    frames = []
    cells_meta = []
    for idx in range(action["count"]):
        r, c = divmod(idx, cols)
        box = (xb[c], yb[r], xb[c + 1], yb[r + 1])
        cell = rgb.crop(box)
        keyed, key_read = key_cell(cell, bg, kind)
        ring = edge_ring_readings(keyed)
        bb = keyed.getchannel("A").getbbox()
        meta = {"index": idx, "row": r, "col": c, "box": list(box),
                "trim": list(bb) if bb else None}
        meta.update(key_read)
        meta.update(ring)
        if bb is None:
            raise Reject("EMPTY_CELL",
                         "%s：第 %d 格（第 %d 行第 %d 列）抠完底是空的 —— 该格没画东西，或主体颜色与底色太接近。"
                         % (name, idx + 1, r + 1, c + 1))
        if ring["edgeHotRatio"] > EDGE_RING_FRAC:
            raise Reject(
                "SUBJECT_CLIPPED",
                "%s：第 %d 格（第 %d 行第 %d 列）主体贴到格边 —— 边框 1px 环上有 %d%% 的像素不透明（上限 %d%%），"
                "说明这一格的图被格线/画布裁掉了。请让每格主体完整落在格内、四周留白。"
                % (name, idx + 1, r + 1, c + 1, round(ring["edgeHotRatio"] * 100), round(EDGE_RING_FRAC * 100)),
            )
        frames.append(keyed.crop(bb))
        cells_meta.append(meta)

    return frames, readings, cells_meta


def build(spec, out_dir, check_only):
    frame_size = spec["frameSize"]
    baseline = spec["baseline"]
    pad = max(2, _round_half(frame_size * SAFE_PAD_FRAC))

    # 1) 逐动作：读图 → 抠底 → 裁剪（任何一格不过就整批拒收）
    per_action = []
    for act in spec["actions"]:
        frames, reads, cells = process_source(act, frame_size, baseline)
        heights = [f.height for f in frames]
        per_action.append({"act": act, "frames": frames, "reads": reads, "cells": cells,
                           "medianH": _median(heights)})

    # 2) 全局比例（跨动作同一份，否则同一只猫在各动作间会忽大忽小）：取**全表最高帧**
    #    填满「安全边 → 基线」，其余帧按同一比例自然变矮 —— 主体占满帧高、脚底贴基线
    #    两条要求由此同时成立。中位数一并入 manifest 供对账：它与最高帧差得越大，
    #    说明模型在格间画的大小越不一致（SIZE_VARIANCE 闸与溢出闸仍会把关）。
    #    （蓝本硬伤 7 号是「只取 A 表最大值 + 无 clamp + 换表静默错比例」；这里基准跨
    #    全表、比例单一、溢出显式报错。）
    med_of_med = _median([a["medianH"] for a in per_action if a["medianH"] > 0])
    max_h = max((f.height for a in per_action for f in a["frames"]), default=0)
    if med_of_med <= 0 or max_h <= 0:
        raise Reject("EMPTY_SHEET", "整张表抠完没有内容")
    target_h = baseline - pad          # 主体高：从安全边 pad 一直到基线
    scale = target_h / max_h
    if scale <= 0:
        raise Reject("SCALE_INVALID", "缩放比例算出来是 %r，说明来源图尺寸异常" % scale)

    # 3) 组帧 + 动作级闸
    rows_out = []
    actions_meta = []
    for row_i, a in enumerate(per_action):
        act = a["act"]
        composed = []
        cell_metrics = []
        for i, fr in enumerate(a["frames"]):
            canvas, place, over = compose_frame(fr, scale, frame_size, baseline, pad)
            if over:
                raise Reject(
                    "FRAME_OVERFLOW",
                    "%s：第 %d 帧缩放后%s —— 主体出框。同动作内主体尺寸/构图要一致"
                    "（中位帧 %dpx 定比例 %.3f，这一帧 %dpx）。"
                    % (act["name"], i + 1, over, _round_half(a["medianH"]), scale, fr.height),
                )
            m = frame_metrics(canvas)
            cell_metrics.append({"ink": m["ink"], "cx": round(m.get("cx", 0), 2),
                                 "bbox": list(m["bbox"]) if m.get("bbox") else None,
                                 "w": m.get("w", 0), "h": m.get("h", 0), "place": place})
            composed.append(canvas)

        inks = [c["ink"] for c in cell_metrics]
        for i, ink in enumerate(inks):
            if ink < INK_MIN or ink > INK_MAX:
                raise Reject(
                    "INK_OUT_OF_RANGE",
                    "%s：第 %d 帧墨量比 %s 落在 [%s, %s] 之外 —— 要么几乎空白（生图漏画/抠掉了），"
                    "要么糊满整格（主体过大或底色没抠干净）。" % (act["name"], i + 1, ink, INK_MIN, INK_MAX),
                )
        cxs = [c["cx"] for c in cell_metrics]
        med_cx = _median(cxs)
        jitter = max(abs(c - med_cx) for c in cxs) / float(frame_size) if cxs else 0.0
        hs = [c["h"] for c in cell_metrics if c["h"]]
        ws = [c["w"] for c in cell_metrics if c["w"]]
        h_rel = (max(hs) - min(hs)) / _median(hs) if hs and _median(hs) else 0.0
        w_rel = (max(ws) - min(ws)) / _median(ws) if ws and _median(ws) else 0.0
        for c in cell_metrics:
            bb = c["bbox"]
            if bb and (bb[0] <= 0 or bb[1] <= 0 or bb[2] >= frame_size or bb[3] >= frame_size):
                raise Reject(
                    "FRAME_OVERFLOW",
                    "%s：某一帧的包围盒 %s 撞到帧边界（帧 %d×%d）—— 主体出框。"
                    "请让每格主体大小/位置一致，四肢耳朵不要伸出格线。" % (act["name"], bb, frame_size, frame_size),
                )
        if jitter > CENTER_JITTER:
            raise Reject(
                "CENTER_JITTER",
                "%s：格间水平质心偏移 %d%%（上限 %d%%）—— 帧与帧之间主体左右跳变，播起来会抖。"
                "请让每格主体居中度一致。" % (act["name"], round(jitter * 100), round(CENTER_JITTER * 100)),
            )
        if h_rel > SIZE_VAR or w_rel > SIZE_VAR:
            raise Reject(
                "SIZE_VARIANCE",
                "%s：同动作内帧尺寸相对极差 高 %d%% / 宽 %d%%（上限 %d%%）—— 帧间忽大忽小，播起来会跳。"
                % (act["name"], round(h_rel * 100), round(w_rel * 100), round(SIZE_VAR * 100)),
            )

        rows_out.append(composed)
        actions_meta.append({
            "action": act,
            "row": row_i,
            "count": len(composed),
            "gates": {
                "inkRatios": inks,
                "centerJitter": round(jitter, 4),
                "heightRelRange": round(h_rel, 4),
                "widthRelRange": round(w_rel, 4),
                "frames": cell_metrics,
            },
            "source": a["reads"],
            "cells": a["cells"],
        })

    cols_out = max(len(r) for r in rows_out)
    sheet = Image.new("RGBA", (cols_out * frame_size, len(rows_out) * frame_size), (0, 0, 0, 0))
    for r, frames in enumerate(rows_out):
        for c, fr in enumerate(frames):
            sheet.paste(fr, (c * frame_size, r * frame_size))

    pet = {
        "kind": spec["kind"],
        "frameSize": frame_size,
        "baseline": baseline,
        "cols": cols_out,
        "rows": len(rows_out),
        "actions": [
            {"name": m["action"]["name"], "row": m["row"], "count": m["count"],
             "frameMs": m["action"]["frameMs"], "once": m["action"]["once"]}
            for m in actions_meta
        ],
        "stateMap": spec["stateMap"],
    }

    manifest = {
        "tool": "pet_sheet.py",
        "toolVersion": TOOL_VERSION,
        "petJsonVersion": PET_JSON_VERSION,
        "builtAt": _now_iso(),
        "spec": {"frameSize": frame_size, "baseline": baseline, "kind": spec["kind"],
                 "safePad": pad, "frameSizeGlobalScale": round(scale, 4),
                 "scaleRefMedianHeight": med_of_med, "tallestFrameHeight": max_h},
        "appearance": spec["appearance"],
        "thresholds": {
            "cornerP98Tol": CORNER_MAX_TOL, "edgeP95Tol": EDGE_P95_TOL, "chromaMinSpill": CHROMA_MIN_SPILL,
            "gutterFrac": GUTTER_FRAC, "bgTol": GRID_BG_TOL, "speckFrac": SPECK_FRAC,
            "edgeRingAlpha": EDGE_RING_ALPHA, "edgeRingFrac": EDGE_RING_FRAC,
            "inkRange": [INK_MIN, INK_MAX], "centerJitter": CENTER_JITTER, "sizeVariance": SIZE_VAR,
            "sheetMaxBytes": SHEET_MAX_BYTES,
        },
        "alpha": {"method": "chroma-spill-linear+unpremultiply", "spillRef": "每张图实测底色的 spill（纯色时 = 255）",
                  "note": "spill = min(R,B)-G（品红）/ G-max(R,B)（绿）；alpha = 1 - spill/spillRef；"
                          "再用 alpha 反预乘还原真彩并对边缘扣残溢"},
        "actions": actions_meta,
        "output": {},
    }

    if check_only:
        return pet, manifest, None

    os.makedirs(out_dir, exist_ok=True)
    sheet_path = os.path.join(out_dir, "sheet.png")
    downsample = 1.0
    while True:
        sheet.save(sheet_path, format="PNG", optimize=True)
        size = os.path.getsize(sheet_path)
        if size <= SHEET_MAX_BYTES or downsample <= 0.34:
            break
        # 超上限 ⇒ 降采样（帧尺寸同步改小，pet.json 与实物永远一致）
        downsample *= 0.75
        nf = max(32, _round_half(frame_size * downsample))
        nf += nf % 2
        sheet = Image.new("RGBA", (cols_out * nf, len(rows_out) * nf), (0, 0, 0, 0))
        for r, frames in enumerate(rows_out):
            for c, fr in enumerate(frames):
                sheet.paste(fr.resize((nf, nf), Image.LANCZOS), (c * nf, r * nf))
        frame_size = nf
        pet["frameSize"] = nf
        pet["baseline"] = max(1, _round_half(baseline * (nf / float(manifest["spec"]["frameSize"]))))
        manifest["output"]["downsampledTo"] = nf
    size = os.path.getsize(sheet_path)
    if size > SHEET_MAX_BYTES:
        raise Reject("SHEET_TOO_BIG",
                     "精灵表压到 %d 字节仍超过上限 %d —— 请减少动作数或帧数。" % (size, SHEET_MAX_BYTES))

    # 静态形象（2026-12-19 动态头像统一，作者令「必须要有一个静态形象 方便转发和footer等静态的时候使用」）：
    # 从最终精灵表切 idle 动作首帧 = 与动态形象同一份像素、同一份版本（引擎 PUT 时 bump updatedAt）。
    idle_action = next((a for a in pet["actions"] if a["name"] == "idle"), pet["actions"][0])
    row_y = int(idle_action["row"]) * frame_size
    static_img = sheet.crop((0, row_y, frame_size, row_y + frame_size))
    static_path = os.path.join(out_dir, "static.png")
    static_img.save(static_path, format="PNG", optimize=True)
    static_size = os.path.getsize(static_path)

    pet_path = os.path.join(out_dir, "pet.json")
    with open(pet_path, "w", encoding="utf-8") as f:
        json.dump(pet, f, ensure_ascii=False, indent=2)

    preview_path = os.path.join(out_dir, "preview.html")
    with open(preview_path, "w", encoding="utf-8") as f:
        f.write(render_preview(sheet_path, pet, spec["appearance"]))

    manifest["output"].update({
        "sheet": sheet_path, "sheetBytes": size, "sheetSize": list(sheet.size),
        "static": static_path, "staticBytes": static_size, "staticSize": list(static_img.size),
        "staticAction": idle_action["name"],
        "petJson": pet_path, "preview": preview_path,
        "framesTotal": sum(p["count"] for p in pet["actions"]),
    })
    manifest_path = os.path.join(out_dir, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    return pet, manifest, {"sheet": sheet_path, "static": static_path, "pet": pet_path,
                           "manifest": manifest_path, "preview": preview_path}


# ── preview.html（自包含；暗底为主，能一眼看出白边/彩边） ─────────────────────


PREVIEW_TEMPLATE = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>动态头像预览 · __TITLE__</title>
<style>
  :root { --bg:#0f1115; --fg:#e6e8ee; --sub:#98a0b0; --line:#262c38; --acc:#5ac8fa; }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; background:var(--bg); color:var(--fg);
         font:14px/1.6 -apple-system,"Segoe UI",system-ui,sans-serif;
         display:flex; flex-direction:column; align-items:center; gap:18px; padding:28px 16px; }
  body.light { --bg:#f6f7fa; --fg:#1b1f27; --sub:#5c6675; --line:#dfe3ea; --acc:#0a84c8; }
  h1 { font-size:16px; font-weight:600; margin:0; letter-spacing:.02em; }
  .stage { position:relative; width:384px; height:384px; border-radius:18px;
           border:1px solid var(--line); overflow:hidden;
           background:#0b0d11;
           background-image:
             linear-gradient(45deg,#171a21 25%,transparent 25%,transparent 75%,#171a21 75%),
             linear-gradient(45deg,#171a21 25%,transparent 25%,transparent 75%,#171a21 75%);
           background-size:32px 32px; background-position:0 0,16px 16px; }
  body.light .stage { background:#fff;
           background-image:
             linear-gradient(45deg,#eef0f4 25%,transparent 25%,transparent 75%,#eef0f4 75%),
             linear-gradient(45deg,#eef0f4 25%,transparent 25%,transparent 75%,#eef0f4 75%); }
  .stage canvas { position:absolute; inset:0; margin:auto; image-rendering:pixelated; }
  .bar { display:flex; gap:8px; flex-wrap:wrap; justify-content:center; max-width:640px; }
  button { background:transparent; color:var(--fg); border:1px solid var(--line);
           border-radius:999px; padding:5px 12px; font-size:12px; cursor:pointer; }
  button:hover { border-color:var(--acc); color:var(--acc); }
  button.on { border-color:var(--acc); color:var(--acc); background:color-mix(in srgb,var(--acc) 14%,transparent); }
  .meta { color:var(--sub); font-size:12px; text-align:center; }
  .row { display:flex; gap:10px; align-items:center; flex-wrap:wrap; justify-content:center; }
  .tag { color:var(--sub); font-size:11px; border:1px solid var(--line); border-radius:6px; padding:2px 7px; }
  code { color:var(--acc); font-size:12px; }
</style></head><body>
<h1>动态头像预览</h1>
<div class="stage"><canvas id="c" width="384" height="384"></canvas></div>
<div class="row"><span class="tag">状态（stateMap）</span><span id="stateBar" class="bar"></span></div>
<div class="row"><span class="tag">动作</span><span id="actBar" class="bar"></span></div>
<div class="row">
  <button id="auto" class="on">跟随状态自动播</button>
  <button id="theme">亮色底</button>
  <span class="meta" id="hint"></span>
</div>
<div class="meta" id="meta"></div>
<div class="meta" id="appear"></div>
<script>
const PET = __PET__;
const SHEET = "data:image/png;base64,__SHEET__";
const APPEAR = __APPEAR__;
const F = PET.frameSize, C = PET.cols, R = PET.rows;
const byName = {}; PET.actions.forEach(a => byName[a.name] = a);
const canvas = document.getElementById("c"), ctx = canvas.getContext("2d");
ctx.imageSmoothingEnabled = false;
const zoom = Math.max(1, Math.floor(canvas.width / F));
const img = new Image();
let cur = PET.stateMap["idle"] || PET.actions[0].name;
let t0 = performance.now(), idx = 0, auto = true, stateKey = "idle";
const STATES = Object.keys(PET.stateMap);

function draw() {
  const a = byName[cur] || PET.actions[0];
  const n = Math.max(1, a.count);
  const dt = performance.now() - t0;
  let i = Math.floor(dt / Math.max(1, a.frameMs));
  if (a.once) { i = Math.min(i, n - 1); } else { i = i % n; }
  idx = i;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const dw = F * zoom, dh = F * zoom;
  const dx = Math.round((canvas.width - dw) / 2), dy = Math.round((canvas.height - dh) / 2);
  ctx.drawImage(img, i * F, a.row * F, F, F, dx, dy, dw, dh);
  requestAnimationFrame(draw);
}
function setAction(name) {
  cur = name; t0 = performance.now();
  [...document.querySelectorAll("#actBar button")].forEach(b => b.classList.toggle("on", b.dataset.n === name));
}
function setState(key) {
  stateKey = key; auto = true;
  document.getElementById("auto").classList.add("on");
  setAction(PET.stateMap[key] || PET.actions[0].name);
  [...document.querySelectorAll("#stateBar button")].forEach(b => b.classList.toggle("on", b.dataset.n === key));
}
STATES.forEach(k => {
  const b = document.createElement("button");
  b.textContent = k; b.dataset.n = k;
  b.onclick = () => setState(k);
  document.getElementById("stateBar").appendChild(b);
});
PET.actions.forEach(a => {
  const b = document.createElement("button");
  b.textContent = a.name + " · " + a.count + "帧"; b.dataset.n = a.name;
  b.onclick = () => { auto = false; document.getElementById("auto").classList.remove("on"); setAction(a.name); };
  document.getElementById("actBar").appendChild(b);
});
document.getElementById("auto").onclick = () => { auto = !auto;
  document.getElementById("auto").classList.toggle("on", auto);
  if (auto) setState(stateKey); };
document.getElementById("theme").onclick = (e) => {
  document.body.classList.toggle("light");
  e.target.textContent = document.body.classList.contains("light") ? "暗色底" : "亮色底";
};
img.onload = () => {
  document.getElementById("meta").textContent =
    "表 " + img.naturalWidth + "×" + img.naturalHeight + " · 每格 " + F + "×" + F +
    " · " + C + " 列 × " + R + " 行 · 基线 " + PET.baseline + " · kind=" + PET.kind;
  document.getElementById("hint").textContent = "暗底看边缘：有白边/彩边就是抠底没过";
  document.getElementById("appear").textContent = APPEAR ? ("外观描述块：" + APPEAR) : "";
  draw();
};
img.src = SHEET;
</script></body></html>
"""


def render_preview(sheet_path, pet, appearance):
    with open(sheet_path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode("ascii")
    name = "-".join(a["name"] for a in pet["actions"])
    return (PREVIEW_TEMPLATE
            .replace("__TITLE__", name)
            .replace("__PET__", json.dumps(pet, ensure_ascii=False))
            .replace("__SHEET__", b64)
            .replace("__APPEAR__", json.dumps(appearance or "", ensure_ascii=False)))


# ── CLI ──────────────────────────────────────────────────────────────────────




def cmd_build(args):
    spec = load_spec(args.spec)
    pet, manifest, files = build(spec, args.out, args.check_only)
    if args.check_only:
        print("[check-only] 全部闸通过（未写任何文件）")
    else:
        print("[ok] sheet=%s (%d 字节 %d×%d)" % (files["sheet"], manifest["output"]["sheetBytes"],
                                                 manifest["output"]["sheetSize"][0], manifest["output"]["sheetSize"][1]))
        print("[ok] pet=%s manifest=%s preview=%s" % (files["pet"], files["manifest"], files["preview"]))
    print("      动作 %d 行、帧 %d 个：%s" % (pet["rows"], sum(a["count"] for a in pet["actions"]),
                                          ", ".join("%s×%d@%dms%s" % (a["name"], a["count"], a["frameMs"],
                                                                    "/once" if a["once"] else "")
                                                    for a in pet["actions"])))
    if args.json:
        print(json.dumps({"pet": pet, "framesTotal": sum(a["count"] for a in pet["actions"]),
                          "sheetBytes": manifest["output"].get("sheetBytes")}, ensure_ascii=False))
    return 0


def main(argv):
    p = argparse.ArgumentParser(prog="pet_sheet.py", description="生图网格图 → 宠物精灵表")
    sub = p.add_subparsers(dest="cmd")

    d = sub.add_parser("doctor", help="检查运行时依赖（Python + Pillow）")
    d.set_defaults(func=cmd_doctor)

    b = sub.add_parser("build", help="切帧拼表并过闸")
    b.add_argument("--spec", required=True, help="job.json（动作表 + 每张来源图）")
    b.add_argument("--out", required=True, help="输出目录")
    b.add_argument("--check-only", action="store_true", help="只跑闸不写文件")
    b.add_argument("--json", action="store_true", help="额外输出一段机器可读 JSON")
    b.set_defaults(func=cmd_build)

    args = p.parse_args(argv)
    if not getattr(args, "func", None):
        p.print_help()
        return 3
    if args.func is cmd_build:
        load_pil()
    try:
        return args.func(args)
    except Reject as r:
        sys.stderr.write("[pet_sheet] 拒收（%s）：%s\n" % (r.code, r.msg))
        return 1
    except Usage as u:
        sys.stderr.write("[pet_sheet] 用法/spec 有问题：%s\n" % u)
        return 3


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit:
        raise
    except KeyboardInterrupt:
        sys.exit(130)
