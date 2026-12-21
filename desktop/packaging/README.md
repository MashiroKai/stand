# 换新包 = 桌面版：引擎 jar 换包链路（B2-补）

桌面应用装上以后，「以后换新包」不再重装：把新引擎 jar 换进应用里的 `engine\` 目录，壳负责 sha256 校验、备份上一版、原子切换、重启引擎子进程、`/api/health` 读新版本；失败自动回滚。数据根零接触。

## 一句话链路

**新 feat/base 出引擎 jar（`sbt assembly`，或取现成 `stand-assembly-*.jar`）→ 写 sidecar 摘要 → 壳内「更换引擎包（本地 jar）」或脚本 `swap-engine-jar.ps1` → 壳校验 sha256 → 停引擎 → 备份旧包 → 原子换入 → 重启引擎 → `/api/health` 报新版本。**

## 两种入口（同一套代码路径）

| 入口 | 适用 | 侧写 |
|---|---|---|
| 托盘菜单「更换引擎包（本地 jar）…」 | 日常手工换包，壳不退出 | 文件选择器选 jar → 有 `<jar>.sha256` 则强校验，没有则弹确认框（显示算出的哈希，明示「未做自动校验」）→ 后台线程执行换包 → 窗口自动重载新控制台 |
| `--swap-jar <jar>`（可加 `--expect-sha256 <hex>`） | 脚本化/可重复链路 | 摘要必须有（sidecar 或 `--expect-sha256` 二选一，否则拒装）→ 壳启动时先校验、再停自有引擎、换包、然后正常拉起新引擎 |

两者共用 `swap.rs` 的同一套「校验→暂存→备份→原子切换」，差别只在交互与摘要策略。

## 校验规则（sha256）

- 文件旁有 `<jar>.sha256`（`sha256sum` 格式，裸 hex 或 `hex  文件名` 均可）→ **必须匹配，错则拒装**，运行中的引擎分毫不动。
- 脚本路径（`--swap-jar`）还接受 `--expect-sha256 <hex>`；两者都给时都要匹配。
- 托盘路径无 sidecar 时：弹出确认框展示计算出的哈希，用户确认才装（不假装校验过，设计 §五口径）。
- 暂存副本会复验哈希，装完再写一份 sidecar 到 `engine\stand-assembly-*.jar.sha256`。

## 目录与回滚

- 换入位置：`<安装目录>\engine\stand-assembly-*.jar`（非该命名模式的 jar 会按 `stand-assembly-<原名>.jar` 包装修入）。
- 备份：`<安装目录>\engine\backup\<旧包名>.prev-<时间戳>` + 同名 `.sha256`；最多保留 3 份，超出自动删最旧。
- **回退命令**（任选其一）：
  - 脚本：`powershell -NoProfile -ExecutionPolicy Bypass -File desktop\packaging\rollback-engine-jar.ps1 -HomePath <数据根> -Port <端口> [-InstallDir "<安装目录>"]`（取**最新**一份备份按其 sidecar 校验后原路换回；有多份备份且要指定某一份时，改用 `swap-engine-jar.ps1 -JarPath <安装目录>\engine\backup\<包>.prev-<时间戳> …`，备份名会自动恢复成原名换回）。
  - 手工：退出壳（托盘 Quit）→ 把 `engine\backup\<包>.prev-*` 复制回 `engine\` 覆盖 → 重新启动壳。

## 拒装/失败行为

- sha256 不匹配 → 拒装，日志记 `swap: rejected`，引擎继续用旧版服务。
- 新 jar 起不来（`wait_ready` 120s 失败）→ 自动回滚最新备份并重启，旧版继续服务；弹窗提示失败原因。
- 拒绝换包的情形：附着模式（引擎归另一个壳实例管）、`STAND_DESKTOP_JAR` 开发覆盖生效、exe 旁没有安装布局的 `engine\` 目录、端口被别的数据根/品牌占用。

## 完整命令（可重复链路）

```bash
# ① 出新包（需要 sbt 时；已有 jar 可跳过）
sbt assembly   # 产物 target/scala-3.5.2/stand-assembly-<版本>.jar

# ② 打一个自带新 jar 的安装包（新装机器用；已装机器跳到 ③）
powershell -NoProfile -ExecutionPolicy Bypass -File desktop\packaging\build-desktop-installer.ps1 \
  -JarPath <stand-assembly-新.jar>
#    → Stand Desktop_0.1.0_x64-setup.exe；静默安装：<exe> /S

# ③ 换包（已安装的桌面应用原地升级引擎）
powershell -NoProfile -ExecutionPolicy Bypass -File desktop\packaging\swap-engine-jar.ps1 \
  -JarPath <stand-assembly-新.jar> -HomePath <数据根> -Port <端口>
#    → 输出 engine version now: <新版本>

# ④ 验收
curl -s http://127.0.0.1:<端口>/api/health     # version 应为新 jar 的版本

# ⑤ 回退
powershell -NoProfile -ExecutionPolicy Bypass -File desktop\packaging\rollback-engine-jar.ps1 \
  -HomePath <数据根> -Port <端口>
```

注意：`swap-engine-jar.ps1` 会先停掉本安装目录的壳（引擎进程保留），再由带 `--swap-jar` 的新壳实例接管——托盘菜单路径则全程不重启壳。两者都要求「本壳拥有引擎」（附着模式不换包）。

## 已知边界

- **附着模式不换包**：壳附着到别的实例拉起的引擎时菜单置灰；先由拥有引擎的壳执行换包。
- **整包更新**（壳 + runtime + jar 一起换、发布清单 stable/beta）仍未做——本链路只覆盖引擎 jar 单换（设计 §五的「本地包」来源）；B3 清单来源另批。
- **引擎侧安装形态守卫未做**：应用装的引擎仍可被远端 fleet 更新脚本改布局（`InstallLayout` 只有 msi 守卫）；该守卫需改 Scala（sbt），等 root 放行另批落地。守卫上线前不要对应用装的引擎从控制台发更新。
