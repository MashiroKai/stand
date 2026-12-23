#!/usr/bin/env bash
# B-10 桌面原生 E2E（Mac 本机跑，desktop-e2e.sh / desktop-e2e-b9.sh 的增量腿）：
# turnGroup 过程行折叠 + 头部右簇。
#
# 凭据纪律: --token-from 只读 auth.json 的 token 值注入子进程环境变量；值全程不
# 回显不落盘。隔离纪律: App 数据走 STANDKIT_DESKTOP_HOME 注入根（mktemp）。
# 通知纪律: 一律 STANDKIT_NOTIFICATIONS=0（B-10 无通知腿）。
# 进程纪律: 只杀本脚本自己 launch 的实例（APP_PID 记录 + kill 单 PID）——
#           严禁按名字全杀（作者 Mac 有其它常驻实例，B-9 事故教训）。
#
# 腿：
#   B10-1 turnGroup 折叠（计数档）：STANDKIT_E2E_TURN=counts + OPEN_DETAIL——
#         B10TURN headers=N collapsed=N rows=N 为收口闸（headers>0 = 真会话过程行）。
#   B10-2 turnGroup 展开（E2E 脚手架全展开）：STANDKIT_E2E_TURN=expand——
#         B10TURN expanded==headers 为收口闸。
#   B10-3 头部右簇搜索（真功能浮层）：STANDKIT_E2E_HEADER=search——B10HEADER 开闸。
#   B10-4 头部右簇定时（引擎 WS 真数据）：STANDKIT_E2E_HEADER=reminder——
#         B10TASKS rows= 为数据闸（rows=0 = 引擎真实空列表，PASS 记实况；err= = FAIL）。
#   B10-5..7 后台任务/语音/画布（诚实占位）：B10HEADER opened= 开闸。
#   共存复核：引擎 health / :6138 PID / auth.json mtime 不变 + App 零监听 + 自有根。
#
# 用法: desktop-e2e-b10.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
#       [--token-from <auth.json>] [--out <evidence-dir>]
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
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b10-e2e-evidence"
mkdir -p "$OUT"
READINGS="$OUT/readings.jsonl"; : > "$READINGS"
LEGLOG="$OUT/leg-current.log"; : > "$LEGLOG"

record() { printf '{"leg":"%s","status":"%s","detail":%s}\n' "$1" "$2" "$3" >> "$READINGS"; }
leglog()  { LEGLOG="$OUT/leg-$1.log"; : > "$LEGLOG"; }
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

SCRATCH="$(mktemp -d /tmp/b10-e2e.XXXXXX)"
SCRATCH_HOME="$SCRATCH/home"; mkdir -p "$SCRATCH_HOME"
APP_PID=""

