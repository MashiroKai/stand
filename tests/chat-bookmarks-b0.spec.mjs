// chat-bookmarks-b0.spec.mjs — 对话书签最小闭环验收腿（chat-bookmarks 批 2026-12-23）。
//
// 作者令（2026-12-23 21:37 逐字）：「我需要给对话加一个书签功能，就是在footer加上
// 书签按钮，点了之后在搜索聊天记录面板，多一个书签栏，然后可以点击书签来跳转找到
// 消息。并且可以编辑每个书签的名字。」
//
// 覆盖（前端契约，引擎真源用路由拦截模拟——`/api/message-bookmarks`，
// mutate 应答带更新后的 list，与 MessageBookmarksRoutes.scala 同形）：
//   ① 搜索面板 tab 条按 CONTENT_TABS 重建，「书签」页签在场（首枚）；
//   ② 空态：书签页签 = 可读空态文案 + 「0 条书签」状态行；
//   ③ footer 书签钮：消息行 .duration-badge 内 .msg-bookmark-btn 在场；点击 =
//      mutate op=add（sid+mid=行 data-mid）+ is-on 高亮 + 轻提示；再点 = op=remove；
//   ④ 种子书签：页签列出书签行（名字/摘要/会话名/时间/移除钮）；
//   ⑤ 行内改名：点名字 → 输入框 → Enter ⇒ mutate op=rename + 行名更新；
//   ⑥ 跳转：点书签行 → 面板关闭 + 目标行 .search-hit-flash 高亮（同会话 mid 直查腿）；
//   ⑦ 截图：桌面 1280×800 + 手机宽 390×844（B0_SHOT_DIR，缺省系统临时目录）。
//
// Run: node tests/chat-bookmarks-b0.spec.mjs
//   B0_SHOT_DIR=<dir> B0_SHOT_PREFIX=<pfx> node tests/chat-bookmarks-b0.spec.mjs

import { chromium } from 'playwright';
import { midOfMessage } from '../src/main/resources/web/js/messageIdentity.js';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : join(HERE, '..', 'src', 'main', 'resources', 'web');
const SHOT_DIR = process.env.B0_SHOT_DIR || join(tmpdir(), 'chat-bookmarks-evidence');
const SHOT_PREFIX = process.env.B0_SHOT_PREFIX || 'chat-bookmarks';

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

const T0 = 1_764_500_000_000;
const SID = 's1';
const TARGET_TEXT = '被书签的目标消息：bookmark-target-message';
/** 60 条夹具历史；初始只挂载最新一窗（约 20 行）——书签目标必须取**已在 DOM**的行
 *  （页脚钮/跳转高亮两腿都在已挂载行上验证；深历史定位腿由 revealLocator 既有
 *  b0/b1 spec 专钉，本文件不重复）。 */
function makeDataset(total = 60) {
  return Array.from({ length: total }, (_, i) => ({
    type: i % 2 === 0 ? 'user' : 'ai',
    text: i === 50 ? TARGET_TEXT : `msg #${i} filler text`,
    timestamp: T0 + i * 60_000,
  }));
}
const midOf = (m) => midOfMessage(m);   // 消息对象直入（type/text/timestamp），与行上 data-mid 同源同函数
/** 页面上第一个已挂载的书签able行（.row[data-mid]）对应的数据序号。 */
async function presentTargetOrd(page, dataset) {
  const mids = dataset.map(midOf);
  const ord = await page.evaluate((mids) => {
    const set = new Set([...document.querySelectorAll('#chat .row[data-mid]')].map((r) => r.dataset.mid));
    return mids.findIndex((m) => set.has(m));
  }, mids);
  return ord;
}

/** 页面外壳 + WS/HTTP 夹具（与 chat-search-unified-b0.spec.mjs 同源）。 */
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

