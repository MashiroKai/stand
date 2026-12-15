// Regression: a reconnect/reconcile full `historyPage` tail frame must not wipe
// the older pages the reader scrolled up into (nor clamp the viewport back to
// newer messages). Also pins the bottom-follow experience.
//
// Run: node tests/scroll-up-reconnect-no-jump.spec.mjs
// Negative control (pre-fix web tree): NEBFLOW_WEB_ROOT=<baseline-web> node tests/scroll-up-reconnect-no-jump.spec.mjs
import assert from 'node:assert/strict';
import { createSession, loadPlaywright } from '../scripts/lib/visual-harness.mjs';

const SID = 'scroll-up-reconnect-test';
const HISTORICAL_TOTAL = 60;
const NEW_TAIL = 3;
const ALL = Array.from({ length: HISTORICAL_TOTAL + NEW_TAIL }, (_, i) => ({
  type: i % 2 === 0 ? 'user' : 'ai',
  text: `msg #${i} ` + 'padding text for row height. '.repeat(6),
  timestamp: 1797000000000 + i * 60000,
}));

function fp(offset, pageLen, total) {
  const msgs = ALL.slice(offset, offset + pageLen);
  return {
    total,
    offset,
    pageLen,
    last: pageLen ? offset + pageLen - 1 : -1,
    lastAt: msgs.length ? msgs[msgs.length - 1].timestamp : 0,
  };
}

const browser = await loadPlaywright().mod.chromium.launch({ headless: true });

