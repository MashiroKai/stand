# 长会话滚动性能预算（B-3 · 台账 #5956 路线 B）

> 留档铁律：每次实测读数（环境 + 数字）追加进「实测读数」表；预算线被打破时先归档读数再修。

## 预算线（模拟器基线；真机矩阵 B-5 再校准）

| 指标 | 预算线 | 量具 |
|---|---|---|
| 尾窗读（200 行镜像读 + 显示重读） | ≤ 8 ms | 单测 `LongSessionPerfTests.testSeedAndRead5000Rows`（measure） |
| 全量读（5000 行一次拉平） | ≤ 120 ms | 同上 |
| 尾段覆盖写（5000 行镜像上 latest 页） | ≤ 40 ms | `testTailOverwriteOn5000RowMirror` |
| askUser 作答扫描（200 行窗） | ≤ 4 ms | `testResolvedAskScanCostOnWindow` |
| 滚动平均 FPS（5000+ 行会话，程序化贴底↔回顶 8s） | ≥ 45 FPS | ScrollPerfProbe（模拟器腿） |
| 滚动 p95 帧耗 | ≤ 34 ms | 同上 |
| 卡顿帧（>34ms） | ≤ 总帧 5% | 同上 |
| 内存（镜像 5000 行 + 尾窗 200 行渲染） | 无持续增长（LazyVStack 仅可见行） | 探针腿人工核查（无泄涨即过） |
| 内存足迹（B-4 新增；PERF_SEED=5000 三时点） | **装载后稳态**（mid→settled）增幅 < 20%，且 settled 与滚动收口足迹同量级（±20%）——boot→mid 是镜像装载成本，不计泄涨 | MemoryProbe（phys_footprint，NSLog B4MEM + mem-probe.json） |
| 滚动收口足迹（B-4 新增；ScrollPerfProbe reading） | 与 settled 同量级（±20%） | 同上（footprintKB 字段） |

**环境口径**：模拟器读数是回归基线（同 Mac 同模拟器可复现比对），不是真机预算——真机矩阵 B-5 跑全时重测并追加行。

## 实测读数

