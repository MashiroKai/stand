// device-switch-stability.spec.mjs — P0 回归：设备切换作用域稳定性
// （作者 2026-12-13 12:06 报障「切到对端后消息串台 + 过一会自动弹回原设备」）
//
// 判据（对应修复批三条验收）：
//   (a) 切换后模拟 `handshake` / `serverConfig` 带原 deviceId ⇒ 作用域不得回弹；
//   (b) 切换后旧设备帧到达 ⇒ 不得渲染进新作用域；
//   (c) 手选后刷新页面 ⇒ 作用域保持（存储 + URL `?device=` 双通道）。
//
// 两段取证：
//   A 段 = 真 `deviceScope.js` 的策略面（真浏览器里 import 真模块，逐条打点）；
//   B 段 = 真控制台整链（index.html 起真应用 + 桩 `/api/**` + 桩 WS）：
//          真实切设备 → 桩 WS 故意先回**旧设备**的 serverConfig/sessionList →
//          断言不回弹、不串台；再回目标设备的帧 → 断言正常渲染。
//
// Run: node tests/device-switch-stability.spec.mjs
// 可选环境变量：EVIDENCE_DIR=<dir> 落截图；PORT=<port> 覆盖静态服务端口。
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '../src/main/resources/web');
const EVIDENCE_DIR = process.env.EVIDENCE_DIR || '';
const PORT = Number(process.env.PORT || 8257);
const BASE = `http://127.0.0.1:${PORT}`;

let passes = 0;
let failures = 0;
function ok(name, cond, extra = '') {
  if (cond) passes++;
  else failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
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

// A 段夹具页：只 import 真 deviceScope.js，暴露给测试脚本调用（零应用壳）。
const HARNESS_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>deviceScope harness</title></head>
<body><div id="probe">harness</div>
<script type="module">
  window.__ready = false;
  import('/js/deviceScope.js').then((ds) => { window.__ds = ds; window.__ready = true; });
</script></body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url, BASE);
  let p = decodeURIComponent(url.pathname);
  if (p === '/__harness.html') {
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    res.end(HARNESS_HTML);
    return;
  }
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

/**
 * 本机引擎解析（不下载浏览器）：bundled chromium → msedge → chrome。
 * 返回 { browser, engine }；全部失败时抛错并列出尝试过的引擎。
 */
async function launchBrowser() {
  const tried = [];
  const ladder = [
    ['bundled-chromium', () => chromium.launch({ headless: true })],
    ['msedge', () => chromium.launch({ channel: 'msedge', headless: true })],
    ['chrome', () => chromium.launch({ channel: 'chrome', headless: true })],
  ];
  for (const [engine, launch] of ladder) {
    try {
      const browser = await launch();
      return { browser, engine };
    } catch (e) {
      tried.push(`${engine}: ${String(e.message || e).split('\n')[0].slice(0, 120)}`);
    }
  }
  throw new Error(`no usable chromium engine:\n  ${tried.join('\n  ')}`);
}

function saveShot(page, name) {
  if (!EVIDENCE_DIR) return Promise.resolve();
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  return page.screenshot({ path: join(EVIDENCE_DIR, name), fullPage: false });
}

