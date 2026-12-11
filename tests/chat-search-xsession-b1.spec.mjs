// chat-search-xsession-b1.spec.mjs — 聊天检索统一批1 **跨会话跳转回归**（验收打回项，2026-12-12）
//
// 打回场景（验收方 ffaf9429 实测 8530ms，稳定复现 5/5）：
//   搜索面板点击一条**非当前活动会话**（s1 活动，命中在 s2）且早于目标会话首屏 50 条的
//   消息。批1 的 `revealLocator` 曾是「先定位、后切会话」：定位应答回到 `main.js` 时
//   `state.activeSessionId` 还不是 s2 ⇒ 落页被判 `applied=false`（不替换），前端只能把
//   8000ms 的 `SWITCH_BUDGET_MS` 等满，再经 `scrollToMessage` 补发第二次定位（且补发帧
//   当时漏了 `mid`）。本件把这三件事一起钉住：
//     ① 点击到高亮 **< 3000ms**（绝不等满 8s 预算）；
//     ② 发出的定位帧带 `mid`（身份锚，不是旧 textPrefix 腿）；
//     ③ 可回放命中不弹失败提示、也不就地摊开归档原文（那不是「不可回放」）。
//
// 运行：node tests/chat-search-xsession-b1.spec.mjs
// 基线对照（证明本件真的能抓到退化）：XS_CHATSEARCH_JS=<旧版 chatSearch.js 路径> \
//   node tests/chat-search-xsession-b1.spec.mjs
// 证据：XS_SHOT_DIR（缺省 = 系统临时目录），文件名前缀 XS_SHOT_PREFIX。

import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { midOfMessage, parseMid } from '../src/main/resources/web/js/messageIdentity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : normalize(join(HERE, '..', 'src', 'main', 'resources', 'web'));
const CHATSEARCH_JS = process.env.XS_CHATSEARCH_JS
  ? normalize(process.env.XS_CHATSEARCH_JS)
  : '';
const SHOT_DIR = process.env.XS_SHOT_DIR || join(tmpdir(), 'xsession-evidence');
const SHOT_PREFIX = process.env.XS_SHOT_PREFIX || 'xsession';

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

/** 点击到高亮的硬上限：亚秒级是常态，3s 已足够宽（旧实现 8.5s 必红）。 */
const HIGHLIGHT_LIMIT_MS = 3000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures++;
}

const T0 = 1_764_500_000_000;
const NEEDLE = 'xsession-needle';
const TARGET_ORD = 25;                 // 首屏 50 条之外（index 150..199）
const TARGET_TEXT = `跨会话目标消息 ${NEEDLE}\n第二行：目标在首屏 50 条之外`;

function makeDataset(withNeedle) {
  return Array.from({ length: 200 }, (_, i) => ({
    type: i % 2 === 0 ? 'user' : 'ai',
    text: (withNeedle && i === TARGET_ORD) ? TARGET_TEXT : `msg #${i} filler text`,
    timestamp: T0 + i * 60_000,
  }));
}

