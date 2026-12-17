// mobile-history-scrollup-stale-reconcile.spec.mjs — 手机端上滑刷不出历史消息（复发）
// 回归：初载/对账请求被丢帧或迟到（超时放弃）后，pendingInitialLoad /
// pendingReconcile 必须释放，_primScrollGate 才会继续发补页 getHistory。
//
// 线上复现材料：会话「研究思路演变」（0394ddc4-20c4-4541-9277-4646fe71121d）
// 262 条消息；手机端打开时只显示尾页 20 条（真实数据见
// tests/fixtures/mobile-history-scrollup/tail20.json，只含索引 242..261 的尾页）。
// 该尾页序列化 131KB > localStorage 快照 48KB 上限 ⇒ 冷页走 IndexedDB 缓存腿；
// 同页重开会话走内存缓存腿（cached reconcile）。两条腿都会置 pendingReconcile，
// 一旦对账帧丢失/晚于 15s 超时（移动网络 / NebLink 背压），旧代码只清
// activeRequestId/loading，不清 pending 标志；迟到帧又被 requestId 匹配拒绝 ⇒
// 滚动门永久闸死，上滑不再发任何 getHistory（画面 = 顶部空白 + 仅尾页 249/257）。
//
// Run: node tests/mobile-history-scrollup-stale-reconcile.spec.mjs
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

const SID = '0394ddc4-20c4-4541-9277-4646fe71121d';
const TOTAL = 262;
const TAIL_OFFSET = 242;
const tail20 = JSON.parse(readFileSync(join(HERE, 'fixtures', 'mobile-history-scrollup', 'tail20.json'), 'utf8'));
// 旧页 0..241：真实旧页不参与视觉判据（分帧挂载/锚点另有 spec），这里用稳定标记行
// 撑出 242 条，保证 beforeIndex=242 的补页请求返回可断言的内容。
const older = Array.from({ length: 242 }, (_, i) => ({
  type: i % 2 === 0 ? 'user' : 'ai',
  text: `SYN_OLDER_${i} 旧历史占位行，用于验证补页请求与挂载。`,
  timestamp: 1797429024200 - (242 - i) * 5000,
}));
const ALL = [...older, ...tail20];

function fingerprintOf(page, offset, total) {
  const lastMsg = page[page.length - 1];
  const lastAt = lastMsg && (lastMsg.type === 'user' || lastMsg.type === 'ai') && typeof lastMsg.timestamp === 'number'
    ? lastMsg.timestamp
    : 0;
  return { total, offset, pageLen: page.length, last: offset + page.length - 1, lastAt };
}

function pageFor(beforeIndex, limit) {
  const isInitial = beforeIndex === undefined || beforeIndex === null;
  const size = Math.max(1, Math.min(Number(limit) || (isInitial ? 20 : 50), 500));
  const before = isInitial ? TOTAL : Math.max(0, Math.min(TOTAL, Number(beforeIndex)));
  const offset = Math.max(0, before - size);
  const msgs = ALL.slice(offset, before);
  return { msgs, offset, hasMore: offset > 0, fp: fingerprintOf(msgs, offset, TOTAL) };
}

