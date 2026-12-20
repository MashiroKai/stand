// avatar-cache-instant.spec.mjs — 头像缓存「有缓存即秒显、回源失败不阻塞」验收
// （本地优先批 2026-12-14 · 件二）。
//
// 实测现场（2026-12-14，10 位好友的头像 URL）：`mystand.space` 5 个 200；
// `link.mystand.space` 2 个 404；`mashiro.staging.nebflow.space` 2 个 301 跳
// `staging.mystand.space` 且**耗时 7.5 秒**；`avatars.githubusercontent.com` 1 个。
// 也就是：一枚慢的/坏的源足以把「补缓存」这条腿整批拖住（改前 `drainAvatarBuilds`
// 是 `for … await ensureAvatar(…)` **串行**），而坏源在退避窗口外每帧重渲都会再打一次。
//
// 判据（逐条二值 + 计时读数；两腿共用同一份 spec）：
//   A1 有缓存即秒显：暖缓存后重开面板 ⇒ 头像 `src` 直接是本地 objectURL（`blob:`），
//      且该次**零**回源请求。
//   A2 首见不阻塞列表：10 枚头像的回源各带固定延迟 ⇒ 会话行在延迟结束前就已上屏。
//   A3 逐枚独立（不串行）：首批 4 枚回源的**整批**跨度 ≈ 单枚延迟（并发）而不是
//      4×延迟（串行）。改前 ≈ 4×latency，改后 ≈ 1×latency。
//   A4 坏源不拖累别人、也不清缓存：一枚恒失败的源 ⇒ 其余照常落地；坏源那一枚回落
//      首字母（不挂裂图）；再开一次面板坏源**不再**发请求（退避）。
//   A5 读数可观测：`localStore.avatarCacheStats()` 给出 命中 / 未命中 / 失败 / 回源耗时
//      （改前树没有这个函数 ⇒ 本腿红，是「读数不存在」的事实，不是崩溃）。
//
// 回源请求的**区分**：字节腿 `ensureAvatar` 带 `Authorization` 头；`<img>` 直拉不带。
// 计时一律取字节腿（`AUTHED`）—— 那才是「补缓存」这条腿的真身。
//
// 运行：
//   node tests/avatar-cache-instant.spec.mjs
//   AVATAR_WEB_ROOT=<tree> node tests/avatar-cache-instant.spec.mjs   # 改前/改后对照腿
//
// 离线自足：随机端口静态服务器 + `page.route` 真桩；零网络、零凭据、不碰宿主实例。

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = process.env.AVATAR_WEB_ROOT || join(ROOT, 'src', 'main', 'resources', 'web');

let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = join(WEB, path === '/' ? 'index.html' : path);
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

// ── 夹具：10 位好友（与生产 10 个头像同形）────────────────────────────
const AVATAR_LATENCY_MS = 250;
const BROKEN_UID = 'u-broken';
const PEER_IDS = ['u-1', 'u-2', 'u-3', 'u-4', 'u-5', 'u-6', 'u-7', 'u-8', 'u-9', BROKEN_UID];
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AHbe0jHAAAAAElFTkSuQmCC',
  'base64'
);

const rows = PEER_IDS.map((uid, i) => ({
  conversationId: `c-${uid}`,
  friend: {
    userId: uid,
    username: uid,
    display_name: `好友${i + 1}`,
    avatar: `https://cdn.example.test/${uid}.png`,
    relation_status: 'friend',
  },
  lastMessage: { id: 100 - i, senderId: uid, kind: 'text', body: `hi ${i}`, createdAt: Date.now() - i * 60_000 },
  unreadCount: 0,
}));

/** 头像请求台账：{path, authed, t0, t1}（t = 进程内毫秒）。 */
let ledger = [];
let failMode = false;
let latencyMs = AVATAR_LATENCY_MS;
const T = () => Date.now();

