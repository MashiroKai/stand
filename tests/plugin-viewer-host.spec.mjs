// plugin-viewer-host.spec.mjs — Canvas plugin viewer host E2E (plugin system SPEC §3, M1b/M1c).
//
// Standalone script (`node tests/plugin-viewer-host.spec.mjs`; excluded from
// `playwright test` collection because it has no @playwright/test import).
//
// Real frontend code, mocked backend (/api/** + WS pop.readFile + ticket/nf-file):
//   ① render: `.vcd` → plugin viewer iframe (.plugin-viewer-frame) sandboxed in
//      srcdoc, plugin renders (canvas drawn, rendered state), CSP violations = 0,
//      zero external network requests, opaque sandbox (no host DOM/storage);
//   ② theme: host theme switch (documentElement data-theme) pushes tokens into
//      the frame (plugin.onTheme redraw path);
//   ③ export permission: frame `window.__standViewer.export()` resolves (host.export
//      with declared `export` permission);
//   ④ panel + end-to-end "open → render → disable → fallback → re-enable":
//      plugin panel shows the viewer row (extensions, permissions, shared toggle);
//      toggling off POSTs /api/plugins/vcd-viewer/viewers/vcd/toggle and the next
//      `.vcd` open falls back to the built-in viewer; toggling on restores it;
//   ⑤ runtime error fallback: plugin calls error() → unified error card (no file
//      content leak) → "open with default" remembers openWith=builtin and falls
//      back to the text reader;
//   ⑥ load error fallback: entry fetch 404 → error card;
//   ⑦ unknown binary `.gds`: binary plugin viewer error → "open with default" →
//      built-in fallback chain lands on the hex preview (viewers/hex.js) fed by
//      the ticket/nf-file byte leg; download link present.

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { installTicketMock } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const WEB_DIR = resolve(ROOT, 'src/main/resources/web');
const VCD_HTML = readFileSync(resolve(ROOT, 'examples/vcd-viewer/viewers/vcd.html'), 'utf8');
const SAMPLE_VCD = readFileSync(resolve(ROOT, 'examples/vcd-viewer/sample.vcd'), 'utf8');
const PORT = Number(process.env.PORT || 8193);
const BASE = `http://127.0.0.1:${PORT}`;
const FIX_DIR = join(tmpdir(), 'plugin-viewer-host-fixtures');
const SHOTS_DIR = process.env.SHOTS_DIR || resolve(ROOT, '.nebflow/evidence/20261217_plugin_m1/plugin-viewer');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function ok(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : ` — ${detail}`}`);
  return !!cond;
}

/* ───────────── static server (real web/ tree) ───────────── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
};
const webServer = createServer((req, res) => {
  const url = new URL(req.url, BASE);
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => webServer.listen(PORT, '127.0.0.1', r));

/* ───────────── fixtures ───────────── */
rmSync(FIX_DIR, { recursive: true, force: true });
mkdirSync(FIX_DIR, { recursive: true });
const sampleVcd = join(FIX_DIR, 'sample.vcd');
writeFileSync(sampleVcd, SAMPLE_VCD);
const afterDisableVcd = join(FIX_DIR, 'after-disable.vcd');
writeFileSync(afterDisableVcd, '$timescale 1ns $end\n$scope module x $end\n$var wire 1 ! a $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n#5\n1!\n');
const afterEnableVcd = join(FIX_DIR, 'after-enable.vcd');
writeFileSync(afterEnableVcd, SAMPLE_VCD);
const badVcd = join(FIX_DIR, 'bad.vcd');
writeFileSync(badVcd, '$timescale 1ns $end\n// SECRET-VCD-MARKER-不得到错误卡\n#0\n');
const errorVcd = join(FIX_DIR, 'error.vcd');
writeFileSync(errorVcd, SAMPLE_VCD);
const sampleGds = join(FIX_DIR, 'sample.gds');
writeFileSync(sampleGds, Buffer.from([0x00, 0x06, 0x00, 0x02, 0x47, 0x44, 0x53, 0x49, 0x49, 0x0a, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46]));

/* ───────────── mock backend state ───────────── */
const state = {
  viewerEnabled: true,
  gdsViewerEnabled: true,
  /** 'ok' | 'error' | 'missing' */
  vcdEntry: 'ok',
  openWith: {},
  toggles: [],
  openWithPosts: [],
  externalRequests: [],
};

const errorEntryHtml = '<!doctype html><html><head></head><body><script>window.__standViewer.error({ message: "simulated plugin failure" });</script></body></html>';

function vcdManifest() {
  const enabled = state.viewerEnabled;
  return {
    name: 'vcd-viewer',
    version: '0.1.0',
    description: 'Example Canvas viewer plugin (VCD waveform)',
    author: 'Stand',
    trusted: true,
    blocked: false,
    contentChanged: false,
    dispatch: { enabled: true, authorEnabled: true, transitionActive: false, reason: '' },
    skills: [], mcpServers: [], toolsExtension: [], engineTools: [],
    kind: ['canvas'],
    engines: { stand: '>=2026.12.0' },
    viewers: [{
      plugin: 'vcd-viewer', id: 'vcd', fullId: 'vcd-viewer/vcd', name: 'vcd',
      label: { en: 'VCD Waveform', zh: 'VCD 波形' },
      extensions: ['.vcd'], mimeTypes: ['text/x-vcd'], binary: false, priority: 100,
      entry: 'viewers/vcd.html', permissions: ['file.read', 'export'],
      minEngine: '2026.12.0', executable: true, enabled,
      effective: enabled, unavailableReason: enabled ? null : 'disabled',
    }],
    warnings: [],
  };
}

function gdsManifest() {
  const enabled = state.gdsViewerEnabled;
  return {
    name: 'gds-viewer',
    version: '0.1.0',
    description: 'Binary viewer fixture (GDS)',
    author: 'Spec',
    trusted: true,
    blocked: false,
    contentChanged: false,
    dispatch: { enabled: true, authorEnabled: true, transitionActive: false, reason: '' },
    skills: [], mcpServers: [], toolsExtension: [], engineTools: [],
    kind: ['canvas'],
    engines: {},
    viewers: [{
      plugin: 'gds-viewer', id: 'gds', fullId: 'gds-viewer/gds', name: 'gds',
      label: { en: 'GDS Layout' },
      extensions: ['.gds'], mimeTypes: ['application/octet-stream'], binary: true, priority: 100,
      entry: 'viewers/gds.html', permissions: ['file.read'],
      minEngine: null, executable: true, enabled,
      effective: enabled, unavailableReason: enabled ? null : 'disabled',
    }],
    warnings: [],
  };
}

async function nfFileRoute(route) {
  const url = new URL(route.request().url());
  if (!url.searchParams.has('ticket')) {
    return route.fulfill({ status: 401, contentType: 'text/plain', body: 'Missing ticket' });
  }
  const p = url.searchParams.get('path') || '';
  try {
    const body = readFileSync(p);
    return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/octet-stream' }, body });
  } catch {
    return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
  }
}

async function assetsRoute(route) {
  const url = new URL(route.request().url());
  const pathname = decodeURIComponent(url.pathname);
  if (pathname === '/api/plugin-assets/vcd-viewer/viewers/vcd.html') {
    if (state.vcdEntry === 'missing') return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    if (state.vcdEntry === 'error') return route.fulfill({ status: 200, contentType: 'text/html', body: errorEntryHtml });
    return route.fulfill({ status: 200, contentType: 'text/html', body: VCD_HTML });
  }
  if (pathname === '/api/plugin-assets/gds-viewer/viewers/gds.html') {
    return route.fulfill({ status: 200, contentType: 'text/html', body: errorEntryHtml });
  }
  return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
}

/* ───────────── boot ───────────── */
let LAST = null;
async function boot(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await ctx.addInitScript(() => {
    // addInitScript also runs in sandboxed plugin frames (opaque origin) where
    // localStorage throws SecurityError — guard so it never becomes a pageerror.
    try {
      localStorage.setItem('nebflow_token', 't');
      localStorage.setItem('neblink_token', 't');
      localStorage.setItem('nebflow_locale', 'zh-CN');
      localStorage.setItem('neblink_locale', 'zh-CN');
    } catch { /* sandboxed frame */ }
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  await page.emulateMedia({ colorScheme: 'dark' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String((e && (e.stack || e.message)) || e).slice(0, 300)));
  page.on('request', (r) => {
    const u = r.url();
    if (/^https?:\/\//i.test(u) && !u.startsWith(BASE)) state.externalRequests.push(u);
  });
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  await installTicketMock(page);
  await page.route(/\/api\/nf-file\?/, nfFileRoute);
  await page.route(/\/api\/plugins$/, (r) => {
    if (r.request().method() !== 'GET') return r.fulfill({ json: {} });
    return r.fulfill({
      json: {
        plugins: [vcdManifest(), gdsManifest()],
        rejected: [],
        viewerPrefs: { openWith: { ...state.openWith } },
      },
    });
  });
  await page.route(/\/api\/plugins\/viewer-prefs\/open-with$/, (r) => {
    let body = {};
    try { body = JSON.parse(r.request().postData() || '{}'); } catch { body = {}; }
    state.openWithPosts.push(body);
    if (body.clear) delete state.openWith[body.ext];
    else if (body.viewer) state.openWith[body.ext] = body.viewer;
    return r.fulfill({ json: { ok: true, ext: body.ext || '', openWith: state.openWith[body.ext] || null } });
  });
  await page.route(/\/api\/plugins\/[^/]+\/viewers\/[^/]+\/toggle$/, (r) => {
    const m = r.request().url().match(/plugins\/([^/]+)\/viewers\/([^/]+)\/toggle/);
    let body = {};
    try { body = JSON.parse(r.request().postData() || '{}'); } catch { body = {}; }
    const plugin = decodeURIComponent(m?.[1] || '');
    const viewer = decodeURIComponent(m?.[2] || '');
    const next = typeof body.enabled === 'boolean'
      ? body.enabled
      : (plugin === 'gds-viewer' ? !state.gdsViewerEnabled : !state.viewerEnabled);
    if (plugin === 'gds-viewer') state.gdsViewerEnabled = next;
    else if (plugin === 'vcd-viewer') state.viewerEnabled = next;
    state.toggles.push({ plugin, viewer, enabled: next });
    return r.fulfill({ json: { ok: true, plugin, viewer, enabled: next } });
  });
  await page.route(/\/api\/plugin-assets\//, assetsRoute);
  await page.route('**/api/agents', (r) => r.fulfill({ json: { agents: [{ name: 'Nebula', displayName: 'Nebula', description: 'orchestrator', category: 'standalone', layer: 'global' }] } }));
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') {
        return ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
      if (m.type !== 'pop.readFile') return;
      const rawPath = String(m.path || '');
      try {
        const buf = readFileSync(rawPath);
        const ext = (rawPath.split('.').pop() || '').toLowerCase();
        let itemType = 'code';
        let binary = false;
        if (ext === 'vcd') itemType = state.viewerEnabled ? 'plugin:vcd-viewer/vcd' : 'code';
        else if (ext === 'gds') { itemType = state.gdsViewerEnabled ? 'plugin:gds-viewer/gds' : 'code'; binary = true; }
        const msg = { type: 'fileContent', path: rawPath, absPath: rawPath, itemType, fileName: rawPath.split(/[\\/]/).pop(), size: buf.length };
        if (!binary) msg.content = buf.toString('utf8');
        ws.send(JSON.stringify(msg));
      } catch (e) {
        ws.send(JSON.stringify({ type: 'fileContent', error: String((e && e.message) || e), path: rawPath, absPath: rawPath }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'sess-1', folders: [] }));
    ws.send(JSON.stringify({ type: 'serverConfig', mcpServers: [], streamTimeoutMs: 60000, version: 'test', thinking: {}, workSchedule: {}, tools: [] }));
  });
  await page.goto(BASE + '/index.html', { waitUntil: 'load', timeout: 40000 });
  await page.waitForSelector('#activity-bar', { state: 'attached', timeout: 25000 });
  await page.evaluate(() => { document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove()); });
  await page.waitForSelector('#plugins-content .plugins-card[data-plugin="vcd-viewer"]', { timeout: 10000 });
  await sleep(300);
  const h = { ctx, page, errors };
  LAST = h;
  return h;
}

async function openPath(page, absPath, { itemType = '', content = '', size = 0 } = {}) {
  await page.evaluate(({ absPath, itemType, content, size }) => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', {
      detail: { id: 'file:' + absPath, itemType, content, absPath, size, title: absPath.split(/[\\/]/).pop() },
    }));
  }, { absPath, itemType, content, size });
}

async function openPluginsPanel(page) {
  await page.evaluate(() => import('/js/plugins.js').then((m) => m.openPlugins()));
  await page.waitForSelector('#plugins-content .plugins-card[data-plugin="vcd-viewer"]', { timeout: 8000 });
  await sleep(200);
}

async function invalidateViewerCache(page) {
  await page.evaluate(() => import('/js/pluginViewerHost.js').then((m) => m.invalidatePluginViewerCache()));
}

/** Wait for the pane whose data-tab-id ends with `base` to reach plugin state `st`. */
const waitPanePluginState = (page, base, st, timeout = 15000) => page.waitForFunction(([b, s]) => {
  const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => (p.dataset.tabId || '').endsWith(b));
  return !!pane && pane.dataset.pluginViewerState === s;
}, [base, st], { timeout });

/** Read the visible viewer-error notice pill (canvasNotify mounts pills in #canvas-notify-host). */
const readErrorCard = (page) => page.evaluate(() => {
  const pills = [...document.querySelectorAll('#canvas-notify-host [data-plugin-viewer-error], [data-plugin-viewer-error]')];
  const pill = pills.find((el) => el.getClientRects().length > 0) || pills[pills.length - 1] || null;
  return {
    found: !!pill,
    visible: pill ? pill.getClientRects().length > 0 : false,
    fullId: pill?.getAttribute('data-plugin-viewer-error') || null,
    text: pill?.textContent || '',
    openDefault: !!pill?.querySelector('[data-plugin-viewer-open-default]'),
    retry: !!pill?.querySelector('[data-plugin-viewer-retry]'),
    disable: !!pill?.querySelector('[data-plugin-viewer-disable]'),
  };
});

const clickErrorCardAction = (page, attr) => page.evaluate((a) => {
  const pills = [...document.querySelectorAll('[data-plugin-viewer-error]')];
  const pill = pills.find((el) => el.getClientRects().length > 0) || null;
  const btn = pill?.querySelector(`[${a}]`);
  if (!btn) return false;
  btn.click();
  return true;
}, attr);

async function shot(page, name) {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const out = join(SHOTS_DIR, name);
  await page.screenshot({ path: out, fullPage: false });
  console.log(`  [shot] ${out}`);
  return out;
}

/* ═══════════════════════════ main ═══════════════════════════ */
const browser = await chromium.launch();
const { page, errors } = await boot(browser);

/* ── ① open .vcd → plugin viewer renders ── */
console.log('\n== ① plugin viewer renders .vcd ==');
await openPath(page, sampleVcd);
try { await waitPanePluginState(page, 'sample.vcd', 'rendered', 15000); } catch { /* asserted below */ }
const r1 = await page.evaluate(() => {
  const pane = document.querySelector('.canvas-tab-pane.active');
  const iframe = pane && pane.querySelector('iframe.plugin-viewer-frame');
  return {
    state: pane?.dataset.pluginViewerState || null,
    viewer: pane?.dataset.pluginViewer || null,
    hasIframe: !!iframe,
    sandbox: iframe?.getAttribute('sandbox') || null,
    cspViolations: pane?.dataset.pluginViewerCspViolations || '0',
    hasMonaco: !!pane?.querySelector('.monaco-editor'),
  };
});
ok('plugin view state = rendered, fullId recorded', r1.state === 'rendered' && r1.viewer === 'vcd-viewer/vcd', JSON.stringify(r1));
ok('sandboxed srcdoc iframe present (allow-scripts only)', r1.hasIframe && r1.sandbox === 'allow-scripts', JSON.stringify(r1));
ok('no Monaco fallback on the plugin path', r1.hasMonaco === false, JSON.stringify(r1));
const frame = page.frames().find((f) => f !== page.mainFrame() && f.url() === 'about:srcdoc') || null;
let frameInfo = null;
try {
  frameInfo = !frame ? { error: 'no frame' } : await frame.evaluate(() => ({
    meta: document.getElementById('meta')?.textContent || '',
    title: document.getElementById('title')?.textContent || '',
    canvases: document.querySelectorAll('canvas').length,
  }));
} catch (e) { frameInfo = { error: String(e).slice(0, 120) }; }
ok('frame parsed VCD (3 signals · timescale)', /3 signals/.test(frameInfo?.meta || '') && /timescale 1ns/.test(frameInfo?.meta || ''), JSON.stringify(frameInfo));
const canvasDrawn = !frame ? { ok: false, reason: 'no frame' } : await frame.evaluate(() => {
  const c = document.getElementById('wave');
  if (!c) return { ok: false, reason: 'no canvas' };
  const g = c.getContext('2d');
  const { width, height } = c;
  if (!width || !height) return { ok: false, reason: `empty canvas ${width}x${height}` };
  const data = g.getImageData(0, 0, width, height).data;
  const colors = new Set();
  for (let i = 0; i < data.length; i += 4 * 97) colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
  return { ok: colors.size > 1, colors: colors.size, width, height };
});
ok('waveform canvas drawn (multiple colors)', canvasDrawn && canvasDrawn.ok === true, JSON.stringify(canvasDrawn));
await shot(page, '01-plugin-viewer-rendered.png');

ok('CSP violations = 0', r1.cspViolations === '0', String(r1.cspViolations));
ok('no external network requests from the page/frame', state.externalRequests.length === 0, JSON.stringify(state.externalRequests.slice(0, 3)));

const isol = !frame ? { parentDom: true, storageBlocked: false, error: 'no frame' } : await frame.evaluate(() => {
  let parentDom = false;
  try { parentDom = !!(window.parent && window.parent.document && window.parent.document.body); } catch { parentDom = false; }
  let storageBlocked = false;
  try { void window.localStorage.getItem('nebflow_token'); storageBlocked = false; } catch { storageBlocked = true; }
  return { parentDom, storageBlocked };
});
ok('opaque sandbox: no host DOM / no host localStorage', isol.parentDom === false && isol.storageBlocked === true, JSON.stringify(isol));

/* ── ② theme switch pushes tokens ── */
console.log('\n== ② theme switch ==');
const readTheme = () => frame.evaluate(() => ({
  style: document.getElementById('nf-stand-theme')?.textContent || '',
  surface: getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(),
}));
const themeBefore = await readTheme();
await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
await sleep(400);
const themeAfter = await readTheme();
ok('host theme switch pushes new tokens into the frame',
  themeAfter.style && themeAfter.style !== themeBefore.style && themeAfter.surface !== themeBefore.surface,
  JSON.stringify({ before: themeBefore.surface, after: themeAfter.surface }));
await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
await sleep(300);

/* ── ③ host.export permission ── */
console.log('\n== ③ host.export permission ==');
const exportResult = await frame.evaluate(async () => {
  try {
    const res = await window.__standViewer.export({ name: 'wave.png', mime: 'image/png', data: new Uint8Array([1, 2, 3]).buffer });
    return { ok: true, res };
  } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
}).catch((e) => ({ ok: false, err: String(e).slice(0, 120) }));
ok('host.export resolves with declared export permission', exportResult.ok === true && exportResult.res?.ok === true, JSON.stringify(exportResult));

/* ── ④ panel viewer row + disable → fallback → re-enable ── */
console.log('\n== ④ panel viewer row / disable fallback / re-enable ==');
await openPluginsPanel(page);
await page.click('.plugins-card[data-plugin="vcd-viewer"] [data-plugin-item]');
await sleep(200);
const panelState = await page.evaluate(() => {
  const card = document.querySelector('.plugins-card[data-plugin="vcd-viewer"]');
  const row = card?.querySelector('.plugins-viewer-row[data-viewer-row="vcd-viewer/vcd"]');
  const sw = row?.querySelector('[data-viewer-toggle="vcd-viewer/vcd"]');
  return {
    viewersSection: !!card?.querySelector('.plugins-viewers'),
    rowPresent: !!row,
    ext: row?.querySelector('.plugins-viewer-ext')?.textContent || '',
    perms: [...(row?.querySelectorAll('.plugins-viewer-perm') || [])].map((el) => el.getAttribute('data-viewer-perm')),
    toggleOn: sw?.classList.contains('on') ?? null,
    toggleRole: sw?.getAttribute('role') || null,
    kindPill: card?.querySelector('.plugins-kind-pill[data-plugin-kind="canvas"]')?.textContent || '',
  };
});
ok('panel shows viewer row: extension .vcd + permissions + shared switch',
  panelState.viewersSection && panelState.rowPresent && panelState.ext === '.vcd'
  && panelState.perms.join(',') === 'file.read,export' && panelState.toggleRole === 'switch' && panelState.toggleOn === true,
  JSON.stringify(panelState));
ok('panel shows Canvas kind pill', !!panelState.kindPill, JSON.stringify(panelState));
await shot(page, '04-panel-viewer-row.png');

const togglesBefore = state.toggles.length;
await page.click('[data-viewer-toggle="vcd-viewer/vcd"]');
await page.waitForFunction(() => {
  const row = document.querySelector('.plugins-viewer-row[data-viewer-row="vcd-viewer/vcd"]');
  const sw = row?.querySelector('[data-viewer-toggle]');
  const tag = row?.querySelector('[data-viewer-disabled-tag]');
  return sw && !sw.classList.contains('on') && sw.getAttribute('aria-checked') === 'false'
    && row.getAttribute('data-viewer-enabled') === 'false' && tag && tag.hidden === false;
}, { timeout: 8000 }).catch(() => {});
const offState = await page.evaluate(() => {
  const row = document.querySelector('.plugins-viewer-row[data-viewer-row="vcd-viewer/vcd"]');
  return {
    toggleOn: row?.querySelector('[data-viewer-toggle]')?.classList.contains('on') ?? null,
    rowEnabled: row?.getAttribute('data-viewer-enabled'),
    tagHidden: row?.querySelector('[data-viewer-disabled-tag]')?.hidden ?? null,
  };
});
ok('clicking viewer toggle POSTs toggle(enabled=false) and converges in place',
  state.toggles.length === togglesBefore + 1
  && JSON.stringify(state.toggles[state.toggles.length - 1]) === JSON.stringify({ plugin: 'vcd-viewer', viewer: 'vcd', enabled: false })
  && offState.toggleOn === false && offState.rowEnabled === 'false' && offState.tagHidden === false,
  JSON.stringify({ toggles: state.toggles, offState }));

// Fallback after disable: next .vcd opens with the built-in viewer.
await openPath(page, afterDisableVcd);
await page.waitForFunction(() => {
  const pane = document.querySelector('.canvas-tab-pane.active');
  return pane && (pane.dataset.tabId || '').endsWith('after-disable.vcd')
    && (pane.querySelector('.monaco-editor') || (pane.textContent || '').length > 0);
}, { timeout: 12000 }).catch(() => {});
const disabledPane = await page.evaluate(() => {
  const pane = document.querySelector('.canvas-tab-pane.active');
  return {
    hasFrame: !!pane?.querySelector('iframe.plugin-viewer-frame'),
    hasMonaco: !!pane?.querySelector('.monaco-editor'),
    pluginState: pane?.dataset.pluginViewerState || null,
    textLen: (pane?.textContent || '').length,
  };
});
ok('disabled viewer: .vcd falls back to built-in viewer (no plugin frame, built-in rendered)',
  disabledPane.hasFrame === false && (disabledPane.hasMonaco || disabledPane.textLen > 0),
  JSON.stringify(disabledPane));
await shot(page, '04-after-disable-builtin-fallback.png');

// Re-enable through the panel toggle.
await openPluginsPanel(page);
await page.click('.plugins-card[data-plugin="vcd-viewer"] [data-plugin-item]');
await sleep(200);
const t2 = state.toggles.length;
await page.click('[data-viewer-toggle="vcd-viewer/vcd"]');
await page.waitForFunction(() => {
  const sw = document.querySelector('[data-viewer-toggle="vcd-viewer/vcd"]');
  return sw && sw.classList.contains('on') && sw.getAttribute('aria-checked') === 'true';
}, { timeout: 6000 }).catch(() => {});
ok('re-enable toggle POSTs enabled=true', state.toggles.length === t2 + 1 && state.toggles[state.toggles.length - 1]?.enabled === true,
  JSON.stringify(state.toggles.slice(-1)));
await invalidateViewerCache(page);
await openPath(page, afterEnableVcd);
try { await waitPanePluginState(page, 'after-enable.vcd', 'rendered', 15000); } catch { /* asserted below */ }
const r2 = await page.evaluate(() => {
  const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => (p.dataset.tabId || '').endsWith('after-enable.vcd'));
  return { state: pane?.dataset.pluginViewerState || null, hasFrame: !!pane?.querySelector('iframe.plugin-viewer-frame') };
});
ok('re-enabled viewer: .vcd renders through the plugin viewer again', r2.state === 'rendered' && r2.hasFrame === true, JSON.stringify(r2));

/* ── ⑤ runtime error → error card → open with default → text fallback ── */
console.log('\n== ⑤ runtime error fallback ==');
state.vcdEntry = 'error';
await invalidateViewerCache(page);
await openPath(page, errorVcd);
try { await waitPanePluginState(page, 'error.vcd', 'error', 12000); } catch { /* asserted below */ }
const errCard = await readErrorCard(page);
const errPane = await page.evaluate(() => {
  const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => (p.dataset.tabId || '').endsWith('error.vcd'));
  return {
    state: pane?.dataset.pluginViewerState || null,
    hasIframe: !!pane?.querySelector('iframe.plugin-viewer-frame'),
  };
});
ok('runtime plugin error shows the unified error card with 3 actions',
  errPane.state === 'error' && errCard.found && errCard.visible && errCard.fullId === 'vcd-viewer/vcd'
  && errCard.openDefault && errCard.retry && errCard.disable && !errPane.hasIframe,
  JSON.stringify({ errPane, ...errCard, text: errCard.text.slice(0, 120) }));
ok('error card does not leak file content',
  !/SECRET-VCD-MARKER/.test(errCard.text) && !/timescale/.test(errCard.text),
  errCard.text.slice(0, 120));
await shot(page, '05-plugin-viewer-error-card.png');

const postsBefore = state.openWithPosts.length;
const clickedDefault = await clickErrorCardAction(page, 'data-plugin-viewer-open-default');
await sleep(1500);
const fallbackPane = await page.evaluate(() => {
  const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => (p.dataset.tabId || '').endsWith('error.vcd'));
  return {
    hasFrame: !!pane?.querySelector('iframe.plugin-viewer-frame'),
    hasTextReader: !!pane?.querySelector('.canvas-txt-scroll'),
    hasMonaco: !!pane?.querySelector('.monaco-editor'),
    hasHex: !!pane?.querySelector('.canvas-hex-dump'),
    state: pane?.dataset.pluginViewerState || null,
  };
});
ok('open-with-default remembers "builtin" for .vcd',
  clickedDefault && state.openWithPosts.length === postsBefore + 1
  && JSON.stringify(state.openWithPosts[state.openWithPosts.length - 1]) === JSON.stringify({ ext: '.vcd', viewer: 'builtin' })
  && state.openWith['.vcd'] === 'builtin',
  JSON.stringify({ clickedDefault, posts: state.openWithPosts }));
ok('open-with-default falls back to the built-in text viewer (no plugin frame)',
  fallbackPane.hasFrame === false
  && (fallbackPane.hasTextReader || fallbackPane.hasMonaco)
  && fallbackPane.state === 'fallback',
  JSON.stringify(fallbackPane));
await shot(page, '05-open-with-default-fallback.png');

// Clear the remembered openWith so later scenarios use the default chain.
state.openWith = {};
await invalidateViewerCache(page);

/* ── ⑥ load error (entry fetch 404) ── */
console.log('\n== ⑥ load error fallback ==');
state.vcdEntry = 'missing';
await invalidateViewerCache(page);
await openPath(page, badVcd);
try { await waitPanePluginState(page, 'bad.vcd', 'error', 12000); } catch { /* asserted below */ }
const loadCard = await readErrorCard(page);
const loadPane = await page.evaluate(() => {
  const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => (p.dataset.tabId || '').endsWith('bad.vcd'));
  return {
    state: pane?.dataset.pluginViewerState || null,
    hasIframe: !!pane?.querySelector('iframe.plugin-viewer-frame'),
  };
});
ok('entry 404 shows the error card (no content leak)',
  loadPane.state === 'error' && loadCard.found && loadCard.visible && loadCard.openDefault
  && !/SECRET-VCD-MARKER/.test(loadCard.text),
  JSON.stringify({ loadPane, ...loadCard, text: loadCard.text.slice(0, 120) }));

/* ── ⑦ unknown binary .gds → hex preview (binary fallback path) ── */
console.log('\n== ⑦ unknown binary .gds → hex fallback ==');
state.vcdEntry = 'ok';
await invalidateViewerCache(page);
await openPath(page, sampleGds);
try { await waitPanePluginState(page, 'sample.gds', 'error', 12000); } catch { /* asserted below */ }
const gdsCard = await readErrorCard(page);
const gdsPane = await page.evaluate(() => {
  const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => (p.dataset.tabId || '').endsWith('sample.gds'));
  return { state: pane?.dataset.pluginViewerState || null, hasIframe: !!pane?.querySelector('iframe.plugin-viewer-frame') };
});
ok('binary .gds plugin viewer error shows the error card',
  gdsPane.state === 'error' && gdsCard.found && gdsCard.visible && gdsCard.fullId === 'gds-viewer/gds' && !gdsPane.hasIframe,
  JSON.stringify({ gdsPane, ...gdsCard, text: gdsCard.text.slice(0, 120) }));
const clickedGdsDefault = await clickErrorCardAction(page, 'data-plugin-viewer-open-default');
await page.waitForFunction(() => {
  const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => (p.dataset.tabId || '').endsWith('sample.gds'));
  const dump = pane?.querySelector('.canvas-hex-dump');
  return !!(dump && (dump.textContent || '').length > 0);
}, { timeout: 12000 }).catch(() => {});
const hexState = await page.evaluate(() => {
  const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => (p.dataset.tabId || '').endsWith('sample.gds'));
  return {
    hasHex: !!pane?.querySelector('.canvas-hex-dump'),
    dump: pane?.querySelector('.canvas-hex-dump')?.textContent || '',
    hasDownload: !!pane?.querySelector('.canvas-hex-download'),
    hasFrame: !!pane?.querySelector('iframe.plugin-viewer-frame'),
    hasMonaco: !!pane?.querySelector('.monaco-editor'),
    state: pane?.dataset.pluginViewerState || null,
  };
});
ok('unknown binary .gds lands on the hex preview (offset + hex + ASCII)',
  clickedGdsDefault && hexState.hasHex && /00000000/.test(hexState.dump) && /GDSII/.test(hexState.dump) && !hexState.hasFrame && !hexState.hasMonaco,
  JSON.stringify({ clickedGdsDefault, hasHex: hexState.hasHex, dump: hexState.dump.slice(0, 120), hasFrame: hexState.hasFrame }));
ok('hex preview offers the download link', hexState.hasDownload === true, JSON.stringify(hexState));
ok('open-with-default remembered builtin for .gds', state.openWith['.gds'] === 'builtin', JSON.stringify(state.openWith));
await shot(page, '07-gds-hex-fallback.png');

/* ── page errors ── */
console.log('\n== page errors ==');
ok('zero pageerror across the run', errors.length === 0, errors.join(' | ').slice(0, 300));

await LAST.ctx.close();
await browser.close();
webServer.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n== ${results.length - failed.length}/${results.length} 项通过 ==`);
if (failed.length) {
  console.log('失败项：\n' + failed.map((f) => `  ✗ ${f.name} — ${f.detail}`).join('\n'));
  process.exit(1);
}
