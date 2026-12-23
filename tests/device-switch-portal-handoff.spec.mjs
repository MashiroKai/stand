// device-switch-portal-handoff.spec.mjs — 桌面壳「切换控制台切不过去」修复批
// （作者 2026-12-23 17:58 飞书报障）端到端验收。
//
// 根因（Mac daemon.out 实锤，stand.ws WARN [device-scope] ×4）：桌面壳把控制台开
// 在本引擎自伺服面（http://127.0.0.1:<port>?<ticket>），就地切对端只会让 WS 带着
// ?device=<peer> 重连**本引擎**——引擎不是中继，无法按作用域路由到目标设备（引擎
// 侧只 WARN 一条 logDeviceScopeUpgrade），旧设备帧又被前端来源守卫（2026-12-13 批）
// 永久拒绝 ⇒ 控制台永远停在加载态。作用域路由只存在于中继伺服的控制台面。
//
// 修法 = 本地直连源的对端切换改走门户交接（deviceSwitch.js handoffPeerToPortal）：
// 导航 <portalUrl>?device=<peerId>，门户铸一次性票 → 目标设备控制台（中继面按
// 作用域路由）；本机目标（恢复路径）与中继面就地切换零回归。
//
// 验收腿：
//   A. 本地源 + 在线对端 ⇒ 门户交接导航（<portal>?device=dev-b），作用域不被就地
//      改写（setActiveDeviceId 零调用，无加载态残留）；
//   B. 本地源 + 本机目标（作用域卡在对端后的恢复路径）⇒ 不交接，就地切回本机生效；
//   C. 中继面（虚拟 https 源）+ 在线对端 ⇒ 就地切换零回归（零交接导航）；
//   D. 本地源 + 离线对端 ⇒ 零动作（不交接、不切换）。
//
// Run: node tests/device-switch-portal-handoff.spec.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '../src/main/resources/web');

let passes = 0;
let failures = 0;
function ok(name, cond, extra = '') {
  if (cond) passes++;
  else failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' : ''}${extra}`);
}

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

// 轻量夹具页：import 真 deviceSwitch（连带 neblink / deviceScope / ws 判据），暴露给测试脚本。
const HARNESS_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>portal-handoff harness</title></head>
<body><div id="probe">harness</div>
<script type="module">
  window.__ready = false;
  Promise.all([
    import('/js/deviceSwitch.js'),
    import('/js/neblink.js'),
    import('/js/deviceScope.js'),
  ]).then(([sw, nl, ds]) => {
    window.__sw = sw; window.__nl = nl; window.__ds = ds; window.__ready = true;
  });
