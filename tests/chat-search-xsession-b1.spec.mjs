// chat-search-xsession-b1.spec.mjs — 聊天检索统一批1 **深历史跳转可见性**回归
// （验收打回项 2026-12-12，第二轮：高亮行不在视口）
//
// 两条腿，都必须按**真后端语义**跑：
//   · `cross` 跨会话：活动会话 s1，命中在 s2 第 25 条（共 200 条，s2 首屏是最新 50 条）；
//   · `same`  同会话：活动会话就是 s2 且已滚到首屏 150..199，命中第 25 条。
// 两者都命中 `currentOffset ⇒ replace=false` 的**前置补页**分支（真后端实况，见
// `_chat-search-anchor-fixture.mjs` 的 `answerLocateAnchor`）——旧夹具永远回
// `replace=true`，于是复审打回的「高亮行停在视口上方约 5500px」根本测不到。
//
// 判据（不再只是「`.search-hit-flash` 存在」）：
//   ① 点击到「行完整落在聊天容器可视区」< 3000ms；
//   ② 1.5s 后仍在可视区内（阅读位守护不得把滚动拉走）；
//   ③ 全程只有一帧定位、帧内 `mid` 非空；
//   ④ 无失败提示、无归档展开（可回放命中不该走那条面）。
//
// 运行（两种壳都要跑）：
//   node tests/chat-search-xsession-b1.spec.mjs            # 无头
//   XS_HEADED=1 node tests/chat-search-xsession-b1.spec.mjs # 有头（肉眼可看）
// 基线对照（证明用例真能抓到退化）：
//   XS_CHATSEARCH_JS=<旧 chatSearch.js> node tests/chat-search-xsession-b1.spec.mjs
// 证据：XS_SHOT_DIR（缺省系统临时目录）+ XS_SHOT_PREFIX。

import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { messageMid, midOfMessage, parseMid } from '../src/main/resources/web/js/messageIdentity.js';
import {
  answerLocateAnchor, waitFlashVisible, flashStillVisible, MAX_HISTORY_PAGE,
} from './_chat-search-anchor-fixture.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : normalize(join(HERE, '..', 'src', 'main', 'resources', 'web'));
const CHATSEARCH_JS = process.env.XS_CHATSEARCH_JS ? normalize(process.env.XS_CHATSEARCH_JS) : '';
const SHOT_DIR = process.env.XS_SHOT_DIR || join(tmpdir(), 'xsession-evidence');
const SHOT_PREFIX = process.env.XS_SHOT_PREFIX || 'xsession';
const HEADED = process.env.XS_HEADED === '1';

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

const HIGHLIGHT_LIMIT_MS = 3000;
const T0 = 1_764_500_000_000;
const NEEDLE = 'xsession-needle';
const TARGET_ORD = 25;
const TARGET_TEXT = `目标消息 #${TARGET_ORD} ${NEEDLE}\n第二行：目标在首屏 50 条之外（前置补页后方可到达）`;

// ── 首屏内命中（二审阻塞项：mid 毫秒偏差 + 更早的同文案行 ⇒ 高亮错行）──
// 400 行、首屏 = 350..399（命中与重复行都在已加载窗口里），刻意不出网：
// 修好后应当**零定位请求**、按身份容差直查命中目标行。
const INWIN_TOTAL = 400;
const INWIN_TARGET = 395;
const DUP_TEXT = '重复文案 dup-needle：这条正文在窗口里出现了两次，逐字节相同。';
const INWIN_SCENARIOS = Object.freeze([
  { kind: 'inwin-dupe-same', hitSid: 's1', activeId: 's1', skewMs: 3, dupOrd: 393, dupRole: 'ai' },
  { kind: 'inwin-dupe-cross', hitSid: 's2', activeId: 's1', skewMs: 3, dupOrd: 393, dupRole: 'ai' },
  { kind: 'inwin-role', hitSid: 's1', activeId: 's1', skewMs: 5, dupOrd: 380, dupRole: 'user' },
]);

