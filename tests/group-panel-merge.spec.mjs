// group-panel-merge.spec.mjs — 群资料单面板批（任务 #5599，2026-12-20）四件验收。
//
// 被测面（四件，brief + 范围追加）：
//   A. 方案① 合并面板「群资料」：入口三合一（窗头头像 / 群名 / .fm-gs-open 图标钮；
//      手机层三点菜单并成一项）开**同一个**面板（count===1，无第二面板实现）；
//      面板结构 = Hero（「N 名成员 · M 个 Bot」）→ 信息卡（群聊名称 / 群公告 /
//      我的群备注）→ 成员网格（Bot 格带徽标 + 添加成员[owner/admin] + 添加 Bot[所有人]）
//      → 「群 Bot」行（active 数 + 待批准 N）+ @ 使用提示行 → 聊天卡（置顶真开关 /
//      免打扰禁用空位「待服务端」/ 搜索）→ 危险区（owner 解散 / 其他退出）；
//      旧 `.fm-gs-profile`「查看资料」兼容行整行退役（noPfEntry）。
//   B. FIX-1 群窗 @ 候选弹层：composer 绑 tokenComplete（弹层锚 .fm-input-wrap），
//      候选只列本群 Bot（S1：名册 active 腿 + 本机 Bot 补位，无好友/群/设备行混入），
//      标题 = 「本群可 @ 的 Bot」；选中后 chip 化（S2，.composer-bot-chips）；
//      发送请求体带 mentions=[{ownerUserId,botId}]（GBP-SCN-008 同形）。
//   C. S3 未命中就地解释卡：@ 了本群不存在的 Bot 名字 ⇒ 消息**照发**（请求体无
//      mentions 键），发送确认后右对齐说明卡（「没有叫「X」的群 Bot · 消息已发送，
//      但不会触发任何 Bot · 本群可 @：…」）。
//   D. 方案 B 只读封条（作者令 2026-12-22 22:25 覆写方案 A 换卡渲染）：Bot 入群
//      （bot.group 服务端绑定）后原 1:1 Bot 会话输入行**原样保留可见**、只封交互
//      （控件 pointer-events:none + input.disabled 双保险），#input-wrap 内叠封条、
//      中间浮跳转胶囊（「{Bot名} 在「{群名}」待命」/「此会话已只读 · 点按前往群里
//      @ 它」/ 绿圆箭头）；点按跳对应群并预填「@{Bot名} 」草稿；出群
//      （FM_GROUPS_CHANGED → 重取 /api/bots 无绑定）⇒ 只读整体卸载恢复输入。
//
// 🔴 驱动面：真 web 树（真 index.html / 真模块图 / 真 CSS）+ route 桩（REST/WS 零后端）
//   —— 范式参照 tests/group-bot-web.spec.mjs。零宿主实例依赖（不碰 :6138 / :8787）。
//
// 证据：截图落 D:\stand\stand\.stand\tmp\group-panel-merge-20261220\evidence\（impl-* 前缀）。
//
// Run: node tests/group-panel-merge.spec.mjs   （退出码 0 = 全绿）

import { chromium } from 'playwright';
import http from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
// 证据目录：默认沿用本批 20261220 目录；跨批复跑（如 readonly-input-overlay-20261222
// 的改前/改后对读）用 GPM_EVIDENCE_DIR 覆盖 —— 禁覆写他批证据。
const EVIDENCE_DIR = process.env.GPM_EVIDENCE_DIR || 'D:\\stand\\stand\\.stand\\tmp\\group-panel-merge-20261220\\evidence';
mkdirSync(EVIDENCE_DIR, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ── 夹具（真实语料；群 = 产品设计评审组，成员 我/Kai/Mashiro/林一舟）──────────
const T0 = Date.now();
const iso = (ms) => new Date(ms).toISOString();

const svgAv = (bg, ch) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="14" fill="${bg}"/>` +
  `<text x="32" y="43" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="30" fill="#ffffff" text-anchor="middle">${ch}</text></svg>`,
);
const AV_KAI = svgAv('#e07b39', 'K');
const AV_MASHIRO = svgAv('#4a90d9', 'M');
const AV_LIN = svgAv('#3aa76d', '林');
const AV_ME = svgAv('#7a5fd0', '我');

const SELF_ID = 'me-account';
const FRIENDS = [
  { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI },
  { userId: 'u-mashiro', username: 'mashiro', display_name: 'Mashiro', avatar: AV_MASHIRO },
  { userId: 'u-lin', username: 'linyz', display_name: '林一舟', avatar: AV_LIN },
];

const GROUP_MSGS = [
  { id: 101, senderId: 'u-kai', kind: 'text', body: '设计稿已经放到共享盘了，大家抽空看下第三版的交互标注。', createdAt: iso(T0 - 5400e3), attachments: [] },
  { id: 102, senderId: 'u-mashiro', kind: 'text', body: '收到，今晚我过一遍，有问题直接在群里说。', createdAt: iso(T0 - 4800e3), attachments: [] },
];

const GROUPS = [
  {
    groupId: 'g-1', title: '产品设计评审组', role: 'owner', memberCount: 4, unreadCount: 2,
    description: '发布节奏与交互评审', remark: '评审群', selfUserId: SELF_ID,
    memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }, { userId: 'u-mashiro', avatar: AV_MASHIRO }, { userId: 'u-lin', avatar: AV_LIN }, { userId: SELF_ID, avatar: AV_ME }],
    lastMessage: GROUP_MSGS[1],
  },
  {
    groupId: 'g-2', title: '周末爬山群', role: 'member', memberCount: 2, unreadCount: 0,
    selfUserId: SELF_ID, memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }], lastMessage: null,
  },
];

const MEMBERS = {
  'g-1': {
    selfUserId: SELF_ID,
    members: [
      { userId: SELF_ID, username: 'me', display_name: '我', avatar: AV_ME, role: 'owner' },
      { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI, role: 'member' },
      { userId: 'u-mashiro', username: 'mashiro', display_name: 'Mashiro', avatar: AV_MASHIRO, role: 'member' },
      { userId: 'u-lin', username: 'linyz', display_name: '林一舟', avatar: AV_LIN, role: 'member' },
    ],
  },
  'g-2': {
    selfUserId: SELF_ID,
    members: [
      { userId: SELF_ID, username: 'me', display_name: '我', avatar: AV_ME, role: 'member' },
      { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI, role: 'owner' },
    ],
  },
};

/** 群 Bot 名册（g-1：2 active + 1 待批准；g-2：空名册但名册可用）。 */
const ROSTER = {
  'g-1': {
    selfUserId: SELF_ID,
    bots: [
      { ownerUserId: 'u-kai', botId: 'bot-1', displayName: '小红薯', state: 'approved', intro: '产品群的答疑与盘点助手', hostDeviceId: 'dev-kai', hostDeviceOnline: true, createdAtMs: T0 - 86400e3, activatedAtMs: T0 - 3600e3 },
      { ownerUserId: 'u-mashiro', botId: 'bot-2', displayName: '设计搭子', state: 'approved', intro: '设计稿巡检提醒', hostDeviceId: 'dev-mashiro', hostDeviceOnline: false, createdAtMs: T0 - 72000e3, activatedAtMs: T0 - 70000e3 },
    ],
    pendingBots: [
      { ownerUserId: 'u-lin', botId: 'bot-3', displayName: '日程管家', state: 'pending', intro: '会议纪要与日程提醒', hostDeviceId: 'dev-lin', hostDeviceOnline: true, createdAtMs: T0 - 600e3 },
    ],
  },
  'g-2': { selfUserId: SELF_ID, bots: [], pendingBots: [] },
};

const MESSAGES = { 'g-1': GROUP_MSGS, 'g-2': [] };

/** 我名下 Bot（GET /api/bots）。方案 A：bot-own-1 已绑群（bot.group 服务端 GroupBotInfo）。 */
const OWN_BOTS = [
  {
    id: 'bot-own-1', name: '速记助手', isDefault: false, intro: '会议纪要与待办整理', avatar: null,
    sessionId: 'bot-sess-a',
    group: { conversationId: 'g-1', title: '产品设计评审组', displayName: '速记助手', joinedAt: T0 - 1800e3, hostDeviceId: 'self-1' },
  },
];
/** 群绑定夹具原值（D3 出群腿置空后由本值归还 —— 桩数组是进程级单件）。 */
const GROUP_BINDING = OWN_BOTS[0].group;

/** Node 侧捕获的群发请求（POST /api/groups/{id}/messages）。 */
const SENT = [];
/** Node 侧捕获的置顶 / 备注写请求。 */
const PINNED_PUTS = [];
const REMARK_PUTS = [];
/** 免打扰行守卫：全程对 /muted 族写请求计数（期望恒 0 = 不发无效请求）。 */
let mutedWriteHits = 0;
const ROUTE_HITS = {};
let srvSeq = 200;

// ── 落点源（WebKit 不安全端口拒连的同款技法；全部请求仍走 page.route）──
const originServer = http.createServer((_req, res) => { res.writeHead(200); res.end('fixture-origin'); });
const ORIGIN = await new Promise((resolve) => {
  originServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${originServer.address().port}`));
});