async function newPage() {
  const session = await createSession(browser, {
    width: 1100, height: 700,
    apiStubs: { '/api/nf-authcheck': { status: 204 } },
  });
  const { page, frame } = session;
  await page.goto('http://localhost:8765/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__wsMock, null, { timeout: 15000 });
  await page.evaluate(() => {
    window.__wsMock.readyState = 1;
    window.__wsMock.onopen && window.__wsMock.onopen();
  });
  await page.waitForTimeout(150);
  await frame({ type: 'sessionList', sessionId: SID, activeId: SID, folders: [], sessions: [{ id: SID, name: 'Long', agentName: 'Nebula' }] });
  await frame({ type: 'configData', config: '{}', configured: true, onboarding: 'done' });

  const seen = new Set();
  const allSent = () => page.evaluate(() => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory'));

  async function waitRequest(pred, timeout = 6000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const frames = await allSent();
      for (const f of frames) {
        const key = f.requestId || `${f.type}:${f.beforeIndex}:${f.limit}:${Date.now()}`;
        if (!seen.has(key) && pred(f)) { seen.add(key); return f; }
      }
      await page.waitForTimeout(50);
    }
    throw new Error('timed out waiting for getHistory request');
  }

  async function answerRequest(req, response) {
    await frame({
      type: 'historyPage', sessionId: SID, status: 'ok',
      requestId: req.requestId,
      ...(req.beforeIndex != null ? { requestedBeforeIndex: req.beforeIndex } : {}),
      ...response,
    });
  }

  async function firstVisibleText() {
    return page.evaluate(() => {
      const chat = document.getElementById('chat');
      const bounds = chat.getBoundingClientRect();
      for (const r of chat.querySelectorAll('.row')) {
        const b = r.getBoundingClientRect();
        if (b.bottom > bounds.top + 40 && b.height > 0) return (r.innerText || '').trim().split('\n')[0].slice(0, 20);
      }
      return '';
    });
  }
  async function metrics() {
    return page.evaluate(() => {
      const chat = document.getElementById('chat');
      return {
        st: Math.round(chat.scrollTop), sh: chat.scrollHeight, ch: chat.clientHeight,
        rows: chat.querySelectorAll('.row').length,
        pages: chat.querySelectorAll(':scope > .history-page').length,
      };
    });
  }
  async function settle(ms = 300) {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.waitForTimeout(ms);
  }

  // Initial tail frame (limit 20, offset 40) — old cached fingerprint shape.
  const initReq = await waitRequest((f) => f.beforeIndex == null && f.requestId);
  await answerRequest(initReq, {
    messages: ALL.slice(HISTORICAL_TOTAL - 20, HISTORICAL_TOTAL),
    offset: HISTORICAL_TOTAL - 20, total: HISTORICAL_TOTAL, hasMore: true,
    pageFingerprint: fp(HISTORICAL_TOTAL - 20, 20, HISTORICAL_TOTAL),
  });
  await page.waitForFunction(() => document.querySelectorAll('#chat .row').length >= 20, null, { timeout: 5000 });
  await settle();
  return { session, page, frame, seen, waitRequest, answerRequest, firstVisibleText, metrics, settle, allSent };
}

try {
  // ── Scenario 1: reading history + reconnect full tail frame ────────────────
  {
    const t = await newPage();
    const { page, frame, waitRequest, answerRequest, firstVisibleText, metrics, settle } = t;

    // User gesture pauses follow (wheel up on #chat).
    await page.evaluate(() => {
      const chat = document.getElementById('chat');
      chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    });
    // Scroll to top -> pagination gate requests older page; answer with offset 0.
    await page.evaluate(() => { document.getElementById('chat').scrollTop = 0; });
    const olderReq = await waitRequest((f) => f.beforeIndex != null);
    const olderOffset = Math.max(0, olderReq.beforeIndex - (olderReq.limit || 50));
    await answerRequest(olderReq, {
      messages: ALL.slice(olderOffset, olderReq.beforeIndex),
      offset: olderOffset, total: HISTORICAL_TOTAL, hasMore: olderOffset > 0,
      pageFingerprint: fp(olderOffset, olderReq.beforeIndex - olderOffset, HISTORICAL_TOTAL),
    });
    await page.waitForFunction(() => document.querySelectorAll('#chat > .history-page').length >= 1, null, { timeout: 5000 });
    await settle();

    // Reader settles in the older loaded page (deep in history).
    await page.evaluate(() => { document.getElementById('chat').scrollTop = 100; });
    await settle(200);
    const before = await metrics();
    const beforeTop = await firstVisibleText();

    // Reconnect: forceReconnect() -> onReconnect -> getHistory with knownFingerprint.
    await page.evaluate(() => import('/js/ws.js').then((m) => m.forceReconnect()));
    await page.waitForFunction(() => window.__wsMock && window.__wsMock.readyState === 0, null, { timeout: 5000 });
    await page.evaluate(() => {
      window.__wsMock.readyState = 1;
      window.__wsMock.onopen && window.__wsMock.onopen();
    });
    const reReq = await waitRequest((f) => f.beforeIndex == null && f.knownFingerprint);
    const totalNew = HISTORICAL_TOTAL + NEW_TAIL;
    const limit = reReq.limit || 50;
    const off = Math.max(0, totalNew - limit);
    await answerRequest(reReq, {
      messages: ALL.slice(off, totalNew),
      offset: off, total: totalNew, hasMore: off > 0,
      pageFingerprint: fp(off, totalNew - off, totalNew),
    });
    await settle(500);
    // wait for any chunked append to finish
    await page.waitForTimeout(600);

    const after = await metrics();
    const afterTop = await firstVisibleText();
    console.log('scenario1 before', JSON.stringify({ ...before, top: beforeTop }));
    console.log('scenario1 after ', JSON.stringify({ ...after, top: afterTop }));
    assert.equal(afterTop, beforeTop, 'reading position jumped to another message after reconnect');
    assert.ok(Math.abs(after.st - before.st) <= 2, `scrollTop jumped ${before.st} -> ${after.st}`);
    assert.equal(after.pages, before.pages, 'prepended history pages were wiped');
    assert.ok(after.rows >= before.rows + NEW_TAIL, `new tail rows missing (rows ${before.rows} -> ${after.rows})`);
    await t.session.close();
  }

  // ── Scenario 2: bottom-follow guard (at bottom, replay still pins bottom) ──
  {
    const t = await newPage();
    const { page, frame, firstVisibleText, metrics, settle, waitRequest } = t;
    await settle(200);
    const beforeTop = await firstVisibleText();
    // Simulate a later reconnect frame with newer tail messages while following.
    await page.evaluate(() => import('/js/ws.js').then((m) => m.forceReconnect()));
    await page.waitForFunction(() => window.__wsMock && window.__wsMock.readyState === 0, null, { timeout: 5000 });
    await page.evaluate(() => {
      window.__wsMock.readyState = 1;
      window.__wsMock.onopen && window.__wsMock.onopen();
    });
    const reReq = await waitRequest((f) => f.beforeIndex == null && f.knownFingerprint);
    const totalNew = HISTORICAL_TOTAL + 4;
    const limit = reReq.limit || 50;
    const off = Math.max(0, totalNew - limit);
    const EXT = ALL.concat([
      { type: 'user', text: 'msg #60 fresh message padding text for row height. '.repeat(2), timestamp: 1797000000000 + 60 * 60000 },
      { type: 'ai', text: 'msg #61 fresh message padding text for row height. '.repeat(2), timestamp: 1797000000000 + 61 * 60000 },
    ]);
    const msgs = EXT.slice(off, totalNew);
    await frame({
      type: 'historyPage', sessionId: SID, status: 'ok', requestId: reReq.requestId,
      messages: msgs, offset: off, total: totalNew, hasMore: off > 0,
      pageFingerprint: fp(off, totalNew - off, totalNew),
    });
    await settle(400);
    const after = await metrics();
    console.log('scenario2 bottom', JSON.stringify({ after, beforeTop }));
    assert.ok(after.sh - after.st - after.ch <= 4, `not pinned to bottom after replay: st=${after.st} sh=${after.sh} ch=${after.ch}`);
    await t.session.close();
  }

  console.log('PASS scroll-up-reconnect-no-jump');
} finally {
  await browser.close();
}
