# stand-desktop-rollout — 尾网设备默认装桌面版（一页用法）

> 尾网设备「默认更新为桌面版，而不是网页版」的执行件（作者令 2026-12-23 16:09）。
> 脚本与仓绑定、从仓内跑（同 `ops/bin/stand-jar-pull` 分类，不入 live）。
> **本页写的命令都可以先用 `--verify` / `--dry-run` 零触碰预演。**

```bash
REPO="<stand 仓 checkout>"          # 任一含本脚本的 checkout
DEV=kai                             # ~/.ssh/config 里的 ssh 别名（Tailscale 直达）

# ① 只读对照: 清单 desktop 槽位 + 设备平台/形态/引擎探测（零写入，不下载）
bash "$REPO/ops/bin/stand-desktop-rollout" --verify --device "$DEV"

# ② 全流程演练: 下载 + sha256 对账在控制器临时目录，设备零写入
bash "$REPO/ops/bin/stand-desktop-rollout" --dry-run --device "$DEV"

# ③ 实际安装: 下载→对账→scp→设备侧复验→静默装→形态复验
#    （设备旧引擎在跑时须显式 --stop-engine，走设备环回排水门优雅停）
bash "$REPO/ops/bin/stand-desktop-rollout" --device "$DEV" --stop-engine

# 变体
bash "$REPO/ops/bin/stand-desktop-rollout" --device "$DEV" --channel stable
bash "$REPO/ops/bin/stand-desktop-rollout" --device "$DEV" --platform mac    # 探测不出平台时必填
bash "$REPO/ops/bin/stand-desktop-rollout" --device "$DEV" --artifact <本地安装包> --platform win
```

## 一次更新所有设备（固定脚本，作者令 2026-12-23 17:33）

`ops/bin/stand-rollout-all` 把逐台调用封装成一条命令：按名册遍历尾网设备、逐台走同一套
三闸、失败不中断、最后输出简短汇总表（逐台日志留痕在 `$TMPDIR/stand-rollout-all-<ts>/`）。

```bash
REPO="<stand 仓 checkout>"

# ① 名册全体只读对照（零写入，不下载）
bash "$REPO/ops/bin/stand-rollout-all" --verify

# ② 名册全体演练（控制器临时目录下载，设备零写入）
bash "$REPO/ops/bin/stand-rollout-all" --dry-run

# ③ 名册全体实装（设备旧引擎在跑须显式 --stop-engine 排水门；
#    stdin 非 tty 时必须 --yes——编排侧先跑过 ①② 再加 --yes）
bash "$REPO/ops/bin/stand-rollout-all" --verify          # 先预演
bash "$REPO/ops/bin/stand-rollout-all" --yes --stop-engine

# 变体
bash "$REPO/ops/bin/stand-rollout-all" --only kai --only pc-20250724etea --yes --stop-engine
bash "$REPO/ops/bin/stand-rollout-all" --exclude desktop-spe3uda --dry-run
bash "$REPO/ops/bin/stand-rollout-all" --roster <名册文件> --verify   # 每行 `别名 [win|mac]`
```

- 默认名册 = 2026-12-23 tailnet 四台：`desktop-spe3uda win`（控制器本机）/ `kai win` /
  `pc-20250724etea win` / `mashiros-macbook-pro mac`，`--roster` 可整体替换。
- 设备引擎端口缺省按尾网现实传 **6138**（`--device-port` 可改）——stand-desktop-rollout
  自己的默认 8080 只在直调它时生效。
- 一台红只记 FAIL 不影响后续设备；退出码 = 有 FAIL 则 1。
- 幂等：已是桌面形态的设备记 SKIP（更新归壳托盘「检查更新」）。
```

## 它做什么（改动面）

1. 读官网统一发布清单 `manifest[-beta].json` 的 **`artifacts.desktop.<win|mac>`** 槽位
   （url/sha256/sizeBytes/channel；清单槽位由 `scripts/publish-update.py --desktop-win/--desktop-mac`
   发布，经同一 OSS 回读门）。
2. **政策闸（默认桌面版，不回退）**：清单缺槽位 ⇒ 拒绝并指路 publish-first，**绝不静默改发
   jar/网页形态**；设备已有 `stand-desktop.exe` / `Stand Desktop.app` ⇒ 拒绝（已是桌面形态，
   更新归壳托盘「检查更新」——引擎侧 D-2 守卫同语义）。
3. 双重完整性对账：控制器下载后 sha256 对账 + 设备侧落盘后 `certutil`/`shasum` 复验，不合即弃。
4. 安装：Windows = NSIS 静默 `/S`（currentUser，装到 `%LOCALAPPDATA%\Stand Desktop`）；
   macOS = `hdiutil attach` → `cp -R` 到 `/Applications`（不可写则 `~/Applications`）。
5. 设备旧引擎在跑 ⇒ 同数据根双引擎风险：默认拒绝；`--stop-engine` 显式授权后走设备环回
   `POST /api/shutdown`（Bearer 取自设备 auth.json，**令牌留在设备侧**，不进命令行/日志）。
6. 装后复验形态 + 打印回滚（win: `"%LOCALAPPDATA%\Stand Desktop\uninstall.exe" /S`；
   mac: 拖 App 入废纸篓）。**装完第一次启动是 GUI 动作，由作者在设备上点开一次**，此后壳自带
   引擎托管更新（托盘检查更新/换包），远端 jar 更新被 D-2 守卫拒收。

## 前置（一次性）

- ssh 免密：控制器 `~/.ssh/config` 给每台尾网设备配 `Host <别名>`（BatchMode；
  Windows 设备 sshd 默认 shell = cmd——`certutil`/`powershell` 可达即可）。
- 清单先有槽位：`python3 scripts/publish-update.py --jar <jar> --desktop-win <setup.exe>
  --desktop-mac <dmg> --channel beta`，website 仓 merge 后生效；缺槽位时本脚本按政策拒绝。
- 依赖（控制器）：bash3+ / python3 / curl / ssh+scp。目标设备：win 需 cmd+certutil+powershell；
  mac 需 hdiutil。

## Mac 上构建安装包（产物来源）

桌面壳 macOS 构建路径 = `desktop/packaging/build-desktop-installer.sh`（本批新增，.ps1 的
macOS 移植）：stage 引擎 jar + jlink runtime 后 `npm run tauri build -- --bundles app,dmg`。
要求 macOS 侧 rustup/cargo、node、Xcode CLT、JDK≥21（jlink）。签名：无证书，ad-hoc；
浏览器下载的 dmg 首启前 `xattr -dr com.apple.quarantine "/Applications/Stand Desktop.app"`。

## 回滚

```bash
# Windows 设备（ssh 上执行）:
"%LOCALAPPDATA%\Stand Desktop\uninstall.exe" /S
# macOS 设备: 拖「Stand Desktop」入废纸篓；引擎数据根 ~/.stand 不动
```
