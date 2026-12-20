// history-end-retention-top.spec.mjs — #5519 批 1 回归：
//   ① 主聊天到底文案区分「真到最早一条」与「保留窗顶端」（total >= 1600 时不得写
//      「没有更多消息」，改为诚实提示「更早的消息需要归档接口」）；
//   ② hasMore=true 的零行页（零痕迹系统行）不得显示假「没有更多」。
//
// Run: node tests/history-end-retention-top.spec.mjs
// Exit code 0 = all assertions pass.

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

const T0 = 1_764_000_000_000;

function makeVisibleDataset(total, prefix = 'msg') {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push(i % 2 === 0
      ? { type: 'user', text: `${prefix} user #${i}`, timestamp: T0 + i * 60_000 }
      : { type: 'ai', text: `${prefix} ai #${i}`, timestamp: T0 + i * 60_000 });
  }
  return rows;
}

function fingerprintOf(page, offset, total) {
  const lastMsg = page[page.length - 1];
  const lastAt = lastMsg && typeof lastMsg.timestamp === 'number' ? lastMsg.timestamp : 0;
  return { total, offset, pageLen: page.length, last: offset + page.length - 1, lastAt };
}

async function setupHarness(browser, { sid, dataset, initialCount = 20, delayMs = 0 }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const wsLog = { getHistory: [], historyPage: [] };

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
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
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ sessions: [{ id: sid, name: 'Test', agentName: 'Test', sessionKind: 'temp' }], activeId: sid }),
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      const body = readFileSync(file);
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList', sessions: [{ id: sid, name: 'Test', agentName: 'Test', sessionKind: 'temp' }], folders: [], activeId: sid,
    }));
    sendConfig();
    ws.send(JSON.stringify({ type: 'agentList', agents: [{ name: 'Test', displayName: 'Test' }] }));
    sendSessions();
    ws.onMessage((raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') return sendConfig();
      if (m.type === 'getSessions' || m.type === 'listSessions') return sendSessions();
      if (m.type !== 'getHistory') return;
      wsLog.getHistory.push({ beforeIndex: m.beforeIndex ?? null, limit: m.limit ?? null });
      const isInitial = m.beforeIndex === undefined || m.beforeIndex === null;
      const size = Math.max(1, Math.min(Number(m.limit) || (isInitial ? initialCount : 50), 500));
      const before = isInitial ? dataset.length : Math.max(0, Math.min(dataset.length, Number(m.beforeIndex) || 0));
      const offset = Math.max(0, before - size);
      const msgs = dataset.slice(offset, before);
      const hasMore = offset > 0;
      const fp = fingerprintOf(msgs, offset, dataset.length);
      wsLog.historyPage.push({ offset, hasMore, count: msgs.length });
      const frame = JSON.stringify({
        type: 'historyPage',
        status: 'ok',
        sessionId: sid,
        requestId: m.requestId,
        messages: msgs,
        total: dataset.length,
        offset,
        hasMore,
        windowVersion: 1,
        trimVersion: 2,
        pageFingerprint: fp,
        ...(m.beforeIndex != null ? { requestedBeforeIndex: m.beforeIndex } : {}),
      });
      if (delayMs > 0) setTimeout(() => ws.send(frame), delayMs);
      else ws.send(frame);
    });
  });

  await page.goto('http://stand-fixture.test/');
  await page.waitForFunction(() => document.querySelectorAll('#chat .row').length > 0, null, { timeout: 20000 });
  await sleep(500);
  return { context, page, wsLog };
}

async function paginationSnapshot(page) {
  return page.evaluate(async () => {
    const m = await import('/js/chatView.js');
    const pg = m.chatViews.primary?.pagination || {};
    return { offset: pg.offset, total: pg.total, hasMore: pg.hasMore, loading: pg.loading, emptyAutoPages: pg.emptyAutoPages };
  });
}

async function endSnapshot(page) {
  return page.evaluate(() => {
    const chat = document.getElementById('chat');
    const loader = chat.querySelector(':scope > .history-loader');
    const end = chat.querySelector('.history-end');
    const visible = !!end && !!loader && getComputedStyle(loader).visibility !== 'hidden'
      && loader.dataset.nfHistoryState === 'end';
    return { visible, text: end ? end.textContent.trim() : null, kind: end?.dataset?.nfHistoryEnd || null };
  });
}

