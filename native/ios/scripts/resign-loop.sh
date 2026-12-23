#!/bin/bash
# resign-loop.sh — Stand 原生 iOS App 免费签名 7 天重签循环（B-5 批，裁定④）。
#
# 免费个人团队签名的 IPA/开发签 App 有效期 7 天，到期 App 拒启——本脚本把
# 「重编译 → 重签 → 装机 → 归档 → 到期看板 → 回滚」循环脚本化。上一枚安装
# 成功的档案永远保留（GOOD 指针），新一轮安装失败不动它，随时可回滚重装。
#
# 用法（在 Mac 上，本脚本隶属仓库 native/ios/scripts/）:
#   ./resign-loop.sh cycle       # 全循环：build → archive → install → 标 GOOD
#   ./resign-loop.sh status      # 到期看板：最近档案 + 描述文件到期读数 + 设备在位
#   ./resign-loop.sh rollback    # 回滚：重装最近 GOOD 档案（不改动它）
#   ./resign-loop.sh build-only  # 仅编译腿（无签名/无设备；CI/链路探活）
#
# 环境变量（皆可缺席，缺席时逐条降级）:
#   STANDKIT_TEAM_ID       Apple Developer Team ID（免费个人团队即可）。
#                          缺席 = 从 codesigning 身份自动探测（取第一个
#                          "Apple Development: … (<TEAMID>)"）。
#   STANDKIT_DEVICE_UDID   真机 UDID（xcrun devicectl list devices 查看）。
#                          cycle 需要；缺席 = cycle 在 install 腿如实失败并
#                          指路（档案照常归档，GOOD 不动）。
#   STANDKIT_CONFIG        Debug（默认）| Release
#   STANDKIT_PROFILE_PLAIN=1  测试钩子：embedded.mobileprovision 按裸 plist 读
#                          （无 security cms SMIME 解码；仅测试面用，生产勿开）
#
# 档案布局（native/ios/.sign-archive/，git 忽略）:
#   <UTCts>/app/          编译产物 .app（含 embedded.mobileprovision）
#   <UTCts>/meta.json     {ts, version, build, profileExpiry, install: ok|never|failed}
#   GOOD                  文本文件 = 最近一次安装成功档案的 <UTCts>
#
# 7 天循环纪律（真机日常）:
#   · 每天/每两天跑一次 ./resign-loop.sh status —— 剩余 <2 天就跑 cycle；
#   · cycle 成功 = 新档案 GOOD；失败（编译/签名/装机任一腿）= GOOD 不动，
#     设备上的旧 App 到期前仍可跑，修复后重跑 cycle；
#   · 设备上 App 已被系统判过期时：cycle 重装即续命（同 bundle id 覆盖装，
#     本地数据 Documents/ 不丢——覆盖安装不清数据）。
#
# 前置（一次性）: Xcode 登录 Apple ID（Settings > Accounts），免费个人团队
# 在账即有 "Apple Development" 签名身份；首次 -allowProvisioningUpdates 会
# 自动注册设备 + 生成通配描述文件（需 Xcode 在线）。
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"          # native/ios
PROJ="$ROOT/StandKitApp/StandKitApp.xcodeproj"
ARCHIVE="$ROOT/.sign-archive"
CONFIG="${STANDKIT_CONFIG:-Debug}"
UDID="${STANDKIT_DEVICE_UDID:-}"

say() { printf '%s\n' "$*"; }
fail() { printf '[FAIL] %s\n' "$*" >&2; exit 1; }

detect_team() {
  if [ -n "${STANDKIT_TEAM_ID:-}" ]; then printf '%s' "$STANDKIT_TEAM_ID"; return 0; fi
  security find-identity -v -p codesigning 2>/dev/null \
    | sed -n 's/.*Apple Development[^()]*([A-Z0-9]*)$/\1/p' >/dev/null 2>&1 || true
  security find-identity -v -p codesigning 2>/dev/null \
    | sed -n 's/.*Apple Development[^(]*(\([A-Z0-9]\{10\}\)).*/\1/p' | head -1
}

profile_expiry() {  # $1 = embedded.mobileprovision 路径 → ExpirationDate（裸读测试钩子见头注）
  if [ "${STANDKIT_PROFILE_PLAIN:-0}" = "1" ]; then
    plutil -extract ExpirationDate raw -o - "$1" 2>/dev/null || echo ""
  else
    security cms -D -i "$1" 2>/dev/null | plutil -extract ExpirationDate raw -o - - 2>/dev/null || echo ""
  fi
}

plist_value() {  # $1 = app path, $2 = key
  /usr/libexec/PlistBuddy -c "Print :$2" "$1/Info.plist" 2>/dev/null || echo ""
}

build_app() {  # → 编译产物 .app 路径（stdout）
  local team; team="$(detect_team || true)"
  if [ -z "$team" ] && [ "$1" != "unsigned" ]; then
    fail "未探测到签名身份/Team ID——Xcode 登录 Apple ID 后重试，或设 STANDKIT_TEAM_ID"
  fi
  local dd="$ROOT/.sign-dd"
  local args=( -project "$PROJ" -scheme StandKitApp -configuration "$CONFIG"
               -destination 'generic/platform=iOS' -derivedDataPath "$dd" )
  if [ "$1" = "unsigned" ]; then
    args+=( CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO )
    say "[i] build-only（无签名编译腿）"
  else
    args+=( DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates )
    say "[i] build（team=$team config=$CONFIG 自动描述文件）"
  fi
  xcodebuild "${args[@]}" build >/tmp/standkit-resign-build.log 2>&1 || {
    tail -30 /tmp/standkit-resign-build.log >&2
    fail "xcodebuild 失败（日志 /tmp/standkit-resign-build.log）"
  }
  say "[ok] build → /tmp/standkit-resign-build.log"
  printf '%s' "$dd/Build/Products/${CONFIG}-iphoneos/StandKitApp.app"
}

