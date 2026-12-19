#!/usr/bin/env node
// s0-4-offline-reconnect-30s.spec.mjs — 段 0 S0-4「断网 30s → 恢复」走查留证（零端口装置）。
//
// 判据（追踪报告 §2 S0-4）：
//   ① 断网 30 秒期间横幅可见、文案正确（离线文案「当前处于离线状态 · 仅可浏览已缓存内容」）；
//   ② 恢复后页面未发生整页导航（无 reload 标记 + 无新导航请求）且新消息可收发；
//   ③ scripts/tests/ws-backoff.test.mjs 全绿（独立 node 测试，见证据日志）。
//
// 假后端经 page.routeWebSocket 驱动真实 ws.js 链路（不直写 DOM）；离线期间新连接
// 立即关闭，恢复后重新受理引导帧族并回 textDelta。
//
// 用法：node tests/s0-4-offline-reconnect-30s.spec.mjs [--evidence-dir <dir>]

import { chromium } from 'playwright';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const argv = process.argv.slice(2);
const evIdx = argv.indexOf('--evidence-dir');
const EVIDENCE = evIdx >= 0
  ? argv[evIdx + 1]
  : (process.env.S0_EVIDENCE_DIR || join(ROOT, '..', '..', 'tmp', 'app-stage0-pwa-20261219', 'evidence', 's0-4-offline-reconnect'));
