// history-pagination-failure-state.spec.mjs — P1-1 (2026-12-16) visible failure state
// + manual retry after timeout / retry exhaustion.
//
// Run: node tests/history-pagination-failure-state.spec.mjs

import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : join(HERE, '..', 'src', 'main', 'resources', 'web');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function ok(name, cond, extra = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
}

function makeDataset(prefix, total = 120) {
  const T0 = 1_764_000_000_000;
  return Array.from({ length: total }, (_, i) => ({
    type: i % 2 === 0 ? 'user' : 'ai',
    text: `${prefix} msg #${i}`,
    timestamp: T0 + i * 60_000,
  }));
}

async function setupFixture(browser, sessions, handler) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    window.__NF_HISTORY_TIMEOUT_MS = 400;
    window.__NF_HISTORY_RETRY_DELAY_MS = 100;
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions, activeId: sessions[0].id }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.send(JSON.stringify({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions, folders: [], activeId: sessions[0].id }));
    ws.onMessage((raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') {
        ws.send(JSON.stringify({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
        return;
      }
      if (m.type === 'getSessions' || m.type === 'listSessions') {
        ws.send(JSON.stringify({ type: 'sessionList', sessions, folders: [], activeId: sessions[0].id }));
        return;
      }
      if (m.type === 'getHistory') handler(ws, m);
    });
  });
  await page.goto('http://stand-fixture.test/');
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  return { context, page };
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  try {
    // ── Timeout → retries exhausted → visible failure state with retry button ──
    {
      const sid = 'fail-state-timeout-sid';
      const data = makeDataset('FS', 120);
      const calls = [];
      let failAll = true;
      const { context, page } = await setupFixture(browser, [{ id: sid, name: 'FailState', agentName: 'FailState' }], (ws, m) => {
        calls.push({ beforeIndex: m.beforeIndex ?? null });
        if (m.beforeIndex == null) {
          ws.send(JSON.stringify({
            type: 'historyPage', status: 'ok', sessionId: sid, requestId: m.requestId,
            messages: data.slice(90, 120), total: 120, offset: 90, hasMore: true, windowVersion: 1, trimVersion: 0,
          }));
        } else if (failAll) {
          // drop every pagination request -> timeouts -> auto retries exhausted
        } else {
          const b = Number(m.beforeIndex);
          const off = Math.max(0, b - 30);
          ws.send(JSON.stringify({
            type: 'historyPage', status: 'ok', sessionId: sid, requestId: m.requestId,
            requestedBeforeIndex: b, messages: data.slice(off, b), total: 120, offset: off, hasMore: off > 0, windowVersion: 1, trimVersion: 0,
          }));
        }
      });
      await sleep(300);
      await page.evaluate(() => {
        const chat = document.getElementById('chat');
        chat.scrollTop = 0;
        chat.dispatchEvent(new Event('scroll'));
      });
      // 3 timeout attempts: 400 + 100 + 600 + 200 + 800 ≈ 2100ms
      await sleep(3200);
      const before = await page.evaluate(() => {
        const chat = document.getElementById('chat');
        const loader = chat.querySelector(':scope > .history-loader');
        const btn = loader && loader.querySelector('.history-end[role="button"]');
        return {
          rows: chat.querySelectorAll('.row').length,
          state: loader ? loader.dataset.nfHistoryState : null,
          visible: loader ? getComputedStyle(loader).visibility !== 'hidden' : false,
          button: !!btn,
          label: btn ? btn.textContent : '',
          loadingVisible: loader ? loader.dataset.nfHistoryState === 'loading' : false,
        };
      });
      const paginationAttempts = calls.filter((c) => c.beforeIndex === 90).length;
      ok('P1-1: after timeout retries exhausted a visible failure state with retry button appears',
        before.state === 'failed' && before.visible && before.button && before.rows > 0 && paginationAttempts >= 3,
        JSON.stringify({ ...before, paginationAttempts, label: before.label }));
      ok('P1-1: loading indicator is not silently hidden while retrying (three attempts issued)',
        paginationAttempts >= 3, `attempts=${paginationAttempts}`);

      // Manual retry via the visible button
      failAll = false;
      const attemptsBeforeClick = calls.length;
      await page.evaluate(() => {
        document.querySelector('#chat > .history-loader .history-end').click();
      });
      await sleep(700);
      const after = await page.evaluate(() => {
        const chat = document.getElementById('chat');
        const loader = chat.querySelector(':scope > .history-loader');
        return {
          hasOlder: (chat.textContent || '').includes('FS msg #60'),
          hasLatest: (chat.textContent || '').includes('FS msg #119'),
          failed: !!chat.querySelector('.history-end[role="button"]'),
          state: loader ? loader.dataset.nfHistoryState : null,
        };
      });
      ok('P1-1: clicking the failure button retries and mounts older page',
        after.hasOlder && after.hasLatest && !after.failed && calls.length > attemptsBeforeClick &&
        calls.slice(attemptsBeforeClick).some((c) => c.beforeIndex === 90),
        JSON.stringify({ after, calls: calls.map((c) => c.beforeIndex) }));
      await context.close();
    }

    // ── Error frames → retries exhausted → visible failure state ──
    {
      const sid = 'fail-state-error-sid';
      const data = makeDataset('FSE', 120);
      const calls = [];
      let failAll = true;
      const { context, page } = await setupFixture(browser, [{ id: sid, name: 'FailStateErr', agentName: 'FailStateErr' }], (ws, m) => {
        calls.push({ beforeIndex: m.beforeIndex ?? null });
        if (m.beforeIndex == null) {
          ws.send(JSON.stringify({
            type: 'historyPage', status: 'ok', sessionId: sid, requestId: m.requestId,
            messages: data.slice(90, 120), total: 120, offset: 90, hasMore: true, windowVersion: 1, trimVersion: 0,
          }));
        } else if (failAll) {
          ws.send(JSON.stringify({
            type: 'historyPageError', status: 'error', sessionId: sid, requestId: m.requestId,
            requestedBeforeIndex: m.beforeIndex, errorCode: 'retryable', retryable: true, message: 'simulated error',
          }));
        } else {
          const b = Number(m.beforeIndex);
          const off = Math.max(0, b - 30);
          ws.send(JSON.stringify({
            type: 'historyPage', status: 'ok', sessionId: sid, requestId: m.requestId,
            requestedBeforeIndex: b, messages: data.slice(off, b), total: 120, offset: off, hasMore: off > 0, windowVersion: 1, trimVersion: 0,
          }));
        }
      });
      await sleep(300);
      await page.evaluate(() => {
        const chat = document.getElementById('chat');
        chat.scrollTop = 0;
        chat.dispatchEvent(new Event('scroll'));
      });
      await sleep(1200);
      const before = await page.evaluate(() => {
        const chat = document.getElementById('chat');
        const loader = chat.querySelector(':scope > .history-loader');
        const btn = loader && loader.querySelector('.history-end[role="button"]');
        return {
          rows: chat.querySelectorAll('.row').length,
          state: loader ? loader.dataset.nfHistoryState : null,
          visible: loader ? getComputedStyle(loader).visibility !== 'hidden' : false,
          button: !!btn,
        };
      });
      ok('P1-1: error-frame retries exhausted shows visible failure state with retry',
        before.state === 'failed' && before.visible && before.button && before.rows > 0 &&
        calls.filter((c) => c.beforeIndex === 90).length >= 3,
        JSON.stringify({ before, calls: calls.map((c) => c.beforeIndex) }));
      await context.close();
    }
  } finally {
    await browser.close();
  }
  process.exit(failures > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
