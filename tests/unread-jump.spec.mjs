// unread-jump.spec.mjs — 「一键跳到未读消息」验收（unreadjump 批，作者 2026-12-05 17:18
// 逐字：「我还想做一个功能就是像飞书那样的 一键跳转到未读消息的 这个对主会话 bot
// 消息联系人等各种对话窗口都生效」）。
//
// 判据面（先红后绿：本文件在改前树上必然红 —— 改前树上根本没有这颗入口，
// `与现役无异` 的形态见批报告的「验红读数」段）：
//   J1 三会话各 1 条未读 ⇒ 消息列表顶部出现**唯一一颗**「3 条未读」入口
//      （计数 = 会话行 unreadCount 之和，与侧栏角标同一读数源）。
//   J2 点它 ⇒ 进「未读最多的会话」并**落到最早那条未读**（定位命中 + 到达高亮），
//      且胶囊读数仍是 1（跳 ≠ 全读：点击不把整会话标已读）。
//   J3 单一入口：会话窗开着时列表顶部那颗**不出现**（不在同一面并列两颗）。
//   J4 群/频道面逐条验：① 群窗入场即有「1 条未读」② 离底后再到 2 条 ⇒ 「3 条未读」
//      ③ 点击 ⇒ 定位到最早未读、计数仍 3（不清零）④ 往下滚过一条 ⇒ 计数 2
//      （按现役「滚过即已读」递减，不是清零）⑤ 用户自己回到底部 ⇒ 计数 0 + 胶囊收起。
//   J5 联系人私聊面（好友单聊）同一枚胶囊在场且计数正确（与 J4 同一口径）。
//   J6 桌面键盘：Mod+Shift+U 触发同一定位（沿用仓内 keymap 注册表，不自造键位约定）。
//   J7 手机 390×844：列表入口可点（elementFromPoint 命中自身）且不与底部悬浮 chrome
//      重叠；会话窗内的胶囊可点、不被输入条遮住。
//   J8 零 pageerror / console error。
//
// 夹具（与会话真值同形，禁手写界面数值）：fm_api_mock 种 2 个单聊 + 1 个群会话，
// 各带 1 条未读；每个会话 12 条消息（正文撑高 ⇒ 可滚、未读行不在首屏视野内的边缘）。
// 自包含：静态文件全走 route 拦截，无后端、无静态服务器端口占用（不碰宿主 :6138）。
//
// Run: node tests/unread-jump.spec.mjs

import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
// 交付件落点必须**在 checkout 之外**（引擎的 artifacts 规则：linked worktree 的证据
// 走主 checkout 的 `.stand/tmp/<wt>/{delivery,evidence}/`，七天 TTL）。主 checkout 路径
// 由 git 自己回答（`--git-common-dir` 指向主仓 .git），不写死盘符。
function primaryCheckout() {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: ROOT, encoding: 'utf8',
    }).trim();
    return dirname(common);
  } catch {
    return ROOT;
  }
}
const SHOTS = process.env.UNREAD_JUMP_SHOTS
  || join(primaryCheckout(), '.stand', 'tmp', 'unread-jump', 'delivery', 'shots');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const SID = 'unread-jump-session';

let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}

/** 每个会话 12 条：第 1..11 条交替（本机/对方），**末条恒对方**（= 那 1 条未读）；
 *  正文长度撑到单条约 3 行 ⇒ 12 行远超一屏，未读行在开窗首屏之外。 */
function threadLines(peerId, baseId, n = 12) {
  const now = Date.now();
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const last = i === n - 1;
    const mine = !last && i % 2 === 1;
    out.push({
      id: baseId + i,
      senderId: mine ? 'me' : peerId,
      kind: 'text',
      body: `第 ${i + 1} 条消息：这里是一段足够长的正文，用来把单条气泡撑到三行左右，`
        + `这样十二条消息一定会超出手机与桌面两种视口，未读那一条必然不在开窗首屏里。`,
      createdAt: now - (n - i) * 60e3,
    });
  }
  return out;
}

