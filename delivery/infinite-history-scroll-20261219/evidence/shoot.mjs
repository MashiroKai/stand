// #5519 批 1 截图脚本：手机 390 / 桌面 1440 × 亮/暗
// 场景：滚顶加载中 / 真到最早 / 保留窗顶端提示 / 社交滚顶自动加载
import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';

const WEB = normalize(process.env.SHOOT_WEB || 'D:/stand/stand/.stand/worktrees/infinite-history-scroll-20261219/src/main/resources/web');
const OUT_ROOT = process.env.SHOOT_OUT || 'D:/stand/stand/.stand/worktrees/infinite-history-scroll-20261219/delivery/infinite-history-scroll-20261219/screenshots';

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = 1_765_000_000_000;
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function makeVisibleDataset(total, prefix = 'msg') {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push(i % 2 === 0
      ? { type: 'user', text: `${prefix} 消息 #${i}：这是一条用于验证历史分页的真实占位文本。`, timestamp: T0 + i * 60_000 }
      : { type: 'ai', text: `${prefix} 回复 #${i}：这是助手回复，用于验证上滑加载与到底提示。`, timestamp: T0 + i * 60_000 });
  }
  return rows;
}
function fingerprintOf(page, offset, total) {
  const lastMsg = page[page.length - 1];
  const lastAt = lastMsg && typeof lastMsg.timestamp === 'number' ? lastMsg.timestamp : 0;
  return { total, offset, pageLen: page.length, last: offset + page.length - 1, lastAt };
}

async function bootMain(browser, { scheme, size, dataset, delayOlderMs = 0 }) {
  const isMobile = size === 'mobile';
  const context = await browser.newContext({
    viewport: isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile,
    hasTouch: isMobile,
    userAgent: isMobile ? IPHONE_UA : undefined,
    colorScheme: scheme,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
  const sid = `shot-${size}-${scheme}`;
  await page.addInitScript(({ scheme }) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    try { localStorage.setItem('nebflow_theme', scheme); } catch { /* ignore */ }
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  }, { scheme });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: sid, name: '历史会话', agentName: '助手', sessionKind: 'temp' }], activeId: sid }) });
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
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: sid, name: '历史会话', agentName: '助手', sessionKind: 'temp' }], folders: [], activeId: sid }));
    sendConfig();
    ws.send(JSON.stringify({ type: 'agentList', agents: [{ name: '助手', displayName: '助手' }] }));
    sendSessions();
    ws.onMessage((raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') return sendConfig();
      if (m.type === 'getSessions' || m.type === 'listSessions') return sendSessions();
      if (m.type !== 'getHistory') return;
      const isInitial = m.beforeIndex === undefined || m.beforeIndex === null;
      const pageSize = isInitial ? 20 : 50;
      const before = isInitial ? dataset.length : Math.max(0, Math.min(dataset.length, Number(m.beforeIndex) || 0));
      const offset = Math.max(0, before - pageSize);
      const msgs = dataset.slice(offset, before);
      const hasMore = offset > 0;
      const fp = fingerprintOf(msgs, offset, dataset.length);
      const frame = JSON.stringify({
        type: 'historyPage', status: 'ok', sessionId: sid, requestId: m.requestId,
        messages: msgs, total: dataset.length, offset, hasMore,
        windowVersion: 1, trimVersion: 2, pageFingerprint: fp,
        ...(m.beforeIndex != null ? { requestedBeforeIndex: m.beforeIndex } : {}),
      });
      if (!isInitial && delayOlderMs > 0) setTimeout(() => ws.send(frame), delayOlderMs);
      else ws.send(frame);
    });
  });
  await page.goto('http://stand-fixture.test/');
  await page.waitForFunction(() => document.querySelectorAll('#chat .row').length > 0, null, { timeout: 20000 });
  if (isMobile) {
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
    await page.evaluate(async () => {
      const nav = await import('/js/mobile/navController.js');
      nav.dockTo('chat');
    });
    await page.waitForSelector('#chat', { state: 'visible', timeout: 15000 });
    await sleep(400);
  }
  await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
  await sleep(600);
  return { context, page };
}

