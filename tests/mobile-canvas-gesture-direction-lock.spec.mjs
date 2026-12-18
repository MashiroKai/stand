#!/usr/bin/env node
// mobile-canvas-gesture-direction-lock.spec.mjs — #5433 手势方向锁闸（真浏览器触摸事件）
//
// 作者报障 2026-12-19 01:54：「canvas 上下滑动优先级高于左右 现在经常误触」。
// 验收口径（逐字）：以竖向为主起手的滑动（起手方向偏离竖直不超过约 30°），后续手指
// 怎么横向漂移都不得触发左右手势（切标签、翻页、侧滑一律算）；左右手势必须起手就是
// 横向为主并达到最小位移才认。真浏览器触摸事件在 390×844 与 320 宽下测：
// 竖向起手带横向漂移重复多次 → 0 次误触；纯横向 → 正常切换。
//
// 本档 = 真触屏序列（Chromium CDP Input.dispatchTouchEvent，touchStart→move×n→touchEnd）
// 覆盖五条手势腿（负控 = 竖向起手带横漂必 0 误触；正控 = 纯横向必生效）：
//   G-DOC   内容区横滑切签（bindDocSwipe，探针 __nfDocSwipe）
//   G-STRIP 顶部环签横滑切签（bindStripSwipe，探针 __nfStripSwipe）
//   G-DOTS  小点区手势（bindDots：横滑切签 / 竖向进堆叠与关签）
//   G-DECK  叠卡视图左右换卡（bindDeckSwipe，探针 __nfDeckSwipe + 层事件环）
//   G-EDGE  左边缘右滑返回（mobileEdgeSwipeBack；会话页 → 消息列表）
//
// 负控灵敏度：修前（axisLock 0.75 横向优先比 / 无起手采样）G-DOC 竖向起手带横漂
// 会锁 x 并切签（见 evidence/before/repro-5433.json：axis=x, switches=1）；本档在修前
// 源码上必红（各腿竖向起手漂移段判轴不是 y 且 active 被切）。正控同时钉「不是把
// 横滑全禁掉凑绿」。全程断言零 pageerror。
//
// 数据面 = 自包含（静态服务器 + WS/ticket 夹具），零后端、零 sbt。
// 运行：node tests/mobile-canvas-gesture-direction-lock.spec.mjs
// 证据：EVIDENCE_DIR（默认 /tmp/canvas-gesture-direction-lock）。

