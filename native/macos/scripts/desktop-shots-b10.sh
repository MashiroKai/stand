#!/usr/bin/env bash
# B-10 对照截图腿（Mac 本机跑）：turnGroup 折叠/展开 + 头部右簇（搜索/定时/后台
# 任务/语音/画布）+ 消息视图，亮/暗两档，与 web 控制台 CDP 截图同尺寸
# （STANDKIT_WINDOW=1440x900 @2x → B9SHOT px=2880x1800）。
# 打开 = STANDKIT_E2E_TURN / STANDKIT_E2E_HEADER 注入（simctl/脚本无法注入点按）。
# 凭据纪律: --token-from 只读注入环境；值不回显不落盘。只读腿：不发消息，无清理面。
# 截图 = 应用内自渲染（STANDKIT_SHOT_OUT + B9SHOT wrote= 闸门；B-8 实证系统
# screencapture 在 TCC 重置后挂起/空图，应用内渲染自有内容不涉权限）。
# 用法: desktop-shots-b10.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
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
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b10-shots"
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

SCRATCH="$(mktemp -d /tmp/b10-shots.XXXXXX)"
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

# 视图集：messages（列表默认）+ detail-collapsed / detail-expanded（turnGroup 两态）
# + search / reminder / bgTasks / voice / canvas（头部右簇）。
# detail 两态需 OPEN_DETAIL 指向有过程行的真实会话（由 --detail-from 引擎首会话解出）。

SID=""
if [ -n "$TOKEN" ]; then
  SID=$(curl -s --max-time 6 -H "Authorization: Bearer $TOKEN" "$ENGINE_URL/api/sessions" 2>/dev/null \
    | python3 -c 'import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
rows = d.get("sessions") if isinstance(d, dict) else []
print((rows[0].get("id") if rows else ""))' 2>/dev/null || true)
fi

for AP in light dark; do
  for VIEW in messages detail-collapsed detail-expanded search reminder bgTasks voice canvas; do
    echo "== $AP / $VIEW =="
    : > "$OUT/launch.log"
    SHOT_PATH="$OUT/b10-$AP-$VIEW.png"
    EXTRA_ENV=()
    case "$VIEW" in
      detail-collapsed)
        EXTRA_ENV=("STANDKIT_E2E_TURN=counts" "STANDKIT_E2E_OPEN_DETAIL=$SID") ;;
      detail-expanded)
        EXTRA_ENV=("STANDKIT_E2E_TURN=expand" "STANDKIT_E2E_OPEN_DETAIL=$SID") ;;
      messages) ;;
      *)
        EXTRA_ENV=("STANDKIT_E2E_HEADER=$VIEW") ;;
    esac
    if [ -n "$TOKEN" ]; then
      launch "STANDKIT_APPEARANCE=$AP" "STANDKIT_GATEWAY_TOKEN=$TOKEN" ${EXTRA_ENV[@]+"${EXTRA_ENV[@]}"}
    else
      launch "STANDKIT_APPEARANCE=$AP" ${EXTRA_ENV[@]+"${EXTRA_ENV[@]}"}
    fi
    wait_line "B6SYNC" 30 >/dev/null
    wait_line "B8WIN" 12 >/dev/null
    case "$VIEW" in
      detail-collapsed|detail-expanded)
        wait_line "B10TURN headers=" 40 >/dev/null ;;
      search|reminder|bgTasks|voice|canvas)
        wait_line "B10HEADER opened=$VIEW" 25 >/dev/null
        if [ "$VIEW" = "reminder" ]; then wait_line "B10TASKS" 20 >/dev/null; fi ;;
    esac
    OK=$(wait_line "B9SHOT wrote=$SHOT_PATH" 25)
    if [ "$OK" != "1" ]; then
      echo "WARN: B9SHOT 未见收口 $SHOT_PATH"
    fi
    killapp
  done
done

rm -rf "$SCRATCH"
unset TOKEN || true
echo "== B-10 shots done: $OUT =="
ls -la "$OUT"
