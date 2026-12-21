// history-search-image-fullview.spec.mjs — 历史消息检索图片修复批验收腿
// （作者报障 2026-12-21：「历史消息检索还是有问题，图片都是碎片，而且没有完整的
//  能够查看全部的消息」，截图 = 媒体网格一排 `<inline image/jpeg>` 黑占位卡）。
//
// 四条腿逐条钉住本批改动（都是实测，不猜）：
//   ① 带图消息正确出图：索引媒体条目带字节引用（thumbRef 内联数据）⇒ 卡片渲染
//      `img.search-media-thumb` 缩略图（现有会话内缩略/懒加载链路，loading=lazy）。
//   ② 字面占位绝不出口：`<inline image/jpeg>` 历史占位名的条目，卡片名称行落
//      本地化中性名「图片」，卡片任何位置不再出现字面 `<inline` 文本。
//   ③ 完整消息可打开 + 跳进会话定位：用户来源媒体卡常驻「查看消息」chip——点击
//      发 `locateHistoryAnchor`（sessionId+ts+role=user，无 mid——附件索引行的
//      msgOrd 是附件表行号不是消息序号），服务端真语义（ts+role，空前缀恒真）
//      应答 found ⇒ 搜索面板关闭、目标消息在会话里高亮且完整落进可视区。
//   ④ 无字节占位卡裸点 = 同一跳转腿（没有可预览字节时唯一有意义的动作）；真图卡
//      裸点保持直开（灯箱）语义，不发定位帧。手机视口（390×844）同网格同 chip
//      可点、跳转同样落点——「手机端也要可用」。
//
// 夹具与真后端的分工：WS `locateHistoryAnchor` 应答由共用底座
// `_chat-search-anchor-fixture.mjs#answerLocateAnchor` 按 Scala 真语义模拟
// （本批补齐了「空前缀 + ts」腿的保真——真后端 `SessionStore.locateUiMessageIndex`
// 的 textOk 对空前缀恒真）；「真后端是哪条规则」由 Scala 侧
// `ChatSearchImageDedupeSpec`（索引对销）+ `SessionStore` 既有定位用例钉住。
//
// Run: node tests/history-search-image-fullview.spec.mjs
//   IMG_SHOT_DIR 指向证据目录（缺省 = 系统临时目录），截图前缀 IMG_SHOT_PREFIX。

import { chromium } from 'playwright';
import { parseMid, midOfMessage } from '../src/main/resources/web/js/messageIdentity.js';
import {
  answerLocateAnchor, waitFlashVisible,
} from './_chat-search-anchor-fixture.mjs';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : join(HERE, '..', 'src', 'main', 'resources', 'web');
const SHOT_DIR = process.env.IMG_SHOT_DIR || join(tmpdir(), 'img-fullview-evidence');
const SHOT_PREFIX = process.env.IMG_SHOT_PREFIX || 'img';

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

const T0 = 1_764_500_000_000;
/** 1×1 透明 png 的 data URI（真图条目的内联缩略引用——thumbRef 腿）。 */
const THUMB_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** 带图消息（真实上传路径 + .ui.json 附件名）与占位源消息（无附件——bot 会话形态）。
 *  占位源消息落首屏（最新 50 条 = index 10..59）**之外**（index 8）——定位帧腿
 *  （locateHistoryAnchor）只在目标不在场时才发，这正是真实报障的形状（检索命中
 *  多为深历史）。真图条目留在首屏内（index 30，出图/直开腿不需要定位帧）。 */
const REAL_ORD = 30;
const REAL_NAME = 'IMG_9001.jpg';
const REAL_PATH = 'D:\\uploads\\s1\\9001_IMG_9001.jpg';
const PLACEHOLDER_ORD = 8;
const PLACEHOLDER_NEEDLE = '占位源消息定位锚 needle-placeholder-target';

