#!/usr/bin/env bash
# =============================================================================
# Stand 手机端壳 — Mac 一键构建脚本（段 2M，iOS 优先；作者 2026-12-20 01:11 令）
#
# 用法（在 Mac 上，mobile/ 目录里）:
#   export IPHONE_UDID=00008101-XXXXXXXXXXXXXXXX        # iPhone UDID（Xcode → Devices 里可查）
#   export TEAM=XXXXXXXXXX                              # 可选；显式指定签名团队 ID（钥匙串探测误判时必用，
#                                                       # 如: TEAM=2Z93P9J26F ./ios/build-on-mac.sh）
#   export DEVELOPMENT_TEAM=XXXXXXXXXX                  # 同上（旧变量名，兼容保留）；都不设则自动从钥匙串探测
#   ./ios/build-on-mac.sh                               # 报 bad interpreter 时用: bash ios/build-on-mac.sh
#
# 产物: Debug .app，构建后自动 xcrun devicectl 装到 IPHONE_UDID 对应的 iPhone。
#
# 本脚本【不自动安装任何软件】。缺什么就打印用户目录级的安装命令，装完重跑。
#
# 人工前置步骤（只需一次）:
#   1. Xcode → Settings… → Accounts → 左下角 + → 用 Apple ID 登录（免费个人团队即可，
#      按 12-18 设计稿裁定④：免费签名，每 7 天重签一次——到期重跑本脚本即可）。
#   2. iPhone 用数据线连 Mac，第一次在 iPhone 上点「信任」；Xcode → Settings… →
#      Platforms/Devices 里能看到设备。iOS 16+ 需在 iPhone：设置 → 隐私与安全性 →
#      开发者模式 → 打开（重启手机生效）。
#   3. 首次启动 App 前的信任：iPhone 设置 → 通用 → VPN与设备管理 → 选中你的
#      开发者 App（Apple Development: <你的账号>）→ 信任。
# =============================================================================
grep -q $'\r' "$0" 2>/dev/null && { perl -pi -e 's/\r\n/\n/g' "$0" 2>/dev/null || { tr -d '\r' < "$0" > "$0.nocr" && mv "$0.nocr" "$0"; }; } && exec bash "$0" # CRLF 自愈：Windows autocrlf 检出会让本文件带 \r（本行是第一可执行行，行尾注释保证自身 CR 安全）；原地剥除后重启自身；剥除失败才落到下面的 set 行报错（根治在 .gitattributes 的 *.sh eol=lf）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
step() { printf '\n==> %s\n' "$*"; }
fail() { printf '\n[FAIL] %s\n' "$*" >&2; exit 2; }

step "0/9 目录: $ROOT"
[ -f package.json ] || fail "不在 mobile/ 工程里（应看到 package.json）"
[ -f www/index.html ] || fail "www/index.html 缺失——传输包不完整，请重新打传输包"

step "1/9 检查 Node（>=20）"
if ! command -v node >/dev/null 2>&1; then
  fail "未找到 node。用户目录级安装（不需要管理员）二选一：
  a) nvm:    curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash ; exec zsh ; nvm install 22
  b) 官方 pkg: https://nodejs.org 下载安装（写入 /usr/local，需管理员）
装好后重跑本脚本。"
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || fail "node 版本过低（$(node --version)），需要 >=20"
echo "node $(node --version) OK"

step "2/9 检查 CocoaPods"
if ! command -v pod >/dev/null 2>&1; then
  fail "未找到 pod（CocoaPods）。用户目录级安装（不需要管理员）:
  gem install cocoapods --user-install
  然后把它加进 PATH（zsh）:
  echo 'export PATH=\"$(ruby -e \"print Gem.user_dir\")/bin:\$PATH\"' >> ~/.zprofile ; exec zsh
装好后重跑本脚本。"
fi
echo "pod $(pod --version) OK"

step "3/9 npm ci（按 package-lock.json 锁定依赖）"
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
else
  echo "[warn] 无 package-lock.json，退回 npm install（不锁定）"
  npm install --no-audit --no-fund
fi

step "4/9 iOS 平台目录"
if [ ! -d ios/App ]; then
  npx cap add ios
else
  echo "ios/App 已存在，跳过 cap add"
fi