let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures++;
}

const makeDataset = (withNeedle) => Array.from({ length: 200 }, (_, i) => ({
  type: i % 2 === 0 ? 'user' : 'ai',
  text: (withNeedle && i === TARGET_ORD) ? TARGET_TEXT : `msg #${i} filler text`,
  timestamp: T0 + i * 60_000,
}));

function serveHistory(ws, msg, dataset) {
  const before = msg.beforeIndex ?? dataset.length;
  const limit = msg.limit || 50;
  const offset = Math.max(0, before - limit);
  ws.send(JSON.stringify({
    type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId,
    requestedBeforeIndex: msg.beforeIndex ?? null,
    messages: dataset.slice(offset, before),
    offset, total: dataset.length, hasMore: offset > 0, status: 'ok',
  }));
}

async function bootBrowser() {
  return chromium.launch({ headless: !HEADED });
}

/** 一个场景 = 一次独立浏览器上下文；`kind` 决定活动会话与是否跨会话。 */
async function runCase(browser, kind, opts = {}) {
  const sessions = [
    { id: 's1', name: 'Active Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 300_000 },
    { id: 's2', name: 'Target Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 200 * 60_000 },
  ];
  const datasets = { s1: makeDataset(false), s2: makeDataset(true) };
  const activeId = kind === 'cross' ? 's1' : 's2';
  const target = datasets.s2[TARGET_ORD];
  const targetMid = midOfMessage(target);
  const frames = [];
  const answers = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    // scrollTop 打点（jsdom 无关，纯浏览器）：记录「谁在什么时候改了多少」——复审要的
    // 关键 trace 就是这条线：修复前阅读位守护会在 flashRow 发起滚动后 2ms 把视口拉回
    // 底部；修复后这段回写不再出现，滚动由显式导航自己落地。
    try {
      window.__xsTrace = [];
      const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
      Object.defineProperty(Element.prototype, 'scrollTop', {
        configurable: true,
        get() { return desc.get.call(this); },
        set(v) {
          if (this && this.id === 'chat') {
            const where = String(new Error().stack || '').split('\n').slice(1, 4)
              .map((x) => x.trim().replace(/^at\s+/, '')).join(' <- ');
            window.__xsTrace.push({ t: Math.round(performance.now()), v: Math.round(v), where });
          }
          desc.set.call(this, v);
        },
      });
    } catch { /* 老引擎：没有打点也能跑 */ }
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    localStorage.setItem('stand_sw', '0');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json',
          body: JSON.stringify({ sessions, activeId }) });
      }
      if (p === '/api/search/chat') {
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { ETag: `"x-${kind}"` },
          body: JSON.stringify({
            hits: [{ sid: 's2', ord: TARGET_ORD, kind: 'message', ts: target.timestamp,
              snippet: TARGET_TEXT.replace(/\n/g, ' '), stableId: 'b'.repeat(64),
              extra: { role: 'ai', mid: targetMid, full: TARGET_TEXT } }],
            total: 1, degraded: false, indexGeneration: 'gen-x', nextCursor: null,
          }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    const rel = p === '/' ? '/index.html' : p;
    const file = normalize(join(WEB, rel));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    const served = (rel === '/js/chatSearch.js' && CHATSEARCH_JS) ? CHATSEARCH_JS : file;
    try {
      return route.fulfill({
        status: 200,
        contentType: MIME[extname(served)] || 'application/octet-stream',
        body: readFileSync(served),
      });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const cfg = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const ss = () => ws.send(JSON.stringify({ type: 'sessionList', sessions, folders: [], activeId }));
    cfg(); ss();
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (msg.type === 'getConfig') { cfg(); return; }
      if (msg.type === 'getSessions' || msg.type === 'listSessions') { ss(); return; }
      frames.push({
        type: msg.type, sessionId: msg.sessionId || '', mid: msg.mid || '',
        ts: msg.ts || 0, currentOffset: msg.currentOffset ?? null,
      });
      const ds = datasets[msg.sessionId] || datasets[activeId];
      if (msg.type === 'getHistory') serveHistory(ws, msg, ds);
      else if (msg.type === 'locateHistoryAnchor') {
        const { frame, mode } = answerLocateAnchor(msg, ds, { parseMid, midOfMessage });
        answers.push({ mode, replace: frame.replace, index: frame.index, offset: frame.page?.offset,
          pageRows: frame.page?.messages?.length ?? 0, mid: frame.mid || '', currentOffset: msg.currentOffset });
        ws.send(JSON.stringify(frame));
      }
    });
  });
  await page.goto('http://stand-fixture.test/');
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  if (kind === 'same') {
    // 同会话深历史前提：把聊天窗滚到首屏（最新 50 条），让 currentOffset=150 成立。
    await page.waitForFunction(() => {
      const c = document.querySelector('#chat');
      return !!c && c.scrollHeight > c.clientHeight;
    }, null, { timeout: 15000 });
  }
  await page.click('#search-btn');
  await page.fill('#search-keyword', NEEDLE);
  await page.click('#search-go');
  await page.waitForSelector('.search-result', { timeout: 5000 });

  frames.length = 0;
  const t0 = Date.now();
  // 打点零点：与 `Date.now()` 无关，纯页面时钟——trace 只统计「点击之后」的 scrollTop 写点。
  await page.evaluate(() => { window.__xsT0 = Math.round(performance.now()); });
  await page.click('.search-result');
  const hit = await waitFlashVisible(page, 6000);
  // 落点实拍（高亮类 1800ms 后自动摘除，所以「落地这一刻」必须先拍）。
  const shotLanded = join(SHOT_DIR, `${SHOT_PREFIX}-${kind}-${HEADED ? 'headed' : 'headless'}-landed.png`);
  await new Promise((r) => setTimeout(r, 150)); // 让高亮动画取到峰值再取景
  await page.screenshot({ path: shotLanded });
  // 关键 trace 截取：从「显式导航第一次写 scrollTop」起往后 12 条，并统计**导航之后**
  // 阅读位守护（ResizeObserver 回写）出现的次数——修复后应为 0。
  const trace = await page.evaluate(() => {
    const all = window.__xsTrace || [];
    // 只统计点击之后的写点：点击前首屏/锚点还原的写点与本次跳转无关。
    const from = all.filter((e) => typeof window.__xsT0 === 'number' && e.t >= window.__xsT0);
    return {
      entries: from.slice(0, 12),
      guardWritesAfterNavigation: from.filter((e) => e.where.includes('ResizeObserver')).length,
    };
  });
  // 落点守护必须**用户一动就收手**（二审建议项）：落地后立刻发一次 wheel 并把
  // scrollTop 推走 60px；若守护还攥着，它会把视口拉回居中位（≈落地位）。
  // 这一项与「1.5s 后仍在视口」互斥（用户接手后，后续分块增长会正常顶动内容），
  // 所以放在**独立场景**里跑：`[cross+wheel]`。
  let wheelKept = null;
  if (opts.wheel && hit.elapsed !== null) {
    const baseTop = hit.metrics?.container?.scrollTop || 0;
    await page.evaluate((top) => {
      const chat = /** @type {HTMLElement|null} */ (document.getElementById('chat'));
      if (!chat) return;
      chat.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true }));
      chat.scrollTop = top + 60;
    }, baseTop);
    await new Promise((r) => setTimeout(r, 250));
    const nowTop = await page.evaluate(() => Math.round(document.getElementById('chat')?.scrollTop || 0));
    wheelKept = { baseTop, nowTop, kept: nowTop >= baseTop + 40 };
  }
  const after = (hit.elapsed !== null && !opts.wheel)
    ? await flashStillVisible(page, { rowKey: hit.metrics?.rowKey || '', waitMs: 1500 })
    : null;
  const shot = join(SHOT_DIR, `${SHOT_PREFIX}-${kind}${opts.wheel ? '-wheel' : ''}-${HEADED ? 'headed' : 'headless'}-after1.5s.png`);
  // 复拍前把高亮类补回去（只影响取景，不改任何语义——类本就是 1.8s 的一次性提示）。
  await page.evaluate((key) => {
    const el = key ? document.querySelector(`[data-mid="${key}"]`) : null;
    if (!el) return;
    el.classList.remove('search-hit-flash');
    void el.offsetWidth;
    el.classList.add('search-hit-flash');
  }, hit.metrics?.rowKey || '');
  await page.screenshot({ path: shot });
  const notices = await page.evaluate(() => [...document.querySelectorAll('.nebflow-toast, .cnx-pill')]
    .map((el) => (el.textContent || '').trim()));
  const archived = await page.evaluate(() => !!document.querySelector('.search-result-archived-body'));

  const locateFrames = frames.filter((f) => f.type === 'locateHistoryAnchor');
  const prepend = answers.some((a) => a.mode === 'prepend');
  console.log(`# case=${kind} headed=${HEADED} shotLanded=${shotLanded} shotAfter=${shot}`);
  console.log(`METRICS_${kind}_${HEADED ? 'headed' : 'headless'}=${JSON.stringify({ hit: hit.metrics, after })}`);
  console.log(`ANSWER_${kind}=${JSON.stringify(answers)}`);
  console.log(`TRACE_${kind}_${HEADED ? 'headed' : 'headless'}=${JSON.stringify(trace)}`);
  console.log(`ELAPSED_MS_${kind}_${HEADED ? 'headed' : 'headless'}=${hit.elapsed}`);

  ok(`[${kind}] the real backend branch is exercised (currentOffset => replace=false prepend)`,
    prepend && MAX_HISTORY_PAGE === 500,
    `answers=${JSON.stringify(answers)}`);
  ok(`[${kind}] the locate frame carries the hit mid`,
    locateFrames.length === 1 && locateFrames[0].mid === targetMid,
    `frames=${JSON.stringify(locateFrames)}`);
  ok(`[${kind}] the highlighted row is fully inside the chat viewport`,
    hit.elapsed !== null && hit.metrics?.inside === true,
    `elapsed=${hit.elapsed}ms metrics=${JSON.stringify(hit.metrics)}`);
  if (!opts.wheel) {
    ok(`[${kind}] the highlighted row is still inside the chat viewport after 1.5s`,
      !!after && after.inside === true,
      `after=${JSON.stringify(after)}`);
  }
  ok(`[${kind}] click to visible highlight stays under ${HIGHLIGHT_LIMIT_MS}ms`,
    hit.elapsed !== null && hit.elapsed < HIGHLIGHT_LIMIT_MS,
    `elapsed=${hit.elapsed}ms (t0=${t0})`);
  ok(`[${kind}] the reading-position guard never rewrites scrollTop after the click`,
    trace.guardWritesAfterNavigation === 0,
    `guardWritesAfterNavigation=${trace.guardWritesAfterNavigation} trace=${JSON.stringify(trace.entries)}`);
  if (wheelKept) {
    ok(`[${kind}+wheel] the landing guard yields to the first user scroll (no 1.2s scroll lock)`,
      wheelKept.kept === true, `wheel=${JSON.stringify(wheelKept)}`);
  }
  ok(`[${kind}] no failure notice and no archived expansion`,
    !notices.some((x) => x.includes('未能在会话中定位该消息')) && !archived,
    `notices=${JSON.stringify(notices)} archived=${archived}`);

  await context.close();
}

