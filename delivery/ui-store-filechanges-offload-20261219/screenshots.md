# #5496 screenshots（before / after）

- **Viewport**: 1280×800（桌面，zh-CN；Canvas 文件差异阅读面）
- **Scenario**: 委托回执行 `files[0]` 为轻量摘要（`diffOmitted:true`），点击交付小注打开 Canvas 阅读面后，
  `GET /api/sessions/<sid>/file-changes` 返回 `404 {found:false,error:"fileChanges not found"}`（模拟 sidecar
  缺失场景）。
  - before（基线 `49792a288` 的 web 树）：Canvas 显示可见诊断错误 `Diff not available (HTTP 404).`
  - after（本批）：Canvas 同一位置显示用户可读双行降级——「差异详情暂不可用」+「文件差异内容目前不随会话同步到
    其他设备；如果这条消息就是在当前设备生成的，重新运行该任务即可。」；`.nf-fc-empty` /
    `data-cv-hint="empty"` / `data-diff-mount-fail="1"` 标记保留，其它非 404 错误仍显示含诊断信息的文案。
- **Fixture or command**: 临时 Playwright 捕获脚本（route 拦截伺服真实 `web/` 树 + mock WS 注入委托终态帧；
  `/api/**/file-changes` 返回 404），分别对基线 web 树与当前 web 树截图；同路径另验 en 文案与 500 诊断文案：

```text
node target/tmp-capture-5496.mjs <baseline-web> zh-CN delivery/ui-store-filechanges-offload-20261219/before.png 404
node target/tmp-capture-5496.mjs src/main/resources/web zh-CN delivery/ui-store-filechanges-offload-20261219/after.png 404
node target/tmp-capture-5496.mjs src/main/resources/web en - 404
node target/tmp-capture-5496.mjs src/main/resources/web zh-CN - 500
```

![before](before.png)

![after](after.png)