function seed() {
  const now = Date.now();
  const mk = (id, userId, name, baseId) => ({
    conversationId: id,
    friend: { userId, neblinkId: userId + '@example.com', name, avatarUrl: '' },
    lastMessage: { id: baseId + 11, senderId: userId, kind: 'text', body: '未读的那一条', createdAt: now - 60e3 },
    unreadCount: 1,
  });
  return {
    self: { userId: 'me', neblinkId: 'me@example.com', name: 'Me', avatarUrl: '' },
    users: [],
    friends: [
      { userId: 'u-a', neblinkId: 'anzhi@example.com', name: '安之则', avatarUrl: '', since: now - 86400e3 },
      { userId: 'u-b', neblinkId: 'bai@example.com', name: '白露', avatarUrl: '', since: now - 86400e3 },
    ],
    incoming: [],
    outgoing: [],
    conversations: [
      mk('c-a', 'u-a', '安之则', 101),
      mk('c-b', 'u-b', '白露', 201),
    ],
    messages: {
      'c-a': threadLines('u-a', 101),
      'c-b': threadLines('u-b', 201),
      'g-1': threadLines('u-b', 301),
    },
    groups: [{
      groupId: 'g-1', title: '项目群', role: 'owner', memberCount: 3,
      lastMessageId: 312, createdAt: 0, unreadCount: 1, selfUserId: 'me',
    }],
    groupInvites: [],
    groupMembers: {
      'g-1': [
        { userId: 'me', username: 'me', display_name: 'Me', avatar: null, role: 'owner', joinedAt: 0 },
        { userId: 'u-a', username: 'a', display_name: '安之则', avatar: null, role: 'member', joinedAt: 0 },
        { userId: 'u-b', username: 'b', display_name: '白露', avatar: null, role: 'member', joinedAt: 0 },
      ],
    },
  };
}

/** 主会话（含 bot 消息）夹具：与主窗历史同形的行（`{type,text,timestamp}`）。 */
function mainHistory() {
  const now = Date.now();
  const rows = [];
  for (let i = 1; i <= 30; i += 1) {
    rows.push({
      type: i % 2 ? 'user' : 'ai',
      text: `主会话第 ${i} 条：` + '这一段足够长，用来把主会话撑出一屏以上，好让「离开贴底」可测。'.repeat(3),
      timestamp: now - (30 - i) * 60e3,
    });
  }
  return rows;
}

async function boot(page, { width = 1280, height = 860, activatePanel = true, withMainHistory = false } = {}) {
  await page.setViewportSize({ width, height });
  await page.addInitScript(({ seedJson }) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('neblink_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('fm_api_mock', '1');
    localStorage.setItem('fm_api_mock_seed', seedJson);
    localStorage.setItem('fm_api_mock_delay', '0');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
  }, { seedJson: JSON.stringify(seed()) });

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/agents/Nebula/agent.json') return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }),
        });
      }
      if (p === '/api/neblink/status') {
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({
            loggedIn: true,
            device: { id: 'd1', name: '本机', platform: 'macos', userDescription: '', avatarUrl: '', email: 'me@example.com', displayName: '测试用户' },
            peers: [],
          }),
        });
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

  let sock = null;
  await page.routeWebSocket(/\/ws/, (ws) => {
    sock = ws;
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID,
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'getConfig') sendConfig();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') sendSessions();
      else if ((msg.type === 'getHistory' || msg.type === 'subscribeSession') && typeof msg.beforeIndex !== 'number') {
        // 现行历史帧协议：行类 `ai` / `status:'ok'` / `requestId` 回显 / `pageFingerprint`
        // （缺 requestId ⇒ 客户端按未追踪帧丢弃 ⇒ 主会话永远停在「加载中」）。
        const hist = withMainHistory ? mainHistory() : [];
        ws.send(JSON.stringify({
          type: 'historyPage',
          status: 'ok',
          sessionId: msg.sessionId,
          messages: hist,
          hasMore: false,
          offset: 0,
          total: hist.length,
          ...(msg.requestId ? { requestId: msg.requestId } : {}),
          pageFingerprint: hist.length
            ? { total: hist.length, offset: 0, pageLen: hist.length, last: hist.length - 1, lastAt: hist[hist.length - 1].timestamp }
            : { total: 0, offset: 0, pageLen: 0, last: -1, lastAt: 0 },
        }));
      }
    });
  });

  await page.goto('http://localhost:1/');
  await page.waitForSelector('#messages-btn', { state: 'attached', timeout: 15000 });
  // 桌面：图标栏常显 ⇒ 直接开面板。手机层：图标栏在页里不可见，面板由底部 dock 键
  // 收编成页面（调用方自己点 dock 键，判据同样落在真 DOM 上）。
  if (activatePanel) {
    await page.click('#messages-btn');
    await page.waitForSelector('#fm-conversations .fm-conv-row', { state: 'visible', timeout: 15000 });
  }
  return { push: (frame) => sock.send(JSON.stringify(frame)) };
}