async function run() {
  const browser = await chromium.launch({ headless: true });
  const sessions = [{ id: SID, name: 'Main Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 200 * 60_000 }];
  const dataset = makeDataset(60);

  // ── 引擎真源模拟：/api/message-bookmarks（GET + mutate 同一份内存档）──
  const makeBookmarkApi = (seed) => {
    let store = seed.slice();
    let version = 1;
    const keyOf = (b) => `${b.sid}|${b.mid}`;
    return {
      get: () => ({ version, list: store }),
      mutate: (body) => {
        const op = body.op || '';
        const entry = body.entry || {};
        if (op === 'add') {
          const prev = store.find((b) => keyOf(b) === keyOf(entry));
          store = [{ ...entry, ...(prev ? { title: prev.title, savedAt: prev.savedAt } : {}) }, ...store.filter((b) => keyOf(b) !== keyOf(entry))];
        } else if (op === 'remove') {
          store = store.filter((b) => keyOf(b) !== keyOf(entry));
        } else if (op === 'rename') {
          store = store.map((b) => (keyOf(b) === keyOf(entry) ? { ...b, title: String(entry.title || '').trim() } : b));
        }
        version += 1;
        return { ok: true, version, list: store };
      },
      reset: (next) => { store = next.slice(); version = 1; },
    };
  };

  // ── ①② 空态：tab 条在场 + 空态文案 + 状态行 ──
  {
    const api = makeBookmarkApi([]);
    const { context, page } = await setupFixture(browser, {
      sessions, dataset,
      httpHandler: async (route, url, p) => {
        if (p === '/api/message-bookmarks') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(api.get()) });
          return true;
        }
        if (p === '/api/message-bookmarks/mutate') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(api.mutate(route.request().postDataJSON())) });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg, ds) => { if (msg.type === 'getHistory') serveHistory(ws, msg, ds); },
    });
    await page.waitForSelector('#chat .row[data-mid]', { timeout: 20000 });
    const targetOrd = await presentTargetOrd(page, dataset);
    const targetMid = midOf(dataset[targetOrd]);

    // ③ footer 书签钮：目标行 .duration-badge 内书签钮在场；点击 = add + 高亮 + 提示
    const row = page.locator(`#chat .row[data-mid="${targetMid}"]`);
    const btn = row.locator(':scope > .duration-badge > .msg-bookmark-btn');
    ok('③ footer bookmark button present on carrier row', await btn.count() === 1,
      `mid=${targetMid}`);
    const mutateBodies = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/message-bookmarks/mutate')) mutateBodies.push(req.postDataJSON());
    });
    await btn.click();
    await sleep(300);
    const addBody = mutateBodies.find((b) => b.op === 'add');
    ok('③ click → mutate op=add with sid+row mid', !!addBody
      && addBody.entry.sid === SID && addBody.entry.mid === targetMid
      && addBody.entry.excerpt === dataset[targetOrd].text,
      JSON.stringify(addBody || {}).slice(0, 160));
    ok('③ button lit (.is-on) after add', await btn.evaluate((el) => el.classList.contains('is-on')));
    ok('③ toast 已添加书签', (await noticeTexts(page)).some((x) => x.includes('已添加书签')));
    await btn.click();
    await sleep(300);
    ok('③ second click → mutate op=remove', mutateBodies.some((b) => b.op === 'remove' && b.entry.mid === targetMid));
    ok('③ button unlit after remove', await btn.evaluate((el) => !el.classList.contains('is-on')));

    // ① 页签条：书签页签在场（CONTENT_TABS 首枚）
    await page.click('#search-btn');
    await page.waitForSelector('#search-modal', { timeout: 10000 });
    const tabs = await page.evaluate(() => [...document.querySelectorAll('#search-modal .search-tab')].map((el) => el.dataset.tab));
    ok('① bookmarks tab present in rebuilt strip (first)', tabs[0] === 'bookmarks' && tabs.includes('all'), tabs.join(','));
    ok('① default tab stays all', await page.evaluate(() => document.getElementById('search-tab-all').classList.contains('active')));

    // ② 空态
    await page.click('#search-tab-bookmarks');
    await page.waitForSelector('#search-results .search-hint', { timeout: 10000 });
    const emptyText = await page.locator('#search-results .search-hint').textContent();
    ok('② empty state copy', emptyText.includes('还没有书签'), emptyText.trim());
    ok('② status line 「0 条书签」', (await page.locator('#search-status').textContent()).includes('0 条书签'));
    await context.close();
  }

  // ── ④⑤⑥ 种子书签：列表渲染 + 行内改名 + 跳转高亮 + 截图 ──
  {
    // 种子锚定**必然已挂载**的最新两行（初始视窗 = 最新一窗；底部行恒在场），
    // 跳转腿走 mid 直查（revealLocator 首屏命中路径），零翻页、零 locate mock。
    const t0 = dataset[59];
    const t1 = dataset[58];
    const mid0 = midOf(t0);
    const mid1 = midOf(t1);
    const api = makeBookmarkApi([
      { sid: SID, mid: mid0, title: '目标书签', excerpt: t0.text, senderRole: 'ai', ts: t0.timestamp, savedAt: T0 + 900_000 },
      { sid: SID, mid: mid1, title: '乙书签', excerpt: t1.text, senderRole: 'user', ts: t1.timestamp, savedAt: T0 + 800_000 },
    ]);
    const { context, page } = await setupFixture(browser, {
      sessions, dataset,
      httpHandler: async (route, url, p) => {
        if (p === '/api/message-bookmarks') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(api.get()) });
          return true;
        }
        if (p === '/api/message-bookmarks/mutate') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(api.mutate(route.request().postDataJSON())) });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg, ds) => { if (msg.type === 'getHistory') serveHistory(ws, msg, ds); },
    });
    await page.waitForSelector('#chat .row[data-mid]', { timeout: 20000 });
    const errs = [];
    page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errs.push(`console.error: ${m.text().slice(0, 240)}`); });
    await page.click('#search-btn');
    await page.waitForSelector('#search-modal', { timeout: 10000 });
    await page.click('#search-tab-bookmarks');
    await page.waitForSelector('#search-results .search-bookmark', { timeout: 10000 });

    // ④ 列表：行数 / 名字 / 摘要 / 会话名 / 移除钮
    const rows = page.locator('#search-results .search-bookmark');
    ok('④ seeded rows render (newest first)', await rows.count() === 2);
    const firstRow = rows.first();
    ok('④ title text', (await firstRow.locator('.search-bookmark-title').textContent()) === '目标书签');
    ok('④ preview = excerpt', (await firstRow.locator('.search-result-preview').textContent()).includes('msg #59'));
    ok('④ session name resolved', (await firstRow.locator('.search-result-session').textContent()) === 'Main Session');
    ok('④ remove button present', await firstRow.locator('.search-bookmark-remove').count() === 1);
    ok('④ status line 「2 条书签」', (await page.locator('#search-status').textContent()).includes('2 条书签'));

    // ⑤ 行内改名：点名字 → 输入框 → Enter ⇒ rename mutate + 行名更新
    await firstRow.locator('.search-bookmark-title').click();
    const input = firstRow.locator('.search-bookmark-rename');
    ok('⑤ rename input appears', await input.count() === 1);
    await input.fill('我的新名字');
    const renameBodies = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/message-bookmarks/mutate')) renameBodies.push(req.postDataJSON());
    });
    await input.press('Enter');
    await sleep(400);
    const ren = renameBodies.find((b) => b.op === 'rename');
    ok('⑤ mutate op=rename with new title', !!ren && ren.entry.title === '我的新名字' && ren.entry.mid === mid0,
      JSON.stringify(ren || {}).slice(0, 140) + (errs.length ? ` | errors: ${errs.slice(0, 4).join(' ;; ')}` : ''));
    ok('⑤ row title updated after change event',
      (await rows.first().locator('.search-bookmark-title').textContent()) === '我的新名字');

    // ⑤b Esc 取消 = 就地还原（无 mutate）
    await rows.first().locator('.search-bookmark-title').click();
    await rows.first().locator('.search-bookmark-rename').fill('不该被提交');
    await rows.first().locator('.search-bookmark-rename').press('Escape');
    await sleep(300);
    ok('⑤b Esc reverts without mutate', !renameBodies.some((b) => b.op === 'rename' && b.entry.title === '不该被提交')
      && (await rows.first().locator('.search-bookmark-title').textContent()) === '我的新名字');

    // ⑥ 跳转：点条目（摘要区——冒泡到行处理器；行中心恰在书签名上 = 改名语义，
    // 点名字走 ⑤ 的改名腿）→ 面板关 + 目标行高亮
    await rows.first().locator('.search-result-preview').click();
    await sleep(600);
    ok('⑥ panel closed after jump', await page.evaluate(() => !document.getElementById('search-overlay').classList.contains('on')));
    const flashed = await page.locator(`#chat .row[data-mid="${mid0}"].search-hit-flash`).count();
    ok('⑥ target row flashed', flashed === 1);
    ok('⑥ no failure toast', !(await noticeTexts(page)).some((x) => x.includes('未能在会话中定位该消息')));

    // ⑦ 桌面截图（书签页签在场）
    await page.click('#search-btn');
    await page.waitForSelector('#search-modal', { timeout: 10000 });
    await page.click('#search-tab-bookmarks');
    await page.waitForSelector('#search-results .search-bookmark', { timeout: 10000 });
    await sleep(400);
    await page.screenshot({ path: join(SHOT_DIR, `${SHOT_PREFIX}-desktop.png`), fullPage: false });
    await context.close();
  }

  // ── ⑦ 手机宽截图（390×844）──
  {
    const t0 = dataset[59];
    const api = makeBookmarkApi([
      { sid: SID, mid: midOf(t0), title: '目标书签', excerpt: t0.text, senderRole: 'ai', ts: t0.timestamp, savedAt: T0 + 900_000 },
    ]);
    const { context, page } = await setupFixture(browser, {
      sessions, dataset,
      viewport: { width: 390, height: 844 },
      httpHandler: async (route, url, p) => {
        if (p === '/api/message-bookmarks') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(api.get()) });
          return true;
        }
        if (p === '/api/message-bookmarks/mutate') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(api.mutate(route.request().postDataJSON())) });
          return true;
        }
        return false;
      },
      wsHandler: (ws, msg, ds) => { if (msg.type === 'getHistory') serveHistory(ws, msg, ds); },
    });
    await page.waitForSelector('body.mobile-layer', { timeout: 20000 });
    await page.waitForSelector('#chat .row[data-mid]', { timeout: 20000 });
    // 手机层搜索 = 页栈页面（navController PAGES 'search'，内容臂调 openSearchModal
    // ——见 navController.js case 'search'）。必须走 navigateTo 推页，直接调
    // openSearchModal 会绕过页栈（浮层被页面内容盖住，点不到 tab）。
    await page.evaluate(() => import('/js/mobile/navController.js').then((n) => n.navigateTo('search')));
    await page.waitForSelector('#search-overlay.on', { timeout: 10000 });
    await page.click('#search-tab-bookmarks');
    await page.waitForSelector('#search-results .search-bookmark', { timeout: 10000 });
    await sleep(400);
    await page.screenshot({ path: join(SHOT_DIR, `${SHOT_PREFIX}-mobile-390.png`), fullPage: false });
    await context.close();
  }

  await browser.close();
  console.log(failures ? `\nFAILED: ${failures}` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
}

run().catch((e) => { console.error(e); process.exit(1); });
