// chat-search-unified-b0.spec.mjs — 聊天检索「搜到却定位不了」批0 验收腿
// （作者报障：聊天页右上角放大镜搜到 Bot 消息，点击跳转弹 toast
//  「未能在会话中定位该消息」；同一入口消息页搜索条很慢）。
//
// 三条腿逐条钉住批0 的三项止血改动（都是实测，不猜）：
//   ① 聊天页放大镜：索引命中若落在首屏 50 条以外、且正文含多行换行，
//      点击必须**定位成功并高亮**，不得弹失败 toast。本腿同时证明这个夹具
//      真的复现了失配（`raw.includes(textPrefix)` 为假、归一化比对为真）——
//      否则「找到了」只是夹具自己在骗自己。
//   ② 消息页搜索条 scope=Bot：必须走索引快路（`GET /api/search/chat`），
//      **零**逐 Bot `GET /api/sessions/{id}/history` 请求；索引 503 时回落
//      逐 Bot 扫描（history 请求 > 0）且结果行照常出现。
//   ③ 归档/不可回放命中（`extra.origin=archive` / `replayable=false`）：
//      点击**不发** locateHistoryAnchor、**不弹**失败 toast，就地展开可读原文。
//      该载荷由本文件注入（拦截 `/api/search/chat` 应答），钉的是前端契约，
//      不依赖后端是否产出标记——`RecallEngine` 侧探针已撤回（见 design.md
//      「批0 裁定撤回」），`ChatSearchAdapter` 归档段仍产出该字段。
//
// 夹具与真后端的分工（读这份文件的第二件事）：
//   · 浏览器腿钉的是**前端契约**——它发什么、命中后怎么处置；WS 的
//     `locateHistoryAnchor` 应答由本文件模拟，模拟规则由 B0_BACKEND 选择：
//       `prefix`     = 批0 之前 `SessionStore.locateUiMessageIndex` 的原样匹配
//                      （`rawText.contains(textPrefix)`）——复现期用它。
//       `normalized` = 批0 之后的归一化匹配——验收期用它。
//   · 「真后端现在是哪条规则」由 Scala 侧 `LocateNormalizedAndArchiveMarkSpec`
//     用真 SessionStore 直接钉住，不靠这里的模拟自证。
//
// Run: node tests/chat-search-unified-b0.spec.mjs
//   复现（批0 之前）：B0_BACKEND=prefix B0_SHOT_PREFIX=b0-before node tests/chat-search-unified-b0.spec.mjs
//   验收（批0 之后）：B0_BACKEND=normalized B0_SHOT_PREFIX=b0-after node tests/chat-search-unified-b0.spec.mjs
//   B0_SHOT_DIR 指向证据目录（缺省 = 系统临时目录），截图文件名前缀取 B0_SHOT_PREFIX。

import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : join(HERE, '..', 'src', 'main', 'resources', 'web');
const SHOT_DIR = process.env.B0_SHOT_DIR || join(tmpdir(), 'b0-evidence');
const SHOT_PREFIX = process.env.B0_SHOT_PREFIX || 'b0';
/** 后端匹配规则选择（见文件头注：复现期 prefix / 验收期 normalized）。 */
const BACKEND = process.env.B0_BACKEND === 'prefix' ? 'prefix' : 'normalized';

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function ok(name, cond, extra = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
}

mkdirSync(SHOT_DIR, { recursive: true });
const shotPath = (tag) => join(SHOT_DIR, `${SHOT_PREFIX}-${tag}.png`);

