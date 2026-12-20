// conversations-local-first.spec.mjs — 会话列表「本地优先 + 云端增量对账」前端验收
// （本地优先批 2026-12-14）。
//
// 事故（改前现场，2026-12-14 20:36:44 / 20:40:22 两次 NebLink REST 熔断
// `error=NebLink REST proxy backup circuit open`）：会话列表直接显示为空。根因两侧
// 各一半 —— 后端直通上游、失败折 502 时前端已能进错误态（empty-state-must-not-lie
// 批修过），但**没有本地快照面**：本机明明有会话，熔断期却只能报错/空；
// 即便后端回了本机行，前端也无从知道「这是本机记录、还是刚取回来的」。
//
// 本 spec 判据（逐条二值）：
//   L1 本机有数据 + 最近一次对服务器失败（`sync.upstreamOk=false`）⇒
//      ① 行照常上屏（保留本地列表，不闪空）；② 出现同步状态条 `.fm-sync-note`
//      `[data-sync-state=offline]` 且文案 = `messages.syncOffline`；③ 带重试键；
//      ④ **不得**出现空态文案；⑤ **不得**出现错误态（有行可看就不是错误态）。
//   L2 状态条的重试键**真的重新取数**，且成功后状态条整块消失（不粘滞）。
//   L3 本机为空 + 服务器失败（502 `neblink_upstream_failed`）⇒ 错误态 + 重试键，
//      **不得**出现空态文案（「确实没有」与「拿不到」两个事实不许互相顶替）。
//   L4 恢复后（`source=upstream` + 有行）⇒ 行上屏、状态条与错误态都不在场。
//   L5 旧服务端（不认识 `?envelope=1`，回**裸行数组**）⇒ 行上屏、无状态条、无错误态
//      （向后兼容：既有调用方零改动）。
//
// 运行：
//   node tests/conversations-local-first.spec.mjs
//   SHOTS_DIR=<abs-dir> node tests/conversations-local-first.spec.mjs   # 三态实拍
//   LOCAL_FIRST_WEB_ROOT=<tree> node tests/…spec.mjs                    # 改前/改后对照腿
//
// 离线自足：随机端口静态服务器（只读磁盘上的 web 树）+ `page.route` 真桩；
// 不碰宿主实例（6138）任何一面，零网络、零凭据。

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** 被测前端树（改前/改后对照腿用同一个 spec）。 */
const WEB = process.env.LOCAL_FIRST_WEB_ROOT || join(ROOT, 'src', 'main', 'resources', 'web');
/** 文案针的来源 = **本仓** locale 表（不取被测树，理由同 empty-state spec：改前树
 *  没有新键，取被测树会让 BEFORE 腿因「针本身不存在」假红）。 */
const REPO_WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const ZH = (await import(pathToFileURL(join(REPO_WEB, 'js', 'locales', 'zh-CN.js')).href)).default;

const EMPTY_COPY = ZH['messages.empty'];
const OFFLINE_COPY = ZH['messages.syncOffline'];
const STALE_COPY = (ZH['messages.syncStale'] || '').replace('{when}', '');
const RETRY_COPY = ZH['messages.retry'];

const SHOTS = process.env.SHOTS_DIR || '';

let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 静态服务器（随机隔离端口；finally 必关）──────────────────────────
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

