# 幽灵行（RECORDING_NOT_FOUND）状态机 — 修前/修后

## Before（feat/base 815d9cc17）

列表点开一条后端已 404 的录音 ⇒ 详情页红字报死（`rm-note--err`「打不开这份录音 ·
错误码：RECORDING_NOT_FOUND」），幽灵行**永留列表**，每次点开都红一次；
重试/转发/取消/导出等动作臂 404 ⇒ 动作错误条红字，行不清除（作者实拍形态）。

## After（本分支）

404（`RECORDING_NOT_FOUND`）在**加载与全部动作臂**统一判定为幽灵行（`isGhostNotFound`）：
行就地移除（`dropGhostRow`）+ **中性** `rm-note` 提示（非 `rm-note--err`）+ 详情态复位
（`destroyAudio`）+ 退回列表（`nav.pop()` + `paintList()`）；动作臂同样清除后 return，
不再红字报死。非 404 错误走既有红字动作错误条，口径不变。

```mermaid
stateDiagram-v2
    direction LR
    state "修前（815d9cc17）" as before {
        [*] --> 列表含幽灵行
        列表含幽灵行 --> 详情红字报死: 点开（404）
        详情红字报死 --> 列表含幽灵行: 返回（行仍在，可再红）
    }
    state "修后（本分支）" as after {
        [*] --> 列表
        列表 --> 详情加载中: 点开
        详情加载中 --> 列表_中性提示: 404 ⇒ 就地移除+提示+pop
        列表_中性提示 --> [*]: 幽灵行已清除
    }
```

重试臂同理：INTERRUPTED/FAILED 行重试 → 404 ⇒ 就地清除（同图 after 分支）；
非 404（如引擎忙）⇒ 既有错误条不变。后端根因（owner 缺行）由启动补登消除，
前端兜底只对补登覆盖不到的残余幽灵行生效。