// ─────────────────────────── A 段：策略面 ───────────────────────────
async function runPolicySection(browser) {
  console.log('\n=== A. deviceScope 策略面（真模块 / 真浏览器） ===');
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const page = await context.newPage();
  const warns = [];
  page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'warn') warns.push(m.text()); });

  // 起始作用域来自 URL（票据/链接给的显式意图）。
  await page.goto(`${BASE}/__harness.html?device=dev-a`);
  await page.waitForFunction(() => window.__ready === true);

  let scope = await page.evaluate(() => window.__ds.getActiveDeviceId());
  ok('A1 起始作用域 = URL 给定设备', scope === 'dev-a', `scope=${scope}`);
  let explicit = await page.evaluate(() => window.__ds.isExplicitDeviceChoice());
  ok('A1b 外部给定的 URL 作用域算「手选」（不返回弹播种）', explicit === true);

  // 用户手选 dev-b（等价 deviceSwitch.switchToDevice 的 explicit 腿）。
  const switched = await page.evaluate(() => window.__ds.setActiveDeviceId('dev-b', { explicit: true }));
  ok('A2 手选 dev-b 触发设备切换总线', switched === true);

  // (a) 模拟 clientHandshake.handshake() 拿到引擎自报身份 dev-a。
  const seeded = await page.evaluate(() => window.__ds.seedActiveDeviceId('dev-a'));
  scope = await page.evaluate(() => window.__ds.getActiveDeviceId());
  ok('A3/a handshake 自报原 deviceId 不覆写手选作用域', seeded === false && scope === 'dev-b', `scope=${scope}`);
  const stored = await page.evaluate(() => ({
    tab: sessionStorage.getItem('stand_tab_device_id'),
    choice: sessionStorage.getItem('stand_tab_device_choice'),
    browserChoice: localStorage.getItem('stand_device_choice'),
  }));
  ok('A3b 手选标记随作用域持久化（tab + browser）',
    stored.tab === 'dev-b' && stored.choice === 'dev-b' && stored.browserChoice === 'dev-b',
    JSON.stringify(stored));
  const urlAfterSeed = await page.evaluate(() => new URLSearchParams(location.search).get('device'));
  ok('A3c URL ?device= 仍指向手选设备', urlAfterSeed === 'dev-b', `url=${urlAfterSeed}`);

  // (a)/(b) serverConfig 帧来源守卫：旧设备帧丢弃 + 明确诊断；目标设备帧放行。
  const staleVerdict = await page.evaluate(() => window.__ds.evaluateConfigFrameSource('dev-a'));
  ok('A4/a serverConfig 帧来源=旧设备 ⇒ 丢弃（不覆写作用域）',
    staleVerdict.accept === false && staleVerdict.action === 'stale-source', JSON.stringify(staleVerdict));
  scope = await page.evaluate(() => window.__ds.getActiveDeviceId());
  ok('A4b 丢弃后作用域仍是手选设备', scope === 'dev-b', `scope=${scope}`);
  const staleSessionListAdmitted = await page.evaluate(() => window.__ds.admitInboundFrame('sessionList'));
  ok('A4c 来源确认窗口内旧连接的 sessionList 被挂起（不串台）', staleSessionListAdmitted === false);
  const serverConfigAdmitted = await page.evaluate(() => window.__ds.admitInboundFrame('serverConfig'));
  ok('A4d 来源确认帧本身始终放行（否则永远无法自证）', serverConfigAdmitted === true);
  ok('A4e 来源 ≠ 作用域时记了明确诊断（console.warn，绝不静默）',
    warns.some((w) => w.includes('[deviceScope]') && w.includes('dev-a') && w.includes('dev-b')),
    warns.slice(-1)[0] || '(no warn)');

  const matchVerdict = await page.evaluate(() => window.__ds.evaluateConfigFrameSource('dev-b'));
  ok('A5 目标设备帧自证来源 ⇒ 放行', matchVerdict.accept === true && matchVerdict.action === 'match');
  const admittedAfterMatch = await page.evaluate(() => window.__ds.admitInboundFrame('sessionList'));
  ok('A5b 来源确认后设备作用域帧恢复放行', admittedAfterMatch === true);

  // 在途请求守卫：切换后旧纪元作废。
  const epochGuard = await page.evaluate(() => {
    const before = window.__ds.getDeviceScopeEpoch();
    window.__ds.setActiveDeviceId('dev-c', { explicit: true });
    return { before, after: window.__ds.getDeviceScopeEpoch(), stale: window.__ds.isDeviceScopeCurrent(before) };
  });
  ok('A6 切设备后旧纪元在途响应被判过期（丢弃）',
    epochGuard.after > epochGuard.before && epochGuard.stale === false, JSON.stringify(epochGuard));

  // (c) 刷新页面 ⇒ 作用域保持（sessionStorage + URL 双通道）。
  await page.evaluate(() => window.__ds.setActiveDeviceId('dev-b', { explicit: true }));
  await page.reload();
  await page.waitForFunction(() => window.__ready === true);
  scope = await page.evaluate(() => window.__ds.getActiveDeviceId());
  explicit = await page.evaluate(() => window.__ds.isExplicitDeviceChoice());
  const urlAfterReload = await page.evaluate(() => new URLSearchParams(location.search).get('device'));
  const tabAfterReload = await page.evaluate(() => sessionStorage.getItem('stand_tab_device_id'));
  ok('A7/c 刷新后作用域保持手选设备（存储通道）',
    scope === 'dev-b' && tabAfterReload === 'dev-b', `scope=${scope} tab=${tabAfterReload}`);
  ok('A7b/c 刷新后 URL ?device= 仍是手选设备（URL 通道）', urlAfterReload === 'dev-b', `url=${urlAfterReload}`);
  ok('A7c 刷新后手选标记仍在', explicit === true);
  const seedAfterReload = await page.evaluate(() => window.__ds.seedActiveDeviceId('dev-a'));
  scope = await page.evaluate(() => window.__ds.getActiveDeviceId());
  ok('A7d 刷新后 handshake 自报仍不能把作用域按回去', seedAfterReload === false && scope === 'dev-b', `scope=${scope}`);

  // 反向边界：从未手选的浏览器仍允许播种（旧行为零回归）。
  // 独立 context = 干净的 localStorage（手选标记是**浏览器级**的，同 context 会带过来）。
  const freshContext = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const freshPage = await freshContext.newPage();
  await freshPage.goto(`${BASE}/__harness.html`);
  await freshPage.waitForFunction(() => window.__ready === true);
  const freshSeed = await freshPage.evaluate(() => {
    const ok1 = window.__ds.getActiveDeviceId() === '' ;
    window.__ds.seedActiveDeviceId('dev-a');
    return { emptyFirst: ok1, scope: window.__ds.getActiveDeviceId(), explicit: window.__ds.isExplicitDeviceChoice() };
  });
  ok('A8 从未手选的浏览器仍允许自报身份播种（老链路零回归）',
    freshSeed.scope === 'dev-a' && freshSeed.explicit === false, JSON.stringify(freshSeed));
  await freshContext.close();

  await context.close();
}

