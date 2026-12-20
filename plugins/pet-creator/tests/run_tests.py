#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""run_tests.py — pet-creator 切帧管线回归（真图夹具 + 三类坏输入）。

    python3 make_fixtures.py          # 先生成夹具（真 AI 像素 + 纯色底）
    python3 run_tests.py [--work DIR]

每条用例都落 `<work>/<case>/{stdout,stderr}.log` + 产物目录，供交付对账。
退出码：0 全绿；1 有用例失败。
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(os.path.dirname(HERE), "scripts", "pet_sheet.py")
FIXTURES = os.path.join(HERE, "fixtures")
GOOD = ["idle", "walk", "jump", "sleep"]

CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def action(name, fixture, count=8, frame_ms=400, once=False):
    return {
        "name": name,
        "grid": {"cols": 4, "rows": 2},
        "count": count,
        "frameMs": frame_ms,
        "once": once,
        "source": {
            "path": os.path.join(FIXTURES, fixture),
            "prompt": "4x2 sprite grid of one cream kitten, %s; every cell separated by a 2px pure magenta band, "
                      "flat #FF00FF background, subject never uses magenta" % name,
            "provider": "fixture-imagegen",
            "model": "ai-original (desktop-pet-cat build_from_ai)",
            "generatedAt": "2026-12-14T12:15:00+08:00",
        },
    }


def good_spec():
    acts = [
        action("idle", "good_idle.png", 8, 400, False),
        action("walk", "good_walk.png", 8, 120, False),
        action("jump", "good_jump.png", 8, 90, True),
        action("sleep", "good_sleep.png", 8, 600, False),
    ]
    return {
        "version": 1,
        "kind": "pet",
        "frameSize": 128,
        "appearance": "奶白短毛小猫：圆脸、粉色内耳与腮红、黑豆眼、粗描边平涂插画风；四肢短、尾巴不明显。",
        "actions": acts,
        "stateMap": {
            "idle": "idle", "listening": "idle", "processing": "walk", "nebula-busy": "jump",
            "bg-agents": "walk", "frozen": "sleep", "frozen-error": "sleep", "mic-error": "sleep",
            "offline": "idle",
        },
    }


def run(work, name, spec, extra=None):
    """跑一次 build，返回 (rc, stdout, stderr, outdir)。"""
    d = os.path.join(work, name)
    os.makedirs(d, exist_ok=True)
    spec_path = os.path.join(d, "job.json")
    with open(spec_path, "w", encoding="utf-8") as f:
        json.dump(spec, f, ensure_ascii=False, indent=2)
    out = os.path.join(d, "out")
    cmd = [sys.executable, SCRIPT, "build", "--spec", spec_path, "--out", out] + (extra or [])
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    with open(os.path.join(d, "stdout.log"), "w", encoding="utf-8") as f:
        f.write(p.stdout or "")
    with open(os.path.join(d, "stderr.log"), "w", encoding="utf-8") as f:
        f.write(p.stderr or "")
    return p.returncode, p.stdout or "", p.stderr or "", out


FAILS = []


def check(name, cond, detail=""):
    if cond:
        print("    ✓ %s" % name)
    else:
        print("    ✗ %s %s" % (name, detail))
        FAILS.append("%s: %s" % (name, detail))


def expect_reject(work, name, spec, code, needles):
    rc, out, err, _ = run(work, name, spec)
    print("  %s → rc=%d" % (name, rc))
    check("%s 非零退出" % name, rc == 1, "rc=%d" % rc)
    check("%s 机器码 %s" % (name, code), code in err, err[:200])
    for n in needles:
        check("%s 含「%s」" % (name, n), n in err, err[:300])
    return err


