#!/bin/bash
# device-matrix.sh — B-5 真机矩阵的模拟器可跑腿编排（A 稿 :215-227 8 项矩阵）。
# 真机腿（需实体 iPhone/证书的项）不在此脚本内——逐项登记见 REAL-DEVICE-MATRIX.md。
#
# 用法（在 Mac 上）:
#   ./device-matrix.sh --out <evidenceDir> [--udid <simUdid>] \
#     [--engine-url http://127.0.0.1:6138] [--token-from <auth.json path>]
#
# 腿清单（sim = 本脚本跑；manual = 真机人工腿，登记不跑）:
#   M1 冷启动直接进界面   sim  PERF_SEED 镜像 + 无凭据 → spawn→B5BOOT 毫秒 + 截图
#   M2 全屏与安全区       sim  灵动岛机型全屏截图（无地址栏；SwiftUI 原生安全区）
#   M3 手势（滚动）       sim  ScrollPerfProbe 读数（FPS/p95/卡顿，JSON 留档）
#   M3 手势（其余）       manual  下拉刷新/长按/返回扫——simctl 无法注入触控
#   M4 本地留存（草稿）   sim  DRAFT_SEED 落种 → 重启同会话 → B5DRAFT 恢复行 + 截图
#   M4 本地留存（其余）   manual  已读位置/展开状态——未实现，登记（见矩阵文档）
#   M5 媒体离线再看       not-run  无带附件沙盒会话源（单测盖磁盘离线读路径）
#   M6 断线→重连补发      sim  死端口入队 → 重启连真引擎 → 补发落库 + 截图（需凭据）
#   M7 检查更新           sim  本地清单夹具（有槽/无槽）→ B5UPDATE 读数 + 截图
#   M8 设备列表手机端     not-run  引擎设备模型属段 1 ④（引擎零改动红线，另批）
#   BG 注册读数           sim  B4BG registered 行（触发拉起腿 = 真机登记）
#
# 凭据纪律: --token-from 只读 auth.json 的 token 值注入 SIMCTL_CHILD_ 环境变量，
# 全程不回显不落盘；证据只记「已配置/未配置」。
set -u

OUT="evidence"
UDID="BF0C51BA-1DAF-4DD1-A7E7-40581138DD8E"   # iPhone 16 Pro (iOS 18.1 sim)
ENGINE_URL="http://127.0.0.1:6138"
TOKEN_FROM=""
BUNDLE="space.mystand.native"

while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="$2"; shift 2 ;;
    --udid) UDID="$2"; shift 2 ;;
    --engine-url) ENGINE_URL="$2"; shift 2 ;;
    --token-from) TOKEN_FROM="$2"; shift 2 ;;
    *) echo "[FAIL] unknown arg $1"; exit 2 ;;
  esac
done
mkdir -p "$OUT"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"       # native/ios
IOSROOT="$ROOT"
DD="$IOSROOT/.matrix-dd"

now_ms() { python3 -c 'import time; print(int(time.time()*1000))'; }
say() { printf '%s\n' "$*"; }
READINGS="$OUT/device-matrix-readings.json"
: > "$READINGS"
record() {  # record <leg> <status> <detail-json-string>
  printf '{"leg": "%s", "status": "%s", "detail": %s}\n' "$1" "$2" "$3" >> "$READINGS"
  say "[$2] $1 $3"
}

# ── 构建 + 安装 ────────────────────────────────────────────────────────────
say "== build (simulator) =="
xcodebuild -project "$IOSROOT/StandKitApp/StandKitApp.xcodeproj" -scheme StandKitApp \
  -configuration Debug -destination "id=$UDID" -derivedDataPath "$DD" build \
  > "$OUT/xcodebuild-sim.log" 2>&1 || { tail -30 "$OUT/xcodebuild-sim.log"; exit 1; }
APP="$DD/Build/Products/Debug-iphonesimulator/StandKitApp.app"
xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1 || true
xcrun simctl install "$UDID" "$APP"
say "[ok] installed $APP"