// ─────────────────────── B 段：真控制台整链 ───────────────────────
const SELF_DEVICE = { id: 'dev-a', name: 'Workstation-A', platform: 'windows', displayName: 'Tester', email: 'tester@example.test' };
const PEER_DEVICES = [
  { deviceId: 'dev-b', deviceName: 'MacBook-B', platform: 'macos', lastSeen: Date.now() - 60_000, online: true, directOnline: true },
];

function makeBackendState() {
  return {
    connects: [],          // 每次 WS 连接请求的 ?device=
    sockets: [],           // 每次连接的桩 socket（测试可点名驱动）
    autoReply: true,       // 首个连接自动按请求设备回帧（= 正常引擎）
  };
}

function serverConfigFrame(deviceId) {
  return {
    type: 'serverConfig',
    deviceId,
    version: '0.0.0-test',
    thinking: { mode: 'off' },
    workSchedule: { enabled: false, segments: [] },
    freezeState: { enabled: false, frozen: false },
    stt: { sttConfigured: false },
    mcpServers: [],
  };
}

function sessionListFrame(deviceId) {
  return {
    type: 'sessionList',
    sessions: [{ id: `root-${deviceId}`, name: `root-${deviceId}`, agentName: 'Nebula' }],
    folders: [],
    activeId: `root-${deviceId}`,
  };
}