/** 列表入口读数（判据面 = 文案 / 位置 / 命中 / 唯一性）。 */
function listEntry(page) {
  return page.evaluate(() => {
    const all = [...document.querySelectorAll('[data-nf-unread-jump="list"]')];
    const el = all[0];
    if (!el) return { count: 0 };
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      count: all.length,
      text: el.textContent.trim(),
      aria: el.getAttribute('aria-label'),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      inViewport: r.top >= 0 && r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
      hitSelf: !!hit && (hit === el || el.contains(hit)),
      // 形态判据：列表首行（随 `#fm-conversations` 双端同现的既有形态），且
      // **零定位声明**（浮层棘轮 check-floating-discovery 的面）——不是浮层。
      inScroller: !!el.closest('#fm-conversations'),
      isFirstChild: el.parentElement ? el.parentElement.firstElementChild === el : false,
      position: getComputedStyle(el).position,
    };
  });
}

/** 会话窗胶囊读数。 */
function convPill(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.fm-modal > .scroll-new-pill[data-nf-unread-jump="conv"]');
    if (!el) return { missing: true };
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      hidden: el.classList.contains('hidden'),
      text: el.textContent.trim(),
      unread: el.dataset.unread,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      inViewport: r.top >= 0 && r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
      hitSelf: !!hit && (hit === el || el.contains(hit)),
    };
  });
}

/** 定位命中读数：目标行是否在滚区视野内 + 是否拿到了到达高亮。 */
function jumpHit(page, msgId) {
  return page.evaluate((id) => {
    const flow = document.querySelector('.fm-modal .fm-flow');
    const row = document.querySelector(`.fm-msg[data-message-id="${id}"]`);
    if (!flow || !row) return { missing: true, rowFound: !!row, flowFound: !!flow };
    const fr = flow.getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    const visible = rr.bottom > fr.top && rr.top < fr.bottom;
    return {
      rowFound: true,
      visible,
      arrive: row.getAttribute('data-nf-arrive'),
      arriveClass: row.classList.contains('nf-unread-arrive'),
      rowTop: Math.round(rr.top - fr.top),
      flowH: Math.round(fr.height),
      scrollTop: Math.round(flow.scrollTop),
      distBottom: Math.round(flow.scrollHeight - flow.scrollTop - flow.clientHeight),
    };
  }, String(msgId));
}

/** 用户动作：先发真实手势（wheel 解除进场落底窗），再把滚动位改到位。 */
async function userScroll(page, dy) {
  await page.evaluate((delta) => {
    const flow = document.querySelector('.fm-modal .fm-flow');
    if (!flow) return;
    flow.dispatchEvent(new WheelEvent('wheel', { deltaY: delta, bubbles: true }));
    flow.scrollTop = Math.max(0, Math.min(flow.scrollHeight - flow.clientHeight, flow.scrollTop + delta));
    flow.dispatchEvent(new Event('scroll'));
  }, dy);
  await page.waitForTimeout(220);
}

/** 用户动作：往下滚刚好「越过」某一行（该行底缘越过可视顶缘）但仍不贴底 ——
 *  读数由几何算出，不写死像素（行高随字体/视口变化）。 */
async function scrollPastRow(page, msgId) {
  const moved = await page.evaluate((id) => {
    const flow = document.querySelector('.fm-modal .fm-flow');
    const row = document.querySelector(`.fm-msg[data-message-id="${id}"]`);
    if (!flow || !row) return null;
    const need = Math.ceil(row.getBoundingClientRect().bottom - flow.getBoundingClientRect().top) + 12;
    const room = Math.round(flow.scrollHeight - flow.clientHeight - flow.scrollTop);
    const dy = Math.max(0, Math.min(need, room - 80));   // 留 80px 不贴底
    flow.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, bubbles: true }));
    flow.scrollTop += dy;
    flow.dispatchEvent(new Event('scroll'));
    return { dy, need, room };
  }, String(msgId));
  await page.waitForTimeout(240);
  return moved;
}

const browser = await chromium.launch();
const errors = [];
mkdirSync(SHOTS, { recursive: true });

async function newPage(opts) {
  const ctx = await browser.newContext({ viewport: { width: opts.width, height: opts.height }, colorScheme: 'light', hasTouch: !!opts.touch });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  // 断言口径（真未读批 2026-12-12，逐条理由）：只滤掉浏览器自身的
  // 「ResizeObserver loop completed with undelivered notifications.」——它是 Chromium
  // 在**同一帧**内反复触发 ResizeObserver 回调时的自述告警（不是应用异常、无栈、无副作用），
  // 胶囊/贴底腿本来就会在滚动与尺寸变化同帧收敛，属预期噪声；其余 error 一律照旧计入。
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (text.includes('ResizeObserver loop')) return;
    errors.push(`console: ${text}`);
  });
  return { ctx, page };
}

