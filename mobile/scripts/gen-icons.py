#!/usr/bin/env python3
"""Stand mobile shell — launcher icons from the official ink tile (Plan A).

Source of record (committed under mobile/icons/):
  app-icon-ink-1024.png   official site app-icon dark variant (ink tile, rounded alpha)
  foreground-glyph-432.png official white S glyph on transparent (rendered by scripts/render-glyph.mjs)

Outputs:
  android/app/src/main/res/mipmap-*/ic_launcher.png | ic_launcher_round.png | ic_launcher_foreground.png
  ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png  (1024, flattened, NO alpha — iOS requirement)
  www/assets/favicon-64.png | apple-touch-icon-180.png

Usage: python scripts/gen-icons.py   (from mobile/)
"""
from PIL import Image, ImageDraw
import os
import sys

RES = os.path.join(os.path.dirname(__file__), "..", "android", "app", "src", "main", "res")
IOS = os.path.join(os.path.dirname(__file__), "..", "ios", "App", "App", "Assets.xcassets", "AppIcon.appiconset")
WWW = os.path.join(os.path.dirname(__file__), "..", "www", "assets")
ICONS = os.path.join(os.path.dirname(__file__), "..", "icons")

INK = (0, 0, 0)

LAUNCHER = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
FOREGROUND = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}


def circle_mask(size):
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size - 1, size - 1], fill=255)
    return mask


def main():
    tile = Image.open(os.path.join(ICONS, "app-icon-ink-1024.png")).convert("RGBA")
    glyph = Image.open(os.path.join(ICONS, "foreground-glyph-432.png")).convert("RGBA")
    if tile.size != (1024, 1024):
        sys.exit("unexpected tile size %s" % (tile.size,))
    count = 0

    # Android legacy + round launcher icons (tile already carries rounded-corner alpha)
    for dpi, size in LAUNCHER.items():
        d = os.path.join(RES, "mipmap-%s" % dpi)
        os.makedirs(d, exist_ok=True)
        tile.resize((size, size), Image.LANCZOS).save(os.path.join(d, "ic_launcher.png"))
        round_img = tile.resize((size, size), Image.LANCZOS)
        round_img.putalpha(circle_mask(size))
        round_img.save(os.path.join(d, "ic_launcher_round.png"))
        count += 2

    # Android adaptive foreground (transparent glyph) — downscale from the 432 render
    for dpi, size in FOREGROUND.items():
        d = os.path.join(RES, "mipmap-%s" % dpi)
        glyph.resize((size, size), Image.LANCZOS).save(os.path.join(d, "ic_launcher_foreground.png"))
        count += 1

    # iOS 1024: flatten onto ink (no alpha channel allowed)
    os.makedirs(IOS, exist_ok=True)
    base = Image.new("RGB", tile.size, INK)
    base.paste(tile, (0, 0), tile)
    base.save(os.path.join(IOS, "AppIcon-512@2x.png"))
    count += 1

    # Shell page icons
    os.makedirs(WWW, exist_ok=True)
    tile.resize((64, 64), Image.LANCZOS).save(os.path.join(WWW, "favicon-64.png"))
    touch = Image.new("RGB", (180, 180), INK)
    touch.paste(tile.resize((180, 180), Image.LANCZOS), (0, 0), tile.resize((180, 180), Image.LANCZOS))
    touch.save(os.path.join(WWW, "apple-touch-icon-180.png"))
    count += 2

    print("icons written: %d files (mipmap + AppIcon + www)" % count)


if __name__ == "__main__":
    main()
