// lightbox-quote-cursor-leg.spec.mjs — 台账 #5835 复现 + 回归钉（2026-12-22）：
// 聊天媒体画廊（routeMediaClick → openImageGallery + mediaCursor）里，上滑加载的
// 更早媒体（API-only 游标项）没有行级 onQuote，而主聊天的「按消息引用」腿
// （opts.onQuoteMessage → galQuoteMessageHandler）从未接线（只有好友窗
// messages.js openFmMediaGallery 接了）⇒ quoteLegOf 返回 null ⇒ 引用钮置灰
// disabled —— disabled 按钮不派发 click ⇒「点引用没反应」。
//
// 钉两条路：
//   · 游标项（不在 DOM 的更早图片）→ 引用钮可用 → 点击引用**那条消息**（修复面）；
//   · 点击打开的当前项（DOM 行级腿）→ 引用钮可用 → 点击引用本条（回归保护）。
//
// Run: node node_modules/playwright/cli.js test tests/lightbox-quote-cursor-leg.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, normalize, extname, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const JPEG_BYTES = readFileSync(join(ROOT, 'tests', 'fixtures', 'att-corner-canvas-unify', 'cover.jpeg'));
const JPEG_B64 = JPEG_BYTES.toString('base64');
const JPEG_URI = `data:image/jpeg;base64,${JPEG_B64}`;

test.use({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', reducedMotion: 'reduce', locale: 'zh-CN' });
test.setTimeout(90000);

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

const svgBody = (label) => `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220" viewBox="0 0 320 220">`
  + `<rect width="320" height="220" fill="hsl(210,55%,46%)"/>`
  + `<text x="16" y="42" fill="#fff" font-family="sans-serif" font-size="18">${label}</text></svg>`;

// 引用载体（image-quote-and-dismiss 同判据）：纯图片引用的唯一可见载体 = 附件条
// 图标块（att-ref / att-quote-atts 子节点）。
const MAIN_QUOTE_CARRIER = '#attachment-preview .att-ref, #attachment-preview .att-quote-atts > *';

const DOM_TS = Date.now();
// 更早消息（不在 DOM）：mid 形状的 msgKey（isMid 可解析），身份与 DOM 行不同构。
const OLD_MSG_KEY = '1700000000001:user:0123456789abcdef';
const OLD_TS = DOM_TS - 60000;

async function bootApp(page) {
  const mediaRequests = [];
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
      mediaRequests.push(url.search);
      // 首页 = 一条「更早消息」的 API-only 图片（不在 DOM：名字/ts/msgKey 全不同构，
      // matchDom 四腿都接不住 ⇒ 原样入列、无行级 onQuote —— 台账 #5835 的死钮现场）。
      const reply = {
        items: [{
          itemId: 'it-old-1', ts: OLD_TS, media_kind: 'image', kind: 'image',
          name: 'old-shot.png', origin: 'user', available: true,
          msgKey: OLD_MSG_KEY, msg_key: OLD_MSG_KEY, ord: 0,
        }],
        hasMore: false, nextCursor: '', status: 'ok',
      };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(reply) });
    }
    if (p.startsWith('/api/media/')) {
      return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svgBody(p) });
    }
    if (p === '/api/nf-file' || p.startsWith('/api/nf-file?')) {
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
    const send = (o) => ws.send(JSON.stringify(o));
    send({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done' });
    send({ type: 'sessionList', sessions: [{ id: 'qa-s', name: 'root', agentName: 'Nebula' }], folders: [], activeId: 'qa-s' });
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') send({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done' });
      else if (m.type === 'getSessions' || m.type === 'listSessions') send({ type: 'sessionList', sessions: [{ id: 'qa-s', name: 'root', agentName: 'Nebula' }], folders: [], activeId: 'qa-s' });
      else if (m.type === 'getHistory') {
        send({ type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId, messages: [{ type: 'ai', text: '\n种子行。\n', timestamp: DOM_TS }], hasMore: false, offset: 0, total: 1 });
      }
    });
  });

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'qa-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });

  await page.goto('http://localhost:1/');
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    window.__toasts = [];
    const orig = window.__showToast;
    window.__showToast = (...a) => { window.__toasts.push(a); return orig && orig.apply(window, a); };
  });

  // 注入一条用户媒体行（buildPopArtifactRow = 真模块图：行自带引用描述/媒体脸）。
  await page.evaluate(async (src) => {
    const { buildPopArtifactRow } = await import('/js/popArtifacts.js');
    const chat = document.getElementById('messages') || document.getElementById('chat');
    const row = buildPopArtifactRow({
      items: [{ kind: 'image', name: 'today-shot.png', path: '/tmp/nf-lbquote-probe.png', src }],
    }, { ts: Date.now() });
    chat.append(row);
  }, JPEG_URI);
  await page.waitForSelector('#chat .row.pop-artifact .pop-media-flat', { timeout: 8000 });
  return { mediaRequests };
}

