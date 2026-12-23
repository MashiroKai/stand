#!/usr/bin/env bash
# B-13 对照截图腿（Mac 本机跑）：usage 浮层（筛选行 + 热力图 + 当日分时曲线 +
# 点格下钻明细表），亮/暗两档，与 web 控制台 CDP 截图同尺寸（STANDKIT_WINDOW=
# 1440x900 @2x → B9SHOT px=2880x1800）。
# 打开 = STANDKIT_E2E_PANEL 注入；曲线 = STANDKIT_E2E_USAGE_CURVE；下钻 =
# STANDKIT_E2E_USAGE_DRILL（曲线就位后自动开下钻并定格智能体维）。
# 凭据纪律: --token-from 只读注入环境；值不回显不落盘。只读腿：零写入面。
# 截图 = 应用内自渲染（STANDKIT_SHOT_OUT + B9SHOT wrote= 闸门）；下钻取数晚于
# 曲线 ⇒ STANDKIT_SHOT_DELAY_MS=9000 抬兜底延时保下钻入画。
# 用法: desktop-shots-b13.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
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
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b13-shots"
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

SCRATCH="$(mktemp -d /tmp/b13-shots.XXXXXX)"
mkdir -p "$SCRATCH/home"
APP_PID=""
rm -rf "$HOME/Library/Saved Application State/space.mystand.desktop.savedState" 2>/dev/null || true

launch() {
  env "$@" STANDKIT_DESKTOP_HOME="$SCRATCH/home" STANDKIT_WINDOW=1440x900 \
    STANDKIT_NOTIFICATIONS=0 STANDKIT_SHOT_OUT="$SHOT_PATH" \
    STANDKIT_SHOT_DELAY_MS=9000 \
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

# 视图集：usage-drill（筛选行 + 热力图 + 当日分时曲线 + 下钻明细表）。
# 同发消息零写入：曲线/下钻腿只读聚合端点。
for AP in light dark; do
  echo "== $AP / usage-drill =="
  : > "$OUT/launch.log"
  SHOT_PATH="$OUT/b13-$AP-usage-drill.png"
  if [ -n "$TOKEN" ]; then
    launch "STANDKIT_APPEARANCE=$AP" "STANDKIT_GATEWAY_TOKEN=$TOKEN" \
      "STANDKIT_E2E_PANEL=usage" "STANDKIT_E2E_USAGE_CURVE=1" "STANDKIT_E2E_USAGE_DRILL=1"
  else
    launch "STANDKIT_APPEARANCE=$AP" "STANDKIT_E2E_PANEL=usage" \
      "STANDKIT_E2E_USAGE_CURVE=1" "STANDKIT_E2E_USAGE_DRILL=1"
  fi
  wait_line "B6SYNC" 30 >/dev/null
  wait_line "B8WIN" 12 >/dev/null
  wait_line "B11USAGE heatmap buckets=" 30 >/dev/null
  wait_line "B12CURVE date=" 30 >/dev/null
  wait_line "B13DRILL date=" 30 >/dev/null
  OK=$(wait_line "B9SHOT wrote=$SHOT_PATH" 30)
  if [ "$OK" = "1" ] && [ -s "$SHOT_PATH" ]; then
    echo "shot ok: $SHOT_PATH ($(wc -c < "$SHOT_PATH" | tr -d ' ') bytes)"
  else
    echo "shot MISSING: $SHOT_PATH" >&2
  fi
  killapp
done

rm -rf "$SCRATCH"
unset TOKEN || true
echo "== B-13 对照截图完成：$OUT =="
ls -la "$OUT" | grep b13-