async function routeApi(route) {
  const u = new URL(route.request().url());
  const p = u.pathname;
  if (p === '/api/neblink/status') {
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        loggedIn: true,
        relay: { available: false, authRejected: false, lastRejectedStatusCode: null, lastRejectedAt: null, selfHeal: 'not-attempted' },
        device: { id: 'd1', name: '本机', platform: 'windows', userDescription: '', avatarUrl: '', email: 'qa@example.com' },
        peers: [],
      }),
    });
  }
  if (p === '/api/conversations') {
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        conversations: rows,
        sync: { source: 'upstream', localSnapshot: false, lastSyncedAt: Date.now(), upstreamOk: true, upstreamError: null, syncing: false },
      }),
    });
  }
  if (p === '/api/friends') {
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ friends: rows.map(r => r.friend), incoming: [], outgoing: [] }),
    });
  }
  if (p === '/api/groups' || p === '/api/groups/invites') {
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  }
  if (/^\/api\/conversations\/[^/]+\/messages$/.test(p)) {
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  }
  if (p.startsWith('/api/avatars/')) {
    const authed = !!(route.request().headers()['authorization'] || '').trim();
    const entry = { path: p, authed, t0: T(), t1: 0 };
    ledger.push(entry);
    if (latencyMs) await sleep(latencyMs);
    entry.t1 = T();
    if (failMode && p.includes(BROKEN_UID)) {
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"avatar_not_found"}' });
    }
    return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  }
  return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
}

const browser = await chromium.launch();

async function newCtx() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't');
    localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
  });
  return ctx;
}

async function wire(page) {
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.route('**/api/**', routeApi);
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage(() => {});
    ws.send(JSON.stringify({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'sess-1', folders: [] }));
  });
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#messages-btn', { state: 'attached', timeout: 15000 });
  await sleep(700);
  return pageErrors;
}

async function openPanel(page) {
  await page.click('#messages-btn');
  await sleep(60);
}

async function closePanel(page) {
  await page.click('#contacts-btn');
  await sleep(250);
}

/** 等「N 枚会话行头像的 src 是 blob:」，返回从调用起的耗时（ms；-1 = 超时）。 */
async function waitLocalAvatars(page, n, timeoutMs = 15000) {
  return page.evaluate(async ({ n, timeoutMs }) => {
    const t0 = performance.now();
    const countLocal = () => document.querySelectorAll('#fm-conversations .fm-avatar img[src^="blob:"]').length;
    while (performance.now() - t0 < timeoutMs) {
      if (countLocal() >= n) return Math.round(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 20));
    }
    return -1;
  }, { n, timeoutMs });
}

async function waitRows(page, n, timeoutMs = 15000) {
  return page.evaluate(async ({ n, timeoutMs }) => {
    const t0 = performance.now();
    const countRows = () => document.querySelectorAll('#fm-conversations .fm-conv-row').length;
    while (performance.now() - t0 < timeoutMs) {
      if (countRows() >= n) return Math.round(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 20));
    }
    return -1;
  }, { n, timeoutMs });
}

/** 等字节腿（带 Authorization 的头像请求）累计到 n 条**且全部结束**，返回跨度（ms）。 */
async function waitAuthedSettled(n, timeoutMs = 15000) {
  const start = T();
  while (T() - start < timeoutMs) {
    const authed = ledger.filter((x) => x.authed);
    if (authed.length >= n && authed.every((x) => x.t1 > 0)) {
      return Math.round(Math.max(...authed.map((x) => x.t1)) - Math.min(...authed.map((x) => x.t0)));
    }
    await sleep(25);
  }
  const authed = ledger.filter((x) => x.authed);
  return authed.length >= n ? -1 : -2; // -2 = 条数不足
}

/** 等前 n 条字节腿**全部结束**（首批并发的判据），返回跨度（ms）。 */
async function waitAuthedFirstBatch(n, timeoutMs = 15000) {
  const start = T();
  while (T() - start < timeoutMs) {
    const authed = ledger.filter((x) => x.authed);
    if (authed.length >= n && authed.slice(0, n).every((x) => x.t1 > 0)) {
      const first = authed.slice(0, n);
      return Math.round(Math.max(...first.map((x) => x.t1)) - Math.min(...first.map((x) => x.t0)));
    }
    await sleep(25);
  }
  return -1;
}