async function setupHarness(browser, { timeoutMs = 600 } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  const state = {
    requests: [],
    dropInitial: false,
    dropReconcile: false,
    ws: null,
    sockets: 0,
  };

  await page.addInitScript((tm) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    window.__NF_HISTORY_TIMEOUT_MS = tm;
    window.__NF_HISTORY_RETRY_DELAY_MS = 50;
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  }, timeoutMs);

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            sessions: [{ id: SID, name: '研究思路演变', agentName: 'Nebula', sessionKind: 'temp' }],
            activeId: SID,
          }),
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

  const sendHistory = (ws, m, pageInfo, unchanged) => {
    const base = {
      type: 'historyPage',
      status: 'ok',
      sessionId: m.sessionId,
      requestId: m.requestId,
      total: TOTAL,
      offset: pageInfo.offset,
      hasMore: pageInfo.hasMore,
      windowVersion: 1,
      trimVersion: 2,
      pageFingerprint: pageInfo.fp,
    };
    if (m.beforeIndex !== undefined && m.beforeIndex !== null) base.requestedBeforeIndex = m.beforeIndex;
    if (unchanged) base.unchanged = true;
    else base.messages = pageInfo.msgs;
    ws.send(JSON.stringify(base));
  };

  await page.routeWebSocket(/\/ws/, (ws) => {
    state.ws = ws;
    state.sockets += 1;
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: SID, name: '研究思路演变', agentName: 'Nebula', sessionKind: 'temp' }],
      folders: [],
      activeId: SID,
    }));
    sendConfig();
    ws.send(JSON.stringify({ type: 'agentList', agents: [{ name: 'Nebula', displayName: 'Nebula' }] }));
    sendSessions();
    ws.onMessage((raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') return sendConfig();
      if (m.type === 'getSessions' || m.type === 'listSessions') return sendSessions();
      if (m.type !== 'getHistory') return;
      const rec = {
        requestId: m.requestId,
        beforeIndex: m.beforeIndex ?? null,
        limit: m.limit ?? null,
        maxBytes: m.maxBytes ?? null,
        knownFingerprint: m.knownFingerprint || null,
        expectedTrimVersion: m.expectedTrimVersion ?? null,
        sentAt: Date.now(),
        answered: false,
        dropped: false,
      };
      state.requests.push(rec);
      const isInitial = m.beforeIndex === undefined || m.beforeIndex === null;
      if (isInitial && state.dropInitial) { rec.dropped = true; return; }
      if (isInitial && m.knownFingerprint && state.dropReconcile) { rec.dropped = true; return; }
      const info = pageFor(m.beforeIndex, m.limit);
      const unchanged = !!(m.knownFingerprint && JSON.stringify(m.knownFingerprint) === JSON.stringify(info.fp));
      rec.answered = true;
      sendHistory(ws, m, info, unchanged);
    });
  });

  await page.goto('http://stand-fixture.test/');
  // 尾页首行是工具行（过程行默认隐藏，display:none），不能用 :visible 等待
  await page.waitForFunction(() => document.querySelectorAll('#chat .row').length > 0, null, { timeout: 20000 });
  await sleep(1200); // settle replay + card upgrade

  return { context, page, state };
}

