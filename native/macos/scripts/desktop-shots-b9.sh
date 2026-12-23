#!/usr/bin/env bash
# B-9 对照截图腿（Mac 本机跑）：图标栏八面板 + 消息/详情视图的原生窗口截图，
# 亮/暗两档，与 web 控制台 CDP 截图同尺寸（STANDKIT_WINDOW=1440x900 @2x）。
# 面板打开 = STANDKIT_E2E_PANEL 注入（simctl/脚本无法注入点按；B9PANEL 行为就绪闸）。
# 凭据纪律: --token-from 只读注入环境；值不回显不落盘。只读腿：不发消息，无清理面。
# 截图 = 应用内自渲染（STANDKIT_SHOT_OUT + B9SHOT wrote= 闸门）：系统 screencapture
# 区域捕获在 TCC 重置后整腿挂起/空图（B-8 E2E 实证），应用内渲染自有内容不涉权限。
# 窗口口径 = STANDKIT_WINDOW=1440x900 @2x（B8WIN setFrame 强制，B9SHOT px=2880x1800）。
# 用法: desktop-shots-b9.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
#       [--token-from <auth.json>] [--out <dir>]
set -uo pipefail

ENGINE_URL="http://127.0.0.1:6138"; TOKEN_FROM=""; APP=""; OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --engine-url) ENGINE_URL="$2"; shift 2 ;;
    --token-from) TOKEN_FROM="$2"; shift 2 ;;
    --app) APP="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
[ -n "$APP" ] || { echo "--app required" >&2; exit 2; }
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b9-shots"
mkdir -p "$OUT"
BIN="$APP/Contents/MacOS/StandKitDesktop"
[ -x "$BIN" ] || { echo "app binary missing: $BIN" >&2; exit 2; }

TOKEN=""
if [ -n "$TOKEN_FROM" ]; then
  TOKEN="$(TOKEN_FROM="$TOKEN_FROM" python3 -c '
import json, os
raw = open(os.environ["TOKEN_FROM"]).read()
try: v = json.loads(raw)
except Exception: v = raw.strip()
if isinstance(v, dict): v = v.get("token") or v.get("value") or ""
print(v if isinstance(v, str) and v else "")' 2>/dev/null || true)"
fi

SCRATCH="$(mktemp -d /tmp/b9-shots.XXXXXX)"
mkdir -p "$SCRATCH/home"
APP_PID=""
rm -rf "$HOME/Library/Saved Application State/space.mystand.desktop.savedState" 2>/dev/null || true

launch() {
  env "$@" STANDKIT_DESKTOP_HOME="$SCRATCH/home" STANDKIT_WINDOW=1440x900 \
    STANDKIT_NOTIFICATIONS=0 STANDKIT_SHOT_OUT="$SHOT_PATH" \
    "$BIN" -ApplePersistenceIgnoreState YES >> "$OUT/launch.log" 2>&1 &
  APP_PID=$!
}
killapp() {
  if [ -n "$APP_PID" ]; then
    kill "$APP_PID" 2>/dev/null || true
    wait "$APP_PID" 2>/dev/null || true
    APP_PID=""
  fi
  sleep 0.5
}
wait_line() {
  python3 - "$OUT/launch.log" "$1" "$2" <<'PY'
import sys, time
path, pat, tmo = sys.argv[1], sys.argv[2], float(sys.argv[3])
deadline = time.time() + tmo
while time.time() < deadline:
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as f:
            if pat in f.read():
                print(1); sys.exit(0)
    except FileNotFoundError:
        pass
    time.sleep(0.02)
print(0)
PY
}
shot() {
  # 旧系统捕获法已删（TCC 重置后 osascript/screencapture 挂起 → 零产出）。
  # 截图改由应用内自渲染收口：STANDKIT_SHOT_OUT → B9SHOT wrote= 闸门。
  echo "SHOT(app-render) $1"
}

# 九视图：消息（默认侧栏）+ contacts/recordings/favorites/files（侧栏换面）+
# projects/plugins（主栏画布页）+ usage/settings（居中浮层）。
PANELS="messages contacts recordings favorites files projects plugins usage settings"

for AP in light dark; do
  for P in $PANELS; do
    echo "== $AP / $P =="
    : > "$OUT/launch.log"
    SHOT_PATH="$OUT/b9-$AP-$P.png"
    if [ -n "$TOKEN" ]; then
      launch "STANDKIT_APPEARANCE=$AP" "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_E2E_PANEL=$P"
    else
      launch "STANDKIT_APPEARANCE=$AP" "STANDKIT_E2E_PANEL=$P"
    fi
    wait_line "B6SYNC" 30 >/dev/null
    wait_line "B8WIN" 12 >/dev/null
    if [ "$P" != "messages" ]; then
      wait_line "B9PANEL opened=$P" 25 >/dev/null
      # 取数面板再等 B9DATA（数据落面再拍，避免半渲染帧）。
      case "$P" in
        contacts|recordings|favorites|projects|plugins|usage|files)
          wait_line "B9DATA $P" 20 >/dev/null ;;
      esac
    fi
    # 应用内自渲染收口（B8WIN +4s 兜底；写完才 kill——B9SHOT 行 = 就绪闸）。
    OK=$(wait_line "B9SHOT wrote=$SHOT_PATH" 25)
    if [ "$OK" != "1" ]; then
      echo "WARN: B9SHOT 未见收口 $SHOT_PATH"
    fi
    killapp
  done
done

rm -rf "$SCRATCH"
unset TOKEN || true
echo "== B-9 shots done: $OUT =="
ls -la "$OUT"
