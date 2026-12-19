// media-viewer-index-p5-p6.spec.mjs — 媒体查看器统一索引批 前端验收（P1/P3/P5/P6
// 前端，2026-12-18）：真渲染 + 真模块图 + 真 HTTP/WS 桩（零后端、零 sbt）。
//
// 覆盖：
//   · P3/P1：/api/media 游标首页合并去重（DOM 项零延迟保留）、无底部计数文本、
//     滑到最早且 hasMore=true 自动加载更早页、hasMore=false 才给「已经是第一张」；
//     定位钮由当前项可定位驱动显隐；点击后先关查看器再调 handler。
//   · P5：好友窗画廊接 mediaCursor（scope=friend/id=<convId>）；DOM 命中直接滚动
//     居中 + fm-reveal-flash；不在窗口走 around 一次请求整窗替换 + 居中闪烁；
//     本地无历史 → 明确 toast「消息不在本地历史」。
//   · P6：定位到消息三路（① 当前 DOM 复用 flashRow；② 保留窗未命中 → ③ WS
//     getArchivedMessageWindow 契约 → 只读归档窗口）；归档窗口横幅/目标行/工具行
//     简化样式/媒体走 /api/media/{itemId}；**不碰** #chat DOM/分页/滚动；关闭恢复，
//     Esc 可关；缺失与错误分别提示；显式开发开关 nf_media_mock=1 时走本地假数据
//     （不触网、不发 WS）。
//
// Run: node node_modules/playwright/cli.js test tests/media-viewer-index-p5-p6.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, normalize, extname, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const JPEG_BYTES = readFileSync(join(ROOT, 'tests', 'fixtures', 'att-corner-canvas-unify', 'cover.jpeg'));
const JPEG_B64 = JPEG_BYTES.toString('base64');
const JPEG_SIZE = JPEG_BYTES.length;

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', locale: 'zh-CN' });
test.setTimeout(90000);

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

const svgBody = (label) => `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220" viewBox="0 0 320 220">`
  + `<rect width="320" height="220" fill="hsl(210,55%,46%)"/>`
  + `<text x="16" y="42" fill="#fff" font-family="sans-serif" font-size="18">${label}</text></svg>`;

/**
 * 真页面 + 帧桩启动（自足：静态文件 route 注入 + /api/media、around、/ws 桩）。
 * @returns {Promise<{mediaRequests: any[], aroundRequests: string[], archiveRequests: any[], wsFrames: any[], control: any}>}
 */
async function bootApp(page, opts = {}) {
  const control = {
    history: opts.history || [{ type: 'ai', text: '\n种子行一。\n', timestamp: 1700000000000 }],
    archiveReply: opts.archiveReply || { found: false, messages: [] },
    fmSeed: opts.fmSeed || null,
    mediaMock: !!opts.mediaMock,
  };
  const mediaRequests = [];
  const aroundRequests = [];
  const archiveRequests = [];
  const wsFrames = [];

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/api/sessions') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: 'qa-s', name: 'root', agentName: 'Nebula' }], activeId: 'qa-s' }) });
    }
    if (p === '/api/neblink/status') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ loggedIn: true, device: { id: 'd1', deviceId: 'd1', name: '本机', platform: 'win32', userDescription: '', avatarUrl: '', email: 'me@example.com', displayName: 'QA' }, peers: [] }) });
    }
    if (p === '/api/media') {
      const q = { scope: url.searchParams.get('scope'), id: url.searchParams.get('id'), before: url.searchParams.get('before'), limit: url.searchParams.get('limit') };
      mediaRequests.push(q);
      const reply = typeof opts.media === 'function' ? opts.media(q) : { items: [], hasMore: false, nextCursor: '' };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(reply) });
    }
    if (p.startsWith('/api/media/')) {
      return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svgBody(p) });
    }
    if (/\/api\/conversations\/[^/]+\/messages$/.test(p)) {
      aroundRequests.push(p + url.search);
      const around = url.searchParams.get('around') || '';
      const reply = typeof opts.around === 'function' ? opts.around(around, url) : { messages: [], hasMore: false, found: false };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(reply) });
    }
    if (/\/api\/friends\/attachments\//.test(p) || p === '/api/nf-file') {
      return route.fulfill({ status: 200, contentType: 'image/jpeg', body: JPEG_BYTES });
    }
    if (p.startsWith('/api/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB) + sep) && file !== normalize(WEB)) return route.fulfill({ status: 403, body: 'x' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch { return route.fulfill({ status: 404, body: 'x' }); }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    const send = (o) => { wsFrames.push(o); ws.send(JSON.stringify(o)); };
    const cfg = () => send({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done' });
    const sess = () => send({ type: 'sessionList', sessions: [{ id: 'qa-s', name: 'root', agentName: 'Nebula' }], folders: [], activeId: 'qa-s' });
    cfg();
    sess();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') cfg();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sess();
      else if (m.type === 'getHistory') {
        send({ type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId, messages: control.history, hasMore: false, offset: 0, total: control.history.length });
      } else if (m.type === 'locateHistoryAnchor') {
        // 保留窗未命中（真实后端 found=false 同形态）⇒ 前端落第 3 路只读归档窗口。
        send({ type: 'historyAnchorResult', sessionId: m.sessionId, requestId: m.requestId, found: false });
      } else if (m.type === 'getArchivedMessageWindow') {
        archiveRequests.push(m);
        send({ type: 'archivedMessageWindow', sessionId: m.sessionId, requestId: m.requestId, ...control.archiveReply });
      }
    });
  });

  await page.addInitScript(({ fmSeed, mediaMock }) => {
    localStorage.setItem('nebflow_token', 'qa-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    if (fmSeed) {
      localStorage.setItem('fm_api_mock', '1');
      localStorage.setItem('fm_api_mock_seed', fmSeed);
    }
    if (mediaMock) localStorage.setItem('nf_media_mock', '1');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  }, { fmSeed: control.fmSeed, mediaMock: control.mediaMock });

  await page.goto('http://localhost:1/');
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    window.__toasts = [];
    const orig = window.__showToast;
    window.__showToast = (...a) => { window.__toasts.push(a); return orig && orig.apply(window, a); };
  });
  return { mediaRequests, aroundRequests, archiveRequests, wsFrames, control };
}

