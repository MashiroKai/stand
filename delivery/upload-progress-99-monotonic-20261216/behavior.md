# 上传链路行为对比（Before / After）

## Before

```mermaid
sequenceDiagram
    participant UI as 手机前端 (uploader.js / chat.js)
    participant SRV as 服务端 UploadRoutes
    UI->>SRV: POST /api/uploads/init
    SRV-->>UI: uploadId
    par 4 并发分块
        UI->>SRV: PUT /chunks/0 (2 MiB)
        Note over UI,SRV: 服务端耗时 65–69 s > 浏览器 60 s 固定超时
        UI--xUI: XHR timeout → chunkLoaded[0]=0（进度回退）→ 重试
    end
    Note over UI: 每块 4 次尝试耗尽；从未调用 /complete
    UI->>UI: 百分比硬夹 99%，无确认阶段（或 complete 重放 404 误报失败）
```

## After

```mermaid
sequenceDiagram
    participant UI as 手机前端 (uploader.js / chat.js)
    participant SRV as 服务端 UploadRoutes
    UI->>SRV: POST /api/uploads/init（超时预算 ≥120 s）
    SRV-->>UI: uploadId
    par 4 并发分块
        UI->>SRV: PUT /chunks/0 (2 MiB，超时按载荷 120–240 s)
        SRV-->>UI: 200（服务端确认该块）
    end
    Note over UI: 进度高水位只升不降；重试不归零
    UI->>UI: emitProgress(total, 'finalizing') → 环显示「确认中」data-upload-phase=finalizing
    UI->>SRV: POST /api/uploads/{id}/complete（带超时）
    alt 成功 / 重放
        SRV-->>UI: 200（completedRef 幂等重放同一响应）
        UI->>UI: 环退场，附件进入 ready
    else 超时或业务失败
        SRV-->>UI: 4xx/5xx 或超时
        UI->>UI: 错误芯片 + 重试键 + 常驻失败原因（确定终态）
    end
```
