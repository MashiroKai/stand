// chat-search-unified-b1.spec.mjs — 聊天检索统一批1 验收腿（作者令 2026-12-12）
//
// 钉住批1 的**失败面收敛**与**身份容差**这两条真实契约（都是实测，不猜）：
//   ① 定位腿的身份容差：索引命中行的 `mid` 与回放面真实行的 `mid` 时间戳差
//      1–5ms（LLM 侧落戳与 UI 侧落戳不同源，批1 作者报障的实况）⇒ 点击必须**定位
//      成功并高亮**，不得弹「未能在会话中定位该消息」。本腿同时自证夹具真复现了
//      「逐字节 mid 不等」（否则「找到了」只是夹具在骗自己），并要求服务端回传的
//      canonical mid 与入参 mid **不同**——即容差腿确实被走到。
//   ② 幽灵命中（正文在索引后被改写 ⇒ 指纹不等、回放面也无同戳行）：点击**不发**
//      失败 toast，就地摊开 `extra.full` 完整原文；面板留在场上（不在判定前关闭）。
//
// 运行：node tests/chat-search-unified-b1.spec.mjs
// 证据目录：B1_SHOT_DIR（缺省 = 系统临时目录），文件名前缀 B1_SHOT_PREFIX。
//
// 与批0 验收件（chat-search-unified-b0.spec.mjs）的分工：那份钉批0 的三条止血腿；
// 本份只钉批1 新增的两条（身份容差 / 幽灵命中的失败面），夹具外壳同源。

import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { messageMid, midOfMessage, parseMid, messageFingerprint } from '../src/main/resources/web/js/messageIdentity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : normalize(join(HERE, '..', 'src', 'main', 'resources', 'web'));
const SHOT_DIR = process.env.B1_SHOT_DIR || join(tmpdir(), 'b1-evidence');
const SHOT_PREFIX = process.env.B1_SHOT_PREFIX || 'b1';

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures++;
}

const T0 = 1_764_500_000_000;
const NEEDLE = 'skew-identity-needle';
const TARGET_ORD = 25;                 // 首屏 50 条之外（index 150..199）⇒ 必须靠定位腿
const TARGET_TEXT = `多行正文第一行 ${NEEDLE}\n第二行：LLM 侧与 UI 侧落戳不同源\n第三行：差 3ms`;

function makeDataset(total = 200) {
  return Array.from({ length: total }, (_, i) => ({
    type: i % 2 === 0 ? 'user' : 'ai',
    text: i === TARGET_ORD ? TARGET_TEXT : `msg #${i} filler text`,
    timestamp: T0 + i * 60_000,
  }));
}

async function setupFixture(browser, { sessions, dataset, httpHandler, wsHandler, viewport }) {
  const context = await browser.newContext({ viewport: viewport || { width: 1280, height: 800 } });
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
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ sessions, activeId: sessions[0].id }),
        });
      }
      if (await httpHandler(route, url, p)) return;
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    const rel = p === '/' ? '/index.html' : p;
    const file = normalize(join(WEB, rel));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({
        status: 200,
        contentType: MIME[extname(file)] || 'application/octet-stream',
        body: readFileSync(file),
      });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const cfg = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const ss = () => ws.send(JSON.stringify({ type: 'sessionList', sessions, folders: [], activeId: sessions[0].id }));
    cfg(); ss();
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (msg.type === 'getConfig') { cfg(); return; }
      if (msg.type === 'getSessions' || msg.type === 'listSessions') { ss(); return; }
      wsHandler(ws, msg, dataset);
    });
  });
  await page.goto('http://stand-fixture.test/');
  return { context, page };
}

