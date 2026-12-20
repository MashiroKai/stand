// chat-search-unified-b2.spec.mjs — 聊天检索统一批2「统一检索面」验收腿
// （2026-12-13，scope #4630）。
//
// 本文件钉的是**收敛**这件事本身，不是某个入口的观感：
//   ① 手机消息页搜索条（scope=Bot）发出的索引请求 = `web/js/searchQuery.js` 唯一
//      构造点的输出（逐键比对 q/kinds/sid/limit），且 Bot 档**零**社交检索端点请求；
//   ② 桌面消息面板搜索框对同一个 Bot 会话语义发出**逐字节相同**的查询串 ——
//      「两端同一实现、同一构造」的可执行形态（此前两处各写一套）；
//   ③ 应答体形状判据共用：`indexGeneration` 缺席的 200 应答**不得**被当成
//      「索引腿成功且 0 命中」，必须回落逐 Bot `/history` 扫描（批2 之前这条
//      在消息页只在 hits 缺失时回落）；
//   ④ 实时行（`chat.js` 的 live 用户行 / 助手行）同样承载 `data-mid` 身份面 ——
//      批0/批1 只覆盖了历史回放腿，实时行是最后一类「有身份却没有身份面」的行。
//
// 红证（反证纪律）：`WEB_ROOT=<base 树的 web 目录>` 跑同一份用例 ⇒ ①③④ 红
// （base 上 `searchQuery.js` 不存在 ⇒ 无法构造；消息页只认 hits；实时行无 data-mid）。
// 见交付报告的 evidence 目录。
//
// 运行：node tests/chat-search-unified-b2.spec.mjs

import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import {
  CHAT_SEARCH_PATH,
  buildChatSearchUrl,
} from '../src/main/resources/web/js/searchQuery.js';
import { messageFingerprint, parseMid } from '../src/main/resources/web/js/messageIdentity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : normalize(join(HERE, '..', 'src', 'main', 'resources', 'web'));
const SHOT_DIR = process.env.B2_SHOT_DIR || join(tmpdir(), 'b2-evidence');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures++;
}

const T0 = 1_764_600_000_000;
const NEEDLE = 'b2-live-needle';
const BOT_SID = 'bot-sess-b2';

const sessions = [{ id: 's1', name: '主会话', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 60_000 }];
/** 历史窗：8 条承载行（user/ai）+ 1 条非承载的 system 行（负控：它不得被打标）。 */
const dataset = [
  ...Array.from({ length: 8 }, (_, i) => ({
    type: i % 2 === 0 ? 'user' : 'ai',
    text: `msg #${i} filler text`,
    timestamp: T0 + i * 60_000,
  })),
  { type: 'system', content: '系统提示行：不承载消息身份', timestamp: T0 + 9 * 60_000 },
];
const CARRIER_ROWS = dataset.filter((m) => m.type === 'user' || m.type === 'ai').length;

/** 页面外壳 + WS/HTTP 夹具（与 chat-search-unified-b0.spec.mjs 同源）。 */
async function setupFixture(browser, { httpHandler, wsHandler, viewport }) {
  const context = await browser.newContext({ viewport: viewport || { width: 1280, height: 800 } });
  const page = await context.newPage();
  const state = { sock: null, indexUrls: [], socialSearchCalls: 0, historyCalls: 0 };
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
      if (p === '/api/bots') {
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ bots: [{ id: 'b1', name: 'Bot One', sessionId: BOT_SID }] }),
        });
      }
      if (p === CHAT_SEARCH_PATH) state.indexUrls.push(url);
      if (p === '/api/conversations/search') state.socialSearchCalls++;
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
    state.sock = ws;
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
      wsHandler(ws, msg, state);
    });
  });
  await page.goto('http://stand-fixture.test/');
  return { context, page, state };
}

/** Bot 索引应答（形状与 ChatSearchRoutes 的生产应答逐键一致）。 */
function botIndexBody(sid, { withGeneration = true } = {}) {
  const hits = [{
    sid, ord: 7, kind: 'message', ts: T0 + 7000,
    snippet: `这是 ${sid} 的 b2needle 命中`,
    stableId: 'a'.repeat(64), occurrenceCount: 1, extra: { role: 'ai' },
  }];
  const body = { hits, total: hits.length, degraded: false, nextCursor: null };
  if (withGeneration) body.indexGeneration = 'gen-b2';
  return JSON.stringify(body);
}

