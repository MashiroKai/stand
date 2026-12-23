// console-switch-5156.spec.mjs — #5156 回归钉：
//   A. 切换控制台清空上一控制台内容（DOM 无残留）+ 旧设备帧在确认窗口过后仍被拒 +
//      目标设备帧到达恢复并撤加载态；
//   B. portal_cycle_timeout（504 JSON）/ 主机离线（404）/ 链路不稳（409）等**瞬态**
//      重座失败不跳官网、不误走 /api/auth/login、不整页 reload；真 401 仍走登录腿；
//   C. 手机端首次进入消息页：configData 未到也有明确加载态，兜底初始化后渲染列表
//      （不再空白）。
//
// Run: node tests/console-switch-5156.spec.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>5156 harness</title></head>
<body><div id="probe">harness</div>
<script type="module">
  window.__ready = false;
  import('/js/deviceScope.js').then((ds) => { window.__ds = ds; window.__ready = true; });
</script></body></html>`;
const LAB_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>5156 lab</title></head><body>lab</body></html>';

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);
  if (p === '/__harness.html') {
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    res.end(HARNESS_HTML);
    return;
  }
  if (p === '/__lab.html') {
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    res.end(LAB_HTML);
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

// ───────────────────────── A. 设备切换策略面 ─────────────────────────
async function runPolicySection(browser, BASE) {
  console.log('\n=== A. 设备切换帧闸（无时间窗口漏洞） ===');
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/__harness.html?device=dev-a`);
  await page.waitForFunction(() => window.__ready === true);

  // 显式切换到 dev-b：确认窗口内未自证来源 ⇒ 设备作用域帧一律挂起，协议帧放行。
  await page.evaluate(() => window.__ds.setActiveDeviceId('dev-b', { explicit: true }));
  const pre = await page.evaluate(() => ({
    sessionList: window.__ds.admitInboundFrame('sessionList'),
    configData: window.__ds.admitInboundFrame('configData'),
    pong: window.__ds.admitInboundFrame('pong'),
  }));
  ok('A1 切换后来源未自证：sessionList/configData 被挂起', pre.sessionList === false && pre.configData === false, JSON.stringify(pre));
  ok('A2 协议帧（pong）始终放行（连接判死不受影响）', pre.pong === true);

  // 旧设备 serverConfig ⇒ foreign；8s 确认窗口已过也不得放行（旧形态窗口过后放行的漏洞）。
  const stale = await page.evaluate(() => window.__ds.evaluateConfigFrameSource('dev-a'));
  ok('A3 旧设备 serverConfig 判 stale-source/foreign', stale.accept === false && stale.action === 'stale-source', JSON.stringify(stale));
  await page.waitForTimeout(8300);
  const afterWindow = await page.evaluate(() => ({
    sessionList: window.__ds.admitInboundFrame('sessionList'),
    configData: window.__ds.admitInboundFrame('configData'),
    trust: window.__ds.getDeviceFrameTrust(),
  }));
  ok('A4 确认窗口（8s）过后旧设备帧仍被永久拒绝（不残留上一控制台内容）',
    afterWindow.sessionList === false && afterWindow.configData === false, JSON.stringify(afterWindow));
  ok('A5 信任态读数如实为 foreign/awaiting',
    afterWindow.trust.trust === 'foreign' && afterWindow.trust.awaiting === true, JSON.stringify(afterWindow.trust));

  // 目标设备自证来源 ⇒ 恢复放行。
  const good = await page.evaluate(() => window.__ds.evaluateConfigFrameSource('dev-b'));
  const afterGood = await page.evaluate(() => ({
    sessionList: window.__ds.admitInboundFrame('sessionList'),
    configData: window.__ds.admitInboundFrame('configData'),
  }));
  ok('A6 目标设备 serverConfig 自证后设备帧恢复放行',
    good.accept === true && good.action === 'match' && afterGood.sessionList === true && afterGood.configData === true,
    JSON.stringify({ good, afterGood }));
  await context.close();
}

// ───────────────────────── B. 真控制台切设备清屏 ─────────────────────────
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
const OLD_TEXT = 'OLD-CONSOLE-CONTENT-5156';
const SELF_DEVICE = { id: 'dev-a', name: 'Workstation-A', platform: 'windows', displayName: 'Tester', email: 'tester@example.test' };
const PEERS = [{ deviceId: 'dev-b', deviceName: 'MacBook-B', platform: 'macos', lastSeen: Date.now() - 60_000, online: true }];

