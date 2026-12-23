#!/usr/bin/env bash
# B-8 返工轮对照截图腿（Mac 本机跑）：亮/暗两档 × 列表/详情两视图的原生窗口截图，
# 与 web 控制台 CDP 截图同尺寸（STANDKIT_WINDOW=1440x900 @2x）。
# 凭据纪律: --token-from 只读注入环境；值不回显不落盘。只读腿：不建会话不发消息
# （复用引擎既有会话镜像），无清理面。窗口捕获 = CGWindowList 找 StandKitDesktop
# 主窗 → screencapture -l 精确窗界（无 TCC 时降级全屏并告警）。
# 用法: desktop-shots.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
#       [--token-from <auth.json>] [--out <dir>] [--session-id <sid>]
set -uo pipefail

ENGINE_URL="http://127.0.0.1:6138"; TOKEN_FROM=""; APP=""; OUT=""; SID=""
while [ $# -gt 0 ]; do
  case "$1" in
    --engine-url) ENGINE_URL="$2"; shift 2 ;;
    --token-from) TOKEN_FROM="$2"; shift 2 ;;
    --app) APP="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --session-id) SID="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
[ -n "$APP" ] || { echo "--app required" >&2; exit 2; }
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b8-rework-shots"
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

SCRATCH="$(mktemp -d /tmp/b8-shots.XXXXXX)"
mkdir -p "$SCRATCH/home"
APP_PID=""
# 窗口恢复态清除（space.mystand.desktop.savedState 会覆盖 defaultSize）
rm -rf "$HOME/Library/Saved Application State/space.mystand.desktop.savedState" 2>/dev/null || true

launch() { # $1=appearance 其余注入；窗口 1440x900 @2x 与 web CDP 截图同尺寸；
  # -ApplePersistenceIgnoreState = 禁窗口恢复（否则 savedState 覆盖 defaultSize，
  # 窗口被还原成历史尺寸 → 对照口径失真）
  env "$@" STANDKIT_DESKTOP_HOME="$SCRATCH/home" STANDKIT_WINDOW=1440x900 \
    STANDKIT_NOTIFICATIONS=0 "$BIN" -ApplePersistenceIgnoreState YES >> "$OUT/launch.log" 2>&1 &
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

# 主窗几何（System Events：position+size；hiddenTitleBar 下同样可读）→ 区域捕获
# （不用 CGWindowList：无屏录 TCC 时窗口名被抹，swift 一次式又慢又易哑失败）。
shot() { # $1 = 输出文件
  osascript -e "tell application \"System Events\" to set frontmost of (first process whose unix id is $APP_PID) to true" >/dev/null 2>&1 || true
  sleep 0.8
  local BOUNDS X Y W H
  BOUNDS="$(osascript -e "tell application \"System Events\" to tell (first process whose unix id is $APP_PID) to get {position, size} of window 1" 2>/dev/null || true)"
  if [ -n "$BOUNDS" ] && [ "$(echo "$BOUNDS" | tr -d ' ' | tr ',' '\n' | grep -c .)" = "4" ]; then
    X=$(echo "$BOUNDS" | cut -d',' -f1 | tr -d ' ')
    Y=$(echo "$BOUNDS" | cut -d',' -f2 | tr -d ' ')
    W=$(echo "$BOUNDS" | cut -d',' -f3 | tr -d ' ')
    H=$(echo "$BOUNDS" | cut -d',' -f4 | tr -d ' ')
    screencapture -x -R"$X,$Y,$W,$H" "$1" 2>/dev/null || true
    echo "SHOT $1 region=${X},${Y},${W},${H}"
  else
    screencapture -x "$1" 2>/dev/null || true
    echo "WARN: bounds miss, full-screen fallback $1"
  fi
  [ -s "$1" ] || echo "WARN: screenshot empty $1" >&2
}

# 详情腿会话 id：显式指定，否则取引擎列表第一个（只读）
if [ -z "$SID" ] && [ -n "$TOKEN" ]; then
  SID=$(curl -s --max-time 6 -H "Authorization: Bearer $TOKEN" "$ENGINE_URL/api/sessions" 2>/dev/null \
    | python3 -c 'import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
rows = d.get("sessions") if isinstance(d, dict) else d
print((rows[0].get("id") if rows else ""))' 2>/dev/null || true)
fi

for AP in light dark; do
  echo "== $AP 列表视图 =="
  : > "$OUT/launch.log"
  if [ -n "$TOKEN" ]; then
    launch "STANDKIT_APPEARANCE=$AP" "STANDKIT_GATEWAY_TOKEN=$TOKEN"
  else
    launch "STANDKIT_APPEARANCE=$AP"
  fi
  wait_line "B6SYNC" 30 >/dev/null
  wait_line "B8WIN" 12 >/dev/null
  sleep 1.5
  shot "$OUT/b8r-$AP-list.png"
  killapp

  echo "== $AP 详情视图 =="
  if [ -n "$SID" ]; then
    : > "$OUT/launch.log"
    launch "STANDKIT_APPEARANCE=$AP" "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_E2E_OPEN_DETAIL=$SID"
    wait_line "B6SYNC" 30 >/dev/null
    wait_line "B8WIN" 12 >/dev/null
    sleep 2.5
    shot "$OUT/b8r-$AP-detail.png"
    killapp
  else
    echo "SKIP $AP detail (no session id)"
  fi
done

rm -rf "$SCRATCH"
unset TOKEN || true
echo "== shots done: $OUT =="
ls -la "$OUT"