async function scrollToTop(page) {
  await page.evaluate(() => {
    const chat = document.querySelector('#chat');
    chat.scrollTop = 0;
    chat.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
}

async function paginationSnapshot(page) {
  return page.evaluate(async () => {
    const m = await import('/js/chatView.js');
    const pg = m.chatViews.primary?.pagination || {};
    return {
      offset: pg.offset,
      total: pg.total,
      hasMore: pg.hasMore,
      loading: pg.loading,
      pendingInitialLoad: pg.pendingInitialLoad,
      pendingReconcile: pg.pendingReconcile,
      activeRequestId: pg.activeRequestId ?? null,
    };
  });
}

/**
 * #5250：初载/对账腿已补齐 onRetry/onFailed hooks —— 超时先自动重试（最多 2 次，
 * 退避 50/100ms，超时按 ×1/×1.5/×2 放宽），重试耗尽才释放 pending 标志并显示
 * 可见失败面。等「放弃态」落定再断言 #4962 的自愈不变量（不永久闸死滚动门）。
 */
async function waitUntilAbandoned(page, timeoutMs = 7000) {
  const t0 = Date.now();
  let snap = null;
  while (Date.now() - t0 < timeoutMs) {
    snap = await paginationSnapshot(page);
    if (snap.activeRequestId === null && snap.loading === false &&
        snap.pendingInitialLoad === false && snap.pendingReconcile === false) {
      return snap;
    }
    await sleep(100);
  }
  return snap;
}

async function failureFaceSnapshot(page) {
  return page.evaluate(() => {
    const loader = document.querySelector('#chat > .history-loader');
    if (!loader) return null;
    const btn = loader.querySelector('.history-end[role="button"]');
    return {
      state: loader.dataset.nfHistoryState || '',
      visible: getComputedStyle(loader).visibility !== 'hidden',
      button: !!btn,
      label: btn ? btn.textContent : '',
    };
  });
}

// ── A：同页重开会话（内存缓存命中 → cached reconcile 帧丢失/超时）────────────
async function runWarmCacheScenario(browser) {
  const { context, page, state } = await setupHarness(browser);
  try {
    const initial = state.requests.filter((r) => r.beforeIndex === null);
    ok('A0: boot loads tail page + caches in memory',
      initial.length >= 1 && initial.some((r) => r.answered),
      JSON.stringify(state.requests.map((r) => ({ b: r.beforeIndex, l: r.limit, k: !!r.knownFingerprint }))));

    const tailVisible = await page.evaluate(() => (document.querySelector('#chat')?.textContent || '').includes('数据都齐了'));
    ok('A1: real tail page rendered (249 visible)', tailVisible);

    // 重开会话 = 内存缓存命中分支（sidebar.js resetChatForActiveSession cached path）
    state.dropReconcile = true;
    const beforeCount = state.requests.length;
    await page.evaluate(() => import('/js/sidebar.js').then((m) => m.resetChatForActiveSession()));
    await sleep(150);
    const reconcileReq = state.requests.slice(beforeCount).find((r) => r.beforeIndex === null && r.knownFingerprint);
    ok('A2: cached reopen sends silent reconcile getHistory with knownFingerprint', !!reconcileReq,
      JSON.stringify(state.requests.slice(beforeCount)));
    const inFlight = await paginationSnapshot(page);
    ok('A3: reconcile sets pendingReconcile while in flight', inFlight.pendingReconcile === true);

    // #5250：初载/对账腿现在与 fetchPrimaryHistory 同款 hooks —— 超时先自动重试，
    // 重试耗尽（600 + 50 + 900 + 100 + 1200 ≈ 2.9s）才释放 pending 标志并显示可见
    // 失败面（#4962 的自愈不变量保持：释放后滚动门不再被闸死）。
    const afterTimeout = await waitUntilAbandoned(page, 7000);
    const face = await failureFaceSnapshot(page);
    const attemptsA = state.requests.slice(beforeCount).filter((r) => r.beforeIndex === null && r.knownFingerprint).length;
    ok('A4: retry exhaustion releases pendingReconcile (no permanent gate lock)',
      afterTimeout.pendingReconcile === false && afterTimeout.pendingInitialLoad === false &&
      afterTimeout.activeRequestId === null && afterTimeout.loading === false &&
      !!face && face.state === 'failed' && face.visible === true && face.button === true,
      JSON.stringify({ afterTimeout, face, attemptsA }));
    ok('A4b: abandoned reconcile auto-retried (first + 2 retries = 3 attempts)',
      attemptsA >= 3, `attempts=${attemptsA}`);

    // 模拟迟到帧：超时放弃且已被重试请求取代的旧帧（第一枚 reconcileReq 的 requestId）
    // → 照旧丢弃、不重新闸死滚动门（#5250：已被更新请求取代的旧帧丢弃）。
    if (reconcileReq) {
      const info = pageFor(null, reconcileReq.limit);
      state.ws.send(JSON.stringify({
        type: 'historyPage', status: 'ok', sessionId: SID, requestId: reconcileReq.requestId,
        unchanged: true, total: TOTAL, offset: info.offset, hasMore: info.hasMore,
        windowVersion: 1, trimVersion: 2, pageFingerprint: info.fp,
      }));
      await sleep(80);
    }

    // 上滑到顶 → 必须发出补页请求（旧代码在此永久不发）
    const beforeScroll = state.requests.length;
    await scrollToTop(page);
    await sleep(250);
    const olderReq = state.requests.slice(beforeScroll).find((r) => r.beforeIndex === TAIL_OFFSET);
    ok('A5: scroll-up after abandoned reconcile sends older getHistory beforeIndex=242',
      !!olderReq, JSON.stringify(state.requests.slice(beforeScroll)));
    const afterScroll = await paginationSnapshot(page);
    ok('A6: late reconcile frame did not re-latch the gate',
      afterScroll.pendingReconcile === false && afterScroll.pendingInitialLoad === false,
      JSON.stringify(afterScroll));

    // 旧页到达后真实挂载
    if (olderReq) {
      await sleep(900);
      const mounted = await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const rows = [...chat.querySelectorAll('.row')];
        return {
          hasOlder: (chat.textContent || '').includes('SYN_OLDER_192'),
          rows: rows.length,
          offset: document.querySelectorAll('#chat .history-page').length,
        };
      });
      ok('A7: older page mounts above real tail page', mounted.hasOlder && mounted.rows > 20,
        JSON.stringify(mounted));
      const done = await paginationSnapshot(page);
      ok('A8: cursor advanced to 192 after older page', done.offset === 192 && done.loading === false,
        JSON.stringify(done));
    }
  } finally {
    await context.close();
  }
}

