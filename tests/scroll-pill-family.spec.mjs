// scroll-pill-family.spec.mjs — 会话面浮条胶囊「一族三消费」单实现验收
// （作者令 2026-11-06 07:39 逐字：「我们消息框的回到底部的按钮不要自己造 要跟
//  新消息通知 搜索聊天记录跳转 使用同一套」）。
//
// 判据面：
//   S0  静态单实现：js/scrollPill.js 在、js/scrollBackPill.js 亡；web 树零
//       `scroll-back-pill` / `createScrollBackPill` / `nf-sbp-in`；`./scrollPill.js`
//       的 import 者恰为 utils.js / messages.js / searchReturnPill.js 三处；
//       `.scroll-new-pill {` 形态声明全站唯一一处（chat.css），`nf-pill-in`、
//       `@keyframes nf-pill-in` 各恰一处。
//   S1  主窗（1440×900 · light）：滚离 → 出现「回到底部」→ 注新消息 → 同**一节点**
//       换「↓ 1 条新消息」→ 点击 → 平滑（120ms 采样仍在中途）→ 贴底 → 隐藏；
//       读数：落位 = 输入区上缘 −12、水平居中（|dx|≤1）、浮层命中、28px 高。
//   S2  agent 弹窗（.flow-agent-modal）：同一枚胶囊在场 + 同形 + 点击回底。
//   S3  好友 / 群 / 设备（.fm-modal）：三面各一条在场 + 同形 + 点击回底。
//   S4  搜索回跳（.scroll-new-pill[data-nf-search-return]）：同形同落位；跳转落地
//       即占住**唯一**槽位（作者 2026-12-13 复审裁定：任意时刻最多 1 枚可见），
//       「回到底部」/「↓N 条未读」让位不并列；释放后槽位按既有规则交还。
//   S5  手机（375×812 / 390×844 独立交互层）：主窗 + 好友窗 + 搜索回跳三面在场；
//       每一面都要过三关 —— 视口内 / `document.elementFromPoint(胶囊中心)` 命中
//       胶囊自身或其子元素 / **真实坐标级点击** `page.mouse.click(cx,cy)` 生效
//       （严禁 `el.click()` 绕过遮挡）。z 序：↓N 与回到底部 = 25（手机层聊天根
//       在场时无 .live 页，#mobile-pages 容器 pointer-events:none 不拦），搜索
//       回跳 = 170（须压过页面容器 156）。
//   S6  同形判据：S1..S4 五处读数的计算样式关键项逐项相等（唯一允许差异
//       = z-index（手机抬层）已在 S5 单独立判据）。
//   S7  suppressReturn（真未读批 G1 门闩）× 搜索回跳：门闩在位时「回到底部」不得
//       被放出、不得误杀合法的搜索回跳胶囊、搜索胶囊独占唯一槽位、点击它释放槽位
//       时元件不得把「回到底部」提前放出、只有用户真实手势才解除门闩。
//   S8  手机 375×812 同一单槽判据：搜索落地后可见胶囊总数严格 === 1、计数档让位、
//       独占槽位 12（批 B 2026-12-13 返修后补的手机视口判据）。
//
// 手机面进聊天根 = 应用真实入口 `uiBridge.focusMobileChatDock`（navController.js:3461
// → openMobileChat）。改前假用 `#mobile-dock .dock-key[data-dock="chat"]`：dock 只有
// DOCK_ORDER 四栏，没有 chat 键 ⇒ click 恒被 count()===0 跳过，页面停在 .live 的
// 「消息」根页上，S5 量的是一枚被不透明消息页整层盖住的胶囊（hit:false 是量错）。
//
// 验红：本文件在 2026-11-05 的改前树上必然红 —— 那里「回到底部」是另一类
// `.scroll-back-pill`（右下定位 / --color-surface 实底 / nf-sbp-in / 无 transition），
// 形态声明在 chat.css 的第二段，S0 的存在性与 S1 的类名/底色/居中/动画四条
// 断言逐条落地为红（见批文档「验红证据」表）。
//
// Self-contained: route-intercepted static files + mocked REST/WS + fm_api_mock，
// 零后端零端口、不碰宿主实例 :6138。
// Run: node tests/scroll-pill-family.spec.mjs            （桌面四页）
//      VIEWS=desktop|mobile node tests/scroll-pill-family.spec.mjs

import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const SHOTS = join(ROOT, 'evidence', 'scroll-pill-family');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

const VIEWS = (process.env.VIEWS || 'desktop+mobile').split('+');