async function runConsoleSection(browser, BASE) {
  console.log('\n=== B. 切换控制台：清空旧内容 + 加载态 + 目标帧恢复 ===');
  const state = { connects: [], sockets: [] };
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
  });
  // 本段测的是「中继面」的就地切换语义（#5156 的真实现场 = link.mystand.space）。
  // 2026-12-23 桌面壳切换修复批起，本地直连源（127.0.0.1 等 isLocalConsoleOrigin 面）
  // 的对端切换改走门户交接（deviceSwitch.js）——那就地切换腿必须落在非本地源上，
  // 用虚拟 relay 源把页面请求代理到本地静态服务。
  await page.route('https://relay.test/**', async (route) => {
    const u = new URL(route.request().url());
    const resp = await page.request.get(`${BASE}${u.pathname}${u.search}`);
    route.fulfill({ response: resp });
  });
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/neblink/status') {
      return route.fulfill({ json: { loggedIn: true, enrollIsolated: true, device: SELF_DEVICE, peers: PEERS } });
    }
    if (url.pathname === '/api/health') {
      return route.fulfill({ json: { ok: true, deviceId: 'dev-a', deviceName: 'Workstation-A' } });
    }
    if (url.pathname === '/api/portal/status') {
      return route.fulfill({ json: { boundHost: { deviceId: 'dev-a' } } });
    }
    if (url.pathname === '/api/sessions') return route.fulfill({ json: {} });
    return route.fulfill({ json: {} });
  });
  await page.route('**/agents/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await page.routeWebSocket(/\/ws/, (ws) => {
    const wsUrl = new URL(ws.url());
    const wsDev = wsUrl.searchParams.get('device') || 'dev-a';
    const index = state.connects.push(wsDev) - 1;
    state.sockets.push(ws);
    if (index === 0) {
      ws.send(JSON.stringify(serverConfigFrame(wsDev)));
      ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
      ws.send(JSON.stringify(sessionListFrame(wsDev)));
    }
    ws.onMessage((raw) => {
      let msg = null;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      if (msg.type === 'getConfig') ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
      if (msg.type === 'getHistory') {
        ws.send(JSON.stringify({
          type: 'historyPage',
          sessionId: msg.sessionId,
          requestId: msg.requestId,
          messages: msg.sessionId === 'root-dev-a'
            ? [{ type: 'user', text: OLD_TEXT, timestamp: Date.now() - 60000 }]
            : [{ type: 'user', text: 'NEW-CONSOLE-CONTENT-5156', timestamp: Date.now() - 30000 }],
          hasMore: false,
          offset: 0,
          total: 1,
        }));
      }
    });
  });

  await page.goto('https://relay.test/?device=dev-a');
  await page.waitForSelector('#activity-avatar', { timeout: 20000 });
  await page.waitForFunction(
    () => { const c = document.getElementById('chat'); return !!c && c.textContent.includes('OLD-CONSOLE-CONTENT-5156'); },
    undefined,
    { timeout: 20000 },
  );
  ok('B1 前置：旧控制台聊天内容在屏', true);

  await page.evaluate(async () => {
    const mod = await import('/js/deviceSwitch.js');
    mod.switchToDevice('dev-b');
  });
  await page.waitForFunction(
    () => import('/js/deviceScope.js').then((m) => m.getActiveDeviceId() === 'dev-b'),
    undefined,
    { timeout: 15000 },
  );
  await page.waitForTimeout(250);
  const afterSwitch = await page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    const sidebar = await import('/js/sidebar.js');
    const chat = document.getElementById('chat');
    const load = document.querySelector('.console-switch-loading');
    return {
      chatText: chat ? chat.textContent : '',
      loading: !!load,
      loadingTitle: load ? (load.querySelector('.console-switch-title')?.textContent || '') : '',
      loadingVisible: !!sidebar.isDeviceSwitchLoading(),
      sessions: Array.isArray(st.sessions) ? st.sessions.map((s) => s.id) : [],
      activeSessionId: st.activeSessionId,
    };
  });
  ok('B2 切换后旧聊天内容立即清空（DOM 零残留）', !afterSwitch.chatText.includes(OLD_TEXT), afterSwitch.chatText.slice(0, 120));
  ok('B3 切换后显示加载态（正在切换到目标控制台）', afterSwitch.loading && afterSwitch.loadingVisible && afterSwitch.loadingTitle.length > 0, JSON.stringify(afterSwitch));
  ok('B4 切换后 state.sessions 为空且 activeSessionId 清空', afterSwitch.sessions.length === 0 && afterSwitch.activeSessionId === null, JSON.stringify(afterSwitch.sessions));

  // 旧连接继续送旧设备帧（超过原 8s 确认窗口仍不得串入）。
  state.sockets[0]?.send(JSON.stringify(serverConfigFrame('dev-a')));
  state.sockets[0]?.send(JSON.stringify(sessionListFrame('dev-a')));
  state.sockets[0]?.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
  await page.waitForTimeout(8300);
  const afterStale = await page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    return {
      chatText: document.getElementById('chat')?.textContent || '',
      sessions: Array.isArray(st.sessions) ? st.sessions.map((s) => s.id) : [],
      dropped: Number(st.deviceFrameDropped) || 0,
      scope: (await import('/js/deviceScope.js')).getActiveDeviceId(),
    };
  });
  ok('B5 旧连接旧设备帧不把作用域按回旧设备', afterStale.scope === 'dev-b', `scope=${afterStale.scope}`);
  ok('B6 旧连接旧设备 sessionList 不写入新作用域（无残留）',
    afterStale.sessions.length === 0 && !afterStale.chatText.includes(OLD_TEXT), JSON.stringify(afterStale));
  ok('B7 被拒旧设备帧有可观测计数', afterStale.dropped >= 1, `dropped=${afterStale.dropped}`);

  // 目标设备连接送目标帧 ⇒ 撤加载态 + 渲染目标会话。
  const targetSocket = state.sockets[state.sockets.length - 1];
  ok('B8 切换后建立了目标设备 WS 连接', !!targetSocket && state.connects.includes('dev-b'), JSON.stringify(state.connects));
  targetSocket.send(JSON.stringify(serverConfigFrame('dev-b')));
  targetSocket.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
  targetSocket.send(JSON.stringify(sessionListFrame('dev-b')));
  await page.waitForFunction(
    () => import('/js/state.js').then((m) => (m.default.sessions || []).some((s) => s.id === 'root-dev-b')),
    undefined,
    { timeout: 15000 },
  );
  await page.waitForTimeout(300);
  const afterGood = await page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    return {
      loading: !!document.querySelector('.console-switch-loading'),
      loadingVisible: (await import('/js/sidebar.js')).isDeviceSwitchLoading(),
      sessions: (st.sessions || []).map((s) => s.id),
      chatText: document.getElementById('chat')?.textContent || '',
    };
  });
  ok('B9 目标设备帧落地 ⇒ 加载态撤除', !afterGood.loading && !afterGood.loadingVisible, JSON.stringify(afterGood));
  ok('B10 目标设备会话列表渲染且无旧设备内容残留',
    afterGood.sessions.includes('root-dev-b') && !afterGood.sessions.includes('root-dev-a') && !afterGood.chatText.includes(OLD_TEXT),
    JSON.stringify(afterGood.sessions));
  ok('B11 零 pageerror', errors.length === 0, errors.slice(0, 2).join(' | '));
  await context.close();
}