/**
 * 首屏内命中（二审阻塞项）：命中行**已在已加载窗口里**，`mid` 只有毫秒偏差，窗口里
 * 还有更早的同文案行（同角色 / 不同角色两种）。修复前 `hitInDom()` 直接退到文本扫描
 * 取首条 ⇒ 高亮更早的那条、零请求；修复后必须按「同角色 + 同指纹 + |Δts| ≤ 2000ms
 * 取最近」命中目标行，且**依旧零定位请求**（快路径不得因修复变慢）。
 */
async function runInWindowCase(browser, sc) {
  const { kind, hitSid, activeId, skewMs, dupOrd, dupRole } = sc;
  const sessions = [
    { id: 's1', name: 'Session One', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 400 * 60_000 },
    { id: 's2', name: 'Session Two', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 400 * 60_000 },
  ];
  const make = () => Array.from({ length: INWIN_TOTAL }, (_, i) => {
    if (i === INWIN_TARGET) return { type: 'ai', text: DUP_TEXT, timestamp: T0 + i * 60_000 };
    if (i === dupOrd) return { type: dupRole, text: DUP_TEXT, timestamp: T0 + i * 60_000 };
    return { type: i % 2 === 0 ? 'user' : 'ai', text: `msg #${i} filler text`, timestamp: T0 + i * 60_000 };
  });
  const datasets = { s1: make(), s2: make() };
  const target = datasets[hitSid][INWIN_TARGET];
  const targetMid = midOfMessage(target);
  const skewMid = messageMid({
    ts: target.timestamp - skewMs, role: 'assistant', text: target.text,
  });
  const dupMid = midOfMessage(datasets[hitSid][dupOrd]);
  const frames = [];
  const answers = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    localStorage.setItem('stand_sw', '0');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json',
          body: JSON.stringify({ sessions, activeId }) });
      }
      if (p === '/api/search/chat') {
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { ETag: `"iw-${kind}"` },
          body: JSON.stringify({
            hits: [{ sid: hitSid, ord: INWIN_TARGET, kind: 'message', ts: target.timestamp - skewMs,
              snippet: DUP_TEXT, stableId: 'd'.repeat(64),
              extra: { role: 'ai', mid: skewMid, full: DUP_TEXT } }],
            total: 1, degraded: false, indexGeneration: 'gen-iw', nextCursor: null,
          }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    const rel = p === '/' ? '/index.html' : p;
    const file = normalize(join(WEB, rel));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    const served = (rel === '/js/chatSearch.js' && CHATSEARCH_JS) ? CHATSEARCH_JS : file;
    try {
      return route.fulfill({
        status: 200,
        contentType: MIME[extname(served)] || 'application/octet-stream',
        body: readFileSync(served),
      });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const cfg = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const ss = () => ws.send(JSON.stringify({ type: 'sessionList', sessions, folders: [], activeId }));
    cfg(); ss();
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (msg.type === 'getConfig') { cfg(); return; }
      if (msg.type === 'getSessions' || msg.type === 'listSessions') { ss(); return; }
      if (msg.type === 'getHistory') { serveHistory(ws, msg, datasets[msg.sessionId] || datasets[activeId]); return; }
      frames.push({ type: msg.type, sessionId: msg.sessionId || '', mid: msg.mid || '' });
      if (msg.type === 'locateHistoryAnchor') {
        const { frame, mode } = answerLocateAnchor(msg, datasets[msg.sessionId] || datasets[activeId],
          { parseMid, midOfMessage });
        answers.push({ mode, index: frame.index, mid: frame.mid || '' });
        ws.send(JSON.stringify(frame));
      }
    });
  });
  await page.goto('http://stand-fixture.test/');
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.waitForFunction(
    (mid) => !!document.querySelector(`[data-mid="${mid}"]`),
    targetMid, { timeout: 15000 }
  );
  await page.click('#search-btn');
  await page.fill('#search-keyword', 'dup-needle');
  await page.click('#search-go');
  await page.waitForSelector('.search-result', { timeout: 5000 });

  frames.length = 0;
  const t0 = Date.now();
  await page.click('.search-result');
  const hit = await waitFlashVisible(page, 6000);
  const shotLanded = join(SHOT_DIR, `${SHOT_PREFIX}-${kind}-landed.png`);
  await new Promise((r) => setTimeout(r, 150));
  await page.screenshot({ path: shotLanded });
  const after = hit.elapsed !== null
    ? await flashStillVisible(page, { rowKey: hit.metrics?.rowKey || '', waitMs: 1500 })
    : null;
  const notices = await page.evaluate(() => [...document.querySelectorAll('.nebflow-toast, .cnx-pill')]
    .map((el) => (el.textContent || '').trim()));
  const locateFrames = frames.filter((f) => f.type === 'locateHistoryAnchor');
  const flashedMid = hit.metrics?.rowKey || '';
  console.log(`# in-window case=${kind} shot=${shotLanded}`);
  console.log(`INWIN_${kind}=${JSON.stringify({
    flashedMid, targetMid, dupMid, elapsed: hit.elapsed, frames: locateFrames,
    answers, inside: hit.metrics?.inside === true, afterInside: after?.inside === true, notices,
  })}`);

  ok(`[${kind}] the highlighted row is the TARGET row, not the earlier same-text row`,
    flashedMid === targetMid,
    `flashed=${flashedMid} target=${targetMid} dup=${dupMid} elapsed=${hit.elapsed}ms`);
  ok(`[${kind}] the in-window fast path stays request-free (no locate round trip)`,
    locateFrames.length === 0, `frames=${JSON.stringify(locateFrames)} answers=${JSON.stringify(answers)}`);
  ok(`[${kind}] the target row is fully inside the chat viewport`,
    hit.metrics?.inside === true, `metrics=${JSON.stringify(hit.metrics)}`);
  ok(`[${kind}] the target row is still inside the chat viewport after 1.5s`,
    after?.inside === true, `after=${JSON.stringify(after)}`);
  ok(`[${kind}] no failure notice and total time under the 3s budget`,
    !notices.some((x) => x.includes('未能在会话中定位该消息'))
      && hit.elapsed !== null && hit.elapsed < HIGHLIGHT_LIMIT_MS,
    `notices=${JSON.stringify(notices)} elapsed=${hit.elapsed}ms (t0=${t0})`);
  await context.close();
}