</script></body></html>`;

const PORTAL_ORIGIN = 'https://mystand.space';
const RELAY_ORIGIN = 'https://relay.test';

const SELF_DEVICE = { id: 'dev-a', deviceId: 'dev-a', deviceName: 'Workstation-A', platform: 'windows', displayName: 'Tester', email: 'tester@example.test' };
const PEERS = [
  { deviceId: 'dev-b', deviceName: 'MacBook-B', platform: 'macos', lastSeen: Date.now() - 60_000, online: true },
  { deviceId: 'dev-off', deviceName: 'Offline-Box', platform: 'linux', lastSeen: Date.now() - 3_600_000, online: false },
];

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);
  if (p === '/__harness.html') {
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    res.end(HARNESS_HTML);
    return;
  }
  const file = join(WEB_DIR, p === '/' ? '/index.html' : p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    if (!res.headersSent) { res.writeHead(404); res.end('not found'); }
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

async function launchBrowser() {
  const tried = [];
  const ladder = [
    ['bundled-chromium', () => chromium.launch({ headless: true })],
    ['msedge', () => chromium.launch({ channel: 'msedge', headless: true })],
    ['chrome', () => chromium.launch({ channel: 'chrome', headless: true })],
  ];
  for (const [engine, launch] of ladder) {
    try { return { browser: await launch(), engine }; } catch (e) {
      tried.push(`${engine}: ${String(e.message || e).split('\n')[0].slice(0, 120)}`);
    }
  }
  throw new Error(`no usable chromium engine:\n  ${tried.join('\n  ')}`);
}

/** 通用桩：/api/**（设备花名册 + 本机身份）+ WS（按请求作用域自证回帧）+ 门户/中继面导航。 */
async function stubPage(page, state) {
  page.on('pageerror', (e) => state.errors.push(String(e.message || e).slice(0, 300)));
  // 门户面导航拦截：记 URL，回空白页（绝不真出网）。
  await page.route(`${PORTAL_ORIGIN}/**`, (route) => {
    state.portalNavigations.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>PORTAL-MOCK</body></html>' });
  });
  // 中继面（虚拟 https 源）：页面请求代理到本地静态服务。
  await page.route(`${RELAY_ORIGIN}/**`, async (route) => {
    const u = new URL(route.request().url());
    const resp = await page.request.get(`${BASE}${u.pathname}${u.search}`);
    route.fulfill({ response: resp });
  });
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === '/api/neblink/status') {
      return route.fulfill({ json: { loggedIn: true, enrollIsolated: true, device: SELF_DEVICE, peers: PEERS } });
    }
    if (p === '/api/health') {
      return route.fulfill({ json: { ok: true, deviceId: 'dev-a', deviceName: 'Workstation-A' } });
    }
    if (p === '/api/portal/status') {
      return route.fulfill({ json: { boundHost: { deviceId: 'dev-a' } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const wsUrl = new URL(ws.url());
    const wsDev = wsUrl.searchParams.get('device') || 'dev-a';
    state.connects.push(wsDev);
    ws.send(JSON.stringify({
      type: 'serverConfig', deviceId: wsDev, version: '0.0.0-test',
      thinking: { mode: 'off' }, workSchedule: { enabled: false, segments: [] },
      freezeState: { enabled: false, frozen: false }, stt: { sttConfigured: false }, mcpServers: [],
    }));
    ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: `root-${wsDev}`, name: `root-${wsDev}` }], folders: [], activeId: `root-${wsDev}` }));
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
    });
  });
}

async function openHarness(context, url, state) {
  const page = await context.newPage();
  await stubPage(page, state);
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    try { sessionStorage.clear(); } catch { /* ignore */ }
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__ready === true, undefined, { timeout: 20000 });
  // 状态拍就绪：peers 进花名册后 switchToDevice 的清单读数才有目标。
  await page.evaluate(() => window.__nl.fetchNeblinkStatus());
  await page.waitForFunction(() => {
    const st = window.__nl.getNeblinkState();
    return Array.isArray(st && st.peers) && st.peers.some((x) => x.deviceId === 'dev-b');
  }, undefined, { timeout: 10000 });
  return page;
}

