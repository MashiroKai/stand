# Tasks: Resident Process Unify (2026-12-21)

- [x] `DaemonService.autoStartConfigs(configs)` split from `autoStart(store)` (boot fan-out body, no seal gate)
- [x] `ResidentBootPolicy` in `nebflow/core/daemon/DaemonModel.scala` (autoStart filter + perception entry excluded while Mail sealed); `PerceptionDaemonDock.EntryId` re-sourced from it
- [x] `GatewayMain` boot leg: reclaim → Mail-gated perception prepare → unconditional `autoStartConfigs` fan-out → Mail-gated handshake (order preserved for the Mail-enabled path)
- [x] `todoV2Panel.js`: daemon tab/section/log modal/poll removed; auto-task panel = scheduled/conditional tasks only
- [x] `daemons.js`: dead `#daemon-panel` half removed (CSS/render/init/dead WS listener); bg-panel section renderer `initBgResidentSection` added
- [x] `bgMergedPanel.js`: `.bg-section-daemons` skeleton + empty-section hiding wired into the merged-panel chrome
- [x] `index.html`: `#daemon-panel` block deleted; `i18n.js` stale title applier removed; `mobile/bootstrap.js` daemonFace wiring removed; `js/mobile/daemonFace.js` deleted
- [x] CSS: dead daemon rules removed (mobileLayer/glass/split/todo-v2); `.bg-daemon-*` section styles added to chat.css (token-only)
- [x] Locales: `bg.sectionDaemons` + `bg.daemon.*` added (zh/en); dead `daemons.*` keys pruned; delete-confirm renamed to 常驻进程 terminology
- [x] Tests: `DaemonResidentBootSpec.scala` (policy pin + restart auto-start + no-duplicate); `tests/bg-resident-section.spec.mjs` (R1–R6 single-entry acceptance); `tests/autotask-panel-redesign.spec.mjs` / `tests/autotask-visual.spec.mjs` re-pointed; `tests/mobile-p4-daemons.spec.mjs` deleted (dead surface)