// WebKit 对 1 号不安全端口在网络层直接拒连 ⇒ 起一个零流量本地源（同
// search-return-pill.spec.mjs 的技法），全部请求仍由 page.route 拦截。
const ORIGIN = await new Promise((resolve) => {
  const srv = http.createServer((_req, res) => { res.writeHead(200); res.end('fixture-origin'); });
  srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}`));
});

const SID = 'spf-main-session';
const NODE_SID = 'flow-st-1';

// ── 主会话历史：40 条 user/ai 交替（撑出可滚列）─────────────────────────
function agentHistory() {
  const now = Date.now() - 4e6;
  const out = [];
  for (let i = 0; i < 40; i += 1) {
    const ai = i % 2 === 0;
    out.push({
      type: ai ? 'ai' : 'user',
      text: ai ? `第 ${i + 1} 条助手消息：撑出可滚消息列。` : `第 ${i + 1} 条用户消息：收到。`,
      timestamp: now + i * 10e3,
    });
  }
  return out;
}
const HIT = '胶囊夹具命中行 spf-hit-2f7';
function mainHistory() {
  const rows = agentHistory();
  rows[3] = { type: 'user', text: `${HIT} —— 搜索跳转目标行。`, timestamp: rows[3].timestamp };
  return rows;
}

// ── 好友/群/设备夹具（fm_api_mock，与 thread-ui-unify-shots.mjs 同形）────
const F_MAIN = { userId: 'u-f1', neblinkId: 'buddy1', name: '老友', avatarUrl: '', remark: '', bio: '', since: 1762000000000 };
const SELF_DEV = { id: 'dev-self', name: 'Mashiro-Mac', platform: 'macos', userDescription: '' };
const PEERS = [{ deviceId: 'dev-kai', deviceName: 'KAI', platform: 'windows', userDescription: '', online: true, lastSeen: Date.now() }];

function threadMsgs() {
  const NOW = Date.now();
  const out = [];
  for (let i = 1; i <= 40; i += 1) {
    out.push({
      id: i, senderId: i % 2 ? 'u-f1' : 'me', kind: 'text',
      body: `第 ${i} 条消息 —— 胶囊同族夹具（撑出滚轴）。`, createdAt: NOW - (40 - i) * 60e3,
    });
  }
  return out;
}
function fmSeed() {
  const msgs = threadMsgs();
  return {
    self: { userId: 'me', neblinkId: 'me@example.com', name: '我自己', avatarUrl: '', bio: '' },
    users: [], friends: [F_MAIN], incoming: [], outgoing: [],
    conversations: [
      { conversationId: 'c-f1', friend: { ...F_MAIN }, lastMessage: msgs[msgs.length - 1], unreadCount: 0 },
      { conversationId: 'g-1', kind: 'group', title: '项目群', memberCount: 2, myRole: 'owner', lastMessage: msgs[msgs.length - 1], unreadCount: 0 },
    ],
    messages: { 'c-f1': msgs, 'g-1': msgs },
    groups: [{ groupId: 'g-1', title: '项目群', role: 'owner', memberCount: 2, lastMessageId: 40, createdAt: 1762000000000, description: '', remark: '' }],
    groupInvites: [],
    groupMembers: {
      'g-1': [
        { userId: 'me', username: null, display_name: '我自己', avatar: null, role: 'owner', joinedAt: 0 },
        { userId: 'u-f1', username: null, display_name: '老友', avatar: null, role: 'member', joinedAt: 0 },
      ],
    },
    _now: Date.now(),
  };
}
function deviceHistory() {
  const NOW = Date.now();
  const out = [];
  for (let i = 1; i <= 24; i += 1) {
    out.push({ msgId: `d-${i}`, kind: 'text', direction: i % 2 ? 'in' : 'out', ts: NOW - (24 - i) * 60e3, text: `第 ${i} 条设备消息 —— 胶囊同族夹具。`, status: 'done' });
  }
  return out;
}

let lastWs = null;

async function bootPage(browser, { viewport, theme = 'light', touch = false }) {
  const context = await browser.newContext({ viewport, hasTouch: touch, colorScheme: theme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  // 「ResizeObserver loop completed with undelivered notifications.」是 Chromium 在同一帧内
  // 反复触发 ResizeObserver 回调时的自述告警（无栈、无副作用、不是应用异常）；弹层/胶囊
  // 进场的首次布局必现。判据要抓的是应用错误，故滤掉这一条（与 unread-jump.spec 同律）。
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ResizeObserver loop')) errors.push(`console: ${m.text()}`); });

  await page.addInitScript((seedJson) => {
    for (const ns of ['nebflow', 'neblink', 'stand']) {
      localStorage.setItem(`${ns}_token`, 'e2e-token');
      localStorage.setItem(`${ns}_locale`, 'zh-CN');
    }
    localStorage.setItem('stand_sw', '0');
    localStorage.setItem('fm_api_mock', '1');
    localStorage.setItem('fm_api_mock_seed', seedJson);
    localStorage.setItem('fm_api_mock_delay', '0');
  }, JSON.stringify(fmSeed()));

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/agents/Nebula/agent.json') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ name: 'Nebula', displayName: 'Nebula' }) });
    }
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
      }
      if (p === '/api/neblink/status') {
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ loggedIn: true, device: { ...SELF_DEV, avatarUrl: '', email: 'me@example.com', displayName: '我自己' }, peers: PEERS }),
        });
      }
      if (p === '/api/search/chat') {
        const q = url.searchParams.get('q') || '';
        const hits = mainHistory().map((m, ord) => ({ m, ord })).filter(({ m }) => (m.text || '').includes(q))
          .map(({ m, ord }) => ({ sid: SID, ord, kind: 'message', snippet: m.text, ts: m.timestamp, extra: { role: m.type === 'user' ? 'user' : 'ai' } }));
        // 索引快路的形状把关要求 `indexGeneration` 为字符串（chatSearch.runSearchIndex）：
        // 缺它 ⇒ 前端判「不是合法索引响应」并回落旧全扫 ⇒ 全扫走 HTTP 历史接口
        // （`GET /api/sessions/<id>/history`，下面是同名路由）——两处都缺就整组 S4 无结果。
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ hits, total: hits.length, indexGeneration: 'scroll-pill-family-fixture' }) });
      }
      if (/^\/api\/sessions\/[^/]+\/history$/.test(p)) {
        // 旧全扫路径的取数点（chatSearch.fetchHistory）：非 2xx 或 messages 非数组
        // ⇒ 前端抛 `malformed history payload` ⇒ 搜索面显示「搜索失败」。夹具必须答。
        const rows = mainHistory();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: rows, total: rows.length, latestApplied: true }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    lastWs = ws;
    const send = (o) => ws.send(JSON.stringify(o));
    const sendConfig = () => send({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {} });
    const sendSessions = () => send({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID });
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { send({ type: 'pong' }); return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if ((m.type === 'getHistory' || m.type === 'subscribeSession') && typeof m.beforeIndex !== 'number') {
        // 现行历史帧协议：`status:'ok'` + `requestId` 回显 + `pageFingerprint`
        // （旧夹具缺 requestId ⇒ 客户端当未追踪帧丢弃 ⇒ #chat 空白 ⇒ 整组 S1/S2 失去可滚内容）。
        const hist = mainHistory();
        send({
          type: 'historyPage',
          status: 'ok',
          sessionId: m.sessionId,
          messages: hist,
          hasMore: false,
          offset: 0,
          total: hist.length,
          ...(m.requestId ? { requestId: m.requestId } : {}),
          pageFingerprint: { total: hist.length, offset: 0, pageLen: hist.length, last: hist.length - 1, lastAt: hist[hist.length - 1].timestamp },
        });
      } else if (m.type === 'dropbox-get-history') {
        send({ type: 'dropbox-history', deviceId: m.deviceId, messages: deviceHistory() });
      }
    });
  });

  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('#chat', { timeout: 20000 });
  await page.waitForFunction(async (sid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === sid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 20000 });
  await page.waitForTimeout(600);
  // 手机层进聊天根（#main）：走应用**真实入口** `uiBridge.focusMobileChatDock`
  // （js/mobile/navController.js:3461 → openMobileChat；botMode/onboarding 同一入口）。
  // 改前用 `#mobile-dock .dock-key[data-dock="chat"]` —— dock 键只有 DOCK_ORDER 四栏
  // （messages/contacts/canvas/workbench），根本没有 chat 键 ⇒ 该 click 恒被 count()===0
  // 跳过，页面停在 .live 的「消息」根页（不透明全屏 z 156）上，S5 测的是一枚被消息页
  // 整层盖住的胶囊 —— 读数 hit:false 是量错，不是胶囊的缺陷。桌面无手机层，零命中。
  const mobile = await page.evaluate(() => document.body.classList.contains('mobile-layer'));
  if (mobile) {
    await page.evaluate(async () => {
      const s = await import('/js/state.js');
      s.uiBridge.focusMobileChatDock?.();
    });
    await page.waitForFunction(() => (window.__nfMobileNav?.top) === 'chat', null, { timeout: 15000 });
    await page.waitForTimeout(400);
  }
  await page.evaluate(() => { document.dispatchEvent(new Event('touchstart', { bubbles: true })); });
  return { page, context, errors };
}

// ── 读数腿（独立实现，不与组件同源）─────────────────────────────────────
const READ = `(sel, anchorSel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  const host = el.parentElement;
  const hr = host.getBoundingClientRect();
  const anchor = anchorSel ? document.querySelector(anchorSel) : null;
  const m = s.transform.match(/matrix\\(([^)]+)\\)/);
  const tx = m ? Number(m[1].split(',')[4]) : 0;
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const at = document.elementFromPoint(cx, cy);
  // 命中失败时的点名证据：该点上的前 5 层节点（tag/id/class/z/position/是否祖先）。
  // 「不被上层节点压住」这类判据必须能自证「压住它的是谁」，否则红读数只是一句 hit:false。
  const describe = (n) => (n ? {
    tag: n.tagName, id: n.id || null,
    cls: (typeof n.className === 'string' ? n.className : '').trim() || null,
    z: getComputedStyle(n).zIndex, pos: getComputedStyle(n).position,
    pe: getComputedStyle(n).pointerEvents,
    isPill: n === el || el.contains(n),
    rect: (() => { const b = n.getBoundingClientRect(); return { left: +b.left.toFixed(1), top: +b.top.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) }; })(),
  } : null);
  const stackAt = (document.elementsFromPoint(cx, cy) || []).slice(0, 5).map(describe);
  return {
    cls: el.className, text: (el.textContent || '').trim(), unread: el.dataset.unread,
    hidden: el.classList.contains('hidden'),
    rect: { w: +r.width.toFixed(2), h: +r.height.toFixed(2), left: +r.left.toFixed(2), top: +r.top.toFixed(2) },
    centerDx: +(((r.left + r.right) / 2) - ((hr.left + hr.right) / 2)).toFixed(2),
    gap: anchor ? +((anchor.getBoundingClientRect().top) - r.bottom).toFixed(2) : null,
    txRatio: r.width ? +(tx / r.width).toFixed(3) : null,
    inViewport: r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    hitSelf: at === el || !!(at && el.contains(at)),
    atCls: at ? ((at.className && String(at.className)) || at.tagName) : null,
    stackAt,
    style: {
      backgroundColor: s.backgroundColor, backgroundImage: s.backgroundImage,
      border: s.borderTopWidth + ' ' + s.borderTopStyle + ' ' + s.borderTopColor,
      borderRadius: s.borderRadius, boxShadow: s.boxShadow,
      backdropFilter: s.backdropFilter,
      color: s.color, fontSize: s.fontSize, fontWeight: s.fontWeight,
      lineHeight: s.lineHeight, letterSpacing: s.letterSpacing,
      padding: s.paddingTop + ' ' + s.paddingRight + ' ' + s.paddingBottom + ' ' + s.paddingLeft,
      height: s.height, position: s.position, display: s.display, gap: s.gap,
      animationName: s.animationName,
      transition: s.transitionProperty + ' ' + s.transitionDuration,
      zIndex: s.zIndex,
    },
  };
}`;

const op = (page, sel, anchorSel = null) => page.evaluate(
  ({ sel, anchorSel, readSrc }) => {
    // eslint-disable-next-line no-eval
    return eval(readSrc)(sel, anchorSel);
  }, { sel, anchorSel, readSrc: READ });

/** 稳定滚动量（连续两样本 scrollTop 差 ≤1）。 */
async function settleScroll(page, elSel, timeout = 4000) {
  const probe = () => page.evaluate((s) => document.querySelector(s).scrollTop, elSel);
  let last = await probe();
  const t0 = Date.now();
  for (;;) {
    await page.waitForTimeout(200);
    const cur = await probe();
    if (Math.abs(cur - last) <= 1) return cur;
    last = cur;
    if (Date.now() - t0 > timeout) return cur;
  }
}

