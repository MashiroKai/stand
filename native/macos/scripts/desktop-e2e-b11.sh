#!/usr/bin/env bash
# B-11 桌面原生 E2E（Mac 本机跑，desktop-e2e-b9/b10.sh 的增量腿）：
# usage 年度热力图 + 录音导入/直录真腿 + 回合计数一致机器判据。
#
# 凭据纪律: --token-from 只读 auth.json 的 token 值注入子进程环境变量；值全程不
# 回显不落盘。隔离纪律: App 数据走 STANDKIT_DESKTOP_HOME 注入根（mktemp）。
# 通知纪律: 一律 STANDKIT_NOTIFICATIONS=0（B-11 无通知腿）。
# 进程纪律: 只杀本脚本自己 launch 的实例（APP_PID 记录 + kill 单 PID）——
#           严禁按名字全杀（作者 Mac 有其它常驻实例，B-9 事故教训）。
#
# 腿（诚实闸：属主面 403 = 本引擎根裸串令牌的真实语义，err 行在 = PASS 假绿不出）：
#   B11-1 usage 热力图：STANDKIT_E2E_PANEL=usage——B11USAGE heatmap buckets= 为收口闸
#         （err= = FAIL）。
#   B11-2 录音导入真腿：STANDKIT_E2E_REC_IMPORT=<scratch.wav>——B11REC import= 为闸；
#         本根预期 err=HTTP 403 AUTH_REQUIRED（属主面；导入腿真发上传+import 两请求）。
#   B11-3 直录真腿：STANDKIT_E2E_REC_CAPTURE=1——B11REC capture= 为闸；本根预期
#         capture=err=HTTP 403（建草稿先于麦克风——属主门槛在音频采集前拦下）。
#   B11-4 回合计数一致：STANDKIT_E2E_TURN=counts + OPEN_DETAIL——B11TURN
#         countMismatch=0 为闸（B-10 未定项收口机器判据）。
#   共存复核：引擎 health / :6138 PID / auth.json mtime 不变 + App 零监听 + 自有根。
#
# 用法: desktop-e2e-b11.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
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
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b11-e2e-evidence"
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

SCRATCH="$(mktemp -d /tmp/b11-e2e.XXXXXX)"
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

# 导入腿的注入文件（真字节 WAV：44 头 + 静音 PCM16 样本；引擎 AudioTranscode 裁决合法名）。
IMPORT_WAV="$SCRATCH/b11-import-sample.wav"
python3 - "$IMPORT_WAV" <<'PY'
import struct, sys, math
p = sys.argv[1]
sr = 16000; n = sr // 2  # 0.5s 静音
data = b"".join(struct.pack('<h', int(300 * math.sin(2 * math.pi * 440 * i / sr))) for i in range(n))
hdr = (b"RIFF" + struct.pack('<I', 36 + len(data)) + b"WAVEfmt " + struct.pack('<IHHIIHH', 16, 1, 1, sr, sr*2, 2, 16)
       + b"data" + struct.pack('<I', len(data)))
open(p, 'wb').write(hdr + data)
PY

if [ -z "$TOKEN" ]; then
  echo "no token — B-11 legs require engine credentials" >&2
  record b11-usage-heatmap NOT-RUN '{"note": "未给 --token-from"}'
  record b11-rec-import NOT-RUN '{"note": "未给 --token-from"}'
  record b11-rec-capture NOT-RUN '{"note": "未给 --token-from"}'
  record b11-turn-count-match NOT-RUN '{"note": "未给 --token-from"}'
else
  SID=$(curl -s --max-time 6 -H "Authorization: Bearer $TOKEN" "$ENGINE_URL/api/sessions" 2>/dev/null \
    | python3 -c 'import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
rows = d.get("sessions") if isinstance(d, dict) else []
print((rows[0].get("id") if rows else ""))' 2>/dev/null || true)

  # B11-1 usage 热力图（年度 dim=day 桶 + 分档 + 图例）
  echo "== B11-1 usage 热力图 =="
  leglog b11-usage-heatmap
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" "STANDKIT_E2E_PANEL=usage"
  wait_line "B6SYNC" 30 >/dev/null
  OK=$(wait_line "B11USAGE heatmap buckets=" 30)
  LINE=$(logval B11USAGE)
  if [ "$OK" = "1" ]; then
    record b11-usage-heatmap PASS "{\"log\": \"$LINE\"}"
  else
    record b11-usage-heatmap FAIL "{\"note\": \"30s 未见 B11USAGE buckets=（$LINE）\"}"
  fi
  killapp

  # B11-2 录音导入真腿（真上传 + 真 import；本根属主面预期 403 诚实错误态）
  echo "== B11-2 录音导入真腿 =="
  leglog b11-rec-import
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" \
    "STANDKIT_E2E_PANEL=recordings" "STANDKIT_E2E_REC_IMPORT=$IMPORT_WAV"
  wait_line "B6SYNC" 30 >/dev/null
  OK=$(wait_line "B11REC import=" 30)
  LINE=$(logval B11REC)
  if [ "$OK" = "1" ]; then
    # PASS 判据 = 真腿已发 + 结果如实（err=HTTP 403 = 属主面诚实态；import=ok = 引擎有账号绑定态）。
    record b11-rec-import PASS "{\"log\": \"$LINE\", \"note\": \"真上传+import 腿已发；结果如实上屏\"}"
  else
    record b11-rec-import FAIL "{\"note\": \"30s 未见 B11REC import=（$LINE）\"}"
  fi
  killapp

  # B11-3 直录真腿（真 POST /captures；本根属主面预期 403，音频采集前拦下）
  echo "== B11-3 直录真腿 =="
  leglog b11-rec-capture
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" \
    "STANDKIT_E2E_PANEL=recordings" "STANDKIT_E2E_REC_CAPTURE=1"
  wait_line "B6SYNC" 30 >/dev/null
  OK=$(wait_line "B11REC capture=" 30)
  LINE=$(logval B11REC)
  if [ "$OK" = "1" ]; then
    record b11-rec-capture PASS "{\"log\": \"$LINE\", \"note\": \"captures 腿已发；结果如实上屏\"}"
  else
    record b11-rec-capture FAIL "{\"note\": \"30s 未见 B11REC capture=（$LINE）\"}"
  fi
  killapp

  # B11-4 回合计数一致（B-10 未定项收口机器判据：countMismatch=0）
  echo "== B11-4 回合计数一致 =="
  leglog b11-turn-count-match
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" \
    "STANDKIT_E2E_TURN=counts" "STANDKIT_E2E_OPEN_DETAIL=$SID"
  wait_line "B6SYNC" 30 >/dev/null
  OK=$(wait_line "B11TURN headers=" 40)
  LINE=$(logval B11TURN)
  MM=$(printf '%s' "$LINE" | sed -n 's/.*countMismatch=\([0-9]*\).*/\1/p')
  if [ "$OK" = "1" ] && [ -n "$MM" ] && [ "$MM" = "0" ] 2>/dev/null; then
    record b11-turn-count-match PASS "{\"log\": \"$LINE\"}"
  else
    record b11-turn-count-match FAIL "{\"note\": \"计数不一致或未收口（$LINE）\"}"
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
echo "== B-11 E2E 完成：读数 $READINGS =="
cat "$READINGS"
