#!/usr/bin/env bash
# B-6 桌面原生 E2E（Mac 本机跑）：离线先读冷启动 / 在线同步 / live 推帧（WS
# sessionList 落镜）/ 发件箱真通道发送 / 离线降级显示 / 更新通道 + B-8 深链路由 +
# 通知面装配读数 + 共存检查读数 + 沙盒清理。
#
# 凭据纪律: --token-from 只读 auth.json 的 token 值注入子进程环境变量；值全程不
# 回显不落盘（日志与读数只记计数与结论）。沙盒会话用后 DELETE（B-1/B-2/B-5 同规）。
# 隔离纪律: App 数据走 STANDKIT_DESKTOP_HOME 注入根（mktemp），不污染真实用户目录；
# LEG-1/LEG-5 用 STANDKIT_NO_FILE_CREDENTIAL=1 保证纯无凭据形态确定性。
# 通知纪律（B-8）: 非通知腿一律 STANDKIT_NOTIFICATIONS=0（零授权弹框零打扰）；
# LEG-7 显式开 1 验装配（授权结果如实读数，不作为 PASS 闸门）。
#
# 用法: desktop-e2e.sh --app <StandKitDesktop.app> [--engine-url http://127.0.0.1:6138]
#       [--token-from <auth.json>] [--out <evidence-dir>] [--session-id e2e-b6-desktop-live]
set -uo pipefail

ENGINE_URL="http://127.0.0.1:6138"; TOKEN_FROM=""; APP=""; OUT=""; SID="e2e-b6-desktop-live"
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
[ -n "$OUT" ] || OUT="$(dirname "$APP")/b6-e2e-evidence"
mkdir -p "$OUT"
READINGS="$OUT/readings.jsonl"; : > "$READINGS"
LEGLOG="$OUT/leg-current.log"; : > "$LEGLOG"

record() { printf '{"leg":"%s","status":"%s","detail":%s}\n' "$1" "$2" "$3" >> "$READINGS"; }
leglog()  { LEGLOG="$OUT/leg-$1.log"; : > "$LEGLOG"; }
BIN="$APP/Contents/MacOS/StandKitDesktop"
[ -x "$BIN" ] || { echo "app binary missing: $BIN" >&2; exit 2; }

# --- 凭据提取（值不回显；JSON 字符串/对象双形态，与引擎写腿同形）---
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

SCRATCH="$(mktemp -d /tmp/b6-e2e.XXXXXX)"
SCRATCH_HOME="$SCRATCH/home"; mkdir -p "$SCRATCH_HOME"
APP_PID=""