archive_app() {  # $1 = .app 路径 → 打印档案目录
  local app="$1" ts; ts="$(date -u +%Y%m%dT%H%M%SZ)"
  local dir="$ARCHIVE/$ts"
  mkdir -p "$dir"
  cp -R "$app" "$dir/app"
  local ver build expiry
  ver="$(plist_value "$dir/app" CFBundleShortVersionString)"
  build="$(plist_value "$dir/app" CFBundleVersion)"
  expiry="$(profile_expiry "$dir/app/embedded.mobileprovision" || true)"
  cat > "$dir/meta.json" <<EOF
{"ts": "$ts", "version": "$ver", "build": "$build", "profileExpiry": "$expiry", "install": "never"}
EOF
  say "[ok] archive → $dir (v$ver build=$build expiry=${expiry:-unknown})"
  printf '%s' "$dir"
}

install_app() {  # $1 = 档案目录 → 成功 0 / 失败非 0（不改 GOOD）
  local dir="$1"
  if [ -z "$UDID" ]; then
    say "[FAIL] 未设 STANDKIT_DEVICE_UDID——xcrun devicectl list devices 查 UDID 后重试" >&2
    return 1
  fi
  say "[i] install → device $UDID"
  if xcrun devicectl device install app --device "$UDID" "$dir/app" >/tmp/standkit-resign-install.log 2>&1; then
    say "[ok] install（日志 /tmp/standkit-resign-install.log）"
    return 0
  fi
  tail -15 /tmp/standkit-resign-install.log >&2
  say "[FAIL] install 失败——GOOD 未动，可 ./resign-loop.sh rollback 重装上一可用档案" >&2
  return 1
}

mark_good() {  # $1 = 档案目录
  printf '%s' "$(basename "$1")" > "$ARCHIVE/GOOD"
  local meta="$1/meta.json"
  [ -f "$meta" ] && sed -i.bak 's/"install": "never"/"install": "ok"/' "$meta" && rm -f "$meta.bak"
  say "[ok] GOOD → $(basename "$1")"
}

cmd_cycle() {
  local app dir
  app="$(build_app signed)"
  dir="$(archive_app "$app")"
  if install_app "$dir"; then
    mark_good "$dir"
  else
    exit 1
  fi
}

cmd_build_only() {
  local app; app="$(build_app unsigned)"
  say "[ok] build-only → $app"
}

cmd_status() {
  say "== StandKit iOS 重签看板 =="
  say "config=$CONFIG  archive=$ARCHIVE"
  if xcrun devicectl list devices 2>/dev/null | grep -qi "physical"; then
    say "device: 实体 iOS 设备在编（devicectl 有 physical 行；连接态见该行 State）"
  else
    say "device: 未检到实体 iOS 设备（cycle 的 install 腿不可用）"
  fi
  local good; good="$(cat "$ARCHIVE/GOOD" 2>/dev/null || true)"
  if [ -z "$good" ]; then
    say "GOOD: 无（尚未有安装成功的档案）"
    ls -1 "$ARCHIVE" 2>/dev/null | grep -v '^GOOD$' | tail -3 | while read -r d; do
      [ -d "$ARCHIVE/$d" ] && say "  近期档案: $d ($(cat "$ARCHIVE/$d/meta.json" 2>/dev/null || echo '无 meta'))"
    done
    return 0
  fi
  local meta="$ARCHIVE/$good/meta.json"
  [ -f "$meta" ] || fail "GOOD 档案缺 meta.json: $good"
  local expiry; expiry="$(python3 -c "import json;print(json.load(open('$meta')).get('profileExpiry') or '')" 2>/dev/null || true)"
  local ver; ver="$(python3 -c "import json;print(json.load(open('$meta')).get('version') or '')" 2>/dev/null || true)"
  say "GOOD: $good (v$ver)"
  if [ -n "$expiry" ]; then
    local days
    days="$(python3 -c "
from datetime import datetime, timezone
exp = datetime.fromisoformat('$expiry'.replace('Z', '+00:00'))
print((exp - datetime.now(timezone.utc)).days)" 2>/dev/null || echo '?')"
    say "描述文件到期: $expiry（剩余约 $days 天）"
    if [ "$days" = "?" ]; then :
    elif [ "$days" -lt 2 ] 2>/dev/null; then
      say "!! 剩余不足 2 天——尽快跑 ./resign-loop.sh cycle"
    fi
  else
    say "描述文件到期: 未知（档案缺 embedded.mobileprovision 或解码失败）"
  fi
}

cmd_rollback() {
  local good; good="$(cat "$ARCHIVE/GOOD" 2>/dev/null || true)"
  [ -n "$good" ] || fail "无 GOOD 档案可回滚"
  [ -d "$ARCHIVE/$good/app" ] || fail "GOOD 档案损坏: $good"
  say "[i] rollback → 重装 GOOD 档案 $good"
  install_app "$ARCHIVE/$good" && say "[ok] 回滚完成（GOOD 保持 $good）"
}

case "${1:-}" in
  cycle)    cmd_cycle ;;
  status)   cmd_status ;;
  rollback) cmd_rollback ;;
  build-only) cmd_build_only ;;
  *) fail "用法: $0 cycle|status|rollback|build-only" ;;
esac