import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installTicketMock } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '../src/main/resources/web');
const OUT = process.env.EVIDENCE_DIR || '/tmp/canvas-gesture-direction-lock';
const PORT = Number(process.env.PORT || 8251);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const readings = { viewports: {} };
function ok(name, cond, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (cond) pass++; else fail++;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
};
const server = createServer((req, res) => {
  const url = new URL(req.url, BASE);
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const b = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' });
    res.end(b);
  } catch { if (!res.headersSent) { res.writeHead(404); res.end(); } else res.end(); }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();

const DOC_A = '/tmp/mf-gesture/gesture-a.md';
const DOC_B = '/tmp/mf-gesture/gesture-b.md';
const mdFixture = (title) => `# ${title}\n\n${Array.from({ length: 160 }, (_, i) => `第 ${i} 段：${title} 正文行，用于内容区滚动与手势面。`).join('\n\n')}\n`;
const DOCS = [
  { path: DOC_A, title: 'gesture-a.md', content: mdFixture('Gesture A'), itemType: 'markdown' },
  { path: DOC_B, title: 'gesture-b.md', content: mdFixture('Gesture B'), itemType: 'markdown' },
];

const makeScenario = () => {
  const friend = { userId: 'u-friend-0', neblinkId: 'friend-0', name: 'Alice', avatarUrl: '', since: Date.now() - 86400e3 };
  const lastMessage = { id: 100, senderId: friend.userId, kind: 'text', body: '消息预览 0', createdAt: Date.now() - 60e3 };
  const conversation = { conversationId: 'c-friend-0', friend, lastMessage, unreadCount: 0, pendingAskCount: 0 };
  return { friend, lastMessage, conversation };
};

async function boot(vp) {
  const ctx = await browser.newContext({
    viewport: vp, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: 'dark', locale: 'zh-CN',
  });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('nebflow_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
    localStorage.setItem('neblink_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
  });
  const scenario = makeScenario();
  await ctx.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    const method = route.request().method();
    if (p === '/api/neblink/status') return route.fulfill({ json: { loggedIn: true, device: { id: 'dev-1', displayName: 'Kai', email: 'kai@stand.dev', githubLogin: 'kai-dev' }, peers: [] } });
    if (p === '/api/projects') return route.fulfill({ json: { projects: [] } });
    if (p === '/api/plugins') return route.fulfill({ json: { plugins: [], rejected: [] } });
    if (p === '/api/models') return route.fulfill({ json: { models: [{ ref: 'openai/gpt-5', label: 'GPT-5' }] } });
    if (p === '/api/bots' && method === 'GET') return route.fulfill({ json: { bots: [] } });
    if (p === '/api/onboarding/v2') return route.fulfill({ json: { state: 'done', configured: true, profileSaved: true } });
    if (p === '/api/friends') return route.fulfill({ json: { friends: [scenario.friend], incoming: [], outgoing: [] } });
    if (p === '/api/conversations') return route.fulfill({ json: [scenario.conversation] });
    const mm = /^\/api\/conversations\/([^/]+)\/messages$/.exec(p);
    if (mm) return route.fulfill({ json: [scenario.lastMessage] });
    if (p === '/api/canvas-tabs') {
      if (method === 'GET') return route.fulfill({ json: { v: 2, tabs: [] } });
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: {} });
  });
  await installTicketMock(ctx);
  await ctx.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData',
      config: '{"features":{"friends":true},"llm":{"providers":{"openai":{}}}}',
      configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }],
      activeId: 'sess-1', folders: [],
    }));
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      else if (m.type === 'pop.readFile' || m.type === 'readFile') {
        const doc = DOCS.find((d) => d.path === m.path) || DOCS[0];
        ws.send(JSON.stringify({
          type: 'fileContent', path: m.path, absPath: m.path,
          content: doc.content, itemType: doc.itemType, fileName: doc.title, size: doc.content.length,
        }));
      } else if (m.type === 'listDir') {
        ws.send(JSON.stringify({ type: 'dirListing', path: m.path, entries: [] }));
      }
    });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('body.mobile-layer', { timeout: 15000 });
  await sleep(500);
  await page.evaluate(() => document.querySelector('.onboarding-overlay #ob-skip, .onboarding-overlay #ob-no')?.click());
  return { ctx, page, errors };
}

const activeId = (page) => page.evaluate(() => {
  const bar = document.querySelector('#canvas-tab-bar .canvas-tab.active');
  const chip = document.querySelector('.mf-strip-chip.on');
  return (bar && bar.dataset.tabId) || (chip && chip.dataset.tabId) || null;
});
const clearEvents = (page) => page.evaluate(() => { const a = /** @type {any} */ (window).__nfMobileLayerEvents; if (a) a.length = 0; });
const eventKinds = (page) => page.evaluate(() => ((/** @type {any} */ (window)).__nfMobileLayerEvents || []).map((e) => e.kind));
const readProbes = (page) => page.evaluate(() => {
  const w = /** @type {any} */ (window);
  const clip = (p, keys) => (p ? Object.fromEntries(keys.map((k) => [k, p[k]])) : null);
  return {
    doc: clip(w.__nfDocSwipe, ['axis', 'claims', 'switches', 'bounces', 'captureAt']),
    strip: clip(w.__nfStripSwipe, ['axis', 'claims', 'switches', 'bounces', 'lastDx']),
    deck: clip(w.__nfDeckSwipe, ['axis', 'claims']),
    stack: w.__nfMobileNav ? w.__nfMobileNav.stack : null,
    top: w.__nfMobileNav ? w.__nfMobileNav.top : null,
    grip: !!document.querySelector('.mf-dots.is-grip'),
    edgeSwiping: document.body.classList.contains('mobile-edge-swiping'),
  };
});