async function scrollUpAndWait(page, prevOffset) {
  await page.evaluate(() => {
    const chat = document.getElementById('chat');
    chat.scrollTop = 0;
    chat.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  const t0 = Date.now();
  while (Date.now() - t0 < 5000) {
    const snap = await paginationSnapshot(page);
    if (!snap.loading && snap.offset !== prevOffset) return snap;
    const end = await endSnapshot(page);
    if (end.visible) return paginationSnapshot(page);
    await sleep(50);
  }
  return paginationSnapshot(page);
}

async function walkToTop(page, maxSteps = 60) {
  let prev = (await paginationSnapshot(page)).offset;
  for (let i = 0; i < maxSteps; i++) {
    const end = await endSnapshot(page);
    if (end.visible) return end;
    const snap = await scrollUpAndWait(page, prev);
    if (snap.offset === prev && !snap.loading) {
      // 无进展时再给一次滚动机会（空页自动续拉可能稍后才发请求）
      await sleep(250);
      const snap2 = await paginationSnapshot(page);
      if (snap2.offset === prev) break;
      prev = snap2.offset;
      continue;
    }
    prev = snap.offset;
  }
  return endSnapshot(page);
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  try {
    // ── S1: 保留窗顶端（total=1600）→ 诚实提示，不写「没有更多消息」 ──
    {
      const sid = 'retention-top-sid';
      const dataset = makeVisibleDataset(1600);
      const { context, page, wsLog } = await setupHarness(browser, { sid, dataset });
      const end = await walkToTop(page, 60);
      const lastPage = wsLog.historyPage[wsLog.historyPage.length - 1];
      const snap = await paginationSnapshot(page);
      ok('S1: walked 1600-message window to offset=0 hasMore=false',
        snap.offset === 0 && snap.hasMore === false && lastPage && lastPage.offset === 0 && lastPage.hasMore === false,
        JSON.stringify({ snap, lastPage, pages: wsLog.historyPage.length }));
      ok('S1: retention-top hint shown (not "no more messages")',
        end.visible && end.kind === 'retention' && end.text.includes('保留窗顶端') && end.text.includes('更早的消息需要归档接口') && !end.text.includes('没有更多消息'),
        JSON.stringify(end));
      await context.close();
    }

    // ── S2: 真到最早一条（total=120 < 1600）→ 仍显示「没有更多消息」 ──
    {
      const sid = 'true-start-sid';
      const dataset = makeVisibleDataset(120);
      const { context, page, wsLog } = await setupHarness(browser, { sid, dataset });
      const end = await walkToTop(page, 20);
      const lastPage = wsLog.historyPage[wsLog.historyPage.length - 1];
      ok('S2: reached true earliest at offset=0 hasMore=false',
        lastPage && lastPage.offset === 0 && lastPage.hasMore === false,
        JSON.stringify({ lastPage, pages: wsLog.historyPage.length }));
      ok('S2: true-start hint keeps "没有更多消息"',
        end.visible && end.kind === 'start' && end.text === '— 没有更多消息 —',
        JSON.stringify(end));
      await context.close();
    }

    // ── S3: hasMore=true 的零行页（零痕迹系统行）不得显示假「没有更多」 ──
    {
      const sid = 'false-end-sid';
      // 对齐服务端 20/50 页窗口：初始尾页 offset=130（recent 最后 20 条可见）；
      // 上一页 [80,130) 与再上一页 [30,80) 全是零痕迹系统行（两张连续零行页）。
      const older = makeVisibleDataset(30, 'older'); // 0..29 可见 user/ai
      // 唯一 content 让 historyRowKey 各不相同（避免整页都进「重复键」分支），
      // i18nKey 选零痕迹压缩生命周期行 ⇒ 不产生任何 .row（空页）。
      const invisibleMiddle = Array.from({ length: 100 }, (_, i) => ({
        type: 'system',
        i18nKey: 'chat.compacting',
        content: `sys-invisible-${i}`,
      })); // 30..129 系统行
      const recent = makeVisibleDataset(20, 'recent'); // 130..149 可见
      const dataset = [...older, ...invisibleMiddle, ...recent];
      const { context, page, wsLog } = await setupHarness(browser, { sid, dataset, initialCount: 20, delayMs: 150 });
      await page.waitForFunction(() => document.querySelectorAll('#chat .row').length > 0, null, { timeout: 10000 });

      // 模拟用户在顶部继续上滑两次：依次触发两张零行页（offset=80、30）。
      // 第二张零行页落定后（连续 2 页零行，空页自动续拉闸关），hasMore 仍为 true，
      // 不得显示假「没有更多」；再滚一次才拉到最早可见页 offset=0。
      for (let i = 0; i < 8; i++) {
        const snap = await paginationSnapshot(page);
        if (snap.offset === 30 && !snap.loading) break;
        await page.evaluate(() => {
          const chat = document.getElementById('chat');
          chat.scrollTop = 0;
          chat.dispatchEvent(new Event('scroll', { bubbles: true }));
        });
        const t0 = Date.now();
        while (Date.now() - t0 < 3000) {
          const s2 = await paginationSnapshot(page);
          if (s2.offset === 30 && !s2.loading) break;
          if (s2.offset === 80 && !s2.loading && i > 0) break;
          await sleep(60);
        }
        await sleep(80);
      }
      await sleep(500);
      const midSnap = await paginationSnapshot(page);
      const midEnd = await endSnapshot(page);
      ok('S3: stopped on hasMore=true empty pages without fake end',
        midSnap.hasMore === true && midSnap.offset === 30 && midSnap.loading === false
        && midSnap.emptyAutoPages >= 2 && !midEnd.visible,
        JSON.stringify({ midSnap, midEnd, pages: wsLog.historyPage }));
      ok('S3: invisible middle pages were requested with hasMore=true',
        wsLog.historyPage.some(p => p.offset === 80 && p.hasMore === true) && wsLog.historyPage.some(p => p.offset === 30 && p.hasMore === true),
        JSON.stringify(wsLog.historyPage));

      // 用户滚顶续拉最早可见页 → offset=0，真到最早才显示「没有更多消息」
      const end = await walkToTop(page, 10);
      const hasOlder = await page.evaluate(() => (document.getElementById('chat').textContent || '').includes('older user #0'));
      ok('S3: older visible page mounted after user scrolls to top again', hasOlder, JSON.stringify(wsLog.historyPage));
      ok('S3: true end shown only after offset=0', end.visible && end.kind === 'start' && end.text === '— 没有更多消息 —',
        JSON.stringify({ end, pages: wsLog.historyPage }));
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
