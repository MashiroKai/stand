// pop-url-card.spec.mjs — Pop URL card batch（2026-12-16 作者报障）验收 spec。
//
// 作者原话（2026-12-16 网页控制台）：
//   「因为我们之前的设计肯定不能直接在 canvas 打开，正常做法应该是像 pump 文件
//    那样，出现一个卡片让我去点，点击之后才会在 canvas 打开。但你之前显示已经在
//    canvas 打开了，我这边在手机端却看不到，这算是一个缺陷，可能也要修复。」
//
// 钉死的行为（真前端模块 + 真 WS mock，零 stub）：
//   U1 桌面：Pop URL 载荷（kind=url）渲染成聊天里的 URL 卡（`.file-card.url-card`）
//      —— 渲染本身不建 Canvas 标签、不开面板（禁自动打开）；
//   U2 桌面：点卡 / 点「在 Canvas 打开」键 ⇒ Canvas 面板打开 + URL 标签激活 +
//      iframe 指向目标 URL；
//   U3 桌面：图片卡 / 文件卡照旧（卡可见 → 点击 ⇒ 乐观建签 + Canvas 面板打开）——
//     #5008 乐观打开不回归；且渲染三件都不自动开 Canvas；
//   M1 手机 390×844：URL 卡可见（几何盒在视口内且可点）→ 点 ⇒ mobile canvas 页
//     自动 live + URL 标签激活（不再「手机端看不到」）；
//   M2 手机 390×844：图片卡、文件卡都可见 → 文件卡点开进 canvas 页（媒体卡点击
//     走既有 P16 系统直开，不回归）；URL 卡同 M1。
//
// 运行：node node_modules/@playwright/test/cli.js test tests/pop-url-card.spec.mjs --workers=1
// 可选：EV_SHOTS=<dir> ⇒ 逐态实拍 PNG 落到该目录（证据采集复用同一份 spec）。

import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'resources', 'web');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};
const SID = 'pop-url-card-session';
const IMG_PATH = 'docs/pic.png';
const FILE_PATH = 'docs/report.pdf';
const TARGET_URL = 'https://example.com/staging';

const EV_SHOTS = process.env.EV_SHOTS || '';
function shotPath(name) {
  if (!EV_SHOTS) return '';
  mkdirSync(EV_SHOTS, { recursive: true });
  return join(EV_SHOTS, name);
}
/** Capture a screenshot only when EV_SHOTS is set（evidence 采集模式）。 */
async function maybeShot(page, name) {
  const p = shotPath(name);
  if (!p) return;
  await page.screenshot({ path: p });
}

async function bootApp(page) {
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
    localStorage.setItem('neblink_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
  });
  await page.context().route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://example.com') {
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>staging</title><h1>staging</h1>' });
    }
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
      }
      if (p === '/api/nf-ticket') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tickets: { [IMG_PATH]: { t: 'e2e-ticket', exp: Date.now() + 1800000, size: 3 } }, rejected: [] }) });
      }
      if (p === '/api/nf-file') {
        // Deterministic visually-readable image bytes for the Pop image card.
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a9d9a"/><stop offset="1" stop-color="#5568d6"/></linearGradient></defs><rect width="640" height="480" fill="url(#g)"/><text x="320" y="250" font-family="sans-serif" font-size="44" fill="#fff" text-anchor="middle">POP IMAGE</text></svg>';
        return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB))) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{}', configured: true, onboarding: 'done',
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }],
      folders: [], activeId: SID,
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return; }
      if (parsed.type === 'getConfig') sendConfig();
      else if (parsed.type === 'getSessions' || parsed.type === 'listSessions') sendSessions();
      else if (parsed.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: parsed.sessionId, messages: [], hasMore: false, offset: 0 }));
      } else if (parsed.type === 'pop.readFile') {
        const isImg = String(parsed.path || '').includes('pic.png');
        ws.send(JSON.stringify({
          type: 'fileContent',
          path: parsed.path,
          absPath: '/tmp/' + parsed.path,
          fileName: String(parsed.path || '').split('/').pop(),
          itemType: isImg ? 'image' : 'markdown',
          content: isImg ? '' : '# Report body\n\nfile card open\n',
          size: 3,
        }));
      } else if (parsed.type === 'tabsData') {
        ws.send(JSON.stringify({ type: 'tabsDataAck', ok: true }));
      }
    });
  });
  await page.goto('http://localhost:1/');
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 15000 });
}

