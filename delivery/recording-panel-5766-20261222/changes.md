# 录音面板四修批（#5766）— 后端变更说明

## What

- `src/main/scala/nebflow/gateway/OwnerStore.scala` 新增
  `adoptMissingResources(kind, resourceIds, ownerSub): IO[Int]`：对 `kind`+id **缺失**
  归属行的资源补登 `ownerSub`——只补缺、永不覆盖已有行；`adopted > 0` 才 persist；
  写入前 `isKnownOwner` 校验。
- `src/main/scala/nebflow/gateway/RecordingTasks.scala` `resumeOnBoot`：录音列表读出后
  调用 `OwnerStore.forDataRoot(PathUtil.dataRoot.toNIO).adoptMissingResources("recording",
  recs.map(_.id), ConsoleTicketStore.LocalAccountSub)`；补登数 > 0 时 `logger.warnSync`
  记录数量。
- `src/test/scala/nebflow/gateway/RecordingTasksSpec.scala` 新增回归测试：孤儿 Failed
  记录经重启恢复补登机器本地哨兵归属 `LocalAccountSub`；`gateway-owners.json` 已有行
  （`logto|user-A`）不被覆盖。

## Why

列表路由 `GET /api/recordings` 不过滤归属，而所有单条路由（GET /:id、retry、cancel、
export 等）fail-closed 于 `access.ownsResource("recording", id)`——`gateway-owners.json`
缺行的录音（他机导入、登记表回退、历史数据）于是「列表可见、点开/重试 404」，
作者实拍即 `RECORDING_NOT_FOUND · unknown recording rec-37119826`（台账 #5766 问题 1 根因）。
启动补登把本机存在的录音补回机器本地哨兵归属（`LocalAccountSub` = `local`），
GatewayOwnership 既有 compat 臂允许同机 Account 访问 `local` 行；跨机隔离与
Unknown/Bearer 的 fail-closed 行为不变。

## Impact

- 重启后本机录音不再「列表可见、点开 404」；被重启打断（Failed/INTERRUPTED）的
  转写重试随之真正可用（重试同样过 `ownsResource`，#5766 问题 2 的恢复路径闭环）。
- 只补缺行：任何已有归属（其他机器/其他用户）永不被覆盖；无写权限时静默跳过该行。
- 前端兜底独立存在：仍 404 的幽灵行由列表/详情就地清除 + 中性提示（不红字报死），
  见 behavior.md / state-machine.md。
- 测试读数：`sbt testOnly nebflow.gateway.RecordingTasksSpec`（见Finish 报告；
  含既有套件回归 + 新增补登用例）。
