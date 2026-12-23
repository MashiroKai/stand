#!/usr/bin/env bash
# B-7 桌面打包形态：发布 .app 装配管线（零依赖：python3 + xcodebuild + PlistBuddy + codesign）。
#   ① make-xcodeproj.py 生成工程 → ② xcodebuild Release 构建 → ③ PlistBuddy 版本戳
#   → ④ ad-hoc codesign（hardened runtime + entitlements）→ ⑤ codesign 校验读数。
#
# 用法: make-release-bundle.sh [-v <marketing>] [-b <build>] [-c Debug|Release] [-o <out-dir>]
# 产物: <out-dir>/StandKitDesktop.app（默认 out = native/macos/.build/release-app）
# 说明: Developer ID 签名/公证（--sign <identity> / notarytool）需作者证书面 =
#       NOT-RUN（native/macos/README.md）；本脚本 ad-hoc 产物本机可跑、分发免证
#       目标由 dmg + Sparkle 通道承接（公证据后 = 后续批）。
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"   # native/macos

VER="0.1.0"; BUILD="1"; CONFIG="Release"; OUT="$ROOT/.build/release-app"
while getopts "v:b:c:o:" opt; do
  case "$opt" in
    v) VER="$OPTARG" ;;
    b) BUILD="$OPTARG" ;;
    c) CONFIG="$OPTARG" ;;
    o) OUT="$OPTARG" ;;
    *) exit 2 ;;
  esac
done

echo "== ① 生成 xcodeproj =="
python3 scripts/make-xcodeproj.py "$ROOT/project"

echo "== ② xcodebuild $CONFIG =="
xcodebuild -project "$ROOT/project/StandKit.xcodeproj" \
  -scheme StandKitDesktop -configuration "$CONFIG" \
  -derivedDataPath "$ROOT/.build/xcode" build

APP_SRC="$ROOT/.build/xcode/Build/Products/$CONFIG/StandKitDesktop.app"
[ -d "$APP_SRC" ] || { echo "app missing: $APP_SRC" >&2; exit 1; }

APP="$OUT/StandKitDesktop.app"
rm -rf "$OUT"; mkdir -p "$OUT"; cp -R "$APP_SRC" "$APP"

echo "== ③ 版本戳 $VER ($BUILD) =="
PLIST="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VER" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD" "$PLIST"

echo "== ③b 应用图标（仓内品牌 icns 在位即打包，缺省不阻塞）=="
ICNS="$ROOT/app/StandKitDesktop.icns"
if [ -f "$ICNS" ]; then
  mkdir -p "$APP/Contents/Resources"
  cp "$ICNS" "$APP/Contents/Resources/StandKitDesktop.icns"
  /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string StandKitDesktop" "$PLIST" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Set :CFBundleIconFile StandKitDesktop" "$PLIST"
  echo "RLSICON icns=packed size=$(stat -f '%z' "$ICNS")"
else
  echo "RLSICON icns=absent（无图标资源走系统默认面；生成见 scripts/make-icns.sh）"
fi

echo "== ④ ad-hoc codesign（hardened runtime + entitlements）=="
codesign --force --sign - --options runtime \
  --entitlements "$ROOT/app/StandKitDesktop.entitlements" "$APP"

echo "== ⑤ 校验读数 =="
codesign --verify --strict "$APP" && echo "B7SIGN codesign-verify=OK"
codesign -dv "$APP" 2>&1 | grep -E "Identifier=|Signature|flags" || true
# Gatekeeper 评估（无 Developer ID/公证 = rejected 为预期读数，非失败）
SPCTL=$(spctl -a -t exec -vv "$APP" 2>&1 || true)
echo "B7SPCTL $SPCTL"

echo "B7APP $APP version=$VER build=$BUILD config=$CONFIG"
