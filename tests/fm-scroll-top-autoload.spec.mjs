// fm-scroll-top-autoload.spec.mjs — #5519 批 1 回归：社交会话（好友/群）
// 「加载更早消息」从手动按钮改为滚到顶自动加载；失败后停自动、按钮保留为
// 重试入口（点按钮再次加载成功）。
//
// Run: node tests/fm-scroll-top-autoload.spec.mjs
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

function staticRoute(WEB) {
  return async (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      const body = readFileSync(file);
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  };
}

async function wsStub(ws) {
  ws.send(JSON.stringify({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
  ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 's-root', name: 'Main', agentName: 'Main' }], folders: [], activeId: 's-root' }));
  ws.onMessage((raw) => {
    try {
      const m = JSON.parse(raw);
      if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      else if (m.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', status: 'ok', sessionId: m.sessionId, messages: [], total: 0, offset: 0, hasMore: false, requestId: m.requestId }));
      }
    } catch { /* ignore */ }
  });
}

// ── A：mock 模式（好友会话）滚顶自动加载，不点按钮 ─────────────────────────
async function runMockAutoLoad(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    const conv = {
      conversationId: 'c-auto',
      friend: { userId: 'u-alice', neblinkId: 'nb-alice', name: 'Alice', avatarUrl: null },
      lastMessage: { id: 10200, senderId: 'u-alice', kind: 'text', body: 'recent-msg-200', createdAt: 1700010200000 },
      unreadCount: 0,
    };
    const msgs = [
      { id: 1, conversationId: 'c-auto', senderId: 'u-alice', kind: 'text', body: 'oldest-msg-1', createdAt: 1700000001000 },
      { id: 2, conversationId: 'c-auto', senderId: 'u-alice', kind: 'text', body: 'oldest-msg-2', createdAt: 1700000002000 },
      { id: 3, conversationId: 'c-auto', senderId: 'u-alice', kind: 'text', body: 'oldest-msg-3', createdAt: 1700000003000 },
      ...Array.from({ length: 200 }, (_, i) => ({
        id: 10001 + i,
        conversationId: 'c-auto',
        senderId: 'u-alice',
        kind: 'text',
        body: `recent-msg-${i + 1}`,
        createdAt: 1700010001000 + i * 1000,
      })),
    ];
    const seed = {
      self: { userId: 'kai-1', neblinkId: 'nb-kai', name: 'Kai', avatarUrl: '' },
      friends: [{ userId: 'u-alice', neblinkId: 'nb-alice', name: 'Alice', avatarUrl: '', since: 1700000000000 }],
      incoming: [], outgoing: [],
      conversations: [conv],
      messages: { 'c-auto': msgs },
      groups: [], groupInvites: [], groupMembers: {},
    };
    await page.addInitScript(({ seedJson }) => {
      localStorage.setItem('nebflow_token', 'e2e-token');
      localStorage.setItem('neblink_token', 'e2e-token');
      localStorage.setItem('nebflow_locale', 'zh-CN');
      localStorage.setItem('neblink_locale', 'zh-CN');
      localStorage.setItem('fm_api_mock', '1');
      localStorage.setItem('fm_api_mock_seed', seedJson);
      localStorage.setItem('fm_api_mock_delay', '0');
      localStorage.setItem('stand_sw', '0');
    }, { seedJson: JSON.stringify(seed) });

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
    await page.routeWebSocket(/\/ws/, wsStub);

    await page.goto('http://127.0.0.1/');
    await page.waitForSelector('#messages-btn', { state: 'visible', timeout: 15000 });
    await page.click('#messages-btn');
    await page.waitForSelector('#fm-conversations .fm-conv-row[data-conversation-id="c-auto"]', { state: 'visible', timeout: 15000 });
    await page.click('#fm-conversations .fm-conv-row[data-conversation-id="c-auto"]');
    await page.waitForFunction(() => {
      const flow = document.querySelector('.fm-flow');
      return !!flow && (flow.textContent || '').includes('recent-msg-200');
    }, null, { timeout: 15000 });

    const before = await page.evaluate(() => ({
      hasOldest: (document.querySelector('.fm-flow')?.textContent || '').includes('oldest-msg-1'),
      scrollTop: document.querySelector('.fm-flow')?.scrollTop,
      btnRow: !!document.querySelector('.fm-flow .fm-load-more-row, .fm-flow .fm-load-more'),
    }));
    ok('A1: tail page loaded first, older history not loaded yet (no button row in idle)', !before.hasOldest && !before.btnRow, JSON.stringify(before));

    // 不点按钮，仅滚到顶（派发 scroll）→ 自动加载更早消息
    await page.evaluate(() => {
      const flow = document.querySelector('.fm-flow');
      flow.scrollTop = 0;
      flow.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await page.waitForFunction(() => {
      const flow = document.querySelector('.fm-flow');
      return !!flow && (flow.textContent || '').includes('oldest-msg-1');
    }, null, { timeout: 10000 });

    const after = await page.evaluate(() => {
      const flow = document.querySelector('.fm-flow');
      const loader = flow?.querySelector(':scope > .history-loader');
      const end = flow?.querySelector('.history-end');
      return {
        hasOldest1: (flow?.textContent || '').includes('oldest-msg-1'),
        hasOldest3: (flow?.textContent || '').includes('oldest-msg-3'),
        btnRow: !!flow?.querySelector('.fm-load-more-row, .fm-load-more'),
        endVisible: !!loader && loader.dataset.nfHistoryState === 'end' && getComputedStyle(loader).visibility !== 'hidden',
        endKind: end?.dataset?.nfHistoryEnd || null,
        endText: end?.textContent?.trim() || '',
      };
    });
    ok('A2: scroll to top auto-loads older messages (no button click)', after.hasOldest1 && after.hasOldest3, JSON.stringify(after));
    ok('A3: true start shows shared end hint with no button row',
      !after.btnRow && after.endVisible && after.endKind === 'start' && after.endText === '— 没有更多消息 —',
      JSON.stringify(after));
  } finally {
    await context.close();
  }
}

// ── B：真实 REST 模式：自动加载失败后停自动、按钮作为重试入口成功 ─────────
async function runFailureRetry(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    const conv = {
      conversationId: 'c-1',
      kind: 'dm',
      friend: { userId: 'u-alice', neblinkId: 'nb-alice', name: 'Alice', avatarUrl: '' },
      lastMessage: { id: 10200, senderId: 'u-alice', kind: 'text', body: 'recent-msg-200', createdAt: 1700010200000 },
      unreadCount: 0,
    };
    const recent = Array.from({ length: 200 }, (_, i) => ({
      id: 10001 + i, conversationId: 'c-1', senderId: 'u-alice', kind: 'text', body: `recent-msg-${i + 1}`, createdAt: 1700010001000 + i * 1000,
    }));
    const older = [
      { id: 1, conversationId: 'c-1', senderId: 'u-alice', kind: 'text', body: 'oldest-msg-1', createdAt: 1700000001000 },
      { id: 2, conversationId: 'c-1', senderId: 'u-alice', kind: 'text', body: 'oldest-msg-2', createdAt: 1700000002000 },
      { id: 3, conversationId: 'c-1', senderId: 'u-alice', kind: 'text', body: 'oldest-msg-3', createdAt: 1700000003000 },
    ];
    const olderRequests = { count: 0, failed: 0 };

    await page.addInitScript(() => {
      localStorage.setItem('nebflow_token', 'e2e-token');
      localStorage.setItem('neblink_token', 'e2e-token');
      localStorage.setItem('nebflow_locale', 'zh-CN');
      localStorage.setItem('neblink_locale', 'zh-CN');
      localStorage.setItem('stand_sw', '0');
    });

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
        if (p === '/api/conversations') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ conversations: [conv], sync: { source: 'upstream', upstreamOk: true } }) });
        }
        if (p === '/api/conversations/c-1/messages') {
          const before = Number(url.searchParams.get('before') || 0);
          const limit = Number(url.searchParams.get('limit') || 50);
          if (before > 10200) {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: recent.slice(-limit), hasMore: true }) });
          }
          olderRequests.count += 1;
          if (olderRequests.failed === 0) {
            olderRequests.failed = 1;
            return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom' }) });
          }
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: older, hasMore: false }) });
        }
        if (p === '/api/conversations/pinned') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ pinnedKeys: [] }) });
        }
        if (p === '/api/conversations/manual-unread') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ conversationIds: [] }) });
        }
        if (p === '/api/friends') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: [{ userId: 'u-alice', neblinkId: 'nb-alice', name: 'Alice', avatarUrl: '', since: 1700000000000 }], incoming: [], outgoing: [] }) });
        }
        if (p === '/api/groups' || p.startsWith('/api/groups/') || p.startsWith('/api/group')) {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ groups: [], invites: [], pendingInvites: [] }) });
        }
        if (p === '/api/bots') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [] }) });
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
    await page.routeWebSocket(/\/ws/, wsStub);

    await page.goto('http://127.0.0.1/');
    await page.waitForSelector('#messages-btn', { state: 'visible', timeout: 15000 });
    await page.click('#messages-btn');
    await page.waitForSelector('#fm-conversations .fm-conv-row[data-conversation-id="c-1"]', { state: 'visible', timeout: 15000 });
    await page.click('#fm-conversations .fm-conv-row[data-conversation-id="c-1"]');
    await page.waitForFunction(() => {
      const flow = document.querySelector('.fm-flow');
      return !!flow && (flow.textContent || '').includes('recent-msg-200');
    }, null, { timeout: 15000 });
    await sleep(200);

    // 第一次滚顶：自动加载请求失败（500）→ 停自动 + 共享失败面（同族文字 + 行内重试）
    await page.evaluate(() => {
      const flow = document.querySelector('.fm-flow');
      flow.scrollTop = 0;
      flow.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    const t0 = Date.now();
    while (Date.now() - t0 < 5000 && olderRequests.count < 1) await sleep(60);
    await sleep(400);
    const failedState = await page.evaluate(() => {
      const flow = document.querySelector('.fm-flow');
      const loader = flow?.querySelector(':scope > .history-loader');
      const failRow = loader?.querySelector('.history-end[role="button"]');
      const retryEl = failRow?.querySelector('.history-retry');
      return {
        btnRow: !!flow?.querySelector('.fm-load-more-row, .fm-load-more'),
        state: loader?.dataset?.nfHistoryState || '',
        visible: !!loader && getComputedStyle(loader).visibility !== 'hidden',
        hasFailRow: !!failRow,
        label: failRow ? failRow.textContent : '',
        retryText: retryEl ? retryEl.textContent : '',
        hasOlder: (flow?.textContent || '').includes('oldest-msg-1'),
      };
    });
    ok('B1: auto-load failure shows shared failed row (same-family text + inline retry), no button row, no fake older rows',
      olderRequests.count === 1 && !failedState.btnRow && failedState.visible && failedState.state === 'failed'
      && failedState.hasFailRow && failedState.label.includes('加载失败') && failedState.retryText === '重试'
      && !failedState.hasOlder,
      JSON.stringify({ olderRequests, failedState }));

    // 再次滚顶：失败闸生效 —— 不得自动重发请求（失败行内重试才是入口）
    await page.evaluate(() => {
      const flow = document.querySelector('.fm-flow');
      flow.scrollTop = 0;
      flow.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await sleep(500);
    ok('B2: after failure, scrolling to top does NOT auto-retry', olderRequests.count === 1,
      JSON.stringify(olderRequests));

    // 点失败行内「重试」→ 成功加载更早消息并显示共享到顶提示
    await page.click('.fm-flow .history-retry');
    await page.waitForFunction(() => {
      const flow = document.querySelector('.fm-flow');
      return !!flow && (flow.textContent || '').includes('oldest-msg-1');
    }, null, { timeout: 10000 });
    const afterRetry = await page.evaluate(() => {
      const flow = document.querySelector('.fm-flow');
      const loader = flow?.querySelector(':scope > .history-loader');
      const end = flow?.querySelector('.history-end');
      return {
        hasOldest1: (flow?.textContent || '').includes('oldest-msg-1'),
        hasOldest3: (flow?.textContent || '').includes('oldest-msg-3'),
        btnRow: !!flow?.querySelector('.fm-load-more-row, .fm-load-more'),
        endVisible: !!loader && loader.dataset.nfHistoryState === 'end' && getComputedStyle(loader).visibility !== 'hidden',
        endKind: end?.dataset?.nfHistoryEnd || null,
        endText: end?.textContent?.trim() || '',
      };
    });
    ok('B3: inline retry loads older history and shows shared end hint at true start (no button row)',
      olderRequests.count === 2 && afterRetry.hasOldest1 && afterRetry.hasOldest3 && !afterRetry.btnRow
      && afterRetry.endVisible && afterRetry.endKind === 'start' && afterRetry.endText === '— 没有更多消息 —',
      JSON.stringify({ olderRequests, afterRetry }));
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ headless: true });
try {
  await runMockAutoLoad(browser);
  await runFailureRetry(browser);
} finally {
  await browser.close();
}
console.log(failures > 0 ? `FAILED (${failures})` : 'PASS fm scroll-top auto-load regression');
process.exit(failures > 0 ? 1 : 0);
