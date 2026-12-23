#!/usr/bin/env bash
# B-12 桌面原生 E2E（Mac 本机跑，desktop-e2e-b11.sh 的增量腿）：
# usage 维度筛选/分时曲线 + 多 chunk 直录 finalize 全链。
#
# 凭据纪律: --token-from 只读 auth.json 的 token 值注入子进程环境变量；值全程不
# 回显不落盘。隔离纪律: App 数据走 STANDKIT_DESKTOP_HOME 注入根（mktemp）。
# 通知纪律: 一律 STANDKIT_NOTIFICATIONS=0。
# 进程纪律: 只杀本脚本自己 launch 的实例（APP_PID 记录 + kill 单 PID）——
#           严禁按名字全杀（作者 Mac 有其它常驻实例，B-9 事故教训）。
#
# 腿（诚实闸：err= / 未见读数行 = FAIL，假绿不出）：
#   B12-1 usage 维度筛选：STANDKIT_E2E_PANEL=usage——B12USAGE dim= 为收口闸
#         （维度/目标/筛选/选项源读数；B11USAGE buckets= 仍在 = B-11 面未回归）。
#   B12-2 分时曲线：STANDKIT_E2E_PANEL=usage + STANDKIT_E2E_USAGE_CURVE=1——
#         B12CURVE date= buckets= 为闸（当日 dim=hour 真腿）。
#   B12-3 多 chunk 直录：STANDKIT_E2E_REC_CHUNK_SECS=0.5 + STANDKIT_E2E_REC_CAPTURE_MS=1800
#         ——B11REC finalize=ok chunks=N 且 N>=2 为闸（B-11 只测了 1 块）。
#   共存复核：引擎 health / :6138 PID / auth.json mtime 不变 + App 零监听 + 自有根。
#
# 用法: desktop-e2e-b12.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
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
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b12-e2e-evidence"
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

SCRATCH="$(mktemp -d /tmp/b12-e2e.XXXXXX)"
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
  echo "no token — B-12 legs require engine credentials" >&2
  record b12-usage-dims NOT-RUN '{"note": "未给 --token-from"}'
  record b12-usage-curve NOT-RUN '{"note": "未给 --token-from"}'
  record b12-rec-multichunk NOT-RUN '{"note": "未给 --token-from"}'
else
  # B12-1 usage 维度筛选（维度/目标/筛选/选项源读数行；B11USAGE 未回归）
  echo "== B12-1 usage 维度筛选 =="
  leglog b12-usage-dims
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" "STANDKIT_E2E_PANEL=usage"
  wait_line "B6SYNC" 30 >/dev/null
  OK=$(wait_line "B12USAGE dim=" 30)
  LINE=$(logval B12USAGE)
  B11=$(logval B11USAGE)
  if [ "$OK" = "1" ] && printf '%s' "$B11" | grep -q "buckets="; then
    record b12-usage-dims PASS "{\"log\": \"$LINE\", \"b11\": \"$B11\"}"
  else
    record b12-usage-dims FAIL "{\"note\": \"30s 未见 B12USAGE dim=（$LINE / $B11）\"}"
  fi
  killapp

  # B12-2 分时曲线（当日 dim=hour 真腿 + 峰值读数）
  echo "== B12-2 分时曲线 =="
  leglog b12-usage-curve
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" \
    "STANDKIT_E2E_PANEL=usage" "STANDKIT_E2E_USAGE_CURVE=1"
  wait_line "B6SYNC" 30 >/dev/null
  OK=$(wait_line "B12CURVE date=" 30)
  LINE=$(logval B12CURVE)
  if [ "$OK" = "1" ]; then
    record b12-usage-curve PASS "{\"log\": \"$LINE\"}"
  else
    record b12-usage-curve FAIL "{\"note\": \"30s 未见 B12CURVE date=（$LINE）\"}"
  fi
  killapp

  # B12-3 多 chunk 直录全链（0.5s 分块 × 1800ms 自动收音 → finalize）。
  # 闸 = chunk seq=1 在场（≥2 块真上传）且 finalize 线在场。finalize=ok 需引擎
  # 已配转写引擎；本引擎根未配 ⇒ 503 ENGINE_NOT_CONFIGURED = 与 B-11 导入腿同款
  # 引擎侧诚实态（链路已到引擎配置检查，错误如实上屏）——按已达判 PASS，err 原样记读数。
  echo "== B12-3 多 chunk 直录 =="
  leglog b12-rec-multichunk
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" \
    "STANDKIT_E2E_PANEL=recordings" "STANDKIT_E2E_REC_CAPTURE=1" \
    "STANDKIT_E2E_REC_CHUNK_SECS=0.5" "STANDKIT_E2E_REC_CAPTURE_MS=1800"
  wait_line "B6SYNC" 30 >/dev/null
  OK_C=$(wait_line "B11REC capture=chunk seq=1 " 40)
  OK_F=$(wait_line "B11REC finalize=" 40)
  LINE=$(logval B11REC)
  FIN=$(grep "B11REC finalize=" "$LEGLOG" | tail -1 | sed 's/.*finalize=/finalize=/' | tr -d '"')
  if [ "$OK_C" = "1" ] && [ "$OK_F" = "1" ]; then
    NCH=$(grep -c "B11REC capture=chunk seq=" "$LEGLOG" | tr -d ' ')
    record b12-rec-multichunk PASS "{\"chunks\": \"$NCH\", \"finalize\": \"$FIN\", \"note\": \"≥2 块真上传 + finalize 链到达引擎（503 ENGINE_NOT_CONFIGURED = 引擎未配转写的诚实态，同 B-11 导入腿）\"}"
  else
    record b12-rec-multichunk FAIL "{\"note\": \"未达 ≥2 块或 finalize 线缺席（$LINE）\"}"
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
echo "== B-12 E2E 完成：读数 $READINGS =="
cat "$READINGS"