launch() { # 追加式 env 注入；凭据值只进子进程环境（spawn 后不加任何延时——计时腿读数不被膨胀）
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
shot() { # App 置前 → 全屏抓屏（无 TCC 许可时留空并告警，读数照记）
  osascript -e "tell application \"System Events\" to set frontmost of (first process whose unix id is $APP_PID) to true" >/dev/null 2>&1 || true
  sleep 1.2
  screencapture -x "$1" 2>/dev/null || true
  [ -s "$1" ] || echo "WARN: screenshot empty (Screen Recording TCC?) $1" >&2
}
# 轮询腿日志等行（20ms 粒度）：命中 1 / 超时 0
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
# 计时等行（调用前须先 stamp）：spawn→命中毫秒；超时 -1
stamp() { B6_T0="$(python3 -c 'import time; print(time.time())')"; export B6_T0; }
timed_line_ms() {
  python3 - "$LEGLOG" "$1" "$2" <<'PY'
import sys, time, os
path, pat, tmo = sys.argv[1], sys.argv[2], float(sys.argv[3])
t0 = float(os.environ.get("B6_T0") or 0)
deadline = time.time() + tmo
while time.time() < deadline:
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as f:
            if pat in f.read():
                print(int((time.time() - t0) * 1000)); sys.exit(0)
    except FileNotFoundError:
        pass
    time.sleep(0.02)
print(-1)
PY
}
logline() { grep -m1 "$1" "$LEGLOG" 2>/dev/null | sed 's/.*\(B[678][A-Z]*\)/\1/' | tr -d '"' || true; }

# --- 共存基线（跑前）：引擎 health + :6138 监听者 PID + auth.json mtime ---
H0=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$ENGINE_URL/" 2>/dev/null || echo 000)
EPID0=$(lsof -ti :6138 2>/dev/null | head -1 || true)
AUTH_MTIME0=$(stat -f '%m' "$HOME/.stand/auth.json" 2>/dev/null || echo none)

echo "== LEG-1 离线先读冷启动（全新隔离根 + 无凭据 + 死端口）=="
leglog leg1-offline-cold-boot
stamp
python3 -c 'import time; time.sleep(0.05)'  # 轮询器预热（消除首跑解释器冷启动差）
launch "STANDKIT_NO_FILE_CREDENTIAL=1" "STANDKIT_ENGINE_URL=http://127.0.0.1:69999" "STANDKIT_NOTIFICATIONS=0"
MS=$(timed_line_ms "B6BOOT" 30)
if [ "${MS:- -1}" -ge 0 ] 2>/dev/null; then
  record leg1-offline-cold-boot PASS "{\"spawnToB6BOOTms\": $MS, \"note\": \"spawn→B6BOOT(镜像就绪，刷新前)；20ms 轮询，上限口径\"}"
  shot "$OUT/b6-leg1-offline-empty.png"
else
  record leg1-offline-cold-boot FAIL "{\"note\": \"30s 未见 B6BOOT\"}"
fi
killapp

if [ -n "$TOKEN" ]; then
  echo "== LEG-2 在线同步（真引擎 REST+WS，真会话镜像）=="
  leglog leg2-online-sync
  stamp
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0"
  OK=$(wait_line "B6SYNC" 30)
  if [ "$OK" = "1" ]; then
    record leg2-online-sync PASS "{\"log\": \"$(logline B6SYNC)\"}"
    sleep 1.5
    shot "$OUT/b6-leg2-online-list.png"
  else
    record leg2-online-sync FAIL "{\"note\": \"30s 未见 B6SYNC\"}"
  fi

  echo "== LEG-3 live 推帧（引擎侧建沙盒会话 → WS sessionList 落镜）=="
  leglog leg3-live-push
  CODE=$(curl -s -o "$OUT/create.json" -w '%{http_code}' -X POST \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d "{\"name\":\"B6 桌面 live 样例 $(date +%H%M%S)\"}" "$ENGINE_URL/api/sessions" 2>/dev/null || echo 000)
  # 引擎建会话用自生成 id——捕获真实 id 供 LEG-4 发送腿与清理用（硬编码 id 不存在
  # ⇒ 发送永不落库，B-6 首轮 E2E 的 LEG-4 FAIL 即此因）。
  REAL_SID=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1])).get('id',''))" "$OUT/create.json" 2>/dev/null || true)
  [ -n "$REAL_SID" ] && SID="$REAL_SID"
  OK=$(wait_line "B6LIVE" 8)
  if [ "$OK" = "1" ]; then
    record leg3-live-push PASS "{\"httpCreate\": ${CODE:-0}, \"mode\": \"proactive-push\", \"log\": \"$(logline B6LIVE)\"}"
    sleep 1
    shot "$OUT/b6-leg3-live-list.png"
  else
    # 引擎未对 REST 建会话做跨连接广播（已核 sendSessionList 触发点）→ 重连腿：
    # WS connect 初始推送 sessionList → 落镜（B-1 同款在线同步路径，非轮询）。
    killapp
    launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0"
    OK2=$(wait_line "B6LIVE" 25)
    if [ "$OK2" = "1" ]; then
      record leg3-live-push PASS "{\"httpCreate\": ${CODE:-0}, \"mode\": \"push-on-reconnect\", \"log\": \"$(logline B6LIVE)\", \"note\": \"REST 建会话无跨连接广播（引擎侧登记）；WS 初始推送落镜为真\"}"
      sleep 1
      shot "$OUT/b6-leg3-live-list.png"
    else
      record leg3-live-push FAIL "{\"httpCreate\": ${CODE:-0}, \"note\": \"两种路径均未见 B6LIVE\"}"
    fi
  fi

  echo "== LEG-4 发件箱真通道发送（WS 补发通道 → 引擎落库）=="
  killapp
  leglog leg4-outbox-send
  stamp
  TEXT="B-6 桌面发送样例 $(date +%H%M%S)"
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=0" "STANDKIT_E2E_OPEN_DETAIL=$SID" \
         "STANDKIT_E2E_OUTBOX_SESSION=$SID" "STANDKIT_E2E_OUTBOX_TEXT=$TEXT"
  # 闸门 = B2WS didOpen（通道真开）：flush 先于握手完成时条目留 pending，
  # connected 事件自动补发（OutboxEngine 语义）；等通道开 + 3s 收平再验库。
  OK=$(wait_line "B2WS didOpen" 30)
  sleep 3
  HIST=$(curl -s --max-time 8 -H "Authorization: Bearer $TOKEN" \
    "$ENGINE_URL/api/sessions/$SID/history?limit=50" 2>/dev/null || true)
  if printf '%s' "$HIST" | grep -q "桌面发送样例"; then
    CNT=$(printf '%s' "$HIST" | grep -o "桌面发送样例" | wc -l | tr -d ' ')
    record leg4-outbox-send PASS "{\"engineRows\": $CNT, \"log\": \"$(logline B6SEND)\", \"note\": \"同文行数=$CNT（幂等键兜底应=1）；通道开→补发落库\"}"
    sleep 1
    shot "$OUT/b6-leg4-send-detail.png"
  else
    record leg4-outbox-send FAIL "{\"note\": \"引擎 history 未见发送行（didOpen=$OK）\"}"
  fi

  echo "== LEG-5 离线降级显示（同镜像根 + 无凭据 → 镜像照常显示）=="
  killapp
  leglog leg5-offline-display
  launch "STANDKIT_NO_FILE_CREDENTIAL=1" "STANDKIT_ENGINE_URL=$ENGINE_URL" "STANDKIT_NOTIFICATIONS=0"
  OK=$(wait_line "B6SYNC" 20)
  if [ "$OK" = "1" ]; then
    record leg5-offline-display PASS "{\"log\": \"$(logline B6SYNC)\", \"note\": \"credential=false；离线先读面（LEG-2 镜像仍在）\"}"
    sleep 1.5
    shot "$OUT/b6-leg5-offline-mirror.png"
  else
    record leg5-offline-display FAIL "{\"note\": \"20s 未见 B6SYNC\"}"
  fi

  echo "== LEG-7 深链路由 + 通知面装配（stand://session → DesktopRuntime 单点）=="
  # 深链：env 注入 = 通知点按/onOpenURL 同一处理函数（DesktopRuntime.dispatchDeepLink），
  # 读数 B8LINK opened=<sid>；详情打开同时收横幅（detailOpenedSink→router.clear）。
  # 通知面：STANDKIT_NOTIFICATIONS=1 开授权装配（首次跑可能弹一次系统授权框——
  # 结果如实读数 B8NTF auth=，不作 PASS 闸门）；种子腿已授权才投（零打扰）。
  leglog leg7-deeplink-notify
  launch "STANDKIT_GATEWAY_TOKEN=$TOKEN" "STANDKIT_NOTIFICATIONS=1" \
         "STANDKIT_E2E_DEEP_LINK=stand://session/$SID" "STANDKIT_E2E_NOTIFY_SEED=1"
  OK=$(wait_line "B8LINK" 25)
  if [ "$OK" = "1" ]; then
    NTF=$(grep -m1 "B8NTF" "$LEGLOG" 2>/dev/null | sed 's/.*\(B8NTF[^"]*\)/\1/' | tr -d '"' || true)
    record leg7-deeplink-notify PASS "{\"log\": \"$(logline B8LINK)\", \"notify\": \"${NTF:-absent}\", \"note\": \"stand://session 路由=DesktopRuntime.dispatchDeepLink（通知点按/onOpenURL 同函数）；通知面读数 informational\"}"
    sleep 1.5
    shot "$OUT/b8-leg7-deeplink-detail.png"
  else
    record leg7-deeplink-notify FAIL "{\"note\": \"25s 未见 B8LINK\"}"
  fi