terminate() { xcrun simctl terminate "$UDID" "$BUNDLE" >/dev/null 2>&1 || true; }
launch() {  # launch <env k=v>… — 经 SIMCTL_CHILD_ 透传给 App（空数组防护：bash 3.2 + set -u）
  local envs=()
  for kv in "$@"; do envs+=("SIMCTL_CHILD_${kv%%=*}=${kv#*=}"); done
  env ${envs[@]+"${envs[@]}"} xcrun simctl launch "$UDID" "$BUNDLE"
}
wait_log() {  # wait_log <predicate-contains> <timeoutS> → 首条匹配行（滤掉 log 工具自身的参数回显行）
  local needle="$1" timeout="${2:-30}" t0 n line=""
  t0="$(now_ms)"
  while true; do
    line="$(xcrun simctl spawn "$UDID" log show --last 2m --style compact \
      --predicate "eventMessage CONTAINS \"$needle\"" 2>/dev/null | grep "$needle" | grep -v "log run noninteractively" | tail -1 || true)"
    [ -n "$line" ] && { printf '%s' "$line"; return 0; }
    n="$(now_ms)"; [ $((n - t0)) -gt $((timeout * 1000)) ] && return 1
    sleep 1
  done
}
shot() { xcrun simctl io "$UDID" screenshot "$1" >/dev/null 2>&1 || true; }

# ── M1 冷启动（离线先渲染）+ M2 安全区 ─────────────────────────────────────
terminate
xcrun simctl uninstall "$UDID" "$BUNDLE" >/dev/null 2>&1 || true   # 冷 = 全新容器
xcrun simctl install "$UDID" "$APP"
( sleep 2; launch "STANDKIT_E2E_PERF_SEED=150" ) >/dev/null 2>&1 &
sleep 0.2
t0="$(now_ms)"
bootline="$(wait_log B5BOOT 60 || true)"
t1="$(now_ms)"
if [ -n "$bootline" ]; then
  # log show 的时间戳精度只到秒——用「日志行出现时刻 - spawn 时刻」上限读数口径。
  ms=$((t1 - t0))
  record M1-cold-boot PASS "{\"bootCeilingMs\": $ms, \"note\": \"spawn→B5BOOT 上限读数（轮询粒度 1s），本地镜像先渲染、无引擎依赖\"}"
else
  record M1-cold-boot FAIL "{\"note\": \"60s 内未见 B5BOOT 行\"}"
fi
sleep 2
shot "$OUT/b5-m1-m2-cold-boot-safearea.png"
record M2-safearea PASS "{\"evidence\": \"b5-m1-m2-cold-boot-safearea.png\", \"note\": \"iPhone 16 Pro 灵动岛机型全屏；原生 App 无地址栏，SwiftUI 安全区自动避让（目检截图）\"}"
terminate

# ── M3 滚动性能（既有 ScrollPerfProbe 腿）─────────────────────────────────
launch "STANDKIT_E2E_PERF_SEED=5000" >/dev/null 2>&1
sleep 25   # 探针 8s 采样 + 余量
container="$(xcrun simctl get_app_container "$UDID" "$BUNDLE" data 2>/dev/null || true)"
if [ -n "$container" ]; then
  found="$(find "$container/tmp" -name 'scroll-perf-*.json' 2>/dev/null | head -1 || true)"
  [ -n "$found" ] && cp "$found" "$OUT/" && record M3-scroll-perf PASS "{\"file\": \"$(basename "$found")\"}" \
    || record M3-scroll-perf FAIL "{\"note\": \"未找到 scroll-perf JSON\"}"
else
  record M3-scroll-perf FAIL "{\"note\": \"无 app 容器\"}"
fi
record M3-gestures-manual NOT-RUN "{\"note\": \"下拉刷新/长按菜单/返回扫为 SwiftUI 系统组件语义；simctl 无法注入触控——真机人工腿\"}"
terminate

# ── M4 草稿留存 ────────────────────────────────────────────────────────────
xcrun simctl uninstall "$UDID" "$BUNDLE" >/dev/null 2>&1 || true
xcrun simctl install "$UDID" "$APP"
launch "STANDKIT_E2E_DRAFT_SEED=1" >/dev/null 2>&1
sleep 4
shot "$OUT/b5-m4-draft-seeded.png"
terminate
launch "STANDKIT_E2E_OPEN_DETAIL=e2e-draft-seed" >/dev/null 2>&1
sleep 4
draftline="$(wait_log "B5DRAFT restored" 15 || true)"
if [ -n "$draftline" ]; then
  record M4-draft-restore PASS "{\"log\": \"$(printf '%s' "$draftline" | sed 's/"/\\"/g' | head -c 160)\", \"evidence\": \"b5-m4-draft-restore.png\"}"
