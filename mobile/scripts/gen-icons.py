#!/usr/bin/env python3
"""Stand mobile shell — placeholder launcher icon generator (Stage 2M).

Overwrites the Capacitor template's default Capacitor-logo mipmaps with a
Stand placeholder: deep-blue rounded square (legacy), same glyph centered on a
transparent canvas (adaptive foreground). Re-run after `cap add android` or
after changing the design.

Usage: python scripts/gen-icons.py  (from mobile/)
"""
from PIL import Image, ImageDraw, ImageFont
import os
import sys

RES = os.path.join(os.path.dirname(__file__), "..", "android", "app", "src", "main", "res")

# dpi -> launcher size (48dp base)
LAUNCHER = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
# adaptive foreground canvas is 108dp base
FOREGROUND = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}

TOP = (37, 99, 235)      # #2563EB
BOTTOM = (30, 58, 138)   # #1E3A8A
INK = (255, 255, 255)

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\seguisb.ttf",
]


def load_font(px):
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            return ImageFont.truetype(path, px)
    return ImageFont.load_default()


def gradient(size):
    """Vertical gradient TOP->BOTTOM rendered at size x size."""
    col = Image.new("RGB", (1, size))
    d = ImageDraw.Draw(col)
    for y in range(size):
        t = y / max(1, size - 1)
        d.point((0, y), fill=tuple(int(a + (b - a) * t) for a, b in zip(TOP, BOTTOM)))
    return col.resize((size, size))


def glyph_font(px):
    return load_font(int(px * 0.62))


def draw_glyph(canvas, font_px, box_w, box_h):
    font = glyph_font(font_px)
    text = "S"
    bbox = canvas.draw.textbbox((0, 0), text, font=font)
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    x = (box_w - w) / 2 - bbox[0]
    y = (box_h - h) / 2 - bbox[1]
    canvas.draw.text((x, y), text, font=font, fill=INK)


class Canvas:
    def __init__(self, img):
        self.img = img
        self.draw = ImageDraw.Draw(img)


def make_launcher(size):
    img = gradient(size).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.22), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    c = Canvas(out)
    draw_glyph(c, size, size, size)
    return out


def make_round(size):
    img = gradient(size).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size - 1, size - 1], fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    c = Canvas(out)
    draw_glyph(c, size, size, size)
    return out


def make_foreground(size):
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    c = Canvas(out)
    # adaptive safe zone: glyph fits within the middle ~61%; keep it at ~40%
    draw_glyph(c, size * 0.40 * (1 / 0.62), size, size)
    return out


def main():
    if not os.path.isdir(RES):
        sys.exit("res dir not found: %s (run `npx cap add android` first)" % RES)
    count = 0
    for dpi, size in LAUNCHER.items():
        d = os.path.join(RES, "mipmap-%s" % dpi)
        os.makedirs(d, exist_ok=True)
        make_launcher(size).save(os.path.join(d, "ic_launcher.png"))
        make_round(size).save(os.path.join(d, "ic_launcher_round.png"))
        count += 2
    for dpi, size in FOREGROUND.items():
        d = os.path.join(RES, "mipmap-%s" % dpi)
        make_foreground(size).save(os.path.join(d, "ic_launcher_foreground.png"))
        count += 1
    print("icons written: %d files under %s" % (count, RES))


if __name__ == "__main__":
    main()
