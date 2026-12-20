#!/usr/bin/env node
// tests/capture-mobile-touch-tap.mjs — 会话行触屏「轻点 / 真横滑」判据实拍
// （mobile-touch-tap-and-sw-upgrade 批：before/after 同一场景、同一视口、同一夹具，
// 只换被服务的代码树 —— `--root` 指向哪棵树就拍哪棵树的真实行为）。
//
// 用法：
//   node tests/capture-mobile-touch-tap.mjs --root <code-tree> --out <dir> --label before|after
// 场景：手机 390×844 @2x、hasTouch、`body.mobile-layer`，消息列表上对 Alice 行做
//       **8px 横向漂移的真 CDP 触摸轻点**（改前 6px 死区判成横滑并吞掉这次点击）；
//       随后单独一张：真横滑（dx=-120）展开操作面（两侧都该有，证明功能未缩水）。

import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(argOf('--root', REPO));
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const OUT = resolve(argOf('--out', join(REPO, '.stand', 'tmp', 'capture-mobile-touch-tap')));
const LABEL = argOf('--label', 'after');
mkdirSync(OUT, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon',
};

const friends = Array.from({ length: 6 }, (_, i) => ({
  userId: `u-friend-${i}`, neblinkId: `friend-${i}`, name: i === 0 ? 'Alice' : `联系人 ${i}`,
  avatarUrl: '', since: Date.now() - 86400e3 - i * 1000,
}));
const conversations = friends.map((f, i) => ({
  conversationId: `c-friend-${i}`, friend: f,
  lastMessage: { id: 100 + i, senderId: f.userId, kind: 'text', body: `消息预览 ${i}`, createdAt: Date.now() - (i + 1) * 60e3 },
  unreadCount: 0, pendingAskCount: 0,
}));
const messages = Object.fromEntries(conversations.map((c) => [c.conversationId, [c.lastMessage]]));

async function boot(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript((mock) => {
    localStorage.setItem('nebflow_token', 'test');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    localStorage.setItem('nebflow_theme', 'light');
    localStorage.setItem('nebflow_mock_social', JSON.stringify(mock));
  }, { friends, incoming: [], outgoing: [], conversations, messages });

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p === '/api/neblink/status') {
      return route.fulfill({ json: { loggedIn: true, device: { id: 'dev-1', displayName: 'Kai' }, peers: [] } });
    }
    if (p === '/api/bots') return route.fulfill({ json: { bots: [] } });
    if (p === '/api/onboarding/v2') return route.fulfill({ json: { state: 'done', configured: true, profileSaved: true } });
    if (p === '/api/friends') return route.fulfill({ json: { friends, incoming: [], outgoing: [] } });
    if (p === '/api/conversations') return route.fulfill({ json: conversations });
    const m = /^\/api\/conversations\/([^/]+)\/messages$/.exec(p);
    if (m) return route.fulfill({ json: messages[m[1]] || [] });
    if (p.startsWith('/api/') || p.startsWith('/agents/')) return route.fulfill({ json: {} });
    const file = normalize(join(WEB, p === '/' ? '/index.html' : p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'getConfig') {
        ws.send(JSON.stringify({ type: 'configData', config: '{"features":{"friends":true}}', configured: true }));
      } else if (msg.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: msg.sessionId, messages: [{ type: 'ai', text: `当前会话：${msg.sessionId}`, timestamp: 1700000000001 }], total: 1, offset: 0, hasMore: false }));
      } else if (msg.type === 'listEventTasks') {
        ws.send(JSON.stringify({ type: 'eventTaskList', tasks: [], legacyTasks: [], botId: msg.botId || null, sessionId: msg.sessionId || null }));
      }
    });
  });

  await page.goto('http://localhost/');
  await page.waitForSelector('body.mobile-layer', { timeout: 15000 });
  await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
  await page.waitForSelector('.mobile-page[data-page="messages"] .fm-conv-row', { timeout: 10000 });
}

async function touchSwipe(cdp, { x0, y0, x1, y1, steps = 3, delay = 20 }) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: Math.round(x0), y: Math.round(y0), id: 1 }] });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: Math.round(x0 + (x1 - x0) * t), y: Math.round(y0 + (y1 - y0) * t), id: 1 }],
    });
    await new Promise((r) => setTimeout(r, delay));
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** 画面徽标：让截图自带读数（哪棵树、哪条判据、结论）。 */
async function badge(page, text) {
  await page.evaluate((t) => {
    const el = document.createElement('div');
    el.textContent = t;
    el.setAttribute('style', [
      'position:fixed', 'left:8px', 'bottom:8px', 'z-index:99999', 'max-width:374px',
      'padding:8px 10px', 'border-radius:10px', 'font:600 11px/1.45 system-ui,sans-serif',
      'background:rgba(20,20,24,.86)', 'color:#fff', 'white-space:pre-wrap',
    ].join(';'));
    document.body.appendChild(el);
  }, text);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ hasTouch: true, isMobile: true, deviceScaleFactor: 2, viewport: { width: 390, height: 844 } });
const errs = [];

// ① 轻点（8px 横向漂移）
{
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  await boot(page);
  const cdp = await ctx.newCDPSession(page);
  const box = await page.locator('.mobile-page[data-page="messages"] .fm-conv-row', { hasText: 'Alice' }).first().boundingBox();
  await touchSwipe(cdp, { x0: box.x + box.width - 60, y0: box.y + box.height / 2, x1: box.x + box.width - 68, y1: box.y + box.height / 2 + 1, steps: 3 });
  await page.waitForTimeout(700);
  const entered = await page.evaluate(() => !!document.querySelector('.mobile-page.live[data-page="conversation"]'));
  await badge(page, `[${LABEL}] 8px 横向漂移的触屏轻点\n结果：${entered ? '进入会话（点击未被吞）' : '仍停留消息列表（点击被吞）'}\n树：${ROOT}`);
  await page.screenshot({ path: join(OUT, `${LABEL}-tap.png`) });
  console.log(`${LABEL} tap: entered=${entered}`);
  await page.close();
}

// ② 真横滑（dx=-120）展开操作面
{
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  await boot(page);
  const cdp = await ctx.newCDPSession(page);
  const box = await page.locator('.mobile-page[data-page="messages"] .fm-conv-row', { hasText: 'Alice' }).first().boundingBox();
  await touchSwipe(cdp, { x0: box.x + box.width - 30, y0: box.y + box.height / 2, x1: box.x + box.width - 150, y1: box.y + box.height / 2 + 4, steps: 10, delay: 12 });
  await page.waitForTimeout(500);
  const opened = await page.evaluate(() => !!document.querySelector('.conv-swipe-item.is-open'));
  await badge(page, `[${LABEL}] 真横滑 dx=-120\n结果：${opened ? '操作面已展开（收尾点击被抑制）' : '未展开'}\n树：${ROOT}`);
  await page.screenshot({ path: join(OUT, `${LABEL}-swipe.png`) });
  console.log(`${LABEL} swipe: opened=${opened}`);
  await page.close();
}

await browser.close();
if (errs.length) console.log('pageerrors:', errs.slice(0, 3));
console.log(`captured -> ${OUT}`);
