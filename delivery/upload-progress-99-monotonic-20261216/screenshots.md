# Screenshots — 上传进度 99% → 确认中

## Viewport

- 390 × 844（`hasTouch: true`, `isMobile: true`，手机层聊天根页）。

## Scenario

- 手机主会话 `#input-bar` 选择 3 分块（`2 MiB + 2 MiB + 1 KiB`）的 `thesis.pdf`；
  三个分块均成功，`/api/uploads/{id}/complete` 被挂起（模拟慢隧道/服务端落盘确认窗口）。
- `before.png`（基线 `854a8897c`）：字节全部发出后进度环一直停在 `99%`，无服务端确认阶段。
- `after.png`（本分支）：全部块被服务端确认后进度环进入 `确认中`（`data-upload-phase=finalizing`，
  `aria-valuenow=99`），`/complete` 成功后环退场。

## Fixture or command

```bash
# 基线 web 资源来自 git archive 854a8897c（只读提取到 .stand/tmp/.../base-web）
node .stand/tmp/upload-progress-20261216/capture-before-after.mjs \
  --web .stand/tmp/upload-progress-20261216/base-web/src/main/resources/web \
  --out delivery/upload-progress-99-monotonic-20261216/before.png --expect "99%"

node .stand/tmp/upload-progress-20261216/capture-before-after.mjs \
  --web src/main/resources/web \
  --out delivery/upload-progress-99-monotonic-20261216/after.png --expect "确认中"
```

Mock API / WS 夹具与 `tests/upload-progress-monotonic.spec.mjs` 同源（init 返回 3 分块，分块 200，
`/complete` 挂起 30 s，WS 返回 `sessionList` 后在手机层 `navController.navigateTo('chat')` 切到聊天根页）。

![before](before.png)

![after](after.png)