| 日期 | 环境 | 场景 | 读数 | 结论 |
|---|---|---|---|---|
| 2026-12-23 | iPhone 16 Pro 模拟器（iOS 26.4 sim runtime，bundle `space.mystand.native`） | `STANDKIT_E2E_PERF_SEED=5000`（镜像 5000 行 + 显示窗 200 行）→ 详情页 ScrollPerfProbe 程序化贴底↔回顶 8s | 帧 483 帧：avgFPS **60.4**（≥45 ✓）；p50 16.67ms；p95 **16.67ms**（≤34 ✓）；卡顿帧（>34ms）**1/483 = 0.2%**（≤5% ✓）；最长帧 232.95ms | **全过** |
| 2026-12-23 | 同上 | 同会话，截图读核（长列表滚动中） | 渲染正常、无白屏/错位；截图归档 `.stand/tmp/app-native-b3-20261223/`（库外） | 视觉 ✓ |
| 2026-12-23 | MacBook Pro（macOS，`swift test --filter LongSessionPerfTests`，XCTest measure） | 尾窗读（5000 行镜像 + 200 行显示重读） | avg **3ms**（迭代 2.2–3.4ms，n=5，RSD 17%） | ✓（预算 ≤8ms） |
| 2026-12-23 | 同上 | 全量读（5000 行一次拉平） | 迭代 [993ms 冷启, 126ms, 68ms]（n=3）；**稳态 68–126ms**，RSD 107%（冷启离群拉高） | **贴线**（预算 ≤120ms：68ms ✓；126ms 微超 5%；993ms 为首拉冷启=首次解码+镜像构建，与 UI 首拉同路径属预热） |
| 2026-12-23 | 同上 | 尾段覆盖写（5000 行镜像上 latest 页） | avg **1.4ms**（迭代 1.1–1.7ms，n=3，RSD 16%） | ✓（预算 ≤40ms） |
| 2026-12-23 | 同上 | askUser 作答扫描（200 行窗） | avg **1ms**（稳态 0.62–0.70ms，n=10，首迭代 3.6ms 冷扫） | ✓（预算 ≤4ms） |
| 2026-12-23 | MacBook Pro（同上，**B-4 重校准：n=3→10**，`testFullRead5000Rows` 显式 iterationCount） | 全量读（5000 行一次拉平） | avg **81ms**，RSD **7.3%**（≤10% 阈）；10 迭代 **[90.9, 84.1, 83.2, 80.7, 71.6, 81.2, 86.7, 82.8, 82.3, 70.1]ms** | **全过**（预算 ≤120ms：全部 10 迭代在线内；**B-3 的 126ms「贴线」确认为 n=3 样本噪声**——n=10 稳态带 70–91ms，993ms 型冷启离群未再现（seed 后首迭代 90.9ms 在线内，「冷启」仅首解码缓存冷，与镜像构建无关）；预算线维持 ≤120ms 不放宽） |
| 2026-12-23 | 同上（B-4 复跑读数） | 尾窗读 / 尾覆盖写 / ask 扫描 | 尾窗读 avg **4ms**（n=5，RSD 34%）；尾覆盖写 avg **1.2ms**（n=3）；ask 扫描 avg **1ms**（n=10，RSD 43%） | ✓（三条预算线同前） |
| 2026-12-23 | iPhone 16 Pro 模拟器（iOS 18.1 sim runtime，bundle `space.mystand.native`），`PERF_SEED=5000` + `MEM_PROBE=1` | MemoryProbe 三时点（boot/mid/settled） | boot **17.6 MiB**（18,034KB 空库启动）→ mid **41.9 MiB**（42,882KB，5000 行镜像装载后 5s）→ settled **46.0 MiB**（47,122KB，+30s 观察含滚动）| **装载后稳态增幅 9.9%**（mid→settled，<20% ✓）——装载成本 boot→mid 属产品数据面，不计泄涨；无持续增长迹象 | 
| 2026-12-23 | 同上 | 同会话 ScrollPerfProbe 程序化贴底↔回顶 8s | 帧 405 帧：avgFPS **50.6**（≥45 ✓）；p50 16.67ms；p95 **23.27ms**（≤34 ✓）；卡顿帧（>34ms）**12/405 = 3.0%**（≤5% ✓）；最长帧 214.69ms（首帧 hitch 同 B-3 口径）；收口足迹 footprintKB **46,946**（与 settled 47,122 差 -0.4%，同量级 ✓）| **全过**（读数与 B-3 同预算线量级；卡顿帧 12 帧含装载期首窗构建，仍在线内）|

读数附注：

- **232.95ms 单离群帧**为探针起始的首帧布局 hitch（LazyVStack 首挂 + 5000 行镜像构建同期），8s 内其余 482 帧 p95 均为 16.67ms（60Hz 单帧栅）；不作预算破坏。
- **内存腿（B-4 收口 B-3 开放项）**：`MemoryProbe`（task_vm_info.phys_footprint）三时点采样 + ScrollPerfProbe 读数携带 footprintKB——模拟器读数为回归基线；Instruments 真机腿 B-5 补（真机矩阵重测并追加行）。
- **全量读重校准（B-4）**：测试迭代数 3→10（`testFullRead5000Rows` 显式 iterationCount）；「贴线」确认为小样本噪声，预算线 ≤120ms 维持不放宽——「冷启分离」口径升级为「seed 后全迭代在线内，无冷启离群」（首迭代 90.9ms 仅首解码缓存冷）。
- 模拟器读数为**回归基线口径**（同 Mac 同模拟器可复现比对），非真机预算。


## 量具与证据

- 单测基准：`swift test --filter LongSessionPerfTests`（XCTest measure 输出，均值±σ）。
- 模拟器探针：App 壳 `STANDKIT_E2E_PERF_SEED=<n>` → 自动开详情 + `ScrollPerfProbe`（CADisplayLink 帧采样 + 程序化滚动 8s）→ JSON 落 App tmp（`scroll-perf-detail-*.json`）+ NSLog `B3PERF …`；证据按批归档 `.stand/tmp/`（库外）。