@case
def t0_doctor(work):
    print("\n[T0] 运行时依赖自检")
    p = subprocess.run([sys.executable, SCRIPT, "doctor"], capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    print("  doctor → rc=%d %s" % (p.returncode, (p.stdout or "").strip()))
    check("doctor 退出 0", p.returncode == 0, p.stderr[:200])
    check("doctor 报出 Pillow", "Pillow" in (p.stdout or ""), p.stdout)


@case
def t1_good(work):
    print("\n[T1] 规范 4×2 真图 → 全流程（4 动作 × 8 帧）")
    rc, out, err, outdir = run(work, "good", good_spec())
    print("  %s" % (out.strip().replace("\n", "\n  ") or err.strip()))
    check("退出 0", rc == 0, err[:300])
    for f in ("sheet.png", "static.png", "pet.json", "manifest.json", "preview.html"):
        check("产物 %s" % f, os.path.isfile(os.path.join(outdir, f)))
    pet = json.load(open(os.path.join(outdir, "pet.json"), encoding="utf-8"))
    man = json.load(open(os.path.join(outdir, "manifest.json"), encoding="utf-8"))
    check("4 个动作", len(pet["actions"]) == 4, str(len(pet["actions"])))
    check("没有 version 键（版本只留 manifest）", "version" not in pet, str(sorted(pet)))
    check("字段 = kind/frameSize/baseline/cols/rows/actions/stateMap",
          sorted(pet) == ["actions", "baseline", "cols", "frameSize", "kind", "rows", "stateMap"], str(sorted(pet)))
    check("8 列 × 4 行", pet["cols"] == 8 and pet["rows"] == 4, "%s×%s" % (pet["cols"], pet["rows"]))
    check("帧数齐备 32", sum(a["count"] for a in pet["actions"]) == 32)
    check("九态映射齐全", len(pet["stateMap"]) == 9, str(len(pet["stateMap"])))
    check("baseline=124（脚底贴帧底 4px 安全边）", pet["baseline"] == 124, str(pet.get("baseline")))
    check("frameSize=128", pet["frameSize"] == 128, str(pet.get("frameSize")))
    sheet_bytes = os.path.getsize(os.path.join(outdir, "sheet.png"))
    check("sheet ≤ 4MB", sheet_bytes <= 4 * 1024 * 1024, "%d" % sheet_bytes)
    print("    sheet.png %d 字节 %s" % (sheet_bytes, man["output"]["sheetSize"]))
    static_bytes = os.path.getsize(os.path.join(outdir, "static.png"))
    check("static.png ≤ 4MB 且为单帧", static_bytes > 0 and static_bytes <= 4 * 1024 * 1024, "%d" % static_bytes)
    check("static.png 是正方形（单帧边长 = frameSize）",
          man["output"].get("staticSize") == [pet["frameSize"], pet["frameSize"]],
          str(man["output"].get("staticSize")))
    check("static.png 取 idle 首帧", man["output"].get("staticAction") == "idle",
          str(man["output"].get("staticAction")))
    for a in man["actions"]:
        g = a["gates"]
        ok_ink = all(0.02 <= v <= 0.85 for v in g["inkRatios"])
        check("%s 墨量比全部在区间内（%d 帧）" % (a["action"]["name"], len(g["inkRatios"])), ok_ink,
              str(g["inkRatios"]))
        check("%s 网格实测=声明" % a["action"]["name"],
              a["source"]["grid"]["detected"] == a["source"]["grid"]["declared"],
              str(a["source"]["grid"]))
        check("%s 无格边贴边" % a["action"]["name"],
              all(c["edgeHotRatio"] == 0 for c in a["cells"]), str([c["edgeHotRatio"] for c in a["cells"]]))
        check("%s 质心抖动 %.1f%% ≤ 6%%" % (a["action"]["name"], g["centerJitter"] * 100),
              g["centerJitter"] <= 0.06, str(g["centerJitter"]))
    # 半透明边缘真的留住了（抠底不是二值 mask）
    semi = sum(c["semiPixels"] for a in man["actions"] for c in a["cells"])
    check("保留半透明边缘像素（%d 个）" % semi, semi > 0)
    check("preview 内嵌 base64 表", "data:image/png;base64," in
          open(os.path.join(outdir, "preview.html"), encoding="utf-8").read())
    return outdir


@case
def t2_check_only(work):
    print("\n[T2] --check-only 只跑闸、不落文件")
    rc, out, err, outdir = run(work, "check_only", good_spec(), ["--check-only"])
    print("  rc=%d %s" % (rc, out.strip()))
    check("退出 0", rc == 0, err[:300])
    check("没有写 sheet.png", not os.path.exists(os.path.join(outdir, "sheet.png")))


@case
def t3_grid_mismatch(work):
    print("\n[T3] 坏输入 ①：网格与声明不符（留白错位 → 实际 5 列）")
    spec = good_spec()
    spec["actions"] = [action("idle", "bad_grid_5x2.png")]
    spec["stateMap"] = {"idle": "idle"}
    expect_reject(work, "bad_grid", spec, "GRID_MISMATCH",
                  ["网格检测失败", "实测 5 列", "期望 4 列"])


@case
def t4_bg_impure(work):
    print("\n[T4] 坏输入 ②：底色不纯（渐变/投影底）")
    spec = good_spec()
    spec["actions"] = [action("idle", "bad_bg_gradient.png")]
    spec["stateMap"] = {"idle": "idle"}
    expect_reject(work, "bad_bg", spec, "BG_IMPURE", ["底色不纯"])


@case
def t5_clipped(work):
    print("\n[T5] 坏输入 ③：主体出框（第 3 格主体放大 2.6 倍，装不进 128 帧）")
    spec = good_spec()
    spec["actions"] = [action("idle", "bad_clipped.png")]
    spec["stateMap"] = {"idle": "idle"}
    expect_reject(work, "bad_clipped", spec, "FRAME_OVERFLOW",
                  ["主体出框", "第 3 帧", "帧宽 128"])


@case
def t6_white_bg(work):
    print("\n[T6] 坏输入 ④：纯白底（不是纯品红/纯绿）")
    spec = good_spec()
    spec["actions"] = [action("idle", "bad_bg_white.png")]
    spec["stateMap"] = {"idle": "idle"}
    expect_reject(work, "bad_white", spec, "BG_NOT_CHROMA", ["底色不是纯品红"])


@case
def t7_real_ai_source(work):
    """蓝本目录里那张**真实生图原图**（白底 4×2、1024²）—— 同一道闸必须拒绝它。"""
    print("\n[T7] 真实生图原图（白底）也必须被拒 —— 直指蓝本的白底抠图路线")
    real = os.path.join(os.path.expanduser("~"), ".stand", "imagegen", "img-99e0a21c.png")
    if not os.path.isfile(real):
        print("  （跳过：%s 不在本机）" % real)
        return
    spec = good_spec()
    a = action("idle", "bad_bg_white.png", 8, 400)
    a["source"]["path"] = real
    spec["actions"] = [a]
    spec["stateMap"] = {"idle": "idle"}
    expect_reject(work, "real_white", spec, "BG_NOT_CHROMA", ["底色不是纯品红"])


@case
def t8_spec_bad_statemap(work):
    print("\n[T8] spec 校验：stateMap 指向不存在的动作 → 用法错（rc 3）")
    spec = good_spec()
    spec["stateMap"]["idle"] = "nope"
    rc, out, err, _ = run(work, "bad_spec", spec)
    print("  rc=%d" % rc)
    check("退出 3", rc == 3, "rc=%d %s" % (rc, err[:200]))
    check("说明原因", "不是 spec 里声明过的动作名" in err, err[:200])


@case
def t9_state_per_state_default(work):
    """逐态对照：spec 不写 stateMap 时，默认给「已声明的同名状态」1:1 映射（缺态不出现）。"""
    print("\n[T9] 逐态对照：没写 stateMap → 默认按同名动作 1:1 映射")
    spec = good_spec()
    spec["actions"] = [
        action("idle", "good_idle.png", 8, 400, False),
        action("listening", "good_walk.png", 8, 200, False),
        action("processing", "good_jump.png", 8, 220, False),
    ]
    spec.pop("stateMap")
    rc, out, err, outdir = run(work, "per_state_default", spec)
    print("  rc=%d" % rc)
    check("退出 0", rc == 0, err[:300])
    pet = json.load(open(os.path.join(outdir, "pet.json"), encoding="utf-8"))
    check("stateMap 只含已声明状态",
          pet["stateMap"] == {"idle": "idle", "listening": "listening", "processing": "processing"},
          str(pet["stateMap"]))
    check("没有把没画的状态写进去（offline 不在）", "offline" not in pet["stateMap"], str(pet["stateMap"]))

    # 旧口径（idle/walk/jump/sleep）没写 stateMap 时仍按 LEGACY_STATE_MAP 兜底
    spec2 = good_spec()
    spec2.pop("stateMap")
    rc2, _o, err2, outdir2 = run(work, "legacy_default", spec2)
    pet2 = json.load(open(os.path.join(outdir2, "pet.json"), encoding="utf-8")) if rc2 == 0 else {}
    check("旧动作集仍可用（legacy 回落）",
          rc2 == 0 and pet2.get("stateMap", {}).get("processing") == "walk", err2[:200] or str(pet2.get("stateMap")))


@case
def t10_noisy_offchroma_bg(work):
    """真实生图口径：底色不满溢（(0,195,0)）+ 抖动噪点 → 仍可抠，且不留半透雾。"""
    print("\n[T10] 真实生图口径：底色 #00C300 + ±12 噪点 → 过闸且抠干净")
    try:
        from PIL import Image
    except Exception as e:  # noqa: BLE001
        check("Pillow 可用", False, str(e))
        return
    src = Image.open(os.path.join(FIXTURES, "good_idle.png")).convert("RGB")
    w, h = src.size
    px = src.load()
    out_img = Image.new("RGB", (w, h))
    opx = out_img.load()
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if max(abs(r - 255), abs(g), abs(b - 255)) <= 40:   # 原底 → 不满溢的绿 + 噪声
                n = ((x * 13 + y * 7) % 25) - 12
                opx[x, y] = (max(0, min(255, n)), max(0, min(255, 195 + n)), 0)
            else:
                opx[x, y] = (r, g, b)
    d = os.path.join(work, "noisy_green")
    os.makedirs(d, exist_ok=True)
    img_path = os.path.join(d, "noisy_green_idle.png")
    out_img.save(img_path)
    spec = good_spec()
    a = action("idle", "good_idle.png", 8, 400)
    a["source"]["path"] = img_path
    spec["actions"] = [a]
    spec["stateMap"] = {"idle": "idle"}
    rc, out, err, outdir = run(work, "noisy_green_run", spec)
    print("  rc=%d %s" % (rc, (out.strip() or err.strip())[:200]))
    check("退出 0", rc == 0, err[:300])
    if rc != 0:
        return
    man = json.load(open(os.path.join(outdir, "manifest.json"), encoding="utf-8"))
    a0 = man["actions"][0]
    c0 = a0["cells"][0]
    check("识别为绿底", a0["source"]["bgChroma"] == "green", str(a0["source"].get("bgChroma")))
    check("记录了 spill 强度（≥120）", a0["source"].get("bgSpill", 0) >= 120, str(a0["source"].get("bgSpill")))
    check("spill 分母按实测底色归一（不是死 255）", c0.get("spillRefRaw", 0) < 240, str(c0.get("spillRefRaw")))
    check("格边 alpha 为 0（没留半透底雾）", c0["edgeAlphaMax"] == 0, str(c0["edgeAlphaMax"]))
    check("半透明占比低（<8%）", c0["semiRatio"] < 0.08, str(c0["semiRatio"]))
    check("裁剪到了主体框（不是整格）", c0["trim"] != c0["box"], "%s vs %s" % (c0["trim"], c0["box"]))


@case
def t11_skill_interpreter_literals(work):
    """(d) SKILL 正文：不再写死 python3 的后续命令，也不再出现 $PY 变量写法。"""
    print("\n[T11] SKILL 正文：解释器一律字面路径（写死 python3 / $PY 都清零）")
    p = os.path.join(os.path.dirname(HERE), "skills", "pet-creator", "SKILL.md")
    skill = open(p, encoding="utf-8").read()
    check("没有 python3 \"$PET_ROOT 的写死命令", 'python3 "$PET_ROOT' not in skill)
    check("没有 python3 $PET_ROOT 的写死命令", "python3 $PET_ROOT" not in skill)
    check("没有 $PY 变量写法", re.search(r"\$PY\b", skill) is None,
          str(re.findall(r".{0,20}\$PY.{0,20}", skill))[:200])
    check("后续命令用 <PET_EXE> 字面路径（≥5 处）", skill.count('"<PET_EXE>"') >= 5, str(skill.count('"<PET_EXE>"')))
    check("第 0 步选解释器是两段式（先 PIL 后裸版本）",
          skill.count("import sys, PIL") == 1 and skill.count("PICK=") >= 3)
    check("第 0 步会打印「当前解释器：」", "当前解释器：" in skill)


@case
def t12_dep_hint_uses_current_interpreter(work):
    """(a) pet_sheet.py 的 DEP_HINT：安装命令 == 当前解释器（sys.executable）自己的路径。"""
    print("\n[T12] 缺 Pillow 的 DEP_HINT 用当前解释器自己的可执行文件（带引号）")
    shadow = os.path.join(work, "shadow_pil2")
    os.makedirs(os.path.join(shadow, "PIL"), exist_ok=True)
    with open(os.path.join(shadow, "PIL", "__init__.py"), "w", encoding="utf-8") as f:
        f.write("raise ImportError('shadowed')\n")
    env = dict(os.environ)
    env["PYTHONPATH"] = shadow + os.pathsep + env.get("PYTHONPATH", "")
    p = subprocess.run([sys.executable, SCRIPT, "doctor"], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", env=env)
    err = p.stderr or ""
    print("  rc=%d stderr 前两行: %s" % (p.returncode, " / ".join(err.strip().splitlines()[:2])))
    check("缺 Pillow 退出 2", p.returncode == 2, "rc=%d" % p.returncode)
    want = '"%s" -m pip install pillow' % sys.executable
    check("装法命令里的路径 == sys.executable", want in err, err[:300])
    check("另有备选（OS 默认拼法）", "备选" in err and ("py -m pip install pillow" in err or "python3 -m pip install pillow" in err))


def main(argv):
    ap = argparse.ArgumentParser()
    # 缺省工作目录放**系统临时目录**并在收尾删掉：跑测试不许在仓库里留任何未跟踪目录
    # （2026-12-15 验收反馈：默认 .work/ 会污染 git status）。要留证就显式给 --work。
    ap.add_argument("--work", help="产物目录（缺省 = 系统临时目录，跑完自动删）")
    ap.add_argument("--keep", action="store_true", help="与缺省临时目录搭配时保留产物")
    a = ap.parse_args(argv)
    ephemeral = a.work is None
    work = a.work or tempfile.mkdtemp(prefix="pet-creator-tests-")
    os.makedirs(work, exist_ok=True)
    try:
        if not os.path.isdir(FIXTURES) or not os.listdir(FIXTURES):
            sys.stderr.write("夹具缺失：先跑 `python3 make_fixtures.py`\n")
            return 1
        print("work=%s%s\nfixtures=%s" % (work, "（临时，跑完删）" if ephemeral and not a.keep else "", FIXTURES))
        for fn in CASES:
            fn(work)
        print("\n=== %s ===" % ("全部通过" if not FAILS else "失败 %d 项" % len(FAILS)))
        for f in FAILS:
            print("  - %s" % f)
        return 0 if not FAILS else 1
    finally:
        if ephemeral and not a.keep:
            shutil.rmtree(work, ignore_errors=True)
            print("已清理临时产物目录（仓库内不留痕）")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
