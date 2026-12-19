# State machine — secrets-missing-health（台账 #5492）

## Health state (per data root, SecretsHealth snapshot)

```mermaid
stateDiagram-v2
    [*] --> Unknown : boot
    Unknown --> Healthy : bootCheck 全部在位
    Unknown --> Missing : bootCheck 有悬空引用（ERROR + 快照）
    Healthy --> Missing : 巡检发现悬空（ERROR + 取证件 logs/secrets-missing-ts.json）
    Missing --> Missing : 巡检仍缺（数量/集合变化才打日志）
    Missing --> Healthy : 巡检全在位（INFO 已恢复）/ boot 补配复核为 0
    Missing --> Missing : boot 补配后仍缺（WARN：云端无对应条目）
    Healthy --> Healthy : 巡检对账（静默）
```

## Banner state (frontend, per console page)

```mermaid
stateDiagram-v2
    [*] --> Empty
    Empty --> Shown : 读数 missing.count ≥ 1（中文横幅 + 两键）
    Shown --> Shown : 补配失败/未登录（中文结果行，横幅保留）
    Shown --> Shown : 补配部分成功（中文结果行 + 详情刷新）
    Shown --> Empty : 补配成功且复查为 0（结果行短暂可见后摘除）
    Shown --> Empty : 下一轮轮询读到 0 缺失
    Empty --> Shown : 下一轮轮询读到 ≥ 1
```

## Audit record (per actual delete / sync materialize)

```mermaid
stateDiagram-v2
    [*] --> Deleting : delete(name, source)
    Deleting --> Refused : 404/403/409（零审计行）
    Deleting --> Audited : 文件真实删除
    Audited --> [*] : JSONL 追加 + 引擎日志镜像<br>（审计失败只吞，删除结果不变）
```