// ── 夹具：真实数据形态（与服务端 `ConversationSummary` 同形）────────────
const nowMs = Date.now();
/** 三位好友 + 一条群，与生产 30 会话同形（只取够判据的量）。 */
const ROWS = [
  {
    conversationId: 'c-u-1',
    friend: { userId: 'u-1', username: 'zhangsan', display_name: '张三', avatar: '', relation_status: 'friend' },
    lastMessage: { id: 397, senderId: 'u-1', kind: 'text', body: '明天的评审几点？', createdAt: nowMs - 60_000 },
    unreadCount: 2,
  },
  {
    conversationId: 'c-u-2',
    friend: { userId: 'u-2', username: 'lisi', display_name: '李四', avatar: '', relation_status: 'friend' },
    lastMessage: { id: 396, senderId: 'u-2', kind: 'text', body: '收到', createdAt: nowMs - 3_600_000 },
    unreadCount: 0,
  },
  {
    conversationId: 'c-u-3',
    friend: { userId: 'u-3', username: 'wangwu', display_name: '王五', avatar: '', relation_status: 'friend' },
    lastMessage: { id: 395, senderId: 'u-3', kind: 'text', body: '那份图我改好了', createdAt: nowMs - 7_200_000 },
    unreadCount: 1,
  },
  {
    conversationId: 'grp-g-1',
    friend: { userId: 'g-1', username: '产品群', display_name: '产品群', avatar: '', relation_status: 'friend' },
    lastMessage: { id: 394, senderId: 'u-2', kind: 'text', body: '周会纪要已上传', createdAt: nowMs - 10_800_000 },
    unreadCount: 0,
    kind: 'group',
  },
];

/** 信封（`?envelope=1`）。`upstream` 末次对上游的结果；`syncedAgo` 距上次成功同步的毫秒。 */
function envelope({ rows = ROWS, source = 'local', upstreamOk = true, syncedAgo = 30_000, syncing = false } = {}) {
  return {
    conversations: rows,
    sync: {
      source,
      localSnapshot: source === 'local',
      lastSyncedAt: nowMs - syncedAgo,
      upstreamOk,
      upstreamError: upstreamOk ? null : 'NebLink REST proxy backup circuit open',
      syncing,
    },
  };
}

/** 'local-offline' | 'empty-upstream-failed' | 'recovered' | 'legacy-array' */
let MODE = 'local-offline';
const LIST_CALLS = [];

function statusBody() {
  return {
    loggedIn: true,
    relay: { available: false, authRejected: false, lastRejectedStatusCode: null, lastRejectedAt: null, selfHeal: 'not-attempted' },
    device: { id: 'd1', name: '本机', platform: 'macos', userDescription: '', avatarUrl: '', email: 'qa@example.com' },
    peers: [],
  };
}

async function routeApi(route) {
  const u = new URL(route.request().url());
  const p = u.pathname;
  if (p === '/api/neblink/status') {
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(statusBody()) });
  }
  if (p === '/api/conversations') {
    LIST_CALLS.push(u.search);
    if (MODE === 'local-offline') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope({ upstreamOk: false })) });
    }
    if (MODE === 'empty-upstream-failed') {
      // 网关既有判据：本机无行 + 上游失败 ⇒ 502 + code（前端据此进错误态）
      return route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'NebLink REST proxy backup circuit open', code: 'neblink_upstream_failed' }),
      });
    }
    if (MODE === 'recovered') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope({ source: 'upstream', upstreamOk: true, syncedAgo: 0 })) });
    }
    // 旧服务端：不认识 envelope 参数 ⇒ 裸行数组
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ROWS) });
  }
  if (p === '/api/friends') {
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: ROWS.filter(r => !r.kind).map(r => r.friend), incoming: [], outgoing: [] }) });
  }
  if (p === '/api/groups' || p === '/api/groups/invites') {
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  }
  if (/^\/api\/conversations\/[^/]+\/messages$/.test(p)) {
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  }
  if (p.startsWith('/api/avatars/')) {
    // 头像字节腿：本次判据不看像素，给一个极小合法 PNG 以免 404 噪声。
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AHbe0jHAAAAAElFTkSuQmCC', 'base64');
    return route.fulfill({ status: 200, contentType: 'image/png', body: png });
  }
  return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
}

const browser = await chromium.launch();

async function bootPage({ viewport = { width: 1440, height: 900 }, colorScheme = 'light' } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't');
    localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
  });
  const page = await ctx.newPage();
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
  return { ctx, page, pageErrors };
}

