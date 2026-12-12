// settings-device-switcher.spec.mjs — 设置内设备切换器双端（桌面 1440×900 亮/暗 + 手机 390×844）回归验收
//
// 判据：
//   1. 设备区复用 profileDevices.js（/api/neblink/status），正确标出：
//      - 当前设备（.is-current + aria-current="true" + 本机标记，不可重复点击切换）；
//      - 其他在线设备（.is-switchable，可点击直达）；
//      - 离线设备（.is-offline + aria-disabled="true" + 不可直达提示，点击不跳转）；
//      - 零移除/退出按钮（[data-device-signout] 计数为 0）。
//   2. 点击其他在线设备 → 更新 URL ?device=<targetDeviceId>、触发 WS 重连到目标设备、
//      关闭/收起设置页进入目标设备控制台，且 Canvas 严格隔离（零残留设备 A 页签/内容）。
//   3. 桌面 1440×900 亮/暗、手机 390×844 零横向溢出。

import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '../src/main/resources/web');
const EVIDENCE_DIR = process.env.EVIDENCE_DIR || '';
const PORT = Number(process.env.PORT || 8249);
const BASE = `http://127.0.0.1:${PORT}`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, BASE).pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    if (!res.headersSent) { res.writeHead(404); res.end('not found'); }
  }
});

test.beforeAll(async () => { await new Promise((r) => server.listen(PORT, '127.0.0.1', r)); });
test.afterAll(async () => { await new Promise((r) => server.close(r)); });

const DOCS = {
  '/dev-a/alpha.md': { title: 'alpha.md', content: '# Device A Alpha\n\nSecret content of device A alpha.' },
  '/dev-b/beta.md': { title: 'beta.md', content: '# Device B Beta\n\nIndependent content of device B beta.' },
};

const SELF_DEVICE = { id: 'dev-a', deviceId: 'dev-a', deviceName: 'Workstation-A', platform: 'windows', displayName: 'Tester', email: 'tester@example.test' };
const PEER_DEVICES = [
  { deviceId: 'dev-b', deviceName: 'MacBook-B', platform: 'macos', lastSeen: Date.now() - 120_000, online: true, directOnline: true },
  { deviceId: 'dev-c', deviceName: 'Linux-C', platform: 'linux', lastSeen: Date.now() - 3600_000, online: false, directOnline: false },
];
// 裁定二自查面（2026-12-12 设备切换批）用的两个对端：未知态（online 缺读数）与超长
// 设备名（下拉宽度纪律）。只在 polish 用例里加进状态拍 —— 主体回归面的读数与高度
// 阈值不因新增行数漂移。
const UNKNOWN_PEER = { deviceId: 'dev-d', deviceName: 'Tablet-D', platform: 'android', lastSeen: null, online: null };
const LONG_NAME_PEER = {
  deviceId: 'dev-e',
  deviceName: 'Mashiro-Studio-Render-Farm-Workstation-With-A-Very-Long-Device-Name',
  platform: 'linux',
  lastSeen: Date.now() - 5000,
  online: true,
  directOnline: true,
};

function makeBackendState() {
  return {
    wsDevices: [],
    devices: {
      'dev-a': { tabs: null, favorites: [] },
      'dev-b': { tabs: null, favorites: [] },
    },
  };
}