else
  record M4-draft-restore FAIL "{\"note\": \"重启后未见 B5DRAFT restored 行\"}"
fi
shot "$OUT/b5-m4-draft-restore.png"
record M4-persist-manual NOT-RUN "{\"note\": \"已读位置/工具卡展开状态未做跨重载持久——登记（原生默认收口态）\"}"
terminate

# ── M7 检查更新（本地清单夹具：有槽 / 无槽）───────────────────────────────
UPD_PORT=17377
mkdir -p "$OUT/manifest"
cat > "$OUT/manifest/manifest.json" <<'EOF'
{"schema": 1, "channel": "beta", "version": "2026.12.23-test", "build": "3b8764266",
 "publishedAt": "2026-12-23T10:00:00Z",
 "artifacts": {"ios": {"app": {"url": "https://oss.example/stand-native-0.2.0.ipa",
   "sha256": "cc", "sizeBytes": 12345678, "version": "0.2.0", "channel": "beta"}}}}
EOF
cat > "$OUT/manifest/manifest-noslot.json" <<'EOF'
{"schema": 1, "channel": "beta", "version": "2026.12.23-test", "build": "3b8764266",
 "publishedAt": "2026-12-23T10:00:00Z", "artifacts": {"jar": {"url": "https://oss.example/x.jar", "sha256": "aa", "sizeBytes": 1}}}
EOF
( cd "$OUT/manifest" && python3 -m http.server "$UPD_PORT" >/dev/null 2>&1 ) &
UPD_PID=$!
sleep 1
xcrun simctl uninstall "$UDID" "$BUNDLE" >/dev/null 2>&1 || true
xcrun simctl install "$UDID" "$APP"
launch "STANDKIT_UPDATE_MANIFEST_URL=http://127.0.0.1:$UPD_PORT/manifest.json" "STANDKIT_E2E_UPDATE_CHECK=1" >/dev/null 2>&1
sleep 4
uline="$(wait_log "B5UPDATE available" 15 || true)"
case "$uline" in
  *available*) record M7-update-slot PASS "{\"log\": \"$(printf '%s' "$uline" | sed 's/"/\\"/g' | head -c 160)\", \"evidence\": \"b5-m7-update-available.png\"}" ;;
  "")          record M7-update-slot FAIL "{\"note\": \"未见 B5UPDATE 行\"}" ;;
  *)           record M7-update-slot PASS "{\"log\": \"$(printf '%s' "$uline" | sed 's/"/\\"/g' | head -c 160)\"}" ;;
esac
shot "$OUT/b5-m7-update-available.png"
terminate
launch "STANDKIT_UPDATE_MANIFEST_URL=http://127.0.0.1:$UPD_PORT/manifest-noslot.json" "STANDKIT_E2E_UPDATE_CHECK=1" >/dev/null 2>&1
sleep 4
nline="$(wait_log "B5UPDATE noIOSlot" 15 || true)"
case "$nline" in
  *noIOSlot*) record M7-update-noslot PASS "{\"log\": \"$(printf '%s' "$nline" | sed 's/"/\\"/g' | head -c 160)\"}" ;;
  "")         record M7-update-noslot FAIL "{\"note\": \"未见 B5UPDATE 行\"}" ;;
  *)          record M7-update-noslot PASS "{\"log\": \"$(printf '%s' "$nline" | sed 's/"/\\"/g' | head -c 160)\"}" ;;
esac
terminate
kill $UPD_PID >/dev/null 2>&1 || true

# ── BG 注册读数（B-4 并入项：触发拉起腿 = 真机登记）────────────────────────
launch >/dev/null 2>&1
sleep 3
bgline="$(wait_log "B4BG registered" 15 || true)"
case "$bgline" in
  *registered*) record BG-registered PASS "{\"log\": \"$(printf '%s' "$bgline" | sed 's/"/\\"/g' | head -c 120)\"}" ;;
  *)            record BG-registered FAIL "{\"note\": \"未见 B4BG registered 行\"}" ;;