async function openPanel(page) {
  // 入口按层走产品真实路径（与 contact-shell.spec.mjs 同一口径）：桌面 = 活动栏
  // `#messages-btn`；手机层（body.mobile-layer，≤768px）= 底部 dock `[data-dock="messages"]`。
  const mobile = await page.evaluate(() => document.body.classList.contains('mobile-layer'));
  if (mobile) {
    await page.waitForSelector('[data-dock="messages"]', { timeout: 15000 });
    await page.click('[data-dock="messages"]');
  } else {
    await page.click('#messages-btn');
  }
  await sleep(800);
}

/** 面板读数：同步状态 / 错误态 / 空态 / 行数 / 全文。 */
async function panelState(page) {
  return page.evaluate(() => {
    const box = document.getElementById('fm-conversations');
    if (!box) return { present: false };
    return {
      present: true,
      text: box.innerText || '',
      syncState: box.dataset.syncState || '',
      rows: box.querySelectorAll('.fm-conv-row').length,
      notes: box.querySelectorAll('.fm-sync-note').length,
      noteState: (box.querySelector('.fm-sync-note') || {}).dataset?.syncState || '',
      noteRetry: box.querySelectorAll('.fm-sync-retry').length,
      errorBoxes: box.querySelectorAll('.fm-list-error').length,
      retry: box.querySelectorAll('.fm-list-retry').length,
      emptyBoxes: box.querySelectorAll('.fm-empty').length,
    };
  });
}

function sig(s) {
  return JSON.stringify({ rows: s.rows, sync: s.syncState, notes: s.notes, note: s.noteState, err: s.errorBoxes, empty: s.emptyBoxes });
}

async function shoot(page, name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}

// 同步条「重试」按钮标准（#5189 同一套路）：类名 / 几何 / 同页 canonical 次级按钮探针
// 逐值比较 / 不溢出 / 文案不被挤成竖排。桌面 1280×800、手机 390×844，明暗各一。
async function measureSyncRetry(page) {
  return page.evaluate(() => {
    const box = document.getElementById('fm-conversations');
    const note = box?.querySelector('.fm-sync-note');
    const btn = note?.querySelector('.fm-sync-retry');
    const textEl = note?.querySelector('.fm-sync-note-text');
    if (!box || !note || !btn || !textEl) return null;
    const cs = getComputedStyle(btn);
    const tcs = getComputedStyle(textEl);
    const br = btn.getBoundingClientRect();
    const nr = note.getBoundingClientRect();
    const tr = textEl.getBoundingClientRect();
    const boxR = box.getBoundingClientRect();
    // Reference = canonical UI Kit secondary button in the same a11y tree/theme.
    const probe = document.createElement('button');
    probe.type = 'button';
    probe.className = 'ui-btn ui-btn-secondary';
    probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden';
    document.body.appendChild(probe);
    const pcs = getComputedStyle(probe);
    const canonical = {
      borderRadius: pcs.borderRadius,
      padding: pcs.padding,
      fontSize: pcs.fontSize,
      minHeight: pcs.minHeight,
      display: pcs.display,
      boxShadow: pcs.boxShadow,
    };
    probe.remove();
    return {
      className: btn.className,
      type: btn.type,
      hasLabelSpan: !!btn.querySelector('.ui-btn-label'),
      ariaLabel: btn.getAttribute('aria-label') || '',
      text: (btn.textContent || '').trim(),
      rect: { x: +br.x.toFixed(1), y: +br.y.toFixed(1), right: +br.right.toFixed(1), w: +br.width.toFixed(1), h: +br.height.toFixed(1) },
      note: { x: +nr.x.toFixed(1), right: +nr.right.toFixed(1), scrollW: note.scrollWidth, clientW: note.clientWidth },
      box: { x: +boxR.x.toFixed(1), right: +boxR.right.toFixed(1), scrollW: box.scrollWidth, clientW: box.clientWidth },
      textBox: {
        x: +tr.x.toFixed(1), right: +tr.right.toFixed(1), w: +tr.width.toFixed(1), h: +tr.height.toFixed(1),
        fontSize: tcs.fontSize, lineHeight: tcs.lineHeight,
        scrollW: textEl.scrollWidth, clientW: textEl.clientWidth,
        scrollH: textEl.scrollHeight, clientH: textEl.clientHeight,
      },
      borderRadius: cs.borderRadius,
      padding: cs.padding,
      fontSize: cs.fontSize,
      minHeight: cs.minHeight,
      display: cs.display,
      boxShadow: cs.boxShadow,
      whiteSpace: cs.whiteSpace,
      canonical,
    };
  });
}