let consoleErrors = [];

async function newPage(browser, viewport = { width: 1440, height: 900 }, extraContext = {}) {
  const context = await browser.newContext({ viewport, ...extraContext });
  const page = await context.newPage();
  consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`console: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 500) consoleErrors.push(`http${r.status()}: ${r.url()}`); });
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'smoke-token');
    localStorage.setItem('neblink_token', 'smoke-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
  });

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const method = route.request().method();

    if (p === '/api/neblink/status') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        loggedIn: true,
        relay: { available: true, authRejected: false, lastRejectedStatusCode: null, lastRejectedAt: null, selfHeal: 'not-attempted' },
        device: { id: 'self-1', name: '本机', platform: 'macos', userDescription: '', avatarUrl: AV_ME, email: 'qa@example.com' },
        peers: [],
      }) });
    }
    if (p === '/api/conversations') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (p === '/api/friends') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: FRIENDS, incoming: [], outgoing: [] }) });
    }
    if (p === '/api/groups') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUPS) });
    if (p === '/api/groups/invites') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"incoming":[]}' });

    // 我名下 Bot（方案 A 判据源 + @ 候选本机腿）
    if (p === '/api/bots' && method === 'GET') {
      ROUTE_HITS.bots = (ROUTE_HITS.bots || 0) + 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: OWN_BOTS }) });
    }

    // 群 Bot 名册
    let m = p.match(/^\/api\/groups\/([^/]+)\/bots$/);
    if (m && method === 'GET') {
      const gid = decodeURIComponent(m[1]);
      const roster = ROSTER[gid];
      if (!roster) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [], selfUserId: SELF_ID }) });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(roster) });
    }

    // 群发（批3 契约同形：POST /api/groups/{id}/messages {body, clientMsgId, mentions?}）
    m = p.match(/^\/api\/groups\/([^/]+)\/messages$/);
    if (m && method === 'POST') {
      const gid = decodeURIComponent(m[1]);
      let payload = {};
      try { payload = JSON.parse(route.request().postData() || '{}'); } catch { /* 容忍 */ }
      SENT.push({ path: p, gid, payload });
      srvSeq += 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        messageId: 'srv-' + srvSeq, conversationId: gid, createdAt: iso(T0), selfUserId: SELF_ID,
      }) });
    }

    m = p.match(/^\/api\/groups\/([^/]+)\/members$/);
    if (m) {
      const gid = decodeURIComponent(m[1]);
      ROUTE_HITS[`members_${gid}`] = (ROUTE_HITS[`members_${gid}`] || 0) + 1;
      const env = MEMBERS[gid] || { selfUserId: SELF_ID, members: [] };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(env) });
    }

    // 我的群备注（PUT /api/groups/{id}/remark）
    m = p.match(/^\/api\/groups\/([^/]+)\/remark$/);
    if (m && method === 'PUT') {
      const gid = decodeURIComponent(m[1]);
      let body = {};
      try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* 容忍 */ }
      REMARK_PUTS.push({ gid, body });
      const row = GROUPS.find((g) => g.groupId === gid);
      if (row) row.remark = body.remark ?? '';
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    }

    // 置顶（PUT /api/conversations/pinned {key, pinned}）
    if (p === '/api/conversations/pinned' && method === 'PUT') {
      let body = {};
      try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* 容忍 */ }
      PINNED_PUTS.push(body);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    }

    // 免打扰守卫：任何 /muted 族写请求都计数（期望恒 0）
    if (/\/muted/.test(p) && method !== 'GET') mutedWriteHits++;

    m = p.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (m) {
      const cid = decodeURIComponent(m[1]);
      const after = Math.max(0, Math.floor(Number(url.searchParams.get('after')) || 0));
      const rows = (MESSAGES[cid] || []).filter((x) => Number.isFinite(Number(x.id)) && Number(x.id) > after);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    }
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    if (/^\/agents\/[^/]+\/agent\.json$/.test(p)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ name: 'Nebula', displayName: 'Nebula' }) });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB))) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    const send = (o) => ws.send(JSON.stringify(o));
    const sendConfig = () => send({ type: 'configData', config: '{"features":{"friends":true,"bot":true}}', configured: true, onboarding: 'done', models: [], defaults: {} });
    const sendSessions = () => send({
      type: 'sessionList',
      sessions: [
        { id: 'sess-1', name: '主会话', agentName: 'Nebula' },
        { id: 'bot-sess-a', name: '速记助手', agentName: 'Nebula' },
      ],
      folders: [], activeId: 'sess-1',
    });
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') { send({ type: 'pong' }); return; }
      if (msg.type === 'getConfig') sendConfig();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') sendSessions();
      else if (msg.type === 'getHistory') {
        send({ type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId, hasMore: false, offset: 0, total: 1,
          messages: [{ type: 'user', text: 'boot seed（群资料单面板批夹具）', timestamp: T0 - 300000 }] });
      }
    });
  });

  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(async () => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === 'sess-1' && s.ws && s.ws.readyState === 1;
  }, undefined, { timeout: 20000 });
  await page.waitForSelector('#chat .row', { timeout: 15000 });
  await page.waitForTimeout(400);
  if (viewport.width <= 500) {
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), undefined, { timeout: 15000 });
    await page.waitForTimeout(300);
  }
  return { page, context };
}

// ── 页侧 helper ─────────────────────────────────────────────────────────────
const rowText = (page, sel) => page.evaluate((s) => {
  const n = document.querySelector(s);
  return n ? (n.textContent || '').trim() : null;
}, sel);

/** 等群 Bot 名册缓存到手（composer @ 候选 / 面板 Bot 格的数据面）。
 *  🔴 cachedGroupBotRoster 返回**行数组**（available:false = []），不暴露 available 位。 */
async function waitRoster(page, gid, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ok = await page.evaluate(async (id) => {
      const m = await import('/js/friendGroups.js');
      const rows = m.cachedGroupBotRoster(id);
      return Array.isArray(rows) && rows.length > 0;
    }, gid).catch(() => false);
    if (ok) return;
    await page.waitForTimeout(120);
  }
  throw new Error(`roster cache for ${gid} never became available`);
}

/** 桌面开群窗并等名册缓存到手。 */
async function openGroupWin(page, gid = 'g-1') {
  // 主域托管中的会话窗先关（窗体占据 #main，行列表被盖住 ⇒ 行不可见，group-bot-web 同一处理）
  await page.evaluate(() => { const b = document.querySelector('#header .fm-modal-close'); if (b) b.click(); });
  await page.waitForFunction(() => !document.getElementById('fm-chat-overlay'), undefined, { timeout: 8000 }).catch(() => {});
  // #messages-btn 是开关位：dock 已激活时再点会收起列表 ⇒ 只在列表不可见时点开
  const listVisible = await page.locator('.fm-conv-row[data-conversation-id="g-1"]:visible').count()
    || await page.locator('.fm-conv-row[data-conversation-id="g-2"]:visible').count();
  if (!listVisible) await page.click('#messages-btn');
  // 会话行在 #fm-conversations 里有隐藏镜像副本（conv-swipe 装配）⇒ 一律等可见行
  await page.waitForSelector(`.fm-conv-row[data-conversation-id="${gid}"]:visible`, { timeout: 10000 });
  await page.locator(`.fm-conv-row[data-conversation-id="${gid}"]:visible`).first().click();
  // 桌面主域托管（canHostInMain）：窗体 .fm-modal-main 挂 #main，身份头（头像/群名/
  // .fm-gs-open）整体迁 #header（.fm-main-head）——入口选择器一律带 .fm-main-head。
  await page.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 10000 });
  await page.waitForSelector('.fm-main-head .fm-gs-open', { timeout: 10000 });
  if (gid !== 'g-2') await waitRoster(page, gid); // g-2 = 空名册（等面板内「添加 Bot」钮出现即可）
}

/** 开群资料合并面板（默认走 .fm-gs-open 图标钮入口）。 */
async function openPanel(page) {
  await page.click('.fm-main-head .fm-gs-open');
  await page.waitForSelector('.fm-gs-backdrop .fm-gs-modal', { timeout: 8000 });
  await page.waitForTimeout(450); // 名册/成员两腿到达（Bot 格 / Hero 副题 / 群Bot 行值）
}

/** 关群资料面板（桌面 = 左上 ×）。 */
async function closePanel(page) {
  await page.click('.fm-gs-backdrop .fm-gs-close');
  await page.waitForSelector('.fm-gs-backdrop', { state: 'detached', timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
}

/** 群发请求捕获等待。 */
async function waitSent(atLeast, timeoutMs = 8000) {
  const t0 = Date.now();
  while (SENT.length < atLeast && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 100));
}

/** 设 composer 文本并派 input 事件（走 tokenComplete / chips 同一事件入口）。 */
async function setComposerText(page, text) {
  await page.evaluate((v) => {
    const input = /** @type {HTMLTextAreaElement} */ (document.querySelector('.fm-modal textarea.fm-input'));
    input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
}

// ════════════════════════════════════════════════════════════════════════
let passed = 0, failed = 0;
const check = (name, ok, extra = '') => {
  passed += ok ? 1 : 0; failed += ok ? 0 : 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

const browser = await chromium.launch({ headless: process.env.HEADLESS !== '0' });

try {
  // ══ A. 方案① 合并面板（桌面 1440 亮色为主面；结构/入口/角色差/子页/聊天卡）══
  {
    const { page } = await newPage(browser);
    await openGroupWin(page, 'g-1');

    // ── A1 入口三合一：头像 / 群名 / 图标钮 开同一面板，恒 count===1 ──
    check('A1-pre: 面板初始不在场', (await page.locator('.fm-gs-backdrop').count()) === 0);
    await page.click('.fm-main-head .fm-modal-avatar');
    await page.waitForSelector('.fm-gs-backdrop .fm-gs-modal', { timeout: 8000 });
    await page.waitForTimeout(400);
    check('A1a: 头像入口开面板且 count===1', (await page.locator('.fm-gs-backdrop').count()) === 1);
    check('A1a: 面板头标题 = 「群资料」', (await rowText(page, '.fm-gs-backdrop .bot-profile-modal-title')) === '群资料');
    check('A1a: dialog aria-label = 群名（一名一处，面板头不复读）',
      (await page.getAttribute('.fm-gs-backdrop', 'aria-label')) === '产品设计评审组');
    // 面板开着时全屏 backdrop 拦截页头点击 ⇒ 每个入口独立走「关 → 点 → 开」真实动线。
    await closePanel(page);
    await page.click('.fm-main-head .fm-modal-name');
    await page.waitForSelector('.fm-gs-backdrop .fm-gs-modal', { timeout: 8000 });
    check('A1b: 群名入口开同一面板（count===1）', (await page.locator('.fm-gs-backdrop').count()) === 1);
    await closePanel(page);
    await page.click('.fm-main-head .fm-gs-open');
    await page.waitForSelector('.fm-gs-backdrop .fm-gs-modal', { timeout: 8000 });
    await page.waitForTimeout(400);
    check('A1c: 图标钮入口仍同一面板（count===1）', (await page.locator('.fm-gs-backdrop').count()) === 1);
    check('A1c: .fm-gs-profile 兼容行整行退役', (await page.locator('.fm-gs-backdrop .fm-gs-profile').count()) === 0);

    // ── A2 面板结构六段：各出现一次 + 文档序 Hero→信息→成员→群Bot→聊天→危险 ──
    const shape = await page.evaluate(() => {
      const modal = document.querySelector('.fm-gs-backdrop .fm-gs-modal');
      const q = (sel) => modal.querySelectorAll(sel).length;
      const sels = ['.profile-hero', '.fm-gs-info-card', '.fm-gs-members-card', '.fm-gs-nav-card', '.fm-gs-chat-card', '.profile-danger-card'];
      const nodes = sels.map((sel) => modal.querySelector(sel));
      // order[i] = 第 i 段在文档序上先于第 i+1 段（六段跨两个父级，用 compareDocumentPosition）
      const order = [];
      for (let i = 0; i + 1 < nodes.length; i++) {
        const a = nodes[i], b = nodes[i + 1];
        order.push(!!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
      }
      return {
        hero: q('.profile-hero'), info: q('.fm-gs-info-card'), members: q('.fm-gs-members-card'),
        nav: q('.fm-gs-nav-card'), chat: q('.fm-gs-chat-card'), danger: q('.profile-danger-card'),
        order, profileCard: modal.dataset.profileCard || '',
      };
    });
    check('A2: Hero 恰一次', shape.hero === 1, JSON.stringify(shape));
    check('A2: 信息卡恰一次', shape.info === 1);
    check('A2: 成员卡恰一次', shape.members === 1);
    check('A2: 群Bot/@提示卡恰一次', shape.nav === 1);
    check('A2: 聊天卡恰一次', shape.chat === 1);
    check('A2: 危险卡恰一次', shape.danger === 1);
    check('A2: 六段文档序 = Hero→信息→成员→群Bot→聊天→危险（compareDocumentPosition 两两判）',
      shape.order.every(Boolean), JSON.stringify(shape.order));
    check('A2: data-profile-card = group-profile（反绕过扫描寻址面）', shape.profileCard === 'group-profile');

    // ── A3 Hero：群名 + 群聊徽标 + 副题「4 名成员 · 2 个 Bot」 ──
    check('A3a: Hero 名 = 群名', (await rowText(page, '.fm-gs-backdrop .profile-hero-name')) === '产品设计评审组');
    check('A3b: Hero 徽标 = 群聊', (await rowText(page, '.fm-gs-backdrop .profile-hero-pill')) === '群聊');
    check('A3c: Hero 副题 = 「4 名成员 · 2 个 Bot」',
      (await rowText(page, '.fm-gs-backdrop .profile-hero-sub')) === '4 名成员 · 2 个 Bot');

    // ── A4 信息卡三行：群聊名称（行内输入）/ 群公告 / 我的群备注 ──
    check('A4a: 群聊名称行内输入在卡（值 = 群名）',
      (await page.inputValue('.fm-gs-backdrop .fm-gs-title-row input')) === '产品设计评审组');
    check('A4b: 群公告导航行在卡', (await page.locator('.fm-gs-backdrop [data-fm-gs-nav="announcement"]').count()) === 1);
    check('A4c: 我的群备注导航行在卡（值回读 = wire remark）',
      (await rowText(page, '.fm-gs-backdrop [data-fm-gs-nav="group-remark"] .set-nav-val')) === '评审群');

    // ── A5 成员网格：4 人 + 2 Bot 格（带徽标、非交互、无 data-user-id）+ 双添加钮 ──
    const memberShape = await page.evaluate(() => {
      const modal = document.querySelector('.fm-gs-backdrop .fm-gs-modal');
      const humans = [...modal.querySelectorAll('.fm-gs-mem[data-user-id]')];
      const bots = [...modal.querySelectorAll('.fm-gs-mem[data-bot-id]')];
      return {
        humans: humans.length,
        humanNames: humans.map((n) => n.querySelector('.fm-member-name')?.textContent),
        bots: bots.length,
        botNames: bots.map((n) => n.querySelector('.fm-member-name')?.textContent),
        botTags: bots.map((n) => n.querySelector('.fm-gs-bot-flag')?.textContent),
        botInteractive: bots.filter((n) => n.tagName === 'BUTTON').length,
        addMember: modal.querySelectorAll('.fm-gs-add').length,
        addBot: modal.querySelectorAll('.fm-gs-add-bot').length,
      };
    });
    check('A5a: 人工成员 4 格', memberShape.humans === 4, JSON.stringify(memberShape.humanNames));
    check('A5b: Bot 格 2 枚且名字正确', memberShape.bots === 2 && memberShape.botNames.join(',') === '小红薯,设计搭子', JSON.stringify(memberShape.botNames));
    check('A5c: Bot 格全部带 Bot 徽标', memberShape.botTags.every((t) => t === 'Bot'), JSON.stringify(memberShape.botTags));
    check('A5d: Bot 格非交互（span，点格不开半档详情）', memberShape.botInteractive === 0);
    check('A5e: owner 视角 = 添加成员 + 添加 Bot 双钮',
      memberShape.addMember === 1 && memberShape.addBot === 1);

    // ── A6 群 Bot 行值 = 「2 · 待批准 1」+ @ 使用提示行 ──
    check('A6a: 群 Bot 行值 = 「2 · 待批准 1」',
      (await rowText(page, '.fm-gs-backdrop [data-fm-gs-nav="bots"] .set-nav-val')) === '2 · 待批准 1');
    check('A6b: @ 使用提示行在卡（「输入框打 @ 可提及 Bot」）',
      (await rowText(page, '.fm-gs-backdrop .fm-gs-mention-hint')) === '输入框打 @ 可提及 Bot');

    // ── A7 聊天卡：置顶真开关 / 免打扰禁用空位 / 搜索行 ──
    check('A7a: 置顶开关在卡', (await page.locator('.fm-gs-backdrop [data-fm-gs-toggle="pinned"]').count()) === 1);
    const mute = await page.evaluate(() => {
      const t = document.querySelector('.fm-gs-backdrop [data-fm-gs-toggle="muted-pending"]');
      return t ? { disabled: t.disabled, ariaDisabled: t.getAttribute('aria-disabled'), hint: t.closest('.fm-gs-mute-ctl')?.querySelector('.fm-gs-pending-hint')?.textContent } : null;
    });
    check('A7b: 免打扰 = 禁用开关 + 「待服务端」提示（不发无效请求）',
      !!mute && mute.disabled === true && mute.hint === '待服务端', JSON.stringify(mute));
    check('A7c: 聊天记录搜索行在卡', (await page.locator('.fm-gs-backdrop [data-fm-gs-nav="search"]').count()) === 1);

    // ── A8 置顶 PUT：点开关 → PUT /api/conversations/pinned {key:'conv:g-1',pinned:true} ──
    await page.click('.fm-gs-backdrop [data-fm-gs-toggle="pinned"]');
    await page.waitForTimeout(500);
    check('A8: 置顶走服务端双写（PUT + key/pinned 载荷）',
      PINNED_PUTS.length === 1 && PINNED_PUTS[0].key === 'conv:g-1' && PINNED_PUTS[0].pinned === true,
      JSON.stringify(PINNED_PUTS));

    // ── A9 我的群备注子页：fill → #fm-gs-save-fab → PUT 回读一致 ──
    await page.click('.fm-gs-backdrop [data-fm-gs-nav="group-remark"]');
    await page.waitForSelector('.fm-gs-backdrop [data-profile-subpage="group-remark"]', { timeout: 6000 });
    await page.fill('.fm-gs-backdrop [data-fm-gs-input="remark"]', '评审群·改');
    await page.click('.fm-gs-backdrop #fm-gs-save-fab');
    await page.waitForTimeout(500);
    check('A9a: 备注子页保存走 PUT（载荷 = 新值）',
      REMARK_PUTS.length === 1 && REMARK_PUTS[0].gid === 'g-1' && REMARK_PUTS[0].body.remark === '评审群·改',
      JSON.stringify(REMARK_PUTS));
    await page.click('.fm-gs-backdrop [data-profile-subpage="group-remark"] .profile-subpage-back-btn');
    await page.waitForTimeout(300);
    check('A9b: 返回主面板后导航行回读 = 新值',
      (await rowText(page, '.fm-gs-backdrop [data-fm-gs-nav="group-remark"] .set-nav-val')) === '评审群·改');
    check('A9-closing: 免打扰族写请求全程 0（空位不发无效请求）', mutedWriteHits === 0, `hits=${mutedWriteHits}`);
    await closePanel(page);

    // ── A10 角色差：member 群（g-2）= 仅「添加 Bot」，无添加成员/移出模式 ──
    await openGroupWin(page, 'g-2');
    await openPanel(page);
    // 空名册腿：等名册可用（「添加 Bot」钮只在 roster.available 时渲染）
    await page.waitForFunction(() => !!document.querySelector('.fm-gs-backdrop .fm-gs-add-bot'), undefined, { timeout: 8000 });
    const memberView = await page.evaluate(() => {
      const modal = document.querySelector('.fm-gs-backdrop .fm-gs-modal');
      return {
        addMember: modal.querySelectorAll('.fm-gs-add').length,
        addBot: modal.querySelectorAll('.fm-gs-add-bot').length,
        dangerAction: modal.querySelector('.profile-danger-btn')?.dataset.pfAction || '',
        dangerText: modal.querySelector('.profile-danger-btn')?.textContent || '',
        heroSub: modal.querySelector('.profile-hero-sub')?.textContent || '',
      };
    });
    check('A10a: member 视角无「添加成员」钮', memberView.addMember === 0, JSON.stringify(memberView));
    check('A10b: member 视角仍有「添加 Bot」钮（所有人可见）', memberView.addBot === 1);
    check('A10c: member 危险区 = 退出群聊（leave-group）',
      memberView.dangerAction === 'leave-group' && memberView.dangerText === '退出群聊');
    check('A10d: 空名册（名册可用）Hero 副题 = 诚实 0（「2 名成员 · 0 个 Bot」；fallback 只给名册不可用面）',
      memberView.heroSub === '2 名成员 · 0 个 Bot');
    await closePanel(page);
    await page.context().close();
  }

  // ══ B+C. FIX-1 @ 弹层 / chip 化 / mentions 请求体 / S3 未命中解释卡（桌面 1440）══
  {
    const { page } = await newPage(browser);
    await openGroupWin(page, 'g-1');

    // ── B1 @ 弹层：锚 .fm-input-wrap、标题「本群可 @ 的 Bot」、候选只含 Bot ──
    await page.click('.fm-modal textarea.fm-input');
    await setComposerText(page, '@');
    await page.waitForSelector('.fm-input-wrap .mention-dropdown.on', { timeout: 6000 });
    const dd = await page.evaluate(() => {
      const wrap = document.querySelector('.fm-modal .fm-input-wrap');
      const ddEl = wrap.querySelector('#mention-dropdown.mention-dropdown.on');
      const items = [...(ddEl?.querySelectorAll('.mention-item') || [])];
      return {
        anchoredInWrap: !!ddEl,
        title: ddEl?.querySelector('.dd-group-title')?.textContent || '',
        names: items.map((n) => n.querySelector('.fm-row-name')?.textContent),
        kinds: items.map((n) => n.dataset.mentionKind || ''),
        avatars: items.map((n) => !!n.querySelector('.bot-avatar-svg, .bot-mention-avatar-img, .bot-mention-avatar-svg, .bot-mention-avatar-fallback, .fm-avatar-40')),
      };
    });
    check('B1a: 弹层锚在本窗 .fm-input-wrap（非主会话 #input-area）', dd.anchoredInWrap);
    check('B1b: 弹层标题 = 「本群可 @ 的 Bot」', dd.title === '本群可 @ 的 Bot', JSON.stringify(dd));
    check('B1c: 候选 = 本群 3 Bot（名册 2 + 本机 1），零好友/群/设备行混入（序 = rank 名称档）',
      dd.names.length === 3 && ['小红薯', '设计搭子', '速记助手'].every((n) => dd.names.includes(n))
      && dd.kinds.every((k) => k === 'bot'),
      JSON.stringify(dd.names));
    check('B1d: 候选行带头像', dd.avatars.every(Boolean));
    await page.screenshot({ path: join(EVIDENCE_DIR, 'impl-at-dropdown-desktop-light.png') });

    // ── B2 chip 化：点选「小红薯」→ 正文回显 @小红薯 + .composer-bot-chips chip ──
    await page.click('.fm-input-wrap .mention-item:has-text("小红薯")');
    await page.waitForTimeout(300);
    const chip = await page.evaluate(() => {
      const wrap = document.querySelector('.fm-modal .fm-input-wrap');
      const host = wrap?.querySelector('.composer-bot-chips');
      const c = host?.querySelector('.composer-bot-chip');
      return {
        inputValue: /** @type {HTMLTextAreaElement} */ (document.querySelector('.fm-modal textarea.fm-input')).value,
        hostInWrap: !!host,
        chipId: c?.dataset.botId || '',
        chipName: c?.dataset.botName || '',
        chipLabel: c?.querySelector('.composer-bot-chip-name')?.textContent || '',
        hasAvatar: !!c?.querySelector('.composer-bot-av, .bot-mention-avatar, [data-bot-av], span'),
        removable: !!c?.querySelector('.composer-bot-chip-remove'),
      };
    });
    check('B2a: 选中后正文 = 「@小红薯 」', chip.inputValue === '@小红薯 ', JSON.stringify(chip));
    check('B2b: chips 宿主在 .fm-input-wrap 内（fm 侧只挂 class）', chip.hostInWrap);
    check('B2c: chip 回显（data-bot-id + @名字 + 可移除）',
      chip.chipId === 'bot-1' && chip.chipName === '小红薯' && chip.chipLabel === '@小红薯' && chip.removable,
      JSON.stringify({ chipId: chip.chipId, chipName: chip.chipName, chipLabel: chip.chipLabel }));
    await page.screenshot({ path: join(EVIDENCE_DIR, 'impl-mention-chip-desktop-light.png') });

    // ── B3 发送：请求体 body + mentions=[{ownerUserId,botId}]（GBP-SCN-008 同形）──
    await page.evaluate(() => {
      const input = /** @type {HTMLTextAreaElement} */ (document.querySelector('.fm-modal textarea.fm-input'));
      input.value = '@小红薯 请安排周五评审';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.click('.fm-modal .fm-send-btn');
    await waitSent(1);
    check('B3: 群发请求体带 mentions 结构化 @（owner/bot 对）',
      SENT.length === 1 && SENT[0].gid === 'g-1' && Array.isArray(SENT[0].payload.mentions)
      && SENT[0].payload.mentions.length === 1
      && SENT[0].payload.mentions[0].ownerUserId === 'u-kai' && SENT[0].payload.mentions[0].botId === 'bot-1',
      JSON.stringify(SENT[0]?.payload));
    check('B3b: 发送后 chips 清空', (await page.locator('.fm-modal .composer-bot-chip').count()) === 0);

    // ── C1 S3 未命中：@不存在Bot 照发（无 mentions 键）+ 右对齐解释卡 ──
    await setComposerText(page, '@不存在Bot 大家好');
    await page.click('.fm-modal .fm-send-btn');
    await waitSent(2);
    await page.waitForSelector('.fm-modal .fm-mention-miss-card', { timeout: 6000 });
    const miss = await page.evaluate(() => {
      const card = document.querySelector('.fm-modal .fm-mention-miss-card');
      return {
        title: card?.querySelector('.fm-mention-miss-title')?.textContent || '',
        note: card?.querySelector('.fm-mention-miss-note')?.textContent || '',
        avail: card?.querySelector('.fm-mention-miss-avail')?.textContent || '',
        availBold: [...(card?.querySelectorAll('.fm-mention-miss-avail b') || [])].map((b) => b.textContent),
        hasIcon: !!card?.querySelector('.fm-mention-miss-icon'),
      };
    });
    check('C1a: 消息照发且请求体无 mentions 键（命中空 = 逐字节同形）',
      SENT.length === 2 && SENT[1].payload.body === '@不存在Bot 大家好' && SENT[1].payload.mentions === undefined,
      JSON.stringify(SENT[1]?.payload));
    check('C1b: 解释卡标题 = 「没有叫「不存在Bot」的群 Bot」', miss.title === '没有叫「不存在Bot」的群 Bot', JSON.stringify(miss));
    check('C1c: 解释卡说明 = 「消息已发送，但不会触发任何 Bot」', miss.note === '消息已发送，但不会触发任何 Bot');
    check('C1d: 本群可 @ 清单 = 全部候选名（bold DOM，非 innerHTML）',
      miss.avail.startsWith('本群可 @：') && miss.availBold.join(',') === '小红薯,设计搭子,速记助手',
      JSON.stringify(miss.availBold));
    check('C1e: 解释卡带 amber 感叹图标（内联 SVG）', miss.hasIcon);
    await page.screenshot({ path: join(EVIDENCE_DIR, 'impl-mention-miss-card-desktop-light.png') });

    await page.context().close();
  }

  // ══ D. 方案 B 只读封条（桌面 1440；作者令 2026-12-22 22:25 覆写方案 A 换卡渲染，
  //    23:35「这好像有点重叠」⇒ 文字输入封住不可见；03:32「两边的按钮怎么没了…
  //    终止是肯定可以点的」⇒ 按钮照常显示、终止/跳过不封可点）══
  {
    const { page } = await newPage(browser);
    // 等 Bot 缓存到手（bot:true ⇒ boot 拍 ensureBotsLoaded；只读条判据源）
    await page.waitForFunction(async () => {
      const b = await import('/js/botMode.js');
      return b.getCachedBots().some((x) => x && x.sessionId === 'bot-sess-a');
    }, undefined, { timeout: 10000 });

    // 切到 Bot 会话（bot.group 已绑定）⇒ 按钮照常显示、仅文字输入封住 + 封条中间独占浮跳转胶囊
    await page.evaluate(async () => {
      const sb = await import('/js/sidebar.js');
      sb.switchToSession('bot-sess-a');
    });
    await page.waitForSelector('#input-bar.is-bot-group-readonly', { timeout: 8000 });
    const ro = await page.evaluate(() => {
      const bar = document.getElementById('input-bar');
      const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('input'));
      const wrap = bar?.querySelector('#input-wrap');
      const seal = bar?.querySelector('.bot-group-readonly-seal');
      const btn = /** @type {HTMLButtonElement|null} */ (seal?.querySelector('.bot-group-readonly-bar'));
      const sendBtn = bar?.querySelector('#send-btn');
      const orb = document.getElementById('mic-orb-wrap');
      const attach = document.getElementById('attach-btn');
      return {
        readonlyClass: bar?.classList.contains('is-bot-group-readonly') || false,
        inputDisabled: !!input && input.disabled,
        sealInWrap: !!seal && !!wrap?.contains(seal),
        t1: btn?.querySelector('.bgr-t1')?.textContent || '',
        t2: btn?.querySelector('.bgr-t2')?.textContent || '',
        goIcon: !!btn?.querySelector('.bgr-go [data-lucide="arrow-right"], .bgr-go svg'),
        usersIcon: !!btn?.querySelector('.bgr-ic [data-lucide="users"], .bgr-ic svg'),
        wrapBoxIntact: !!wrap && wrap.getBoundingClientRect().width > 0 && wrap.getBoundingClientRect().height > 0,
        inputHidden: !!input && getComputedStyle(input).visibility === 'hidden',
        orbVisible: !!orb && getComputedStyle(orb).visibility !== 'hidden',
        attachVisible: !!attach && getComputedStyle(attach).visibility !== 'hidden',
        sendVisible: !!sendBtn && getComputedStyle(sendBtn).visibility !== 'hidden',
        sendPointerNone: sendBtn ? getComputedStyle(sendBtn).pointerEvents === 'none' : null,
        sealPointerAuto: seal ? getComputedStyle(seal).pointerEvents !== 'none' : null,
        pillIsButton: btn?.tagName === 'BUTTON',
      };
    });
    check('D1a: #input-bar 挂 is-bot-group-readonly', ro.readonlyClass);
    check('D1b: 主输入框 disabled（直接输入关闸）', ro.inputDisabled);
    check('D1c: 封条叠在 #input-wrap 内（按钮照常显示，仅文字输入封住不可见）',
      ro.sealInWrap && ro.wrapBoxIntact && ro.inputHidden && ro.orbVisible && ro.attachVisible && ro.sendVisible,
      JSON.stringify({ sealInWrap: ro.sealInWrap, wrapBoxIntact: ro.wrapBoxIntact, inputHidden: ro.inputHidden, orbVisible: ro.orbVisible, attachVisible: ro.attachVisible, sendVisible: ro.sendVisible }));
    check('D1d: 跳转胶囊文案 = 「速记助手 在「产品设计评审组」待命」+ 只读提示',
      ro.t1 === '速记助手 在「产品设计评审组」待命' && ro.t2 === '此会话已只读 · 点按前往群里 @ 它',
      JSON.stringify({ t1: ro.t1, t2: ro.t2 }));
    check('D1e: 跳转胶囊 = button + Users 圆 + 绿圆箭头（图标在位）',
      ro.pillIsButton && ro.usersIcon && ro.goIcon);
    check('D1f: 交互封死：发送键 pointer-events:none + 封条自身吃指针',
      ro.sendPointerNone === true && ro.sealPointerAuto === true,
      JSON.stringify({ sendPointerNone: ro.sendPointerNone, sealPointerAuto: ro.sealPointerAuto }));
    // 作者 03:32 令「终止是肯定可以点的」：中断腿（#stop-btn）不得被只读 CSS 封——
    // display:none 是生成期默认态（app 自管），这里只断言级联值未被我方规则改写
    // （pointer-events 保持 auto、visibility 保持 visible；display:none 下
    // getComputedStyle 照常返回级联值，无需强改内联样式）。
    const stopProbe = await page.evaluate(() => {
      const stop = document.getElementById('stop-btn');
      if (!stop) return null;
      const cs = getComputedStyle(stop);
      return { pointerOk: cs.pointerEvents !== 'none', visibilityOk: cs.visibility !== 'hidden' };
    });
    check('D1g: 终止按钮不被只读 CSS 封（可点可用，作者 03:32 令）',
      !!stopProbe && stopProbe.pointerOk && stopProbe.visibilityOk, JSON.stringify(stopProbe));
    await page.screenshot({ path: join(EVIDENCE_DIR, 'impl-readonly-jump-desktop-light.png') });

    // ── D2 点按跳群：fm 群窗打开 + 草稿预填 @ 该 Bot ──
    await page.click('.bot-group-readonly-bar');
    await page.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 8000 });
    await page.waitForSelector('.fm-main-head .fm-gs-open', { timeout: 8000 });
    check('D2: 点按只读条跳到对应群（fm 群窗打开，身份头 = 群名）',
      (await rowText(page, '.fm-main-head .fm-modal-name')) === '产品设计评审组');
    const prefill = await page.evaluate(() => {
      const el = /** @type {HTMLTextAreaElement|null} */ (document.querySelector('.fm-modal textarea.fm-input'));
      return el ? el.value : '';
    });
    check('D2b: 跳转带上 @（群窗草稿预填「@速记助手 」）', prefill.startsWith('@速记助手 '), JSON.stringify(prefill));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // ── D3 出群卸载：服务端解除 bot.group + FM_GROUPS_CHANGED ⇒ 只读封条摘除、输入恢复 ──
    OWN_BOTS[0].group = undefined;
    await page.evaluate(() => { window.dispatchEvent(new CustomEvent('fm-groups-changed')); });
    await page.waitForFunction(() => !document.getElementById('input-bar')?.classList.contains('is-bot-group-readonly'), undefined, { timeout: 8000 });
    const after = await page.evaluate(() => {
      const bar = document.getElementById('input-bar');
      const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('input'));
      const sendBtn = document.getElementById('send-btn');
      return {
        readonlyGone: !bar?.classList.contains('is-bot-group-readonly'),
        sealGone: !bar?.querySelector('.bot-group-readonly-seal'),
        inputEnabled: !!input && !input.disabled,
        inputVisibleBack: !!input && getComputedStyle(input).visibility !== 'hidden',
        sendVisibleBack: !!sendBtn && getComputedStyle(sendBtn).visibility !== 'hidden',
      };
    });
    check('D3: 出群后只读 chrome 整体卸载 + 输入恢复（GBP-SCN-016）',
      after.readonlyGone && after.sealGone && after.inputEnabled && after.inputVisibleBack && after.sendVisibleBack, JSON.stringify(after));
    // 夹具归还：D3 的置空是**进程级**变异（/api/bots 桩读同一数组），不归还 ⇒
    // 后续段（G 视觉矩阵的新页面 boot）取到无绑定 Bot，只读态永不闭合。
    OWN_BOTS[0].group = GROUP_BINDING;
    await page.context().close();
  }

  // ══ E. 手机层 390（亮/暗截图：三点菜单并项 + 合并面板 + @ 弹层）══
  for (const scheme of ['light', 'dark']) {
    const { page } = await newPage(browser, { width: 390, height: 844 }, { colorScheme: scheme, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    // 手机层活动栏 #messages-btn 不渲染 ⇒ 走底部 dock 五键（_mobile-dock-nav 同款）
    await page.click('#mobile-dock .dock-key[data-dock="messages"]');
    await page.waitForSelector('.fm-conv-row[data-conversation-id="g-1"]:visible', { timeout: 10000 });
    await page.locator('.fm-conv-row[data-conversation-id="g-1"]:visible').first().click();
    await page.waitForSelector('.mobile-page[data-page="conversation"].live .mh-sess-head', { timeout: 10000 });
    await waitRoster(page, 'g-1');
    await page.waitForTimeout(400);

    // 三点菜单 = 单项「群资料」（原「查看资料」+「群设置」两项并成一项）
    await page.click('.mobile-page[data-page="conversation"].live .mh-sess-more');
    await page.waitForSelector('.fm-context-menu', { timeout: 6000 });
    // 菜单容器里有返回手势 affordance（空文案 button，conversation-heads-unify 同款排除）
    const menuItems = await page.$$eval('.fm-context-menu button', (els) => els.map((e) => e.textContent.trim()).filter((t) => t));
    check(`E-${scheme}: 群三点菜单 = 单项「群资料」`, menuItems.length === 1 && menuItems[0] === '群资料', JSON.stringify(menuItems));
    await page.click('.fm-context-menu button');
    await page.waitForSelector('.mobile-subpage[data-subpage="group-settings"] .fm-group-settings', { timeout: 8000 });
    await page.waitForTimeout(600);
    const mobileShape = await page.evaluate(() => {
      const host = document.querySelector('.mobile-subpage[data-subpage="group-settings"]');
      return {
        capsule: host?.querySelector('.mobile-panel-capsule')?.textContent?.trim() || '',
        hero: !!host?.querySelector('.profile-hero'),
        heroSub: host?.querySelector('.profile-hero-sub')?.textContent || '',
        bots: host?.querySelectorAll('.fm-gs-mem[data-bot-id]').length || 0,
        addMember: host?.querySelectorAll('.fm-gs-add').length || 0,
        addBot: host?.querySelectorAll('.fm-gs-add-bot').length || 0,
        hint: host?.querySelector('.fm-gs-mention-hint')?.textContent || '',
      };
    });
    check(`E-${scheme}: 手机面板头胶囊 = 「群资料」`, mobileShape.capsule === '群资料', JSON.stringify(mobileShape));
    check(`E-${scheme}: 手机面板 Hero/副题/Bot 格/双添加钮/@提示同拍`,
      mobileShape.hero && mobileShape.heroSub === '4 名成员 · 2 个 Bot' && mobileShape.bots === 2
      && mobileShape.addMember === 1 && mobileShape.addBot === 1
      && mobileShape.hint === '输入框打 @ 可提及 Bot', JSON.stringify(mobileShape));
    await page.screenshot({ path: join(EVIDENCE_DIR, `impl-panel-mobile-${scheme}.png`) });
    await page.context().close();
  }

  // ══ F. 桌面亮/暗双主题合并面板截图（结构证据帧）══
  for (const scheme of ['light', 'dark']) {
    const { page } = await newPage(browser, { width: 1440, height: 900 }, { colorScheme: scheme });
    await openGroupWin(page, 'g-1');
    await openPanel(page);
    await page.screenshot({ path: join(EVIDENCE_DIR, `impl-panel-desktop-${scheme}.png`) });
    await closePanel(page);
    await page.context().close();
  }

  // ══ G. 只读封条视觉矩阵（作者令 2026-12-22 22:25：{桌面 1440, 手机 390} × {亮, 暗}
  //    四帧 —— 方案 A「整块换卡」→ 方案 B「原输入行原样 + 中间封条」改前/改后对读
  //    证据；跨批复跑用 GPM_EVIDENCE_DIR 分目录，禁覆写他批帧）══
  for (const vp of [
    { tag: 'desktop', width: 1440, height: 900, mobile: false },
    { tag: 'mobile', width: 390, height: 844, mobile: true },
  ]) {
    for (const scheme of ['light', 'dark']) {
      const { page } = await newPage(browser, { width: vp.width, height: vp.height },
        { colorScheme: scheme, isMobile: vp.mobile, hasTouch: vp.mobile, deviceScaleFactor: 2 });
      await page.waitForFunction(async () => {
        const b = await import('/js/botMode.js');
        return b.getCachedBots().some((x) => x && x.sessionId === 'bot-sess-a');
      }, undefined, { timeout: 10000 });
      await page.evaluate(async () => {
        const sb = await import('/js/sidebar.js');
        sb.switchToSession('bot-sess-a');
      });
      await page.waitForSelector('#input-bar.is-bot-group-readonly', { timeout: 8000 });
      // 手机层：会话视图 = 页册 'chat' 根（navController 栈模型 stack[0] ∈ 'chat' ∪
      // 五栏根）；switchToSession 只切主窗会话态，手机页册仍停在 'messages' ⇒
      // 须 pushPage('chat')（内部转 openMobileChat）把会话根顶到栈顶再拍。
      if (vp.mobile) {
        await page.evaluate(async () => {
          const nav = await import('/js/mobile/navController.js');
          nav.pushPage('chat');
        });
        await page.waitForFunction(() => !document.body.classList.contains('mf-page-open'), undefined, { timeout: 8000 });
      }
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(EVIDENCE_DIR, `readonly-overlay-${vp.tag}-${scheme}.png`) });
      await page.context().close();
    }
  }
} catch (err) {
  failed++;
  console.error('FATAL', err && (err.stack || err.message || err));
} finally {
  await browser.close();
  originServer.close();
}

console.log(`\n${failed === 0 ? 'ALL CHECKS PASSED' : 'FAILED'}  (${passed} passed, ${failed} failed)`);
process.exit(failed === 0 ? 0 : 1);