step "5/9 接入 ShellBridge 本地 Pod（宿主桥：info/probe/checkUpdate）"
rm -rf ios/ShellBridge
cp -R ios-plugin/ShellBridge ios/ShellBridge
python3 - <<'PY'
from pathlib import Path
pf = Path("ios/App/Podfile")
text = pf.read_text()
if "ShellBridge" not in text:
    lines = text.splitlines(keepends=True)
    out, done = [], False
    for line in lines:
        out.append(line)
        if not done and line.strip() == "capacitor_pods":
            out.append("  pod 'ShellBridge', :path => '../ShellBridge'\n")
            done = True
    if not done:
        raise SystemExit("[FAIL] Podfile 里找不到 capacitor_pods 段，请人工在 target 'App' 内加: pod 'ShellBridge', :path => '../ShellBridge'")
    pf.write_text("".join(out))
    print("Podfile: 已加入 ShellBridge 本地 Pod")
else:
    print("Podfile: ShellBridge 已在")
PY

step "6/9 界面包构建（A-1 壳内本地原点）+ cap sync ios + 插件注册表回填 + pod install"
node scripts/copy-bundle.mjs
npx cap sync ios
# Capacitor 只按 App 包内 capacitor.config.json 的 packageClassList 注册插件
# （CapacitorBridge.registerPlugins → NSClassFromString）。cap sync 只收集 npm 插件，
# 本地 Pod 壳桥不在名单里 ⇒ 每次装机都「浏览器开发模式」。这里幂等回填。
CC=ios/App/App/capacitor.config.json
[ -f "$CC" ] || fail "cap sync 未生成 $CC"
python3 - <<'PY'
from pathlib import Path
import json
p = Path("ios/App/App/capacitor.config.json")
cfg = json.loads(p.read_text())
lst = cfg.get("packageClassList") or []
if "ShellBridgePlugin" not in lst:
    cfg["packageClassList"] = lst + ["ShellBridgePlugin"]
    p.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
    print("capacitor.config.json: packageClassList 回填 ShellBridgePlugin")
else:
    print("capacitor.config.json: ShellBridgePlugin 已在 packageClassList")
PY
( cd ios/App && pod install )

step "7/9 局域网 HTTP 放行（ATS）与本地网络说明（幂等）"
PLIST="ios/App/App/Info.plist"
PB=/usr/libexec/PlistBuddy
[ -f "$PLIST" ] || fail "Info.plist 不存在: $PLIST"
"$PB" -c "Add :NSAppTransportSecurity dict" "$PLIST" 2>/dev/null || true
"$PB" -c "Add :NSAppTransportSecurity:NSAllowsArbitraryLoads bool true" "$PLIST" 2>/dev/null || true
"$PB" -c "Add :NSLocalNetworkUsageDescription string 'Stand 需要连接局域网内你自己的 Stand 引擎。'" "$PLIST" 2>/dev/null || true
echo "ATS/本地网络说明已就绪"

