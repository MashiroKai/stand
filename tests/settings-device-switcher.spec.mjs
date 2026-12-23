// settings-device-switcher.spec.mjs — 设备切换器双端（桌面 1440×900 亮/暗 + 手机 390×844）回归验收
//
// 判据（作者 2026-12-12 16:25 追加裁定四条后的口径）：
//   1. 两面切换清单（桌面头像菜单设备段 / 手机工作台就地下拉）只显示 **本机 + 在线对端**：
//      - 当前设备（.is-current + aria-current="true"/aria-checked="true" + 本机标记，不可重复点击切换）；
//      - 其他在线对端（可整行点击直达）；
//      - 离线对端与未知对端**整行不渲染**（裁定②；不是置灰、不出状态词）；
//      - 只剩本机时照常出本机一行，**零空态文案**；
//      - 行上不出现可见「切换」二字（裁定① 的前序批），右槽也不出现 `›` 箭头（裁定④），
//        可点语义只走 aria-label（`profile.deviceSwitchTo`「切换到 {name}」）；
//      - 零移除/退出按钮（[data-device-signout] 计数为 0 —— 只读清单面已随裁定① 退役）。
//   2. 点击其他在线对端 → 更新 URL ?device=<targetDeviceId>、触发 WS 重连到目标设备、
//      作用域键换到目标设备、Canvas 严格隔离（零残留设备 A 页签/内容）、**不整页刷新**。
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