// ───────────────────────── C. 重座瞬态失败不跳官网 ─────────────────────────
async function runReseatSection(browser, BASE) {
  console.log('\n=== C. portal 超时/瞬态不跳官网（504/409/404 分类） ===');
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const page = await context.newPage();
  const hits = { loginConfig: 0 };
  let statusMode = '504';
  let mintStatus = 409;

  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === '/api/portal/status') {
      if (statusMode === '504') return route.fulfill({ status: 504, contentType: 'application/json', body: JSON.stringify({ error: 'Host did not answer in time', reason: 'portal_cycle_timeout' }) });
      if (statusMode === '401') return route.fulfill({ status: 401, json: {} });
      if (statusMode === 'ok') return route.fulfill({ json: { boundHost: { deviceId: 'dev-b' } } });
      return route.fulfill({ status: 404, json: {} });
    }
    if (p === '/api/portal/console-ticket') {
      return route.fulfill({ status: mintStatus, json: { error: mintStatus === 403 ? 'not_bound' : mintStatus === 404 ? 'host_offline' : 'link_unstable' } });
    }
    if (p === '/api/auth/login-config') {
      hits.loginConfig += 1;
      return route.fulfill({ status: 200, json: { configured: true } });
    }
    if (p === '/api/neblink/status') {
      return route.fulfill({ json: { loggedIn: true, enrollIsolated: false, device: SELF_DEVICE, peers: PEERS } });
    }
    return route.fulfill({ json: {} });
  });
  await page.route(/\/api\/auth\/login\?/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body>LOGIN LEG</body></html>' }));

  await page.goto(`${BASE}/__lab.html`);
  await page.evaluate(async () => {
    const gate = await import('/js/sessionGate.js');
    const site = await import('/js/officialSite.js');
    window.__gate = gate;
    window.__site = site;
    window.__reloads = 0;
    window.__assigns = [];
    gate._sessionGateTestHooks().setReload(() => { window.__reloads += 1; });
    site._officialSiteTestHooks.assign = (url) => { window.__assigns.push(String(url)); };
  });

  const clearSlot = async () => {
    await page.evaluate(() => {
      try { sessionStorage.removeItem('stand_auth_gate_at'); } catch {}
      window.__gate._sessionGateTestHooks().reset();
      document.querySelectorAll('[data-session-gate]').forEach((n) => n.remove());
    });
  };

  // C1：真 noteAuthRejected + portal status 504（portal_cycle_timeout）⇒ 瞬态：不跳官网、不 reload、不走登录腿。
  await clearSlot();
  statusMode = '504';
  await page.evaluate(() => { void window.__gate.noteAuthRejected('portal-timeout'); });
  await page.waitForTimeout(500);
  let snap = await page.evaluate(() => ({
    assigns: window.__assigns.length,
    reloads: window.__reloads,
    banner: !!document.querySelector('[data-session-gate="1"]'),
    kind: document.querySelector('[data-session-gate="1"]')?.dataset.kind || '',
    path: location.pathname,
  }));
  ok('C1 portal 504 瞬态：不跳官网（assign=0）', snap.assigns === 0, JSON.stringify(snap));
  ok('C2 portal 504 瞬态：不整页 reload（防 504 JSON 错页）', snap.reloads === 0, JSON.stringify(snap));
  ok('C3 portal 504 瞬态：不调用 relay 登录腿', hits.loginConfig === 0, `loginConfigHits=${hits.loginConfig}`);
  ok('C4 portal 504 瞬态：落可见横幅（data-kind=transient）', snap.banner && snap.kind === 'transient', JSON.stringify(snap));

  // C5：attemptSilentReseatOutcome 分态（504 → transient / mint 409 → transient / mint 404 → transient / mint 403 → auth_failed）。
  const outcome = async (mode, mint) => {
    await clearSlot();
    statusMode = mode; mintStatus = mint;
    return page.evaluate(async () => (await import('/js/ws.js')).attemptSilentReseatOutcome());
  };
  ok('C5 portal status 504 ⇒ outcome=transient', (await outcome('504', 409)) === 'transient');
  ok('C6 console-ticket 409 link_unstable ⇒ outcome=transient', (await outcome('ok', 409)) === 'transient');
  ok('C7 console-ticket 404 host_offline ⇒ outcome=transient', (await outcome('ok', 404)) === 'transient');
  ok('C8 console-ticket 403 not_bound ⇒ outcome=auth_failed（真失败面保留）', (await outcome('ok', 403)) === 'auth_failed');

  // C9：真 401（ingress 会话失效）仍走既有 relay 登录腿（行为零回归）。
  await clearSlot();
  statusMode = '401';
  const navP = page.waitForURL(/\/api\/auth\/login\?/, { timeout: 10000 }).then(() => true).catch(() => false);
  await page.evaluate(async () => { await (await import('/js/ws.js')).attemptSilentReseatOutcome(); });
  const navigated = await navP;
  ok('C9 真 401 ingress 拒绝 ⇒ 仍导航到 /api/auth/login（既有登录腿零回归）', navigated, page.url());
  await context.close();
}