async function setupConsolePage(context, state, { locale = 'zh-CN', peers = PEER_DEVICES } = {}) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));

  await page.addInitScript(({ loc }) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', loc);
    localStorage.setItem('stand_sw', '0');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
  }, { loc: locale });

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const hdrDev = String(route.request().headers()['x-neblink-device-id'] || '').trim();
    const qDev = String(url.searchParams.get('device') || '').trim();
    const targetDevId = hdrDev || qDev || 'dev-a';
    const dev = state.devices[targetDevId] || state.devices['dev-a'];

    if (url.pathname === '/api/neblink/status') {
      return route.fulfill({
        json: {
          loggedIn: true,
          enrollIsolated: true,
          device: SELF_DEVICE,
          peers,
        },
      });
    }
    if (url.pathname === '/api/portal/status') {
      return route.fulfill({ json: { boundHost: { deviceId: targetDevId } } });
    }
    if (url.pathname === '/api/canvas-tabs') {
      if (route.request().method() === 'GET') {
        if (!dev.tabs) return route.fulfill({ status: 404, json: { error: 'no archive' } });
        return route.fulfill({ json: dev.tabs });
      }
      if (route.request().method() === 'PUT') {
        dev.tabs = route.request().postDataJSON();
        return route.fulfill({ json: { ok: true } });
      }
    }
    if (url.pathname === '/api/canvas-favorites') {
      if (route.request().method() === 'GET') {
        return route.fulfill({ json: { version: 1, items: dev.favorites } });
      }
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON();
        dev.favorites = Array.isArray(body?.items) ? body.items : [];
        return route.fulfill({ json: { ok: true, version: 1 } });
      }
    }
    if (url.pathname === '/api/remote-file') {
      const p = url.searchParams.get('path') || '';
      const doc = DOCS[p];
      if (!doc) return route.fulfill({ status: 404, json: { error: 'not found' } });
      return route.fulfill({ json: { content: doc.content, title: doc.title, path: p } });
    }
    if (url.pathname === '/api/user-memory') {
      return route.fulfill({ json: { ok: true, content: '' } });
    }
    return route.fulfill({ json: {} });
  });

  await page.route('**/agents/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));

  await page.routeWebSocket(/\/ws/, (ws) => {
    const wsUrl = new URL(ws.url());
    const wsDev = wsUrl.searchParams.get('device') || 'dev-a';
    state.wsDevices.push(wsDev);
    const sendConfig = () => {
      ws.send(JSON.stringify({
        type: 'serverConfig',
        deviceId: wsDev,
        version: '0.0.0-test',
        thinking: { mode: 'off' },
        workSchedule: { enabled: false, segments: [] },
        freezeState: { enabled: false, frozen: false },
        stt: { sttConfigured: false },
        mcpServers: [],
      }));
      ws.send(JSON.stringify({
        type: 'configData',
        config: '{}',
        configured: true,
        onboarding: 'done',
      }));
    };
    sendConfig();
    ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: `root-${wsDev}`, name: `root-${wsDev}`, agentName: 'Nebula' }],
      folders: [],
      activeId: `root-${wsDev}`,
    }));
    ws.onMessage((raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'getConfig') sendConfig();
        if ((msg.type === 'pop.readFile' || msg.type === 'openFile' || msg.type === 'readFile') && DOCS[msg.path]) {
          const doc = DOCS[msg.path];
          ws.send(JSON.stringify({
            type: 'fileContent',
            path: msg.path,
            absPath: msg.path,
            ...(msg.requestId ? { requestId: msg.requestId } : {}),
            content: doc.content,
            itemType: 'markdown',
            fileName: doc.title,
            size: doc.content.length,
          }));
        }
      } catch { /* ignore */ }
    });
  });

  return { page, errors };
}

async function openDocInCanvas(page, path) {
  const doc = DOCS[path];
  await page.evaluate(async ({ p, title, content }) => {
    const { openWorkspaceItem } = await import('/js/canvas.js');
    await openWorkspaceItem({
      id: `file:${p}`,
      title,
      absPath: p,
      itemType: 'markdown',
      content,
      pinned: true,
    });
  }, { p: path, title: doc.title, content: doc.content });
  await page.waitForSelector(`.canvas-tab[data-tab-id="file:${path}"]`, { state: 'attached', timeout: 10000 });
}

function saveShot(page, name) {
  if (!EVIDENCE_DIR) return Promise.resolve();
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  return page.screenshot({ path: join(EVIDENCE_DIR, name), fullPage: false });
}

