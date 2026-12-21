# Resident Process Unify — Spec Delta

## ADDED Requirements

### Requirement: 常驻进程跟随 Stand 启动
`daemons.json` 中 `autoStart=true` 的条目必须在引擎 boot 时被拉起，不依赖手动再启动，也不受邮件/心跳封存开关（`nebflow.mail.process.enabled` / `nebflow.heartbeat.enabled`）影响。

#### Scenario: 重启后自动拉起
- WHEN 引擎以全新进程实例启动（上一实例已停其常驻进程）且 daemons.json 含 autoStart=true 条目
- THEN boot 扇出（DaemonService.autoStartConfigs）将这些条目逐条拉起（Running，新 pid）
- AND 重复扇出零重复 spawn（Running 短路，pid 不变）

#### Scenario: 端口被外部进程占住时不重复拉起
- WHEN boot 扇出发现条目配置端口已被一个存活监听占用
- THEN 不 spawn 第二份进程（条目 Stopped + portOpen=true，pid 为空）
- AND 端口释放后由既有 low-rate takeover 自愈接管

#### Scenario: Mail 封存时不拉起引擎内置感知条目
- WHEN Mail 封存（nebflow.mail.process.enabled=false）且 daemons.json 残留历史 perception-daemon 条目
- THEN boot 扇出按 ResidentBootPolicy 剔除该条目（不 spawn）
- AND 用户 autoStart 条目照常拉起

### Requirement: 常驻进程唯一入口 = 后台面板
后台面板（#bg-dropdown）承载「常驻进程」分节；自动任务面板不再渲染任何常驻进程痕迹（页签/分节/行/日志弹层）。

#### Scenario: 后台面板分节
- WHEN 打开后台面板且存在常驻进程条目
- THEN .bg-section-daemons 可见，分节签 = 「常驻进程 · <running 数>」，每条目一行（状态点/名/状态词/端口链/命令/自启动开关/启停·重启·日志·配置·删除动作）
- AND crashed 条目状态词 = 「异常退出 (code)」（失败可见）

#### Scenario: 动作打到后端
- WHEN 行内启停/重启/自启动开关被点击
- THEN 对应 REST 端点（POST /api/daemons/:id/{start|stop|restart}、PUT /api/daemons/:id）被调用并回读状态

#### Scenario: 空节收节
- WHEN 无常驻进程条目
- THEN 整节 hidden（无空签、无空壳行）

#### Scenario: 自动任务面板旧宿主清零
- WHEN 打开自动任务面板
- THEN 无 [data-tab="daemon"]、无 .v2-daemon-row、无「常驻进程」分节签