const fmSeedOf = ({ convId, atts, msgs }) => JSON.stringify({
  self: { userId: 'me', neblinkId: 'me@example.com', name: '沈亦', avatarUrl: '' },
  users: [],
  friends: [{ userId: 'u-p', neblinkId: 'pagfriend', name: '林晚照', avatarUrl: '', since: Date.now() - 86400e3 * 3 }],
  incoming: [], outgoing: [],
  conversations: [{
    conversationId: convId,
    friend: { userId: 'u-p', neblinkId: 'pagfriend', name: '林晚照', avatarUrl: '' },
    lastMessage: { id: 2, senderId: 'me', kind: 'text', body: '季度封面，见附件。', createdAt: msgs[0].createdAt },
    unreadCount: 0, pendingAskCount: 0,
  }],
  messages: { [convId]: msgs },
});

const fmAtt = (id, name) => ({ id, name, size: JPEG_SIZE, state: 'ready', preview: { mime: 'image/jpeg', w: 320, h: 200, size: JPEG_SIZE, b64: JPEG_B64 } });

async function openFmConversation(page) {
  for (let i = 0; i < 6 && !(await page.$('#fm-chat-overlay .fm-modal')); i++) {
    await page.evaluate(() => import('/js/messages.js').then((m) => m.openConversation('c-shot'))).catch(() => {});
    await page.waitForTimeout(800);
  }
  await page.waitForSelector('#fm-chat-overlay .fm-modal', { timeout: 8000 });
  await page.waitForTimeout(900);
}