// 上游 `/api/neblink/status` 的本机形状 = `device.id` + `device.name`（neblink.js
// `neblinkState.device` 逐字段迁移：deviceId←id、deviceName←name）。夹具必须按真形状
// 写，否则本机名回落成 deviceId，断言会对着假读数取证。
const SELF_DEVICE = { id: 'dev-a', name: 'Workstation-A', platform: 'windows', displayName: 'Tester', email: 'tester@example.test' };
const PEER_DEVICES = [
  { deviceId: 'dev-b', deviceName: 'MacBook-B', platform: 'macos', lastSeen: Date.now() - 120_000, online: true, directOnline: true },
  { deviceId: 'dev-c', deviceName: 'Linux-C', platform: 'linux', lastSeen: Date.now() - 3600_000, online: false, directOnline: false },
];
// 裁定②的旁证对端：未知态（online 缺读数）与超长设备名（下拉宽度纪律 / 长名行零箭头）。
// 只在 polish 用例里加进状态拍 —— 主体回归面的读数与高度阈值不因新增行数漂移。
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

  // 控制台页住虚拟 relay 面（https 非本地主机）：2026-12-23 桌面壳切换修复批起，
  // 本地直连源（127.0.0.1 等 isLocalConsoleOrigin 面）的对端切换改走门户交接
  // （deviceSwitch.js）——「就地切换 + 零整页刷新」语义是中继面语义（真实现场 =
  // link.mystand.space），夹具页必须落在非本地源上；`**/api/**` 等路由桩与源无关。
  await page.route('https://relay.test/**', async (route) => {
    const u = new URL(route.request().url());
    const resp = await page.request.get(`${BASE}${u.pathname}${u.search}`);
    route.fulfill({ response: resp });
  });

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

    test(`lists current + online peers only (offline hidden), switches cleanly to dev-b, and isolates Canvas (${scheme})`, async ({ browser }) => {
      const state = makeBackendState();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
      const { page, errors } = await setupConsolePage(context, state);

      await page.goto('https://relay.test/?device=dev-a');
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

      // 当前设备行：dev-a
      const rowA = menu.locator('[data-device-id="dev-a"]');
      await expect(rowA).toHaveAttribute('data-device-current', '1');
      // 本机行名 = 上游 `device.name` 真读数（禁回落成 deviceId —— 夹具形状踩过一次）。
      await expect(rowA).toContainText('Workstation-A');
      await expect(rowA).toHaveAttribute('aria-checked', 'true');
      await expect(rowA).toHaveAttribute('data-device-switchable', '0');

      // 在线对端行：dev-b（可整行点击切换）
      const rowB = menu.locator('[data-device-id="dev-b"]');
      await expect(rowB).toHaveAttribute('data-device-online', 'online');
      await expect(rowB).toHaveAttribute('data-device-switchable', '1');

      // ── 裁定②（作者 2026-12-12 16:25）：离线对端整行不渲染 ─────────────────
      // 不是置灰、不是「离线」状态词，而是**这一行根本不存在**。
      await expect(menu.locator('[data-device-id="dev-c"]')).toHaveCount(0);
      await expect(menu).not.toContainText('离线');
      await expect(menu).not.toContainText('未知');

      // ── 裁定① 前序 + 裁定④（作者 2026-12-12）：行上无可见「切换」、右槽无 `›` ──
      // 可点语义只走 aria-label（`profile.deviceSwitchTo`）；可点暗示靠行悬停/按压高亮。
      await expect(rowB).toHaveAttribute('aria-label', '切换到 MacBook-B');
      await expect(rowB).not.toContainText('切换');
      await expect(rowA).not.toContainText('切换');
      // 整张菜单零 chevron（DOM 与字符两层都判：可切换行右槽已彻底清空）。
      await expect(menu.locator('.fm-menu-chev')).toHaveCount(0);
      await expect(menu).not.toContainText('›');
      // 行内零状态词（在线也不写词）：无 meta、无离线/未知文案。
      await expect(rowA.locator('.fm-menu-meta')).toHaveCount(0);

      // 状态点：清单里剩下的一律是在线档（离线/未知已被整行过滤）。
      expect(await rowB.locator('.fm-menu-dot').evaluate((n) => getComputedStyle(n).backgroundColor))
        .not.toBe('rgba(0, 0, 0, 0)');
      await expect(menu.locator('.fm-menu-dot.is-offline')).toHaveCount(0);
      await expect(menu.locator('.fm-menu-dot.is-unknown')).toHaveCount(0);
      // 触发元素开合态镜像（菜单开着 ⇒ aria-expanded=true）。
      await expect(page.locator('#activity-avatar')).toHaveAttribute('aria-expanded', 'true');

      await saveShot(page, `desktop-avatar-menu-1440-${scheme}.png`);

      // 点击当前设备不切换，菜单不收起。
      await rowA.click({ force: true });
      await expect(menu).toBeVisible();
      expect(new URL(page.url()).searchParams.get('device')).toBe('dev-a');

      // 开合手感（裁定二）：再点头像 = 收起。改前行为 = 「点了关、随即重开」，
      // 用户点不出关（点外流程先关、click 处理又开一次）。
      await page.locator('#activity-avatar').click();
      await expect(menu).toHaveCount(0);
      await expect(page.locator('#activity-avatar')).toHaveAttribute('aria-expanded', 'false');
      await page.locator('#activity-avatar').click();
      await expect(menu).toBeVisible();

      // 2. Open personal profile modal: read-only device list retired, centered hero + settings-style groups
      await menu.getByRole('menuitem', { name: '个人主页' }).click();
      await page.waitForSelector('#settings-profile-overlay:not([hidden])', { timeout: 10000 });
      const overlay = page.locator('#settings-profile-overlay');
      await expect(overlay.locator('#settings-profile-devices')).toHaveCount(0);
      // 裁定①：只读清单面（`profileDevices.js` / `.pd-device-*`）整件退役 ⇒ 该面已不存在。
      await expect(overlay.locator('.pd-device-row')).toHaveCount(0);
      await expect(overlay.locator('[data-device-list]')).toHaveCount(0);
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
      // 换到对端后清单仍是「当前（dev-b）+ 在线对端（本机 dev-a）」，离线 dev-c 依旧不出现。
      await expect(menu.locator('[data-device-id="dev-c"]')).toHaveCount(0);

      // 裁定① 连带：只读清单面退役后，两面零逐设备退出钮。
      await expect(menu.locator('[data-device-signout]')).toHaveCount(0);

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

      await page.goto('https://relay.test/?device=dev-a');
      await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 20000 });
      await openDocInCanvas(page, '/dev-a/alpha.md');

      // 1. Navigate to workbench -> me page: 只读设备清单已随裁定① 退役，本页零设备行
      await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
      await page.locator('.mobile-page[data-page="workbench"] .mf-me-entry').click();
      await page.waitForFunction(() => document.querySelector('.mobile-page[data-page="me"]')?.classList.contains('live'), null, { timeout: 15000 });
      const mePage = page.locator('.mobile-page[data-page="me"]');
      await expect(mePage.locator('.pd-device-row')).toHaveCount(0);
      await expect(mePage.locator('[data-device-list]')).toHaveCount(0);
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
      await expect(rowA).toHaveAttribute('data-device-current', '1');
      await expect(rowA).toContainText('Workstation-A');
      await expect(rowA).toHaveAttribute('aria-current', 'true');
      await expect(rowB).toHaveAttribute('data-device-online', 'online');
      await expect(rowB).toHaveAttribute('data-device-switchable', '1');

      // ── 裁定②（作者 2026-12-12 16:25）：手机下拉同口径，离线整行不渲染 ─────
      await expect(menu.locator('.mf-device-switch-item[data-device-id="dev-c"]')).toHaveCount(0);
      await expect(menu).not.toContainText('离线');
      await expect(menu).not.toContainText('未知');

      // ── 裁定① 前序 + 裁定④：行上无可见「切换」、右槽无 `›`（mark 槽整件不传）──
      await expect(rowB).toHaveAttribute('aria-label', '切换到 MacBook-B');
      await expect(rowB).not.toContainText('切换');
      await expect(rowA).not.toContainText('切换');
      await expect(menu.locator('.stand-select-item-mark')).toHaveCount(0);
      await expect(menu).not.toContainText('›');
      // 可切换行的副行只写状态词「在线」（不是「切换」）。
      await expect(rowB.locator('.stand-select-item-desc')).toHaveText('在线');
      // 当前行不可点（真实禁用），可切换行可点。
      await expect(rowA).toBeDisabled();
      await expect(rowB).not.toBeDisabled();
      // 状态点一律在线档。
      expect(await rowB.locator('.fm-menu-dot').evaluate((n) => getComputedStyle(n).backgroundColor))
        .not.toBe('rgba(0, 0, 0, 0)');
      await expect(menu.locator('.fm-menu-dot.is-offline')).toHaveCount(0);
      await expect(menu.locator('.fm-menu-dot.is-unknown')).toHaveCount(0);

      await saveShot(page, `mobile-device-switch-390-${scheme}.png`);

      // 点当前设备不切换、下拉不收起。
      await rowA.click({ force: true });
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
// 裁定②自查面（作者 2026-12-12 16:25 追加裁定②）：
//   D1 桌面：未知对端（online 缺读数）与离线对端同口径**整行不渲染**；Esc 收菜单并把
//      焦点还给触发元素；O1 移动端：超长设备名在视口内省略成一行、下拉不越界、
//      行右槽零 `›`；Esc 收起 + 焦点回归。
// 改前读数（本批前）：未知行画成第三态（警示点 + 「未知」词）、离线行置灰常驻；
// 手机下拉长名单行右槽挂 `›` 箭头（易被误读为二级目录）。
// ════════════════════════════════════════════════════════════════════════════

