// console-takeover-multitab-20261218.spec.mjs — 手机 Safari 同浏览器双控制台报障
// （2026-12-18 09:44 作者，截图 09:32：卡面「另一台设备（电脑）已于 09:31 接管控制台」）
// 的回归网。
//
// 场景形态 = **同一浏览器上下文（共享 cookie / localStorage / sessionStorage）开两个
// 控制台标签页**，驱动引擎优先 WebKit + devices['iPhone 13']（iOS Safari 同源；本机无
// WebKit 时退化 Chromium 同 UA/视口并明示 engine）。WS 走真实本地 WebSocketServer 桩
// （按连接分别推帧，复刻服务端定向推送达面），不连任何真实 NebLink / 引擎。
//
// 契约（本批修复钉死的都是**前端**面；服务端归属问题见诊断报告）：
//   M1 同一浏览器上下文两标签页共享同一 deviceClientId ⇒ 握手 ?clientId= 相同；
//      而设备作用域（?device= / sessionStorage tab_device_id）按标签页各自隔离；
//   M2 服务端定向推给 A 的 takeover 帧只影响 A，B 不受影响（帧面按连接隔离）；
//   M3 卡面文案：otherUa='windows'/'mac' ⇒ 电脑；'iphone'/'ipad'/'android' ⇒ 手机；
//      'other'（中继腿 UA=JDK 默认的必然读数）/'headless-browser'/'-'/未知 ⇒
//      **不猜端类**，回退 takeover.msgOtherPlain（修前一律兜底成「电脑」）；
//   M4 takeoverClear 的 at 是服务端收回时刻（settleResume 的 now），与当初 takeover
//      帧的 at 不同 ⇒ 仍须撤卡并复位 consoleSuperseded（修前 at 比对永不相等，
//      卡上屏后再也撤不掉）；撤卡后新 takeover 帧仍能重新弹卡；
//   M5 bfcache 恢复（pageshow.persisted=true，不假设系统再补 visibilitychange）⇒
//      重申身份（同 clientId + resume/hiddenMs）并探活。
//
// Run: node tests/console-takeover-multitab-20261218.spec.mjs（自包含，随机端口）
import { webkit, chromium, devices } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');

