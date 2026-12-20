// canvas-mobile-button-haptics.spec.mjs — #5429 Canvas 按钮触感反馈（真浏览器，390×844 / 320×568）
//
// 作者报障 2026-12-19 01:46：「canvas 的按钮怎么没有触感反馈了」。
// 修复前全仓只有小点/堆叠手势处理器调用 hapticTap（navigator.vibrate），Canvas 页
// 按钮点击腿零调用。本档用 addInitScript 桩住 navigator.vibrate 记调用次数：
//   H1  点底 dock 看板键 → vibrate 1 次（8ms）
//   H2  Canvas 页按钮（收藏 / 文档笔记开合 / 文件内搜索 / 堆叠开合 / 项目过滤 /
//       「问这份文件」）逐颗点击 → 各 +1 次（8ms）
//   H3  文档 Ask 仍进入绑定临时会话（带 boundTarget 的 POST + 头部 chip）——防止
//       触感代理捕获阶段干扰点击动作
//   N1  负控：点击非 Canvas 按钮（消息 dock 键 / 消息页 bot-fab-btn--bubble 族）→
//       0 次 vibrate（选择器不外溢到别的面；消息页 FAB 同为 .canvas-button 但被
//       :not(.bot-fab-btn) 排除）
//
// 静态文件直服 + routeWebSocket 桩（同 bound-doc-ask-diff-edit.spec.mjs），自足无实例。

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');
const DOC_PATH = 'D:/docs/guide.md';
const DOC_NAME = 'guide.md';
const DOC_BASE = '# Guide\nhello world\n\n- alpha\n- beta\n';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

async function boot(page) {
  const backend = { sessions: [{ id: 's-root', name: 'Main', agentName: 'Nebula', createdAt: 1, updatedAt: Date.now(), hasUnread: false }], posts: [], ws: null };
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
    window.__vibCalls = [];
    try {
      navigator.vibrate = function (p) { window.__vibCalls.push(Number(p) || 0); return true; };
    } catch { /* 不可写环境 */ }
  });
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = decodeURIComponent(url.pathname);
    if (p === '/api/sessions' && req.method() === 'POST') {
      let data = {};
      try { data = JSON.parse(req.postData() || '{}'); } catch { data = {}; }
      backend.posts.push(data);
      const now = Date.now();
      const meta = { id: 'bound-1', name: data.name || 'New Session', sessionKind: data.sessionKind, boundTarget: data.boundTarget, createdAt: now, updatedAt: now, hasUnread: false };
      backend.sessions.push(meta);
      return route.fulfill({ json: meta });
    }
    if (p === '/api/neblink/status') return route.fulfill({ json: { loggedIn: true, peers: [] } });
    if (p === '/api/bots') return route.fulfill({ json: { bots: [] } });
    if (p.startsWith('/api/') || p.startsWith('/agents/') || p.startsWith('/ws')) return route.fulfill({ json: {} });
    const reqPath = p === '/' ? '/index.html' : p;
    const file = normalize(join(web, reqPath));
    if (!file.startsWith(web)) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    backend.ws = ws;
    const send = (o) => ws.send(JSON.stringify(o));
    const config = () => send({ type: 'configData', config: JSON.stringify({ features: { bot: true } }), configured: true, onboarding: 'done', models: [], defaults: {} });
    const sl = () => send({ type: 'sessionList', sessions: backend.sessions, folders: [], activeId: 's-root' });
    config(); sl();
    ws.onMessage((raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') send({ type: 'pong' });
      else if (m.type === 'getConfig') config();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sl();
      else if (m.type === 'pop.readFile' || m.type === 'readFile') {
        send({ type: 'fileContent', requestId: m.requestId, path: m.path, absPath: m.path, content: DOC_BASE, itemType: 'markdown', fileName: DOC_NAME, size: DOC_BASE.length });
      } else if (m.type === 'getHistory') {
        send({ type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId, messages: [], hasMore: false, offset: 0, total: 0 });
      }
    });
  });
  await page.goto('http://localhost:1/');
  await page.waitForFunction(async () => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === 's-root' && s.ws && s.ws.readyState === 1;
  }, null, { timeout: 20000 });
  await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 20000 });
  await page.waitForTimeout(300);
  return backend;
}

