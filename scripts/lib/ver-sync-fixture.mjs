// ver-sync-fixture.mjs — 段 1 版本同步 / 设备分组的前端测试与截图共用夹具
// （零端口、零后端：静态 route 服务真实 src/main/resources/web + routeWebSocket 打桩）。
//
// 供两处消费：
//   · tests/app-stage1-version-sync.spec.mjs（断言面）
//   · scripts/capture-app-stage1-version-sync.mjs（1440/390 × 亮/暗 截图）

import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WEB = join(ROOT, 'src', 'main', 'resources', 'web');

export const ENGINE_VERSION = '2026.12.18-beta.4';
export const WINDOW_MIN = '2026.12.1';
export const OUTDATED_VERSION = '2026.10.1';
export const ROOT_SID = 'stage1-root';

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json',
};

/**
 * `/api/neblink/status` 夹具（#5540 三车道契约）：
 *   · peers = 引擎对端（含缺 kind 旧数据 / 离线引擎）；
 *   · clients = 已登记客户端设备全量快照（桌面 / 手机，字段 `{deviceId, deviceName, kind,
 *     platform, version, channel, online, lastSeen}`）。
 */
export const ROSTER = {
  loggedIn: true,
  enrollIsolated: true,
  device: {
    id: 'dev-self', name: 'Work-PC', platform: 'windows', kind: 'engine', version: ENGINE_VERSION,
  },
  peers: [
    { deviceId: 'dev-studio', deviceName: 'Studio-M2', platform: 'darwin', online: true, directOnline: true, kind: 'engine', version: ENGINE_VERSION },
    { deviceId: 'dev-nokind', deviceName: 'Old-Peer', platform: 'linux', online: true, directOnline: true },
    { deviceId: 'dev-offline-engine', deviceName: 'Sleep-PC', platform: 'windows', online: false, directOnline: false, kind: 'engine' },
  ],
  clients: [
    { deviceId: 'dev-desktop-win', deviceName: 'Office-Desktop', kind: 'desktop-client', platform: 'windows', version: '2026.12.18', channel: 'stable', online: true, lastSeen: 1766000000000 },
    { deviceId: 'dev-desktop-mac', deviceName: 'Design-Mac', kind: 'desktop-client', platform: 'darwin', version: '2026.12.17', channel: 'beta', online: false, lastSeen: 1765900000000 },
    { deviceId: 'dev-phone-ios', deviceName: 'Mashiro-iPhone', kind: 'mobile-client', platform: 'ios', version: '2026.12.18', channel: 'stable', online: true, lastSeen: 1766000000000 },
    { deviceId: 'dev-phone-android', deviceName: 'Pixel-9', kind: 'mobile-client', platform: 'android', version: '2026.12.16', channel: 'stable', online: false, lastSeen: 1765800000000 },
  ],
};

/** `/api/health` 回包（按 `X-Nf-Client-Version` 头给出握手读数；healthMode 模拟新旧引擎）。 */
export function healthBody(reportedHeader, healthMode) {
  const reported = typeof reportedHeader === 'string' ? reportedHeader.trim() : '';
  if (!reported || healthMode === 'none') {
    return { status: 'ok', version: ENGINE_VERSION, deviceId: 'dev-self' };
  }
  const upgrade = reported === OUTDATED_VERSION;
  if (healthMode === 'legacy') {
    return {
      status: 'ok', version: ENGINE_VERSION, deviceId: 'dev-self',
      clientCompat: { min: WINDOW_MIN, latest: ENGINE_VERSION, reported, upgrade },
    };
  }
  return {
    status: 'ok', version: ENGINE_VERSION, deviceId: 'dev-self',
    clientCompat: {
      min: WINDOW_MIN,
      latest: ENGINE_VERSION,
      reported,
      upgrade,
      protocolVersion: 1,
      minCompatibleEngine: WINDOW_MIN,
      window: { min: WINDOW_MIN, latest: ENGINE_VERSION, minorVersions: 2 },
    },
  };
}

/**
 * 给 page 装静默桩（static + /api + WS）。返回 { outbox, pageErrors, boot }。
 * @param {import('playwright-core').Page} page
 * @param {{ ownVersion?: string, healthMode?: 'new'|'legacy'|'none', locale?: string, roster?: object }} opts
 */