test('台账#5835: 游标项（上滑加载的更早媒体）点引用 → 引用那条消息落输入框', async ({ page }) => {
  const { mediaRequests } = await bootApp(page);

  await page.locator('#chat .row.pop-artifact .pop-media-flat').first().click();
  await page.waitForSelector('.nf-lightbox.on', { timeout: 8000 });
  // 游标首页到账并合并（total 变 2 = API-only 项已入列）。
  await expect.poll(() => mediaRequests.length, { timeout: 8000 }).toBeGreaterThanOrEqual(1);
  await expect(page.locator('.nf-lightbox.on')).toHaveAttribute('data-nf-lb-gal-total', '2', { timeout: 8000 });

  // 左滑到更早的 API-only 项。
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(300);

  const quoteBtn = page.locator('.nf-lightbox.on .nf-lightbox-quote');
  // 🔴 修复判据：游标项的引用腿已接 → 引用钮**可用**（改前 disabled = 点了没反应）。
  await expect(quoteBtn).toBeEnabled();
  await quoteBtn.click();
  await expect(page.locator('.nf-lightbox.on')).toHaveCount(0);
  await expect(page.locator(MAIN_QUOTE_CARRIER)).toHaveCount(1);
  // 引的是「那条更早消息」的图（old-shot.png），不是打开画廊时的那张。
  const quotedText = await page.evaluate(() => {
    const c = document.querySelector('#attachment-preview .att-ref, #attachment-preview .att-quote-atts > *');
    return c ? [c.getAttribute('aria-label') || '', c.getAttribute('title') || '', c.innerText || ''].join(' ') : '';
  });
  expect(quotedText).toContain('old-shot.png');
  // 引用身份 = 那条消息的 mid（isMid 可解析），不是空锚。
  const refMid = await page.evaluate(async () => {
    const state = (await import('/js/state.js')).default;
    const view = state.getActiveView();
    const ref = (view?.pendingAttachments || []).find((a) => a?.type === 'ref' && a?.refType === 'chat-message');
    return ref && ref.source ? String(ref.source.messageId || '') : '';
  });
  expect(refMid).toBe(OLD_MSG_KEY);
});

test('台账#5835 回归钉: 点击打开的当前项（DOM 行级腿）引用照旧', async ({ page }) => {
  await bootApp(page);

  await page.locator('#chat .row.pop-artifact .pop-media-flat').first().click();
  await page.waitForSelector('.nf-lightbox.on .nf-lightbox-quote', { state: 'visible', timeout: 8000 });
  const quoteBtn = page.locator('.nf-lightbox.on .nf-lightbox-quote');
  await expect(quoteBtn).toBeEnabled();
  await quoteBtn.click();
  await expect(page.locator('.nf-lightbox.on')).toHaveCount(0);
  await expect(page.locator(MAIN_QUOTE_CARRIER)).toHaveCount(1);
  const quotedText = await page.evaluate(() => {
    const c = document.querySelector('#attachment-preview .att-ref, #attachment-preview .att-quote-atts > *');
    return c ? [c.getAttribute('aria-label') || '', c.getAttribute('title') || '', c.innerText || ''].join(' ') : '';
  });
  expect(quotedText).toContain('today-shot.png');
});