// ── 文本腿裁决（三审阻塞项 2026-12-12：指纹被索引后改写 ⇒ 前端等满 8s / 幽灵命中被
// 硬指到邻近行）──
// 数据面：命中正文在**索引之后被改写**（前 80 字与回放行逐字节相同、尾巴不同）⇒ 身份
// 腿必然失配；窗口里还有一条更早的同文案行（CS-SCN-007 的幽灵命中面）。两种后端：
//   · `backend:'new'`    —— 新语义（本提交）：请求带 mid 且身份腿 None ⇒ found=false、
//     零高亮、就地摊开原文；
//   · `backend:'legacy'` —— 旧后端 / 混部：应答 found=true 但**不带 canonical mid** ⇒
//     前端必须立刻按文本落点（< 1s），不得按身份把 SWITCH_BUDGET_MS(8s) 等满。
const GHOST_TOTAL = 400;
const GHOST_TARGET = 395;
const GHOST_DUP = 393;
const GHOST_HEAD = ('幽灵命中 ghost-needle：这段正文在索引之后被改写过一次，前八十个字符与回放行逐字节完全相同，'
  + '所以按文本扫描一定找得到它而按身份指纹一定认不出它，这正是三审打回的那个组合。').slice(0, 80);
const GHOST_OLD = `${GHOST_HEAD}【回放行的尾巴：原文】`;
const GHOST_NEW = `${GHOST_HEAD}【索引里的尾巴：改写后】`;
const TEXTLEG_SCENARIOS = Object.freeze([
  { kind: 'textleg-ghost-new', backend: 'new' },
  { kind: 'textleg-nomid-legacy', backend: 'legacy' },
]);