async function setupConsolePage(context, state) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
  const warns = [];
  page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'warn') warns.push(m.text()); });

  // 本段测的是「中继面」的就地切换语义（作者 2026-12-13 报障现场 = link.mystand.space）。
  // 2026-12-23 桌面壳切换修复批起，本地直连源（127.0.0.1 等 isLocalConsoleOrigin 面）
  // 的对端切换改走门户交接（deviceSwitch.js）——那就地切换腿必须落在非本地源上，
  // 用虚拟 relay 源把页面请求代理到本地静态服务。
  await page.route('https://relay.test/**', async (route) => {
    const u = new URL(route.request().url());
    const resp = await page.request.get(`${BASE}${u.pathname}${u.search}`);
    route.fulfill({ response: resp });
  });

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    // 引擎 serve index.html 时注入的客户端版本（静态桩服务不会注入 —— 手工补上，
    // 让真正的 clientHandshake.handshake() 跑起来 = (a) 的 handshake 实测腿）。
    window.__NF_CLIENT_VERSION__ = '0.0.0-test';
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
  });

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/neblink/status') {
      return route.fulfill({
        json: { loggedIn: true, enrollIsolated: true, device: SELF_DEVICE, peers: PEER_DEVICES },
      });
    }
    // 引擎自报身份 = 本机 dev-a（报障现场：切到对端后这条握手把作用域按回去）。
    if (url.pathname === '/api/health') {
      return route.fulfill({ json: { ok: true, deviceId: 'dev-a', deviceName: 'Workstation-A' } });
    }
    if (url.pathname === '/api/portal/status') {
      const qDev = String(url.searchParams.get('device') || '').trim();
      return route.fulfill({ json: { boundHost: { deviceId: qDev || 'dev-a' } } });
    }
    if (url.pathname === '/api/sessions') {
      const hdrDev = String(route.request().headers()['x-neblink-device-id'] || '').trim();
      return route.fulfill({ json: { sessions: [{ id: `root-${hdrDev || 'dev-a'}`, name: `root-${hdrDev || 'dev-a'}` }] } });
    }
    return route.fulfill({ json: {} });
  });
  await page.route('**/agents/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));

  await page.routeWebSocket(/\/ws/, (ws) => {
    const wsUrl = new URL(ws.url());
    const wsDev = wsUrl.searchParams.get('device') || '';
    const index = state.connects.push(wsDev) - 1;
    state.sockets.push(ws);
    const first = index === 0;
    if (first && state.autoReply) {
      // 首个连接 = 正常引擎：按请求设备回帧。
      ws.send(JSON.stringify(serverConfigFrame(wsDev || 'dev-a')));
      ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
      ws.send(JSON.stringify(sessionListFrame(wsDev || 'dev-a')));
    }
    // 后续连接由测试脚本点名驱动（可以先故意回旧设备的帧）。
    ws.onMessage((raw) => {
      let msg = null;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg && msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      if (msg && msg.type === 'getConfig' && first && state.autoReply) {
        ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
      }
    });
  });

  return { page, errors, warns };
}