step "8/9 构建（Debug）"
# 签名团队解析：TEAM/DEVELOPMENT_TEAM 环境变量 > 证书 subject 的 OU（签发团队 ID）> 证书 CN 括号串（仅兜底）。
# 教训（2026-12-23 真机装机实测）：Apple Development 证书 CN 尾部括号串（如 (KAJ4782HNH)）不是团队 ID，
# 签发团队在证书 subject 的 OU=（本例 2Z93P9J26F）——把 CN 括号串喂给 DEVELOPMENT_TEAM 会让
# xcodebuild 自动签名选错团队而失败。这里通用解析证书 OU（openssl 读 subject），不硬编码任何团队 ID。
TEAM="${TEAM:-${DEVELOPMENT_TEAM:-}}"
CERT_NAME=""
if [ -z "$TEAM" ]; then
  CERT_NAME="$(security find-identity -v -p codesigning 2>/dev/null | grep -oE '"[^"]+"' | head -1 | tr -d '"' || true)"
  if [ -n "$CERT_NAME" ]; then
    TEAM="$(security find-certificate -c "$CERT_NAME" -p 2>/dev/null | openssl x509 -noout -subject 2>/dev/null | grep -oE 'OU *= *"?[A-Z0-9]{10}"?' | head -1 | grep -oE '[A-Z0-9]{10}' || true)"
  fi
fi
if [ -z "$TEAM" ]; then
  TEAM="$(security find-identity -v -p codesigning 2>/dev/null | grep -oE '\(([A-Z0-9]{10})\)' | head -1 | tr -d '()' || true)"
  if [ -n "$TEAM" ]; then
    echo "[warn] 团队 ID 取自证书 CN 括号串（兜底路径；签发团队在证书 OU，CN 括号串可能不是团队 ID）。"
    echo "[warn] 若 xcodebuild 签名失败，显式指定: TEAM=XXXXXXXXXX ./ios/build-on-mac.sh"
  fi
fi
if [ -z "$TEAM" ]; then
  fail "没有可用的签名身份（免费个人团队）。
请先做一次人工前置步骤（见脚本头部注释 / README）:
  Xcode → Settings… → Accounts → + → 登录 Apple ID
  然后重跑本脚本；若钥匙串探测拿错团队（CN 括号串 ≠ 签发团队，签发团队在证书 OU），
  显式指定团队 ID 重跑:  TEAM=XXXXXXXXXX ./ios/build-on-mac.sh"
fi
echo "签名团队: $TEAM"

if [ -n "${IPHONE_UDID:-}" ]; then
  DEST="id=${IPHONE_UDID}"
else
  echo "[warn] 未设 IPHONE_UDID——只构建不安装（产物: ios/App/build/Build/Products/Debug-iphoneos/）"
  DEST="generic/platform=iOS"
fi

xcodebuild \
  -workspace ios/App/App.xcworkspace \
  -scheme App \
  -configuration Debug \
  -destination "$DEST" \
  -derivedDataPath ios/App/build \
  -allowProvisioningUpdates \
  DEVELOPMENT_TEAM="$TEAM" \
  CODE_SIGN_STYLE=Automatic \
  build

APP="$(find ios/App/build/Build/Products/Debug-iphoneos -maxdepth 1 -name '*.app' 2>/dev/null | head -1 || true)"
[ -n "$APP" ] || fail "构建完成但没找到 .app 产物"
echo "[OK] 构建产物: $APP"

step "9/9 产物自检（壳桥编入 + ATS 放行）→ 安装"
# 壳桥必须编进宿主主二进制，否则启动退回「浏览器开发模式」：原生检测失效，
# 跨源 fetch 又被引擎 CORS 拦 ⇒ 首屏「连不上」（2026-12-22 上午装机事故的根因）。
BRIDGE_FOUND=0
for bin in "$APP/App" "$APP"/*.dylib; do
  [ -f "$bin" ] || continue
  if nm -gU "$bin" 2>/dev/null | grep -q "ShellBridgePlugin" || strings -a "$bin" 2>/dev/null | grep -q "ShellBridgePlugin"; then
    BRIDGE_FOUND=1
    break
  fi
done
[ "$BRIDGE_FOUND" = 1 ] || fail "构建产物里找不到 ShellBridgePlugin——宿主桥没编进主二进制，启动会退回『浏览器开发模式』（原生检测失效 + 引擎 CORS 拦 fetch ⇒ 首屏连不上）。修复：确认 ios-plugin/ShellBridge/ShellBridge.podspec 带 s.static_framework = true，重跑本脚本。"
echo "[OK] 壳桥已编入主二进制"

"$PB" -c "Print :NSAppTransportSecurity:NSAllowsArbitraryLoads" "$APP/Info.plist" >/dev/null 2>&1 \
  || fail "构建产物 Info.plist 缺 ATS 明文放行（NSAppTransportSecurity/NSAllowsArbitraryLoads）——重跑本脚本（step 7 幂等补写）。"
echo "[OK] ATS 明文放行在位"

grep -q "ShellBridgePlugin" "$APP/capacitor.config.json" 2>/dev/null \
  || fail "App 包内 capacitor.config.json 的 packageClassList 缺 ShellBridgePlugin——插件不会被注册（启动即『浏览器开发模式』）。重跑本脚本（step 6 幂等回填）。"
echo "[OK] 插件注册表 packageClassList 已含 ShellBridgePlugin"

if [ -n "${IPHONE_UDID:-}" ]; then
  xcrun devicectl device install app --device "$IPHONE_UDID" "$APP"
  echo "[OK] 已安装到 iPhone（$IPHONE_UDID）。首次启动信任: 设置 → 通用 → VPN与设备管理 → 信任开发者。"
  echo "启动后在壳首页填引擎地址（例如 192.168.1.10:6138）→ 检测 → 进入控制台。"
else
  echo "未设 IPHONE_UDID，跳过安装。"
fi