/** CDP 真触屏序列（单触点 id 恒 10；touchStart→move×n→touchEnd）。 */
async function touchPath(cdp, page, points, { stepMs = 14 } = {}) {
  const [start, ...rest] = points;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start[0], y: start[1], id: 10 }] });
  for (const pt of rest) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pt[0], y: pt[1], id: 10 }] });
    await sleep(stepMs);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(260);
}

function offsetsToPath(sx, sy, offsets) {
  return [[Math.round(sx), Math.round(sy)], ...offsets.map(([dx, dy]) => [Math.round(sx + dx), Math.round(sy + dy)])];
}
function lineOffsets(dx, dy, steps) {
  const out = [];
  for (let i = 1; i <= steps; i++) out.push([(dx * i) / steps, (dy * i) / steps]);
  return out;
}

/** 竖向为主的起手 + 后续横向漂移（起手第一帧 |dx| ≤ 0.55|dy| ⇒ 偏离竖直 <30°）。 */
const DOC_DRIFT_PATHS = {
  upRight: [[4, -8], [8, -14], [18, -18], [45, -22], [95, -26], [155, -30]],
  downRight: [[2, 9], [5, 16], [15, 20], [60, 24], [140, 28]],
  downLeft: [[-3, 9], [-6, 16], [-25, 20], [-90, 24], [-170, 28]],
};
const DECK_DRIFT_PATHS = {
  downRight: [[0, 7], [2, 15], [22, 17], [72, 19], [150, 20]],
  upLeft: [[0, -7], [3, -15], [-25, -17], [-85, -19], [-170, -20]],
  downRight2: [[4, 6], [6, 15], [30, 17], [100, 19], [180, 20]],
};
const DOTS_DRIFT_PATHS = {
  upRight: [[0, -7], [4, -9], [30, -10], [90, -12], [160, -14]],
  downRight: [[2, 8], [14, 9], [60, 10], [130, 12], [190, 14]],
  upLeft: [[-2, -7], [-20, -9], [-80, -10], [-170, -12]],
};
const EDGE_DRIFT_PATHS = {
  upRight: [[1, 9], [4, 16], [20, 20], [60, 24], [140, 26]],
  downRight: [[2, -8], [5, -15], [18, -18], [70, -22], [150, -26]],
  upRight2: [[3, 8], [8, 17], [40, 20], [120, 24]],
};

