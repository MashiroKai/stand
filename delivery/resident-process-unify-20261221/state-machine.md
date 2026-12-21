# state-machine.md — 常驻进程 boot 生命周期（统一批 2026-12-21）

## Before（双封存：boot 扇出被 Mail 门 + Heartbeat 门双闸锁死，autoStart 双开关默认 false）

```mermaid
stateDiagram-v2
    [*] --> SealedInGate: Stand boot（默认配置）
    SealedInGate --> SealedInGate: ProcessSeal Mail 门内 autoStart 不出闸（两开关默认 false）
    note right of SealedInGate
        daemons.json 里 autoStart=true 的条目
        永远等不到扇出 —— 「常驻进程没什么用」的根因
        手动 UI 拉起的进程也无重启续命契约
    end note
```

## After（boot 无条件扇出 + ResidentBootPolicy 单源预筛）

```mermaid
stateDiagram-v2
    [*] --> BootFanout: Stand boot（GatewayMain.scala:3423-3424 无条件）
    BootFanout --> Filtered: ResidentBootPolicy.bootConfigs(configs, perceptionSealed)
    Filtered --> Starting: autoStart=true 条目进 DaemonService.autoStartConfigs
    Filtered --> Dropped: autoStart=false 条目（含封存态 perception-daemon 残留）
    Starting --> Running: spawn 成功（新 pid）
    Starting --> StoppedPortOpen: 端口被外部进程占住（零重复 spawn，等端口释放接管）
    Running --> Running: 重复扇出 = Running 短路（零重复拉起）
    Running --> Crashed: 进程退出（自愈重试 restartMaxAttempts）
    Crashed --> Running: 退避重拉（指数封顶）
    Crashed --> Stopped: 放弃（面板显示 异常退出 (code)——失败状态可见）
    Running --> Stopped: stopAll（Stand 关停收尸 / 手动停止）
    Stopped --> Starting: 下一次 boot 扇出重新拉起（重启模拟用例钉死）
```

关键状态转移钉在 `DaemonResidentBootSpec`（3/3 绿）：重启模拟（旧实例 stopAll → 新实例 autoStartConfigs ⇒ 新 pid Running）、重复扇出零重复 spawn、端口被占零重复 spawn。
