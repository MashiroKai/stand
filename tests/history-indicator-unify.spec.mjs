// history-indicator-unify.spec.mjs — #5519 批 1b 守卫：
//   「历史状态指示」在主聊天 / 好友会话 / 群聊会话三种会话种类里是同一个组件、同一套样式。
// 对三种会话分别进入同一状态（加载中 / 真到最早 / 保留窗顶端 / 失败），断言指示条
// 计算样式完全一致（字体、字号、字色、高度、内边距、边框、背景、圆角等）。
// 四种组合：390×844 与 1440×900 × 亮色 / 暗色。
//
// 状态来源（真实产品路径）：
//   · 主聊天：WS getHistory 帧（loading=补页请求在途；start=offset 0 hasMore=false total=70；
//     retention=offset 0 hasMore=false total=1600；failed=补页超时重试耗尽）。
//   · 好友 / 群聊：REST /api/conversations/{id}/messages?before=（loading=响应挂起；
//     start=hasMore=false 无 total；retention=hasMore=false total=1600（服务端未来带 total
//     时共享组件按同一 historyEndKind 判定）；failed=500 → 失败行内「重试」）。
// 零端口：静态文件与 API 全部 page.route 拦截；WS 走 routeWebSocket 本地桩。
//
// Run: node tests/history-indicator-unify.spec.mjs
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
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const T0 = 1_764_000_000_000;

let failures = 0;
function ok(name, cond, extra = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
}

// ── 数据 ────────────────────────────────────────────────────────────────────
function mainRows(total, prefix) {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push(i % 2 === 0
      ? { type: 'user', text: `${prefix} 消息 #${i}：历史状态指示样式一致性验证（正文加长以确保视口可滚动）。`, timestamp: T0 + i * 60_000 }
      : { type: 'ai', text: `${prefix} 回复 #${i}：历史状态指示样式一致性验证（正文加长以确保视口可滚动）。`, timestamp: T0 + i * 60_000 });
  }
  return rows;
}
const MAIN_ROWS = mainRows(70, 'main');
const RET_ROWS = mainRows(1600, 'ret');
const FAIL_ROWS = mainRows(70, 'fail');
function fpOf(page, offset, total) {
  const last = page[page.length - 1];
  const lastAt = last && typeof last.timestamp === 'number' ? last.timestamp : 0;
  return { total, offset, pageLen: page.length, last: offset + page.length - 1, lastAt };
}

const SOCIAL_CONVS = [
  { id: 'c-f1', kind: 'dm', title: '林小满', friend: { userId: 'u-a', neblinkId: 'nb-alice', name: '林小满', avatarUrl: '' } },
  { id: 'c-f2', kind: 'dm', title: '林小满二号', friend: { userId: 'u-a', neblinkId: 'nb-alice', name: '林小满二号', avatarUrl: '' } },
  { id: 'g-1', kind: 'group', title: '项目群' },
  { id: 'g-2', kind: 'group', title: '项目二群' },
];
function socialData(cid) {
  const older = [1, 2, 3].map((i) => ({
    id: i, conversationId: cid, senderId: 'u-a', kind: 'text',
    body: `${cid} older-msg-${i}`, createdAt: 1700000000000 + i * 1000,
  }));
  const recent = Array.from({ length: 200 }, (_, i) => ({
    id: 10001 + i, conversationId: cid, senderId: i % 3 === 0 ? 'me' : 'u-a', kind: 'text',
    body: `${cid} recent-msg-${i + 1}`, createdAt: 1700010000000 + i * 1000,
  }));
  return { older, recent };
}
const SOCIAL = Object.fromEntries(SOCIAL_CONVS.map((c) => [c.id, socialData(c.id)]));

