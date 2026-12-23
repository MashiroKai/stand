#!/usr/bin/env bash
# B-6 桌面原生（macOS）构建 + App 包装配（零依赖：swift build + 手工 bundle 壳）。
# 用法: make-desktop-app.sh [-c debug|release] [out-dir]
# 产物: <out-dir>/StandKitDesktop.app（Contents/MacOS/StandKitDesktop + Info.plist）
# 说明: xcodeproj / 代码签名 / 公证 / dmg = D 系列安装形态批（登记 native/macos/README.md）；
#       arm64 本机构建产物自带 ad-hoc 签名，本机直跑无需额外签名。
set -euo pipefail
cd "$(dirname "$0")/../../ios/StandKit"

CONFIG=debug
while getopts "c:" opt; do
  case "$opt" in
    c) CONFIG="$OPTARG" ;;
    *) exit 2 ;;
  esac
done
shift $((OPTIND - 1))
OUT="${1:-$PWD/.build/desktop-app}"

swift build -c "$CONFIG" --product StandKitDesktop
BIN=".build/$CONFIG/StandKitDesktop"
[ -x "$BIN" ] || { echo "binary missing: $BIN" >&2; exit 1; }

APP="$OUT/StandKitDesktop.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$BIN" "$APP/Contents/MacOS/StandKitDesktop"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>space.mystand.desktop</string>
  <key>CFBundleName</key><string>StandKitDesktop</string>
  <key>CFBundleExecutable</key><string>StandKitDesktop</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>space.mystand.desktop</string>
      <key>CFBundleURLSchemes</key>
      <array><string>stand</string></array>
    </dict>
  </array>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>录制语音输入与录音导入转写需要使用麦克风（B-11 直录面）</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
</dict>
</plist>
PLIST
printf 'APPL????' > "$APP/Contents/PkgInfo"
echo "B6APP $APP"