for (const scheme of ['light', 'dark']) {
  test.describe(`settings device switcher desktop 1440x900 (${scheme})`, () => {
    test.use({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });

    test(`lists current/online/offline devices, switches cleanly to dev-b, and isolates Canvas (${scheme})`, async ({ browser }) => {
      const state = makeBackendState();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
      const { page, errors } = await setupConsolePage(context, state);

      await page.goto(`${BASE}/?device=dev-a`);
      await page.waitForSelector('#activity-avatar', { timeout: 20000 });
      await openDocInCanvas(page, '/dev-a/alpha.md');
      await expect(page.locator('.canvas-tab[data-tab-id="file:/dev-a/alpha.md"]')).toHaveCount(1);

      // 1. Open top-left avatar menu: no raw i18n keys, includes device switcher
      await page.locator('#activity-avatar').click();
      const menu = page.locator('.fm-context-menu[role="menu"]');
      await expect(menu).toBeVisible({ timeout: 10000 });
      await expect(menu).not.toContainText('activity.openOfficialSite');
      await expect(menu.getByRole('menuitem', { name: '个人主页' })).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: '打开官网' })).toBeVisible();

      // Current device: dev-a
      const rowA = menu.locator('[data-device-id="dev-a"]');
      await expect(rowA).toHaveAttribute('data-device-current', '1');
      await expect(rowA).toHaveAttribute('aria-checked', 'true');
      await expect(rowA).toHaveAttribute('data-device-switchable', '0');

      // Online peer: dev-b
      const rowB = menu.locator('[data-device-id="dev-b"]');
      await expect(rowB).toHaveAttribute('data-device-switchable', '1');

      // Offline peer: dev-c
      const rowC = menu.locator('[data-device-id="dev-c"]');
      await expect(rowC).toHaveAttribute('aria-disabled', 'true');
      await expect(rowC).toHaveAttribute('data-device-switchable', '0');

      // ── 裁定一（作者 2026-12-12）：可切换行上不再有可见「切换」二字 ──────────
      // 可点暗示 = 右槽 `›` 箭头；语义只走 aria-label（`profile.deviceSwitchTo`）。
      await expect(rowB.locator('.fm-menu-chev')).toHaveCount(1);
      await expect(rowB.locator('.fm-menu-chev')).toHaveText('›');
      await expect(rowB).toHaveAttribute('aria-label', '切换到 MacBook-B');
      await expect(rowB).not.toContainText('切换');
      // 不可用行零箭头：死行不得长得像活行。
      await expect(rowC.locator('.fm-menu-chev')).toHaveCount(0);
      await expect(rowA.locator('.fm-menu-chev')).toHaveCount(0);
      // 离线文案保留（只删动词，不删状态）。
      await expect(rowC).toContainText('离线');
      // 三态点：离线 = 空心环（透明底），在线 = 实心，未知 = 警示黄（见下方 polish 用例）。
      expect(await rowC.locator('.fm-menu-dot').evaluate((n) => getComputedStyle(n).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
      expect(await rowB.locator('.fm-menu-dot').evaluate((n) => getComputedStyle(n).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
      // 触发元素开合态镜像（菜单开着 ⇒ aria-expanded=true）。
      await expect(page.locator('#activity-avatar')).toHaveAttribute('aria-expanded', 'true');

      await saveShot(page, `desktop-avatar-menu-1440-${scheme}.png`);

      // Clicking current device or offline device must NOT switch
      await rowA.click({ force: true });
      await expect(menu).toBeVisible();
      expect(new URL(page.url()).searchParams.get('device')).toBe('dev-a');

      await rowC.click({ force: true });
      await expect(menu).toBeVisible();
      expect(new URL(page.url()).searchParams.get('device')).toBe('dev-a');

      // 开合手感（裁定二）：再点头像 = 收起。改前行为 = 「点了关、随即重开」，
      // 用户点不出关（点外流程先关、click 处理又开一次）。
      await page.locator('#activity-avatar').click();
      await expect(menu).toHaveCount(0);
      await expect(page.locator('#activity-avatar')).toHaveAttribute('aria-expanded', 'false');
      await page.locator('#activity-avatar').click();
      await expect(menu).toBeVisible();

      // 2. Open personal profile modal: device switcher removed, centered hero + settings-style groups
      await menu.getByRole('menuitem', { name: '个人主页' }).click();
      await page.waitForSelector('#settings-profile-overlay:not([hidden])', { timeout: 10000 });
      const overlay = page.locator('#settings-profile-overlay');
      await expect(overlay.locator('#settings-profile-devices')).toHaveCount(0);
      await expect(overlay.locator('.pd-device-row')).toHaveCount(0);
      await expect(overlay.locator('.sp-hero .sp-avatar-frame')).toBeVisible();
      await expect(overlay.locator('.set-card')).toHaveCount(2);
      await expect(overlay.locator('#settings-profile-memory .md-doc-toolbar')).toHaveCount(0);
      const sourceFab = overlay.locator('#sp-memory-source-fab');
      const saveFab = overlay.locator('#sp-memory-save-fab');
      await expect(sourceFab).toBeVisible();
      await expect(saveFab).toBeVisible();
      await expect(sourceFab).toHaveAttribute('aria-pressed', 'false');
      await sourceFab.click();
      await expect(sourceFab).toHaveAttribute('aria-pressed', 'true');
      await sourceFab.click();
      await expect(sourceFab).toHaveAttribute('aria-pressed', 'false');

      // Solid opaque surface, centered header title + left close button, & centered hero alignment
      const modalSurface = await page.evaluate(() => {
        const ov = document.getElementById('settings-profile-overlay');
        const box = ov?.querySelector('.settings-profile-modal');
        const head = ov?.querySelector('.sp-modal-head');
        const closeBtn = ov?.querySelector('#settings-profile-close');
        const titleEl = ov?.querySelector('.sp-modal-title');
        const hero = ov?.querySelector('.sp-hero');
        const av = ov?.querySelector('.sp-avatar-frame');
        if (!ov || !box || !head || !closeBtn || !titleEl || !hero || !av) return null;
        const ovCs = getComputedStyle(ov);
        const boxCs = getComputedStyle(box);
        const r = box.getBoundingClientRect();
        const cr = closeBtn.getBoundingClientRect();
        const tr = titleEl.getBoundingClientRect();
        const hr = hero.getBoundingClientRect();
        const ar = av.getBoundingClientRect();
        const hitCenter = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const hitBottom = document.elementFromPoint(r.left + r.width / 2, r.bottom - 8);
        return {
          ovOpacity: Number(ovCs.opacity),
          ovZ: Number(ovCs.zIndex),
          bg: boxCs.backgroundColor,
          backdrop: boxCs.backdropFilter,
          centerInsideModal: !!hitCenter && box.contains(hitCenter),
          bottomInsideModal: !!hitBottom && box.contains(hitBottom),
          heroAvatarOffset: Math.abs((ar.left + ar.width / 2) - (hr.left + hr.width / 2)),
          closeLeftOfTitle: cr.right <= tr.left,
          titleCenterOffset: Math.abs((tr.left + tr.width / 2) - (r.left + r.width / 2)),
        };
      });
      expect(modalSurface).not.toBeNull();
      expect(modalSurface.ovOpacity).toBe(1);
      expect(modalSurface.ovZ).toBeGreaterThanOrEqual(10020);
      expect(modalSurface.bg).toMatch(/^rgb\(\d+,\s*\d+,\s*\d+\)$/);
      expect(modalSurface.backdrop).toBe('none');
      expect(modalSurface.centerInsideModal).toBe(true);
      expect(modalSurface.bottomInsideModal).toBe(true);
      expect(modalSurface.heroAvatarOffset).toBeLessThanOrEqual(2);
      expect(modalSurface.closeLeftOfTitle).toBe(true);
      expect(modalSurface.titleCenterOffset).toBeLessThanOrEqual(2);

      await saveShot(page, `desktop-profile-1440-${scheme}.png`);
      await page.locator('#settings-profile-close').click();
      await expect(overlay).toBeHidden();

      // 3. Re-open avatar menu and click online peer dev-b -> switches to dev-b, updates ?device=dev-b, isolates Canvas
      await page.locator('#activity-avatar').click();
      await expect(menu).toBeVisible();
      // 整页刷新探针：切换只允许作用域重建 + WS 重连，任何 reload 都会清掉它。
      await page.evaluate(() => { window.__nfNoReloadProbe = 'alive'; });
      await menu.locator('[data-device-id="dev-b"]').click();
      await expect(menu).toHaveCount(0);
      await page.waitForFunction(() => new URL(window.location.href).searchParams.get('device') === 'dev-b', null, { timeout: 10000 });
      await page.waitForFunction(() => !document.querySelector('.canvas-tab[data-tab-id="file:/dev-a/alpha.md"]'), null, { timeout: 10000 });
      await expect.poll(() => state.wsDevices).toContain('dev-b');
      // WS 重连不整页刷新（探针存活）。
      expect(await page.evaluate(() => window.__nfNoReloadProbe)).toBe('alive');
      // 作用域重建落位：设备作用域单点（deviceScope）已指向 dev-b —— 会话/聊天、
      // Canvas、文件选择器等消费面的重建判据都取自这一个键（侧栏会话表 DOM 已在
      // 单会话架构里退役，故此处按“键 + 消费面产物”取证：键 = 本断言，产物 = 上方
      // Canvas 页签隔离）。
      expect(await page.evaluate(async () => (await import('/js/deviceScope.js')).getActiveDeviceId())).toBe('dev-b');

      // Re-open avatar menu: dev-b is now current, dev-a is switchable
      await page.locator('#activity-avatar').click();
      await expect(menu).toBeVisible();
      await expect(menu.locator('[data-device-id="dev-b"]')).toHaveAttribute('data-device-current', '1');
      await expect(menu.locator('[data-device-id="dev-a"]')).toHaveAttribute('data-device-switchable', '1');

      expect(errors).toEqual([]);
      await context.close();
    });
  });
}

for (const scheme of ['light', 'dark']) {
  test.describe(`settings device switcher mobile 390x844 (${scheme})`, () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: scheme });

    test(`zero horizontal overflow, workbench device switch sheet switches cleanly, and isolates Canvas (${scheme})`, async ({ browser }) => {
      const state = makeBackendState();
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: scheme });
      const { page, errors } = await setupConsolePage(context, state);

      await page.goto(`${BASE}/?device=dev-a`);
      await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 20000 });
      await openDocInCanvas(page, '/dev-a/alpha.md');

      // 1. Navigate to workbench -> me page: verify device list is removed from me page
      await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
      await page.locator('.mobile-page[data-page="workbench"] .mf-me-entry').click();
      await page.waitForFunction(() => document.querySelector('.mobile-page[data-page="me"]')?.classList.contains('live'), null, { timeout: 15000 });
      const mePage = page.locator('.mobile-page[data-page="me"]');
      await expect(mePage.locator('.pd-device-row')).toHaveCount(0);
      await saveShot(page, `mobile-me-390-${scheme}.png`);
      await page.locator('.mobile-page[data-page="me"] .mobile-back-btn').click();

      // 2. In workbench, tap "切换设备控制台" row -> opens direct dropdown menu (no intermediate overlay)
      const switchRow = page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="device-switch"]');
      await expect(switchRow).toBeVisible();
      await expect(switchRow).toHaveAttribute('aria-expanded', 'false');
      await saveShot(page, `mobile-workbench-390-${scheme}.png`);
      await switchRow.tap();

      await expect(page.locator('#mobile-device-switch-overlay')).toHaveCount(0);
      const menu = page.locator('#mobile-device-switch-menu');
      await expect(menu).toBeVisible({ timeout: 10000 });
      await expect(switchRow).toHaveAttribute('aria-expanded', 'true');

      // Verify it is a compact solid-surface dropdown popover (not a fullscreen modal) + zero horizontal overflow
      const layout = await page.evaluate(() => {
        const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const m = document.getElementById('mobile-device-switch-menu');
        const r = m ? m.getBoundingClientRect() : null;
        const cs = m ? getComputedStyle(m) : null;
        return {
          docOverflow,
          width: r ? r.width : 0,
          height: r ? r.height : 0,
          bg: cs ? cs.backgroundColor : '',
        };
      });
      expect(layout.docOverflow).toBeLessThanOrEqual(0);
      expect(layout.height).toBeGreaterThan(40);
      expect(layout.height).toBeLessThan(400);
      expect(layout.bg).toMatch(/^rgb\(\d+,\s*\d+,\s*\d+\)$/);

      const rowA = menu.locator('.mf-device-switch-item[data-device-id="dev-a"]');
      const rowB = menu.locator('.mf-device-switch-item[data-device-id="dev-b"]');
      const rowC = menu.locator('.mf-device-switch-item[data-device-id="dev-c"]');
      await expect(rowA).toHaveAttribute('data-device-current', '1');
      await expect(rowA).toHaveAttribute('aria-current', 'true');
      await expect(rowB).toHaveAttribute('data-device-switchable', '1');
      await expect(rowC).toHaveAttribute('aria-disabled', 'true');

      // ── 裁定一（作者 2026-12-12）：就地下拉的可切换行同样不再有可见「切换」二字 ──
      // mark 槽只剩 `›`（accent 墨色）；语义走 aria-label：`profile.deviceSwitchTo`。
      const markB = rowB.locator('.stand-select-item-mark');
      await expect(markB).toHaveCount(1);
      await expect(markB).toHaveText('›');
      await expect(rowB).toHaveAttribute('aria-label', '切换到 MacBook-B');
      await expect(rowB).not.toContainText('切换');
      // 箭头墨色 ≠ 副行 muted 档（= 明确的 accent 可点信号，跨明暗两档都成立）。
      expect(await markB.evaluate((n) => getComputedStyle(n).color))
        .not.toBe(await rowB.locator('.stand-select-item-desc').evaluate((n) => getComputedStyle(n).color));
      // 当前 / 离线行零 mark（只出状态词），且被真实禁用（不可点击保护）。
      await expect(rowA.locator('.stand-select-item-mark')).toHaveCount(0);
      await expect(rowC.locator('.stand-select-item-mark')).toHaveCount(0);
      await expect(rowC).toContainText('离线');
      await expect(rowC).toBeDisabled();
      // 三态点：离线 = 空心环，在线 = 实心。
      expect(await rowC.locator('.fm-menu-dot').evaluate((n) => getComputedStyle(n).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
      expect(await rowB.locator('.fm-menu-dot').evaluate((n) => getComputedStyle(n).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');

      await saveShot(page, `mobile-device-switch-390-${scheme}.png`);

      // Tapping offline device keeps dropdown open and stays on dev-a
      await rowC.click({ force: true });
      await page.waitForTimeout(150);
      await expect(menu).toBeVisible();
      expect(new URL(page.url()).searchParams.get('device')).toBe('dev-a');

      // Tapping online peer dev-b closes dropdown and enters target device console directly
      await page.evaluate(() => { window.__nfNoReloadProbe = 'alive'; });
      await rowB.tap();
      await expect(menu).toHaveCount(0, { timeout: 10000 });
      await expect(switchRow).toHaveAttribute('aria-expanded', 'false');
      await page.waitForFunction(() => new URL(window.location.href).searchParams.get('device') === 'dev-b', null, { timeout: 10000 });
      await page.waitForFunction(() => !document.querySelector('.canvas-tab[data-tab-id="file:/dev-a/alpha.md"]'), null, { timeout: 10000 });
      await expect.poll(() => state.wsDevices).toContain('dev-b');
      // WS 重连不整页刷新 + 作用域键重建（同一判据在桌面腿已建；手机腿独立取证）。
      expect(await page.evaluate(() => window.__nfNoReloadProbe)).toBe('alive');
      expect(await page.evaluate(async () => (await import('/js/deviceScope.js')).getActiveDeviceId())).toBe('dev-b');

      expect(errors).toEqual([]);
      await context.close();
    });
  });
}

