# behavior.md — 常驻进程统一批（2026-12-21）行为契约

## Before / After 一眼（mermaid 时序）

```mermaid
sequenceDiagram
    participant Boot as Stand boot
    participant GW as GatewayMain
    participant DS as DaemonService
    participant UI as 后台面板分节
    Note over Boot,UI: Before——boot 扇出被 Mail 门+Heartbeat 门双封存，UI 页签永不随启动出现
    Note over Boot,UI: After——boot 无条件扇出，分节随启动即见当前态
    Boot->>GW: 启动
    GW->>GW: reclaimStaleOrphans()
    GW->>DS: autoStartConfigs(ResidentBootPolicy.bootConfigs(configs, perceptionSealed))
    DS->>DS: Running 短路 / 端口被占让位 / spawn（新 pid）
    DS-->>UI: daemons.json 状态（面板 init 即取数）
    UI-->>UI: 行渲染 + 状态词 + 端口链 + 失败可见（异常退出 (code)）
```

## 两个「常驻进程」的定义（统一后口径）

| 面 | 定义 | 生命周期 | 入口 |
| --- | --- | --- | --- |
| **常驻进程（本批主角）** | 跟随 Stand 启动而启动的长期服务进程（命令/cwd/device/名称持久在 `daemons.json`） | 随 Stand boot 自动拉起（`GatewayMain.scala:3423-3424` 无条件扇出）；Running 短路零重复 spawn；崩溃自愈 + 健康检查 + 收尸（DaemonService 既有生命周期）；端口被外部占用时让位（Stopped + portOpen，端口释放后接管） | **后台面板分节（唯一入口）** |
| **后台服务型任务** | agent 会话内由 BashTool `persistent: true` 拉起的服务进程（dev server、watcher） | 会话生命周期；重启标记 interrupted-by-restart（临时任务是正确语义，不持久化） | 后台面板任务分节（不变） |

边界：自动任务面板 = 定时/条件触发的任务**转发**（单一职责，零常驻进程痕迹）；常驻进程 = 随 Stand 启动的长期服务。创建常驻进程仍走 agent 介导（写 daemons.json），本批不新增创建 UI。

## 行为契约（验收面 = tests/bg-resident-section.spec.mjs 18 检查 + DaemonResidentBootSpec 3 检查）

1. **随启动拉起**（硬要求）：新 service 实例读同一 daemons.json，boot 扇出把 autoStart=true 的常驻进程拉起来；重启模拟（旧实例 stopAll → 新实例 autoStartConfigs）得到新进程新 pid（`DaemonResidentBootSpec` 重启用例）。
2. **零重复拉起**：已在跑的（Running 短路）与端口被外部进程占住的（Stopped + portOpen）都不重复 spawn（两用例钉死）。
3. **失败状态可见**：crashed 行显示「异常退出 (code)」；stopped/starting/running 各有状态词与状态点；端口可达照旧可见（端口链）。
4. **唯一入口**：后台面板 `.bg-section-daemons` 分节 = 展示 + 行内动作（start/stop/restart/自动启动开关/日志/删除确认走统一弹窗「删除常驻进程」）；自动任务面板内零常驻进程痕迹（R5 三探针）；手机层同一 #bg-dropdown 载体页面化即达（R7）。
5. **空节收节**：0 条 ⇒ 整节 hidden，不摆空壳（R6）；签文案「常驻进程 · N」N=running 数。
6. **面板侧数据即时性**：init 即取数（refreshDaemons fire-and-forget），开面见到的是当前态，不等首个 5s 轮询。
7. **封存边界不变**：ProcessSeal Mail 封存态下，感知引擎内置条目（perception-daemon）被 `ResidentBootPolicy.bootConfigs` 剔除——历史残留不许被 boot 复活；感知在线时家族语义保留（prepare 已 upsert）。

## 验证读数（本席复跑）

- `sbt testOnly DaemonResidentBootSpec`：**3/3 绿**（evidence/sbt-DaemonResidentBootSpec.log）
- `sbt testOnly` daemon 家族四套件（ResidentBoot/Lifecycle/Daemon/BackoffDelay）：**32 通过 0 失败**（7 ignored = DaemonSpec 先在的真实进程用例；evidence/sbt-daemon-suite.log）
- `node tests/bg-resident-section.spec.mjs`：**18 PASS / 0 FAIL**（evidence/bg-resident-section-final.log）
- `node tests/autotask-panel-redesign.spec.mjs`：**30 PASS / 0 FAIL**；`node tests/uifix-glass.spec.mjs`：**29 PASS / 0 FAIL**
- `node tests/autotask-visual.spec.mjs`：81 PASS / **12 FAIL = feat/base 基线同形**（NEBFLOW_WEB_ROOT 指向 feat/base 检出复跑同为 81/12，先在红集合一致，零新增；evidence/autotask-visual.log + autotask-visual-BASE.log）
- dialog-unify（@playwright/test 套件，npx playwright test 直跑；node 直跑会报 beforeAll 环境错——运行器口径见 playwright.config.mjs）

## 红线遵守

未 push、未打 tag、未动 VERSION、未碰 :6138 / sidecar、未动凭据；主检出只读（sbt ≤2 并发）。