/** 定位腿的 mock —— 结构逐字照批1 的 `SessionStore.locateUiMessageIndexByMid`：
 *  ① 逐字节 mid 命中；② 角色 + 正文指纹相同且 |Δts| ≤ 2000ms（容差面，回传回放面
 *  自己的 canonical mid）；③ 都不中 ⇒ found=false。**不**做 textPrefix 兜底——
 *  本件要的是「容差腿 / 幽灵判定」这两条，兜底腿由批0 件钉。 */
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
  let usedTolerance = false;
  if (idx < 0 && want) {
    let best = -1;
    let bestDelta = Infinity;
    dataset.forEach((m, i) => {
      const rm = rowMid(m);
      const cand = parseMid(rm);
      if (!cand || cand.role !== want.role || cand.fingerprint !== want.fingerprint) return;
      const delta = Math.abs(cand.ts - want.ts);
      if (delta <= 2000 && delta < bestDelta) { best = i; bestDelta = delta; }
    });
    if (best >= 0) { idx = best; canonical = rowMid(dataset[best]); usedTolerance = true; }
  }
  const base = { type: 'historyAnchorResult', sessionId: msg.sessionId, requestId: msg.requestId };
  if (idx < 0) return { ...base, found: false, tolerance: false };
  const total = dataset.length;
  const endIdx = Math.min(total, Math.max(idx + 25, 50));
  const startIdx = Math.max(0, idx - 25);
  return {
    ...base, found: true, index: idx, total, replace: true, mid: canonical, tolerance: usedTolerance,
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

async function noticeTexts(page) {
  return page.evaluate(() => [...document.querySelectorAll('.nebflow-toast, .cnx-pill')]
    .map((el) => ((el.querySelector('.nebflow-toast-msg, .cnx-pill-title') || el).textContent || '').trim()));
}
async function failureNotices(page) {
  return (await noticeTexts(page)).filter((x) => x.includes('未能在会话中定位该消息'));
}

async function run() {
  mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const sessions = [{ id: 's1', name: 'Main Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 200 * 60_000 }];
  const dataset = makeDataset(200);
  const rowTs = dataset[TARGET_ORD].timestamp;
  const rowMidValue = midOfMessage(dataset[TARGET_ORD]);
  const skewMid = messageMid({ ts: rowTs - 3, role: 'assistant', text: TARGET_TEXT });

  console.log(`# B1_SHOT_DIR=${SHOT_DIR} B1_SHOT_PREFIX=${SHOT_PREFIX}`);
  ok('fixture reproduces the 3ms identity skew (byte-equal mid = false, fingerprint = true)',
    skewMid !== rowMidValue
      && parseMid(skewMid).fingerprint === messageFingerprint(TARGET_TEXT)
      && parseMid(rowMidValue).fingerprint === parseMid(skewMid).fingerprint,
    `hit=${skewMid} row=${rowMidValue}`);

  // ── ① 3ms 落戳差的命中：必须容差定位并高亮 ──
  {
    const wsLog = [];
    /** 服务端→页面的定位应答（wsLog 只记页面→服务端，应答必须另存才有证据）。 */
    const answers = [];
    const { context, page } = await setupFixture(browser, {
      sessions,
      dataset,
      httpHandler: async (route, url, p) => {
        if (p === '/api/search/chat') {
          await route.fulfill({
            status: 200, contentType: 'application/json', headers: { ETag: '"b1-1"' },
            body: JSON.stringify({
              hits: [{
                sid: 's1', ord: TARGET_ORD, kind: 'message', ts: rowTs - 3,
                snippet: TARGET_TEXT.replace(/\n/g, ' '), stableId: 'a'.repeat(64),
                extra: { role: 'ai', mid: skewMid, full: TARGET_TEXT },
              }],
              total: 1, degraded: false, indexGeneration: 'gen-b1', nextCursor: null,
            }),
          });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg, ds) => {
        wsLog.push(msg);
        if (msg.type === 'getHistory') serveHistory(ws, msg, ds);
        else if (msg.type === 'locateHistoryAnchor') {
          const answer = answerLocateMid(msg, ds);
          answers.push(answer);
          ws.send(JSON.stringify(answer));
        }
      },
    });

    await page.waitForSelector('#chat .row', { timeout: 20000 });
    const pageLogs = [];
    page.on('console', (m) => pageLogs.push(`${m.type()}: ${m.text()}`));
    page.on('pageerror', (e) => pageLogs.push(`pageerror: ${e.message}`));
    await page.click('#search-btn');
    await page.fill('#search-keyword', NEEDLE);
    await page.click('#search-go');
    await page.waitForSelector('.search-result', { timeout: 5000 });
    await page.click('.search-result');
    await page.waitForFunction(
      () => !!document.querySelector('.search-hit-flash')
        || document.body.textContent.includes('未能在会话中定位该消息')
        || !!document.querySelector('.search-result-archived-body'),
      null, { timeout: 15000 }
    ).catch(() => {});

    const flashes = await page.evaluate(() => [...document.querySelectorAll('.search-hit-flash')]
      .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()));
    const landedMid = await page.evaluate(() => {
      const row = document.querySelector('.search-hit-flash');
      return row ? (row.getAttribute('data-mid') || row.closest('[data-mid]')?.getAttribute('data-mid') || '') : '';
    });
    const allNotices = await noticeTexts(page);
    const errs = await failureNotices(page);
    const locateMsgs = wsLog.filter((m) => m.type === 'locateHistoryAnchor');
    const answered = answers;
    await page.screenshot({ path: join(SHOT_DIR, `${SHOT_PREFIX}-1-skew-locate.png`) });

    ok('① the hit row sends the skewed mid through locateHistoryAnchor',
      locateMsgs.length === 1 && locateMsgs[0].mid === skewMid,
      `frames=${JSON.stringify(locateMsgs)}`);
    ok('① the backend had to take the tolerance leg (hit mid ≠ replay canonical mid)',
      answered.length === 1 && answered[0].found === true && answered[0].tolerance === true
        && answered[0].mid === rowMidValue && answered[0].mid !== skewMid,
      `answer=${JSON.stringify(answered[0] ? { found: answered[0].found, tolerance: answered[0].tolerance, mid: answered[0].mid, index: answered[0].index } : null)}`);
    ok('① the 3ms-skewed hit is located and highlighted, with no failure notice',
      flashes.some((x) => x.includes(NEEDLE)) && errs.length === 0 && landedMid === rowMidValue,
      `flash=${JSON.stringify(flashes)} landedMid=${landedMid} notices=${JSON.stringify(allNotices)} logs=${JSON.stringify(pageLogs.slice(-6))}`);
    await context.close();
  }

  // ── ② 幽灵命中（正文改写 ⇒ 指纹不等）：不弹失败 toast，就地摊开完整原文 ──
  {
    const wsLog = [];
    // `full` 必须**长于**命中行携带的 snippet，否则「摊开的是完整原文」这条判据
    // 会被「摊开的其实就是压平片段」蒙过去（两串等长等值 ⇒ 断言恒真）。
    const FULL_TAIL = '尾部标记-FULL-ONLY：这一段只存在于完整原文里，压平片段里没有。';
    const ORIGINAL = `索引时的原始正文 ghost-needle 第一段。\n第二行：这段在索引后被人改写。\n${'补充说明。'.repeat(20)}${FULL_TAIL}`;
    const SNIPPET = ORIGINAL.replace(/\n/g, ' ').slice(0, 60);
    const REWRITTEN = `改写后的正文：这段与索引里那一份不同（ghost-needle 改写版）。${'补充说明。'.repeat(20)}`;
    const ghostMid = messageMid({ ts: rowTs, role: 'assistant', text: ORIGINAL });
    const answers = [];
    const ghostDataset = makeDataset(200).map((m, i) => (i === TARGET_ORD ? { ...m, text: REWRITTEN } : m));
    const { context, page } = await setupFixture(browser, {
      sessions,
      dataset: ghostDataset,
      httpHandler: async (route, url, p) => {
        if (p === '/api/search/chat') {
          await route.fulfill({
            status: 200, contentType: 'application/json', headers: { ETag: '"b1-2"' },
            body: JSON.stringify({
              hits: [{
                sid: 's1', ord: TARGET_ORD, kind: 'message', ts: rowTs,
                snippet: SNIPPET, stableId: 'c'.repeat(64),
                extra: { role: 'ai', mid: ghostMid, full: ORIGINAL, fullCapped: false },
              }],
              total: 1, degraded: false, indexGeneration: 'gen-b1', nextCursor: null,
            }),
          });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg, ds) => {
        wsLog.push(msg);
        if (msg.type === 'getHistory') serveHistory(ws, msg, ds);
        else if (msg.type === 'locateHistoryAnchor') {
          const answer = answerLocateMid(msg, ds);
          answers.push(answer);
          ws.send(JSON.stringify(answer));
        }
      },
    });

    await page.waitForSelector('#chat .row', { timeout: 20000 });
    await page.click('#search-btn');
    await page.fill('#search-keyword', 'ghost-needle');
    await page.click('#search-go');
    await page.waitForSelector('.search-result', { timeout: 5000 });
    await page.click('.search-result');
    await page.waitForFunction(
      () => !!document.querySelector('.search-result-archived-body')
        || document.body.textContent.includes('未能在会话中定位该消息'),
      null, { timeout: 15000 }
    ).catch(() => {});
    await sleep(150);

    const expanded = await page.evaluate(() => {
      const el = document.querySelector('.search-result-archived-body');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { text: (el.textContent || '').trim(), w: Math.round(r.width), h: Math.round(r.height) };
    });
    const panelOpen = await page.evaluate(() => !!document.querySelector('#search-overlay.on, #search-modal.on')
      || (document.getElementById('search-overlay')?.classList.contains('on') ?? false));
    const allNotices = await noticeTexts(page);
    const errs = await failureNotices(page);
    const locateMsgs = wsLog.filter((m) => m.type === 'locateHistoryAnchor');
    const answered = answers;
    await page.screenshot({ path: join(SHOT_DIR, `${SHOT_PREFIX}-2-ghost-inline.png`) });

    ok('② the ghost hit is judged unreplayable by the locate leg (found=false)',
      locateMsgs.length === 1 && answered.length === 1 && answered[0].found === false,
      `locate=${JSON.stringify(locateMsgs.map((m) => ({ mid: m.mid, ts: m.ts, role: m.role })))} `
        + `answer=${JSON.stringify(answered[0] ? { found: answered[0].found, tolerance: answered[0].tolerance } : null)}`);
    ok('② the ghost hit shows no "未能在会话中定位该消息" failure notice',
      errs.length === 0, `notices=${JSON.stringify(allNotices)}`);
    ok('② the ghost hit expands the FULL original (not the flattened snippet) in place, panel open',
      !!expanded && expanded.text.includes('ghost-needle') && expanded.text.includes(FULL_TAIL)
        && expanded.text.length > SNIPPET.length + 50
        && expanded.w > 100 && expanded.h > 10 && panelOpen,
      `expanded=${JSON.stringify(expanded)} snippetLen=${SNIPPET.length} panelOpen=${panelOpen}`);
    await context.close();
  }

  await browser.close();
  if (failures) {
    console.log(`\n${failures} batch-1 acceptance check(s) FAILED`);
    process.exit(1);
  }
  console.log('\nAll batch-1 acceptance checks passed');
}

run().catch((e) => { console.error(e); process.exit(1); });