const BASE = '#main > .scroll-new-pill:not([data-nf-search-return])';
const SR = '#main > .scroll-new-pill[data-nf-search-return="1"]';

/** 搜索 → 点首条结果 → 等「闪击落地 + 回跳胶囊在场」（S4 桌面 / S8 手机同一腿）。
 *  入口按交互层分叉：桌面 = 头部 `#search-btn`；手机层 = chrome 搜索浮钮
 *  （`#header` 在手机层不显示，`#search-btn` 因此点不到 —— chatChrome 的
 *  `.mh-chrome-btn[data-chrome="search"]` 才是手机层的唯一入口）。 */
async function searchJumpToHit(page) {
  const entry = await page.evaluate(() => (document.body.classList.contains('mobile-layer')
    ? '.mh-chrome-btn[data-chrome="search"]'
    : '#search-btn'));
  // 用 JS 点击而不是 Playwright 的可见性点击：手机层搜索浮钮在聊天页常驻但带
  // 淡出/遮挡态（`hidden` 属性由 canUseChatSearch 控制），几何腿要的是「打开搜索」，
  // 不是再考一遍按钮自身的可见性。两层的 click 监听都是 addEventListener('click')。
  await page.evaluate((sel) => document.querySelector(sel).click(), entry);
  await page.waitForSelector('#search-overlay.on', { timeout: 8000 });
  await page.fill('#search-keyword', HIT);
  await page.waitForSelector('#search-results .search-result', { timeout: 8000 }).catch(async (e) => {
    const dbg = await page.evaluate(() => ({
      results: (document.querySelector('#search-results') || {}).innerHTML?.slice(0, 300),
      status: Array.from(document.querySelectorAll('#search-overlay [class*=status], #search-status')).map((n) => n.textContent).join('|'),
    }));
    throw new Error(`search produced no rows: ${JSON.stringify(dbg)} (${e.message.split('\n')[0]})`);
  });
  await page.waitForTimeout(400);
  await page.locator('#search-results .search-result').first().click();
  await page.waitForFunction((kw) => {
    const el = document.querySelector('#chat .search-hit-flash');
    return !!el && el.textContent.includes(kw);
  }, HIT, { timeout: 15000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('#main [data-nf-search-return="1"]');
    return !!el && !el.classList.contains('hidden');
  }, undefined, { timeout: 8000 });
}

/** 同宿主胶囊的几何与可见性读数（独立实现，不与组件同源）。
 *  `srGapToAnchor` / `baseGapToAnchor` = 该枚底缘距输入区上缘（独占槽应恒为 12：
 *  单槽互斥下没有第二格、没有上抬）；`visibleTotal` = 全宿主可见胶囊总数
 *  （作者 2026-12-13 裁定：任意时刻严格 ≤ 1）。 */
const BOTH = `(baseSel, srSel, anchorSel) => {
  const q = (s) => document.querySelector(s);
  const vis = (el) => !!el && !el.classList.contains('hidden');
  const rect = (el) => (vis(el) ? el.getBoundingClientRect() : null);
  const base = rect(q(baseSel));
  const sr = rect(q(srSel));
  const anchor = q(anchorSel);
  const ar = anchor ? anchor.getBoundingClientRect() : null;
  const overlap = base && sr
    ? Math.max(0, Math.min(base.right, sr.right) - Math.max(base.left, sr.left))
      * Math.max(0, Math.min(base.bottom, sr.bottom) - Math.max(base.top, sr.top))
    : null;
  const box = (r) => (r ? { w: +r.width.toFixed(2), h: +r.height.toFixed(2), left: +r.left.toFixed(2), top: +r.top.toFixed(2), bottom: +r.bottom.toFixed(2) } : null);
  const baseEl = q(baseSel);
  return {
    baseVisible: !!base, srVisible: !!sr,
    baseRect: box(base), srRect: box(sr),
    baseText: baseEl ? (baseEl.textContent || '').trim() : null,
    baseUnread: baseEl ? baseEl.dataset.unread : null,
    overlapPx: overlap === null ? null : Math.round(overlap),
    gapPx: base && sr ? +(base.top - sr.bottom).toFixed(2) : null,
    baseGapToAnchor: base && ar ? +(ar.top - base.bottom).toFixed(2) : null,
    srGapToAnchor: sr && ar ? +(ar.top - sr.bottom).toFixed(2) : null,
    srHitSelf: (() => {
      const el = q(srSel);
      if (!sr || !el) return false;
      const at = document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height / 2);
      return at === el || !!(at && el.contains(at));
    })(),
    baseHitSelf: (() => {
      const el = q(baseSel);
      if (!base || !el) return false;
      const at = document.elementFromPoint(base.left + base.width / 2, base.top + base.height / 2);
      return at === el || !!(at && el.contains(at));
    })(),
    inViewport: [base, sr].every((r) => !r || (r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight)),
    // 单槽互斥（全宿主）：可见胶囊总数 + 基础槽可见枚数
    visibleTotal: [...document.querySelectorAll('#main > .scroll-new-pill')].filter(vis).length,
    baseVisibleCount: [...document.querySelectorAll('#main > .scroll-new-pill:not([data-nf-search-return])')]
      .filter((el) => !el.classList.contains('hidden')).length,
    distBottom: Math.round((() => { const c = q('#chat'); return c.scrollHeight - c.scrollTop - c.clientHeight; })()),
    srState: (q(srSel) || {}).dataset ? q(srSel).dataset.state : null,
  };
}`;

const both = (page, baseSel = BASE, srSel = SR, anchorSel = '#input-area') => page.evaluate(
  ({ baseSel, srSel, anchorSel, src }) => {
    // eslint-disable-next-line no-eval
    return eval(src)(baseSel, srSel, anchorSel);
  }, { baseSel, srSel, anchorSel, src: BOTH });

/** 胶囊中心的命中读数（点上的最上层节点是谁）。 */
const hitAt = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const at = document.elementFromPoint(cx, cy);
  return {
    cx: +cx.toFixed(1), cy: +cy.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1),
    inViewport: r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    hitSelf: at === el || !!(at && el.contains(at)),
    atCls: at ? (String(at.className || '') || at.tagName) : null,
  };
}, sel);

/**
 * **真实坐标级点击**（作者令：严禁 `el.click()` 绕过遮挡）。
 * 先在胶囊中心做 elementFromPoint 命中读数 —— 落点不在胶囊（或其子元素）上就
 * 立刻抛错（说明它被上层节点压住，鼠标根本点不到）；命中自证后才发真实指针
 * 事件 `page.mouse.click(cx, cy)`，走浏览器完整命中链与冒泡。
 * @returns {Promise<{cx:number, cy:number}>} 实际点击坐标（供证据抄录）
 */
async function clickPillAt(page, sel) {
  const h = await hitAt(page, sel);
  if (!h) throw new Error(`clickPillAt: 无胶囊 ${sel}`);
  if (!h.inViewport || !h.hitSelf) {
    throw new Error(`clickPillAt: 命中被判给上层节点 ${sel} → ${JSON.stringify(h)}（拒绝用 el.click() 兜底）`);
  }
  await page.mouse.click(h.cx, h.cy);
  return h;
}

/**
 * 实拍前置断言（作者令：禁止产出空白整页退回图）。
 * 两个条件同时成立才允许截图：① 目标元素可见且可视尺寸非零；② 该元素中心点上
 * 的命中节点仍在其宿主子树内（= 该面真在场、没被别的页面整层盖住）。
 * 默认目标 = `#chat`、宿主 = `#main`（手机层主会话面）；好友窗传 `.fm-modal` 自证。
 * 不成立直接抛错，绝不再拍一张「别的页」冒充证据。
 */
async function assertShootable(page, sel = '#chat', hostSel = '#main') {
  const r = await page.evaluate(({ sel, hostSel }) => {
    const target = document.querySelector(sel);
    const host = document.querySelector(hostSel);
    if (!target) return { ok: false, why: `${sel} 缺件` };
    if (!host) return { ok: false, why: `${hostSel} 缺件` };
    const c = getComputedStyle(target);
    const b = target.getBoundingClientRect();
    const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return {
      ok: c.display !== 'none' && c.visibility === 'visible' && b.width > 0 && b.height > 0
        && !!at && (at === host || host.contains(at)),
      w: +b.width.toFixed(1), h: +b.height.toFixed(1),
      display: c.display, visibility: c.visibility,
      atCls: at ? (String(at.className || '') || at.tagName) : null,
    };
  }, { sel, hostSel });
  if (!r.ok) throw new Error(`实拍前置不成立（${sel} 不可拍/被整层盖住）：${JSON.stringify(r)}`);
  return r;
}