// ── B：冷页重载（localStorage 快照存不下 131KB 尾页 → IDB 缓存腿竞态 + 对账帧丢失）──
async function runColdReloadScenario(browser) {
  const { context, page, state } = await setupHarness(browser);
  try {
    // 首访：真实尾页写入 memory/localStorage(skip)/IndexedDB
    const tailCached = await page.evaluate(async (sid) => {
      const keys = Object.keys(localStorage).filter((k) => k.includes('nfSessionHistCacheV1'));
      const hasLocalSnap = keys.some((k) => (localStorage.getItem(k) || '').includes(sid));
      return { keys, hasLocalSnap };
    }, SID);
    await sleep(400);
    ok('B0: 131KB tail page is NOT persistable to localStorage snapshot (cold path uses IDB)', tailCached.hasLocalSnap === false,
      JSON.stringify(tailCached));

    // 重载页面：内存缓存清空；localStorage 无快照；IndexedDB 仍有 20 条尾页
    state.dropInitial = true;
    const reqBeforeReload = state.requests.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!document.querySelector('#chat'), null, { timeout: 20000 });
    // 等首次 getHistory（无 knownFingerprint）发出 + IDB 回填触发 replay
    let waited = 0;
    while (state.requests.length === reqBeforeReload && waited < 5000) { await sleep(100); waited += 100; }
    const coldReq = state.requests[reqBeforeReload];
    ok('B1: cold reload requests tail without knownFingerprint (sync cache miss)',
      !!coldReq && coldReq.beforeIndex === null && !coldReq.knownFingerprint,
      JSON.stringify(coldReq));
    await sleep(400); // IDB 回填命中 → replay cache + pendingReconcile=true
    const idbState = await paginationSnapshot(page);
    const hasRealTail = await page.evaluate(() => (document.querySelector('#chat')?.textContent || '').includes('数据都齐了'));
    ok('B2: IDB cache race replays real tail while reconcile pending',
      hasRealTail && idbState.pendingReconcile === true,
      JSON.stringify({ hasRealTail, idbState }));

    // 丢帧 → 自动重试耗尽（#5250 hooks）后 pending 标志必须释放 + 可见失败面
    const afterTimeout = await waitUntilAbandoned(page, 7000);
    const faceB = await failureFaceSnapshot(page);
    ok('B3: dropped initial/reconcile retries exhausted releases pending flags',
      afterTimeout.pendingReconcile === false && afterTimeout.pendingInitialLoad === false &&
      afterTimeout.activeRequestId === null && afterTimeout.loading === false &&
      !!faceB && faceB.state === 'failed' && faceB.visible === true,
      JSON.stringify({ afterTimeout, faceB }));

    const beforeScroll = state.requests.length;
    await scrollToTop(page);
    await sleep(250);
    const olderReq = state.requests.slice(beforeScroll).find((r) => r.beforeIndex === TAIL_OFFSET);
    ok('B4: scroll-up after cold dropped load sends older getHistory beforeIndex=242',
      !!olderReq, JSON.stringify(state.requests.slice(beforeScroll)));

    if (olderReq) {
      await sleep(900);
      const mounted = await page.evaluate(() => (document.querySelector('#chat')?.textContent || '').includes('SYN_OLDER_192'));
      ok('B5: older page mounts after cold reload recovery', mounted);
    }
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ headless: true });
try {
  await runWarmCacheScenario(browser);
  await runColdReloadScenario(browser);
} finally {
  await browser.close();
}
console.log(failures > 0 ? `FAILED (${failures})` : 'PASS mobile history scroll-up stale reconcile regression');
process.exit(failures > 0 ? 1 : 0);