let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitUntil(fn, ms = 8000, label = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${label}`);
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.json': 'application/json', '.woff2': 'font/woff2',
};

// ── 静态服务器 + 真实 WS 桩（每连接独立 socket；可分别推帧）──────────────────
/** @type {Array<{url:string, ws:import('ws').WebSocket, received:Object[]}>} */
const conns = [];
const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(u.pathname === '/api/takeover/retake' ? { ok: true, kicked: 1 } : {}));
    }
    const path = decodeURIComponent(u.pathname);
    const file = normalize(join(WEB, path === '/' ? 'index.html' : path));
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  }
});
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws, req) => {
  const rec = { url: req.url || '', ws, received: [] };
  conns.push(rec);
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(String(raw)); } catch { return; }
    rec.received.push(msg);
    if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
    if (msg.type === 'getHistory') {
      ws.send(JSON.stringify({ type: 'historyPage', sessionId: msg.sessionId, messages: [], hasMore: false, offset: 0, total: 0 }));
      return;
    }
  });
  ws.send(JSON.stringify({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
  ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'root-local-session', name: '本机会话' }], activeId: 'root-local-session', folders: [] }));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

/** 某页最近一条连接（按握手 URL 里的 device= 判归属；单页单连接场景足够）。 */
function connForDevice(dev) {
  const hit = [...conns].reverse().find(c => c.url.includes(`device=${dev}`));
  return hit || null;
}
const push = (conn, obj) => conn.ws.send(JSON.stringify(obj));
const latestTakeoverIdentify = (conn) => [...conn.received].reverse().find(m => m.type === 'takeoverIdentify');

let browser = null;
let engine = 'webkit';
try {
  browser = await webkit.launch();
} catch (e) {
  engine = 'chromium-fallback(no-webkit: ' + String(e.message || e).slice(0, 80) + ')';
  browser = await chromium.launch();
}
console.log(`[console-takeover-multitab] engine=${engine}`);

const iphone = devices['iPhone 13'];
const contextOpts = engine === 'webkit'
  ? iphone
  : {
      viewport: iphone.viewport,
      screen: iphone.screen,
      userAgent: iphone.userAgent,
      deviceScaleFactor: iphone.deviceScaleFactor,
      isMobile: true,
      hasTouch: true,
      locale: iphone.locale,
    };

const pageErrors = [];
try {
  const ctx = await browser.newContext(contextOpts);
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
  });

  async function openTab(deviceId) {
    const page = await ctx.newPage();
    page.on('pageerror', e => pageErrors.push(`[${deviceId}] ${e.message}`));
    await page.goto(`${BASE}/?device=${deviceId}`);
    await page.waitForSelector('#input', { state: 'attached', timeout: 20000 });
    await waitUntil(() => !!connForDevice(deviceId), 10000, `ws conn for ${deviceId}`);
    await waitUntil(async () => {
      const c = connForDevice(deviceId);
      return !!c && !!latestTakeoverIdentify(c);
    }, 10000, `takeoverIdentify for ${deviceId}`);
    return page;
  }

  const pageA = await openTab('dev-A');
  const pageB = await openTab('dev-B');
  const connA = connForDevice('dev-A');
  const connB = connForDevice('dev-B');

  // ── M1: 同浏览器上下文两标签页 — 共享浏览器身份，设备作用域按标签页隔离 ──────
  const idA = await pageA.evaluate(async () => (await import('/js/deviceIdentity.js')).deviceClientId());
  const idB = await pageB.evaluate(async () => (await import('/js/deviceIdentity.js')).deviceClientId());
  ok('M1 两标签页共享同一浏览器 deviceClientId（localStorage 跨标签）',
    !!idA && idA === idB, `A=${String(idA).slice(0, 8)} B=${String(idB).slice(0, 8)}`);
  ok('M1 握手 ?clientId= 两边同值（同源身份）',
    connA.url.includes(`clientId=${idA}`) && connB.url.includes(`clientId=${idB}`),
    `${connA.url} | ${connB.url}`);
  ok('M1 握手 ?device= 按标签页各自隔离（dev-A / dev-B）',
    connA.url.includes('device=dev-A') && !connA.url.includes('device=dev-B')
    && connB.url.includes('device=dev-B') && !connB.url.includes('device=dev-A'));
  const devA = await pageA.evaluate(async () => (await import('/js/deviceScope.js')).getActiveDeviceId());
  const devB = await pageB.evaluate(async () => (await import('/js/deviceScope.js')).getActiveDeviceId());
  ok('M1 deviceScope 活跃设备各随本标签页', devA === 'dev-A' && devB === 'dev-B', `${devA}/${devB}`);
  const readTabDevice = (p) => p.evaluate(() => {
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.endsWith('tab_device_id')) return sessionStorage.getItem(k);
    }
    return null;
  });
  const tabStoreA = await readTabDevice(pageA);
  const tabStoreB = await readTabDevice(pageB);
  ok('M1 sessionStorage tab_device_id 按标签页隔离', tabStoreA === 'dev-A' && tabStoreB === 'dev-B', `${tabStoreA}/${tabStoreB}`);
  const idFrameA = latestTakeoverIdentify(connA);
  const idFrameB = latestTakeoverIdentify(connB);
  ok('M1 takeoverIdentify 在带声明同 clientId',
    idFrameA && idFrameB && idFrameA.clientId === idA && idFrameB.clientId === idB,
    JSON.stringify({ a: idFrameA && idFrameA.clientId, b: idFrameB && idFrameB.clientId }));

  // 同上下文 cookie 共享实证（页面同源）。
  await pageA.evaluate(() => { document.cookie = 'nf_tab_probe=1; path=/'; });
  const cookieSeenByB = await pageB.evaluate(() => document.cookie.includes('nf_tab_probe=1'));
  ok('M1 同上下文 cookie 跨标签共享（场景前提实证）', cookieSeenByB);

  const boxA = pageA.locator('#takeover-box');
  const boxB = pageB.locator('#takeover-box');
  const msgA = pageA.locator('#takeover-msg');
  const superseded = (p) => p.evaluate(() => import('/js/state.js').then(m => m.default.consoleSuperseded));
  async function clearCard(at) {
    push(connA, { type: 'takeoverClear', at });
    await sleep(300);
  }

  // ── M2: 定向推帧只影响目标标签页 ─────────────────────────────────────────
  const t0 = Date.now();
  push(connA, { type: 'takeover', at: t0, reason: 'other-device', otherUa: 'windows' });
  await sleep(500);
  ok('M2 A 收到 takeover 帧 ⇒ A 弹卡', await boxA.isVisible());
  ok('M2 B 不受影响（未弹卡 + superseded=false）',
    !(await boxB.isVisible()) && (await superseded(pageB)) === false);
  ok('M2 A 已回 takeoverAck{at}', connA.received.some(m => m.type === 'takeoverAck' && m.at === t0));
  ok('M3 otherUa=windows ⇒ 文案「另一台设备（电脑）」',
    ((await msgA.textContent()) || '').includes('另一台设备（电脑）'), await msgA.textContent());
  ok('M3 文案含接管时刻（时:分）',
    /\d{2}:\d{2}/.test((await msgA.textContent()) || ''), await msgA.textContent());

  // ── M4: takeoverClear 的 at 与 takeover 帧不同 ⇒ 仍撤卡 ───────────────────
  await clearCard(t0 + 1234);
  ok('M4 takeoverClear(at≠原 at) ⇒ A 撤卡', !(await boxA.isVisible()));
  ok('M4 撤卡后 consoleSuperseded 复位', (await superseded(pageA)) === false);

  // ── M3: 端类判定 —— 未知/中继腿读数不许猜「电脑」 ─────────────────────────
  const plainCases = [
    ['other', 'other（经中继/门户腿 UA=JDK 默认时的必然读数）'],
    ['-', '缺读数 -'],
    ['headless-browser', 'headless-browser'],
    ['something-unknown', '未知值'],
  ];
  for (const [ua, label] of plainCases) {
    const at = Date.now();
    push(connA, { type: 'takeover', at, reason: 'other-device', otherUa: ua });
    await sleep(350);
    const text = (await msgA.textContent()) || '';
    ok(`M3 otherUa=${label} ⇒ 不猜端类（msgOtherPlain，无「电脑/手机」）`,
      await boxA.isVisible() && text.includes('另一台设备已于') && !text.includes('（电脑）') && !text.includes('（手机）'),
      text);
    await clearCard(at + 1000);
  }
  for (const [ua, word] of [['iphone', '手机'], ['ipad', '手机'], ['android', '手机'], ['mac', '电脑'], ['windows', '电脑']]) {
    const at = Date.now();
    push(connA, { type: 'takeover', at, reason: 'other-device', otherUa: ua });
    await sleep(350);
    const text = (await msgA.textContent()) || '';
    ok(`M3 otherUa=${ua} ⇒ 文案「另一台设备（${word}）」`,
      await boxA.isVisible() && text.includes(`另一台设备（${word}）`), text);
    await clearCard(at + 1000);
  }
  // 老引擎帧（无 reason）文案零漂移 + 撤卡后可重弹。
  {
    const at = Date.now();
    push(connA, { type: 'takeover', at });
    await sleep(350);
    const text = (await msgA.textContent()) || '';
    ok('M4 老帧（无 reason）保持原句', await boxA.isVisible() && text.includes('您在其他地方登录了控制台'), text);
    await clearCard(at + 1000);
    ok('M4 老帧卡也可被 takeoverClear 收回', !(await boxA.isVisible()));
    const at2 = Date.now();
    push(connA, { type: 'takeover', at: at2, reason: 'other-device', otherUa: 'iphone' });
    await sleep(350);
    ok('M4 撤卡后新 takeover 帧仍能重新弹卡', await boxA.isVisible());
    ok('M2 B 全程未受影响', !(await boxB.isVisible()) && (await superseded(pageB)) === false);
  }

  // ── M5: bfcache 恢复（pageshow persisted）⇒ 重申身份（resume）并探活 ───────
  {
    // 模拟：进后台（visibilitychange hidden）→ 系统切回缓存页时只发 pageshow(persisted)
    // 而不补 visibilitychange（Safari 恢复缺口）⇒ 仍必须上行 resume 身份帧。
    await pageA.evaluate(() => {
      window.__nfVis = 'hidden';
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__nfVis });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await sleep(120);
    const beforeResume = connA.received.filter(m => m.type === 'takeoverIdentify').length;
    await pageA.evaluate(() => {
      window.__nfVis = 'visible';
      try {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      } catch (_) {
        const ev = new Event('pageshow');
        Object.defineProperty(ev, 'persisted', { value: true });
        window.dispatchEvent(ev);
      }
    });
    await waitUntil(() => connA.received.filter(m => m.type === 'takeoverIdentify').length > beforeResume, 4000, 'pageshow resume identify')
      .catch(() => {});
    const ids = connA.received.filter(m => m.type === 'takeoverIdentify');
    const last = ids[ids.length - 1];
    ok('M5 pageshow(persisted) ⇒ 重新上行 takeoverIdentify（同 clientId）',
      ids.length > beforeResume && last && last.clientId === idA,
      `identifies=${ids.length} last=${JSON.stringify(last)}`);
    ok('M5 复活帧带 resume=true 且 hiddenMs>0（挂起申报）',
      !!last && last.resume === true && typeof last.hiddenMs === 'number' && last.hiddenMs > 0,
      JSON.stringify({ resume: last && last.resume, hiddenMs: last && last.hiddenMs }));
    await pageA.evaluate(() => { delete document.visibilityState; });
  }

  ok('两标签页零 pageerror', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));
} finally {
  await browser?.close().catch(() => {});
  try { wss.close(); } catch {}
  try { server.close(); } catch {}
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