/** 定位腿 mock：逐字照 `SessionStore.locateUiMessageIndexByMid` + 旧 textPrefix 兜底。 */
function answerLocateMid(msg, dataset) {
  const wantMid = String(msg.mid || '');
  const want = parseMid(wantMid);
  const rowMid = (m) => midOfMessage(m);
  let idx = -1;
  let canonical = '';
  if (wantMid) {
    const i = dataset.findIndex((m) => rowMid(m) === wantMid);
    if (i >= 0) { idx = i; canonical = wantMid; }
  }
  if (idx < 0 && want) {
    let best = -1;
    let bestDelta = Infinity;
    dataset.forEach((m, i) => {
      const cand = parseMid(rowMid(m));
      if (!cand || cand.role !== want.role || cand.fingerprint !== want.fingerprint) return;
      const delta = Math.abs(cand.ts - want.ts);
      if (delta <= 2000 && delta < bestDelta) { best = i; bestDelta = delta; }
    });
    if (best >= 0) { idx = best; canonical = rowMid(dataset[best]); }
  }
  const base = { type: 'historyAnchorResult', sessionId: msg.sessionId, requestId: msg.requestId };
  if (idx < 0) {
    const norm = (s) => String(s ?? '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
    const prefix = norm(String(msg.textPrefix || '')).slice(0, 80);
    const roleOk = (m) => !msg.role || (msg.role === 'user' ? m.type === 'user' : m.type !== 'user');
    if (prefix) {
      const ts = Number(msg.ts) || 0;
      let i = dataset.findIndex((m) => roleOk(m) && ts > 0 && m.timestamp === ts && norm(m.text).includes(prefix));
      if (i < 0) i = dataset.findIndex((m) => roleOk(m) && norm(m.text).includes(prefix));
      if (i >= 0) { idx = i; canonical = ''; }
    }
  }
  if (idx < 0) return { ...base, found: false };
  const total = dataset.length;
  const endIdx = Math.min(total, Math.max(idx + 25, 50));
  const startIdx = Math.max(0, idx - 25);
  return {
    ...base, found: true, index: idx, total, replace: true, mid: canonical,
    page: {
      type: 'historyPage', sessionId: msg.sessionId, messages: dataset.slice(startIdx, endIdx),
      offset: startIdx, total, hasMore: startIdx > 0, status: 'ok',
    },
  };
}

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

async function run() {
  mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const sessions = [
    { id: 's1', name: 'Active Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 300_000 },
    { id: 's2', name: 'Target Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 200 * 60_000 },
  ];
  const datasets = { s1: makeDataset(false), s2: makeDataset(true) };
  const target = datasets.s2[TARGET_ORD];
  const targetMid = midOfMessage(target);
  /** 页面→服务端的帧（含发出时间），判据 ② 的证据面。 */
  const frames = [];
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
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { ETag: '"x1"' },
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
    // 基线对照：只把 chatSearch.js 换成旧版本，其余一律按工作树。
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
      frames.push({
        type: msg.type, sessionId: msg.sessionId || '', mid: msg.mid || '',
        ts: msg.ts || 0, currentOffset: msg.currentOffset ?? null,
      });
      const ds = datasets[msg.sessionId] || datasets.s1;
      if (msg.type === 'getHistory') serveHistory(ws, msg, ds);
      else if (msg.type === 'locateHistoryAnchor') ws.send(JSON.stringify(answerLocateMid(msg, ds)));
    });
  });
  await page.goto('http://stand-fixture.test/');
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.click('#search-btn');
  await page.fill('#search-keyword', NEEDLE);
  await page.click('#search-go');
  await page.waitForSelector('.search-result', { timeout: 5000 });

  const t0 = Date.now();
  frames.length = 0;
  await page.click('.search-result');
  let elapsed = null;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => ({
      flash: !!document.querySelector('.search-hit-flash'),
      failToast: document.body.textContent.includes('未能在会话中定位该消息'),
      archived: !!document.querySelector('.search-result-archived-body'),
    }));
    if (st.flash) { elapsed = Date.now() - t0; break; }
    await sleep(40);
  }
  const landedMid = await page.evaluate(() => {
    const row = document.querySelector('.search-hit-flash');
    return row ? (row.getAttribute('data-mid') || row.closest('[data-mid]')?.getAttribute('data-mid') || '') : '';
  });
  const notices = await page.evaluate(() => [...document.querySelectorAll('.nebflow-toast, .cnx-pill')]
    .map((el) => (el.textContent || '').trim()));
  await page.screenshot({ path: join(SHOT_DIR, `${SHOT_PREFIX}-after.png`) });

  const locateFrames = frames.filter((f) => f.type === 'locateHistoryAnchor');
  const midcarrying = locateFrames.filter((f) => f.mid);
  console.log(`# XS_CHATSEARCH_JS=${CHATSEARCH_JS || '(working tree)'} shot=${join(SHOT_DIR, `${SHOT_PREFIX}-after.png`)}`);
  console.log(`ELAPSED_MS=${elapsed}`);
  console.log(`FRAMES=${JSON.stringify(frames)}`);

  ok('cross-session hit highlights within the 3s budget', elapsed !== null && elapsed < HIGHLIGHT_LIMIT_MS,
    `elapsed=${elapsed}ms limit=${HIGHLIGHT_LIMIT_MS}ms`);
  ok('the locate frame carries the hit mid (identity leg, not the legacy prefix leg)',
    locateFrames.length >= 1 && locateFrames.length === midcarrying.length
      && midcarrying[0].mid === targetMid,
    `frames=${JSON.stringify(locateFrames)}`);
  ok('the located row is the replay-side row of that session', landedMid === targetMid,
    `landedMid=${landedMid}`);
  ok('a replayable cross-session hit shows no failure notice and no archived expansion',
    !notices.some((x) => x.includes('未能在会话中定位该消息'))
      && !(await page.evaluate(() => !!document.querySelector('.search-result-archived-body'))),
    `notices=${JSON.stringify(notices)}`);

  await context.close();
  await browser.close();
  if (failures) {
    console.log(`\n${failures} cross-session check(s) FAILED`);
    process.exit(1);
  }
  console.log('\nAll cross-session acceptance checks passed');
}

run().catch((e) => { console.error(e); process.exit(1); });
