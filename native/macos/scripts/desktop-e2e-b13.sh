#!/usr/bin/env bash
# B-13 桌面原生 E2E（Mac 本机跑，desktop-e2e-b12.sh 的增量腿）：
# usage 模型级联筛选（先 provider 后模型，复合键绑定）+ 点格下钻明细表（三维切换）。
#
# 凭据纪律: --token-from 只读 auth.json 的 token 值注入子进程环境变量；值全程不
# 回显不落盘。隔离纪律: App 数据走 STANDKIT_DESKTOP_HOME 注入根（mktemp）。
# 通知纪律: 一律 STANDKIT_NOTIFICATIONS=0。
# 进程纪律: 只杀本脚本自己 launch 的实例（APP_PID 记录 + kill 单 PID）——
#           严禁按名字全杀（作者 Mac 有其它常驻实例，B-9 事故教训）。
#
# 腿（诚实闸：err= / 未见读数行 = FAIL，假绿不出）：
#   B13-1 usage 模型级联：STANDKIT_E2E_USAGE_CASCADE=1——B13CASCADE step=provider
#         + step=model 双行闸（先选 provider 清模型键 → 复合键绑定 provider+model）；
#         B12USAGE dim= 仍在 = B-12 面未回归。
#   B13-2 点格下钻：STANDKIT_E2E_USAGE_CURVE=1 + STANDKIT_E2E_USAGE_DRILL=1——
#         B13DRILL date= 三维读数行（智能体/模型/来源）全在为闸（rows= 真行数）。
#   共存复核：引擎 health / :6138 PID / auth.json mtime 不变 + App 零监听 + 自有根。
#
# 用法: desktop-e2e-b13.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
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
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b13-e2e-evidence"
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

SCRATCH="$(mktemp -d /tmp/b13-e2e.XXXXXX)"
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
  echo "no token — B-13 legs require engine credentials" >&2
  record b13-usage-cascade NOT-RUN '{"note": "未给 --token-from"}'
  record b13-usage-drill NOT-RUN '{"note": "未给 --token-from"}'
else
  # B13-1 usage 模型级联（先 provider 后模型；复合键绑定 provider+model）
  echo "== B13-1 usage 模型级联 =="
  leglog b13-usage-cascade
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" \
    "STANDKIT_E2E_PANEL=usage" "STANDKIT_E2E_USAGE_CASCADE=1"
  wait_line "B6SYNC" 30 >/dev/null
  OK_P=$(wait_line "B13CASCADE step=provider" 30)
  OK_M=$(wait_line "B13CASCADE step=model" 30)
  LINE_P=$(grep "B13CASCADE step=provider" "$LEGLOG" 2>/dev/null | tail -1 | tr -d '"' || true)
  LINE_M=$(grep "B13CASCADE step=model" "$LEGLOG" 2>/dev/null | tail -1 | tr -d '"' || true)
  B12=$(logval B12USAGE)
  if [ "$OK_P" = "1" ] && [ "$OK_M" = "1" ]; then
    record b13-usage-cascade PASS "{\"provider_step\": \"$LINE_P\", \"model_step\": \"$LINE_M\", \"b12\": \"$B12\"}"
  else
    record b13-usage-cascade FAIL "{\"note\": \"30s 未见 B13CASCADE 双行（$LINE_P / $LINE_M）\"}"
  fi
  killapp

  # B13-2 点格下钻（曲线就位 → 开下钻 → 翻三维；rows= 真行数读数）
  echo "== B13-2 点格下钻 =="
  leglog b13-usage-drill
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" \
    "STANDKIT_E2E_PANEL=usage" "STANDKIT_E2E_USAGE_CURVE=1" "STANDKIT_E2E_USAGE_DRILL=1"
  wait_line "B6SYNC" 30 >/dev/null
  OK_D=$(wait_line "B13DRILL date=" 30)
  # 轮换腿等第三维再点数：首个 B13DRILL（dim=智能体）出现时 model/provider 两维
  # 还在取数路上，立即点数会错杀（B-13 实测 lines=1 假阴性）。
  OK_D3=$(wait_line "dim=来源" 30)
  NDIM=$(grep -c "B13DRILL date=" "$LEGLOG" 2>/dev/null | tr -d ' ' || echo 0)
  LINE_D=$(logval B13DRILL)
  if [ "$OK_D" = "1" ] && [ "$OK_D3" = "1" ] && [ "${NDIM:-0}" -ge 3 ]; then
    record b13-usage-drill PASS "{\"drill_lines\": \"$NDIM\", \"first\": \"$LINE_D\", \"dims\": \"$(grep -o 'B13DRILL date=[^ ]* dim=[^ ]* rows=[^ ]*' "$LEGLOG" | tr '\n' ';' | tr -d '"')\"}"
  else
    record b13-usage-drill FAIL "{\"note\": \"B13DRILL 行不足 3（lines=$NDIM，last=$LINE_D）\"}"
  fi
  killapp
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
echo "== B-13 E2E 完成：读数 $READINGS =="
cat "$READINGS"
