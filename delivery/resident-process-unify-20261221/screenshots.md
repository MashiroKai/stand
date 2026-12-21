# screenshots.md — 常驻进程统一批（2026-12-21）

| Viewport | Scenario | Fixture or command |
| --- | --- | --- |
| desktop 1440×900 · dark | before：自动任务面板的常驻进程页签（旧宿主，被双封存从不随启动拉起）——`before.png` | `NEBFLOW_WEB_ROOT=<feat/base 检出>/src/main/resources/web node delivery/resident-process-unify-20261221/delivery-shots.mjs`；夹具 GET /api/daemons → dm-vite(running)+dm-api(crashed)；点 #reminder-btn 开面板 |
| desktop 1440×900 · dark | after：后台面板常驻进程分节（唯一入口）——`after.png`；分节签「常驻进程 · 1」、两行（运行中/异常退出 (1)）、端口链、行内动作 | `node delivery/resident-process-unify-20261221/delivery-shots.mjs`（worktree web 根）；同一夹具；点 #bgagent-indicator 开合并面板 |
| desktop 1440×900 · light/dark | 统一删除确认「删除常驻进程」浮于面板之上（dialog-unify T3/T4 改走后台面板行删除链路） | `npx playwright test tests/dialog-unify.spec.mjs`（截图 daemon-delete-confirm-{light,dark}.png 落 /tmp/nb-dialog-unify/shots/） |

生成脚本：`delivery/resident-process-unify-20261221/delivery-shots.mjs`（visual-harness MockWS + /api/daemons 动态应答，零端口）。