/**
 * 文本腿裁决回归（三审阻塞项）：见上方数据面说明。
 * @param {import('playwright').Browser} browser
 * @param {{kind: string, backend: 'new'|'legacy'}} sc
 */
async function runTextLegCase(browser, sc) {
  const { kind, backend } = sc;
  const sessions = [
    { id: 's1', name: 'Ghost Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 400 * 60_000 },
    { id: 's2', name: 'Other Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 400 * 60_000 },
  ];
  const make = () => Array.from({ length: GHOST_TOTAL }, (_, i) => {
    if (i === GHOST_TARGET || i === GHOST_DUP) {
      return { type: 'ai', text: GHOST_OLD, timestamp: T0 + i * 60_000 };
    }
    return { type: i % 2 === 0 ? 'user' : 'ai', text: `msg #${i} filler text`, timestamp: T0 + i * 60_000 };
  });
  const dataset = make();
  const target = dataset[GHOST_TARGET];
  const targetMid = midOfMessage(target);                                  // 回放行身份（DOM 打标）
  const indexMid = messageMid({ ts: target.timestamp, role: 'assistant', text: GHOST_NEW }); // 索引后身份
  const frames = [];
  const answers = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    localStorage.setItem('stand_sw', '0');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json',
          body: JSON.stringify({ sessions, activeId: 's1' }) });
      }
      if (p === '/api/search/chat') {
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { ETag: `"tl-${kind}"` },
          body: JSON.stringify({
            hits: [{ sid: 's1', ord: GHOST_TARGET, kind: 'message', ts: target.timestamp,
              snippet: GHOST_HEAD, stableId: 'e'.repeat(64),
              extra: { role: 'ai', mid: indexMid, full: GHOST_NEW } }],
            total: 1, degraded: false, indexGeneration: 'gen-tl', nextCursor: null,
          }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    const rel = p === '/' ? '/index.html' : p;
    const file = normalize(join(WEB, rel));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    const served = (rel === '/js/chatSearch.js' && CHATSEARCH_JS) ? CHATSEARCH_JS : file;
    try {
      return route.fulfill({
        status: 200,
        contentType: MIME[extname(served)] || 'application/octet-stream',
        body: readFileSync(served),
      });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const cfg = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const ss = () => ws.send(JSON.stringify({ type: 'sessionList', sessions, folders: [], activeId: 's1' }));
    cfg(); ss();
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (msg.type === 'getConfig') { cfg(); return; }
      if (msg.type === 'getSessions' || msg.type === 'listSessions') { ss(); return; }
      if (msg.type === 'getHistory') { serveHistory(ws, msg, dataset); return; }
      frames.push({ type: msg.type, sessionId: msg.sessionId || '', mid: msg.mid || '' });
      if (msg.type === 'locateHistoryAnchor') {
        // `legacy`：模拟旧后端——请求里的 mid 被丢掉，服务端走 textPrefix 兼容腿
        // （应答 found=true 但**不带** canonical mid）。这正是混部部署的应答形状。
        const ask = backend === 'legacy' ? { ...msg, mid: '' } : msg;
        const { frame, mode } = answerLocateAnchor(ask, dataset, { parseMid, midOfMessage });
        answers.push({ mode, found: frame.found === true, index: frame.index ?? null, mid: frame.mid || '',
          replace: frame.replace === true, sentMid: msg.mid || '' });
        ws.send(JSON.stringify(frame));
      }
    });
  });
  await page.goto('http://stand-fixture.test/');
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.waitForFunction((mid) => !!document.querySelector(`[data-mid="${mid}"]`), targetMid, { timeout: 15000 });
  await page.click('#search-btn');
  await page.fill('#search-keyword', 'ghost-needle');
  await page.click('#search-go');
  await page.waitForSelector('.search-result', { timeout: 5000 });

  frames.length = 0;
  const t0 = Date.now();
  await page.click('.search-result');
  let hit = null;
  let archivedAt = null;
  if (backend === 'legacy') {
    hit = await waitFlashVisible(page, 12000);
  } else {
    const at = Date.now();
    archivedAt = await page.waitForSelector('.search-result-archived-body', { timeout: 12000 })
      .then(() => Date.now() - at).catch(() => null);
    hit = await waitFlashVisible(page, 1500);           // 该组合**不该**有高亮
  }
  const shot = join(SHOT_DIR, `${SHOT_PREFIX}-${kind}-${HEADED ? 'headed' : 'headless'}.png`);
  await page.screenshot({ path: shot });
  const notices = await page.evaluate(() => [...document.querySelectorAll('.nebflow-toast, .cnx-pill')]
    .map((el) => (el.textContent || '').trim()));
  const archived = await page.evaluate(() => !!document.querySelector('.search-result-archived-body'));
  const flashedMid = hit.metrics?.rowKey || '';
  const locateFrames = frames.filter((f) => f.type === 'locateHistoryAnchor');
  console.log(`# text-leg case=${kind} backend=${backend} shot=${shot} headLen=${GHOST_HEAD.length}`);
  console.log(`TEXTLEG_${kind}=${JSON.stringify({
    backend, indexMid, targetMid, flashedMid, elapsed: hit.elapsed, archivedAt, archived,
    answers, frames: locateFrames.length, notices,
  })}`);

  ok(`[${kind}] the rewritten index text really breaks the identity face (DOM lookup misses)`,
    indexMid !== targetMid, `indexMid=${indexMid} targetMid=${targetMid}`);
  ok(`[${kind}] the locate request carried the index mid`,
    locateFrames.length === 1 && locateFrames[0].mid === indexMid,
    `frames=${JSON.stringify(locateFrames)}`);
  if (backend === 'legacy') {
    ok(`[${kind}] the legacy answer carries no canonical mid (text-leg decision)`,
      answers.length === 1 && answers[0].found === true && answers[0].mid === '',
      `answers=${JSON.stringify(answers)}`);
    ok(`[${kind}] click to highlight stays under 1000ms (no 8s identity wait)`,
      hit.elapsed !== null && hit.elapsed < 1000, `elapsed=${hit.elapsed}ms (t0=${t0})`);
    ok(`[${kind}] the text landing lands on the replay row that carries the old text`,
      flashedMid === targetMid, `flashed=${flashedMid} target=${targetMid}`);
  } else {
    ok(`[${kind}] the server answers found=false when the identity leg misses`,
      answers.length === 1 && answers[0].found === false && answers[0].mode === 'not-found',
      `answers=${JSON.stringify(answers)}`);
    ok(`[${kind}] no row is highlighted at all`, flashedMid === '' && hit.elapsed === null,
      `flashed=${flashedMid} elapsed=${hit.elapsed}ms`);
    ok(`[${kind}] the original text is expanded in place within 3s`,
      archivedAt !== null && archivedAt < 3000, `archivedAt=${archivedAt}ms archived=${archived}`);
  }
  ok(`[${kind}] no "cannot locate" failure toast`,
    !notices.some((x) => x.includes('未能在会话中定位该消息')), `notices=${JSON.stringify(notices)}`);
  await context.close();
}

async function run() {
  mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await bootBrowser();
  console.log(`# XS_HEADED=${HEADED ? 1 : 0} XS_CHATSEARCH_JS=${CHATSEARCH_JS || '(working tree)'} XS_SHOT_DIR=${SHOT_DIR}`);
  await runCase(browser, 'cross');
  await runCase(browser, 'same');
  await runCase(browser, 'cross', { wheel: true });
  for (const sc of INWIN_SCENARIOS) await runInWindowCase(browser, sc);
  for (const sc of TEXTLEG_SCENARIOS) await runTextLegCase(browser, sc);
  await browser.close();
  if (failures) {
    console.log(`\n${failures} chat-search jump check(s) FAILED`);
    process.exit(1);
  }
  console.log('\nAll chat-search jump checks passed');
}

run().catch((e) => { console.error(e); process.exit(1); });
