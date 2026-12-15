# open-session-bottom-20261216 — 点击任意会话从底部开始

## Viewport

- `before.png` / `after.png`: mobile **390×844** (deviceScaleFactor 3, `isMobile`,
  `hasTouch`), light theme, Chromium.
- Isolated real-engine evidence also captured desktop **1440×900** (same sessions);
  see `.stand/tmp/open-session-bottom-20261216/evidence/` (`*-desktop-1440x900-*.png`).

## Scenario

Same scenario and viewport in both images:

1. Main session (`ev-root-main`) open; user scrolls up 900px (`wheel(0, -900)`), so the
   follow latch `userPausedFollow` becomes true.
2. Open the Messages tab and click the temp-session row (`ev-temp-1`) — a real session
   rendered from the isolated engine's `sessionList`.

Before (`before.png`): the opened temp session stops mid-history — newest message is
off-screen behind the composer. Reading: `scrollTop=894`, `maxScroll=1794`,
`gap=900`, `rows=20`, `lastBottomVsInputTop=892.19`, `userPausedFollow=true`.

After (`after.png`): the same click lands at the newest message. Reading: `gap=0`,
`lastBottomVsInputTop=-7.81`, `userPausedFollow=false`, newest row `ev-temp-1 AI_39`
fully visible above the composer.

Additional readings from the same isolated run (`readings-real-engine.json`):

- before mobile cached temp reopen: `gap=6893`; after: `gap=0`.
- before mobile return to main: `gap=655`; after: `gap=0`.
- before desktop cached temp reopen: `gap=1189`; after: `gap=0`.
- before desktop return to main: `gap=2089`; after: `gap=0`.
- after: all 10 mobile+desktop rows (root boot/open, temp open, bot open, cached reopen,
  main return) `gap=0`, `landedBottom=true`.

Other session types (before/after, mobile+desktop) are in the evidence directory:
`root-boot`, `root-return`, `bot-open`, `temp-reopen-cached`.

## Fixture or command

Isolated instance (temporary home `D:/stand-tmp/osb-evidence/home-{before,after}`, ports
8777/8778; production `:6138` and `D:/stand-data` untouched):

```
java -Dnebflow.start.foreground=true -Dnebflow.webdist=dev \
  -cp "<resources-dir>;D:/stand/stand/target/scala-3.5.2/stand-assembly-2026.12.15-beta.1.jar" \
  nebflow.Main --home <temp-home> --port <8777|8778> --no-browser start
```

- `<resources-dir>` = `D:/stand-tmp/osb-base-featbase/src/main/resources` before
  (feat/base `6fdcb32da`), `D:/stand/stand/.stand/worktrees/open-session-bottom-20261216/src/main/resources`
  after.
- Fixture `_index.json`: `ev-root-main` (active main), `ev-temp-1`
  (`sessionKind=temp`), `ev-bot-1` (`sessionKind=bot`), each 40 user/ai turns in
  `sessions/<id>.ui.json`; auth via `/api/auth/console-ticket`; friend list API stubbed
  with `fm_api_mock` because the neblink relay is absent on the isolated instance
  (bot/temp rows still come from the real engine `sessionList`).
- Driver: `node .stand/tmp/open-session-bottom-20261216/evidence/real-engine-evidence.mjs`
  (before exit 0 with `before-not-bottom` list; after exit 0 with `after-not-bottom=none`).
- Automated regression spec: `node tests/open-session-bottom.spec.mjs`
  (`failures=0 records=19`, mobile 390×844 + desktop 1440×900; covers main/temp/bot
  session opens, same-session re-click, refresh restore, cached reopen, and
  friend-conversation open/reopen).