async function assertSyncRetryButtonStandard(page, label) {
  const m = await measureSyncRetry(page);
  const detail = JSON.stringify(m);
  const classes = new Set(String(m?.className || '').split(/\s+/).filter(Boolean));
  ok(`${label}: retry button uses UI Kit secondary button classes`,
    Boolean(m) && classes.has('ui-btn') && classes.has('ui-btn-secondary') && classes.has('fm-sync-retry') && !classes.has('glass-control'), detail);
  ok(`${label}: retry button matches canonical secondary geometry/tokens`,
    Boolean(m)
      && m.borderRadius === m.canonical.borderRadius
      && m.padding === m.canonical.padding
      && m.fontSize === m.canonical.fontSize
      && m.minHeight === m.canonical.minHeight
      && m.display === m.canonical.display
      && m.boxShadow === m.canonical.boxShadow
      && m.rect.h + 0.5 >= parseFloat(m.minHeight)
      && parseFloat(m.borderRadius) >= 999 - 0.5
      && m.whiteSpace === 'nowrap',
    detail);
  ok(`${label}: retry button stays inside the banner/list without overflow`,
    Boolean(m)
      && m.note.scrollW <= m.note.clientW + 1
      && m.box.scrollW <= m.box.clientW + 1
      && m.rect.right <= m.note.right + 0.5
      && m.rect.x >= m.note.x - 0.5
      && m.rect.right <= m.box.right + 0.5,
    detail);
  ok(`${label}: banner text is not squeezed into a vertical column`,
    Boolean(m)
      && m.textBox.w >= parseFloat(m.textBox.fontSize) * 4
      && m.textBox.h <= parseFloat(m.textBox.fontSize) * 1.5 * 4 + 1
      && m.textBox.scrollW <= m.textBox.clientW + 1
      && m.textBox.scrollH <= m.textBox.clientH + 1
      && m.textBox.right <= m.note.right + 0.5
      && m.textBox.x >= m.note.x - 0.5,
    detail);
  console.log(`METRIC ${label} ${JSON.stringify({
    className: m?.className, rect: m?.rect, note: m?.note, textBox: m?.textBox,
    btn: { borderRadius: m?.borderRadius, padding: m?.padding, fontSize: m?.fontSize, minHeight: m?.minHeight, display: m?.display, boxShadow: m?.boxShadow, whiteSpace: m?.whiteSpace },
    canonical: m?.canonical,
  })}`);
  return m;
}