const vibCount = (page) => page.evaluate(() => (window.__vibCalls || []).length);
const lastVib = (page) => page.evaluate(() => (window.__vibCalls || []).slice(-1)[0] ?? null);

for (const vp of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
  test.describe(`canvas mobile button haptics ${vp.width}×${vp.height}`, () => {
    test.use({ viewport: vp, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce', locale: 'zh-CN' });

    test('Canvas buttons vibrate once per tap; non-Canvas buttons stay silent (negative control)', async ({ page }) => {
      const backend = await boot(page);

      // N1 负控：消息 dock 键 + 消息页 bot FAB（同为 .canvas-button 族但属消息面）→ 0 次
      let before = await vibCount(page);
      await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
      await page.waitForTimeout(250);
      expect(await vibCount(page)).toBe(before);
      const bubble = page.locator('.bot-fab-btn--bubble').first();
      if (await bubble.isVisible().catch(() => false)) {
        await bubble.click();
        await page.waitForTimeout(300);
        expect(await vibCount(page)).toBe(before);
      }

      // H1 看板 dock 键
      before = await vibCount(page);
      await page.locator('#mobile-dock .dock-key[data-dock="canvas"]').click();
      await page.waitForTimeout(450);
      expect(await vibCount(page)).toBe(before + 1);
      expect(await lastVib(page)).toBe(8);

      // 打开文档（注意：上一步若点了消息页 bubble 会留下 pending 假壳，这里用新文档路径
      // 同时验证 #5429 修复面：文档 Ask 必须建 boundTarget 会话而不是复用旧壳）
      await page.evaluate((item) => {
        window.dispatchEvent(new CustomEvent('workspace-open-item', { detail: item }));
      }, { id: `file:${DOC_PATH}`, title: DOC_NAME, itemType: 'markdown', content: DOC_BASE, absPath: DOC_PATH, path: DOC_PATH, pinned: false });
      await expect(page.locator('.canvas-tab-pane.active .canvas-md-viewer')).toBeVisible({ timeout: 12000 });
      await page.waitForTimeout(500);

      // H2 Canvas 页按钮逐颗点：收藏 / 文档笔记（开+关）/ 文件内搜索 / 堆叠（开+关）/ 过滤
      const buttons = [
        ['star', '.mf-cv-star'],
        ['notes-open', '#canvas-notes-fab'],
        ['notes-close', '#canvas-notes-fab'],
        ['find', '.canvas-find-toggle'],
        ['stack-open', '.mf-cv-stack'],
        ['stack-close', '.mf-stack-x'],
        ['filter', '.mf-cv-filter'],
      ];
      for (const [name, sel] of buttons) {
        const c0 = await vibCount(page);
        await page.locator(sel).first().click({ force: true });
        await page.waitForTimeout(350);
        expect(await vibCount(page), `${name} must trigger one haptic`).toBe(c0 + 1);
        expect(await lastVib(page), `${name} haptic duration`).toBe(8);
      }

      // H3 「问这份文件（文档临时会话）」按钮：触感 +1 且真实进入绑定会话
      before = await vibCount(page);
      await page.locator('.ask-fab[data-ask-icon="chat"]').first().click({ force: true });
      await expect.poll(() => backend.posts.length, { timeout: 8000 }).toBeGreaterThanOrEqual(1);
      await expect.poll(() => page.evaluate(async () => (await import('/js/state.js')).default.activeSessionId), { timeout: 8000 }).toBe('bound-1');
      await expect.poll(() => page.evaluate(() => window.__nfMobileNav?.top), { timeout: 8000 }).toBe('chat');
      await expect(page.locator('.bound-doc-chip')).toBeVisible();
      expect(await vibCount(page)).toBe(before + 1);
      expect(await lastVib(page)).toBe(8);
      const lastPost = backend.posts[backend.posts.length - 1];
      expect(lastPost.boundTarget && lastPost.boundTarget.type).toBe('doc');
    });
  });
}
