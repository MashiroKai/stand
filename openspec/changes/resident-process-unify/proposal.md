# Resident Process Unify (常驻进程统一批 2026-12-21)

## Summary
- **Author ruling (verbatim)**: 「常驻进程是需要跟随stand启动而启动的」— resident processes must start with Stand; the two existing surfaces (auto-task panel 常驻进程 tab, background task panel 服务型 tasks) are to be clarified and unified into one.
- **Boot un-gate (hard requirement)**: `DaemonService.autoStart` boot fan-out no longer sits inside the 2026-11-03 `ProcessSeal` Mail/Heartbeat gates (default config = both sealed ⇒ resident processes never started with Stand). A new `ResidentBootPolicy` (single source in `nebflow.core.daemon`) pre-filters `daemons.json`: `autoStart=true` only; the engine-internal `perception-daemon` entry is excluded while the Mail realm is sealed. Duplicate-spawn protection stays: `start()` Running short-circuit + port pre-flight + stale-process reclaim runs first.
- **Single entry**: the background merged panel (`#bg-dropdown`) gains a 常驻进程 section (skeleton in `bgMergedPanel.js`, rows/actions in `daemons.js`). The auto-task panel drops its 常驻进程 tab/section (single duty: scheduled/conditional tasks). The dead header `#daemon-panel` (no opener since the merged-panel batch) and its mobile footnote face (`daemonFace.js`) are retired.
- **Boundary (stated in-product)**: 自动任务 = timed/condition-triggered forwards to the Bot; 常驻进程 = long-lived services that follow Stand startup, persisted in `daemons.json` (command/cwd/env/port/autoStart), crash state visible + auto-restart.
- **Non-goals**: persistent Bash background tasks (`服务型` badge) stay agent-session background commands (their restart-death is already visible as `interrupted-by-restart`); remote-device resident processes stay out of scope (engine-local DaemonService only).

## Trade-off
Unifying on DaemonService (persisted, supervised, boot-fan-out, self-heal) instead of promoting persistent Bash tasks to restartable services: rebuilding supervision for session-scoped shell commands would duplicate the engine. Creating a resident process stays agent-mediated (agent upserts `daemons.json` / `POST /api/daemons`); a create-form in the panel is a possible follow-up.