/** Real production renderer: buildPopArtifactRow → appended to #chat (the same
 *  builder live renderTool and both replay legs use). Returns after 2 rAFs. */
async function renderRow(page, payload) {
  return page.evaluate(async (p) => {
    const { buildPopArtifactRow } = await import('/js/popArtifacts.js');
    const row = buildPopArtifactRow(p, { ts: Date.now() });
    row.dataset.testid = 'pop-artifact-row';
    document.getElementById('chat')?.appendChild(row);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return !!row;
  }, payload);
}

const payloadOf = (items) => ({
  fileRefs: { inlined: 0, referenced: 0, failed: 0, omitted: 0 },
  warnings: [], notes: [], items,
});
const urlPayload = (url = TARGET_URL) => payloadOf([
  { kind: 'url', name: 'Staging', itemType: 'url', url },
]);
const imagePayload = () => payloadOf([
  { kind: 'image', name: 'pic.png', path: IMG_PATH },
]);
const filePayload = () => payloadOf([
  { kind: 'file', name: 'report.pdf', path: FILE_PATH, ext: 'pdf' },
]);

/** Visible-card geometry probe: box is non-empty and inside the viewport. */
async function cardBox(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: r.x, y: r.y, w: r.width, h: r.height,
      visible: cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0 && r.width > 0 && r.height > 0,
      inViewport: r.x >= 0 && r.y >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
    };
  }, sel);
}

const activeTabId = (page) => page.evaluate(() => document.querySelector('.canvas-tab.active')?.dataset?.tabId || null);

/** Open the mobile chat page（#main 会话聊天视图，navController 导出的正式入口）—
 *  mobile dock 首页默认是消息列表，#chat 只在 'chat' 页栈顶时可见。 */
async function openMobileChat(page) {
  await page.evaluate(async () => {
    const m = await import('/js/mobile/navController.js');
    m.focusMobileChatDock();
  });
  await page.waitForFunction(() => window.__nfMobileNav?.top === 'chat', null, { timeout: 5000 });
  await page.waitForTimeout(300);
}