test.describe('device switcher polish — desktop unknown/offline hidden, esc + focus (light)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });

  test('unknown and offline peers are not rendered at all, esc restores trigger focus', async ({ browser }) => {
    const state = makeBackendState();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const { page, errors } = await setupConsolePage(context, state, { peers: [...PEER_DEVICES, UNKNOWN_PEER] });

    await page.goto('https://relay.test/?device=dev-a');
    await page.waitForSelector('#activity-avatar', { timeout: 20000 });
    await page.locator('#activity-avatar').click();
    const menu = page.locator('.fm-context-menu[role="menu"]');
    await expect(menu).toBeVisible({ timeout: 10000 });

    // 未知（online 缺读数）不渲染、不示警、不置灰 —— 与离线同一口径（裁定②）。
    await expect(menu.locator('[data-device-id="dev-d"]')).toHaveCount(0);
    await expect(menu.locator('[data-device-id="dev-c"]')).toHaveCount(0);
    await expect(menu).not.toContainText('未知');
    await expect(menu).not.toContainText('离线');
    // 行数 = 本机 1 + 在线对端 1（dev-b）—— 不确定态没有多出第三行。
    await expect(menu.locator('[data-device-id]')).toHaveCount(2);
    await expect(menu.locator('[data-device-id="dev-b"]')).toHaveAttribute('data-device-switchable', '1');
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

  test('long device name elides inside the viewport with no arrow, dropdown never overflows, esc restores trigger focus', async ({ browser }) => {
    const state = makeBackendState();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'light' });
    const { page, errors } = await setupConsolePage(context, state, { peers: [...PEER_DEVICES, LONG_NAME_PEER] });

    await page.goto('https://relay.test/?device=dev-a');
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
    // 裁定④：长名行右槽同样零 mark、零 `›`。
    await expect(rowE.locator('.stand-select-item-mark')).toHaveCount(0);
    await expect(menu).not.toContainText('›');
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

// ════════════════════════════════════════════════════════════════════════════
// 裁定②极端用例（作者 2026-12-12 16:25：「另加『仅剩本机』极端用例一张」）：
// 上游只返回本机、零在线对端 ⇒ 两面照常出**本机一行**，不出空态文案、不出空容器、
// 不出占位灰行。双面同一条用例取证（桌面 1440 + 手机 390，同一份读数）。
// ════════════════════════════════════════════════════════════════════════════
test.describe('device switcher — only the local device remains (light)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });

  test('both faces render exactly the local row, with zero empty-state copy', async ({ browser }) => {
    const state = makeBackendState();

    // —— 桌面头像菜单 ——
    const dctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const desk = await setupConsolePage(dctx, state, { peers: [] });
    await desk.page.goto('https://relay.test/?device=dev-a');
    await desk.page.waitForSelector('#activity-avatar', { timeout: 20000 });
    await desk.page.locator('#activity-avatar').click();
    const dmenu = desk.page.locator('.fm-context-menu[role="menu"]');
    await expect(dmenu).toBeVisible({ timeout: 10000 });
    await expect(dmenu.locator('[data-device-id]')).toHaveCount(1);
    const only = dmenu.locator('[data-device-id="dev-a"]');
    await expect(only).toHaveAttribute('data-device-current', '1');
    await expect(only).toHaveAttribute('data-device-switchable', '0');
    await expect(only).toContainText('Workstation-A');
    await expect(only).toContainText('本机');
    // 零空态文案 / 零 `›` / 零「切换」/ 零 chevron。
    await expect(dmenu).not.toContainText('账号服务暂未返回设备清单');
    await expect(dmenu).not.toContainText('›');
    await expect(only).not.toContainText('切换');
    await expect(dmenu.locator('.fm-menu-chev')).toHaveCount(0);
    // 标题保留（裁定③）。
    await expect(dmenu).toContainText('切换设备控制台');
    await saveShot(desk.page, 'desktop-avatar-menu-only-self-1440-light.png');
    expect(desk.errors).toEqual([]);
    await dctx.close();

    // —— 手机工作台就地下拉 ——
    const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'light' });
    const mob = await setupConsolePage(mctx, state, { peers: [] });
    await mob.page.goto('https://relay.test/?device=dev-a');
    await mob.page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 20000 });
    await mob.page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
    const switchRow = mob.page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="device-switch"]');
    await expect(switchRow).toBeVisible();
    // 行名保留（裁定③）。
    await expect(switchRow).toContainText('切换设备控制台');
    await switchRow.tap();
    const mmenu = mob.page.locator('#mobile-device-switch-menu');
    await expect(mmenu).toBeVisible({ timeout: 10000 });
    await expect(mmenu.locator('.mf-device-switch-item[data-device-id]')).toHaveCount(1);
    const monly = mmenu.locator('.mf-device-switch-item[data-device-id="dev-a"]');
    await expect(monly).toHaveAttribute('data-device-current', '1');
    await expect(monly).toHaveAttribute('data-device-switchable', '0');
    await expect(monly).toContainText('Workstation-A');
    await expect(monly).toContainText('本机');
    await expect(mmenu).not.toContainText('账号服务暂未返回设备清单');
    await expect(mmenu).not.toContainText('›');
    await expect(monly).not.toContainText('切换');
    await expect(mmenu.locator('.stand-select-item-mark')).toHaveCount(0);
    // 零横向溢出（一行也不许撑破视口）。
    expect(await mob.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await saveShot(mob.page, 'mobile-device-switch-only-self-390-light.png');
    expect(mob.errors).toEqual([]);
    await mctx.close();
  });
});