async function stats(page) {
  return page.evaluate(async () => {
    try {
      const mod = await import('/js/localStore.js');
      return typeof mod.avatarCacheStats === 'function' ? mod.avatarCacheStats() : null;
    } catch { return null; }
  });
}

console.log(`# served tree: ${WEB}`);
console.log(`# latency per avatar = ${AVATAR_LATENCY_MS}ms (10 peers, 1 of them always failing)`);

// ══ A2 / A3 / A4：冷进（首见）════════════════════════════════════════
{
  ledger = [];
  latencyMs = AVATAR_LATENCY_MS;
  failMode = true; // 坏源从一开始就坏（复现 link.mystand.space 404 那一枚）
  const ctx = await newCtx();
  const page = await ctx.newPage();
  const pageErrors = await wire(page);
  await openPanel(page);

  const rowsMs = await waitRows(page, rows.length);
  ok('A2 首见：会话行不 await 头像腿（延迟未到就已上屏）',
    rowsMs >= 0 && rowsMs < AVATAR_LATENCY_MS, `rowsMs=${rowsMs} latency=${AVATAR_LATENCY_MS}`);

  const batch1 = await waitAuthedFirstBatch(4);
  ok('A3 首批 4 枚并发落地（跨度 ≈ 1×延迟，不是 4×延迟）',
    batch1 >= 0 && batch1 < AVATAR_LATENCY_MS * 1.8,
    `first4SpanMs=${batch1} serial 预期≈${AVATAR_LATENCY_MS * 4}`);

  const allSpan = await waitAuthedSettled(PEER_IDS.length);
  const authedCount = ledger.filter((x) => x.authed).length;
  ok('A4-a 10 枚字节腿全部落地（坏源不拖死整批）',
    allSpan >= 0 && authedCount >= PEER_IDS.length,
    `allSpanMs=${allSpan} authed=${authedCount} serial 预期≈${AVATAR_LATENCY_MS * 10}`);

  const brokenDom = await page.evaluate(() => {
    const host = document.querySelector('#fm-conversations .fm-conv-row[data-conversation-id="c-u-broken"] .fm-avatar');
    if (!host) return 'row-missing';
    const img = host.querySelector('img');
    return JSON.stringify({ text: (host.textContent || '').trim().slice(0, 2), src: img ? img.getAttribute('src') || '' : '' });
  });
  ok('A4-b 坏源那一枚回落首字母/占位（不挂远端裂图）', !brokenDom.includes('http') && brokenDom !== 'row-missing', brokenDom);

  const st1 = await stats(page);
  ok('A5 读数可观测（命中/未命中/失败/回源耗时齐全）',
    !!st1 && typeof st1.hits === 'number' && typeof st1.misses === 'number' && typeof st1.failures === 'number'
      && !!st1.fetchMs && st1.failures >= 1 && st1.fetchMs.max > 0,
    JSON.stringify(st1));

  // ══ A1：暖缓存 ⇒ 重开面板零回源、秒显 ═══════════════════════════════
  ledger = [];
  await closePanel(page);
  await openPanel(page);
  const hitMs = await waitLocalAvatars(page, PEER_IDS.length - 1);
  const authedOnWarm = ledger.filter((x) => x.authed).length;
  ok('A1-a 有缓存 ⇒ 重开面板头像秒显（本地 objectURL）', hitMs >= 0 && hitMs < 300, `hitMs=${hitMs}`);
  ok('A1-b 有缓存 ⇒ 该次零头像回源请求', authedOnWarm === 0, `authedReq=${authedOnWarm}`);

  // ══ A4-c：再开一次（坏源仍在退避窗口内）⇒ 不追打 ═══════════════════
  ledger = [];
  await closePanel(page);
  await openPanel(page);
  await sleep(900);
  const brokenReqs = ledger.filter((x) => x.path.includes(BROKEN_UID)).length;
  ok('A4-c 坏源在退避窗口内不再发请求（不每帧重打）', brokenReqs === 0, `brokenReq=${brokenReqs} total=${ledger.length}`);

  ok('A1-c 全程零 page error', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
  await ctx.close();
}

await browser.close();
server.close();

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
