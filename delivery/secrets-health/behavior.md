# Behavior — secrets-missing-health（台账 #5492）

## Before / After comparison

```mermaid
flowchart TD
  subgraph BEFORE["改前（现状）"]
    A1[boot] --> A2[无任何密钥自检]
    A2 --> A3[引用悬空 = 模型全挂<br>界面只有英文 Credential reference is missing<br>无中文说明、无修复入口、无状态面]
    D1[SecretsStore.delete] --> D2[引擎日志一行]
    S1[account-sync 墓碑删除 deleteLocalSecret] --> S2[静默·零日志]
    S3[account-sync 物化写 writeLocalSecret] --> S4[静默·零日志]
  end
  subgraph AFTER["改后（本批）"]
    B1[boot] --> B2[SecretsHealth.bootCheck<br>解析 stand.json 全部 secret: 引用<br>值零读取]
    B2 -->|缺失| B3[ERROR：个数+引用名<br>快照入内存]
    B2 -->|齐| B4[INFO：全部在位]
    B3 --> B5[SecretsSyncRepair fiber<br>等传输就绪 ≤60s]
    B5 -->|就绪| B6[一次 syncNow → 复核<br>补回结果中文口径日志]
    B5 -->|超时| B7[INFO 交棒登录同步腿/巡检]
    B2 --> B8[巡检 fiber 每小时]
    B8 -->|齐→缺| B9[ERROR + 取证件<br>logs/secrets-missing-ts.json<br>目录清单：名/大小/时间·零内容]
    B8 -->|缺→齐| B10[INFO 已恢复]
    B3 --> B11[GET /api/health/secrets<br>零凭据·no-store<br>missing.count/refs]
    B11 --> B12[控制台顶部中文横幅<br>立即补配=POST sync/now<br>查看详情=引用清单<br>成功/失败/未登录 中文结果]
    D3[SecretsStore.delete] --> D4[引擎日志 + JSONL 审计<br>source=panel/perception/api]
    S5[deleteLocalSecret] --> S6[JSONL 审计 trigger=sync-tombstone]
    S7[writeLocalSecret] --> S8[JSONL 审计 action=write]
  end
```

明示不变（unchanged states）：

- 删除语义不变：引用拒删（409）、managed namespace 拒删（403）、confirm 闸、
  `Secret deleted` 引擎日志行全部原样——审计是旁路追加。
- syncNow 合并语义不变（LWW + 墓碑 + 设备作用域隔离）；审计不拦截、不改序。
- `/api/health` 及其既有键零改动；新读数走新端点 `/api/health/secrets`。
- 密钥值零暴露面不变：自检/巡检/审计/横幅只处理引用名与元数据，从不读密钥字节。
- 无密钥缺失时：无横幅、无告警、无审计行（boot 一条 INFO 对账行；巡检静默对账）。
