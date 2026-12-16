# 手机端附件上传进度 99% 卡死 / 进度回退修复

## What

- `src/main/resources/web/js/input/uploader.js`
  - 请求超时从固定 60 s 改为按载荷预算：`uploadTimeoutMsFor(bytes)` = `max(120 s, ceil(bytes / 12 KiB/s) s)`，封顶 240 s；XHR 超时给出可重试的明确错误（`upload_timeout` / `408`，文案提示慢网或隧道拥塞）。生产日志实测 2 MiB 分块单块服务端耗时 10.8–69.3 s，旧 60 s 会在浏览器侧掐断已由服务端 200 收下的块。
  - 进度改为单调高水位：`emitProgress` 维护 `highWater`（只升不降），并上报 `phase: 'uploading' | 'finalizing'`；分块循环不再在重试时把 `chunkLoaded[idx]` 归零（仅 `next > chunkLoaded[idx]` 时上调）。
  - 只有全部块成功确认后（或单件上传响应成功后）才 `emitProgress(total, 'finalizing')`；浏览器发送缓冲到 100% 本身不触发 finalizing，避免重试中误标「确认中」。
  - `init` / `complete` 的 fetch 增加 AbortController 超时（`uploadTimeoutMsFor(0)` / `uploadTimeoutMsFor(total)`），超时抛出明确可重试错误，不再无限挂起。
- `src/main/resources/web/js/input/attachments.js`
  - 附件对象增加 `uploadPhase`（`uploading` / `finalizing` / `ready` / `error`）；进度回调对 `uploadedBytes` / `uploadProgress` 取高水位，保证 UI 不回退；成功/失败落地确定终态并保留错误原因。
- `src/main/resources/web/js/chat.js`
  - `decorateUploadState` / `updateAttachmentProgressUI`：上传阶段 99% 与 `finalizing` 阶段分离；进入 `finalizing` 后进度环加 `.att-finalizing`、`data-upload-phase="finalizing"`、`aria-valuenow="99"`，环内文案显示「确认中 / Saving」（`messages.attachFinalizing`），芯片 title 同步。
  - 失败芯片写入 `data-upload-error` 与 title；上传摘要行常驻首个失败原因（不再只有「N 个文件上传失败」）。
- `src/main/resources/web/js/locales/zh-CN.js`、`en.js`：新增 `messages.attachFinalizing`（确认中 / Saving）。
- `src/main/resources/web/css/input.css`、`mobileLayer.css`：确认中文案在环内的字号微调。
- `src/main/scala/nebflow/gateway/UploadRoutes.scala`
  - `complete` 增加短时（10 分钟 / 最多 64 条）已完成结果缓存 `completedRef`：对已提交并销毁的 `uploadId` 重放 `complete` 返回同一 `Ok` 响应（幂等），不再返回 404 把已落盘文件误报为失败。
- 测试
  - `tests/upload-progress-monotonic.spec.mjs`（新增）：A1/A2/A3 上传器级单调 + finalizing + 失败原因；B1/B2/B3 手机 DOM 级中间进度不回退、「确认中」阶段、`/complete` 成功后环退场、失败原因常驻；E 零 pageerror。
  - `src/test/scala/nebflow/gateway/rest/UploadRoutesSpec.scala`（新增）：已提交后重放 `complete` 返回相同 200 响应且文件 SHA 正确（幂等 finalize）。

## Why

生产日志（`D:\stand-data\logs\stand.log`，2026-12-16 23:01–23:07，`up-edb58b6c-3600-45d7-af49-d4bf83118301`）显示：手机经 link.mystand.space 隧道上传论文附件时，2 MiB 分块单块服务端耗时 51–69 s，超过旧前端固定 60 s XHR 超时，浏览器掐断已被服务端收下的分块并重试（每块 4 次尝试，共 20 次分块请求，从未发出 `/api/uploads/…/complete`）。同时旧代码在每次重试把该块已报字节归零 → 进度总和回退；UI 百分比硬夹 99 且没有服务端确认阶段；`complete` fetch 无超时且重放返回 404 → 页面无限停在 99% 或误报失败。同期 NebLink 隧道拥塞（lag scorecard `uplinkQueueDepth=64/64`、`inboxFull5m=148`、relay `HttpTimeoutException`）放大了单块耗时，但直接故障在前端超时/重试/进度与 complete 幂等性。

## Impact

- 正向：慢网/隧道拥塞下的 2 MiB 分块不会在 60 s 被误掐断；重试期间进度只升不降；全部字节被服务端确认后明确显示「确认中」（`finalizing`），随后成功（环退场）或失败（错误芯片 + 重试 + 原因），不再无限停在 99%；`complete` 重试幂等，不会把已落盘文件误报失败。
- 兼容性：`uploadAttachmentBinary` 的 `onProgress` 增加 `phase` 字段（旧字段 `loaded/total/fraction` 保留）；`messages.attachFinalizing` 为加性文案键；`complete` 成功响应体形状不变，仅新增对已完成 `uploadId` 的重放缓存（10 分钟 TTL）。
- 未改动：分块协议、并发池上限（4）、重试次数（3）与 NebLink 隧道实现；未改好友/群窗附件路径（`attachUpload.js` + `/api/attachments`）。