// ── 样式快照（指示条计算样式全字段）──────────────────────────────────────────
async function snapshotIndicator(page, containerSel) {
  return page.evaluate((sel) => {
    const container = document.querySelector(sel);
    if (!container) return null;
    const loader = container.querySelector(':scope > .history-loader');
    if (!loader) return null;
    const cs = getComputedStyle(loader);
    const inner = loader.querySelector('.history-end') || loader.querySelector('.history-label');
    const ics = inner ? getComputedStyle(inner) : null;
    const spinner = loader.querySelector('.history-spinner');
    const scs = spinner ? getComputedStyle(spinner) : null;
    const retry = loader.querySelector('.history-retry');
    const loaderRect = loader.getBoundingClientRect();
    return {
      state: loader.dataset.nfHistoryState || '',
      visible: cs.visibility !== 'hidden' && loaderRect.height > 0,
      loader: {
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        lineHeight: cs.lineHeight,
        color: cs.color,
        height: cs.height,
        paddingTop: cs.paddingTop,
        paddingBottom: cs.paddingBottom,
        paddingLeft: cs.paddingLeft,
        paddingRight: cs.paddingRight,
        borderTopWidth: cs.borderTopWidth,
        borderRightWidth: cs.borderRightWidth,
        borderBottomWidth: cs.borderBottomWidth,
        borderLeftWidth: cs.borderLeftWidth,
        borderTopStyle: cs.borderTopStyle,
        borderBottomStyle: cs.borderBottomStyle,
        borderTopColor: cs.borderTopColor,
        backgroundColor: cs.backgroundColor,
        backgroundImage: cs.backgroundImage,
        borderRadius: cs.borderRadius,
        boxShadow: cs.boxShadow,
        display: cs.display,
        alignItems: cs.alignItems,
        justifyContent: cs.justifyContent,
        gap: cs.gap,
        boxSizing: cs.boxSizing,
        textAlign: cs.textAlign,
      },
      inner: ics ? {
        tag: inner.tagName,
        className: inner.className,
        role: inner.getAttribute('role') || '',
        endKind: inner.dataset.nfHistoryEnd || '',
        fontSize: ics.fontSize,
        fontWeight: ics.fontWeight,
        lineHeight: ics.lineHeight,
        color: ics.color,
        paddingTop: ics.paddingTop,
        paddingBottom: ics.paddingBottom,
        paddingLeft: ics.paddingLeft,
        paddingRight: ics.paddingRight,
        backgroundColor: ics.backgroundColor,
        borderRadius: ics.borderRadius,
        textAlign: ics.textAlign,
        text: inner.textContent.trim(),
      } : null,
      spinner: scs ? {
        width: scs.width,
        height: scs.height,
        borderTopWidth: scs.borderTopWidth,
        borderTopColor: scs.borderTopColor,
        borderRightColor: scs.borderRightColor,
        borderRadius: scs.borderRadius,
        animationName: scs.animationName,
      } : null,
      retry: retry ? {
        text: retry.textContent,
        textDecorationLine: getComputedStyle(retry).textDecorationLine,
      } : null,
    };
  }, containerSel);
}

async function waitIndicator(page, containerSel, state, { endKind = null, timeout = 20000 } = {}) {
  await page.waitForFunction(([sel, st, kind]) => {
    const c = document.querySelector(sel);
    const l = c && c.querySelector(':scope > .history-loader');
    if (!l || l.dataset.nfHistoryState !== st) return false;
    if (getComputedStyle(l).visibility === 'hidden' || l.getBoundingClientRect().height <= 0) return false;
    if (kind) {
      const end = l.querySelector('.history-end');
      if (!end || end.dataset.nfHistoryEnd !== kind) return false;
    }
    return true;
  }, [containerSel, state, endKind], { timeout });
}

