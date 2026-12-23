#!/usr/bin/env bash
# 发布批「DMG 先行」：应用图标 .icns 生成（仓内品牌资源 → iconset → icns，零外部依赖）。
# 源图：src/main/resources/web/brand/stand/illustrator/svg/stand-app-icon-light.svg
#   （brand.conf activeLogo=stand-illustrator 档的专用 App 图标 SVG——仓内既有品牌设计
#    资源，512×512 圆角白底黑标；专用 .icns 设计源图仍待作者定稿，见 native/macos/README.md）。
# 链路：SVG --(swift NSImage 直渲，qlmanage 兜底)--> 1024 PNG --(sips)--> iconset 十尺寸
#   --(iconutil)--> StandKitDesktop.icns（make-release-bundle.sh 的打包位）。
# 用法: make-icns.sh <repo-root> [out-icns]
# 产物: <out-icns>（默认 <repo-root>/native/macos/app/StandKitDesktop.icns）
# 读数: RLSICNS renderer=… out=… size=… sha256=…
set -euo pipefail
ROOT="${1:?usage: make-icns.sh <repo-root> [out-icns]}"
OUT="${2:-$ROOT/native/macos/app/StandKitDesktop.icns}"
SRC="$ROOT/src/main/resources/web/brand/stand/illustrator/svg/stand-app-icon-light.svg"
[ -f "$SRC" ] || { echo "icon source missing: $SRC" >&2; exit 1; }
[ -f "$ROOT/native/ios/StandKit/Package.swift" ] || { echo "repo-root looks wrong (native/ios/StandKit missing)" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PNG="$WORK/icon_1024.png"

# SVG → 1024 PNG：Swift NSImage 直渲（macOS 11+ 原生 SVG，确定性尺寸）；失败落 qlmanage 兜底。
cat > "$WORK/render.swift" <<'SWIFT'
import AppKit
let a = CommandLine.arguments
guard a.count >= 4, let img = NSImage(contentsOf: URL(fileURLWithPath: a[1])) else { exit(3) }
let s = Int(a[3])!
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: s, pixelsHigh: s, bitsPerSample: 8,
  samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
  bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
img.draw(in: NSRect(x: 0, y: 0, width: s, height: s), from: .zero, operation: .sourceOver, fraction: 1.0)
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: a[2]))
SWIFT
RENDERER="swift-nsimage"
if ! swift "$WORK/render.swift" "$SRC" "$PNG" 1024 2>"$WORK/render.err" || [ ! -s "$PNG" ]; then
  RENDERER="qlmanage-fallback"
  qlmanage -t -s 1024 -o "$WORK" "$SRC" >/dev/null 2>&1
  mv "$WORK/$(basename "$SRC").png" "$PNG"
fi
[ -s "$PNG" ] || { echo "icon render failed" >&2; exit 1; }
W=$(sips -g pixelWidth "$PNG" | awk '/pixelWidth/{print $2}')
[ "${W:-0}" -ge 512 ] || { echo "rendered icon too small: ${W:-?} (need >=512)" >&2; exit 1; }

ICONSET="$WORK/StandKitDesktop.iconset"
mkdir -p "$ICONSET"
for spec in "16 icon_16x16" "32 icon_16x16@2x" "32 icon_32x32" "64 icon_32x32@2x" \
            "128 icon_128x128" "256 icon_128x128@2x" "256 icon_256x256" "512 icon_256x256@2x" \
            "512 icon_512x512" "1024 icon_512x512@2x"; do
  set -- $spec
  sips -z "$1" "$1" "$PNG" --out "$ICONSET/$2.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$OUT"

echo "RLSICNS renderer=$RENDERER src=stand-app-icon-light.svg out=$OUT size=$(stat -f '%z' "$OUT") sha256=$(shasum -a 256 "$OUT" | cut -d' ' -f1)"