async function run() {
  mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch();

  // ── ① 手机消息页：scope=Bot 走唯一构造点，且零社交检索请求 ──
  {
    const { context, page, state } = await setupFixture(browser, {
      viewport: { width: 390, height: 844 },
      httpHandler: async (route, url, p) => {
        if (p === CHAT_SEARCH_PATH) {
          await route.fulfill({
            status: 200, contentType: 'application/json',
            body: botIndexBody(url.searchParams.get('sid') || ''),
          });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg) => {
        if (msg.type === 'getHistory') {
          ws.send(JSON.stringify({
            type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId,
            messages: [], offset: 0, total: 0, hasMore: false, status: 'ok',
          }));
        }
      },
    });

    await page.waitForSelector('.mobile-page[data-page="messages"] .mh-search-input', { timeout: 20000 });
    await page.evaluate(() => {
      /** @type {HTMLElement|null} */
      const chip = document.querySelector('.mobile-page[data-page="messages"] .mh-scope-chip[data-scope="bot"]');
      chip?.click();
    });
    await page.evaluate(() => {
      const el = /** @type {HTMLInputElement|null} */ (document.querySelector('.mobile-page[data-page="messages"] .mh-search-input'));
      if (!el) return;
      el.focus();
      el.value = 'b2needle';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(
      () => [...document.querySelectorAll('.mh-sr-row-bot')].some((el) => (el.textContent || '').includes('b2needle')),
      undefined,
      { timeout: 15000 },
    ).catch(() => {});

    const rows = await page.evaluate(() => [...document.querySelectorAll('.mh-sr-row-bot')]
      .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()));

    // 期望串 = 唯一构造点对同一语义的输出（Bot 索引腿上界 200，与服务端 clamp 同档）。
    const expected = new URL(`http://x${buildChatSearchUrl({ q: 'b2needle', kinds: ['message'], sid: BOT_SID, limit: 200 })}`);
    const got = state.indexUrls.find((u) => u.searchParams.get('sid') === BOT_SID);
    ok('① mobile bot scope issues one index request built by the shared query builder',
      !!got
      && got.pathname === expected.pathname
      && got.searchParams.get('q') === expected.searchParams.get('q')
      && got.searchParams.get('kinds') === expected.searchParams.get('kinds')
      && got.searchParams.get('sid') === expected.searchParams.get('sid')
      && got.searchParams.get('limit') === expected.searchParams.get('limit'),
      `got=${got ? got.search : '(none)'} expected=${expected.search}`);
    ok('① mobile bot scope renders result rows from the shared hit shape',
      rows.length === 1 && rows[0].includes('b2needle'), `rows=${JSON.stringify(rows)}`);
    ok('① mobile bot scope issues zero social-search requests',
      state.socialSearchCalls === 0, `socialSearchCalls=${state.socialSearchCalls}`);

    await page.screenshot({ path: join(SHOT_DIR, 'b2-01-mobile-bot-scope.png') }).catch(() => {});
    await context.close();
  }

  // ── ② 桌面消息面板：同一语义 ⇒ 逐字节相同的查询串 ──
  {
    const { context, page, state } = await setupFixture(browser, {
      viewport: { width: 1440, height: 900 },
      httpHandler: async (route, url, p) => {
        if (p === CHAT_SEARCH_PATH) {
          await route.fulfill({
            status: 200, contentType: 'application/json',
            body: botIndexBody(url.searchParams.get('sid') || ''),
          });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg) => {
        if (msg.type === 'getHistory') {
          ws.send(JSON.stringify({
            type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId,
            messages: [], offset: 0, total: 0, hasMore: false, status: 'ok',
          }));
        }
      },
    });

    // 桌面消息面板：面板本身在桌面壳里是**收起的**（active 由侧栏入口切换），
    // 但搜索框与引擎在 init 时就已挂上——本腿只要求「同一个字段部件 + 同一引擎」
    // 在场并可驱动，不依赖面板的可见态。
    await page.waitForSelector('#panel-messages', { state: 'attached', timeout: 20000 });
    await page.waitForSelector('#fm-msg-search-input', { state: 'attached', timeout: 20000 }).catch(() => {});
    // 面板在桌面壳里默认收起；搜索框装了自动填充守卫（`searchFieldGuard`），
    // **未获焦时的改值一律回滚**（「静默自动填充」的唯一可观测信号就是它）。
    // 所以先把面板切成 active 让输入件可聚焦，再走真输入——否则驱动出来的值
    // 会在下一个 tick 被守卫还原成空串（实测：value="" 且零请求）。
    await page.evaluate(() => {
      document.querySelector('#panel-messages')?.classList.add('active');
    });
    const hasPanelSearch = await page.evaluate(() => !!document.querySelector('#fm-msg-search-input'));
    ok('② desktop message panel mounts the same search field (single field builder)', hasPanelSearch);

    if (hasPanelSearch) {
      // 先架好等待再驱动输入：避免「请求先到、等待后挂」的丢失窗口。
      const waitReq = page.waitForRequest(
        (r) => r.url().includes(CHAT_SEARCH_PATH) && r.url().includes(BOT_SID),
        { timeout: 15000 },
      ).catch(() => null);
      // 用真输入（`locator.fill`，force 只跳过可见性检查——面板本身是收起的）：
      // 面板搜索框装了自动填充守卫（`searchFieldGuard`），手工 `.value` + `input`
      // 事件那条路在这个面上被守卫按「非用户驱动改值」处理。
      await page.locator('#fm-msg-search-input').fill('b2needle', { force: true });
      const req = await waitReq;
      if (!req && process.env.B2_DEBUG) {
        const diag = await page.evaluate(() => {
          const input = /** @type {HTMLInputElement|null} */ (document.querySelector('#fm-msg-search-input'));
          const panel = document.querySelector('#panel-messages');
          return {
            value: input ? input.value : '(no input)',
            status: (panel?.querySelector('.mh-search-status')?.textContent || '').trim(),
            rows: panel?.querySelectorAll('.mh-sr-row').length ?? -1,
            chips: panel?.querySelectorAll('.mh-scope-chip').length ?? -1,
            shellText: (panel?.querySelector('.fm-msg-search')?.textContent || '').slice(0, 120),
          };
        });
        console.log('DEBUG ②', JSON.stringify(diag), 'indexUrls=', state.indexUrls.map((u) => u.search).join(' | '));
      }
      const got = req ? new URL(req.url()) : state.indexUrls.find((u) => u.searchParams.get('sid') === BOT_SID);
      const expected = new URL(`http://x${buildChatSearchUrl({ q: 'b2needle', kinds: ['message'], sid: BOT_SID, limit: 200 })}`);
      ok('② desktop panel builds a byte-identical index query for the same bot scope',
        !!got && got.search === expected.search,
        `got=${got ? got.search : '(none)'} expected=${expected.search}`);
    }
    await page.screenshot({ path: join(SHOT_DIR, 'b2-02-desktop-panel.png') }).catch(() => {});
    await context.close();
  }

  // ── ③ 形状判据共用：indexGeneration 缺席的 200 ⇒ 回落逐 Bot 扫描 ──
  {
    const { context, page, state } = await setupFixture(browser, {
      viewport: { width: 390, height: 844 },
      httpHandler: async (route, url, p) => {
        if (p === CHAT_SEARCH_PATH) {
          // 合法 hits/total，但缺 indexGeneration —— 批2 之前消息页只认 hits，
          // 于是这条会被当成「索引腿成功且 0 条真命中」而**不**回落。
          await route.fulfill({
            status: 200, contentType: 'application/json',
            body: botIndexBody(url.searchParams.get('sid') || '', { withGeneration: false }),
          });
          return true;
        }
        if (p.startsWith('/api/sessions/') && p.endsWith('/history')) {
          const sid = decodeURIComponent(p.split('/')[3] || '');
          state.historyCalls++;
          await route.fulfill({
            status: 200, contentType: 'application/json',
            body: JSON.stringify({
              messages: [{ id: 'm1', type: 'ai', text: `这是 ${sid} 的 b2needle 命中：扫描腿`, ts: T0 + 9000 }],
              total: 1, offset: 0, hasMore: false, latestApplied: true,
            }),
          });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg) => {
        if (msg.type === 'getHistory') {
          ws.send(JSON.stringify({
            type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId,
            messages: [], offset: 0, total: 0, hasMore: false, status: 'ok',
          }));
        }
      },
    });

    await page.waitForSelector('.mobile-page[data-page="messages"] .mh-search-input', { timeout: 20000 });
    await page.evaluate(() => {
      /** @type {HTMLElement|null} */
      const chip = document.querySelector('.mobile-page[data-page="messages"] .mh-scope-chip[data-scope="bot"]');
      chip?.click();
    });
    await page.evaluate(() => {
      const el = /** @type {HTMLInputElement|null} */ (document.querySelector('.mobile-page[data-page="messages"] .mh-search-input'));
      if (!el) return;
      el.focus();
      el.value = 'b2needle';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(
      () => [...document.querySelectorAll('.mh-sr-row-bot')].some((el) => (el.textContent || '').includes('扫描腿')),
      undefined,
      { timeout: 15000 },
    ).catch(() => {});
    const rows = await page.evaluate(() => [...document.querySelectorAll('.mh-sr-row-bot')]
      .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()));
    ok('③ a 200 without indexGeneration is not a valid index answer ⇒ bot scan fallback still lists hits',
      state.historyCalls > 0 && rows.some((r) => r.includes('扫描腿')),
      `historyCalls=${state.historyCalls} rows=${JSON.stringify(rows)}`);
    await context.close();
  }

  // ── ④ 实时行身份面：live 用户行/助手行带 data-mid，非承载行不带 ──
  {
    const { context, page, state } = await setupFixture(browser, {
      viewport: { width: 1280, height: 800 },
      httpHandler: async () => false,
      wsHandler: (ws, msg) => {
        if (msg.type === 'getHistory') {
          ws.send(JSON.stringify({
            type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId,
            messages: dataset, offset: 0, total: dataset.length, hasMore: false, status: 'ok',
          }));
        }
      },
    });
    await page.waitForSelector('#input', { timeout: 20000 });
    await page.waitForFunction(() => document.querySelectorAll('#chat .row').length > 0, undefined, { timeout: 20000 }).catch(() => {});

    // 实时助手行：textDelta → textDone（真 WS 帧，走 chat.js appendAiText/finishAi）。
    state.sock.send(JSON.stringify({ type: 'textDelta', sessionId: 's1', delta: `实时回复 ${NEEDLE}` }));
    await sleep(120);
    state.sock.send(JSON.stringify({ type: 'textDone', sessionId: 's1' }));
    await page.waitForFunction(
      (n) => [...document.querySelectorAll('#chat .row.ai')].some((r) => (r.textContent || '').includes(n)),
      NEEDLE,
      { timeout: 15000 },
    ).catch(() => {});
    await sleep(300);

    const aiTag = await page.evaluate((n) => {
      const row = [...document.querySelectorAll('#chat .row.ai')]
        .filter((r) => (r.textContent || '').includes(n)).pop();
      return row ? { mid: row.getAttribute('data-mid') || '', text: row.textContent || '' } : null;
    }, NEEDLE);
    ok('④ a live assistant row carries data-mid', !!aiTag && !!aiTag.mid, `row=${JSON.stringify(aiTag && { mid: aiTag.mid })}`);
    if (aiTag && aiTag.mid) {
      const p = parseMid(aiTag.mid);
      ok('④ the live assistant identity uses the shared formula (role + fingerprint)',
        !!p && p.role === 'assistant' && p.fingerprint === messageFingerprint(`实时回复 ${NEEDLE}`),
        `parsed=${JSON.stringify(p)} want=${messageFingerprint(`实时回复 ${NEEDLE}`)}`);
    }

    // 实时用户行：走真 composer（optimistic bubble 由 renderUserBubble 出）。
    await page.fill('#input', `我发的 ${NEEDLE}`);
    await page.press('#input', 'Enter');
    await page.waitForFunction(
      (n) => [...document.querySelectorAll('#chat .row.user')].some((r) => (r.textContent || '').includes(n)),
      NEEDLE,
      { timeout: 15000 },
    ).catch(() => {});
    const userTag = await page.evaluate((n) => {
      const row = [...document.querySelectorAll('#chat .row.user')]
        .filter((r) => (r.textContent || '').includes(n)).pop();
      return row ? { mid: row.getAttribute('data-mid') || '' } : null;
    }, NEEDLE);
    ok('④ a live user row carries data-mid', !!userTag && !!userTag.mid, `row=${JSON.stringify(userTag)}`);
    if (userTag && userTag.mid) {
      const p = parseMid(userTag.mid);
      ok('④ the live user identity uses the shared formula (role + fingerprint)',
        !!p && p.role === 'user' && p.fingerprint === messageFingerprint(`我发的 ${NEEDLE}`),
        `parsed=${JSON.stringify(p)} want=${messageFingerprint(`我发的 ${NEEDLE}`)}`);
    }

    const counts = await page.evaluate(() => ({
      tagged: document.querySelectorAll('#chat .row[data-mid]').length,
      rows: document.querySelectorAll('#chat .row').length,
    }));
    // 承载行（历史 8 + 实时 2）才有身份；system 行与非消息行没有 ⇒ 打标数严格小于
    // 行总数（这条同时挡掉「给每行糊一个 data-mid」的退化实现）。
    ok('④ only carrier rows are tagged (no blanket data-mid on every row)',
      counts.tagged === CARRIER_ROWS + 2 && counts.tagged < counts.rows,
      `tagged=${counts.tagged} rows=${counts.rows} expectedTagged=${CARRIER_ROWS + 2}`);

    await page.screenshot({ path: join(SHOT_DIR, 'b2-04-live-mid.png') }).catch(() => {});
    await context.close();
  }

  await browser.close();
  if (failures > 0) {
    console.error(`\n${failures} batch-2 acceptance check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll batch-2 unified-search acceptance checks passed');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
