# Tasks

- [x] SecretsHealth: ref scan + missing check + snapshot + boot check + patrol launch + evidence writer (SMH-REQ-001/003/004).
- [x] Boot wiring in GatewayMain: boot check leg after config load; patrol + repair fibers launched (SMH-SCN-001/002).
- [x] SecretsSyncRepair: bounded transport wait → syncNow → re-check → outcome log (SMH-REQ-002).
- [x] HealthRoutes: GET /api/health/secrets zero-credential no-store readout (SMH-REQ-004).
- [x] SecretsAudit + wiring: SecretsStore.delete(source), AccountCloudSyncService deleteLocalSecret/writeLocalSecret (SMH-REQ-006).
- [x] Frontend secretsBanner.js + index.html mount + chat.css styles + zh/en copy; desktop and mobile share the host (SMH-REQ-005).
- [x] Specs: SecretsHealthSpec, SecretsAuditSpec, HealthRoutesSpec additions, tests/secrets-banner.spec.mjs.
- [x] 定向 sbt testOnly + npm build + 相关静态闸在本工作树执行（读数见交付回执）— 本文件保持勾选与回执一致。