let total = 0, passed = 0;
const groups = [];
function check(group, name, cond, extra = '') {
  total += 1; if (cond) passed += 1;
  else { const g = groups.find((x) => x.name === group); if (g) g.fails.push(name); }
  console.log(`${cond ? 'PASS' : 'FAIL'}  [${group}] ${name}${extra ? '  — ' + extra : ''}`);
}

/** 同形判据：关键项逐项相等（z-index 单列，手机抬层另有判据）。 */
const STYLE_KEYS = ['backgroundColor', 'backgroundImage', 'border', 'borderRadius', 'boxShadow',
  'backdropFilter', 'color', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing',
  'padding', 'height', 'position', 'display', 'gap', 'animationName', 'transition'];
function styleDiff(ref, cur) {
  const out = {};
  if (!ref || !cur) return out;   // 单面跑测（VIEWS=mobile|desktop）基准缺位 ⇒ 不比较、不崩
  for (const k of STYLE_KEYS) if (ref.style[k] !== cur.style[k]) out[k] = [ref.style[k], cur.style[k]];
  return out;
}

// ════════════════════════════════════════════════════════════════════════
// S0 — 静态单实现判据（零浏览器）
// ════════════════════════════════════════════════════════════════════════
function walkWeb(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkWeb(p, out);
    else if (/\.(js|css)$/.test(e.name)) out.push(p);
  }
  return out;
}
{
  groups.push({ name: 'S0-static', fails: [] });
  const files = walkWeb(WEB);
  // 判据只扫**代码面**：注释里的「已收编」墓碑（仓内既有留痕惯例）不算复活。
  const stripComments = (src, ext) => (ext === '.css'
    ? src.replace(/\/\*[\s\S]*?\*\//g, '')
    : src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/[^\n]*/gm, '').replace(/\s\/\/[^\n]*/g, ''));
  const hits = [];
  for (const f of files) {
    const src = stripComments(readFileSync(f, 'utf8'), extname(f));
    if (/scroll-back-pill|createScrollBackPill|nf-sbp-in/.test(src)) hits.push(f.replace(ROOT + '/', ''));
  }
  check('S0-static', '唯一实现件 js/scrollPill.js 在册', existsSync(join(WEB, 'js', 'scrollPill.js')));
  check('S0-static', '新造件 js/scrollBackPill.js 已整件退役（无空壳）', !existsSync(join(WEB, 'js', 'scrollBackPill.js')));
  check('S0-static', 'web 树零 scroll-back-pill / createScrollBackPill / nf-sbp-in', hits.length === 0, hits.join(', '));

  const importers = files.filter((f) => /from '\.\/scrollPill\.js'|from '\.\.\/scrollPill\.js'/.test(readFileSync(f, 'utf8')))
    // 跨平台：Windows 的 walkWeb 产出反斜杠路径 ⇒ 先归一再取 js/ 之后的相对名
    // （改前 `f.replace(WEB + '/js/', '')` 在本机恒等于绝对路径 ⇒ 本 check 恒红）。
    .map((f) => f.replace(/\\/g, '/').replace(/^.*\/js\//, '')).sort();
  // 断言改动（真未读批 2026-12-12，逐条理由）：期望集合补入 askDialog.js —— 它在
  // 「胶囊单实现」批之后新增了消费面（AskUser 卡片的回底胶囊），本用例的判据是
  // 「消费面可枚举、且不新造形态」，不是「恰好三处」。唯一实现件仍只有
  // js/scrollPill.js 一枚（上一条 check 已守）。
  check('S0-static', 'scrollPill.js 的消费面恰为 utils / messages / searchReturnPill / askDialog 四处',
    importers.join(',') === 'askDialog.js,messages.js,searchReturnPill.js,utils.js', importers.join(','));

  const chatCss = readFileSync(join(WEB, 'css', 'chat.css'), 'utf8');
  const declBlocks = (chatCss.match(/^\.scroll-new-pill\s*\{/gm) || []).length;
  check('S0-static', '形态声明 .scroll-new-pill{} 全站唯一一处（chat.css）', declBlocks === 1, `blocks=${declBlocks}`);
  check('S0-static', '进场动效 nf-pill-in 唯一一处定义/引用',
    (chatCss.match(/@keyframes nf-pill-in\s*\{/g) || []).length === 1
    && (chatCss.match(/animation:\s*nf-pill-in/g) || []).length === 1);
}

const REF = { name: 'reference' };   // S1 主窗基准读数（S6 同形判据的参照）

// ════════════════════════════════════════════════════════════════════════
const browser = await chromium.launch({ headless: process.env.HEADLESS !== '0' });
mkdirSync(SHOTS, { recursive: true });

try {
  if (VIEWS.includes('desktop')) {
    // ── S1 主窗（1440×900 · light）+ S2 agent 弹窗 ──────────────────────
    {
      groups.push({ name: 'S1-main', fails: [] }, { name: 'S2-agent', fails: [] });
      const { page, context, errors } = await bootPage(browser, { viewport: { width: 1440, height: 900 }, theme: 'light' });
      try {
        const chat = '#chat';
        const max = await page.evaluate((s) => { const e = document.querySelector(s); return e.scrollHeight - e.clientHeight; }, chat);
        check('S1-main', '主窗可滚（夹具撑出一屏以上）', max > 600, `max=${Math.round(max)}`);
        // ① 未贴底：钉底后上翻 420px（> SHOW_AFTER_PX 320）
        await page.evaluate((s) => {
          const e = document.querySelector(s);
          e.scrollTop = Math.max(0, e.scrollHeight - e.clientHeight - 420);
          e.dispatchEvent(new Event('scroll'));
        }, chat);
        await page.waitForTimeout(260);
        let base = await op(page, BASE, '#input-area');
        check('S1-main', '滚离 420px ⇒ 胶囊在场（无未读也是这一枚）', !!base && !base.hidden, base && JSON.stringify({ cls: base.cls, text: base.text }));
        check('S1-main', '文案 = 回到底部', !!base && base.text === '回到底部', base && base.text);
        check('S1-main', '类名族 = .scroll-new-pill（与通知/搜索同一枚）',
          !!base && base.cls.split(/\s+/).includes('scroll-new-pill'), base && base.cls);
        check('S1-main', '落位 = #input-area 上缘 −12px', !!base && Math.abs(base.gap - 12) <= 2, base && `gap=${base.gap}`);
        check('S1-main', '水平居中（translateX(-50%)：tx/宽 = −0.5，|dx|≤0.5）',
          !!base && Math.abs(base.txRatio + 0.5) <= 0.02 && Math.abs(base.centerDx) <= 0.5,
          base && `txRatio=${base.txRatio} dx=${base.centerDx}`);
        check('S1-main', '浮层三连（有面积 / 视口内 / elementFromPoint 命中）',
          !!base && base.rect.w > 40 && base.rect.h === 28 && base.inViewport && base.hitSelf,
          base && JSON.stringify(base.rect));
        await page.screenshot({ path: join(SHOTS, 's1-main-backtobottom-1440-light.png') });

        // ② 离底期间到达真实新消息 ⇒ **同一节点**换计数文案
        await page.evaluate(() => {
          const el = document.querySelector('#main > .scroll-new-pill:not([data-nf-search-return])');
          if (el) el.dataset.nfProbe = 'same-node';
        });
        await page.evaluate(() => {
          const chatEl = document.querySelector('#chat');
          const row = document.createElement('div');
          row.className = 'row user';
          row.innerHTML = '<div class="bubble user">离底期间到达的新消息</div>';
          chatEl.appendChild(row);
        });
        await page.waitForTimeout(320);
        const own = await op(page, BASE, '#input-area');
        check('S1-main', '本机 user 不计入新消息', !!own && own.unread === '0', own && JSON.stringify({ text: own.text, unread: own.unread }));
        await page.evaluate(() => {
          const row = document.createElement('div');
          row.className = 'row ai';
          row.textContent = '离底期间到达的助手消息';
          document.querySelector('#chat').appendChild(row);
        });
        await page.waitForTimeout(320);
        const unread = await op(page, BASE, '#input-area');
        check('S1-main', '新消息 ⇒ 同节点换「↓ 1 条新消息」（data-unread=1）',
          !!unread && unread.text.includes('1') && unread.unread === '1', unread && JSON.stringify({ text: unread.text, unread: unread.unread }));
        await page.evaluate(() => document.querySelector('#chat > .row.ai:last-child').remove());
        await page.waitForTimeout(100);
        const removed = await op(page, BASE, '#input-area');
        check('S1-main', '撤回未读助手行回退计数', !!removed && removed.unread === '0', removed && JSON.stringify({ text: removed.text, unread: removed.unread }));
        await page.evaluate(() => {
          const row = document.createElement('div'); row.className = 'row ai'; row.textContent = '另一条助手消息';
          document.querySelector('#chat').appendChild(row);
        });
        await page.waitForTimeout(100);
        check('S1-main', '同形：计数档与「回到底部」档样式逐项相等', !!base && !!unread && Object.keys(styleDiff(base, unread)).length === 0,
          base && unread && JSON.stringify(styleDiff(base, unread)));
        REF.main = base;
        await page.screenshot({ path: join(SHOTS, 's1-main-unread-1440-light.png') });

        // ③ 点击 ⇒ 平滑（120ms 仍在中途）⇒ 贴底 ⇒ 隐藏
        await page.click(BASE, { force: true });
        await page.waitForTimeout(120);
        const mid = await page.evaluate((s) => Math.round((() => { const e = document.querySelector(s); return e.scrollHeight - e.clientHeight - e.scrollTop; })()), chat);
        const end = await settleScroll(page, chat);
        const endState = await page.evaluate((s) => {
          const e = document.querySelector(s);
          return { dist: Math.round(e.scrollHeight - e.scrollTop - e.clientHeight) };
        }, chat);
        const gone = await page.evaluate((s) => {
          const el = document.querySelector(s); return !el || el.classList.contains('hidden');
        }, BASE);
        check('S1-main', '点击 = 平滑滚动（120ms 采样距底 ' + mid + 'px，仍未到位）', mid > 2, `mid=${mid}`);
        check('S1-main', '点击后贴底（距底 ≤44）', endState.dist <= 44, `dist=${endState.dist} scrollTop=${Math.round(end)}`);
        check('S1-main', '贴底后胶囊隐藏（两腿同时收敛）', gone);

        // ── S2 agent 弹窗：同一工厂、同一枚 ──
        await page.evaluate(async () => {
          const m = await import('/js/flowAgentPopup.js');
          m.openStepPopup('st-1', 'node-a', 'Nebula', 'flow-demo', 'flow-st-1');
        });
        await page.waitForSelector('.flow-agent-modal .flow-agent-chat .row', { timeout: 15000 });
        await page.waitForTimeout(600);
        const popChat = '.flow-agent-modal .flow-agent-chat';
        // 真实用户意图信号先解除进场落底武装窗（settleBottom），否则一次性钉底
        // 会把合成滚动拉回底部、胶囊永远不出现（harness 同法，见
        // tests/thread-ui-unify-shots.mjs openFace）。
        await page.evaluate((s) => {
          const e = document.querySelector(s);
          e.dispatchEvent(new WheelEvent('wheel', { deltaY: -160, bubbles: true }));
        }, popChat);
        await page.evaluate(() => { document.dispatchEvent(new Event('touchstart', { bubbles: true })); });
        await page.waitForTimeout(200);
        await page.evaluate((s) => {
          const e = document.querySelector(s);
          e.scrollTop = Math.max(0, e.scrollHeight - e.clientHeight - 420);
          e.dispatchEvent(new Event('scroll'));
        }, popChat);
        await page.waitForTimeout(260);
        console.log('[diag-agent]', JSON.stringify(await page.evaluate(() => {
          const c = document.querySelector('.flow-agent-modal .flow-agent-chat');
          const modal = document.querySelector('.flow-agent-modal');
          const pill = document.querySelector('.flow-agent-modal > .scroll-new-pill');
          return {
            rows: c ? c.querySelectorAll('.row').length : -1,
            sh: c ? c.scrollHeight : -1, ch: c ? c.clientHeight : -1, st: c ? Math.round(c.scrollTop) : -1,
            modalDisp: modal ? getComputedStyle(modal).display : 'none',
            modalRect: modal ? modal.getBoundingClientRect().toJSON() : null,
            pillCls: pill ? pill.className : null,
            pillParentIsModal: pill ? pill.parentElement === modal : null,
          };
        })));
        const pop = await op(page, '.flow-agent-modal > .scroll-new-pill', '.flow-agent-modal .flow-agent-footer');
        check('S2-agent', 'agent 弹窗滚离 ⇒ 同一枚胶囊在场', !!pop && !pop.hidden, pop && pop.cls);
        check('S2-agent', '落位 = footer 上缘 −12px', !!pop && Math.abs(pop.gap - 12) <= 2, pop && `gap=${pop.gap}`);
        check('S2-agent', '水平居中（|dx|≤0.5）', !!pop && Math.abs(pop.centerDx) <= 0.5, pop && `dx=${pop.centerDx}`);
        check('S2-agent', '与主窗同形（计算样式关键项逐项相等）',
          !!pop && !!REF.main && Object.keys(styleDiff(REF.main, pop)).length === 0,
          pop && REF.main && JSON.stringify(styleDiff(REF.main, pop)));
        REF.agent = pop;
        await page.screenshot({ path: join(SHOTS, 's2-agent-1440-light.png') });
        await page.click('.flow-agent-modal > .scroll-new-pill', { force: true });
        await page.waitForTimeout(900);
        const popGone = await page.evaluate(() => {
          const el = document.querySelector('.flow-agent-modal > .scroll-new-pill');
          return !el || el.classList.contains('hidden');
        });
        const popDist = await page.evaluate((s) => { const e = document.querySelector(s); return Math.round(e.scrollHeight - e.scrollTop - e.clientHeight); }, popChat);
        check('S2-agent', '点击 ⇒ 贴底 + 隐藏', popGone && popDist <= 44, `dist=${popDist}`);
        check('S1-main', '零 console error', errors.length === 0, errors.slice(0, 3).join(' | '));
      } finally { await context.close(); }
    }

    // ── S3 好友 / 群 / 设备（.fm-modal）────────────────────────────────
    {
      groups.push({ name: 'S3-fm', fails: [] });
      const { page, context, errors } = await bootPage(browser, { viewport: { width: 1440, height: 900 }, theme: 'light' });
      try {
        for (const face of ['friend', 'group', 'device']) {
          if (face === 'friend') {
            await page.evaluate(async () => { const m = await import('/js/messages.js'); await m.openConversation('c-f1', null); });
          } else if (face === 'group') {
            await page.evaluate(async () => { const m = await import('/js/messages.js'); await m.openConversation('g-1', null); });
          } else {
            await page.evaluate(async () => {
              const m = await import('/js/messages.js');
              m.openDeviceChat({ deviceId: 'dev-kai', deviceName: 'KAI', platform: 'windows', online: true });
            });
            await page.waitForTimeout(300);
            lastWs?.send(JSON.stringify({ type: 'dropbox-history', deviceId: 'dev-kai', messages: deviceHistory() }));
          }
          await page.waitForSelector('.fm-modal .fm-flow .fm-msg, .fm-modal .fm-flow .row', { timeout: 15000 });
          await page.waitForTimeout(700);
          await page.mouse.move(4, 4);   // 指针移开：hover 档底 α=.62 ≠ 静息 α=.55（判据只比静息态）
          await page.evaluate(() => { document.dispatchEvent(new Event('touchstart', { bubbles: true })); });
          await page.evaluate(() => {
            const flow = document.querySelector('.fm-modal .fm-flow');
            flow.scrollTop = Math.max(0, flow.scrollHeight - flow.clientHeight - 420);
            flow.dispatchEvent(new Event('scroll'));
          });
          await page.waitForTimeout(280);
          const p = await op(page, '.fm-modal > .scroll-new-pill', '.fm-modal .fm-input-bar');
          check('S3-fm', `${face}：滚离 ⇒ 同一枚胶囊在场`, !!p && !p.hidden, p && p.cls);
          check('S3-fm', `${face}：落位 = 输入条上缘 −12px`, !!p && Math.abs(p.gap - 12) <= 2, p && `gap=${p.gap}`);
          check('S3-fm', `${face}：与主窗同形（逐项相等）`,
            !!p && !!REF.main && Object.keys(styleDiff(REF.main, p)).length === 0,
            p && REF.main && JSON.stringify(styleDiff(REF.main, p)));
          REF[face] = p;
          await page.screenshot({ path: join(SHOTS, `s3-${face}-1440-light.png`) });
          await page.click('.fm-modal > .scroll-new-pill', { force: true });
          await page.waitForTimeout(900);
          const res = await page.evaluate(() => {
            const flow = document.querySelector('.fm-modal .fm-flow');
            const pill = document.querySelector('.fm-modal > .scroll-new-pill');
            return {
              gone: !pill || pill.classList.contains('hidden'),
              dist: Math.round(flow.scrollHeight - flow.scrollTop - flow.clientHeight),
            };
          });
          check('S3-fm', `${face}：点击 ⇒ 贴底 + 隐藏`, res.gone && res.dist <= 44, `dist=${res.dist}`);
          await page.evaluate(async () => { const m = await import('/js/messages.js'); m.closeChat(); });
          await page.waitForTimeout(400);
        }
        check('S3-fm', '零 console error', errors.length === 0, errors.slice(0, 3).join(' | '));
      } finally { await context.close(); }
    }

    // ── S4 搜索回跳（同族第三个消费）+ 单槽判据 ────────────────────────────
    {
      groups.push({ name: 'S4-search', fails: [] });
      const { page, context, errors } = await bootPage(browser, { viewport: { width: 1440, height: 900 }, theme: 'light' });
      try {
        await searchJumpToHit(page);
        await settleScroll(page, '#chat');
        const sr = await op(page, SR, '#input-area');
        check('S4-search', '搜索回跳胶囊 = 同一类名族', !!sr && sr.cls.split(/\s+/).includes('scroll-new-pill'), sr && sr.cls);
        check('S4-search', '文案 = 回到跳转前位置', !!sr && sr.text === '回到跳转前位置', sr && sr.text);
        check('S4-search', '与主窗同形（逐项相等）',
          !!sr && !!REF.main && Object.keys(styleDiff(REF.main, sr)).length === 0,
          sr && REF.main && JSON.stringify(styleDiff(REF.main, sr)));
        check('S4-search', '水平居中（|dx|≤0.5）+ 浮层命中', !!sr && Math.abs(sr.centerDx) <= 0.5 && sr.hitSelf, sr && `dx=${sr.centerDx} hit=${sr.hitSelf}`);
        REF.search = sr;
        await page.screenshot({ path: join(SHOTS, 's4-search-1440-light.png') });

        // 单槽（作者 2026-12-13 复审裁定）：搜索落地后**离底期间到达真实新消息**——
        // 计数档想上位必须让位给「回到跳转前位置」，两者绝不两行并存。
        // 触发腿 = 追加一条真实新消息（**不滚**：搜索胶囊遇用户滚离即隐）。
        await page.mouse.move(4, 4);
        await page.evaluate(() => {
          const chatEl = document.querySelector('#chat');
          const row = document.createElement('div');
          row.className = 'row ai';
          row.innerHTML = '<div class="bubble ai">单槽态：离底期间到达的新消息</div>';
          chatEl.appendChild(row);
        });
        await page.waitForTimeout(400);
        const coexist = await both(page);
        check('S4-search', '搜索落地后：回到跳转前位置在场（srVisible === true）',
          coexist.srVisible === true, JSON.stringify({ srVisible: coexist.srVisible, srState: coexist.srState }));
        check('S4-search', '同族另一枚让位：baseVisible === false（计数档不抢槽）',
          coexist.baseVisible === false, JSON.stringify({ baseVisible: coexist.baseVisible, baseText: coexist.baseText, baseUnread: coexist.baseUnread }));
        check('S4-search', '全宿主可见胶囊总数严格 === 1（绝无两行）',
          coexist.visibleTotal === 1, `visibleTotal=${coexist.visibleTotal}`);
        check('S4-search', '独占唯一槽位：底缘距输入区 = 12（无第二格、无上抬）',
          Math.abs(coexist.srGapToAnchor - 12) <= 2 && coexist.overlapPx === null,
          JSON.stringify({ srGap: coexist.srGapToAnchor, baseGap: coexist.baseGapToAnchor }));
        await page.screenshot({ path: join(SHOTS, 's4-single-slot-1440-light.png') });

        // 释放：用户主动滚离 ⇒ 搜索胶囊按自身语义退出，唯一槽位交还基础胶囊
        // （计数档 ↓N 仍在位），且交还后**仍然只有 1 枚**。
        await page.evaluate(() => {
          document.querySelector('#chat').dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
        });
        await page.waitForTimeout(450);
        const released = await both(page);
        check('S4-search', '释放搜索回跳（用户滚离）⇒ 搜索胶囊退出',
          released.srVisible === false, JSON.stringify({ srVisible: released.srVisible }));
        check('S4-search', '释放后槽位交还基础胶囊（计数档在位）且总数仍严格 === 1',
          released.baseVisible === true && Number(released.baseUnread) >= 1 && released.visibleTotal === 1,
          JSON.stringify({ baseVisible: released.baseVisible, baseUnread: released.baseUnread, baseGap: released.baseGapToAnchor, visibleTotal: released.visibleTotal }));
        check('S4-search', '零 console error', errors.length === 0, errors.slice(0, 3).join(' | '));
      } finally { await context.close(); }
    }

    // ── S7 suppressReturn × 搜索回跳（批 B 回归：门闩与单槽互斥的交互）──────
    // 作者令口径（真未读批 G1）：「点击未读胶囊之后不得原地变脸成回到底部」。
    // 本组把这条门闩与搜索回跳放在同一条时间线上实测四件事：
    //   ① 门闩在位时「回到底部」不被放出（而 320px 规则本来会放）；
    //   ② 门闩不误杀合法的搜索回跳胶囊；
    //   ③ 门闩期间基础槽为空 ⇒ 搜索胶囊独占槽位（gap 12，无幻影上抬）；
    //   ④ 只有用户真实手势解除门闩 ⇒ 「回到底部」回来、搜索胶囊按自己的语义隐去。
    {
      groups.push({ name: 'S7-suppress', fails: [] });
      const { page, context, errors } = await bootPage(browser, { viewport: { width: 1440, height: 900 }, theme: 'light' });
      try {
        // ① 离底 + 一批真实助手行（远离底部，且高到「跳到最早未读顶部」后仍距底 >320）
        await page.evaluate(() => {
          const e = document.querySelector('#chat');
          e.scrollTop = Math.max(0, e.scrollHeight - e.clientHeight - 420);
          e.dispatchEvent(new Event('scroll'));
        });
        await page.waitForTimeout(260);
        await page.evaluate(() => {
          const chatEl = document.querySelector('#chat');
          // 行数按「跳到最早未读行顶部后仍距底 > 320px」定：着陆点在首条未读行顶部，
          // 其余未读行与底部垫层就是剩余距底量（本夹具单行 ≈50px，24 行 ≈1200px）。
          for (let i = 1; i <= 24; i += 1) {
            const row = document.createElement('div');
            row.className = 'row ai';
            row.innerHTML = `<div class="bubble ai">未读池行 ${i}：一条把未读池和距底距离一起撑高的助手消息，占两行。</div>`;
            chatEl.appendChild(row);
          }
        });
        await page.waitForTimeout(600);
        const seeded = await op(page, BASE, '#input-area');
        check('S7-suppress', '离底期间到达真实消息 ⇒ 计数档在场（未读胶囊）',
          !!seeded && !seeded.hidden && Number(seeded.unread) >= 1,
          seeded && JSON.stringify({ text: seeded.text, unread: seeded.unread }));

        // ② 点击未读胶囊 = 生产门闩路径（jumpToFirstUnreadRow ⇒ suppressReturn=true）
        await page.click(BASE, { force: true });
        await page.waitForTimeout(800);
        const latched = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          const chat = document.querySelector('#chat');
          return {
            hidden: !el || el.classList.contains('hidden'),
            unread: el ? el.dataset.unread : null,
            text: el ? el.textContent : null,
            dist: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
          };
        }, BASE);
        check('S7-suppress', '前置：点击后距底仍 >320px（320px 规则本来会放出「回到底部」）',
          latched.dist > 320, `dist=${latched.dist}`);
        check('S7-suppress', '点击未读胶囊后：计数清零且「回到底部」未被放出（suppressReturn 门闩）',
          latched.hidden && latched.unread === '0', JSON.stringify(latched));

        // ③ 门闩在位时做一次搜索跳转：合法的搜索回跳胶囊必须占住唯一槽位
        await searchJumpToHit(page);
        await settleScroll(page, '#chat');
        const srAlone = await both(page);
        check('S7-suppress', '门闩不误杀合法搜索回跳：搜索胶囊在场（state=anchor）',
          srAlone.srVisible && srAlone.srState === 'anchor', JSON.stringify({ srVisible: srAlone.srVisible, state: srAlone.srState }));
        check('S7-suppress', '门闩未被程序化跳转释放：基础槽仍空（无「回到底部」）',
          srAlone.baseVisible === false && srAlone.baseVisibleCount === 0,
          JSON.stringify({ baseVisible: srAlone.baseVisible, baseVisibleCount: srAlone.baseVisibleCount }));
        check('S7-suppress', '搜索胶囊独占唯一槽位（底缘距输入区 12）且总数严格 === 1',
          Math.abs(srAlone.srGapToAnchor - 12) <= 2 && srAlone.visibleTotal === 1,
          JSON.stringify({ srGap: srAlone.srGapToAnchor, visibleTotal: srAlone.visibleTotal }));
        await page.screenshot({ path: join(SHOTS, 's7-latched-search-1440-light.png') });

        // ④ 点击「回到跳转前位置」释放槽位（不是用户滚动）：门闩仍在位 ⇒ 元件把槽位
        //    还回去时**不得**把「回到底部」提前放出来（recheck 必须重放消费方的门闩，
        //    不能用空参把它缺省成放行）。
        await page.click(SR, { force: true });
        await page.waitForTimeout(500);
        const afterClick = await both(page);
        check('S7-suppress', '前置：点击回位后距底仍 >320px（放行的话会出「回到底部」）',
          afterClick.distBottom > 320, `dist=${afterClick.distBottom}`);
        check('S7-suppress', '点击「回到跳转前位置」⇒ 搜索胶囊退出，且「回到底部」未被错误放出',
          afterClick.srVisible === false && afterClick.baseVisible === false && afterClick.visibleTotal === 0,
          JSON.stringify({ srVisible: afterClick.srVisible, baseVisible: afterClick.baseVisible, visibleTotal: afterClick.visibleTotal }));

        // ⑤ 用户真实手势才是解除腿：门闩解除 ⇒「回到底部」回来（仍只有 1 枚）
        await page.mouse.move(4, 4);
        await page.evaluate(() => {
          document.querySelector('#chat').dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
        });
        await page.waitForTimeout(400);
        const released = await both(page);
        check('S7-suppress', '用户真实滚动解除门闩 ⇒「回到底部」按 320px 规则回来',
          released.baseVisible && released.baseVisibleCount === 1 && Math.abs(released.baseGapToAnchor - 12) <= 2,
          JSON.stringify({ baseVisible: released.baseVisible, baseGap: released.baseGapToAnchor, dist: released.distBottom }));
        check('S7-suppress', '同一次手势下搜索胶囊按自身语义隐去，且总数严格 === 1',
          released.srVisible === false && released.visibleTotal === 1,
          JSON.stringify({ srVisible: released.srVisible, visibleTotal: released.visibleTotal }));
        check('S7-suppress', '零 console error', errors.length === 0, errors.slice(0, 3).join(' | '));
      } finally { await context.close(); }
    }
  }

  if (VIEWS.includes('mobile')) {
    // ── S5 手机 375×812 独立交互层 ────────────────────────────────────
    {
      groups.push({ name: 'S5-mobile', fails: [] });
      const { page, context, errors } = await bootPage(browser, { viewport: { width: 375, height: 812 }, theme: 'light', touch: true });
      try {
        check('S5-mobile', '独立交互层已激活（body.mobile-layer）', await page.evaluate(() => document.body.classList.contains('mobile-layer')));
        await page.evaluate(() => {
          const chatEl = document.querySelector('#chat');
          chatEl.scrollTop = Math.max(0, chatEl.scrollHeight - chatEl.clientHeight - 420);
          chatEl.dispatchEvent(new Event('scroll'));
        });
        await page.waitForTimeout(300);
        const m = await op(page, BASE, '#input-area');
        console.log('[diag-mobile-main]', JSON.stringify(await page.evaluate(() => ({
          top: window.__nfMobileNav?.top,
          live: [...document.querySelectorAll('#mobile-pages > .mobile-page.live')].map((p) => p.dataset.page),
          body: document.body.className,
          main: getComputedStyle(document.getElementById('main')).zIndex,
          pagesCtr: getComputedStyle(document.getElementById('mobile-pages')).zIndex,
        }))));
        check('S5-mobile', '主窗滚离 ⇒ 同一枚胶囊在场', !!m && !m.hidden, m && m.cls);
        // 命中失败时把「谁压在上面」一并报出来（红点定位面；本组红不是本批范围）。
        if (m && !m.hitSelf) {
          console.log('[diag-mobile-hit]', JSON.stringify(await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            const r = el.getBoundingClientRect();
            const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            const chain = [];
            for (let n = at; n && n !== document.body; n = n.parentElement) chain.push(n.tagName + (n.id ? `#${n.id}` : '') + (n.className && String(n.className) ? `.${String(n.className).trim().split(/\s+/).join('.')}` : ''));
            return { at: chain.slice(0, 6), atRect: at ? at.getBoundingClientRect().toJSON() : null };
          }, BASE)));
        }
        check('S5-mobile', '375 视口内 + 浮层命中（聊天根在场时不被 dock 页压住）',
          !!m && m.inViewport && m.hitSelf && m.style.zIndex === '25',
          m && JSON.stringify({ inViewport: m.inViewport, hit: m.hitSelf, at: m.atCls, z: m.style.zIndex, stack: m.hitSelf ? undefined : m.stackAt }));
        check('S5-mobile', '落位 = 输入区上缘 −12 + 水平居中（|dx|≤0.5）', !!m && Math.abs(m.gap - 12) <= 2 && Math.abs(m.centerDx) <= 0.5, m && `gap=${m.gap} dx=${m.centerDx}`);
        check('S5-mobile', '与桌面同形（除 z-index 外的关键项逐项相等）',
          !!m && !!REF.main && Object.keys(styleDiff(REF.main, m)).length === 0,
          m && REF.main && JSON.stringify(styleDiff(REF.main, m)));
        REF.mobile = m;
        const shotM = await assertShootable(page, '#chat', '#main');
        await page.screenshot({ path: join(SHOTS, 's5-mobile-main-375-light.png') });
        // 真实坐标级点击（禁 el.click()）：命中自证后才能点到胶囊本体。
        const clickM = await clickPillAt(page, BASE);
        await page.waitForTimeout(1000);
        const afterM = await page.evaluate(() => {
          const pill = document.querySelector('#main > .scroll-new-pill:not([data-nf-search-return])');
          const chat = document.querySelector('#chat');
          return {
            gone: !pill || pill.classList.contains('hidden'),
            dist: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
          };
        });
        check('S5-mobile', '真实坐标点击（mouse@胶囊中心）⇒ 贴底 + 隐藏',
          afterM.gone && afterM.dist <= 44,
          `click=(${clickM.cx},${clickM.cy}) chatRect=${shotM.w}×${shotM.h} dist=${afterM.dist}`);

        // 好友窗（收编进 conversation 页）
        await page.evaluate(async () => {
          const dock = document.querySelector('#mobile-dock .dock-key[data-dock="messages"]');
          if (dock) dock.click();
        });
        await page.waitForTimeout(300);
        await page.evaluate(async () => { const mm = await import('/js/messages.js'); await mm.openConversation('c-f1', null); });
        await page.waitForSelector('.fm-modal .fm-flow .fm-msg', { timeout: 15000 });
        await page.waitForTimeout(900);
        console.log('[diag-mobile-fm]', JSON.stringify(await page.evaluate(() => {
          const modals = [...document.querySelectorAll('.fm-modal')].map((m) => {
            const flow = m.querySelector('.fm-flow');
            return {
              parent: m.parentElement && m.parentElement.className,
              disp: getComputedStyle(m).display,
              msgs: flow ? flow.querySelectorAll('.fm-msg').length : -1,
              sh: flow ? flow.scrollHeight : -1, ch: flow ? flow.clientHeight : -1,
              pills: m.querySelectorAll(':scope > .scroll-new-pill').length,
            };
          });
          return { modals };
        })));
        await page.mouse.move(4, 4);
        await page.evaluate(() => { document.dispatchEvent(new Event('touchstart', { bubbles: true })); });
        await page.waitForTimeout(150);
        await page.evaluate(() => {
          const flow = document.querySelector('.fm-modal .fm-flow');
          flow.scrollTop = Math.max(0, flow.scrollHeight - flow.clientHeight - 420);
          flow.dispatchEvent(new Event('scroll'));
        });
        await page.waitForTimeout(320);
        const f = await op(page, '.fm-modal > .scroll-new-pill', '.fm-modal .fm-input-bar');
        check('S5-mobile', '好友窗滚离 ⇒ 同一枚胶囊在场', !!f && !f.hidden, f && f.cls);
        check('S5-mobile', '好友窗：375 视口内 + 命中 + 落位 −12', !!f && f.inViewport && f.hitSelf && Math.abs(f.gap - 12) <= 2,
          f && JSON.stringify({ hit: f.hitSelf, at: f.atCls, gap: f.gap }));
        check('S5-mobile', '好友窗：与主窗同形（逐项相等）',
          !!f && !!REF.main && Object.keys(styleDiff(REF.main, f)).length === 0,
          f && REF.main && JSON.stringify(styleDiff(REF.main, f)));
        REF.mobileFm = f;
        await assertShootable(page, '.fm-modal .fm-flow', '.fm-modal');
        await page.screenshot({ path: join(SHOTS, 's5-mobile-friend-375-light.png') });
        const clickF = await clickPillAt(page, '.fm-modal > .scroll-new-pill');
        await page.waitForTimeout(900);
        const afterF = await page.evaluate(() => {
          const flow = document.querySelector('.fm-modal .fm-flow');
          const pill = document.querySelector('.fm-modal > .scroll-new-pill');
          return { gone: !pill || pill.classList.contains('hidden'), dist: Math.round(flow.scrollHeight - flow.scrollTop - flow.clientHeight) };
        });
        check('S5-mobile', '好友窗：真实坐标点击（mouse@胶囊中心）⇒ 贴底 + 隐藏',
          afterF.gone && afterF.dist <= 44, `click=(${clickF.cx},${clickF.cy}) dist=${afterF.dist}`);
        check('S5-mobile', '零 console error', errors.length === 0, errors.slice(0, 3).join(' | '));
      } finally { await context.close(); }

      // ── S5b 手机 390×844：搜索回跳消费（同族第三面）真实命中 + 真实点击 ──
      // 手机层对回跳胶囊有单独抬层（css/mobileLayer.css「#main [data-nf-search-return]
      // z-index:170」 > 页面容器 156）；改前该条只在桌面 S4 断过形态，没有一条
      // 手机读数证明「跳转落地后这枚胶囊真能被手指点到」。
      {
        const { page, context, errors } = await bootPage(browser, { viewport: { width: 390, height: 844 }, theme: 'light', touch: true });
        try {
          await page.evaluate(() => {
            const chatEl = document.querySelector('#chat');
            chatEl.scrollTop = Math.max(0, chatEl.scrollHeight - chatEl.clientHeight - 420);
            chatEl.dispatchEvent(new Event('scroll'));
          });
          await page.waitForTimeout(250);
          // 走 searchReturnPill 的真实两腿（captureReturnAnchor → armReturnPill），
          // 不新造胶囊、不手搓 DOM：出来的就是 searchReturnPill.js 的同一枚。
          await page.evaluate(async () => {
            const srp = await import('/js/searchReturnPill.js');
            srp.captureReturnAnchor({});
            srp.armReturnPill(0);
          });
          await page.waitForTimeout(300);
          const srSel = '#main > .scroll-new-pill[data-nf-search-return="1"]';
          const sr = await op(page, srSel, '#input-area');
          check('S5-mobile', '390：搜索回跳胶囊在场且与主窗同形',
            !!sr && !sr.hidden && sr.cls.split(/\s+/).includes('scroll-new-pill')
            && (!REF.main || Object.keys(styleDiff(REF.main, sr)).length === 0),
            sr && JSON.stringify({ cls: sr.cls, diff: REF.main ? styleDiff(REF.main, sr) : null }));
          check('S5-mobile', '390：搜索回跳 375/390 视口内 + 命中自身 + 抬层 z=170（>页面容器 156）',
            !!sr && sr.inViewport && sr.hitSelf && sr.style.zIndex === '170',
            sr && JSON.stringify({ hit: sr.hitSelf, at: sr.atCls, z: sr.style.zIndex, stack: sr.hitSelf ? undefined : sr.stackAt }));
          await assertShootable(page, '#chat', '#main');
          await page.screenshot({ path: join(SHOTS, 's5-mobile-search-390-light.png') });
          const clickS = await clickPillAt(page, srSel);
          await page.waitForTimeout(900);
          const afterS = await page.evaluate((sel) => {
            const pill = document.querySelector(sel);
            const chat = document.querySelector('#chat');
            return { gone: !pill || pill.classList.contains('hidden'), top: Math.round(chat.scrollTop), dist: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight) };
          }, srSel);
          check('S5-mobile', '390：真实坐标点击（mouse@胶囊中心）⇒ 回位并隐藏',
            afterS.gone, `click=(${clickS.cx},${clickS.cy}) scrollTop=${afterS.top} dist=${afterS.dist}`);
          check('S5-mobile', '390：零 console error', errors.length === 0, errors.slice(0, 3).join(' | '));
        } finally { await context.close(); }
      }
    }

    // ── S8 手机 375×812：搜索回跳独占唯一槽位（单枚判据）────────────────────
    // 手机层是另一套定位宿主（.mobile-page 收编），落位公式按视口矩形反算 —— 单槽
    // 结论必须与桌面一致：搜索落地后只有「回到跳转前位置」一枚可见，计数档让位。
    {
      groups.push({ name: 'S8-mobile-search', fails: [] });
      const { page, context, errors } = await bootPage(browser, { viewport: { width: 375, height: 812 }, theme: 'light', touch: true });
      try {
        check('S8-mobile-search', '独立交互层已激活（body.mobile-layer）',
          await page.evaluate(() => document.body.classList.contains('mobile-layer')));
        await searchJumpToHit(page);
        await settleScroll(page, '#chat');
        // 触发腿同 S4：追加一条真实新消息（**不滚**，搜索胶囊遇用户滚离即隐）
        await page.mouse.move(4, 4);
        await page.evaluate(() => {
          const chatEl = document.querySelector('#chat');
          const row = document.createElement('div');
          row.className = 'row ai';
          row.innerHTML = '<div class="bubble ai">手机单槽态：离底期间到达的新消息</div>';
          chatEl.appendChild(row);
        });
        await page.waitForTimeout(400);
        const m = await both(page);
        check('S8-mobile-search', '375 视口：搜索落地后只有「回到跳转前位置」在场（srVisible === true）',
          m.srVisible === true, JSON.stringify({ srVisible: m.srVisible, srState: m.srState }));
        check('S8-mobile-search', '375 视口：同族另一枚让位（baseVisible === false）',
          m.baseVisible === false, JSON.stringify({ baseVisible: m.baseVisible, baseUnread: m.baseUnread }));
        check('S8-mobile-search', '375 视口：可见胶囊总数严格 === 1（绝无两行）',
          m.visibleTotal === 1, `visibleTotal=${m.visibleTotal}`);
        check('S8-mobile-search', '375 视口：独占唯一槽位（底缘距输入区 12）且不出视口',
          Math.abs(m.srGapToAnchor - 12) <= 2 && m.inViewport,
          JSON.stringify({ srGap: m.srGapToAnchor, inViewport: m.inViewport }));
        await page.screenshot({ path: join(SHOTS, 's8-mobile-single-slot-375-light.png') });
        check('S8-mobile-search', '零 console error', errors.length === 0, errors.slice(0, 3).join(' | '));
      } finally { await context.close(); }
    }
  }

  // ── S6 同形总表（一页纸读数，供批文档抄录）──────────────────────────
  groups.push({ name: 'S6-parity', fails: [] });
  {
    const keys = ['main', 'agent', 'friend', 'group', 'device', 'search', 'mobile', 'mobileFm'].filter((k) => REF[k]);
    check('S6-parity', '五处以上消费点全部取到读数', keys.length >= 5, keys.join(','));
    // VIEWS=mobile/desktop 单面跑测：同形基准缺位时退到本面自身（不再崩在
    // `ref.style` 上 —— 改前 `REF.main` 未定义 ⇒ TypeError 直接终止整个文件）。
    const ref = REF.main || REF.mobile;
    const bad = ref ? keys.filter((k) => Object.keys(styleDiff(ref, REF[k])).length > 0)
      .map((k) => `${k}:${JSON.stringify(styleDiff(ref, REF[k]))}`) : [];
    check('S6-parity', '全族计算样式关键项与基准逐项相等（唯一允许差异 = z-index，另立判据）',
      !!ref && bad.length === 0, bad.join(' | ') || (ref ? '' : `同形基准缺位（VIEWS=${VIEWS.join('+')}）`));
    const rows = keys.map((k) => ({
      face: k,
      cls: REF[k].cls,
      text: REF[k].text,
      rect: REF[k].rect,
      centerDx: REF[k].centerDx,
      gap: REF[k].gap,
      z: REF[k].style.zIndex,
      bg: REF[k].style.backgroundColor,
      radius: REF[k].style.borderRadius,
      shadow: REF[k].style.boxShadow === 'none' ? 'none' : 'set',
      anim: REF[k].style.animationName,
      fontSize: REF[k].style.fontSize,
      padding: REF[k].style.padding,
      height: REF[k].style.height,
    }));
    console.log('\n── 三（五）消费点同形表 ──');
    for (const r of rows) console.log(JSON.stringify(r));
  }
} finally {
  await browser.close();
}

console.log('\n── 分组 ──');
for (const g of groups) console.log(`${g.fails.length === 0 ? 'PASS' : 'FAIL'}  ${g.name}${g.fails.length ? '  ✗ ' + g.fails.join(' ; ') : ''}`);
console.log(`\n${passed}/${total} passed`);
// 落点源 http server 常驻会让 node 事件循环不退出（浏览器已关）⇒ 显式收尾。
process.exit(passed === total ? 0 : 1);
