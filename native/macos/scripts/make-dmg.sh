#!/usr/bin/env bash
# B-7 桌面打包形态：dmg 制作 + 挂载验证（零依赖：hdiutil）。
#   UDZO 压缩镜像，staging 含 .app + /Applications 符号链接（拖拽安装形态）；
#   只读挂载回验 app 在位 + 签名仍有效（dmg 打包不破坏 ad-hoc 签名）。
#
# 用法: make-dmg.sh [-v <marketing>] <StandKitDesktop.app> [out-dir]
# 产物: <out-dir>/stand-desktop-<ver>-mac.dmg
#       （文件名形合 scripts/publish-update.py --desktop-mac 的
#       DESKTOP_FILE_RE「stand desktop <点分版本>」命名约定）
set -euo pipefail
VER="0.1.0"
while getopts "v:" opt; do
  case "$opt" in
    v) VER="$OPTARG" ;;
    *) exit 2 ;;
  esac
done
shift $((OPTIND - 1))
APP="${1:?usage: make-dmg.sh [-v ver] <StandKitDesktop.app> [out-dir]}"
OUT="${2:-$(dirname "$APP")}"

APP="$(cd "$(dirname "$APP")" && pwd)/$(basename "$APP")"
[ -d "$APP" ] || { echo "app missing: $APP" >&2; exit 1; }

DMG="$OUT/stand-desktop-$VER-mac.dmg"
mkdir -p "$OUT"
STAGING="$OUT/.dmg-staging"
rm -rf "$STAGING" "$DMG"
mkdir -p "$STAGING"
cp -R "$APP" "$STAGING/"
ln -s /Applications "$STAGING/Applications"

echo "== hdiutil create（UDZO）=="
hdiutil create -volname "Stand Desktop" -srcfolder "$STAGING" -ov -format UDZO "$DMG"

echo "== 挂载回验 =="
MNT="$OUT/.dmg-mount"
rm -rf "$MNT"; mkdir -p "$MNT"
hdiutil attach "$DMG" -readonly -nobrowse -mountpoint "$MNT" >/dev/null
[ -d "$MNT/StandKitDesktop.app" ] || { echo "mounted dmg missing app" >&2; hdiutil detach "$MNT"; exit 1; }
codesign --verify --strict "$MNT/StandKitDesktop.app" && echo "B7DMG-SIGN mounted-app codesign-verify=OK"
hdiutil detach "$MNT" >/dev/null
rm -rf "$STAGING" "$MNT"

SIZE=$(stat -f '%z' "$DMG")
SHA=$(shasum -a 256 "$DMG" | cut -d' ' -f1)
echo "B7DMG $DMG sizeBytes=$SIZE"
echo "B7DMG-SHA256 $SHA"
echo "（对账面：publish-update.py --desktop-mac $DMG 读取同源 sha256/sizeBytes）"