test('P3+P1: /api/media 游标合并、边界自动加载更早页、无计数文本、定位钮关查看器再回调', async ({ page }) => {
  const media = (q) => {
    if (q.scope === 'friend' && q.id === 'c-shot') {
      if (q.before === 'cur1') {
        return { items: [{ itemId: 'it-0', ts: 3000, media_kind: 'image', origin: 'social', name: 'older-0.png', available: true, msg_key: 'social:c-shot:0' }], hasMore: false, nextCursor: '', status: 'ready' };
      }
      return {
        items: [
          { itemId: 'it-2', ts: 5000, media_kind: 'image', origin: 'social', name: 'cover.jpeg', available: true, msg_key: 'social:c-shot:2' },
          { itemId: 'it-1', ts: 4000, media_kind: 'image', origin: 'social', name: 'older-1.png', available: true, msg_key: 'social:c-shot:1' },
          { itemId: 'it-missing', ts: 4500, media_kind: 'image', origin: 'social', name: 'missing.png', available: false },
        ],
        hasMore: true, nextCursor: 'cur1', status: 'ready',
      };
    }
    return { items: [], hasMore: false, nextCursor: '', status: '' };
  };
  const cap = await bootApp(page, { media });

  const opened = await page.evaluate(async () => {
    const lb = await import('/js/lightbox.js');
    const mc = await import('/js/mediaCursor.js');
    const dataUri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#07c160"/></svg>');
    const dom = [{ kind: 'image', name: 'cover.jpeg', src: dataUri, previewSrc: dataUri, ts: 5000, msgKey: 'social:c-shot:2' }];
    const cursor = mc.createMediaCursor({ scope: 'friend', id: 'c-shot', domItems: dom, index: 0 });
    await cursor.ready;
    window.__cursor = cursor;
    const ok = lb.openImageGallery(cursor.items, cursor.index, { cursor, onLocate: (it) => { window.__locatedItem = it; } });
    return {
      ok,
      names: cursor.items.map((x) => x.name),
      hasMore: cursor.hasMore,
      index: cursor.index,
      mergedSrcIsDom: cursor.items.some((x) => x.name === 'cover.jpeg' && String(x.src).startsWith('data:image/svg+xml')),
    };
  });
  expect(opened.ok).toBe(true);
  expect(opened.names).toEqual(['older-1.png', 'cover.jpeg']);
  expect(opened.hasMore).toBe(true);
  expect(opened.mergedSrcIsDom, 'DOM 已水合视觉源优先（零延迟）').toBe(true);
  expect(opened.index).toBe(1, '合并后当前项身份保持（DOM 项获得 itemId 后仍指向同一项）');

  // 首页刚回且距最早项 ≤10 条（prefetch 窗口）⇒ 游标自动预取更早页（it-0），
  // 当前项（cover.jpeg）身份保持 ⇒ 下标随前置项后移为 2。
  await page.waitForFunction(() => {
    const o = document.querySelector('.nf-lightbox');
    return o && o.getAttribute('data-nf-lb-gal-total') === '3' && o.getAttribute('data-nf-lb-gal-index') === '2';
  }, null, { timeout: 6000 });
  const afterPrefetch = await page.evaluate(() => {
    const o = document.querySelector('.nf-lightbox');
    return {
      cursorLen: window.__cursor.items.length,
      cursorHasMore: window.__cursor.hasMore,
      edge: o.getAttribute('data-nf-lb-edge') || '',
      status: (o.querySelector('.nf-lightbox-status') || {}).textContent || '',
    };
  });
  expect(afterPrefetch.cursorLen).toBe(3);
  expect(afterPrefetch.cursorHasMore).toBe(false);
  expect(afterPrefetch.edge, '预取成功后不误报到头').toBe('');
  expect(cap.mediaRequests.some((r) => r.scope === 'friend' && r.id === 'c-shot' && !r.before)).toBe(true);
  expect(cap.mediaRequests.some((r) => r.before === 'cur1')).toBe(true);

  // P1：无底部计数文本/元素；保留内部 data-* 读数；定位钮按可定位项显隐。
  const chrome = await page.evaluate(() => {
    const o = document.querySelector('.nf-lightbox');
    const locate = o.querySelector('.nf-lightbox-locate');
    return {
      on: o.classList.contains('on'),
      pager: !!o.querySelector('.nf-lightbox-pager'),
      hasCounterText: /\d+\s*\/\s*\d+/.test(o.textContent || ''),
      index: o.getAttribute('data-nf-lb-gal-index'),
      total: o.getAttribute('data-nf-lb-gal-total'),
      locateShown: !!locate && getComputedStyle(locate).display !== 'none',
      locateAttr: o.getAttribute('data-nf-lb-locate'),
      locateText: (locate && locate.textContent || '').trim(),
      locateIcon: !!(locate && locate.querySelector('svg')),
      locateBox: locate ? (({ width, height }) => ({ w: Math.round(width), h: Math.round(height) }))(locate.getBoundingClientRect()) : null,
    };
  });
  expect(chrome.on).toBe(true);
  expect(chrome.pager, 'P1：底部计数元素已删').toBe(false);
  expect(chrome.hasCounterText, 'P1：无页码文本').toBe(false);
  expect(chrome.index).toBe('2');
  expect(chrome.total).toBe('3');
  expect(chrome.locateShown, '定位钮由当前项可定位驱动显示').toBe(true);
  expect(chrome.locateAttr).toBe('on');
  // 作者 2026-12-18 16:28 退回重做：定位钮必须是与顶部现有按钮同款的图标钮（无宽文字胶囊），桌面 30×30。
  expect(chrome.locateText, '定位钮是纯图标钮（无文字）').toBe('');
  expect(chrome.locateIcon, '定位钮带 svg 图标').toBe(true);
  expect(chrome.locateBox, '定位钮尺寸同 .nf-lightbox-fav/.nf-lightbox-quote').toEqual({ w: 30, h: 30 });

  // 滑到已知最早项（index 0）并再左滑：hasMore=false ⇒ 给「已经是第一张」边界反馈。
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(200);
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(200);
  const atOldestIdx = await page.evaluate(() => document.querySelector('.nf-lightbox').getAttribute('data-nf-lb-gal-index'));
  expect(atOldestIdx).toBe('0');
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(200);
  const boundary = await page.evaluate(() => {
    const o = document.querySelector('.nf-lightbox');
    return { edge: o.getAttribute('data-nf-lb-edge') || '', status: (o.querySelector('.nf-lightbox-status') || {}).textContent || '' };
  });
  expect(boundary.edge).toBe('first');
  expect(boundary.status).toContain('已经是第一张');

  // 定位钮：先关查看器再调 handler（当前项 = older-0.png，index 0）。
  await page.locator('.nf-lightbox-locate').click();
  await page.waitForTimeout(250);
  const located = await page.evaluate(() => ({
    open: document.querySelector('.nf-lightbox').classList.contains('on'),
    name: window.__locatedItem && window.__locatedItem.name,
  }));
  expect(located.open, '点击定位钮后查看器先关闭').toBe(false);
  expect(located.name).toBe('older-0.png');
  await page.close();
});

