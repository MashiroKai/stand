// _stuck-auto-restart-evidence.mjs — #5247 before/after screenshots for the
// stuck auto-exit notice card (chat face).
//
// Serves the REAL web tree through tests/_chat-face-harness.mjs (WS stub, zero
// backend). Pushes the same two WS frames on both legs:
//   taskStuck (action=frozen)  +  stuckAutoNotice (kind=frozen)
// before-leg: CHATFACE_WEB_ROOT=<baseline web export>  → baseline ignores
//             stuckAutoNotice (no handler) ⇒ no notice card in chat.
// after-leg : default web root (this branch)            → notice card rendered
//             (.row.notice > .notice-card.notice-info) via main.js onMessage.
//
// Run:
//   CHATFACE_WEB_ROOT=<tmp>/baseline-web node tests/_stuck-auto-restart-evidence.mjs before.png
//   node tests/_stuck-auto-restart-evidence.mjs after.png

import { chromium } from 'playwright';
import { bootChat, historyFixture, SID } from './_chat-face-harness.mjs';

const OUT = process.argv[2];
if (!OUT) {
  console.error('usage: node tests/_stuck-auto-restart-evidence.mjs <out.png>');
  process.exit(2);
}

const sid = 'delegate-auto-stuck-evidence';
const detail =
  "stuck auto-restart budget exhausted (2/2 in 5min): task 'build the widget' stuck 601s in tool " +
  "'Bash' (no progress); processes reclaimed; FROZEN (not failed). " +
  `Action: inspect 'Bash', then wake delegate:${sid} or cancel.`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
let push = null;
await bootChat(page, {
  history: historyFixture(3, { lastRole: 'ai' }),
  onWsRoute: (ws) => {
    push = (frame) => ws.send(JSON.stringify(frame));
  },
});
if (!push) throw new Error('WS stub route was not captured');
await page.waitForTimeout(300);
push({ type: 'taskStuck', sessionId: sid, rootSessionId: SID, stuckSecs: 601, action: 'frozen', reason: detail });
push({
  type: 'stuckAutoNotice',
  sessionId: sid,
  rootSessionId: SID,
  kind: 'frozen',
  task: 'build the widget',
  toolName: 'Bash',
  stuckSecs: 601,
  autoRestarts: 2,
  detail,
  frozenAt: Date.now(),
  wakeAddress: `delegate:${sid}`,
});
await page.waitForTimeout(600);
const cards = await page.locator('#chat .row.notice .notice-card.notice-info').count();
console.log(JSON.stringify({ out: OUT, webRoot: process.env.CHATFACE_WEB_ROOT || 'branch', noticeCards: cards }));
await page.screenshot({ path: OUT });
await browser.close();