// ════════════════════════════════════════════════════════════════════════════
// 裁定二自查面（作者 2026-12-12「整面不完善处自查与落实」）：
//   D1 桌面：未知态**不得画成离线**（文案 + 点色双判据）、禁用行不可点、Esc 收菜单
//      并把焦点还给触发元素；O1 移动端：超长设备名在视口内省略成一行、下拉不越界、
//      Esc 收起 + 焦点回归。
// 改前红读数（本批前）：未知行文案 = 「离线」、`.fm-menu-dot.is-unknown` 无样式（与离线
// 同色）；手机下拉的长名单行不省略（换行撑高）；Esc 收起后的焦点回归此前无断言。
// ════════════════════════════════════════════════════════════════════════════

test.describe('device switcher polish — desktop unknown state, esc + focus (light)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });

  test('unknown peer is drawn as unknown (never offline), stays unclickable, esc restores trigger focus', async ({ browser }) => {
    const state = makeBackendState();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const { page, errors } = await setupConsolePage(context, state, { peers: [...PEER_DEVICES, UNKNOWN_PEER] });

    await page.goto(`${BASE}/?device=dev-a`);
    await page.waitForSelector('#activity-avatar', { timeout: 20000 });
    await page.locator('#activity-avatar').click();
    const menu = page.locator('.fm-context-menu[role="menu"]');
    await expect(menu).toBeVisible({ timeout: 10000 });

    const rowD = menu.locator('[data-device-id="dev-d"]');
    await expect(rowD).toHaveAttribute('data-device-online', 'unknown');
    await expect(rowD).toHaveAttribute('data-device-switchable', '0');
    await expect(rowD).toHaveAttribute('aria-disabled', 'true');
    // 未知 ≠ 离线：文案与点色都必须与离线档分开（卡片②「未知不画成离线」）。
    await expect(rowD).toContainText('未知');
    await expect(rowD).not.toContainText('离线');
    const unknownDot = await rowD.locator('.fm-menu-dot').evaluate((n) => getComputedStyle(n).backgroundColor);
    const offlineDot = await menu.locator('[data-device-id="dev-c"] .fm-menu-dot').evaluate((n) => getComputedStyle(n).backgroundColor);
    expect(unknownDot).not.toBe(offlineDot);
    expect(unknownDot).not.toBe('rgba(0, 0, 0, 0)');
    // 不可用行零箭头、点不动、菜单不收起、设备不变。
    await expect(rowD.locator('.fm-menu-chev')).toHaveCount(0);
    await rowD.click({ force: true });
    await expect(menu).toBeVisible();
    expect(new URL(page.url()).searchParams.get('device')).toBe('dev-a');
    await saveShot(page, 'desktop-avatar-menu-unknown-1440-light.png');

    // Esc：菜单收起 + 焦点回触发元素 + 开合态收回。
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(page.locator('#activity-avatar')).toBeFocused();
    await expect(page.locator('#activity-avatar')).toHaveAttribute('aria-expanded', 'false');

    expect(errors).toEqual([]);
    await context.close();
  });
});