test.describe('desktop: Pop delivery cards are click-to-open, never auto-open', () => {
  test.use({ viewport: { width: 1440, height: 960 }, colorScheme: 'dark' });

  test('U1+U2 URL card: render opens nothing; click opens the Canvas URL tab', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
    await bootApp(page);
    await page.evaluate(async () => {
      const { closeCanvas } = await import('/js/canvas.js');
      closeCanvas();
    });

    const tabsBefore = await page.locator('.canvas-tab').count();
    expect(await renderRow(page, urlPayload())).toBe(true);
    await page.waitForTimeout(250);
    // U1: rendering a URL payload must NOT create a tab or open the panel.
    expect(await page.locator(`.canvas-tab[data-tab-id="url:${TARGET_URL}"]`).count(), 'URL card render must not open a tab').toBe(0);
    expect(await page.locator('.canvas-tab').count(), 'URL card render adds no tab').toBe(tabsBefore);
    expect(await page.evaluate(() => document.body.classList.contains('canvas-open')), 'URL card render must not open the canvas panel').toBe(false);

    // Card face visible on desktop.
    const box = await cardBox(page, '.row.pop-artifact .url-card');
    expect(box && box.visible && box.inViewport, `URL card must be visible: ${JSON.stringify(box)}`).toBe(true);
    expect(await page.locator('.url-card .fc-name').textContent()).toBe('Staging');
    expect(await page.locator('.url-card .fc-sub').textContent()).toContain('example.com/staging');
    await maybeShot(page, 'desktop-url-before.png');

    // U2: click the card ⇒ canvas panel opens, URL tab active, iframe points at the URL.
    await page.locator('.row.pop-artifact .url-card').click();
    await page.waitForFunction(() => document.body.classList.contains('canvas-open'), null, { timeout: 5000 });
    await expect(page.locator(`.canvas-tab[data-tab-id="url:${TARGET_URL}"]`)).toHaveClass(/active/, { timeout: 5000 });
    // The URL pane renders the embedded browser body (stream host / fallback);
    // its address comes from the tab item url (mock backend has no browser).
    expect(await page.locator(`.canvas-tab-pane[data-tab-id="url:${TARGET_URL}"] .canvas-url-body`).count()).toBe(1);
    const openHref = await page.locator(`.canvas-tab-pane[data-tab-id="url:${TARGET_URL}"] .canvas-url-open-btn`).getAttribute('href');
    expect(openHref).toBe(TARGET_URL);
    await maybeShot(page, 'desktop-url-after.png');
    expect(errors).toEqual([]);
  });

  test('U3 image / file cards: visible, no auto-open on render, click opens Canvas (optimistic open kept)', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
    await bootApp(page);
    await page.evaluate(async () => {
      const { closeCanvas } = await import('/js/canvas.js');
      closeCanvas();
    });

    const tabsBefore = await page.locator('.canvas-tab').count();
    expect(await renderRow(page, imagePayload())).toBe(true);
    expect(await renderRow(page, filePayload())).toBe(true);
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => document.body.classList.contains('canvas-open')), 'Pop rows must not auto-open Canvas').toBe(false);
    expect(await page.locator('.canvas-tab').count(), 'Pop rows must not auto-create tabs').toBe(tabsBefore);
    const imgBox = await cardBox(page, '.row.pop-artifact .pop-media-flat');
    const fileBox = await cardBox(page, '.row.pop-artifact .file-card');
    expect(imgBox && imgBox.visible && imgBox.inViewport, `image card visible: ${JSON.stringify(imgBox)}`).toBe(true);
    expect(fileBox && fileBox.visible && fileBox.inViewport, `file card visible: ${JSON.stringify(fileBox)}`).toBe(true);
    await maybeShot(page, 'desktop-image-file-before.png');

    // File card click ⇒ canvas panel opens with the file tab (optimistic open).
    await page.locator('.row.pop-artifact .file-card').click();
    await page.waitForFunction(() => document.body.classList.contains('canvas-open'), null, { timeout: 5000 });
    await page.waitForFunction(() => {
      const el = document.querySelector('.canvas-tab.active .canvas-tab-label');
      return el && el.textContent.includes('report.pdf');
    }, null, { timeout: 5000 });
    await maybeShot(page, 'desktop-file-after.png');
    expect(errors).toEqual([]);
  });

  test('U4 image card: click opens the in-app media gallery (existing media click design, no Canvas tab)', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
    await bootApp(page);
    expect(await renderRow(page, imagePayload())).toBe(true);
    await page.waitForTimeout(200);
    const tabsBefore = await page.locator('.canvas-tab').count();
    await maybeShot(page, 'desktop-image-before.png');
    await page.evaluate(() => {
      const face = document.querySelector('.row.pop-artifact .pop-media-flat');
      face.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await expect(page.locator('.nf-lightbox.on[data-nf-lb-gallery="on"]')).toBeVisible({ timeout: 8000 });
    expect(await page.locator('.canvas-tab').count(), 'image click opens gallery, not a Canvas tab').toBe(tabsBefore);
    await maybeShot(page, 'desktop-image-after.png');
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  });
});