// 最窄列（三栏并排 ≈ 190px）+ 更长文案压力：不溢出、按钮不换行不压扁、文字不竖排。
async function assertSyncRetryNarrowColumn(page, label) {
  const m = await page.evaluate(async () => {
    const box = document.getElementById('fm-conversations');
    const note = box?.querySelector('.fm-sync-note');
    const btn = note?.querySelector('.fm-sync-retry');
    const textEl = note?.querySelector('.fm-sync-note-text');
    if (!box || !note || !btn || !textEl) return null;
    const prevWidth = box.style.width;
    const prevText = textEl.textContent;
    box.style.width = '190px';
    textEl.textContent = "Can't reach the server — showing local history; retrying refreshes the conversation list";
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const br = btn.getBoundingClientRect();
    const nr = note.getBoundingClientRect();
    const tr = textEl.getBoundingClientRect();
    const tcs = getComputedStyle(textEl);
    const cs = getComputedStyle(btn);
    const out = {
      note: { x: +nr.x.toFixed(1), right: +nr.right.toFixed(1), scrollW: note.scrollWidth, clientW: note.clientWidth },
      box: { scrollW: box.scrollWidth, clientW: box.clientWidth },
      btn: { x: +br.x.toFixed(1), right: +br.right.toFixed(1), w: +br.width.toFixed(1), h: +br.height.toFixed(1), minHeight: cs.minHeight, whiteSpace: cs.whiteSpace },
      text: { x: +tr.x.toFixed(1), right: +tr.right.toFixed(1), w: +tr.width.toFixed(1), h: +tr.height.toFixed(1), fontSize: tcs.fontSize, lineHeight: tcs.lineHeight, scrollW: textEl.scrollWidth, clientW: textEl.clientWidth },
    };
    box.style.width = prevWidth;
    textEl.textContent = prevText;
    return out;
  });
  const detail = JSON.stringify(m);
  ok(`${label}: narrow 190px column — banner/button/text do not overflow`,
    Boolean(m)
      && m.note.scrollW <= m.note.clientW + 1
      && m.box.scrollW <= m.box.clientW + 1
      && m.btn.right <= m.note.right + 0.5
      && m.btn.x >= m.note.x - 0.5
      && m.text.right <= m.note.right + 0.5
      && m.text.x >= m.note.x - 0.5
      && m.text.w >= parseFloat(m.text.fontSize) * 4
      && m.text.scrollW <= m.text.clientW + 1,
    detail);
  ok(`${label}: narrow 190px column — retry button stays single-line pill (no wrap)`,
    Boolean(m)
      && m.btn.whiteSpace === 'nowrap'
      && m.btn.h <= parseFloat(m.btn.minHeight) + 2
      && m.btn.h >= parseFloat(m.btn.minHeight) - 0.5,
    detail);
  console.log(`METRIC-NARROW ${label} ${detail}`);
  return m;
}

