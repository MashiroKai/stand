# state-machine — 交付配置面板（project-delivery-config-20261214）

## statediagram

面板状态机（`deliveryConfigPanel.js`，STORE_SYM = `Symbol.for('stand.deliveryConfigStore')`）：

```text
  ┌─────────┐  setDeliveryConfigProjects(names)   ┌──────────────┐
  │  empty  │ ──────────────────────────────────▶ │ loading      │
  └─────────┘   projectName ← names[0]（缺省选中）  └──────┬───────┘
       ▲                                                  │ GET delivery-config
       │ 名单清空                                          ▼
  ┌────┴─────┐   selectProject(name)               ┌──────────────┐
  │ loading  │ ──────────────────────────────────▶ │ ready        │◀─┐
  └──────────┘                                     └──────┬───────┘  │
       ▲                                                  │          │
       │                                                  │  setMode(A|B)（本地草稿，
       │ save() PUT 200                                   │  说明句随选切换，不落盘）
       │            ┌──────────────┐                      │          │
       └────────────│ saving       │                      │          │
       ┌────────────└──────┬───────┘                      │          │
       │ PUT 409（CAS 过期 / A→B 校验拒）                 │          │
       ▼                                                  │          │
  ┌──────────────┐  保存成功 / 重读 / 刷新（reject=null）│         │
  │ rejected     │ ─────────────────────────────────────────┴──────────┘
  └──────────────┘  拒绝框：✕ +「切换被拒绝：A → B」（或「保存被拒绝」）
                    + 一句人话原因 +「配置没改，还是 X」（无 HTTP 码 / code / 文件名）
```

Git 候选 / 证据视图（`gitEvidenceView.js`）与配置面板在**同一 scroll 槽位互斥**：

```text
  [config] scroll 无 data-cq-tab ──openGitEvidenceView──▶ [git] data-cq-tab="git"
     ▲                    （CSS：.cq-top-host 隐藏、.project-card 隐藏）      │
     └────────────── #cq-git-back（close：摘 host + 移除属性）◀───────────────┘
```

后端写路径（`DeliveryConfigStore.write`）状态机：

```text
  read(当前版本 v)
    ├─ expectedVersion ≠ v ──▶ 拒：「配置刚被其他人更新过，请刷新面板拿到最新版本后再保存」
    ├─ patch.mode 非法 ──▶ 拒：「模式只能是 A（手动开发）或 B（Auto FIFO Merge）」
    ├─ A→B 且（目标线空 / 基线空 / 门禁空）──▶ 拒（三句人话之一）
    ├─ 回环 decode[BranchPolicy] 失败 / integrationLine 空 ──▶ 拒
    └─ 全过 ──▶ version = v+1 原子落盘（未知字段保全）──▶ DeliveryNotify（异步，不拖响应）
```

## before

- **面板侧**：单一挂载模块 changeQueuePanel.js 内含 project/git 双 tab 状态机
  （`store.tab = 'project' | 'git'`，switchTab 就地切换）——配置只读（策略条灰字），
  无写路径、无版本对账、无通知。
- **后端**：branch-policy.json 只有引擎侧读取（DeliveryMergeCoordinator），无 REST
  写面；A→B 的前置校验（目标线 / 基线 / 门禁）不存在。

## after

- **面板侧**：配置面板常驻槽位（.cq-top-host），Git 证据视图为独立互斥槽位
  （.cq-git-host + data-cq-tab 属性）；配置面板状态机 = empty → loading → ready →
  saving → {ready | rejected}；草稿（mode/三输入）与已存配置分离，被拒时草稿保留、
  「配置没改，还是 X」明示服务端真相。
- **后端**：GET = 宽容读 + git 实读数字快照；PUT = CAS + A→B 人话校验 + 原子落盘
  （version 只增）+ 异步通知腿（成功才触发，失败只落日志）。