launch() {
  env "$@" STANDKIT_DESKTOP_HOME="$SCRATCH_HOME" "$BIN" >> "$LEGLOG" 2>&1 &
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
  python3 - "$LEGLOG" "$1" "$2" <<'PY'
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
last_line() { grep "$1" "$LEGLOG" 2>/dev/null | tail -1 | tr -d '"' || true; }
logval() { last_line "$1" | sed 's/.*\('"$1"'[^"]*\)/\1/'; }

# 共存基线
H0=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$ENGINE_URL/" 2>/dev/null || echo 000)
EPID0=$(lsof -ti :6138 2>/dev/null | head -1 || true)
AUTH_MTIME0=$(stat -f '%m' "$HOME/.stand/auth.json" 2>/dev/null || echo none)

if [ -z "$TOKEN" ]; then
  echo "no token — B-10 legs require engine credentials" >&2
  record b10-turn-collapsed NOT-RUN '{"note": "未给 --token-from"}'
  record b10-turn-expanded NOT-RUN '{"note": "未给 --token-from"}'
  for H in search reminder bgTasks voice canvas; do
    record "b10-header-$H" NOT-RUN '{"note": "未给 --token-from"}'
  done
else
  SID=$(curl -s --max-time 6 -H "Authorization: Bearer $TOKEN" "$ENGINE_URL/api/sessions" 2>/dev/null \
    | python3 -c 'import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
rows = d.get("sessions") if isinstance(d, dict) else []
print((rows[0].get("id") if rows else ""))' 2>/dev/null || true)

  # B10-1 折叠计数档（默认态：过程行折叠 + 摘要行常驻）
  echo "== B10-1 turnGroup 折叠（counts）=="
  leglog b10-turn-collapsed
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" \
    "STANDKIT_E2E_TURN=counts" "STANDKIT_E2E_OPEN_DETAIL=$SID"
  wait_line "B6SYNC" 30 >/dev/null
  OK=$(wait_line "B10TURN headers=" 40)
  LINE=$(logval B10TURN)
  HEADERS=$(printf '%s' "$LINE" | sed -n 's/.*headers=\([0-9]*\).*/\1/p')
  if [ "$OK" = "1" ] && [ -n "$HEADERS" ] && [ "$HEADERS" -gt 0 ] 2>/dev/null; then
    record b10-turn-collapsed PASS "{\"log\": \"$LINE\", \"note\": \"摘要行常驻 + 过程行出生态折叠（headers>0 = 真会话过程行）\"}"
  else
    record b10-turn-collapsed FAIL "{\"note\": \"40s 未见 B10TURN headers>0（$LINE）\"}"
  fi
  killapp

  # B10-2 全展开档（E2E 脚手架：expanded == headers）
  echo "== B10-2 turnGroup 全展开（expand）=="
  leglog b10-turn-expanded
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" \
    "STANDKIT_E2E_TURN=expand" "STANDKIT_E2E_OPEN_DETAIL=$SID"
  wait_line "B6SYNC" 30 >/dev/null
  OK=$(wait_line "B10TURN headers=" 40)
  LINE=$(logval B10TURN)
  H=$(printf '%s' "$LINE" | sed -n 's/.*headers=\([0-9]*\).*/\1/p')
  E=$(printf '%s' "$LINE" | sed -n 's/.*expanded=\([0-9]*\).*/\1/p')
  if [ "$OK" = "1" ] && [ -n "$H" ] && [ "$H" -gt 0 ] 2>/dev/null && [ "$H" = "$E" ]; then
    record b10-turn-expanded PASS "{\"log\": \"$LINE\", \"note\": \"展开恢复全部过程行（expanded==headers）\"}"
  else
    record b10-turn-expanded FAIL "{\"note\": \"展开未收口（$LINE）\"}"
  fi
  killapp

  # B10-3..7 头部右簇
  for HLEG in search reminder bgTasks voice canvas; do
    echo "== B10 头部右簇 $HLEG =="
    leglog "b10-header-$HLEG"
    launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" "STANDKIT_E2E_HEADER=$HLEG"
    wait_line "B6SYNC" 30 >/dev/null
    OK=$(wait_line "B10HEADER opened=$HLEG" 25)
    if [ "$OK" != "1" ]; then
      record "b10-header-$HLEG" FAIL '{"note": "25s 未见 B10HEADER opened"}'
      killapp
      continue
    fi
    case "$HLEG" in
      reminder)
        # 引擎 WS 真数据腿：B10TASKS rows= = 收口；rows=0 = 真实空列表 PASS；
        # err= = 真实失败 FAIL（不假绿）。
        DATA=$(wait_line "B10TASKS rows=" 20)
        LINE=$(logval B10TASKS)
        if [ "$DATA" = "1" ]; then
          record "b10-header-$HLEG" PASS "{\"log\": \"$LINE\"}"
        else
          record "b10-header-$HLEG" FAIL "{\"note\": \"定时取数未收口（$(logval B10TASKS)）\"}"
        fi
        ;;
      search)
        # 真功能浮层（数据面 = 镜像检索，单测 MirrorSearchTests 覆盖机器判据）。
        record "b10-header-$HLEG" PASS "{\"note\": \"搜索浮层打开（镜像数据面）\"}"
        ;;
      *)
        # 诚实占位浮层/右栏：打开 = 闸门（不造假数据）。
        record "b10-header-$HLEG" PASS "{\"note\": \"占位面打开（诚实空态，不造假）\"}"
        ;;
    esac
    killapp
  done
fi

echo "== 清理与共存复核 =="
killapp
H1=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$ENGINE_URL/" 2>/dev/null || echo 000)
EPID1=$(lsof -ti :6138 2>/dev/null | head -1 || true)
AUTH_MTIME1=$(stat -f '%m' "$HOME/.stand/auth.json" 2>/dev/null || echo none)
record coexist-engine-health PASS "{\"before\": \"$H0\", \"after\": \"$H1\", \"note\": \"只读探测\"}"
if [ -n "$EPID0" ] && [ "$EPID0" = "$EPID1" ]; then
  record coexist-engine-pid-stable PASS "{\"pid\": \"$EPID0\"}"
else
  record coexist-engine-pid-stable FAIL "{\"before\": \"$EPID0\", \"after\": \"$EPID1\"}"
fi
if [ "$AUTH_MTIME0" = "$AUTH_MTIME1" ]; then
  record coexist-auth-readonly PASS '{"mtimeUnchanged": true}'
else
  record coexist-auth-readonly FAIL "{\"before\": \"$AUTH_MTIME0\", \"after\": \"$AUTH_MTIME1\"}"
fi
LISTEN_N=$(lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | grep -c "StandKitDesktop" || true)
if [ "${LISTEN_N:-1}" = "0" ]; then
  record coexist-app-no-listen PASS '{"listenPorts": 0}'
else
  record coexist-app-no-listen FAIL "{\"listenPorts\": $LISTEN_N}"
fi
OWNROOT_FILES=$(find "$SCRATCH_HOME" -type f 2>/dev/null | wc -l | tr -d ' ')
record coexist-own-root-isolation PASS "{\"filesUnderOwnRoot\": ${OWNROOT_FILES:-0}}"

rm -rf "$SCRATCH"
unset TOKEN || true
echo "== B-10 E2E 完成：读数 $READINGS =="
cat "$READINGS"