// ───────────────────────── D. 手机端首次进入消息页 ─────────────────────────
async function runMobileFirstEntrySection(browser, BASE) {
  console.log('\n=== D. 手机端首次进入消息页：加载态 + 兜底渲染 ===');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
  });
  const nowSec = Math.floor(Date.now() / 1000);
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === '/api/neblink/status') {
      return route.fulfill({ json: { loggedIn: true, enrollIsolated: true, device: SELF_DEVICE, peers: [] } });
    }
    if (p === '/api/conversations') {
      return route.fulfill({
        json: {
          conversations: [{
            conversationId: 'conv-1',
            friend: { userId: 'u1', name: 'Alice', username: 'alice01', display_name: 'Alice', avatar: '' },
            lastMessage: { id: 1, body: 'hello', createdAt: nowSec - 30 },
            unreadCount: 0,
          }],
          sync: { source: 'upstream', upstreamOk: true, lastSyncedAt: Date.now() },
        },
      });
    }
    if (p === '/api/friends') {
      return route.fulfill({ json: { friends: [{ userId: 'u1', name: 'Alice', neblinkId: 'alice01', avatarUrl: '' }], incoming: [], outgoing: [] } });
    }
    if (p === '/api/sessions') return route.fulfill({ json: { sessions: [] } });
    if (p === '/api/health') return route.fulfill({ json: { ok: true, deviceId: 'dev-a' } });
    return route.fulfill({ json: {} });
  });
  // WS 故意永不发送 configData（模拟 portal/隧道卡顿：首帧迟到或丢失）。
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let m = null;
      try { m = JSON.parse(raw); } catch { return; }
      if (m && m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
    });
  });

  await page.goto(`${BASE}/?device=dev-a`);
  await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), undefined, { timeout: 20000 });
  // 进入消息页（底 dock 消息键）。
  const dockKey = page.locator('#mobile-dock .dock-key[data-dock="messages"]');
  await dockKey.waitFor({ state: 'visible', timeout: 15000 });
  await dockKey.click();
  await page.waitForTimeout(350);

  const early = await page.evaluate(async () => {
    const parent = document.querySelector('.mobile-page[data-page="messages"]');
    const box = document.getElementById('fm-conversations');
    return {
      pageLive: !!parent && parent.classList.contains('live'),
      boxInPage: !!(parent && box && parent.contains(box)),
      placeholder: !!(box && box.querySelector('.mf-social-loading, .fm-list-loading')),
      rows: box ? box.querySelectorAll('.fm-conv-row').length : 0,
      parsed: (await import('/js/state.js')).default.parsedConfig,
    };
  });
  ok('D1 首进消息页：容器非空白（加载占位或已有列表/加载态）',
    early.pageLive && early.boxInPage && (early.placeholder || early.rows > 0 || (await page.locator('#fm-conversations > *').count()) > 0),
    JSON.stringify(early));

  // 1.2s 兜底 ensureMessagesReady：不依赖 configData，走 HTTP 拉出会话列表。
  let rowCount = 0;
  for (let i = 0; i < 40; i++) {
    rowCount = await page.locator('#fm-conversations .fm-conv-row').count();
    if (rowCount > 0) break;
    await page.waitForTimeout(200);
  }
  const after = await page.evaluate(async () => {
    const box = document.getElementById('fm-conversations');
    return {
      rows: box ? box.querySelectorAll('.fm-conv-row').length : 0,
      text: box ? box.textContent : '',
      placeholder: !!(box && box.querySelector('.mf-social-loading')),
      parsed: (await import('/js/state.js')).default.parsedConfig,
    };
  });
  ok('D2 configData 未到也会兜底初始化并渲染会话列表（首次进入不再空白）',
    rowCount > 0 && after.rows > 0 && after.text.includes('Alice'), JSON.stringify(after).slice(0, 300));
  ok('D3 真列表渲染后占位撤除', !after.placeholder, JSON.stringify({ placeholder: after.placeholder }));
  ok('D4 前置事实：configData 确实未到达（证明兜底不依赖 WS 首帧）', after.parsed === null, `parsed=${JSON.stringify(after.parsed)}`);
  ok('D5 零 pageerror', errors.length === 0, errors.slice(0, 2).join(' | '));
  await context.close();
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${server.address().port}`;
  let browser = null;
  let engine = '';
  try {
    const launched = await launchBrowser();
    browser = launched.browser;
    engine = launched.engine;
    console.log(`[console-switch-5156] browser engine = ${engine}`);
    await runPolicySection(browser, BASE);
    await runConsoleSection(browser, BASE);
    await runReseatSection(browser, BASE);
    await runMobileFirstEntrySection(browser, BASE);
  } catch (e) {
    failures++;
    console.error('FAIL  suite crashed —', e && e.stack ? e.stack : e);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise((r) => server.close(r));
  }
  console.log(`\n[console-switch-5156] engine=${engine} passes=${passes} failures=${failures}`);
  process.exit(failures === 0 ? 0 : 1);
})();
