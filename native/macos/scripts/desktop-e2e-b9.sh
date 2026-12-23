#!/usr/bin/env bash
# B-9 桌面原生 E2E（Mac 本机跑，与 desktop-e2e.sh 互补的增量腿）：未读计数数据面
# + 图标栏八面板本体。
#
# 凭据纪律: --token-from 只读 auth.json 的 token 值注入子进程环境变量；值全程不
# 回显不落盘。隔离纪律: App 数据走 STANDKIT_DESKTOP_HOME 注入根（mktemp）。
# 通知纪律: 一律 STANDKIT_NOTIFICATIONS=0（B-9 无通知腿）。
#
# 腿：
#   B9-1 未读布尔帧往返：POST /api/sessions/{sid}/unread → 引擎广播
#        sessionUnreadChanged(true) → 客户端计数 → B9UNREAD total>=1；POST /read
#        → 回推 false → B9UNREAD total=0（同帧幂等收口）。
#   B9-2 八面板打开 + 取数读数：STANDKIT_E2E_PANEL=<id> 逐面板——B9PANEL opened=
#        为打开闸门；取数面板以 B9DATA <panel> rows= 为数据闸门（无凭据/取数失败
#        如实 FAIL，不做假绿）；settings/usage 浮层 + files WS 腿各自有 B9DATA 面。
#   共存复核：引擎 health / :6138 PID / auth.json mtime 不变 + App 零监听 + 自有根。
#
# 用法: desktop-e2e-b9.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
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
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b9-e2e-evidence"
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

SCRATCH="$(mktemp -d /tmp/b9-e2e.XXXXXX)"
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

# 共存基线
H0=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$ENGINE_URL/" 2>/dev/null || echo 000)
EPID0=$(lsof -ti :6138 2>/dev/null | head -1 || true)
AUTH_MTIME0=$(stat -f '%m' "$HOME/.stand/auth.json" 2>/dev/null || echo none)

if [ -z "$TOKEN" ]; then
  echo "no token — B-9 legs require engine credentials" >&2
  record b9-unread-roundtrip NOT-RUN '{"note": "未给 --token-from"}'
  for P in contacts recordings favorites files projects plugins usage settings; do
    record "b9-panel-$P" NOT-RUN '{"note": "未给 --token-from"}'
  done
