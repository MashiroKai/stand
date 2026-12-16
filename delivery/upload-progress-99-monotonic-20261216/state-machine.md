# 上传进度状态机（Before / After）

## Before

```mermaid
stateDiagram-v2
    [*] --> Uploading
    Uploading --> Uploading: chunk 重试 chunkLoaded[idx]=0（进度总和回退）
    Uploading --> Stuck99: 字节发完，UI 百分比硬夹 99
    Stuck99 --> Stuck99: XHR 60s 超时重试 / complete 无超时挂起
    Stuck99 --> Ready: complete 200
    Stuck99 --> Error: complete 404（已提交重放被误报失败）
```

- `Uploading` 阶段：分块并发 4；任一请求 60 s 超时后重试，并把该块 `chunkLoaded[idx]` 归零 → 总进度回退。
- `Stuck99`：没有独立的「服务端确认/落盘」状态；字节发完后仍只显示 99%，直到 `/complete` 返回；`/complete` 无超时，重试重放还会得到 404。

## After

```mermaid
stateDiagram-v2
    [*] --> Uploading
    Uploading --> Uploading: 重试仅升不降（高水位 chunkLoaded + highWater）
    Uploading --> Finalizing: 全部分块/单件被服务端确认，emitProgress(total, finalizing)
    Finalizing --> Ready: complete 200 / 重放 200（幂等）
    Finalizing --> Error: complete 超时或 4xx/5xx（明确原因可重试）
    Uploading --> Error: 重试耗尽/业务拒绝（错误芯片 + 重试键 + 原因常驻）
```

- 超时预算随载荷放宽（120–240 s），避免把服务端已收下的慢块在浏览器侧掐断。
- 新增显式 `Finalizing`（UI「确认中 / Saving」、`data-upload-phase=finalizing`、`aria-valuenow=99`）：仅在服务端确认全部字节后进入，`/complete` 成功 → `Ready`（环退场），失败/超时 → `Error`（原因可见、可重试）。
- `complete` 对已提交 `uploadId` 的 10 分钟内重放返回同一 200 响应 → 不再误报失败。