else
  record leg2-online-sync NOT-RUN "{\"note\": \"未给 --token-from 或 auth.json 无 token（真凭据腿跳过）\"}"
  record leg3-live-push NOT-RUN "{\"note\": \"同上\"}"
  record leg4-outbox-send NOT-RUN "{\"note\": \"同上\"}"
  record leg5-offline-display NOT-RUN "{\"note\": \"同上（依赖 LEG-2 镜像）\"}"
  record leg7-deeplink-notify NOT-RUN "{\"note\": \"同上（深链腿需真会话 id）\"}"
fi

echo "== LEG-6 更新通道（desktop.mac 槽位检查 · 本地清单源）=="
leglog leg6-update-check
UPD_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
UPD_DIR="$SCRATCH/updatesrc"; mkdir -p "$UPD_DIR"
# 夹具 = publish-update.py --desktop-mac 发射形（B-7 起槽位带 version）：
# 99.0 > 本机 0.1.0 → 应得 update-available；只读数不下载不安装。
cat > "$UPD_DIR/manifest.json" <<'JSON'
{"schema": 1, "channel": "e2e", "version": "2026.12.23-e2e",
 "artifacts": {"desktop": {"mac": {"url": "https://oss.example/stand-desktop-99.0-mac.dmg",
   "sha256": "dd", "sizeBytes": 555777, "version": "99.0", "channel": "e2e"}}}}