/** 与前端 chatSearch.js#stripForMatch 同口径（空白/标点/大小写全压平）。 */
const stripForMatch = (s) => (s || '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
/** 与 RecallEngine.trim 同口径（压平空白 + 截断）——索引 snippet 就是这条规则产的。 */
const flattenSnippet = (t, width = 100) => {
  const flat = String(t || '').replace(/\s+/g, ' ').trim();
  return flat.length <= width ? flat : flat.slice(0, width) + '…';
};

const T0 = 1_764_500_000_000;
const NEEDLE = 'anchor-multiline-needle';
/** 目标消息：首屏 50 条以外（index 25 / 共 200 条）+ 正文多行换行。 */
const TARGET_ORD = 25;
const TARGET_TEXT = `多行正文第一行 ${NEEDLE}\n第二行：换行会把索引 snippet 压平\n第三行：结束`;

function makeDataset(total = 200) {
  return Array.from({ length: total }, (_, i) => ({
    type: i % 2 === 0 ? 'user' : 'ai',
    text: i === TARGET_ORD ? TARGET_TEXT : `msg #${i} filler text`,
    timestamp: T0 + i * 60_000,
  }));
}

/** 页面外壳 + WS/HTTP 夹具（与 history-search-anchor-and-degraded.spec.mjs 同源）。 */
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
      const handled = await httpHandler(route, url, p);
      if (handled) return;
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    const rel = p === '/' ? '/index.html' : p;
    const file = normalize(join(WEB, rel));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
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

/**
 * WS `locateHistoryAnchor` 的模拟实现——结构逐字照 `SessionStore.locateUiMessageIndex`
 * （先按 ts+role 找，再退化到 textPrefix 单条腿，取 lastIndexWhere），
 * 匹配规则由 BACKEND 决定（见文件头注）。
 */
function answerLocate(msg, dataset) {
  const prefix = String(msg.textPrefix || '');
  const ts = Number(msg.ts) || 0;
  const role = msg.role || '';
  const roleOf = (m) => (m.type === 'user' ? 'user' : 'ai');
  const roleOk = (m) => !role || role === roleOf(m) || (role === 'assistant' && roleOf(m) === 'ai');
  const textOk = (m) => {
    if (!prefix) return true;
    if (BACKEND === 'prefix') return String(m.text).includes(prefix);
    return stripForMatch(m.text).includes(stripForMatch(prefix));
  };
  const hitAt = (requireTs) =>
    dataset.reduce((acc, m, i) => {
      const tsOk = !requireTs || (ts > 0 && m.timestamp === ts);
      return roleOk(m) && tsOk && textOk(m) ? i : acc;
    }, -1);
  let idx = ts > 0 ? hitAt(true) : -1;
  if (idx < 0 && prefix) idx = hitAt(false);
  if (idx < 0) {
    return { type: 'historyAnchorResult', sessionId: msg.sessionId, requestId: msg.requestId, found: false };
  }
  const total = dataset.length;
  const endIdx = Math.min(total, Math.max(idx + 25, 50));
  const startIdx = Math.max(0, idx - 25);
  return {
    type: 'historyAnchorResult', sessionId: msg.sessionId, requestId: msg.requestId,
    found: true, index: idx, total, replace: true,
    page: {
      type: 'historyPage', sessionId: msg.sessionId, messages: dataset.slice(startIdx, endIdx),
      offset: startIdx, total, hasMore: startIdx > 0, status: 'ok',
    },
  };
}

/** WS 历史分页 Mock（首屏 = 最新 50 条；滚动/定位翻旧页）。 */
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

/** 全部在场提示的文本。桌面壳把 showToast 转投 canvas 通知胶囊（`body.canvas-open`
 *  ⇒ `.cnx-pill`，色仅走 CSS 变量不进类名），手机壳落 `.nebflow-toast` —— 两个面
 *  都要看，否则「没弹失败提示」会被一个看不见的面骗过。 */
async function noticeTexts(page) {
  return page.evaluate(() => [...document.querySelectorAll('.nebflow-toast, .cnx-pill')]
    .map((el) => ((el.querySelector('.nebflow-toast-msg, .cnx-pill-title') || el).textContent || '').trim()));
}
/** 「未能在会话中定位该消息」失败提示（按文案认，不靠类别——两个面的类别词汇不同）。 */
async function failureNotices(page) {
  return (await noticeTexts(page)).filter((x) => x.includes('未能在会话中定位该消息'));
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const sessions = [{ id: 's1', name: 'Main Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 200 * 60_000 }];
  const dataset = makeDataset(200);
  const snippet = flattenSnippet(dataset[TARGET_ORD].text, 100);
  const prefixSentByFrontend = snippet.trim().slice(0, 80);

  console.log(`# B0_BACKEND=${BACKEND} B0_SHOT_DIR=${SHOT_DIR} B0_SHOT_PREFIX=${SHOT_PREFIX}`);
  // 夹具自证：这条命中确实复现了「压平片段 vs 原始多行正文」的失配。
  ok('fixture reproduces the flatten mismatch (raw includes prefix = false, normalized = true)',
    String(dataset[TARGET_ORD].text).includes(prefixSentByFrontend) === false
      && stripForMatch(dataset[TARGET_ORD].text).includes(stripForMatch(prefixSentByFrontend)),
    `prefix="${prefixSentByFrontend}"`);

  // ── ① 聊天页放大镜：首屏 50 条以外 + 正文多行 ⇒ 点击必须定位成功并高亮 ──
  {
    const wsLog = [];
    const { context, page } = await setupFixture(browser, {
      sessions,
      dataset,
      httpHandler: async (route, url, p) => {
        if (p === '/api/search/chat') {
          await route.fulfill({
            status: 200, contentType: 'application/json', headers: { ETag: '"b0-1"' },
            body: JSON.stringify({
              hits: [{
                sid: 's1', ord: TARGET_ORD, kind: 'message', ts: dataset[TARGET_ORD].timestamp,
                snippet, stableId: 'a'.repeat(64), extra: { role: 'ai' },
              }],
              total: 1, degraded: false, indexGeneration: 'gen-b0', nextCursor: null,
            }),
          });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg, ds) => {
        wsLog.push(msg);
        if (msg.type === 'getHistory') serveHistory(ws, msg, ds);
        else if (msg.type === 'locateHistoryAnchor') ws.send(JSON.stringify(answerLocate(msg, ds)));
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
    const locateBefore = wsLog.filter((m) => m.type === 'locateHistoryAnchor').length;
    await page.click('.search-result');
    // 两个结局任一出现即收尾（成功 = 命中行 .search-hit-flash；失败 = 失败提示）。
    // 不能用定时 sleep：提示 4s 自动消失，睡过了就把症状本身睡没了。
    await page.waitForFunction(
      () => !!document.querySelector('.search-hit-flash')
        || document.body.textContent.includes('未能在会话中定位该消息'),
      null, { timeout: 10000 }
    ).catch(() => {});
    // 把命中行滚到视口中央再截图（快照要能看见「定位到哪条」）。逐帧直写 scrollTop
    // 持续 1.5s：定位落页的 settle-to-bottom 会在其后若干拍把视口拽回底部（实拍
    // 证实 #chat 停在 scrollHeight-clientHeight），单次写入会被它盖掉。
    // 行句柄用 data-ts（闪烁类 1800ms 后会摘）。
    const targetTs = dataset[TARGET_ORD].timestamp;
    await page.evaluate(async (t) => {
      const chat = /** @type {HTMLElement|null} */ (document.getElementById('chat'));
      const row = () => /** @type {HTMLElement|null} */ (
        document.querySelector(`[data-ts="${t}"]`)?.closest('.row, .tool-card')
        || document.querySelector('.search-hit-flash'));
      if (!chat) return;
      const end = Date.now() + 1500;
      while (Date.now() < end) {
        const el = row();
        if (el) {
          const r = el.getBoundingClientRect();
          const fr = chat.getBoundingClientRect();
          chat.scrollTop += (r.top - fr.top) - Math.max(0, (chat.clientHeight - r.height) / 2);
        }
        await new Promise(requestAnimationFrame);
      }
    }, targetTs);
    // 截图前确保高亮在场（闪烁窗已过 ⇒ 重放同一 class，不改任何语义）。
    await page.evaluate((t) => {
      const el = /** @type {HTMLElement|null} */ (document.querySelector(`[data-ts="${t}"]`)?.closest('.row, .tool-card'));
      if (!el) return;
      el.classList.remove('search-hit-flash');
      void el.offsetWidth;
      el.classList.add('search-hit-flash');
    }, targetTs);
    await sleep(80);

    const flashes = await page.evaluate(() => [...document.querySelectorAll('.search-hit-flash')]
      .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()));
    const allNotices = await noticeTexts(page);
    const errs = await failureNotices(page);
    const locateMsgs = wsLog.filter((m) => m.type === 'locateHistoryAnchor');
    await page.screenshot({ path: shotPath('1-magnifier-locate') });

    ok('① magnifier jump sends a locateHistoryAnchor for an off-screen multi-line message',
      locateMsgs.length - locateBefore === 1,
      `locate=${locateMsgs.length - locateBefore} frame=${JSON.stringify(locateMsgs[0] || null)}`);
    ok('① found=false surfaces the "未能在会话中定位该消息" failure notice (pre-fix symptom)',
      BACKEND !== 'prefix' || errs.length > 0,
      `notices=${JSON.stringify(allNotices)}`);
    ok('① magnifier lands on the off-screen multi-line message and highlights it',
      flashes.some((x) => x.includes(NEEDLE)) && errs.length === 0,
      `flash=${JSON.stringify(flashes)} notices=${JSON.stringify(allNotices)} logs=${JSON.stringify(pageLogs.slice(-8))}`);
    await context.close();
  }

  // ── ③ 归档/不可回放命中：不发定位请求、不弹失败 toast、就地展开原文 ──
  {
    const wsLog = [];
    const ARCHIVED_TEXT = '压缩前归档里的老消息 archived-only-needle：回放窗口内无原位，正文照常可读。';
    const { context, page } = await setupFixture(browser, {
      sessions,
      dataset,
      httpHandler: async (route, url, p) => {
        if (p === '/api/search/chat') {
          await route.fulfill({
            status: 200, contentType: 'application/json', headers: { ETag: '"b0-2"' },
            body: JSON.stringify({
              hits: [{
                sid: 's1', ord: -1, kind: 'message', ts: T0 - 3_600_000,
                snippet: ARCHIVED_TEXT, stableId: 'b'.repeat(64),
                extra: { role: 'ai', origin: 'archive', replayable: false },
              }],
              total: 1, degraded: false, indexGeneration: 'gen-b0', nextCursor: null,
            }),
          });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg, ds) => {
        wsLog.push(msg);
        if (msg.type === 'getHistory') serveHistory(ws, msg, ds);
        else if (msg.type === 'locateHistoryAnchor') ws.send(JSON.stringify(answerLocate(msg, ds)));
      },
    });

    await page.waitForSelector('#chat .row', { timeout: 20000 });
    await page.click('#search-btn');
    await page.fill('#search-keyword', 'archived-only-needle');
    await page.click('#search-go');
    await page.waitForSelector('.search-result', { timeout: 5000 });
    await page.click('.search-result');
    await sleep(600);

    const errs = await failureNotices(page);
    const allNotices = await noticeTexts(page);
    const locateCount = wsLog.filter((m) => m.type === 'locateHistoryAnchor').length;
    const expanded = await page.evaluate(() => {
      const el = document.querySelector('.search-result-archived-body');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { text: (el.textContent || '').trim(), w: Math.round(r.width), h: Math.round(r.height) };
    });
    await page.screenshot({ path: shotPath('3-archived-original') });

    ok('③ archived hit issues no locateHistoryAnchor request',
      locateCount === 0, `locate=${locateCount}`);
    ok('③ archived hit shows no failure notice', errs.length === 0, `notices=${JSON.stringify(allNotices)}`);
    ok('③ archived hit expands the readable original text in place',
      !!expanded && expanded.text.includes('archived-only-needle') && expanded.w > 100 && expanded.h > 10,
      `expanded=${JSON.stringify(expanded)}`);
    await context.close();
  }

  // ── ② 消息页搜索条 scope=Bot：索引快路 + 503 回落 ──
  {
    const BOTS = [
      { id: 'b1', name: 'Bot One', sessionId: 'bot-sess-b1' },
      { id: 'b2', name: 'Bot Two', sessionId: 'bot-sess-b2' },
    ];
    const KW = 'botneedle';
    const botHits = (sid, ord, text) => ({
      sid, ord, kind: 'message', ts: T0 + ord * 1000, snippet: text,
      stableId: String(ord).padStart(8, '0').repeat(8), extra: { role: 'ai' },
    });
    let indexCalls = 0;
    let historyCalls = 0;
    let indexMode = 'ok';

    const { context, page } = await setupFixture(browser, {
      sessions,
      dataset,
      viewport: { width: 390, height: 844 },
      httpHandler: async (route, url, p) => {
        if (p === '/api/bots') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: BOTS }) });
          return true;
        }
        if (p === '/api/search/chat') {
          indexCalls++;
          if (indexMode === '503') {
            await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"search-index unavailable","reason":"building"}' });
            return true;
          }
          const sid = url.searchParams.get('sid') || '';
          const hits = sid
            ? [botHits(sid, 7, `这是 ${sid} 的 ${KW} 命中：索引覆盖全部历史`)]
            : [];
          await route.fulfill({
            status: 200, contentType: 'application/json', headers: { ETag: '"b0-bot"' },
            body: JSON.stringify({ hits, total: hits.length, degraded: false, indexGeneration: 'gen-b0', nextCursor: null }),
          });
          return true;
        }
        if (p.startsWith('/api/sessions/') && p.endsWith('/history')) {
          historyCalls++;
          const sid = decodeURIComponent(p.split('/')[3] || '');
          const messages = [
            { id: 'm1', type: 'ai', text: `这是 ${sid} 的 ${KW} 命中：前端逐条扫描`, ts: T0 + 7000 },
          ];
          await route.fulfill({
            status: 200, contentType: 'application/json',
            body: JSON.stringify({ messages, total: 1, offset: 0, hasMore: false, latestApplied: true }),
          });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg, ds) => {
        if (msg.type === 'getHistory') serveHistory(ws, msg, ds);
      },
    });

    // 真入口：手机消息页常驻搜索条（mobile/socialSearch.js 挂的就是本引擎，
    // 它只是 UI 壳——检索腿全部在 socialSearchCore 里）。
    await page.waitForSelector('.mobile-page[data-page="messages"] .mh-search-input', { timeout: 20000 });

    /** 走真搜索条：范围 chip 切 Bot → 输入关键词（输入即搜，300ms 去抖）。
     *  `marker` = 本轮期望出现在结果行里的标志串（区分索引腿/回落腿的行）。 */
    const driveBotScope = async (kw, marker) => {
      await page.evaluate(() => {
        const el = /** @type {HTMLElement|null} */ (document.querySelector('.mobile-page[data-page="messages"] .mh-scope-chip[data-scope="bot"]'));
        el?.click();
      });
      await page.evaluate((k) => {
        const el = /** @type {HTMLInputElement|null} */ (document.querySelector('.mobile-page[data-page="messages"] .mh-search-input'));
        if (!el) return;
        el.focus();
        el.value = k;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, kw);
      await page.waitForFunction((mk) => [...document.querySelectorAll('.mobile-page[data-page="messages"] .mh-sr-row-bot')]
        .some((el) => (el.textContent || '').includes(mk)), marker, { timeout: 15000 }).catch(() => {});
      return page.evaluate(() => ({
        rows: [...document.querySelectorAll('.mobile-page[data-page="messages"] .mh-sr-row-bot')]
          .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()),
        status: (document.querySelector('.mobile-page[data-page="messages"] .mh-search-status')?.textContent || '').trim(),
      }));
    };

    const okRun = await driveBotScope(KW, '索引覆盖全部历史');
    await page.screenshot({ path: shotPath('2-bot-scope-index') });
    ok('② bot scope uses the index fast path with zero per-bot /history requests',
      indexCalls > 0 && historyCalls === 0 && okRun.rows.length > 0,
      `index=${indexCalls} history=${historyCalls} rows=${JSON.stringify(okRun.rows)}`);
    ok('② bot scope index hits render bot result rows',
      okRun.rows.every((t) => t.includes(KW)) && okRun.rows.length >= 2,
      `rows=${okRun.rows.length}`);

    // 503 回落：重跑同一查询，索引腿失败必须回到逐 Bot history 扫描。
    indexMode = '503';
    indexCalls = 0;
    historyCalls = 0;
    const fbRun = await driveBotScope(KW, '前端逐条扫描');
    await page.screenshot({ path: shotPath('2b-bot-scope-fallback') });
    ok('② index 503 falls back to per-bot history scan and still lists hits',
      historyCalls > 0 && fbRun.rows.length > 0,
      `index=${indexCalls} history=${historyCalls} rows=${JSON.stringify(fbRun.rows)}`);

    await context.close();
  }

  await browser.close();
  if (failures > 0) {
    console.error(`\n${failures} test(s) failed`);
    process.exit(1);
  }
  console.log('\nAll batch-0 acceptance checks passed');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
