import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { installTicketMock } from './nf-ticket-mock.mjs';
import { openHubPage } from './_mobile-dock-nav.mjs';

// Plugin Hub M2（#5282）市场面 e2e：
//   面板三面（已装 / 可用 / 市场）+ 市场搜索 / 能力筛选 / 详情展开 / 安装 / 更新
//   + 四态（加载中 / 空 / 失败可重试 / 正常）；1440 / 390 × 亮 / 暗截图。
const WEB_ROOT = path.resolve(import.meta.dirname, '../src/main/resources/web');
// 截图/证据目录：PLUGIN_HUB_EVIDENCE_DIR 可覆写（默认仓内 test-results/，git 忽略）。
const EVIDENCE_DIR = process.env.PLUGIN_HUB_EVIDENCE_DIR
  || path.resolve(import.meta.dirname, '../test-results/plugin-hub-market');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

function startWebServer() {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const safeRel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
    const filePath = path.resolve(WEB_ROOT, safeRel);
    if (!filePath.startsWith(WEB_ROOT)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    fs.readFile(filePath, (err, buf) => {
      if (err) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

const MARKET_ITEMS = [
  {
    id: 'canvas-pack', latest: '1.2.0', title: '画布包', summary: '在画布中预览表格与波形',
    kind: ['canvas'], tags: ['viewer'], compatible: true,
  },
  {
    id: 'agent-pack', latest: '2.0.0', title: '代理工具包', summary: '为代理增加检索与整理能力',
    kind: ['agent'], tags: ['search'], compatible: true,
  },
];

const DETAIL_CANVAS = {
  id: 'canvas-pack',
  listing: {
    schema: 1,
    id: 'canvas-pack',
    title: { zh: '画布包', en: 'Canvas Pack' },
    summary: { zh: '在画布中预览表格与波形', en: 'Preview tables and waveforms in canvas' },
    description: { zh: '在画布中预览表格与波形，支持常见表格与波形文件。', en: 'Preview tables and waveforms.' },
    kind: ['canvas'],
    tags: ['viewer', 'media'],
    license: 'Apache-2.0',
    minEngine: '2026.12.0',
    sizeBytes: 20480,
    permissionsSummary: ['file.read'],
    publisher: { id: 'stand', displayName: 'Stand Team', class: 'official', verified: true },
  },
  versions: [
    { version: '1.2.0', publishedAt: '2026-12-19T00:00:00Z', requires: { minEngine: '2026.12.0', manifestSchema: '1.0.0' }, artifacts: [] },
    { version: '1.0.0', publishedAt: '2026-11-01T00:00:00Z', requires: { minEngine: '2026.11.0', manifestSchema: '1.0.0' }, artifacts: [] },
  ],
  latest: '1.2.0',
  installed: null,
  updateAvailable: false,
  compatible: true,
};

const DETAIL_AGENT = {
  id: 'agent-pack',
  listing: {
    schema: 1,
    id: 'agent-pack',
    title: { zh: '代理工具包', en: 'Agent Pack' },
    summary: { zh: '为代理增加检索与整理能力', en: 'Adds search and organize tools' },
    description: { zh: '为代理增加检索与整理能力。', en: 'Adds search and organize tools.' },
    kind: ['agent'],
    tags: ['search'],
    license: 'MIT',
    minEngine: '2026.12.0',
    sizeBytes: 10240,
    permissionsSummary: ['file.read'],
    publisher: { id: 'community', displayName: 'Community', class: 'community', verified: false },
  },
  versions: [
    { version: '2.0.0', publishedAt: '2026-12-10T00:00:00Z', requires: { minEngine: '2026.12.0', manifestSchema: '1.0.0' }, artifacts: [] },
  ],
  latest: '2.0.0',
  installed: null,
  updateAvailable: false,
  compatible: true,
};

function makeMockState() {
  return {
    hubMode: 'normal', // normal | empty | error | slow
    installedVersion: '',
    installCalls: [],
    updateCalls: [],
  };
}

async function setupConsole(page, state, { theme = 'light' } = {}) {
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(({ theme }) => {
    localStorage.setItem('nebflow_token', 'test-token');
    localStorage.setItem('neblink_token', 'test-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('nebflow_theme', theme);
    localStorage.setItem('neblink_theme', theme);
    localStorage.setItem('stand_theme', theme);
  }, { theme });

  await installTicketMock(page);

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const json = (obj, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });

    if (p === '/api/bootstrap') {
      return json({
        sessions: [{ id: 'sess-1', title: 'Main', updatedAt: Date.now() }],
        activeSessionId: 'sess-1',
        projects: [{ name: 'stand', path: 'D:/stand/stand' }],
        version: 'test',
      });
    }
    if (p === '/api/plugins') {
      return json({
        plugins: [{
          name: 'visual-report', version: '1.6.0', description: '把数据做成图文并茂的报告',
          type: 'project', author: 'Stand', skills: [{ id: 'report', description: '生成报告' }],
          mcpServers: [], toolsExtension: [], engineTools: [], kind: ['agent'],
          blocked: false, trusted: true, dispatch: { enabled: true },
        }],
        rejected: [],
      });
    }
    if (p === '/api/plugins/updates') return json({ sources: [], updatable: 0 });
    if (p === '/api/plugins/available') {
      return json({
        session: 'sess-1', sessionKnown: true,
        available: [
          {
            name: 'visual-report', version: '1.6.0', description: '把数据做成图文并茂的报告',
            mounted: false, mountable: true, useWhen: '需要把分析整理成报告时',
            skills: [{ id: 'report', description: '生成报告' }],
            tools: { engine: ['report_gen'], builtinGrants: [] },
            mcpServers: [],
          },
          {
            name: 'explorer-toolkit', version: '0.9.0', description: '工作区文件浏览与整理',
            mounted: true, mountable: false,
            skills: [], tools: { engine: [], builtinGrants: [] }, mcpServers: [],
          },
        ],
      });
    }
    if (p === '/api/plugins/hub') {
      if (state.hubMode === 'error') return json({ ok: false, error: 'hub index unreachable (HUB_UNREACHABLE)', code: 'HUB_UNREACHABLE' }, 503);
      if (state.hubMode === 'empty') return json({ plugins: [], total: 0, page: 1, pageSize: 24, totalPages: 1, sequence: 47 });
      if (state.hubMode === 'slow') await new Promise((r) => setTimeout(r, 1800));
      const q = (url.searchParams.get('q') || '').trim();
      const face = (url.searchParams.get('face') || '').trim();
      let items = MARKET_ITEMS.map((it) => {
        const installed = state.installedVersion && it.id === 'canvas-pack'
          ? { name: it.id, version: state.installedVersion, updateAvailable: state.installedVersion !== it.latest }
          : null;
        return { ...it, installed };
      });
      if (face) items = items.filter((it) => it.kind.includes(face));
      if (q) items = items.filter((it) => JSON.stringify(it).includes(q));
      return json({ sequence: 47, updatedAt: '2026-12-19T00:00:00Z', plugins: items, total: items.length, page: 1, pageSize: 24, totalPages: 1 });
    }
    if (p === '/api/plugins/hub/canvas-pack') {
      return json({ ...DETAIL_CANVAS, installed: state.installedVersion ? { name: 'canvas-pack', version: state.installedVersion } : null });
    }
    if (p === '/api/plugins/hub/agent-pack') return json(DETAIL_AGENT);
    const installMatch = p.match(/^\/api\/plugins\/hub\/([^/]+)\/install$/);
    if (installMatch && req.method() === 'POST') {
      const id = decodeURIComponent(installMatch[1]);
      let body = {};
      try { body = req.postDataJSON() || {}; } catch { body = {}; }
      state.installCalls.push({ id, body });
      if (id === 'canvas-pack') state.installedVersion = '1.2.0';
      return json({ ok: true, message: `已安装 ${id}` });
    }
    const updateMatch = p.match(/^\/api\/plugins\/([^/]+)\/source\/update$/);
    if (updateMatch && req.method() === 'POST') {
      const id = decodeURIComponent(updateMatch[1]);
      state.updateCalls.push({ id });
      if (id === 'canvas-pack') state.installedVersion = '1.2.0';
      return json({ ok: true, message: `已更新 ${id}` });
    }
    if (p === '/api/plugins/hub/canvas-pack/install') {
      return json({ ok: false, error: 'unexpected GET' }, 405);
    }
    if (p === '/api/canvas-writer') return json({ role: 'writer', epoch: 1, holder: null });
    if (p === '/api/canvas-writer/claim') return json({ role: 'writer', epoch: 1 });
    if (p === '/api/canvas-writer/release') return json({ ok: true });
    if (p === '/api/canvas-tabs') {
      if (req.method() === 'GET') return json({ tabs: [], activeTabId: null });
      return json({ ok: true, role: 'writer', epoch: 1 });
    }
    if (p === '/api/canvas/notes') return json({ notes: [] });
    if (p === '/api/projects' || p === '/api/projects/list') return json({ projects: [] });
    return json({});
  });

  await page.route('**/agents/**', (route) => route.fulfill({ json: {} }));

  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: msg.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: 'sess-main', agentName: 'Stand', title: 'Plugin Market Test', updatedAt: Date.now() }],
      activeId: 'sess-main',
      folders: [],
    }));
  });
}