// ── 主聊天 / 社交会话操作 ───────────────────────────────────────────────────
async function scrollMainToTop(page) {
  await page.evaluate(async () => {
    const { cancelSettleBottom } = await import('/js/chat/settleBottom.js');
    const chat = document.getElementById('chat');
    cancelSettleBottom(chat);
    chat.style.overflowAnchor = 'none';
    chat.scrollTop = 0;
    chat.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
}

async function openMessagesPanel(page, isMobile) {
  if (isMobile) {
    const live = await page.evaluate(() => {
      const sec = document.querySelector('#mobile-pages .mobile-page[data-page="messages"]');
      return !!sec && sec.classList.contains('live');
    });
    if (!live) {
      await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
      await page.waitForFunction(() => {
        const sec = document.querySelector('#mobile-pages .mobile-page[data-page="messages"]');
        return !!sec && sec.classList.contains('live');
      }, null, { timeout: 10000 });
    }
  } else {
    const visible = await page.locator('#fm-conversations .fm-conv-row').first().isVisible().catch(() => false);
    if (!visible) await page.locator('#messages-btn').click();
  }
  await page.waitForSelector('#fm-conversations', { state: 'visible', timeout: 15000 });
}

async function openSocialConv(page, isMobile, cid) {
  await openMessagesPanel(page, isMobile);
  const row = page.locator(`#fm-conversations .fm-conv-row[data-conversation-id="${cid}"]`);
  await row.waitFor({ state: 'visible', timeout: 15000 });
  await row.click();
  await page.waitForFunction(([id, needle]) => {
    const flow = document.querySelector('.fm-flow');
    return !!flow && (flow.textContent || '').includes(needle);
  }, [cid, `${cid} recent-msg-200`], { timeout: 20000 });
  await sleep(150);
}

async function closeSocialConv(page) {
  await page.evaluate(async () => {
    const m = await import('/js/messages.js');
    m.closeChat({ focusRow: false });
  });
  await page.waitForFunction(() => !document.querySelector('.fm-modal'), null, { timeout: 8000 }).catch(() => {});
  await sleep(120);
}

async function scrollFlowToTop(page) {
  await page.evaluate(async () => {
    const { cancelSettleBottom } = await import('/js/chat/settleBottom.js');
    const flow = document.querySelector('.fm-flow');
    cancelSettleBottom(flow);
    flow.style.overflowAnchor = 'none';
    flow.scrollTop = 0;
    flow.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
}

// ── 单个组合（viewport × colorScheme）────────────────────────────────────────
async function runCombo(browser, combo) {
  const { name, viewport, scheme, isMobile } = combo;
  const context = await browser.newContext({
    viewport,
    isMobile,
    hasTouch: isMobile,
    userAgent: isMobile ? IPHONE_UA : undefined,
    colorScheme: scheme,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const state = {
    releaseMainOlder: false,
    social: { hold: {}, failOnce: { 'c-f2': true, 'g-2': true } },
  };
  const social = state.social;

  try {
    await page.addInitScript(({ scheme }) => {
      localStorage.setItem('nebflow_token', 'e2e-token');
      localStorage.setItem('neblink_token', 'e2e-token');
      localStorage.setItem('nebflow_locale', 'zh-CN');
      localStorage.setItem('neblink_locale', 'zh-CN');
      localStorage.setItem('stand_input_history', '[]');
      try { localStorage.setItem('nebflow_theme', scheme); } catch { /* ignore */ }
      if (navigator.serviceWorker) {
        Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
      }
    }, { scheme });

    // REST + 静态文件（零端口）
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      let p = decodeURIComponent(url.pathname);
      if (p === '/') p = '/index.html';
      if (p.startsWith('/api/')) {
        const json = (body) => route.fulfill({
          status: 200, contentType: 'application/json', body: JSON.stringify(body),
        });
        if (p === '/api/neblink/status') {
          return json({ loggedIn: true, userId: 'me', device: { deviceId: 'd1', id: 'd1', name: 'This Device', displayName: 'This Device', platform: 'windows', avatarUrl: '', userDescription: '' }, peers: [], enabled: true });
        }
        if (p === '/api/sessions') {
          return json({ sessions: MAIN_SESSIONS, activeId: 's-main' });
        }
        if (p === '/api/conversations') {
          const convRows = SOCIAL_CONVS.filter((c) => c.kind === 'dm').map((c) => ({
            conversationId: c.id,
            kind: 'dm',
            friend: c.friend,
            lastMessage: { id: 10200, senderId: 'u-a', kind: 'text', body: `${c.id} recent-msg-200`, createdAt: 1700010200000 },
            unreadCount: 0,
          }));
          if (url.searchParams.get('envelope') === '1') {
            return json({ conversations: convRows, sync: { source: 'local', upstreamOk: true, lastSyncedAt: Date.now(), syncing: false } });
          }
          return json(convRows);
        }
        if (p === '/api/conversations/pinned') return json({ pinnedKeys: [] });
        if (p === '/api/conversations/manual-unread') return json({ conversationIds: [] });
        if (/^\/api\/conversations\/[^/]+\/messages$/.test(p)) {
          const cid = decodeURIComponent(p.split('/')[3]);
          const data = SOCIAL[cid] || { older: [], recent: [] };
          const before = Number(url.searchParams.get('before') || 0);
          if (before > 1e12) return json({ messages: data.recent, hasMore: true });
          while (social.hold[cid]) await sleep(25);
          if (social.failOnce[cid]) {
            social.failOnce[cid] = false;
            return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom' }) });
          }
          const body = { messages: data.older, hasMore: false };
          if (cid === 'c-f2' || cid === 'g-2') body.total = 1600; // 保留窗顶端（同一 historyEndKind 判定）
          return json(body);
        }
        if (p === '/api/friends') {
          return json({
            friends: [{ userId: 'u-a', neblinkId: 'nb-alice', name: '林小满', avatarUrl: '', since: 1700000000000 }],
            incoming: [], outgoing: [],
          });
        }
        if (p === '/api/groups') {
          return json(SOCIAL_CONVS.filter((c) => c.kind === 'group').map((c) => ({
            groupId: c.id, title: c.title, role: 'owner', memberCount: 2,
            lastMessage: { id: 10200, senderId: 'u-a', kind: 'text', body: `${c.id} recent-msg-200`, createdAt: 1700010200000 },
            unreadCount: 0,
          })));
        }
        if (/^\/api\/groups\/[^/]+\/members$/.test(p)) {
          return json({ members: [
            { userId: 'me', username: 'me', display_name: 'Me', avatar: null, role: 'owner', joinedAt: T0 },
            { userId: 'u-a', username: 'alice', display_name: '林小满', avatar: null, role: 'member', joinedAt: T0 },
          ] });
        }
        if (p === '/api/groups/invites') return json({ incoming: [] });
        if (p === '/api/bots') return json({ bots: [] });
        return json({});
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

    // WS 桩：主聊天三会话（loading/start、retention、failed）
    await page.routeWebSocket(/\/ws/, (ws) => {
      const sendConfig = () => ws.send(JSON.stringify({
        type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {},
      }));
      const sendSessions = () => ws.send(JSON.stringify({
        type: 'sessionList', sessions: MAIN_SESSIONS, folders: [], activeId: 's-main',
      }));
      const sendFrame = (m, { msgs, offset, total, hasMore }) => {
        ws.send(JSON.stringify({
          type: 'historyPage', status: 'ok', sessionId: m.sessionId, requestId: m.requestId,
          messages: msgs, total, offset, hasMore,
          windowVersion: 1, trimVersion: 2, pageFingerprint: fpOf(msgs, offset, total),
          ...(m.beforeIndex != null ? { requestedBeforeIndex: m.beforeIndex } : {}),
        }));
      };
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
        const isInitial = m.beforeIndex === undefined || m.beforeIndex === null;
        void (async () => {
          if (m.sessionId === 's-main') {
            if (isInitial) {
              return sendFrame(m, { msgs: MAIN_ROWS.slice(50, 70), offset: 50, total: 70, hasMore: true });
            }
            // 挂住补页请求 ⇒ 观察「加载中」；测试放行后回最早页（offset 0 / hasMore false / total 70）
            while (!state.releaseMainOlder) await sleep(25);
            return sendFrame(m, { msgs: MAIN_ROWS.slice(0, 50), offset: 0, total: 70, hasMore: false });
          }
          if (m.sessionId === 's-ret') {
            if (isInitial) {
              return sendFrame(m, { msgs: RET_ROWS.slice(1580, 1600), offset: 1580, total: 1600, hasMore: true });
            }
            return sendFrame(m, { msgs: RET_ROWS.slice(0, 30), offset: 0, total: 1600, hasMore: false });
          }
          if (m.sessionId === 's-fail') {
            if (isInitial) {
              return sendFrame(m, { msgs: FAIL_ROWS.slice(50, 70), offset: 50, total: 70, hasMore: true });
            }
            // 补页请求丢弃 ⇒ 超时重试耗尽 → 共享失败面
            return;
          }
        })();
      });
    });

    await page.goto('http://stand-fixture.test/');
    await page.waitForFunction(() => document.querySelectorAll('#chat .row').length > 0, null, { timeout: 25000 });
    if (isMobile) {
      await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
      await page.evaluate(async () => { const nav = await import('/js/mobile/navController.js'); nav.dockTo('chat'); });
      await page.waitForSelector('#chat', { state: 'visible', timeout: 15000 });
    }
    await sleep(300);

    const snaps = { loading: [null, null, null], start: [null, null, null], retention: [null, null, null], failed: [null, null, null] };

    // ── 主聊天：loading → start → retention → failed ──────────────────────────
    await scrollMainToTop(page);
    await waitIndicator(page, '#chat', 'loading');
    await sleep(120);
    snaps.loading[0] = await snapshotIndicator(page, '#chat');
    state.releaseMainOlder = true;
    await waitIndicator(page, '#chat', 'end', { endKind: 'start' });
    await sleep(120);
    snaps.start[0] = await snapshotIndicator(page, '#chat');

    await page.evaluate(async () => { (await import('/js/sidebar.js')).switchToSession('s-ret'); });
    await page.waitForFunction(() => (document.getElementById('chat')?.textContent || '').includes('ret 消息 #1598'), null, { timeout: 20000 });
    await scrollMainToTop(page);
    await waitIndicator(page, '#chat', 'end', { endKind: 'retention' });
    await sleep(120);
    snaps.retention[0] = await snapshotIndicator(page, '#chat');

    // 失败态：超时阈值调小后切到 s-fail（补页请求永不回包 → 重试耗尽 → 失败面）
    await page.evaluate(() => { window.__NF_HISTORY_TIMEOUT_MS = 300; window.__NF_HISTORY_RETRY_DELAY_MS = 30; });
    await page.evaluate(async () => { (await import('/js/sidebar.js')).switchToSession('s-fail'); });
    await page.waitForFunction(() => (document.getElementById('chat')?.textContent || '').includes('fail 消息 #68'), null, { timeout: 20000 });
    await scrollMainToTop(page);
    await waitIndicator(page, '#chat', 'failed', { timeout: 12000 });
    await sleep(120);
    snaps.failed[0] = await snapshotIndicator(page, '#chat');

    // ── 好友会话：c-f1 loading → start；c-f2 failed → 重试 → retention ─────────
    await openSocialConv(page, isMobile, 'c-f1');
    social.hold['c-f1'] = true;
    await scrollFlowToTop(page);
    await waitIndicator(page, '.fm-flow', 'loading');
    await sleep(120);
    snaps.loading[1] = await snapshotIndicator(page, '.fm-flow');
    social.hold['c-f1'] = false;
    await waitIndicator(page, '.fm-flow', 'end', { endKind: 'start' });
    await sleep(120);
    snaps.start[1] = await snapshotIndicator(page, '.fm-flow');
    ok(`${name}: friend has no legacy button row (.fm-load-more)`,
      await page.evaluate(() => !document.querySelector('.fm-load-more, .fm-load-more-row')));
    await closeSocialConv(page);

    await openSocialConv(page, isMobile, 'c-f2');
    await scrollFlowToTop(page);
    await waitIndicator(page, '.fm-flow', 'failed');
    await sleep(120);
    snaps.failed[1] = await snapshotIndicator(page, '.fm-flow');
    await page.click('.fm-flow .history-retry');
    await waitIndicator(page, '.fm-flow', 'end', { endKind: 'retention' });
    await sleep(120);
    snaps.retention[1] = await snapshotIndicator(page, '.fm-flow');
    await closeSocialConv(page);

    // ── 群聊会话：g-1 loading → start；g-2 failed → 重试 → retention ───────────
    await openSocialConv(page, isMobile, 'g-1');
    social.hold['g-1'] = true;
    await scrollFlowToTop(page);
    await waitIndicator(page, '.fm-flow', 'loading');
    await sleep(120);
    snaps.loading[2] = await snapshotIndicator(page, '.fm-flow');
    social.hold['g-1'] = false;
    await waitIndicator(page, '.fm-flow', 'end', { endKind: 'start' });
    await sleep(120);
    snaps.start[2] = await snapshotIndicator(page, '.fm-flow');
    ok(`${name}: group has no legacy button row (.fm-load-more)`,
      await page.evaluate(() => !document.querySelector('.fm-load-more, .fm-load-more-row')));
    await closeSocialConv(page);

    await openSocialConv(page, isMobile, 'g-2');
    await scrollFlowToTop(page);
    await waitIndicator(page, '.fm-flow', 'failed');
    await sleep(120);
    snaps.failed[2] = await snapshotIndicator(page, '.fm-flow');
    await page.click('.fm-flow .history-retry');
    await waitIndicator(page, '.fm-flow', 'end', { endKind: 'retention' });
    await sleep(120);
    snaps.retention[2] = await snapshotIndicator(page, '.fm-flow');
    await closeSocialConv(page);

    // ── 断言：状态语义 + 三者计算样式一致 ─────────────────────────────────────
    const names = ['main', 'friend', 'group'];
    const expectState = { loading: 'loading', start: 'end', retention: 'end', failed: 'failed' };
    for (const st of ['loading', 'start', 'retention', 'failed']) {
      const arr = snaps[st];
      for (let i = 0; i < 3; i++) {
        const s = arr[i];
        ok(`${name} [${st}] ${names[i]} reached state with visible indicator`,
          !!s && s.visible && s.state === expectState[st],
          s ? `state=${s.state} visible=${s.visible}` : 'no snapshot');
      }
      const [m, f, g] = arr.map((s) => (s ? JSON.stringify({
        state: s.state, loader: s.loader, inner: s.inner, spinner: s.spinner, retry: s.retry,
      }) : 'null'));
      const equal = m !== 'null' && m === f && f === g;
      ok(`${name} [${st}] computed styles identical across main / friend / group`, equal,
        equal ? '' : `\n  main  =${m}\n  friend=${f}\n  group =${g}`);
    }

    // 状态语义细项（主聊天为准，三者同 DOM）
    const sLoad = snaps.loading[0];
    const sStart = snaps.start[0];
    const sRet = snaps.retention[0];
    const sFail = snaps.failed[0];
    ok(`${name} [loading] spinner + 细字「加载中...」（非按钮）`,
      !!sLoad && !!sLoad.spinner && sLoad.inner?.text === '加载中...' && sLoad.inner?.role === '',
      JSON.stringify(sLoad && { inner: sLoad.inner, spinner: sLoad.spinner }));
    ok(`${name} [start] 「— 没有更多消息 —」`,
      !!sStart && sStart.inner?.text === '— 没有更多消息 —' && sStart.inner?.endKind === 'start',
      JSON.stringify(sStart?.inner));
    ok(`${name} [retention] 「— 已到保留窗顶端 · 更早的消息需要归档接口 —」`,
      !!sRet && (sRet.inner?.text || '').includes('保留窗顶端') && sRet.inner?.endKind === 'retention',
      JSON.stringify(sRet?.inner));
    ok(`${name} [failed] 同族文字 + 行内「重试」`,
      !!sFail && sFail.inner?.role === 'button' && (sFail.inner?.text || '').includes('加载失败')
      && sFail.retry?.text === '重试',
      JSON.stringify(sFail && { inner: sFail.inner, retry: sFail.retry }));
  } finally {
    await context.close();
  }
}

const MAIN_SESSIONS = [
  { id: 's-main', name: '主聊天', agentName: 'Nebula', sessionKind: 'temp' },
  { id: 's-ret', name: '保留窗', agentName: 'Nebula', sessionKind: 'temp' },
  { id: 's-fail', name: '失败态', agentName: 'Nebula', sessionKind: 'temp' },
];

const COMBOS = [
  { name: '390-light', viewport: { width: 390, height: 844 }, scheme: 'light', isMobile: true },
  { name: '390-dark', viewport: { width: 390, height: 844 }, scheme: 'dark', isMobile: true },
  { name: '1440-light', viewport: { width: 1440, height: 900 }, scheme: 'light', isMobile: false },
  { name: '1440-dark', viewport: { width: 1440, height: 900 }, scheme: 'dark', isMobile: false },
];

const browser = await chromium.launch({ headless: true });
try {
  for (const combo of COMBOS) {
    console.log(`\n── combo ${combo.name} ──`);
    await runCombo(browser, combo);
  }
} finally {
  await browser.close();
}
console.log(failures > 0 ? `\nFAILED (${failures})` : '\nPASS history indicator unified across session kinds');
process.exit(failures > 0 ? 1 : 0);