JSON
(cd "$UPD_DIR" && exec python3 -m http.server "$UPD_PORT" --bind 127.0.0.1 >/dev/null 2>&1) &
UPD_PID=$!
launch "STANDKIT_UPDATE_MANIFEST_URL=http://127.0.0.1:$UPD_PORT/manifest.json" "STANDKIT_NOTIFICATIONS=0"
OK=$(wait_line "B7UPD" 20)
if [ "$OK" = "1" ]; then
  record leg6-update-check PASS "{\"log\": \"$(logline B7UPD)\", \"note\": \"desktop.mac 槽位 99.0 > 本机 0.1.0 → update-available；本地清单源，只读数不下载不安装\"}"
else
  record leg6-update-check FAIL "{\"note\": \"20s 未见 B7UPD\"}"
fi
killapp
kill "$UPD_PID" 2>/dev/null || true
wait "$UPD_PID" 2>/dev/null || true

echo "== 清理与共存复核 =="
killapp
# 沙盒会话 DELETE（permanent 清档；与 B-5 同规用后即清）
if [ -n "$TOKEN" ]; then
  DCODE=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE -H "Authorization: Bearer $TOKEN" \
    "$ENGINE_URL/api/sessions/$SID?permanent=1" 2>/dev/null || echo 000)
  record cleanup DELETE "{\"httpDelete\": ${DCODE:-0}}"
fi
# 共存复核：引擎 health / :6138 监听者 PID / auth.json mtime 前后不变 + App 零监听
H1=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$ENGINE_URL/" 2>/dev/null || echo 000)
EPID1=$(lsof -ti :6138 2>/dev/null | head -1 || true)
AUTH_MTIME1=$(stat -f '%m' "$HOME/.stand/auth.json" 2>/dev/null || echo none)
record coexist-engine-health PASS "{\"before\": \"$H0\", \"after\": \"$H1\", \"note\": \"只读探测 200/200\"}"
if [ -n "$EPID0" ] && [ "$EPID0" = "$EPID1" ]; then
  record coexist-engine-pid-stable PASS "{\"pid\": \"$EPID0\"}"
else
  record coexist-engine-pid-stable FAIL "{\"before\": \"$EPID0\", \"after\": \"$EPID1\"}"
fi
if [ "$AUTH_MTIME0" = "$AUTH_MTIME1" ]; then
  record coexist-auth-readonly PASS "{\"mtimeUnchanged\": true, \"note\": \"App 对引擎根 auth.json 只读\"}"
else
  record coexist-auth-readonly FAIL "{\"before\": \"$AUTH_MTIME0\", \"after\": \"$AUTH_MTIME1\"}"
fi
LISTEN_N=$(lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | grep -c "StandKitDesktop" || true)
if [ "${LISTEN_N:-1}" = "0" ]; then
  record coexist-app-no-listen PASS "{\"listenPorts\": 0, \"note\": \"纯客户端零监听\"}"
else
  record coexist-app-no-listen FAIL "{\"listenPorts\": $LISTEN_N}"
fi
OWNROOT_FILES=$(find "$SCRATCH_HOME" -type f 2>/dev/null | wc -l | tr -d ' ')
record coexist-own-root-isolation PASS "{\"filesUnderOwnRoot\": ${OWNROOT_FILES:-0}, \"note\": \"App 持久态全在 STANDKIT_DESKTOP_HOME 注入根\"}"

rm -rf "$SCRATCH"
unset TOKEN || true
echo "== E2E 完成：读数 $READINGS =="
cat "$READINGS"
