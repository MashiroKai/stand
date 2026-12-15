#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""make_fixtures.py — 生成 pet_sheet.py 的测试夹具（真 AI 像素 + 纯色底）。

夹具不是画的方块：主体像素全部来自蓝本目录里**真实生图模型产出的猫**（
`C:\\Users\\admin\\.stand\\projects\\desktop-pet-cat\\out_ai\\frames\\*.png`，
20 张 128² RGBA，`build_from_ai.py` 从两张 1024² 白底 4×2 网格切出来的），
只把它们按合同要求的形态重新排布：

  good_idle.png / good_walk.png / good_jump.png / good_sleep.png
      4 列 × 2 行、每格之间有 2px 纯品红分隔带、四周留白 —— 规范输入。
  bad_grid_5x2.png
      实际排成 5 列 × 2 行（spec 会声明 4×2）—— 网格与声明不符。
  bad_bg_gradient.png
      同样的格子，但底色是品红→粉的竖向渐变 + 椭圆投影 —— 底色不纯。
  bad_bg_white.png
      同样的格子，但底色是纯白 —— 不是纯品红/纯绿。
  bad_clipped.png
      第 3 格主体放大到 2.6 倍并被格边裁掉 —— 主体出框（贴格边）。

用法：
    python3 make_fixtures.py [--frames-dir D] [--out D]
"""

import argparse
import os
import sys

try:
    from PIL import Image
except Exception as e:  # noqa: BLE001
    sys.stderr.write("缺少 Pillow：python3 -m pip install --upgrade Pillow（%s）\n" % e)
    raise SystemExit(2)

DEFAULT_FRAMES = os.path.join(
    os.path.expanduser("~"), ".stand", "projects", "desktop-pet-cat", "out_ai", "frames"
)
MAGENTA = (255, 0, 255)

# 每个动作取哪几张真实帧（不足 8 格就循环；用代表帧而不是把 6 张全塞进去，
# 免得把蓝本已存在的「jump 帧穿地面」硬伤混进「规范输入」）
ACTION_FRAMES = {
    "idle": ["idle_00", "idle_01", "idle_02", "idle_03"],
    "walk": ["walk_00", "walk_01", "walk_02", "walk_03"],
    "jump": ["jump_00", "jump_02", "jump_03", "jump_05"],
    "sleep": ["sleep_00", "sleep_01"],
}


def flat_bg(_x, _y, _w, _h):
    return MAGENTA


def gradient_bg(x, y, w, h):
    t = y / float(max(1, h - 1))
    r = 255
    g = int(round(0 + 90 * t))
    b = int(round(255 - 70 * t))
    return (r, g, b)


def load_frame(frames_dir, name):
    path = os.path.join(frames_dir, name + ".png")
    if not os.path.isfile(path):
        raise SystemExit("缺少真实帧：%s（先跑蓝本的 build_from_ai.py，或用 --frames-dir 指定）" % path)
    fr = Image.open(path).convert("RGBA")
    return fr


def paste_clipped(cell, fr, px, py):
    """把 fr 贴进 cell（允许负偏移，超出部分裁掉）—— 用于造「出框」夹具。"""
    sx0, sy0 = max(0, -px), max(0, -py)
    dx0, dy0 = max(0, px), max(0, py)
    w = min(fr.width - sx0, cell.width - dx0)
    h = min(fr.height - sy0, cell.height - dy0)
    if w <= 0 or h <= 0:
        return
    part = fr.crop((sx0, sy0, sx0 + w, sy0 + h))
    cell.alpha_composite(part, (dx0, dy0))


def build_grid(path, frames_dir, names, cols=4, rows=2, cell_w=140, cell_h=140, gutter=2,
               bg_fn=flat_bg, clipped_index=None, clipped_scale=2.6):
    W = cols * cell_w + (cols - 1) * gutter
    H = rows * cell_h + (rows - 1) * gutter
    canvas = Image.new("RGB", (W, H))
    canvas.putdata([bg_fn(x, y, W, H) for y in range(H) for x in range(W)])

    frames = [load_frame(frames_dir, n) for n in names]
    for idx in range(cols * rows):
        r, c = divmod(idx, cols)
        x = c * (cell_w + gutter)
        y = r * (cell_h + gutter)
        fr = frames[idx % len(frames)].copy()
        if clipped_index is not None and idx == clipped_index:
            # 统一放大 2.6 倍后取中间 140×112 的窗口 ⇒ 只被格**左右**边裁掉，
            # 上下留白（否则主体会顶到整张图的外边缘带，先触发「底色不纯」）。
            big = fr.resize((int(fr.width * 2.6), int(fr.height * 2.6)), Image.LANCZOS)
            crop_w, crop_h = min(cell_w, big.width), min(112, big.height)
            sx = (big.width - crop_w) // 2
            sy = (big.height - crop_h) // 2
            clipped = Image.new("RGBA", (cell_w, cell_h), (0, 0, 0, 0))
            clipped.alpha_composite(big.crop((sx, sy, sx + crop_w, sy + crop_h)),
                                    ((cell_w - crop_w) // 2, (cell_h - crop_h) // 2))
            canvas.paste(clipped, (x, y), clipped)
            continue
        cell = Image.new("RGBA", (cell_w, cell_h), (0, 0, 0, 0))
        px = (cell_w - fr.width) // 2
        py = cell_h - fr.height - 8
        paste_clipped(cell, fr, px, py)
        canvas.paste(cell, (x, y), cell)

    canvas.save(path, format="PNG", optimize=True)
    return path, canvas.size


def main(argv):
    ap = argparse.ArgumentParser(description="生成 pet_sheet.py 测试夹具")
    ap.add_argument("--frames-dir", default=DEFAULT_FRAMES)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures"))
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)
    made = []

    for act, names in ACTION_FRAMES.items():
        p = os.path.join(a.out, "good_%s.png" % act)
        _, size = build_grid(p, a.frames_dir, names)
        made.append((p, size, "规范 4×2（品红底 2px 分隔带）"))

    p = os.path.join(a.out, "bad_grid_5x2.png")
    _, size = build_grid(p, a.frames_dir, ACTION_FRAMES["idle"], cols=5, rows=2, cell_w=114, cell_h=140)
    made.append((p, size, "实际 5 列 × 2 行（spec 会声明 4×2）"))

    p = os.path.join(a.out, "bad_bg_gradient.png")
    _, size = build_grid(p, a.frames_dir, ACTION_FRAMES["idle"], bg_fn=gradient_bg)
    made.append((p, size, "底色是品红→粉渐变（不纯）"))

    p = os.path.join(a.out, "bad_bg_white.png")
    _, size = build_grid(p, a.frames_dir, ACTION_FRAMES["idle"], bg_fn=lambda x, y, w, h: (255, 255, 255))
    made.append((p, size, "纯白底（不是纯品红/纯绿）"))

    p = os.path.join(a.out, "bad_clipped.png")
    _, size = build_grid(p, a.frames_dir, ACTION_FRAMES["idle"], clipped_index=2)
    made.append((p, size, "第 3 格主体被格边裁掉（出框）"))

    for path, size, note in made:
        print("%-52s %4dx%-4d  %6d B  %s" % (os.path.basename(path), size[0], size[1],
                                             os.path.getsize(path), note))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