test('P5: 好友窗画廊接 mediaCursor + around 跳转居中闪烁 + 本地无历史 toast', async ({ page }) => {
  const createdAt = Date.now();
  const seed = fmSeedOf({
    convId: 'c-shot',
    atts: [fmAtt('att-1', 'cover.jpeg')],
    msgs: [
      { id: 2, senderId: 'me', kind: 'text', body: '季度封面，见附件。', createdAt, attachments: [fmAtt('att-1', 'cover.jpeg')] },
      { id: 4, senderId: 'u-p', kind: 'text', body: '窗口前文', createdAt: createdAt - 30000 },
      { id: 999, senderId: 'u-p', kind: 'text', body: 'around target', createdAt: createdAt - 10000 },
      { id: 1000, senderId: 'me', kind: 'text', body: '窗口后文', createdAt },
    ],
  });
  const media = (q) => {
    if (q.scope === 'friend' && q.id === 'c-shot') {
      if (q.before === 'cur1') {
        return { items: [{ itemId: 'it-0', ts: createdAt - 120000, media_kind: 'image', origin: 'social', name: 'older-0.png', available: true, msg_key: 'social:c-shot:0' }], hasMore: false, nextCursor: '', status: 'ready' };
      }
      return {
        items: [
          { itemId: 'it-2', ts: createdAt, media_kind: 'image', origin: 'social', name: 'cover.jpeg', available: true, msg_key: 'social:c-shot:2' },
          { itemId: 'it-1', ts: createdAt - 60000, media_kind: 'image', origin: 'social', name: 'older-1.png', available: true, msg_key: 'social:c-shot:1' },
        ],
        hasMore: true, nextCursor: 'cur1', status: 'ready',
      };
    }
    return { items: [], hasMore: false, nextCursor: '', status: '' };
  };
  const around = (aroundId) => {
    if (aroundId === '999') {
      return {
        found: true, hasMore: true,
        messages: [
          { id: 4, senderId: 'u-p', kind: 'text', body: '窗口前文', createdAt: createdAt - 30000 },
          { id: 999, senderId: 'u-p', kind: 'text', body: 'around target', createdAt: createdAt - 10000 },
          { id: 1000, senderId: 'me', kind: 'text', body: '窗口后文', createdAt: createdAt },
        ],
      };
    }
    return { found: false, hasMore: false, messages: [] };
  };
  const cap = await bootApp(page, { fmSeed: seed, media, around });
  await openFmConversation(page);

  // 打开好友窗媒体卡 → 画廊（DOM 项零延迟 + 游标补全历史）。
  await page.locator('.fm-flow .fm-att-media').first().click({ position: { x: 60, y: 60 } });
  await page.waitForSelector('.nf-lightbox.on', { timeout: 8000 });
  await page.waitForFunction(() => {
    const o = document.querySelector('.nf-lightbox');
    return o && o.getAttribute('data-nf-lb-gal-total') === '2' && o.getAttribute('data-nf-lb-gal-index') === '1';
  }, null, { timeout: 6000 });
  const gal = await page.evaluate(() => {
    const o = document.querySelector('.nf-lightbox');
    const locate = o.querySelector('.nf-lightbox-locate');
    return {
      pager: !!o.querySelector('.nf-lightbox-pager'),
      total: o.getAttribute('data-nf-lb-gal-total'),
      index: o.getAttribute('data-nf-lb-gal-index'),
      locateShown: !!locate && getComputedStyle(locate).display !== 'none',
      locateAttr: o.getAttribute('data-nf-lb-locate'),
    };
  });
  expect(gal.pager).toBe(false);
  expect(gal.total).toBe('2');
  expect(gal.index).toBe('1');
  expect(gal.locateShown).toBe(true);
  expect(gal.locateAttr).toBe('on');
  expect(cap.mediaRequests.some((r) => r.scope === 'friend' && r.id === 'c-shot')).toBe(true);
  expect(cap.mediaRequests.some((r) => r.scope === 'bot')).toBe(false);

  // 点击定位钮（当前项 = DOM 合并项，msgKey social:c-shot:2）：DOM 命中 data-message-id=2
  // → 关查看器 + 滚动居中 + fm-reveal-flash（零 around 请求）。
  const beforeAround = cap.aroundRequests.length;
  await page.locator('.nf-lightbox-locate').click();
  await page.waitForTimeout(250);
  const domJump = await page.evaluate(() => {
    const row = document.querySelector('.fm-flow [data-message-id="2"]');
    return {
      open: document.querySelector('.nf-lightbox').classList.contains('on'),
      flash: !!row && row.classList.contains('fm-reveal-flash'),
      inView: !!row && (() => {
        const flow = document.querySelector('.fm-flow');
        const fr = flow.getBoundingClientRect();
        const rr = row.getBoundingClientRect();
        const mid = fr.top + fr.height / 2;
        const rmid = rr.top + rr.height / 2;
        return Math.abs(rmid - mid) <= fr.height * 0.45;
      })(),
    };
  });
  expect(domJump.open).toBe(false);
  expect(cap.aroundRequests.length, 'DOM 命中不发 around 请求').toBe(beforeAround);
  expect(domJump.flash, 'DOM 命中行高亮闪烁').toBe(true);
  expect(domJump.inView, '目标行滚动居中').toBe(true);

  // 再次打开画廊：滑到最早项并继续左滑 ⇒ 游标自动加载更早页（it-0）。
  await page.locator('.fm-flow .fm-att-media').first().click({ position: { x: 60, y: 60 } });
  await page.waitForSelector('.nf-lightbox.on', { timeout: 8000 });
  await page.waitForFunction(() => {
    const o = document.querySelector('.nf-lightbox');
    return o && o.getAttribute('data-nf-lb-gal-total') === '2' && o.getAttribute('data-nf-lb-gal-index') === '1';
  }, null, { timeout: 6000 });
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(300);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => {
    const o = document.querySelector('.nf-lightbox');
    return o && o.getAttribute('data-nf-lb-gal-total') === '3';
  }, null, { timeout: 6000 });
  expect(cap.mediaRequests.some((r) => r.before === 'cur1')).toBe(true);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.querySelector('.nf-lightbox').classList.contains('on'))).toBe(false);

  // around 窗口跳转：目标不在当前窗口（模拟不在 DOM；fm_api_mock 本地窗口含 999 邻居）
  // → getMessagesAround 本地窗口 → 整窗替换 + 居中闪烁。
  const jumped = await page.evaluate(async () => {
    const old = document.querySelector('.fm-flow [data-message-id="999"]');
    if (old) old.remove();
    const m = await import('/js/messages.js');
    return m.revealMessageAround('999');
  });
  await page.waitForTimeout(250);
  expect(jumped).toBe(true);
  const aroundJump = await page.evaluate(() => {
    const row = document.querySelector('.fm-flow [data-message-id="999"]');
    const flow = document.querySelector('.fm-flow');
    return {
      exists: !!row,
      flash: !!row && row.classList.contains('fm-reveal-flash'),
      text: row ? row.textContent : '',
      centered: !!row && (() => {
        const fr = flow.getBoundingClientRect();
        const rr = row.getBoundingClientRect();
        return Math.abs((rr.top + rr.height / 2) - (fr.top + fr.height / 2)) <= fr.height * 0.45;
      })(),
      hasWindowNeighbor: !!document.querySelector('.fm-flow [data-message-id="4"]') && !!document.querySelector('.fm-flow [data-message-id="1000"]'),
    };
  });
  expect(aroundJump.exists).toBe(true);
  expect(aroundJump.flash).toBe(true);
  expect(aroundJump.text).toContain('around target');
  expect(aroundJump.centered, 'around 目标行居中').toBe(true);
  expect(aroundJump.hasWindowNeighbor, '整窗含目标前后消息').toBe(true);
  expect(cap.aroundRequests.length, 'fm_api_mock 模式不触网').toBe(beforeAround);

  // 本地无历史：found=false → 明确 toast「消息不在本地历史」，不空转。
  const missing = await page.evaluate(async () => {
    window.__toasts.length = 0;
    const m = await import('/js/messages.js');
    return m.revealMessageAround('777');
  });
  expect(missing).toBe(false);
  const toastTexts = await page.evaluate(() => window.__toasts.map((a) => String(a[0])));
  expect(toastTexts.some((t) => t.includes('消息不在本地历史'))).toBe(true);
  expect(await page.$('.fm-flow [data-message-id="777"]')).toBeNull();
  await page.close();
});