const VIEWS = [
  { name: 'desktop-light', viewport: { width: 1280, height: 800 }, colorScheme: 'light' },
  { name: 'desktop-dark', viewport: { width: 1280, height: 800 }, colorScheme: 'dark' },
  { name: 'mobile-light', viewport: { width: 390, height: 844 }, colorScheme: 'light' },
  { name: 'mobile-dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
];

console.log(`# served tree: ${WEB}`);
console.log(`# needles: empty="${EMPTY_COPY}" offline="${OFFLINE_COPY}" stale="${STALE_COPY}" retry="${RETRY_COPY}"`);

// ══ L1 本机有数据 + 服务器连不上（熔断场景）════════════════════════════
for (const v of VIEWS) {
  MODE = 'local-offline';
  const { ctx, page, pageErrors } = await bootPage(v);
  await openPanel(page);
  const s = await panelState(page);
  ok(`L1-a [${v.name}] 本机行照常上屏（不闪空）`, s.rows >= ROWS.length, sig(s));
  ok(`L1-b [${v.name}] 出现离线状态条（data-sync-state=offline）`, s.notes === 1 && s.noteState === 'offline', sig(s));
  ok(`L1-c [${v.name}] 状态条文案 = 事实一句（messages.syncOffline）`, !!OFFLINE_COPY && s.text.includes(OFFLINE_COPY), sig(s));
  ok(`L1-d [${v.name}] 状态条带重试键`, s.noteRetry === 1, sig(s));
  ok(`L1-e [${v.name}] **不得**出现空态文案`, !s.text.includes(EMPTY_COPY) && s.emptyBoxes === 0, sig(s));
  ok(`L1-f [${v.name}] **不得**出现错误态（有行可看）`, s.errorBoxes === 0, sig(s));
  ok(`L1-g [${v.name}] 列表腿确实带 envelope 参数取数`, LIST_CALLS.some(q => q.includes('envelope=1')), `calls=${LIST_CALLS.slice(-3).join('|')}`);
  ok(`L1-h [${v.name}] 全程零 page error`, pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
  await assertSyncRetryButtonStandard(page, `L1-btn [${v.name}]`);
  await assertSyncRetryNarrowColumn(page, `L1-narrow [${v.name}]`);
  await shoot(page, `01-local-offline__${v.name}.png`);
  if (SHOTS) {
    const banner = page.locator('.fm-sync-note');
    if (await banner.count()) await banner.screenshot({ path: join(SHOTS, `01-local-offline-banner__${v.name}.png`) });
  }
  await ctx.close();
}

// ══ L2 状态条重试 ⇒ 重新取数、成功后状态条整块消失 ══════════════════════
{
  MODE = 'local-offline';
  const { ctx, page } = await bootPage(VIEWS[0]);
  await openPanel(page);
  const before = await panelState(page);
  MODE = 'recovered';
  const callsBefore = LIST_CALLS.length;
  let retried = true;
  try {
    await page.click('.fm-sync-retry', { timeout: 5000 });
  } catch {
    retried = false; // 改前树没有状态条/重试键 ⇒ 本腿红（读数要落下来，不许崩）
  }
  await sleep(900);
  const after = await panelState(page);
  ok('L2-a 重试键确实重新取了列表', retried && LIST_CALLS.length > callsBefore, `calls ${callsBefore} → ${LIST_CALLS.length}`);
  ok('L2-b 重试成功 ⇒ 状态条整块消失（不粘滞）', before.notes === 1 && after.notes === 0 && after.syncState === 'live', `before=${sig(before)} after=${sig(after)}`);
  ok('L2-c 重试成功 ⇒ 行仍在（不是清空重画）', after.rows >= ROWS.length, sig(after));
  await ctx.close();
}

// ══ L3 本机为空 + 服务器失败 ⇒ 错误态（**不是**空态）════════════════════
for (const v of VIEWS) {
  MODE = 'empty-upstream-failed';
  const { ctx, page, pageErrors } = await bootPage(v);
  await openPanel(page);
  const s = await panelState(page);
  ok(`L3-a [${v.name}] 服务器失败 + 本机无行 ⇒ 错误态 + 重试键`, s.errorBoxes === 1 && s.retry === 1, sig(s));
  ok(`L3-b [${v.name}] **不得**显示「暂无会话」（不谎报空）`, !s.text.includes(EMPTY_COPY) && s.emptyBoxes === 0, sig(s));
  ok(`L3-c [${v.name}] 无行时也不挂离线状态条（错误态是唯一权威面）`, s.notes === 0, sig(s));
  ok(`L3-d [${v.name}] 零 page error`, pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
  await shoot(page, `02-empty-upstream-failed__${v.name}.png`);
  await ctx.close();
}

// ══ L4 恢复后正常态（source=upstream）═════════════════════════════════
for (const v of VIEWS) {
  MODE = 'recovered';
  const { ctx, page } = await bootPage(v);
  await openPanel(page);
  const s = await panelState(page);
  ok(`L4-a [${v.name}] 恢复后行上屏`, s.rows >= ROWS.length, sig(s));
  ok(`L4-b [${v.name}] 恢复后无状态条、无错误态、无空态`, s.notes === 0 && s.errorBoxes === 0 && s.emptyBoxes === 0, sig(s));
  ok(`L4-c [${v.name}] 状态读数 = live`, s.syncState === 'live', sig(s));
  await shoot(page, `03-recovered__${v.name}.png`);
  await ctx.close();
}

// ══ L5 旧服务端（裸行数组）⇒ 向后兼容 ══════════════════════════════════
{
  MODE = 'legacy-array';
  const { ctx, page, pageErrors } = await bootPage(VIEWS[0]);
  await openPanel(page);
  const s = await panelState(page);
  ok('L5-a 裸数组 ⇒ 行照常上屏', s.rows >= ROWS.length, sig(s));
  ok('L5-b 裸数组 ⇒ 无状态条（无状态可读时不造状态）', s.notes === 0 && s.syncState === 'unknown', sig(s));
  ok('L5-c 裸数组 ⇒ 无错误态、无空态', s.errorBoxes === 0 && s.emptyBoxes === 0, sig(s));
  ok('L5-d 裸数组 ⇒ 零 page error', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
  await ctx.close();
}

await browser.close();
server.close();

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