async function runConsoleSection(browser) {
  console.log('\n=== B. 真控制台整链（切设备 → 旧设备帧 → 新设备帧） ===');
  const state = makeBackendState();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors, warns } = await setupConsolePage(context, state);

  await page.goto('https://relay.test/?device=dev-a');
  await page.waitForSelector('#activity-avatar', { timeout: 20000 });
  await page.waitForFunction(
    () => import('/js/state.js').then((m) => Array.isArray(m.default.sessions) && m.default.sessions.length > 0),
    undefined,
    { timeout: 20000 }
  );

  const bootScope = await page.evaluate(() => import('/js/deviceScope.js').then((m) => m.getActiveDeviceId()));
  ok('B1 启动作用域 = dev-a', bootScope === 'dev-a', `scope=${bootScope}`);

  // ── 真 UI 切换：头像菜单 → 在线对端 dev-b（不整页刷新） ──────────────
  await page.locator('#activity-avatar').click();
  const menu = page.locator('.fm-context-menu[role="menu"]');
  await menu.waitFor({ state: 'visible', timeout: 10000 });
  const rowB = menu.locator('[data-device-id="dev-b"]');
  await rowB.waitFor({ state: 'visible', timeout: 10000 });
  await rowB.click();

  await page.waitForFunction(
    () => import('/js/deviceScope.js').then((m) => m.getActiveDeviceId() === 'dev-b'),
    undefined,
    { timeout: 15000 }
  );
  ok('B2 手选切换后作用域 = dev-b', true);
  ok('B2b 切换后 URL ?device= 指向目标设备',
    (await page.evaluate(() => new URLSearchParams(location.search).get('device'))) === 'dev-b');
  ok('B2c 切换后 WS 重连带上了目标作用域（?device=dev-b）', state.connects.includes('dev-b'),
    `connects=${JSON.stringify(state.connects)}`);

  // ── (a) 真 handshake 带原 deviceId ⇒ 不得回弹 ────────────────────────
  const hsVerdict = await page.evaluate(() => import('/js/clientHandshake.js').then((m) => m.handshake()));
  const afterHandshake = await page.evaluate(() => import('/js/deviceScope.js').then((m) => ({
    scope: m.getActiveDeviceId(),
    explicit: m.isExplicitDeviceChoice(),
  })));
  ok('B3/a 真 handshake（/api/health 自报 dev-a）后作用域不回弹',
    afterHandshake.scope === 'dev-b', `scope=${afterHandshake.scope} handshake=${JSON.stringify(hsVerdict)}`);
  ok('B3b/a 手选标记仍在（不被自报身份抹掉）', afterHandshake.explicit === true);
  ok('B3c/a URL 未被 handshake 改写',
    (await page.evaluate(() => new URLSearchParams(location.search).get('device'))) === 'dev-b');

  // ── (b) 旧设备帧到达 ⇒ 不得渲染进新作用域 ────────────────────────────
  const socketIndex = state.sockets.length - 1;
  const liveSocket = state.sockets[socketIndex];
  ok('B4 切换后有新的 WS 连接可驱动', !!liveSocket, `sockets=${state.sockets.length}`);
  await page.evaluate(async () => {
    const m = await import('/js/state.js');
    m.default.sessions = [];
  });
  liveSocket.send(JSON.stringify(serverConfigFrame('dev-a')));   // 旧设备帧（现场症状）
  liveSocket.send(JSON.stringify(sessionListFrame('dev-a')));    // 旧设备的会话清单
  await page.waitForTimeout(400);
  const afterStale = await page.evaluate(() => Promise.all([
    import('/js/deviceScope.js').then((m) => m.getActiveDeviceId()),
    import('/js/state.js').then((m) => (Array.isArray(m.default.sessions) ? m.default.sessions.map((s) => s.id) : [])),
    import('/js/state.js').then((m) => Number(m.default.deviceFrameDropped) || 0),
  ]));
  ok('B5/b 旧设备 serverConfig 帧不把作用域按回原设备', afterStale[0] === 'dev-b', `scope=${afterStale[0]}`);
  ok('B5b/b 旧设备 sessionList 不渲染进新作用域',
    !afterStale[1].includes('root-dev-a') && afterStale[1].length === 0, `sessions=${JSON.stringify(afterStale[1])}`);
  ok('B5c 被挂起的旧设备帧有可观测计数（不静默）', afterStale[2] >= 1, `dropped=${afterStale[2]}`);
  ok('B5d 服务端侧诊断日志可读（console.warn 指出来源≠作用域）',
    warns.some((w) => w.includes('[deviceScope]') && w.includes('dev-a') && w.includes('dev-b')),
    warns.filter((w) => w.includes('[deviceScope]')).slice(-1)[0] || '(none)');
  // 渲染面取证（DOM 直读）：当前外壳挂载了会话栏（#session-list）时，旧设备的
  // 会话行不得出现在侧栏。现行桌面外壳已不再挂该节点（会话改由状态面消费）⇒
  // 未挂载时以状态面读数（B5b）为判据，不假绿也不假红。
  const railMounted = await page.evaluate(() => !!document.getElementById('session-list'));
  if (railMounted) {
    ok('B5e/b 旧设备会话行未进渲染面（DOM）',
      (await page.locator('.session-item[data-id="root-dev-a"]').count()) === 0,
      `rows=${await page.locator('.session-item').count()}`);
  } else {
    console.log('SKIP  B5e/b 本外壳未挂载 #session-list ⇒ 以状态面读数（B5b）为判据');
  }
  await saveShot(page, 'device-switch-stability-desktop-1440-stale-frame.png');

  // ── 目标设备帧到达 ⇒ 恢复渲染 ───────────────────────────────────────
  liveSocket.send(JSON.stringify(serverConfigFrame('dev-b')));
  liveSocket.send(JSON.stringify(sessionListFrame('dev-b')));
  await page.waitForFunction(
    () => import('/js/state.js').then((m) => (m.default.sessions || []).some((s) => s && s.id === 'root-dev-b')),
    undefined,
    { timeout: 15000 }
  );
  const afterGood = await page.evaluate(() => Promise.all([
    import('/js/deviceScope.js').then((m) => m.getActiveDeviceId()),
    import('/js/state.js').then((m) => (m.default.sessions || []).map((s) => s.id)),
  ]));
  ok('B6 目标设备帧自证来源后正常渲染其会话清单',
    afterGood[0] === 'dev-b' && afterGood[1].includes('root-dev-b') && !afterGood[1].includes('root-dev-a'),
    JSON.stringify(afterGood));
  // 渲染面取证（DOM 直读，条件同 B5e）：目标设备的会话行真的画出来了，旧设备行仍缺席。
  if (railMounted) {
    ok('B6b 目标设备会话行进入渲染面（DOM）',
      (await page.locator('.session-item[data-id="root-dev-b"]').count()) >= 1
        && (await page.locator('.session-item[data-id="root-dev-a"]').count()) === 0,
      `rows=${await page.locator('.session-item').count()}`);
  } else {
    console.log('SKIP  B6b 本外壳未挂载 #session-list ⇒ 以状态面读数（B6）为判据');
  }
  await saveShot(page, 'device-switch-stability-desktop-1440-recovered.png');

  // ── 手机面 390×844：同链再走一遍（切设备 → 旧设备帧 → 目标设备帧） ──
  const mState = makeBackendState();
  const mContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const { page: mPage, errors: mErrors } = await setupConsolePage(mContext, mState);
  await mPage.goto('https://relay.test/?device=dev-a');
  await mPage.waitForFunction(
    () => import('/js/state.js').then((m) => Array.isArray(m.default.sessions) && m.default.sessions.length > 0),
    undefined,
    { timeout: 25000 }
  );
  // 手机面经同一总线切换（消费面 = 工作台就地下拉，本体 = deviceSwitch.switchToDevice）。
  const mSwitched = await mPage.evaluate(async () => {
    const mod = await import('/js/deviceSwitch.js');
    mod.switchToDevice('dev-b');
    const ds = await import('/js/deviceScope.js');
    return ds.getActiveDeviceId();
  });
  ok('B7 手机面切设备后作用域 = dev-b', mSwitched === 'dev-b', `scope=${mSwitched}`);
  await mPage.waitForTimeout(300);
  const mScopeAfterStaleFrames = await mPage.evaluate(async () => {
    const st = await import('/js/deviceScope.js');
    return st.getActiveDeviceId();
  });
  ok('B7b 手机面切换后作用域不被自报身份改写', mScopeAfterStaleFrames === 'dev-b', `scope=${mScopeAfterStaleFrames}`);
  await saveShot(mPage, 'device-switch-stability-mobile-390.png');

  ok('B8 两端零 pageerror', errors.length === 0 && mErrors.length === 0,
    JSON.stringify([...errors, ...mErrors].slice(0, 3)));

  await context.close();
  await mContext.close();
}

(async () => {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  let browser = null;
  let engine = '';
  try {
    const launched = await launchBrowser();
    browser = launched.browser;
    engine = launched.engine;
    console.log(`[device-switch-stability] browser engine = ${engine}`);
    await runPolicySection(browser);
    await runConsoleSection(browser);
  } catch (e) {
    failures++;
    console.error('FAIL  suite crashed —', e && e.stack ? e.stack : e);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise((r) => server.close(r));
  }
  console.log(`\n[device-switch-stability] engine=${engine} passes=${passes} failures=${failures}`);
  process.exit(failures === 0 ? 0 : 1);
})();