(async () => {
  let browser = null;
  let engine = '';
  try {
    const launched = await launchBrowser();
    browser = launched.browser;
    engine = launched.engine;
    console.log(`[portal-handoff] browser engine = ${engine}`);

    // ── A. 本地源 + 在线对端 ⇒ 门户交接，作用域不被就地改写 ──
    {
      const state = { errors: [], portalNavigations: [], connects: [] };
      const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
      const page = await openHarness(context, `${BASE}/__harness.html?device=dev-a`, state);
      const scopeBefore = await page.evaluate(() => window.__ds.getActiveDeviceId());
      ok('A1 前置：本地源（127.0.0.1）作用域 = dev-a', scopeBefore === 'dev-a', `scope=${scopeBefore}`);
      const connectsBefore = state.connects.length;

      const handed = await page.evaluate(() => {
        // 同一 tick 内取前后读数：交接导航一启动，执行上下文即被销毁。
        const before = window.__ds.getActiveDeviceId();
        window.__sw.switchToDevice('dev-b');
        return { before, after: window.__ds.getActiveDeviceId() };
      });
      ok('A2 交接腿不落地作用域（dev-a 保持，setActiveDeviceId 零调用）',
        handed.before === 'dev-a' && handed.after === 'dev-a', JSON.stringify(handed));
      await page.waitForURL(`${PORTAL_ORIGIN}/portal?device=dev-b`, { timeout: 10000 });
      ok('A3 交接导航 = <portal>/portal?device=dev-b（门户铸票入口）',
        page.url() === `${PORTAL_ORIGIN}/portal?device=dev-b`, page.url());
      ok('A4 交接零 WS 重连（不是就地切换的强制重连）', state.connects.length === connectsBefore,
        `connects=${JSON.stringify(state.connects)} before=${connectsBefore}`);
      ok('A5 零 pageerror', state.errors.length === 0, JSON.stringify(state.errors.slice(0, 2)));
      await context.close();
    }

    // ── B. 本地源 + 本机目标（恢复路径）⇒ 不交接，就地切回本机 ──
    {
      const state = { errors: [], portalNavigations: [], connects: [] };
      const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
      const page = await openHarness(context, `${BASE}/__harness.html?device=dev-a`, state);
      // 复现卡死态：作用域已指到对端（桌面壳旧缺陷的现场），清单里本机降为可切对端。
      await page.evaluate(() => window.__ds.setActiveDeviceId('dev-b', { explicit: true }));
      const navs = state.portalNavigations.length;
      const b = await page.evaluate(() => {
        window.__sw.switchToDevice('dev-a');
        return window.__ds.getActiveDeviceId();
      });
      ok('B1 本机目标不走门户交接（零导航）', state.portalNavigations.length === navs,
        `portalNavs=${JSON.stringify(state.portalNavigations)}`);
      ok('B2 就地切回本机生效（作用域 = dev-a，恢复路径保留）', b === 'dev-a', `scope=${b}`);
      ok('B3 零 pageerror', state.errors.length === 0, JSON.stringify(state.errors.slice(0, 2)));
      await context.close();
    }

    // ── C. 中继面 + 在线对端 ⇒ 就地切换零回归（不走交接） ──
    {
      const state = { errors: [], portalNavigations: [], connects: [] };
      const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
      const page = await openHarness(context, `${RELAY_ORIGIN}/__harness.html?device=dev-a`, state);
      const c = await page.evaluate(() => {
        window.__sw.switchToDevice('dev-b');
        return window.__ds.getActiveDeviceId();
      });
      ok('C1 中继面切对端：就地切换生效（作用域 = dev-b）', c === 'dev-b', `scope=${c}`);
      ok('C2 中继面零门户交接导航（仍住 relay.test）', state.portalNavigations.length === 0 && page.url().startsWith(RELAY_ORIGIN),
        `url=${page.url()} portalNavs=${state.portalNavigations.length}`);
      ok('C3 零 pageerror', state.errors.length === 0, JSON.stringify(state.errors.slice(0, 2)));
      await context.close();
    }

    // ── D. 本地源 + 离线对端 ⇒ 零动作 ──
    {
      const state = { errors: [], portalNavigations: [], connects: [] };
      const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
      const page = await openHarness(context, `${BASE}/__harness.html?device=dev-a`, state);
      await page.evaluate(() => window.__sw.switchToDevice('dev-off'));
      const scope = await page.evaluate(() => window.__ds.getActiveDeviceId());
      ok('D1 离线对端：零门户交接（清单纪律：离线整行不可切）', state.portalNavigations.length === 0,
        `portalNavs=${JSON.stringify(state.portalNavigations)}`);
      ok('D2 离线对端：作用域不变', scope === 'dev-a', `scope=${scope}`);
      await context.close();
    }
  } catch (e) {
    failures++;
    console.error('FAIL  suite crashed —', e && e.stack ? e.stack : e);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise((r) => server.close(r));
  }
  console.log(`\nSUMMARY: ${passes} PASS, ${failures} FAIL`);
  process.exit(failures > 0 ? 1 : 0);
})();