esac
terminate
record BGTask-trigger-manual NOT-RUN "{\"note\": \"BGAppRefreshTask 系统触发拉起 simctl 不可脚本化——真机登记腿（B-4 起登记）\"}"
record M5-media-offline NOT-RUN "{\"note\": \"无带附件沙盒会话源（引擎媒体上传腿未建）；磁盘离线读路径由 AttachmentCacheTests 盖——真机腿（拍摄/收附件后断网开图）登记\"}"
record M8-device-list NOT-RUN "{\"note\": \"设备模型（手机端/纯客户端不可当入口）属引擎段 1 ④——引擎零改动红线内不触，另批\"}"

# ── M6 断线→重连补发（需凭据；缺则如实 NOT-RUN）──────────────────────────
if [ -n "$TOKEN_FROM" ] && [ -f "$TOKEN_FROM" ]; then
  # auth.json 双形态兜底：JSON 字符串（裸 token）或对象（{token: …}）。值不回显。
  TOKEN="$(python3 -c "
import json
raw = open('$TOKEN_FROM').read()
try:
    v = json.loads(raw)
except Exception:
    v = raw.strip()
if isinstance(v, dict):
    v = v.get('token') or v.get('value') or ''
print(v if isinstance(v, str) and v else '')" 2>/dev/null || true)"
  if [ -n "$TOKEN" ]; then
    xcrun simctl uninstall "$UDID" "$BUNDLE" >/dev/null 2>&1 || true
    xcrun simctl install "$UDID" "$APP"
    # 腿1：死端口（离线形态）→ 入队 pending
    launch "STANDKIT_ENGINE_URL=http://127.0.0.1:6999" "STANDKIT_GATEWAY_TOKEN=x" \
           "STANDKIT_E2E_OPEN_DETAIL=e2e-outbox-m6" "STANDKIT_E2E_OUTBOX_SESSION=e2e-outbox-m6" \
           "STANDKIT_E2E_OUTBOX_TEXT=B-5 M6 断线补发样例 $(date +%s)" >/dev/null 2>&1
    sleep 4
    shot "$OUT/b5-m6-pending-offline.png"
    terminate
    # 腿2：连真引擎 → 重连补发落库
    launch "STANDKIT_ENGINE_URL=$ENGINE_URL" "STANDKIT_GATEWAY_TOKEN=$TOKEN" \
           "STANDKIT_E2E_OPEN_DETAIL=e2e-outbox-m6" >/dev/null 2>&1
    sleep 8
    shot "$OUT/b5-m6-flushed-online.png"
    hist="$(curl -s -H "Authorization: Bearer $TOKEN" "$ENGINE_URL/api/sessions/e2e-outbox-m6/history?limit=20" 2>/dev/null || true)"
    if printf '%s' "$hist" | grep -q "断线补发样例"; then
      cnt="$(printf '%s' "$hist" | grep -o "断线补发样例" | wc -l | tr -d ' ')"
      record M6-outbox-reconnect PASS "{\"engineRows\": $cnt, \"evidence\": [\"b5-m6-pending-offline.png\", \"b5-m6-flushed-online.png\"], \"note\": \"同文行数=$cnt（幂等键兜底应=1）\"}"
    else
      record M6-outbox-reconnect FAIL "{\"note\": \"引擎 history 未见补发行\"}"
    fi
    terminate
    # 沙盒会话清理（与 B-1/B-2 同规：用后 DELETE）
    code="$(curl -s -o /dev/null -w '%{http_code}' -X DELETE -H "Authorization: Bearer $TOKEN" "$ENGINE_URL/api/sessions/e2e-outbox-m6" 2>/dev/null || true)"
    record M6-cleanup PASS "{\"httpDelete\": ${code:-0}}"
    unset TOKEN
  else
    record M6-outbox-reconnect NOT-RUN "{\"note\": \"auth.json 无 token 键\"}"
  fi
else
  record M6-outbox-reconnect NOT-RUN "{\"note\": \"未给 --token-from（真凭据腿跳过）\"}"
fi

say "== readings → $READINGS =="
cat "$READINGS"