test.describe('mobile 390x844: Pop cards are visible and clickable', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark' });

  test('M1 URL card visible on mobile; tap opens the mobile Canvas page with the URL tab', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
    await bootApp(page);
    await page.waitForFunction(() => window.__nfMobileLayer?.active === true, null, { timeout: 15000 });
    await openMobileChat(page);
    await page.waitForTimeout(3300); // mobile nav boot suppression window

    const tabsBefore = await page.locator('.canvas-tab').count();
    expect(await renderRow(page, urlPayload())).toBe(true);
    await page.waitForTimeout(250);
    expect(await page.locator(`.canvas-tab[data-tab-id="url:${TARGET_URL}"]`).count(), 'URL card render must not open a tab on mobile').toBe(0);
    expect(await page.locator('.canvas-tab').count(), 'URL card render adds no tab on mobile').toBe(tabsBefore);
    const box = await cardBox(page, '.row.pop-artifact .url-card');
    expect(box && box.visible && box.inViewport, `mobile URL card visible: ${JSON.stringify(box)}`).toBe(true);
    await maybeShot(page, 'mobile-url-before.png');

    await page.locator('.row.pop-artifact .url-card').tap();
    await expect(page.locator('.mobile-page[data-page="canvas"]')).toHaveClass(/live/, { timeout: 5000 });
    await expect(page.locator(`.canvas-tab[data-tab-id="url:${TARGET_URL}"]`)).toHaveClass(/active/, { timeout: 5000 });
    expect(await page.locator(`.canvas-tab-pane[data-tab-id="url:${TARGET_URL}"] .canvas-url-body`).count()).toBe(1);
    const openHref = await page.locator(`.canvas-tab-pane[data-tab-id="url:${TARGET_URL}"] .canvas-url-open-btn`).getAttribute('href');
    expect(openHref).toBe(TARGET_URL);
    await maybeShot(page, 'mobile-url-after.png');
    expect(errors).toEqual([]);
  });

  test('M2 image card + file card visible on mobile; file tap opens the mobile Canvas page', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
    await bootApp(page);
    await page.waitForFunction(() => window.__nfMobileLayer?.active === true, null, { timeout: 15000 });
    await openMobileChat(page);
    await page.waitForTimeout(3300);

    expect(await renderRow(page, imagePayload())).toBe(true);
    expect(await renderRow(page, filePayload())).toBe(true);
    await page.waitForTimeout(250);
    const imgBox = await cardBox(page, '.row.pop-artifact .pop-media-flat');
    const fileBox = await cardBox(page, '.row.pop-artifact .file-card');
    expect(imgBox && imgBox.visible && imgBox.inViewport, `mobile image card visible: ${JSON.stringify(imgBox)}`).toBe(true);
    expect(fileBox && fileBox.visible && fileBox.inViewport, `mobile file card visible: ${JSON.stringify(fileBox)}`).toBe(true);
    await maybeShot(page, 'mobile-image-file-before.png');

    expect(await page.locator('.row.pop-artifact .file-card').count()).toBe(1);
    await page.locator('.row.pop-artifact .file-card').tap();
    await expect(page.locator('.mobile-page[data-page="canvas"]')).toHaveClass(/live/, { timeout: 5000 });
    await page.waitForFunction(() => {
      const el = document.querySelector('.canvas-tab.active .canvas-tab-label');
      return el && el.textContent.includes('report.pdf');
    }, null, { timeout: 5000 });
    await maybeShot(page, 'mobile-file-after.png');
    expect(errors).toEqual([]);
  });

  test('M3 image card on mobile: tap opens the in-app media gallery (existing media click design)', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
    await bootApp(page);
    await page.waitForFunction(() => window.__nfMobileLayer?.active === true, null, { timeout: 15000 });
    await openMobileChat(page);
    await page.waitForTimeout(3300);

    expect(await renderRow(page, imagePayload())).toBe(true);
    await page.waitForTimeout(200);
    const tabsBefore = await page.locator('.canvas-tab').count();
    expect(await page.locator('.row.pop-artifact .pop-media-flat').count()).toBe(1);
    await page.locator('.row.pop-artifact .pop-media-flat').tap();
    await expect(page.locator('.nf-lightbox.on[data-nf-lb-gallery="on"]')).toBeVisible({ timeout: 8000 });
    expect(await page.locator('.canvas-tab').count()).toBe(tabsBefore);
    await maybeShot(page, 'mobile-image-after.png');
    expect(errors).toEqual([]);
  });
});