mkdirSync(EVIDENCE, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const SID = 's0-4-root';
const OFFLINE_DURATION_MS = Number(process.env.S0_OFFLINE_MS || 30000);

let failures = 0;
const readings = [];
function check(name, cond, detail) {
  readings.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  — ' + JSON.stringify(detail) : ''}`);
  if (!cond) failures += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message ? e.message : e).slice(0, 300)));
  // 「An unknown error occurred when fetching the script.」= 断网期间 SW 脚本取数失败的
  // 浏览器网络噪声（visual-harness 同口径归 netErrors），不是产品 JS 异常。
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_|WebSocket|An unknown error occurred when fetching the script/.test(m.text())) errors.push('console: ' + m.text().slice(0, 300)); });

  await page.addInitScript(() => {
    try {
      localStorage.setItem('nebflow_token', 's0-4-e2e-token');
      localStorage.setItem('nebflow_locale', 'zh-CN');
    } catch { /* ignore */ }
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB))) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  let offline = false;
  let serverWs = null;
  let connections = 0;
  const received = [];
  await page.routeWebSocket(/\/ws/, (ws) => {
    connections += 1;
    serverWs = ws;
    if (offline) { try { ws.close(); } catch { /* ignore */ } return; }
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID,
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return; }
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.type === '__test_drop') { ws.close(); return; }
      if (parsed.type === 'getConfig') sendConfig();
      else if (parsed.type === 'getSessions' || parsed.type === 'listSessions') sendSessions();
      else if (parsed.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: parsed.sessionId, messages: [], hasMore: false, offset: 0, total: 0 }));
      } else if (parsed.content && parsed.sessionId) {
        received.push(parsed);
      }
    });
  });

  // 引导后计导航请求：任何恢复期间的整页导航都记数（reload 即非零）。
  let countingNav = false;
  let navRequestsAfterBoot = 0;
  page.on('request', (r) => { if (countingNav && r.isNavigationRequest()) navRequestsAfterBoot += 1; });

  await page.goto('http://127.0.0.1:8190/');
  await page.waitForFunction(async (sid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === sid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 20000 });
  await sleep(500);

  const navEntriesAtBoot = await page.evaluate(() => performance.getEntriesByType('navigation').length);
  await page.evaluate(() => { window.__s0AliveMarker = 's0-alive-1'; });
  countingNav = true;

  const banner = () => page.evaluate(() => {
    const el = document.getElementById('conn-banner');
    if (!el) return null;
    return {
      exists: true, hidden: el.classList.contains('hidden'), shown: el.classList.contains('show'),
      text: (el.querySelector('.conn-banner-text')?.textContent || '').trim(),
      online: navigator.onLine,
    };
  });
  const aliveState = () => page.evaluate(() => ({
    marker: window.__s0AliveMarker || null,
    navEntries: performance.getEntriesByType('navigation').length,
    online: navigator.onLine,
  }));

  // ── 断网 30s ──────────────────────────────────────────────────────────────
  offline = true;
  await page.context().setOffline(true);
  await sleep(200);
  // 当前 socket 服务端断开（真实 onclose；离线期间重连均由假后端立即关闭）
  await page.evaluate(async () => {
    const s = (await import('/js/state.js')).default;
    if (s.ws && s.ws.readyState === 1) s.ws.send(JSON.stringify({ type: '__test_drop' }));
  });
  await page.waitForFunction(() => document.getElementById('conn-banner')?.classList.contains('show'), null, { timeout: 10000 })
    .catch(() => {});
  await sleep(400);
  const gOffline = await banner();
  check('offline: banner shown with offline copy', !!gOffline && gOffline.shown && /当前处于离线状态/.test(gOffline.text) && gOffline.online === false, gOffline);
  await page.screenshot({ path: join(EVIDENCE, 's0-4-offline-banner.png'), animations: 'disabled', scale: 'css' });

  const t0 = Date.now();
  await sleep(OFFLINE_DURATION_MS);
  const offlineElapsed = Date.now() - t0;
  const during = await aliveState();
  const gStill = await banner();
  check('offline 30s elapsed', offlineElapsed >= OFFLINE_DURATION_MS - 50, { offlineElapsed });
  check('offline 30s: page not reloaded (alive marker + nav entries unchanged)', during.marker === 's0-alive-1' && during.navEntries === navEntriesAtBoot,
    { marker: during.marker, navEntries: during.navEntries, atBoot: navEntriesAtBoot });
  check('offline 30s: banner still shown with offline copy', !!gStill && gStill.shown && /当前处于离线状态/.test(gStill.text), gStill);

  // ── 恢复 ──────────────────────────────────────────────────────────────────
  offline = false;
  await page.context().setOffline(false);
  await page.waitForFunction(async (sid) => {
    const s = (await import('/js/state.js')).default;
    return s.ws && s.ws.readyState === 1 && s.connected !== false;
  }, SID, { timeout: 30000 });
  await page.waitForFunction(() => {
    const el = document.getElementById('conn-banner');
    return !el || !el.classList.contains('show');
  }, null, { timeout: 15000 });
  await sleep(500);
  const after = await aliveState();
  const gAfter = await banner();
  check('recovery: page not reloaded (no full navigation)', after.marker === 's0-alive-1' && after.navEntries === navEntriesAtBoot && navRequestsAfterBoot === 0,
    { marker: after.marker, navEntries: after.navEntries, navRequestsAfterBoot });
  check('recovery: banner hidden after reconnect', !gAfter || gAfter.shown === false, gAfter);

  // 发：新消息出线
  const SENT = 'S0-4 恢复后发送的消息';
  await page.fill('#input', SENT);
  await page.evaluate(async () => { (await import('/js/input.js')).send(); });
  let gotSent = null;
  for (let i = 0; i < 40; i++) {
    gotSent = received.find((f) => typeof f.content === 'string' && f.content.includes(SENT));
    if (gotSent) break;
    await sleep(150);
  }
  check('recovery: new user message reaches backend', !!gotSent && gotSent.sessionId === SID, gotSent);

  // 收：服务端回帧渲染为 AI 消息
  const REPLY = 'S0-4 恢复后回复';
  if (serverWs) {
    await sleep(100);
    try { serverWs.send(JSON.stringify({ type: 'textDelta', sessionId: SID, delta: REPLY })); } catch { /* ignore */ }
  }
  let chatText = '';
  for (let i = 0; i < 40; i++) {
    chatText = await page.evaluate(() => document.getElementById('chat')?.textContent || '');
    if (chatText.includes(REPLY)) break;
    await sleep(150);
  }
  check('recovery: server textDelta renders as new AI message', chatText.includes(REPLY), { chatHasReply: chatText.includes(REPLY) });
  await page.screenshot({ path: join(EVIDENCE, 's0-4-after-reconnect.png'), animations: 'disabled', scale: 'css' });
  check('recovery: zero JS errors', errors.length === 0, errors.slice(0, 3));
  check('reconnect used new websocket connections', connections >= 2, { connections });

  writeFileSync(join(EVIDENCE, 'readings.json'), JSON.stringify({ generatedAt: new Date().toISOString(), offlineElapsedMs: offlineElapsed, connections, readings }, null, 2));
  console.log(`\n${failures === 0 ? 'ALL PASSED' : 'FAILURES: ' + failures} (${readings.length} checks) — evidence: ${EVIDENCE}`);
  process.exitCode = failures ? 1 : 0;
} finally {
  await browser.close();
}
