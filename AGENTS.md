# Agent instructions

## Worktrees 与临时产物

worktree 放 `<project>/.stand/worktrees/<wtname>/`，用 `python3 scripts/stand-wt.py new|list|audit|clean` 管理（clean 默认 dry-run、未入库保留）。交付物放 `<project>/.stand/tmp/<wtname>/delivery/<batch>/`（过程证据放同级 `evidence/`；tmp TTL 7 天，证据永不提交；需入库的随合并进仓 `delivery/<batch>/`）。`MANIFEST.md` 由工具对账生成（路径/字节/mtime/时间/commit SHA），不要手填。忽略 `.stand/worktrees/` 和 `.stand/tmp/`。

## Branch and release discipline

- Use `feat/*` or `bug/*` for every batch branch (`fix/*` grandfathered; do not rename).
- 批完成后默认合并 feat/base，不等作者令（闸绿为前提；conflict/闸红才停报）。本条常设授予开发支 → feat/base 合并授权，优先于 merge-pipeline.md 的显式授权要求；stop-and-ask 仅适用 main/release。例外：作者明确要求的 demo 支放着不合并（作者令 2026-11-23/24）。
- 已合入 feat/base 的 feat/* / fix/* / bug/* 分支默认清理工作树（`git worktree remove`，禁 `--force`）与分支（`git branch -d`，禁 `-D`），仅 `pin=true`（作者指定 demo/保留支）例外；`archive/` 仅用于未合并废弃支（作者令 2026-11-23；2026-11-30 统一口径）。
- Do not push directly to USTC. Only the author opens USTC PRs and pushes release branches.
- Only the author lands changes on `main` after upstream verification, as a merge commit (`merge: promote <line> to main`, ruling 2026-11-19). Release defects: `bug/*` from `main`; after landing, the author picks the release line.
- Follow the complete branch model, guard instructions, and server-protection checklist in `CONTRIBUTING.md`. An override flag does not grant permission.

## 信号纪律

- 禁线只为保护运行中实例不被误杀：按 PID、端口和数据根识别，不要 kill 或重启运行中的实例（例如 PID 50915、端口 6138）。
- 自启隔离实例（JVM）由创建者回收：记录精确 PID，先 `kill -TERM <pid>`，核验 PID 不存在且端口无监听；必要时 `kill -KILL <pid>` 并复核；核验输出留作证据（放宽信号限制不取消此要求）。
- 禁止按模式大范围杀进程，例如 `pkill -f java`、`killall java`、`pkill sbt`。

## 环境 / 隔离实例约束

- **隔离实例铁律**：起隔离实例只能用全新空白的独立 home。禁止复制生产数据根（或任何真实数据根）的顶层文件，尤其 `device.json`、`neblink/`、`account-cloud-sync.json`、`auth.json`、`gateway-sessions.json`、`secrets/`、`lt-secrets/`、`coldstart-secrets`。需要带业务数据复现时，只拷脱敏的业务数据，身份与账号文件一律不拷。隔离实例不登录任何账号，用完即停。违反即事故。

## 出站网络层纪律

- 改或新增出站网络请求前，先读本文件与 `src/main/scala/nebflow/net/network-layer.md`；出站连接必须取道 `nebflow.net`（`HttpFaces` / `SocketFaces` / `NetLayer`），业务层不得裸建 `HttpClient` / `Socket` / `SocketChannel` / `HttpsURLConnection` 或绕过别名。

## 内置插件（seed）纪律

- **仓内单一事实源（发布就是最新）**：内置插件改动一律直接改仓内 `src/main/resources/seed/plugins/<name>/`；本地数据根 `<dataRoot>/plugins/<name>/` 只是运行面镜像，禁止只改本地不回流。`sbt assembly` 保证 jar 内 `seed/plugins/` 与仓内一致；`SeedService` 启动期按 digest 仲裁刷新 seed 包，保留「用户编辑 > 种子」保护（仅当 runtime digest == trust 基准才覆盖并预备份）。
- **自研插件不进 seed**：本地自研包（`via=local` / 独立仓库维护的包）严禁收编进 `src/main/resources/seed/plugins/` 或 `seed/manifest.json`（由 `SeedManifestCoverageSpec` K9-d 机械守卫）。