test('P6: 定位到消息三路（DOM → 保留窗未命中 → 只读归档窗口）+ 只读不扰 #chat + 缺失/错误/开发开关', async ({ page }) => {
  const baseTs = 1765000000000;
  const cap = await bootApp(page, {
    history: [
      { type: 'user', text: '第一条用户消息', timestamp: baseTs - 40000 },
      { type: 'ai', text: '第二条助手消息', timestamp: baseTs - 20000 },
      { type: 'user', text: '第三条用户消息', timestamp: baseTs - 10000 },
    ],
    around: (id) => (id === '999'
      ? { found: true, hasMore: true, messages: [{ id: 4 }, { id: 999 }, { id: 1000 }] }
      : { found: false, hasMore: false, messages: [] }),
  });
  cap.control.archiveReply = {
    found: true, hasMore: true, archived: true,
    messages: [
      { mid: 'arch-a', ts: baseTs - 120000, role: 'user', text: '归档前文' },
      { mid: 'arch-tool', ts: baseTs - 60000, role: 'ai', kind: 'tool', toolName: 'Pop', text: 'generated image' },
      { mid: 'arch-mid-1', ts: baseTs, role: 'ai', text: '归档目标消息', media: [{ itemId: 'it-arch-1', kind: 'image', name: 'arch.png' }] },
      { mid: 'arch-b', ts: baseTs + 60000, role: 'user', text: '归档后文' },
    ],
  };

  // ① 当前 DOM：复用 chatSearch.flashRow（加 nf-search-reveal），零 WS 请求。
  const domResult = await page.evaluate(async () => {
    const row = document.querySelector('#chat .row[data-mid]') || document.querySelector('#chat .row');
    const mid = row.getAttribute('data-mid') || '';
    const badge = row.querySelector('[data-ts]');
    const ts = Number(badge && badge.getAttribute('data-ts')) || 0;
    const m = await import('/js/chatArchiveWindow.js');
    const res = await m.locateBotMediaMessage({ mid, ts, msgKey: mid }, { sessionId: 'qa-s' });
    return { res, hasMid: !!mid, flash: row.classList.contains('search-hit-flash') };
  });
  expect(domResult.hasMid, '历史行带 data-mid 身份标').toBe(true);
  expect(domResult.res.ok).toBe(true);
  expect(domResult.res.route).toBe('dom');
  expect(domResult.flash, 'DOM 命中复用 flashRow 高亮').toBe(true);
  expect(cap.archiveRequests.length).toBe(0);

  // 记录 #chat 只读基线（DOM 行数 / 滚动位 / 末行身份）。
  const chatBefore = await page.evaluate(() => {
    const chat = document.getElementById('chat');
    chat.scrollTop = 0;
    return {
      rows: chat.querySelectorAll('.row').length,
      scrollTop: chat.scrollTop,
      scrollHeight: chat.scrollHeight,
      lastMid: (chat.querySelector('.row:last-of-type') || { getAttribute: () => '' }).getAttribute('data-mid') || '',
      htmlLen: chat.innerHTML.length,
    };
  });

  // ② 保留窗未命中（WS locateHistoryAnchor found=false）→ ③ WS getArchivedMessageWindow → 归档叠层。
  const archResult = await page.evaluate(async () => {
    window.__toasts.length = 0;
    const m = await import('/js/chatArchiveWindow.js');
    const res = await m.locateBotMediaMessage({ mid: 'arch-mid-1', ts: 1765000000000, msgKey: 'arch-mid-1' }, { sessionId: 'qa-s' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const ov = document.getElementById('nf-archive-overlay');
    const target = ov && ov.querySelector('.nf-archive-row.nf-archive-target');
    const tool = ov && ov.querySelector('.nf-archive-row.nf-archive-tool');
    const img = ov && ov.querySelector('.nf-archive-media-el');
    return {
      res,
      overlay: !!ov,
      banner: ov ? (ov.querySelector('.nf-archive-head-text') || {}).textContent : '',
      closeText: ov ? (ov.querySelector('.nf-archive-close') || {}).textContent : '',
      rows: ov ? ov.querySelectorAll('.nf-archive-row').length : 0,
      targetMid: target ? target.getAttribute('data-mid') : '',
      targetIsTarget: !!target,
      toolName: tool ? (tool.querySelector('.nf-archive-tool-name') || {}).textContent : '',
      imgSrc: img ? img.getAttribute('src') : '',
      imgTag: img ? img.tagName : '',
      toasts: window.__toasts.map((a) => String(a[0])),
    };
  });
  expect(archResult.res.ok).toBe(true);
  expect(archResult.res.route).toBe('archive');
  expect(archResult.overlay).toBe(true);
  expect(archResult.banner).toBe('历史归档 · 只读片段 · 返回当前对话');
  expect(archResult.closeText).toBe('返回当前对话');
  expect(archResult.rows).toBe(4);
  expect(archResult.targetMid).toBe('arch-mid-1');
  expect(archResult.targetIsTarget).toBe(true);
  expect(archResult.toolName).toBe('Pop');
  expect(archResult.imgTag).toBe('IMG');
  expect(archResult.imgSrc).toContain('/api/media/it-arch-1');
  expect(archResult.toasts.some((t) => t.includes('正在读取归档'))).toBe(true);
  // WS 契约读数：请求帧字段齐全。
  expect(cap.archiveRequests.length).toBe(1);
  expect(cap.archiveRequests[0].type).toBe('getArchivedMessageWindow');
  expect(cap.archiveRequests[0].sessionId).toBe('qa-s');
  expect(cap.archiveRequests[0].mid).toBe('arch-mid-1');
  expect(cap.archiveRequests[0].before).toBe(25);
  expect(cap.archiveRequests[0].after).toBe(25);
  expect(typeof cap.archiveRequests[0].requestId).toBe('string');

  // 归档窗口只读：不碰 #chat 的 DOM / 滚动 / 分页状态。
  const chatOpen = await page.evaluate(() => {
    const chat = document.getElementById('chat');
    return {
      rows: chat.querySelectorAll('.row').length,
      scrollTop: chat.scrollTop,
      scrollHeight: chat.scrollHeight,
      lastMid: (chat.querySelector('.row:last-of-type') || { getAttribute: () => '' }).getAttribute('data-mid') || '',
      htmlLen: chat.innerHTML.length,
    };
  });
  expect(chatOpen).toEqual(chatBefore);

  // 点击「返回当前对话」关闭 → 叠层卸载，#chat 仍原样。
  await page.locator('#nf-archive-overlay .nf-archive-close').click();
  await page.waitForTimeout(150);
  expect(await page.$('#nf-archive-overlay')).toBeNull();
  const chatAfterClose = await page.evaluate(() => {
    const chat = document.getElementById('chat');
    return {
      rows: chat.querySelectorAll('.row').length,
      scrollTop: chat.scrollTop,
      scrollHeight: chat.scrollHeight,
      lastMid: (chat.querySelector('.row:last-of-type') || { getAttribute: () => '' }).getAttribute('data-mid') || '',
      htmlLen: chat.innerHTML.length,
    };
  });
  expect(chatAfterClose).toEqual(chatBefore);

  // Esc 关闭。
  const escResult = await page.evaluate(async () => {
    const m = await import('/js/chatArchiveWindow.js');
    return m.locateBotMediaMessage({ mid: 'arch-mid-1', ts: 1765000000000 }, { sessionId: 'qa-s' });
  });
  expect(escResult.ok).toBe(true);
  expect(await page.$('#nf-archive-overlay')).not.toBeNull();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  expect(await page.$('#nf-archive-overlay')).toBeNull();

  // 归档缺失 → 明确提示（不弹空叠层）。
  cap.control.archiveReply = { found: false, messages: [], hasMore: false };
  const missingRes = await page.evaluate(async () => {
    window.__toasts.length = 0;
    const m = await import('/js/chatArchiveWindow.js');
    const res = await m.locateBotMediaMessage({ mid: 'ghost-mid', ts: 1765000999999 }, { sessionId: 'qa-s' });
    return { res, overlay: !!document.getElementById('nf-archive-overlay'), toasts: window.__toasts.map((a) => String(a[0])) };
  });
  expect(missingRes.res.ok).toBe(false);
  expect(missingRes.res.reason).toBe('missing');
  expect(missingRes.overlay).toBe(false);
  expect(missingRes.toasts.some((t) => t.includes('归档中未找到这条消息'))).toBe(true);

  // 归档读取失败（error 帧）→ 明确提示。
  cap.control.archiveReply = { error: 'archive scan failed' };
  const errRes = await page.evaluate(async () => {
    window.__toasts.length = 0;
    const m = await import('/js/chatArchiveWindow.js');
    const res = await m.locateBotMediaMessage({ mid: 'ghost-mid', ts: 1765000999999 }, { sessionId: 'qa-s' });
    return { res, overlay: !!document.getElementById('nf-archive-overlay'), toasts: window.__toasts.map((a) => String(a[0])) };
  });
  expect(errRes.res.ok).toBe(false);
  expect(errRes.res.reason).toBe('error');
  expect(errRes.overlay).toBe(false);
  expect(errRes.toasts.some((t) => t.includes('读取归档消息窗口失败'))).toBe(true);

  // 显式开发开关 nf_media_mock=1：只读归档窗口走本地假数据（不发 WS、不触网）。
  const wsBefore = cap.archiveRequests.length;
  const mediaBefore = cap.mediaRequests.length;
  const mockRes = await page.evaluate(async () => {
    localStorage.setItem('nf_media_mock', '1');
    window.__toasts.length = 0;
    const m = await import('/js/chatArchiveWindow.js');
    const res = await m.locateBotMediaMessage({ mid: 'mock-target', ts: 1765001234567 }, { sessionId: 'qa-s' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const ov = document.getElementById('nf-archive-overlay');
    const target = ov && ov.querySelector('.nf-archive-row.nf-archive-target');
    const img = ov && ov.querySelector('.nf-archive-media-el');
    const mc = await import('/js/mediaCursor.js');
    const cursor = mc.createMediaCursor({ scope: 'bot', id: 'qa-s' });
    await cursor.ready;
    const out = {
      res,
      overlay: !!ov,
      rows: ov ? ov.querySelectorAll('.nf-archive-row').length : 0,
      targetMid: target ? target.getAttribute('data-mid') : '',
      imgSrc: img ? img.getAttribute('src') : '',
      cursor: { len: cursor.items.length, hasMore: cursor.hasMore, status: cursor.status },
    };
    localStorage.removeItem('nf_media_mock');
    return out;
  });
  expect(mockRes.res.ok).toBe(true);
  expect(mockRes.res.route).toBe('archive');
  expect(mockRes.overlay).toBe(true);
  expect(mockRes.rows).toBe(7);
  expect(mockRes.targetMid).toBe('mock-target');
  expect(mockRes.imgSrc.startsWith('data:image/svg+xml')).toBe(true);
  expect(mockRes.cursor.len).toBe(100);
  expect(mockRes.cursor.hasMore).toBe(true);
  expect(mockRes.cursor.status).toBe('ready');
  expect(cap.archiveRequests.length, '开发开关下不发 getArchivedMessageWindow').toBe(wsBefore);
  expect(cap.mediaRequests.length, '开发开关下不走 /api/media HTTP').toBe(mediaBefore);

  // P5 around 接口契约（非 mock 模块模式 = 真接口腿）：URL 带 around/before/after，
  // 响应 {messages, hasMore, found} 原样返回（本页未设 fm_api_mock，MOCK=false）。
  const aroundHttp = await page.evaluate(async () => {
    const api = await import('/js/friendsApi.js');
    const res = await api.getMessagesAround('c-shot', { around: '999', before: 25, after: 25 });
    return { found: res.found, hasMore: res.hasMore, count: (res.messages || []).length, mock: api.FM_API_MOCK };
  });
  expect(aroundHttp.mock).toBe(false);
  expect(aroundHttp.found).toBe(true);
  expect(aroundHttp.hasMore).toBe(true);
  expect(aroundHttp.count).toBe(3);
  expect(cap.aroundRequests.some((u) => u.includes('/api/conversations/c-shot/messages')
    && u.includes('around=999') && u.includes('before=25') && u.includes('after=25'))).toBe(true);
  await page.close();
});