function makeDataset(total = 60) {
  return Array.from({ length: total }, (_, i) => {
    if (i === REAL_ORD) {
      return {
        type: 'user',
        text: '这条消息带一张截图',
        timestamp: T0 + i * 60_000,
        attachments: [{ name: REAL_NAME, type: 'image', path: REAL_PATH }],
      };
    }
    if (i === PLACEHOLDER_ORD) {
      return { type: 'user', text: PLACEHOLDER_NEEDLE, timestamp: T0 + i * 60_000 };
    }
    return { type: i % 2 === 0 ? 'user' : 'ai', text: `msg #${i} filler text`, timestamp: T0 + i * 60_000 };
  });
}

const REAL_TS = T0 + REAL_ORD * 60_000;
const PLACEHOLDER_TS = T0 + PLACEHOLDER_ORD * 60_000;

/** 媒体索引命中（extra = popMediaIndex 条目形状——applyIndexResults 免重抽消费面）。 */
const mediaHit = (id, extra, ord) => ({
  sid: 's1', ord, kind: 'media', ts: extra.ts, snippet: extra.name,
  stableId: id.repeat(64), extra,
});
const REAL_HIT = mediaHit(
  'a',
  { id: 'x1', sessionId: 's1', msgOrd: REAL_ORD, ts: REAL_TS, type: 'image', source: 'user',
    name: REAL_NAME, ext: 'jpg', size: 0, ref: REAL_PATH, thumbRef: THUMB_PNG },
  REAL_ORD
);
const PLACEHOLDER_HIT = mediaHit(
  'b',
  { id: 'x2', sessionId: 's1', msgOrd: PLACEHOLDER_ORD, ts: PLACEHOLDER_TS, type: 'image',
    source: 'user', name: '<inline image/jpeg>', ext: '', size: 0,
    ref: '<inline image/jpeg>', thumbRef: '' },
  PLACEHOLDER_ORD
);