for (const vp of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
  const tag = `${vp.width}x${vp.height}`;
  console.log(`\n=== viewport ${tag} ===`);
  const { ctx, page, errors } = await boot(vp);
  const cdp = await ctx.newCDPSession(page);
  const R = { doc: {}, strip: {}, dots: {}, deck: {}, edge: {} };
  readings.viewports[tag] = R;

  /* ── 夹具：两篇文档 → canvas 页 ── */
  for (const d of DOCS) {
    await page.evaluate((doc) => {
      window.dispatchEvent(new CustomEvent('workspace-open-item', {
        detail: { id: 'file:' + doc.path, itemType: doc.itemType, title: doc.title, content: doc.content, absPath: doc.path, pinned: true },
      }));
    }, d);
    await page.waitForSelector(`.canvas-tab-pane[data-tab-id="file:${d.path}"]`, { timeout: 10000, state: 'attached' });
    await sleep(300);
  }
  await page.locator('#mobile-dock .dock-key[data-dock="canvas"]').click().catch(() => {});
  await page.waitForSelector('.mobile-page.live[data-page="canvas"]', { timeout: 8000 });
  await page.waitForSelector('.mf-cv-host > .canvas-tab-pane', { timeout: 8000 });
  await sleep(500);
  const docIds = [DOC_A, DOC_B].map((p) => 'file:' + p);
  const initialActive = await activeId(page);
  ok(`G0 [${tag}] canvas 页在位 + 两文档签 + 零 pageerror`,
    !!initialActive && docIds.includes(initialActive) && errors.length === 0,
    `active=${initialActive} errors=${errors.length}`);

  /* ── G-DOC 内容区横滑切签 ── */
  {
    const hostBox = await page.locator('.mf-cv-host').boundingBox();
    const sx = Math.round(hostBox.x + hostBox.width * 0.75);
    const sy = Math.round(hostBox.y + hostBox.height * 0.50);
    let misTriggers = 0, gestures = 0;
    const perPath = {};
    for (const [pname, offsets] of Object.entries(DOC_DRIFT_PATHS)) {
      const pr = perPath[pname] = { runs: 0, misTriggers: 0, axes: [], activeStable: [] };
      for (let rep = 0; rep < 3; rep++) {
        const before = await activeId(page);
        const pb = await readProbes(page);
        await touchPath(cdp, page, offsetsToPath(sx, sy, offsets));
        const after = await activeId(page);
        const pa = await readProbes(page);
        const swDelta = (pa.doc.switches - pb.doc.switches);
        const bad = after !== before || swDelta !== 0 || pa.doc.axis !== 'y';
        gestures++; pr.runs++;
        if (bad) { misTriggers++; pr.misTriggers++; }
        pr.axes.push(pa.doc.axis);
        pr.activeStable.push(after === before);
        await sleep(140);
      }
    }
    R.doc = { start: { x: sx, y: sy }, gestures, misTriggers, perPath };
    await page.screenshot({ path: join(OUT, `${tag}-doc-after-vertical-drift.png`) });
    ok(`G-DOC-N [${tag}] 竖向起手 + 横向漂移重复 ${gestures} 次 ⇒ 0 次误切签（axis 恒 y、switches 不增）`,
      misTriggers === 0, `misTriggers=${misTriggers}/${gestures} axes=${JSON.stringify(Object.fromEntries(Object.entries(perPath).map(([k, v]) => [k, v.axes])))}`);

    // 正控：纯横向位移 −120 → 切到另一张文档
    const before = await activeId(page);
    const pb = await readProbes(page);
    await touchPath(cdp, page, offsetsToPath(sx, sy, lineOffsets(-120, 0, 10)));
    const after = await activeId(page);
    const pa = await readProbes(page);
    R.doc.horizontal = { before, after, axis: pa.doc.axis, switchesDelta: pa.doc.switches - pb.doc.switches, claimsDelta: pa.doc.claims - pb.doc.claims };
    await page.screenshot({ path: join(OUT, `${tag}-doc-after-horizontal-switch.png`) });
    ok(`G-DOC-P [${tag}] 纯横向 −120px ⇒ 正常切签（active 改变，axis=x，switches +1）`,
      after !== before && docIds.includes(after) && pa.doc.axis === 'x' && (pa.doc.switches - pb.doc.switches) === 1,
      JSON.stringify(R.doc.horizontal));

    // 负控：纯横向但未达最小提交位移（−30 < 48）⇒ 不切签
    const b2 = await activeId(page);
    const pb2 = await readProbes(page);
    await touchPath(cdp, page, offsetsToPath(sx, sy, lineOffsets(-30, 0, 6)));
    const a2 = await activeId(page);
    const pa2 = await readProbes(page);
    R.doc.underThreshold = { before: b2, after: a2, axis: pa2.doc.axis, switchesDelta: pa2.doc.switches - pb2.doc.switches, bouncesDelta: pa2.doc.bounces - pb2.doc.bounces };
    ok(`G-DOC-T [${tag}] 纯横向 −30px（< 48px 提交阈）⇒ 不切签（最小位移条件）`,
      a2 === b2 && (pa2.doc.switches - pb2.doc.switches) === 0,
      JSON.stringify(R.doc.underThreshold));
  }

  /* ── G-STRIP 顶部环签横滑切签 ── */
  {
    let chipBox = await page.locator('.mf-strip-chip.on').boundingBox();
    if (!chipBox) chipBox = await page.locator('.mf-strip-chip').first().boundingBox();
    const sx = Math.round(chipBox.x + chipBox.width / 2);
    const sy = Math.round(chipBox.y + chipBox.height / 2);
    let misTriggers = 0, gestures = 0;
    const perPath = {};
    for (const [pname, offsets] of Object.entries(DOC_DRIFT_PATHS)) {
      const pr = perPath[pname] = { runs: 0, misTriggers: 0, axes: [] };
      for (let rep = 0; rep < 3; rep++) {
        const before = await activeId(page);
        const pb = await readProbes(page);
        await touchPath(cdp, page, offsetsToPath(sx, sy, offsets));
        const after = await activeId(page);
        const pa = await readProbes(page);
        const swDelta = pa.strip.switches - pb.strip.switches;
        const bad = after !== before || swDelta !== 0 || pa.strip.axis !== 'y';
        gestures++; pr.runs++;
        if (bad) { misTriggers++; pr.misTriggers++; }
        pr.axes.push(pa.strip.axis);
        await sleep(140);
      }
    }
    R.strip = { start: { x: sx, y: sy }, gestures, misTriggers, perPath };
    ok(`G-STRIP-N [${tag}] 签上竖向起手 + 横向漂移重复 ${gestures} 次 ⇒ 0 次误切签（axis 恒 y、switches 不增）`,
      misTriggers === 0, `misTriggers=${misTriggers}/${gestures}`);

    // 正控：纯横向（朝有邻签的方向）−/+120 → 切签
    const before = await activeId(page);
    const idx = docIds.indexOf(before);
    const dir = idx === docIds.length - 1 ? 1 : -1; // 尾签左滑会端点回弹，改右滑上一张
    const pb = await readProbes(page);
    await touchPath(cdp, page, offsetsToPath(sx, sy, lineOffsets(dir * 120, 0, 10)));
    const after = await activeId(page);
    const pa = await readProbes(page);
    R.strip.horizontal = { before, after, dir, axis: pa.strip.axis, switchesDelta: pa.strip.switches - pb.strip.switches };
    ok(`G-STRIP-P [${tag}] 签上纯横向 ${dir * 120}px ⇒ 正常切签（active 改变，axis=x，switches +1）`,
      after !== before && pa.strip.axis === 'x' && (pa.strip.switches - pb.strip.switches) === 1,
      JSON.stringify(R.strip.horizontal));
  }

  /* ── G-DOTS 小点区手势 ── */
  {
    const dotsBox = await page.locator('.mf-dots').boundingBox();
    const sx = Math.round(dotsBox.x + dotsBox.width / 2);
    const sy = Math.round(dotsBox.y + dotsBox.height / 2);
    let misTriggers = 0, gestures = 0;
    const perPath = {};
    for (const [pname, offsets] of Object.entries(DOTS_DRIFT_PATHS)) {
      const pr = perPath[pname] = { runs: 0, misTriggers: 0, events: [] };
      for (let rep = 0; rep < 3; rep++) {
        const before = await activeId(page);
        await clearEvents(page);
        await touchPath(cdp, page, offsetsToPath(sx, sy, offsets));
        const after = await activeId(page);
        const ev = await eventKinds(page);
        const bad = after !== before || ev.includes('dots-swipe-x') || ev.includes('card-switch');
        gestures++; pr.runs++;
        if (bad) { misTriggers++; pr.misTriggers++; }
        pr.events.push(ev);
        await sleep(160);
      }
    }
    R.dots = { start: { x: sx, y: sy }, gestures, misTriggers, perPath };
    await page.screenshot({ path: join(OUT, `${tag}-dots-after-vertical-drift.png`) });
    ok(`G-DOTS-N [${tag}] 小点区竖向起手 + 横向漂移重复 ${gestures} 次 ⇒ 0 次误切签（无 dots-swipe-x/card-switch）`,
      misTriggers === 0, `misTriggers=${misTriggers}/${gestures}`);

    // 正控：纯横向 −80 → 切签
    const before = await activeId(page);
    await clearEvents(page);
    await touchPath(cdp, page, offsetsToPath(sx, sy, lineOffsets(-80, 0, 10)));
    const after = await activeId(page);
    const ev = await eventKinds(page);
    R.dots.horizontal = { before, after, events: ev };
    ok(`G-DOTS-P [${tag}] 小点区纯横向 −80px ⇒ 正常切签（active 改变 + dots-swipe-x）`,
      after !== before && docIds.includes(after) && ev.includes('dots-swipe-x'),
      `active ${before} → ${after} events=${JSON.stringify(ev)}`);
  }

  /* ── G-DECK 叠卡视图左右换卡 ── */
  {
    // 进叠卡：点堆叠入口钮（若已在叠卡则跳过）
    if (!(await page.locator('.mf-stack-view.open').count())) {
      const stackBtn = page.locator('.mf-cv-stack');
      if (await stackBtn.count()) await stackBtn.click();
    }
    await page.waitForSelector('.mf-stack-view.open', { timeout: 6000 });
    await page.waitForSelector('.mf-deck-card.on', { timeout: 6000 });
    await sleep(500);
    const frontBox = await page.locator('.mf-deck-card.on').boundingBox();
    const sx = Math.round(frontBox.x + frontBox.width / 2);
    const sy = Math.round(frontBox.y + frontBox.height * 0.62);
    const frontId = (p) => p.evaluate(() => document.querySelector('.mf-deck-card.on')?.dataset.tabId || null);
    let misTriggers = 0, gestures = 0;
    const perPath = {};
    for (const [pname, offsets] of Object.entries(DECK_DRIFT_PATHS)) {
      const pr = perPath[pname] = { runs: 0, misTriggers: 0, axes: [], events: [] };
      for (let rep = 0; rep < 3; rep++) {
        const before = await frontId(page);
        await clearEvents(page);
        await touchPath(cdp, page, offsetsToPath(sx, sy, offsets));
        await sleep(420); // 越过拖后 click 抑制窗，下一次 pointerdown 可武装
        const after = await frontId(page);
        const ev = await eventKinds(page);
        const pa = await readProbes(page);
        const bad = after !== before || ev.includes('deck-page') || ev.includes('deck-close') || pa.deck.axis !== 'y';
        gestures++; pr.runs++;
        if (bad) { misTriggers++; pr.misTriggers++; }
        pr.axes.push(pa.deck.axis);
        pr.events.push(ev);
      }
    }
    R.deck = { start: { x: sx, y: sy }, gestures, misTriggers, perPath };
    await page.screenshot({ path: join(OUT, `${tag}-deck-after-vertical-drift.png`) });
    ok(`G-DECK-N [${tag}] 叠卡竖向起手 + 横向漂移重复 ${gestures} 次 ⇒ 0 次误换卡/误关签（axis 恒 y）`,
      misTriggers === 0, `misTriggers=${misTriggers}/${gestures} axes=${JSON.stringify(Object.fromEntries(Object.entries(perPath).map(([k, v]) => [k, v.axes])))}`);

    // 正控：纯横向 −140 → 换卡
    const before = await frontId(page);
    await clearEvents(page);
    await touchPath(cdp, page, offsetsToPath(sx, sy, lineOffsets(-140, 0, 14)));
    await sleep(420);
    const after = await frontId(page);
    const ev = await eventKinds(page);
    const pa = await readProbes(page);
    R.deck.horizontal = { before, after, axis: pa.deck.axis, events: ev };
    ok(`G-DECK-P [${tag}] 叠卡纯横向 −140px ⇒ 正常换卡（front 改变 + deck-page + axis=x）`,
      after !== before && ev.includes('deck-page') && pa.deck.axis === 'x',
      `front ${before} → ${after} events=${JSON.stringify(ev)}`);

    // 收面：点中央卡（可点等价入口）回阅读面
    await page.touchscreen.tap(sx, sy).catch(() => {});
    await sleep(500);
    if (await page.locator('.mf-stack-view.open').count()) {
      await page.locator('.mf-deck-card.on').click({ position: { x: 10, y: 10 } }).catch(() => {});
      await sleep(400);
    }
  }

  /* ── G-EDGE 左边缘右滑返回（侧滑） ── */
  {
    await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
    await page.waitForSelector('.mobile-page.live[data-page="messages"]', { timeout: 8000 });
    await page.waitForSelector('.mobile-page[data-page="messages"] .fm-conv-row', { timeout: 8000 });
    await page.locator('.mobile-page[data-page="messages"] .fm-conv-row').first().click();
    await page.waitForSelector('.mobile-page.live[data-page="conversation"]', { timeout: 8000 });
    await sleep(500);
    const stack0 = (await readProbes(page)).stack;
    ok(`G-EDGE-pre [${tag}] 进入会话页（页面栈 messages→conversation）`,
      Array.isArray(stack0) && stack0[stack0.length - 1] === 'conversation',
      `stack=${JSON.stringify(stack0)}`);
    const x0 = 14;
    const y0 = Math.round(vp.height * 0.55);
    let misTriggers = 0, gestures = 0;
    const perPath = {};
    for (const [pname, offsets] of Object.entries(EDGE_DRIFT_PATHS)) {
      const pr = perPath[pname] = { runs: 0, misTriggers: 0, stacks: [] };
      for (let rep = 0; rep < 2; rep++) {
        await touchPath(cdp, page, offsetsToPath(x0, y0, offsets));
        await sleep(320);
        const prb = await readProbes(page);
        const onConv = (await page.locator('.mobile-page.live[data-page="conversation"]').count()) > 0;
        const bad = !onConv || (prb.stack && prb.stack[prb.stack.length - 1] !== 'conversation') || prb.edgeSwiping;
        gestures++; pr.runs++;
        if (bad) { misTriggers++; pr.misTriggers++; }
        pr.stacks.push(prb.stack);
      }
    }
    R.edge = { start: { x: x0, y: y0 }, gestures, misTriggers, perPath };
    await page.screenshot({ path: join(OUT, `${tag}-edge-after-vertical-drift.png`) });
    ok(`G-EDGE-N [${tag}] 左缘竖向起手 + 向右横向漂移重复 ${gestures} 次 ⇒ 0 次误触返回（仍在会话页）`,
      misTriggers === 0, `misTriggers=${misTriggers}/${gestures}`);

    // 负控：左缘纯横向但未达最小位移（dx=30 < 36px 快弹下限/72px 提交阈）⇒ 不返回
    await touchPath(cdp, page, offsetsToPath(x0, y0, lineOffsets(30, 0, 6)));
    await sleep(320);
    const smallStillConv = (await page.locator('.mobile-page.live[data-page="conversation"]').count()) > 0;
    R.edge.underThreshold = { stillConversation: smallStillConv, stack: (await readProbes(page)).stack };
    ok(`G-EDGE-T [${tag}] 左缘纯横向 30px（未达最小位移）⇒ 不返回（仍在会话页）`,
      smallStillConv, JSON.stringify(R.edge.underThreshold));

    // 正控：左缘纯横向 +150 → 返回消息列表
    await touchPath(cdp, page, offsetsToPath(x0, y0, lineOffsets(150, 0, 12)));
    await sleep(400);
    const backToList = (await page.locator('.mobile-page.live[data-page="messages"]').count()) > 0;
    const stack1 = (await readProbes(page)).stack;
    R.edge.horizontal = { backToList, stack: stack1 };
    await page.screenshot({ path: join(OUT, `${tag}-edge-after-horizontal-back.png`) });
    ok(`G-EDGE-P [${tag}] 左缘纯横向 +150px ⇒ 正常返回消息列表（stack 回到 messages）`,
      backToList && Array.isArray(stack1) && stack1[stack1.length - 1] === 'messages',
      JSON.stringify(R.edge.horizontal));
  }

  ok(`G0-end [${tag}] 全程零 pageerror`, errors.length === 0, errors.slice(0, 3).join(' | '));
  R.errors = errors;
  await ctx.close();
}

try {
  writeFileSync(join(OUT, 'readings-gesture-direction-lock.json'), JSON.stringify(readings, null, 2));
} catch { /* ignore */ }
await browser.close();
server.close();
console.log(`\nmobile-canvas-gesture-direction-lock: ${pass} PASS / ${fail} FAIL`);
console.log(`EVIDENCE → ${OUT}`);
process.exit(fail ? 1 : 0);