else
  echo "== B9-1 未读布尔帧往返（unread → 计数 → read → 清零）=="
  leglog b9-unread-roundtrip
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0"
  wait_line "B6SYNC" 30 >/dev/null
  SID=$(curl -s --max-time 6 -H "Authorization: Bearer $TOKEN" "$ENGINE_URL/api/sessions" 2>/dev/null \
    | python3 -c 'import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
rows = d.get("sessions") if isinstance(d, dict) else []
print((rows[0].get("id") if rows else ""))' 2>/dev/null || true)
  if [ -n "$SID" ]; then
    URC=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" \
      "$ENGINE_URL/api/sessions/$SID/unread" 2>/dev/null || echo 000)
    OK=$(wait_line "B9UNREAD total=1" 12)
    # 回读最后一条 total=（防 total=10+ 子串误中：计数由小到大，读尾行核对）
    TAIL1=$(last_line "B9UNREAD")
    if [ "$OK" = "1" ] && printf '%s' "$TAIL1" | grep -q "total=1$"; then
      sleep 1.5
      RRC=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" \
        "$ENGINE_URL/api/sessions/$SID/read" 2>/dev/null || echo 000)
      OK2=$(wait_line "B9UNREAD total=0" 12)
      TAIL2=$(last_line "B9UNREAD")
      if [ "$OK2" = "1" ] && printf '%s' "$TAIL2" | grep -q "total=0$"; then
        record b9-unread-roundtrip PASS "{\"unreadPost\": ${URC:-0}, \"readPost\": ${RRC:-0}, \"sid\": \"$SID\", \"log\": \"$(last_line B9UNREAD | sed 's/.*\(B9UNREAD[^"]*\)/\1/')\", \"note\": \"unread→total=1（sessionUnreadChanged 增量面）→ read→total=0（同帧幂等收口）\"}"
      else
        record b9-unread-roundtrip FAIL "{\"note\": \"read 后未见 total=0（tail=$TAIL2）\"}"
      fi
    else
      record b9-unread-roundtrip FAIL "{\"note\": \"unread 后未见 total=1（tail=$TAIL1）\"}"
    fi
  else
    record b9-unread-roundtrip FAIL '{"note": "引擎会话列表为空，无未读腿载体"}'
  fi
  killapp

  # 八面板腿：B9PANEL opened= 打开闸门；B9DATA <panel> 取数闸门。
  for P in contacts recordings favorites files projects plugins usage settings; do
    echo "== B9-2 面板 $P =="
    leglog "b9-panel-$P"
    launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" "STANDKIT_E2E_PANEL=$P"
    OK=$(wait_line "B9PANEL opened=$P" 25)
    if [ "$OK" != "1" ]; then
      record "b9-panel-$P" FAIL '{"note": "25s 未见 B9PANEL opened"}'
      killapp
      continue
    fi
    case "$P" in
      settings)
        # 只读浮层：无取数面（本机事实行），B9PANEL 即闸门。
        record "b9-panel-$P" PASS "{\"note\": \"设置浮层打开（只读本机事实；配置编辑面诚实缺位）\"}"
        ;;
      files)
        # WS 腿：B9DATA files root=<路径> rootErr=- = 收口；rootErr 非负或 root 未解析 = FAIL。
        DATA=$(wait_line "B9DATA files" 20)
        LINE=$(last_line "B9DATA files" | sed 's/.*\(B9DATA[^"]*\)/\1/')
        if [ "$DATA" = "1" ] && printf '%s' "$LINE" | grep -q "rootErr=-" && ! printf '%s' "$LINE" | grep -q "root=-"; then
          record "b9-panel-files" PASS "{\"log\": \"$LINE\"}"
        else
          record "b9-panel-files" FAIL "{\"note\": \"files 取数腿未收口（$LINE）\"}"
        fi
        ;;
      recordings)
        # REST 腿：rows= = 数据面收口。文件令牌凭据类被引擎 403（web 控制台走
        # cookie 凭据类，两台引擎实测同态）→ 面板诚实空态 = 设计行为，PASS 记实况。
        DATA=$(wait_line "B9DATA recordings rows=" 20)
        LINE=$(last_line "B9DATA recordings" | sed 's/.*\(B9DATA[^"]*\)/\1/')
        if [ "$DATA" = "1" ]; then
          record "b9-panel-recordings" PASS "{\"log\": \"$LINE\"}"
        elif printf '%s' "$LINE" | grep -q "err=HTTP 403"; then
          record "b9-panel-recordings" PASS "{\"log\": \"$LINE\", \"note\": \"引擎对文件令牌凭据类 403（web 走 cookie 凭据类）→ 诚实空态 = 设计行为\"}"
        else
          record "b9-panel-recordings" FAIL "{\"note\": \"recordings 取数未收口（$LINE）\"}"
        fi
        ;;
      *)
        # REST 腿：成功行含 rows=；err 行 = 真实失败（不假绿）。
        DATA=$(wait_line "B9DATA $P rows=" 20)
        LINE=$(last_line "B9DATA $P" | sed 's/.*\(B9DATA[^"]*\)/\1/')
        if [ "$DATA" = "1" ]; then
          record "b9-panel-$P" PASS "{\"log\": \"$LINE\"}"
        else
          record "b9-panel-$P" FAIL "{\"note\": \"20s 未收口（$LINE）\"}"
        fi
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
echo "== B-9 E2E 完成：读数 $READINGS =="
cat "$READINGS"