async function snap(page, contentSel, name) {
  const loc = page.locator(contentSel).first();
  await expect(loc).toBeVisible({ timeout: 10000 });
  await loc.screenshot({ path: path.join(EVIDENCE_DIR, name), animations: 'disabled' });
}

async function openMarkdownDocInCanvas(page) {
  const docPath = 'D:\\stand\\stand\\sample-market-check.md';
  await page.evaluate((p) => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', {
      detail: {
        id: `file:${p}`,
        itemType: 'markdown',
        title: 'sample-market-check.md',
        absPath: p,
        project: 'stand',
        content: '# Sample Document\n\nBody.\n',
      },
    }));
  }, docPath);
  await page.waitForSelector('.canvas-tab-pane.active .canvas-md-viewer p', { timeout: 10000 });
}

async function openPluginsPanel(page, { mobile }) {
  if (mobile) {
    await page.waitForSelector('body.mobile-layer', { timeout: 15000 });
    await openHubPage(page, 'plugins');
    await page.waitForSelector('.mobile-page[data-page="plugins"].live #plugins-content', { timeout: 10000 });
  } else {
    await page.waitForSelector('#agents-btn', { timeout: 15000 });
    // 桌面侧先让 Canvas 打开（先例会：活动栏按钮驱动已打开的 Canvas 面板）——
    // 复用既有 Canvas 通路打开一份 markdown 文档后再切到插件页。
    await openMarkdownDocInCanvas(page);
    await page.locator('#agents-btn').click();
    await page.waitForSelector('#plugins-content', { timeout: 10000 });
  }
  await expect(page.locator('#plugins-face-tabs')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#plugins-content .plugins-card').first()).toBeVisible({ timeout: 8000 });
}

test.describe('Plugin panel three faces + market (M2 T3 #5282)', () => {
  let server;
  let baseUrl;

  test.beforeAll(async () => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    const started = await startWebServer();
    server = started.server;
    baseUrl = started.baseUrl;
  });

  test.afterAll(async () => {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
  });

  test('desktop 1440 light: 三面切换 + 搜索/筛选/详情/安装/更新 + 四态 + 重试恢复', async ({ page }) => {
    const state = makeMockState();
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupConsole(page, state, { theme: 'light' });
    await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
    await openPluginsPanel(page, { mobile: false });
    const contentSel = '#plugins-content';

    // 已装面：三面切换条在场，原有插件卡照常显示
    const tabs = page.locator('#plugins-face-tabs .ui-seg-tab');
    await expect(tabs).toHaveCount(3);
    await expect(page.locator('#plugins-face-tabs [data-value="installed"]')).toHaveAttribute('aria-selected', 'true');
    await snap(page, contentSel, 'market-installed-1440-light.png');

    // 可用面
    await page.locator('#plugins-face-tabs [data-value="available"]').click();
    await expect(page.locator('[data-available-plugin="visual-report"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-available-plugin="explorer-toolkit"]')).toBeVisible();
    await page.locator('[data-available-item="visual-report"]').click();
    await expect(page.locator('[data-available-plugin="visual-report"] .plugins-item-detail')).toBeVisible();
    await snap(page, contentSel, 'market-available-1440-light.png');

    // 市场面：先进 loading 态（mock 延迟 1.8s），后落 normal 态
    state.hubMode = 'slow';
    await page.locator('#plugins-face-tabs [data-value="market"]').click();
    await expect(page.locator('[data-market-state="loading"]')).toBeVisible({ timeout: 5000 });
    await snap(page, contentSel, 'market-loading-1440-light.png');
    await expect(page.locator('[data-market-state="normal"]')).toBeVisible({ timeout: 10000 });
    const cards = page.locator(`${contentSel} .plugins-card.market`);
    await expect(cards).toHaveCount(2);
    await expect(page.locator('[data-market-plugin="canvas-pack"]')).toContainText('画布包');
    await expect(page.locator('[data-market-plugin="agent-pack"]')).toContainText('代理工具包');
    state.hubMode = 'normal';
    await snap(page, contentSel, 'market-normal-1440-light.png');

    // 搜索：输入即筛（防抖 250ms）
    await page.locator('[data-market-query]').fill('画布');
    await expect(cards).toHaveCount(1, { timeout: 5000 });
    await expect(page.locator('[data-market-plugin="canvas-pack"]')).toBeVisible();
    await page.locator('[data-market-query]').fill('');
    await expect(cards).toHaveCount(2, { timeout: 5000 });

    // 能力筛选：标准 inline 分段条
    await expect(page.locator('#plugins-market-face')).toBeVisible();
    await page.locator('#plugins-market-face [data-value="agent"]').click();
    await expect(cards).toHaveCount(1, { timeout: 5000 });
    await expect(page.locator('[data-market-plugin="agent-pack"]')).toBeVisible();
    await page.locator('#plugins-market-face [data-value="all"]').click();
    await expect(cards).toHaveCount(2, { timeout: 5000 });

    // 详情展开（按需 GET /api/plugins/hub/:id）
    await page.locator('[data-market-item="canvas-pack"]').click();
    const canvasCard = page.locator('[data-market-plugin="canvas-pack"]');
    await expect(canvasCard.locator('.plugins-item-detail')).toBeVisible();
    await expect(canvasCard).toContainText('支持常见表格与波形文件');
    await expect(canvasCard).toContainText('Stand Team');
    await expect(canvasCard).toContainText('Apache-2.0');
    await expect(canvasCard).toContainText('v1.0.0');
    await expect(page.locator('[data-market-install="canvas-pack"]')).toBeVisible();
    await snap(page, contentSel, 'market-detail-1440-light.png');

    // 安装：POST /api/plugins/hub/:id/install
    await page.locator('[data-market-install="canvas-pack"]').click();
    await expect.poll(() => state.installCalls.length, { timeout: 5000 }).toBe(1);
    expect(state.installCalls[0].id).toBe('canvas-pack');
    await expect(page.locator('[data-market-plugin="canvas-pack"]')).toContainText('已安装', { timeout: 8000 });

    // 更新：模拟已装旧版（1.0.0）→ 卡片出现「有新版本」+ 更新钮 → POST /api/plugins/:name/source/update
    state.installedVersion = '1.0.0';
    await page.locator('#plugins-market-face [data-value="agent"]').click();
    await expect(cards).toHaveCount(1, { timeout: 5000 });
    await page.locator('#plugins-market-face [data-value="all"]').click();
    await expect(cards).toHaveCount(2, { timeout: 5000 });
    await page.locator('[data-market-item="canvas-pack"]').click();
    const updBtn = page.locator('[data-market-update="canvas-pack"]');
    await expect(updBtn).toBeVisible({ timeout: 5000 });
    await snap(page, contentSel, 'market-updatable-1440-light.png');
    await updBtn.click();
    await expect.poll(() => state.updateCalls.length, { timeout: 5000 }).toBe(1);
    expect(state.updateCalls[0].id).toBe('canvas-pack');

    // 空态：市场返回 0 条
    await expect(page.locator('[data-market-state="normal"]')).toBeVisible({ timeout: 8000 });
    state.hubMode = 'empty';
    await page.locator('#plugins-market-face [data-value="agent"]').click();
    await expect(page.locator('[data-market-state="empty"]')).toBeVisible({ timeout: 5000 });
    await snap(page, contentSel, 'market-empty-1440-light.png');
    state.hubMode = 'normal';
    await page.locator('#plugins-market-face [data-value="all"]').click();
    await expect(page.locator('[data-market-state="normal"]')).toBeVisible({ timeout: 5000 });

    // 失败态 + 重试恢复
    state.hubMode = 'error';
    await page.locator('#plugins-market-face [data-value="canvas"]').click();
    await expect(page.locator('[data-market-state="error"]')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('[data-market-retry]')).toBeVisible();
    // 服务端原文透出（修前被吞）+ HUB_UNREACHABLE 分型提示
    await expect(page.locator('[data-market-error-detail]')).toContainText('HUB_UNREACHABLE');
    await snap(page, contentSel, 'market-error-1440-light.png');
    state.hubMode = 'normal';
    await page.locator('[data-market-retry]').click();
    await expect(page.locator('[data-market-state="normal"]')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('[data-market-plugin="canvas-pack"]')).toBeVisible();
    await snap(page, contentSel, 'market-recovered-1440-light.png');
  });

  const combos = [
    { name: '1440-dark', width: 1440, height: 900, theme: 'dark', mobile: false },
    { name: '390-light', width: 390, height: 844, theme: 'light', mobile: true },
    { name: '390-dark', width: 390, height: 844, theme: 'dark', mobile: true },
  ];

  for (const combo of combos) {
    test(`${combo.name}: 三面 + 市场四态截图（无溢出/遮挡）`, async ({ page }) => {
      const state = makeMockState();
      await page.setViewportSize({ width: combo.width, height: combo.height });
      await setupConsole(page, state, { theme: combo.theme });
      await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
      await openPluginsPanel(page, { mobile: combo.mobile });
      const contentSel = combo.mobile ? '.mobile-page.live #plugins-content' : '#plugins-content';

      await expect(page.locator('#plugins-face-tabs .ui-seg-tab')).toHaveCount(3);
      await snap(page, contentSel, `market-installed-${combo.name}.png`);

      await page.locator('#plugins-face-tabs [data-value="available"]').click();
      await expect(page.locator('[data-available-plugin="visual-report"]')).toBeVisible({ timeout: 8000 });
      await snap(page, contentSel, `market-available-${combo.name}.png`);

      // 市场 loading → normal
      state.hubMode = 'slow';
      await page.locator('#plugins-face-tabs [data-value="market"]').click();
      await expect(page.locator('[data-market-state="loading"]')).toBeVisible({ timeout: 5000 });
      await snap(page, contentSel, `market-loading-${combo.name}.png`);
      await expect(page.locator('[data-market-state="normal"]')).toBeVisible({ timeout: 10000 });
      state.hubMode = 'normal';
      await snap(page, contentSel, `market-normal-${combo.name}.png`);

      // 详情展开
      await page.locator('[data-market-item="canvas-pack"]').click();
      await expect(page.locator('[data-market-plugin="canvas-pack"] .plugins-item-detail')).toBeVisible();
      await expect(page.locator('[data-market-plugin="canvas-pack"]')).toContainText('Stand Team', { timeout: 5000 });
      await snap(page, contentSel, `market-detail-${combo.name}.png`);

      // 空态
      state.hubMode = 'empty';
      await page.locator('#plugins-market-face [data-value="agent"]').click();
      await expect(page.locator('[data-market-state="empty"]')).toBeVisible({ timeout: 5000 });
      await snap(page, contentSel, `market-empty-${combo.name}.png`);

      // 失败态 → 重试恢复
      state.hubMode = 'error';
      await page.locator('#plugins-market-face [data-value="canvas"]').click();
      await expect(page.locator('[data-market-state="error"]')).toBeVisible({ timeout: 5000 });
      await expect(page.locator('[data-market-retry]')).toBeVisible();
      await expect(page.locator('[data-market-error-detail]')).toContainText('HUB_UNREACHABLE');
      await snap(page, contentSel, `market-error-${combo.name}.png`);
      state.hubMode = 'normal';
      await page.locator('[data-market-retry]').click();
      await expect(page.locator('[data-market-state="normal"]')).toBeVisible({ timeout: 5000 });

      // 面板无横向溢出（内容不超出可视宽度）
      const overflow = await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return { ok: false, scrollW: 0, clientW: 0 };
        return { ok: el.scrollWidth <= el.clientWidth + 1, scrollW: el.scrollWidth, clientW: el.clientWidth };
      }, contentSel);
      expect(overflow.ok, `horizontal overflow: ${JSON.stringify(overflow)}`).toBe(true);
    });
  }
});