async function setupFixture(browser, { sessions, dataset, viewport, httpHandler, wsHandler }) {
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

/** 打开搜索 → 切「图片与视频」tab → 等媒体网格。 */
async function openMediaGrid(page) {
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.click('#search-btn');
  await page.waitForSelector('#search-overlay.on, #search-modal', { timeout: 5000 }).catch(() => {});
  await page.click('#search-tab-media');
  await page.waitForSelector('.search-media-card', { timeout: 8000 });
  await sleep(150); // 缩略 URL 的 promise 腿（thumbRef 直返）落地
}

/** 媒体网格读数：每张卡的名称行/占位字面量/缩略图/chip。 */
async function readGrid(page) {
  return page.evaluate(() => [...document.querySelectorAll('.search-media-card')].map((card) => ({
    name: (card.querySelector('.search-media-name')?.textContent || '').trim(),
    literalInline: (card.textContent || '').includes('<inline'),
    thumbSrc: card.querySelector('img.search-media-thumb')?.getAttribute('src') || '',
    lazy: card.querySelector('img.search-media-thumb')?.getAttribute('loading') || '',
    locateChip: !!card.querySelector('.search-media-locate'),
    chipText: (card.querySelector('.search-media-locate')?.textContent || '').trim(),
    noThumb: card.classList.contains('search-media-nothumb'),
    ts: card.dataset.ts || '',
  })));
}

const searchOverlayOpen = (page) =>
  page.evaluate(() => {
    const ov = document.getElementById('search-overlay');
    return !!ov && ov.classList.contains('on'); // 开关态 = 'on' 类（openSearchModal/closeSearchModal 唯一开关点）
  });

async function run() {
  const browser = await chromium.launch({ headless: true });
  const sessions = [{ id: 's1', name: 'Main Session', agentName: 'Nebula', createdAt: T0, updatedAt: T0 + 60 * 60_000 }];
  const dataset = makeDataset(60);
  console.log(`# IMG_SHOT_DIR=${SHOT_DIR} IMG_SHOT_PREFIX=${SHOT_PREFIX}`);

  // ── 桌面腿：①出图 ②占位中性名 ③chip 跳转定位 ④裸点语义 ──
  {
    const wsLog = [];
    const { context, page } = await setupFixture(browser, {
      sessions,
      dataset,
      httpHandler: async (route, url, p) => {
        if (p === '/api/search/chat') {
          await route.fulfill({
            status: 200, contentType: 'application/json', headers: { ETag: '"img-1"' },
            body: JSON.stringify({
              hits: [REAL_HIT, PLACEHOLDER_HIT],
              total: 2, degraded: false, indexGeneration: 'gen-img', nextCursor: null,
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
          // answerLocateAnchor 返回 {frame, mode, idx}——上线帧必须取 .frame（b0 同款）
          ws.send(JSON.stringify(answerLocateAnchor(msg, ds, { parseMid, midOfMessage }).frame));
        }
      },
    });

    await openMediaGrid(page);
    const cards = await readGrid(page);
    await page.screenshot({ path: shotPath('1-media-grid') });

    const real = cards.find((c) => c.name === REAL_NAME);
    const ph = cards.find((c) => c.name === '图片');
    ok('① real image entry renders its thumbnail through the lazy img leg',
      !!real && real.thumbSrc.startsWith('data:image/') && real.lazy === 'lazy',
      `real=${JSON.stringify(real)}`);
    ok('① real image card carries the 查看消息 chip',
      !!real && real.locateChip && real.chipText.includes('查看消息'),
      `real=${JSON.stringify(real)}`);
    ok('② placeholder entry name is the localized neutral label 图片 (never the literal)',
      !!ph && ph.name === '图片',
      `cards=${JSON.stringify(cards.map((c) => c.name))}`);
    ok('② no literal <inline text anywhere in the media cards',
      cards.length > 0 && cards.every((c) => !c.literalInline),
      `cards=${JSON.stringify(cards.map((c) => ({ name: c.name, literal: c.literalInline })))}`);
    ok('② placeholder card is the no-thumb neutral box and carries the chip',
      !!ph && ph.noThumb && ph.locateChip && !ph.thumbSrc,
      `ph=${JSON.stringify(ph)}`);

    // ③ chip 跳转：占位卡「查看消息」→ locateHistoryAnchor{ts, role:user} → 高亮落点 + 面板关
    const locateBefore = wsLog.filter((m) => m.type === 'locateHistoryAnchor').length;
    const phCard = page.locator('.search-media-card').filter({ hasText: '图片' }).first();
    await phCard.locator('.search-media-locate').click();
    const landed = await waitFlashVisible(page, 10000);
    const locateMsgs = wsLog.filter((m) => m.type === 'locateHistoryAnchor');
    const frame = locateMsgs[locateMsgs.length - 1] || null;
    const overlayClosed = !(await searchOverlayOpen(page));
    await page.screenshot({ path: shotPath('3-locate-landed') });

    ok('③ chip click sends exactly one locateHistoryAnchor with ts+role and no mid',
      locateMsgs.length - locateBefore === 1 && !!frame
        && frame.sessionId === 's1' && frame.ts === PLACEHOLDER_TS && frame.role === 'user' && !frame.mid,
      `frame=${JSON.stringify(frame)}`);
    ok('③ jump lands on the placeholder source message, highlighted fully inside the chat viewport',
      landed.elapsed !== null && (landed.metrics?.rowText || '').includes('needle-placeholder-target') && landed.metrics?.inside === true,
      `elapsed=${landed.elapsed}ms metrics=${JSON.stringify(landed.metrics)}`);
    ok('③ search panel closes after the locate lands (完整消息在会话里打开)',
      overlayClosed, `overlayClosed=${overlayClosed}`);

    // ④ 真图卡裸点 = 直开（灯箱）语义，不发定位帧（重开面板走引擎公开开面，
    // 卡片重新渲染后重新取柄——上一轮渲染的节点已换血，禁跨渲染持柄）。
    const beforeBare = wsLog.filter((m) => m.type === 'locateHistoryAnchor').length;
    await page.evaluate(async () => {
      const m = await import('/js/chatSearch.js');
      m.openSearchModal();
    });
    await page.click('#search-tab-media');
    await page.waitForSelector('.search-media-card img.search-media-thumb', { timeout: 8000 });
    const realCard = page.locator('.search-media-card', { has: page.locator('img.search-media-thumb[src^="data:image/"]') }).first();
    await realCard.click({ position: { x: 10, y: 10 } });
    await sleep(500);
    const afterBare = wsLog.filter((m) => m.type === 'locateHistoryAnchor').length;
    await page.screenshot({ path: shotPath('4-real-card-direct-open') });
    ok('④ real image card bare click keeps the direct-open semantics (no locate frame)',
      afterBare === beforeBare, `before=${beforeBare} after=${afterBare}`);
    await context.close();
  }

  // ── 手机视口腿：同网格同 chip 可点、跳转同样落点 ──
  {
    const wsLog = [];
    const { context, page } = await setupFixture(browser, {
      sessions,
      dataset,
      viewport: { width: 390, height: 844 },
      httpHandler: async (route, url, p) => {
        if (p === '/api/search/chat') {
          await route.fulfill({
            status: 200, contentType: 'application/json', headers: { ETag: '"img-m"' },
            body: JSON.stringify({
              hits: [PLACEHOLDER_HIT],
              total: 1, degraded: false, indexGeneration: 'gen-img-m', nextCursor: null,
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
          ws.send(JSON.stringify(answerLocateAnchor(msg, ds, { parseMid, midOfMessage }).frame));
        }
      },
    });

    await page.waitForSelector('#chat .row', { timeout: 20000 });
    // 手机层真入口：navController 的 search 页（case 'search' ⇒ push 页栈 +
    // openSearchModal——navController.js:854）。直接调 openSearchModal 不推页栈，
    // 手机 pages 栈仍压着 messages 页，chip 点击会被 #fm-conversations 拦截。
    // 进搜索前先 navigateTo('chat')（= openMobileChat，navController.js:3117）——
    // 真实用户是从打开的会话页进搜索的；否则 closeSearchModal 弹栈回到 messages
    // 根页（夹具态 loggedIn()=false ⇒ 登录空态盖住 #chat 的高亮行）。
    await page.evaluate(async () => {
      const m = await import('/js/mobile/navController.js');
      m.navigateTo('chat');
      m.navigateTo('search');
    });
    await page.click('#search-tab-media');
    await page.waitForSelector('.search-media-card', { timeout: 8000 });
    const chipBox = await page.locator('.search-media-locate').first().boundingBox();
    ok('mobile: 查看消息 chip is present with a tap-sized hit area',
      !!chipBox && chipBox.height >= 24 && chipBox.width >= 40,
      `box=${JSON.stringify(chipBox)}`);
    await page.locator('.search-media-locate').first().click();
    // 闪高亮仅 ~1.8s；手机层 closeSearchModal 的页栈弹栈完成后，夹具态下的会话页
    // 会重渲染成未登录空态（夹具不答初始化 API，真实服务端不会）——晚拍只剩空态。
    // 截图钉在首见闪的瞬间，落点断言仍由 waitFlashVisible 的 inside 判据把关。
    await page.waitForSelector('.search-hit-flash', { state: 'attached', timeout: 10000 });
    await page.screenshot({ path: shotPath('5-mobile-locate') });
    const landed = await waitFlashVisible(page, 10000);
    const frame = wsLog.filter((m) => m.type === 'locateHistoryAnchor').pop() || null;
    ok('mobile: chip jump lands on the source message (手机端可用)',
      !!frame && frame.ts === PLACEHOLDER_TS && landed.elapsed !== null
        && (landed.metrics?.rowText || '').includes('needle-placeholder-target'),
      `frame=${JSON.stringify(frame)} metrics=${JSON.stringify(landed.metrics)}`);
    await context.close();
  }

  await browser.close();
  if (failures > 0) {
    console.error(`\n${failures} test(s) failed`);
    process.exit(1);
  }
  console.log('\nAll history-search-image-fullview acceptance checks passed');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