async function paginationSnap(page) {
  return page.evaluate(async () => {
    const m = await import('/js/chatView.js');
    const pg = m.chatViews.primary?.pagination || {};
    return { offset: pg.offset, hasMore: pg.hasMore, loading: pg.loading };
  });
}
async function endVisible(page) {
  return page.evaluate(() => {
    const chat = document.getElementById('chat');
    const loader = chat?.querySelector(':scope > .history-loader');
    const end = chat?.querySelector('.history-end');
    return !!end && !!loader && getComputedStyle(loader).visibility !== 'hidden' && loader.dataset.nfHistoryState === 'end';
  });
}
async function walkToTop(page, maxSteps = 60) {
  let prev = (await paginationSnap(page)).offset;
  for (let i = 0; i < maxSteps; i++) {
    if (await endVisible(page)) return;
    await page.evaluate(() => {
      const chat = document.getElementById('chat');
      chat.scrollTop = 0;
      chat.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    const t0 = Date.now();
    let snap;
    while (Date.now() - t0 < 5000) {
      snap = await paginationSnap(page);
      if (!snap.loading && snap.offset !== prev) break;
      if (await endVisible(page)) break;
      await sleep(40);
    }
    if (snap && snap.offset === prev) {
      await sleep(200);
      const s2 = await paginationSnap(page);
      if (s2.offset === prev) break;
      prev = s2.offset;
    } else if (snap) prev = snap.offset;
  }
}

async function shotMain(browser, { scheme, size, scenario }) {
  const dataset = makeVisibleDataset(scenario === 'retention' ? 1600 : 120, scenario === 'retention' ? '窗口' : '历史');
  const { context, page } = await bootMain(browser, {
    scheme, size, dataset,
    delayOlderMs: scenario === 'loading' ? 5000 : 0,
  });
  try {
    if (scenario === 'loading') {
      await page.evaluate(() => {
        const chat = document.getElementById('chat');
        chat.scrollTop = 0;
        chat.dispatchEvent(new Event('scroll', { bubbles: true }));
      });
      await page.waitForFunction(() => {
        const loader = document.querySelector('#chat > .history-loader');
        return !!loader && loader.dataset.nfHistoryState === 'loading' && getComputedStyle(loader).visibility !== 'hidden';
      }, null, { timeout: 5000 });
      await sleep(150);
    } else {
      await walkToTop(page, scenario === 'retention' ? 60 : 20);
      await page.evaluate(() => { const chat = document.getElementById('chat'); chat.scrollTop = 0; });
      await sleep(250);
    }
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    const dir = join(OUT_ROOT, size, scheme);
    mkdirSync(dir, { recursive: true });
    const name = scenario === 'loading' ? '01-scroll-loading.png'
      : scenario === 'start' ? '02-true-start-end.png'
      : '03-retention-top-end.png';
    const p = join(dir, name);
    await page.screenshot({ path: p });
    console.log('SHOT', p);
  } finally {
    await context.close();
  }
}

async function shotSocial(browser, { scheme, size }) {
  const isMobile = size === 'mobile';
  const context = await browser.newContext({
    viewport: isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile, hasTouch: isMobile,
    userAgent: isMobile ? IPHONE_UA : undefined,
    colorScheme: scheme,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const conv = {
    conversationId: 'c-shot',
    friend: { userId: 'u-alice', neblinkId: 'nb-alice', name: '林小满', avatarUrl: null },
    lastMessage: { id: 10200, senderId: 'u-alice', kind: 'text', body: '最近一条消息', createdAt: 1700010200000 },
    unreadCount: 0,
  };
  const msgs = [
    { id: 1, conversationId: 'c-shot', senderId: 'u-alice', kind: 'text', body: '更早消息 1：这是一条更早的历史消息。', createdAt: 1700000001000 },
    { id: 2, conversationId: 'c-shot', senderId: 'u-alice', kind: 'text', body: '更早消息 2：这是一条更早的历史消息。', createdAt: 1700000002000 },
    { id: 3, conversationId: 'c-shot', senderId: 'u-alice', kind: 'text', body: '更早消息 3：这是一条更早的历史消息。', createdAt: 1700000003000 },
    ...Array.from({ length: 200 }, (_, i) => ({
      id: 10001 + i, conversationId: 'c-shot', senderId: 'u-alice', kind: 'text',
      body: `最近消息 ${i + 1}：用于验证社交会话滚顶自动加载。`, createdAt: 1700010001000 + i * 1000,
    })),
  ];
  const seed = {
    self: { userId: 'kai-1', neblinkId: 'nb-kai', name: 'Kai', avatarUrl: '' },
    friends: [{ userId: 'u-alice', neblinkId: 'nb-alice', name: '林小满', avatarUrl: '', since: 1700000000000 }],
    incoming: [], outgoing: [], conversations: [conv], messages: { 'c-shot': msgs },
    groups: [], groupInvites: [], groupMembers: {},
  };
  await page.addInitScript(({ seedJson, scheme }) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('neblink_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('fm_api_mock', '1');
    localStorage.setItem('fm_api_mock_seed', seedJson);
    localStorage.setItem('fm_api_mock_delay', '1500');
    localStorage.setItem('stand_sw', '0');
    try { localStorage.setItem('nebflow_theme', scheme); } catch { /* ignore */ }
  }, { seedJson: JSON.stringify(seed), scheme });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/neblink/status') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ loggedIn: true, userId: 'kai-1', device: { id: 'dev-1', displayName: 'Kai' }, peers: [] }) });
      }
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: 's-root', name: 'Main', agentName: 'Main' }], activeId: 's-root' }) });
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
    ws.send(JSON.stringify({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 's-root', name: 'Main', agentName: 'Main' }], folders: [], activeId: 's-root' }));
    ws.onMessage((raw) => {
      try {
        const m = JSON.parse(raw);
        if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
        else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', status: 'ok', sessionId: m.sessionId, messages: [], total: 0, offset: 0, hasMore: false, requestId: m.requestId }));
      } catch { /* ignore */ }
    });
  });
  try {
    await page.goto('http://127.0.0.1/');
    if (isMobile) {
      await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
      await page.waitForSelector('#mobile-dock .dock-key[data-dock="messages"]', { state: 'visible', timeout: 15000 });
      await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
      await page.waitForFunction(() => {
        const sec = document.querySelector('#mobile-pages .mobile-page[data-page="messages"]');
        return !!sec && sec.classList.contains('live');
      }, null, { timeout: 10000 });
    } else {
      await page.waitForSelector('#messages-btn', { state: 'visible', timeout: 15000 });
      await page.click('#messages-btn');
    }
    await page.waitForSelector('#fm-conversations .fm-conv-row[data-conversation-id="c-shot"]', { state: 'visible', timeout: 15000 });
    await page.click('#fm-conversations .fm-conv-row[data-conversation-id="c-shot"]');
    await page.waitForFunction(() => {
      const flow = document.querySelector('.fm-flow');
      return !!flow && (flow.textContent || '').includes('最近消息 200');
    }, null, { timeout: 15000 });
    await page.waitForSelector('.fm-load-more', { state: 'visible', timeout: 15000 });
    await sleep(1400); // 等进场落底窗（settleBottom 1200ms）过期，避免回底重钉
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    // 滚到顶触发自动加载（mock 延迟 1.5s 让「加载中」态可拍）
    await page.evaluate(() => {
      const flow = document.querySelector('.fm-flow');
      flow.scrollTop = 0;
      flow.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await page.waitForFunction(() => {
      const btn = document.querySelector('.fm-flow .fm-load-more');
      return !!btn && btn.disabled;
    }, null, { timeout: 5000 });
    await page.evaluate(() => {
      const flow = document.querySelector('.fm-flow');
      if (!flow) return;
      const prev = flow.style.scrollBehavior;
      flow.style.scrollBehavior = 'auto';
      flow.scrollTop = 0;
      flow.style.scrollBehavior = prev;
    });
    await sleep(180);
    const dir = join(OUT_ROOT, size, scheme);
    mkdirSync(dir, { recursive: true });
    const p = join(dir, '04-social-autoload.png');
    await page.screenshot({ path: p });
    console.log('SHOT', p);
  } finally {
    await context.close();
  }
}

const ONLY = process.argv[2] ? process.argv[2].split(',') : null;
const sizes = ONLY ? [ONLY[0]] : ['mobile', 'desktop'];
const schemes = ONLY ? [ONLY[1]] : ['light', 'dark'];
const scenarios = ONLY && ONLY[2] ? [ONLY[2]] : ['loading', 'start', 'retention', 'social'];
const browser = await chromium.launch({ headless: true });
try {
  for (const size of sizes) {
    for (const scheme of schemes) {
      for (const scenario of scenarios) {
        if (scenario === 'social') await shotSocial(browser, { scheme, size });
        else await shotMain(browser, { scheme, size, scenario });
      }
    }
  }
} finally {
  await browser.close();
}
console.log('DONE shots');