test.describe('device switcher polish — mobile long device name + esc + focus (light)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'light' });

  test('long device name elides inside the viewport, dropdown never overflows, esc restores trigger focus', async ({ browser }) => {
    const state = makeBackendState();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'light' });
    const { page, errors } = await setupConsolePage(context, state, { peers: [...PEER_DEVICES, LONG_NAME_PEER] });

    await page.goto(`${BASE}/?device=dev-a`);
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 20000 });
    await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
    const switchRow = page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="device-switch"]');
    await expect(switchRow).toBeVisible();
    await switchRow.tap();
    const menu = page.locator('#mobile-device-switch-menu');
    await expect(menu).toBeVisible({ timeout: 10000 });

    const rowE = menu.locator('.mf-device-switch-item[data-device-id="dev-e"]');
    await expect(rowE).toHaveAttribute('data-device-switchable', '1');
    await expect(rowE).toHaveAttribute('aria-label', `切换到 ${LONG_NAME_PEER.deviceName}`);
    await expect(rowE.locator('.stand-select-item-mark')).toHaveText('›');
    await expect(rowE).not.toContainText('切换');

    // 宽度纪律：下拉四边在视口内、文档零横向溢出、长名单行省略（scrollWidth 溢出且
    // text-overflow 生效）—— 名称再长也不撑破下拉。
    const geom = await page.evaluate(() => {
      const m = document.getElementById('mobile-device-switch-menu');
      const row = m ? m.querySelector('.mf-device-switch-item[data-device-id="dev-e"]') : null;
      const name = row ? row.querySelector('.stand-select-item-name') : null;
      const r = m ? m.getBoundingClientRect() : null;
      const cs = name ? getComputedStyle(name) : null;
      return {
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        left: r ? r.left : -1,
        right: r ? r.right : -1,
        vw: window.innerWidth,
        nameOverflow: name ? name.scrollWidth - name.clientWidth : -1,
        whiteSpace: cs ? cs.whiteSpace : '',
        textOverflow: cs ? cs.textOverflow : '',
        rowHeight: row ? Math.round(row.getBoundingClientRect().height) : 0,
      };
    });
    expect(geom.docOverflow).toBeLessThanOrEqual(0);
    expect(geom.left).toBeGreaterThanOrEqual(8);
    expect(geom.right).toBeLessThanOrEqual(geom.vw - 8);
    expect(geom.nameOverflow).toBeGreaterThan(0);
    expect(geom.whiteSpace).toBe('nowrap');
    expect(geom.textOverflow).toBe('ellipsis');
    // 单行行高（44 触控档 + 行内边距），不是被长名撑高的多行行。
    expect(geom.rowHeight).toBeLessThan(80);
    await saveShot(page, 'mobile-device-switch-longname-390-light.png');

    // 点外部（页面空白处）收起 —— 只收起、不误跳；随后重开供 Esc 腿取证。
    await page.touchscreen.tap(8, 8);
    await expect(menu).toHaveCount(0);
    await expect(switchRow).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.mobile-page[data-page="workbench"]')).toBeVisible();
    await switchRow.tap();
    await expect(menu).toBeVisible();

    // Esc：下拉收起 + 焦点回触发行 + 开合态收回。
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(switchRow).toHaveAttribute('aria-expanded', 'false');
    await expect(switchRow).toBeFocused();

    expect(errors).toEqual([]);
    await context.close();
  });
});