export async function installAppStubs(page, opts = {}) {
  const ownVersion = opts.ownVersion ?? ENGINE_VERSION;
  const healthMode = opts.healthMode ?? 'new';
  const locale = opts.locale ?? 'zh-CN';
  const roster = opts.roster ?? ROSTER;
  const outbox = [];
  const pageErrors = [];
  let wsRef = null;

  page.on('pageerror', (e) => {
    const s = String(e.stack || e.message || '');
    if (/workerMain\.js/.test(s)) return;
    pageErrors.push(String(e.message || e));
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource|net::ERR_|workerMain\.js|An unknown error occurred when fetching the script/.test(t)) return;
    pageErrors.push(`console: ${t}`);
  });

  await page.addInitScript((cfg) => {
    try {
      localStorage.setItem('nebflow_token', 'stage1-e2e-token');
      localStorage.setItem('nebflow_locale', cfg.locale);
      localStorage.removeItem('stand_sw');
      sessionStorage.removeItem('stand_tab_device_id');
      sessionStorage.removeItem('stand_tab_device_choice');
      localStorage.removeItem('stand_device_choice');
      localStorage.removeItem('nf.clientUpgrade.dismissed');
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    } catch { /* ignore */ }
    window.__NF_CLIENT_VERSION__ = cfg.ownVersion;
  }, { locale, ownVersion });

  await page.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/api/health') {
      const body = healthBody(req.headers()['x-nf-client-version'] || '', healthMode);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    if (p === '/api/neblink/status') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(roster) });
    }
    if (p.startsWith('/api/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    wsRef = ws;
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'serverConfig',
      deviceId: 'dev-self',
      version: ENGINE_VERSION,
      thinking: { mode: 'off' },
      workSchedule: { enabled: false, segments: [] },
      models: [{ id: 'test-model', name: 'Test Model', provider: 'test' }],
      defaultModel: 'test-model',
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: ROOT_SID, name: 'root', agentName: 'Nebula' }],
      folders: [], activeId: ROOT_SID,
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      outbox.push(msg);
      if (msg.type === 'getConfig') sendConfig();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') sendSessions();
      else if (msg.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: msg.sessionId, messages: [], hasMore: false, offset: 0 }));
      } else if (msg.type === 'listDir') {
        ws.send(JSON.stringify({ type: 'dirListing', path: msg.path || '', resolvedPath: msg.path || '', entries: [] }));
      }
    });
  });

  const boot = async () => {
    // 显式作用域 `?device=dev-self`：避免首拍 `/api/neblink/status` 与设备播种竞态
    // （deviceScope 纪元变化会丢弃在途状态回包，登录态需再等一轮轮询）。
    // 源 = 虚拟 relay 面（https 非本地主机）：2026-12-23 桌面壳切换修复批起，
    // 本地直连源（http:/localhost 等引擎自伺服面）的对端切换改走门户交接
    // （deviceSwitch.js）——设备列表的就地切换语义是**中继面**语义（真实现场
    // = link.mystand.space），夹具必须落在非本地源上；`**/*` 路由桩与源无关。
    await page.goto('https://relay.test/?device=dev-self');
    await page.waitForFunction(async (sid) => {
      const s = (await import('/js/state.js')).default;
      return s.activeSessionId === sid && s.ws && s.ws.readyState === 1;
    }, ROOT_SID, { timeout: 20000 });
    await page.waitForTimeout(300);
  };

  return { outbox, pageErrors, boot, ws: () => wsRef };
}

/** 等握手腿落位（handshake 是 boot 后独立异步腿：短等一拍即可）。 */
export async function waitHandshake(page) {
  await page.waitForTimeout(600);
}

/** 等 /api/neblink/status 落位（登录态 + 设备花名册就绪）。 */
export async function waitLoggedIn(page) {
  await page.waitForFunction(async () => {
    const m = await import('/js/neblink.js');
    return m.getNeblinkState().loggedIn === true;
  }, null, { timeout: 10000 });
  await page.waitForTimeout(200);
}