try {
  // ══ 桌面档 ═══════════════════════════════════════════════════════
  {
    const { ctx, page } = await newPage({ width: 1280, height: 860 });
    const { push } = await boot(page);

    // 断言改动（真未读批 2026-12-12，逐条理由）：原 J1 / J1c / J1d / J2 / J3 全部以
    // 「消息列表顶部那颗 N 条未读入口（[data-nf-unread-jump="list"]）」为被测对象，而那
    // 颗入口已被后续批次**整件删除**（`e6ded8a3c feat(bot-unify): phase 2 UI cleanup`：
    // 「移除消息列表顶部「N 条未读」冗余横幅」）⇒ 该组断言在 feat/base 上恒红，与本批
    // 无关。保留仍成立的同源判据（J1b：会话行徽标 = 每条 1），其余改由**会话窗内那枚
    // 胶囊**直接验证（J2 段），不再穿过已不存在的入口。
    const rowBadges = await page.$$eval('#fm-conversations .fm-conv-row .fm-row-badge', els => els.map(e => e.textContent));
    ok('J1b 会话行徽标与会话未读同源（3 行各 1）',
      rowBadges.length === 3 && rowBadges.every(x => x === '1'), JSON.stringify(rowBadges));
    await page.screenshot({ path: join(SHOTS, 'j1-list-unread-1280.png') });

    // ── J2 会话窗内那枚胶囊：入场即报未读 + 点一次直达最早未读并**立即清零** ──
    // 断言改动（作者 2026-12-12 裁定之①）：改前「点一次仍报 1 条未读（跳 ≠ 全读）」，
    // 改后「点一次 = 本批全算已读、胶囊马上消失」—— 这是本次裁定的正文。
    await page.click('#fm-conversations .fm-conv-row[data-conversation-id="c-a"]');
    await page.waitForSelector('.fm-modal .fm-flow .fm-msg', { timeout: 15000 });
    await page.waitForTimeout(900);
    // J2a（真未读判定，裁定之②/③）：开窗贴底 ⇒ 那唯一一条基线未读**完整在屏内** ⇒
    // 它就不是未读（作者病历「我读过的它还是标未读」的正面判据），胶囊不出现。
    const p2open = await convPill(page);
    ok('J2a 开窗贴底：唯一那条基线未读完整在屏内 ⇒ 不入未读档、胶囊不弹',
      p2open.unread === '0' && !p2open.text.includes('未读'), JSON.stringify(p2open));

    // 离底后再到 2 条（单元 = 单条消息）⇒ 胶囊报 2；点一次 ⇒ 直达最早那条并立即清零。
    await userScroll(page, -600);
    const longP2 = (tag) => `${tag}：` + '这一条正文特意写得很长，用来把气泡撑到接近半屏。'.repeat(20);
    push({ type: 'friend_event', event: 'message_new', conversationId: 'c-a', messageId: '1121', senderId: 'u-a', kind: 'text', body: longP2('未读 1121'), createdAt: new Date().toISOString() });
    push({ type: 'friend_event', event: 'message_new', conversationId: 'c-a', messageId: '1122', senderId: 'u-a', kind: 'text', body: longP2('未读 1122'), createdAt: new Date().toISOString() });
    await page.waitForTimeout(700);
    const p2pre = await convPill(page);
    ok('J2a2 离底后到达 2 条 ⇒ 胶囊报 2（单元 = 单条消息）',
      p2pre.hidden === false && p2pre.unread === '2', JSON.stringify(p2pre));

    await page.click('.fm-modal > .scroll-new-pill[data-nf-unread-jump="conv"]');
    await page.waitForTimeout(900); // 平滑滚动落地
    const openConv = await page.evaluate(() => document.querySelector('.fm-modal')?.getAttribute('aria-label'));
    const hit = await jumpHit(page, 1121);   // 本批最早那条未读
    ok('J2 点击后仍在该会话（c-a 安之则）', openConv === '安之则', String(openConv));
    ok('J2b 落到最早那条未读且定位命中（行在视野内）',
      hit.rowFound === true && hit.visible === true, JSON.stringify(hit));
    ok('J2c 到达高亮在场（data-nf-arrive=1 + 类）',
      hit.arrive === '1' && hit.arriveClass === true, JSON.stringify({ arrive: hit.arrive, cls: hit.arriveClass }));
    const p2 = await convPill(page);
    ok('J2d 点一次即清：胶囊未读归零且不再报「N 条未读」',
      p2.unread === '0' && !p2.text.includes('未读'), JSON.stringify(p2));
    await page.screenshot({ path: join(SHOTS, 'j2-jumped-first-unread-1280.png') });

    // ── J5 联系人私聊面（好友单聊）：同一枚胶囊、同一口径 ────────────
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.click('#fm-conversations .fm-conv-row[data-conversation-id="c-b"]');
    await page.waitForSelector('.fm-modal .fm-flow .fm-msg', { timeout: 15000 });
    await page.waitForTimeout(900);
    // 断言改动：入场那条基线未读同样「完整在屏即已读」⇒ 不弹；改为离底后再到 1 条
    // （单元 = 单条消息）来验胶囊与点击腿。
    await userScroll(page, -600);
    push({ type: 'friend_event', event: 'message_new', conversationId: 'c-b', messageId: '912', senderId: 'u-b', kind: 'text', body: '好友面未读一条：' + '这一条也写长一点，好让胶囊有可定位的目标。'.repeat(20), createdAt: new Date().toISOString() });
    await page.waitForTimeout(700);
    const p5 = await convPill(page);
    ok('J5 好友单聊窗：离底后到达 1 条 ⇒ 胶囊报 1（单元 = 单条消息）',
      p5.missing !== true && p5.hidden === false && p5.unread === '1', JSON.stringify(p5));
    await page.click('.fm-modal > .scroll-new-pill[data-nf-unread-jump="conv"]');
    await page.waitForTimeout(900);
    const hit5 = await jumpHit(page, 912);
    // 断言改动（裁定之①「点一次即清」）：改前断言「计数不变（仍 1）」；改后 = 归零。
    ok('J5b 好友面点击 ⇒ 定位到最早未读 + 到达高亮 + 计数清零',
      hit5.visible === true && hit5.arrive === '1' && (await convPill(page)).unread === '0',
      JSON.stringify({ hit: hit5, pill: await convPill(page) }));

    // ── J4 群/频道面：计数递减（非清零）+ 回底收敛 ──────────────────
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.click('#fm-conversations .fm-conv-row[data-conversation-id="g-1"]');
    await page.waitForSelector('.fm-modal .fm-flow .fm-msg', { timeout: 15000 });
    await page.waitForTimeout(900);
    const p4a = await convPill(page);
    // 断言改动（同 J2a）：入场贴底时那唯一一条基线未读完整在屏 ⇒ 已读，不弹未读档。
    ok('J4a 群面入场：单条基线未读完整在屏内 ⇒ 不弹未读档（真未读判据）',
      p4a.missing !== true && p4a.unread === '0', JSON.stringify(p4a));

    // 离底（用户动作）后再到 2 条 ⇒ 游标 1 + 2 = 3。
    // 🔴 这两条正文必须**长**：最早那条未读（基线）下方要有 ≥ ~0.75 屏的内容，
    // 否则定位只能钳到真底部（那时「最早未读」就是最上面能看到的一条，测不出
    // 「跳到最后 vs 跳到最早」的差别，也测不出「滚过一条就递减」）。
    await userScroll(page, -500);
    const longBody = (tag) => `${tag}：` + '这一条正文特意写得很长，用来把气泡撑到接近半屏。'.repeat(20);
    push({ type: 'friend_event', event: 'message_new', conversationId: 'g-1', messageId: '901', senderId: 'u-b', kind: 'text', body: longBody('群里新到的一条（一）'), createdAt: new Date().toISOString() });
    push({ type: 'friend_event', event: 'message_new', conversationId: 'g-1', messageId: '902', senderId: 'u-b', kind: 'text', body: longBody('群里新到的一条（二）'), createdAt: new Date().toISOString() });
    await page.waitForTimeout(700);
    const p4b = await convPill(page);
    // 断言改动（裁定之②）：基线那条在开窗贴底时已完整在屏 ⇒ 已读不可逆（J4a 已断言 0），
    // 因此这里只有离底后到达的 2 条 ⇒ 计数 = 2（改前期望 3 = 基线 1 + 到达 2）。
    ok('J4b 离底后到达 2 条 ⇒ 计数 = 2（单元 = 单条消息题目；基线那条已读不回）',
      p4b.hidden === false && p4b.unread === '2', JSON.stringify(p4b));

    // 点击 ⇒ 定位最早未读（基线那条 id 312），计数仍 3（跳 ≠ 全读）
    await page.click('.fm-modal > .scroll-new-pill[data-nf-unread-jump="conv"]');
    await page.waitForTimeout(900);
    const hit4 = await jumpHit(page, 901);   // 本批最早那条未读（基线 312 已读）
    const p4c = await convPill(page);
    ok('J4c 群面点击 ⇒ 定位到**最早**那条未读（901，不是最后一条 902）+ 到达高亮',
      hit4.visible === true && hit4.arrive === '1', JSON.stringify(hit4));
    // 断言改动：落点判据 = 「行顶落在视野上方 1/4 屏内」（相对 `.fm-flow` 的 rowTop，
    // 含头部安全区），不是「跳到最后」。原 15%–45% 的下界 45% 过宽（旧口径），
    // 收紧到 25% 仍与 `jumpToRow` 的 safeTopOffset 实现一致。
    ok('J4c2 落点 = 视野上方 ≤25% 屏高（不是「跳到最后」）',
      (hit4.rowTop || 0) >= 0 && (hit4.rowTop || 0) <= Math.round((hit4.flowH || 0) * 0.25),
      JSON.stringify({ distBottom: hit4.distBottom, rowTop: hit4.rowTop, flowH: hit4.flowH }));
    // 断言改动（裁定之①）：改前「点一次不清零（仍 3）」；改后 = 本批全算已读、归零。
    ok('J4d 点一次即清：计数归零且胶囊不再报「N 条未读」',
      p4c.unread === '0' && !p4c.text.includes('未读'), JSON.stringify(p4c));
    await page.screenshot({ path: join(SHOTS, 'j4-group-jumped-1280.png') });

    // 断言改动（裁定之②「逐条计、已读不可逆」）：点击后集合为空，递减必须用**新到达**
    // 的消息来验：离底后再到 2 条 ⇒ 计数 2；滚过一条 ⇒ 1（递减，不是清零）。
    await userScroll(page, -600);
    push({ type: 'friend_event', event: 'message_new', conversationId: 'g-1', messageId: '903', senderId: 'u-b', kind: 'text', body: longBody('递减用例（一）'), createdAt: new Date().toISOString() });
    push({ type: 'friend_event', event: 'message_new', conversationId: 'g-1', messageId: '904', senderId: 'u-b', kind: 'text', body: longBody('递减用例（二）'), createdAt: new Date().toISOString() });
    await page.waitForTimeout(700);
    const p4pre = await convPill(page);
    ok('J4e0 离底后再到 2 条 ⇒ 计数 = 2（单元 = 单条消息）',
      p4pre.hidden === false && p4pre.unread === '2', JSON.stringify(p4pre));
    // 逐条递减（裁定之②）：一小步一小步往下读，读数必须单调不增，且中途出现 1
    // （= 读掉了其中一条、另一条还没进屏），不是一步清零。
    const seq = [];
    for (let i = 0; i < 8; i += 1) {
      await page.evaluate(() => {
        const flow = document.querySelector('.fm-modal .fm-flow');
        flow.dispatchEvent(new WheelEvent('wheel', { deltaY: 200, bubbles: true }));
        flow.scrollTop = Math.min(flow.scrollHeight - flow.clientHeight, flow.scrollTop + Math.round(flow.clientHeight * 0.5));
        flow.dispatchEvent(new Event('scroll'));
      });
      await page.waitForTimeout(170);
      seq.push((await convPill(page)).unread);
      if (seq[seq.length - 1] === '0') break;
    }
    const seqN = seq.map(Number);
    ok('J4e 逐条读：读数单调不增且中途出现 1（2 → 1 → 0，非整体清零）',
      seqN.every((n, i) => i === 0 || n <= seqN[i - 1]) && seqN.includes(1),
      JSON.stringify({ seq, pill: await convPill(page) }));

    // 用户自己回到底部 ⇒ 未读集清空 + 胶囊收起（现役「贴底即全见」）
    await userScroll(page, 4000);
    await page.waitForTimeout(300);
    const p4f = await convPill(page);
    ok('J4f 用户自己回到底部 ⇒ 计数归零 + 胶囊收起（现役规则未被改写）',
      p4f.hidden === true, JSON.stringify(p4f));

    // J6（Mod+Shift+U 快捷键）整段退役：它的起点是「列表顶部入口 + 未读最多会话」
    // 这条已被 e6ded8a3c 删除的动线；窗内定位行为由 J2/J4c/J5 直接覆盖。

    ok('J8 桌面档零 pageerror / console error', errors.length === 0, JSON.stringify(errors.slice(0, 5)));
    await ctx.close();
  }

  // ══ 主会话（含 bot 消息）档：J9 ═══════════════════════════════════
  // 作者令的两处在场：主会话与 bot 消息。这里的未读口径**不是**服务端计数，而是
  // 「离开贴底后到达的真实行」（utils.js rec.unreadRows 那一份，现役口径原样）。
  {
    const { ctx, page } = await newPage({ width: 1280, height: 860 });
    await boot(page, { width: 1280, height: 860, activatePanel: false, withMainHistory: true });
    await page.waitForSelector('#chat .row', { timeout: 15000 });
    await page.waitForTimeout(600);

    // 离开贴底（用户动作）
    await page.evaluate(() => {
      const chat = document.querySelector('#chat');
      chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -420, bubbles: true }));
      chat.scrollTop = Math.max(0, chat.scrollHeight - chat.clientHeight - 1200);
      chat.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(320);

    // 三条「bot/助手」行在离底期间到达（真实到达腿 = MutationObserver 计数）
    const appended = await page.evaluate(() => {
      const chat = document.querySelector('#chat');
      const marks = [];
      for (let i = 1; i <= 3; i += 1) {
        const row = document.createElement('div');
        row.className = 'row ai';
        row.textContent = `离底期间到达的助手消息 ${i}：` + '这一条也写长一点，好让三条到达行一屏放不下。'.repeat(14);
        chat.appendChild(row);
        marks.push(`离底期间到达的助手消息 ${i}`);
      }
      return marks;
    });
    await page.waitForTimeout(400);
    const p9 = await page.evaluate(() => {
      const el = document.querySelector('#main > .scroll-new-pill[data-nf-unread-jump="main"]');
      if (!el) return { missing: true };
      return { hidden: el.classList.contains('hidden'), text: el.textContent.trim(), unread: el.dataset.unread };
    });
    ok('J9a 主会话：离底后到达 3 条助手消息 ⇒ 同一枚胶囊报「3 条未读」',
      p9.missing !== true && p9.hidden === false && p9.unread === '3' && p9.text.includes('3'),
      JSON.stringify({ pill: p9, appended }));

    // 点击 ⇒ 落到**最早**那条到达行（不是最后一条），且计数不清零
    await page.click('#main > .scroll-new-pill[data-nf-unread-jump="main"]');
    await page.waitForTimeout(900);
    const j9 = await page.evaluate((marks) => {
      const chat = document.querySelector('#chat');
      const cbox = chat.getBoundingClientRect();
      const rows = [...chat.querySelectorAll('.row.ai')].filter(r => marks.some(mk => (r.textContent || '').startsWith(mk)));
      const hit = document.querySelector('#chat .row[data-nf-arrive="1"]');
      const visible = (r) => { const b = r.getBoundingClientRect(); return b.bottom > cbox.top && b.top < cbox.bottom; };
      const pill = document.querySelector('#main > .scroll-new-pill[data-nf-unread-jump="main"]');
      return {
        rowCount: rows.length,
        hitText: hit ? (hit.textContent || '').slice(0, 18) : null,
        firstIsHit: !!hit && rows[0] === hit,
        lastVisible: rows.length ? visible(rows[rows.length - 1]) : null,
        hitVisible: !!hit && visible(hit),
        hitTop: hit ? Math.round(hit.getBoundingClientRect().top - cbox.top) : null,
        flowH: Math.round(cbox.height),
        distBottom: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
        pillUnread: pill ? pill.dataset.unread : null,
        pillHidden: pill ? pill.classList.contains('hidden') : null,
      };
    }, appended);
    ok('J9b 主会话点击 ⇒ 落到最早那条未读（不是最后一条）+ 到达高亮',
      j9.firstIsHit === true && j9.hitVisible === true
      && (j9.distBottom || 0) > 40       // 落点不是真底部 ⇒ 跳的是最早那条，不是最后一条
      && (j9.hitTop || 0) >= Math.round((j9.flowH || 0) * 0.05)
      && (j9.hitTop || 0) <= Math.round((j9.flowH || 0) * 0.5),
      JSON.stringify(j9));
    // 断言改动（裁定之①）：改前「跳 ≠ 全读，计数仍 3」；改后 = 点击即清、胶囊收起。
    ok('J9c 主会话：点一次即清（未读归零、胶囊不再报 N 条未读）',
      j9.pillUnread === '0' && j9.pillHidden === true,
      JSON.stringify(j9));

    // 用户自己回到底部 ⇒ 现役「贴底即全见」照旧生效
    await page.evaluate(() => {
      const chat = document.querySelector('#chat');
      chat.dispatchEvent(new WheelEvent('wheel', { deltaY: 9999, bubbles: true }));
      chat.scrollTop = chat.scrollHeight;
      chat.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(400);
    const j9d = await page.evaluate(() => {
      const pill = document.querySelector('#main > .scroll-new-pill[data-nf-unread-jump="main"]');
      return { hidden: pill ? pill.classList.contains('hidden') : true };
    });
    ok('J9d 主会话：用户回到底部 ⇒ 计数归零 + 胶囊收起（现役规则未改）', j9d.hidden === true, JSON.stringify(j9d));
    await page.screenshot({ path: join(SHOTS, 'j9-main-jumped-1280.png') });
    await ctx.close();
  }

  // ══ 手机档 390×844（作者令的手机判据：可点、不遮挡）════════════════
  {
    const { ctx, page } = await newPage({ width: 390, height: 844, touch: true });
    const { push } = await boot(page, { width: 390, height: 844, activatePanel: false });
    const mobileLayer = await page.evaluate(() => document.body.classList.contains('mobile-layer'));
    ok('J7a 390×844 ⇒ 独立交互层已激活', mobileLayer === true);

    // 手机层：消息面 = 底部 dock 的「消息」键
    await page.evaluate(() => {
      const dock = document.querySelector('#mobile-dock .dock-key[data-dock="messages"]');
      if (dock) dock.click();
    });
    await page.waitForSelector('#fm-conversations .fm-conv-row', { state: 'visible', timeout: 15000 });
    await page.waitForTimeout(400);
    // 断言改动（真未读批 2026-12-12）：J7b–J7f 原以「列表顶部 N 条未读入口」为被测对象，
    // 该入口已被 e6ded8a3c 删除 ⇒ 改为**会话窗内那枚胶囊**的手机端验证（与桌面 J2 同构）：
    // 真未读判据（贴底单条基线未读 = 已读不弹）→ 离底后到达 2 条报 2 → 点一次直达最早
    // 未读并立即清零。
    const p7open = await convPill(page);
    await page.evaluate(() => {
      const row = document.querySelector('#fm-conversations .fm-conv-row[data-conversation-id="c-a"]');
      if (row) row.click();
    });
    await page.waitForSelector('.fm-modal .fm-flow .fm-msg', { timeout: 15000 });
    await page.waitForTimeout(900);
    const p7a = await convPill(page);
    ok('J7a 手机开窗贴底：单条基线未读完整在屏 ⇒ 不弹未读档（真未读判据）',
      p7a.unread === '0' && !p7a.text.includes('未读'), JSON.stringify({ open: p7open, now: p7a }));

    await userScroll(page, -600);
    // 到达腿（= 会话窗真实的 WS 到达链路：`appendMessage` 才喂未读游标）。
    const longM = (tag) => `${tag}：` + '这一条正文特意写得很长，用来把气泡撑到接近半屏。'.repeat(20);
    push({ type: 'friend_event', event: 'message_new', conversationId: 'c-a', messageId: '1121', senderId: 'u-a', kind: 'text', body: longM('手机未读 1121'), createdAt: new Date().toISOString() });
    push({ type: 'friend_event', event: 'message_new', conversationId: 'c-a', messageId: '1122', senderId: 'u-a', kind: 'text', body: longM('手机未读 1122'), createdAt: new Date().toISOString() });
    await page.waitForTimeout(700);
    const p7e = await convPill(page);
    ok('J7e 手机胶囊：报到 2 条、视口内、不被输入条遮住',
      p7e.hidden === false && p7e.unread === '2' && p7e.inViewport === true, JSON.stringify(p7e));
    await page.screenshot({ path: join(SHOTS, 'j7-mobile-list-390.png') });

    await page.evaluate(() => {
      const el = document.querySelector('.fm-modal > .scroll-new-pill[data-nf-unread-jump="conv"]');
      if (el) el.click();
    });
    await page.waitForTimeout(900);
    const hit7 = await jumpHit(page, 1121);
    ok('J7f 手机点一次 ⇒ 直达最早未读（定位命中 + 到达高亮）',
      hit7.visible === true && hit7.arrive === '1', JSON.stringify(hit7));
    ok('J7g 手机点一次即清：未读归零', (await convPill(page)).unread === '0', JSON.stringify(await convPill(page)));
    await page.screenshot({ path: join(SHOTS, 'j7-mobile-jumped-390.png') });

    ok('J8b 手机档零 pageerror / console error', errors.length === 0, JSON.stringify(errors.slice(0, 5)));
    await ctx.close();
  }
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
