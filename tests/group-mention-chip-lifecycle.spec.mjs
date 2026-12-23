// group-mention-chip-lifecycle.spec.mjs — 群窗 @ 芯片生命周期验收（bug/mention-chip-bugs-20261223）。
//
// 作者报障（2026-12-23 21:59，附截图）：群聊输入框卡灰字「@Auto」删不掉（退格删不掉、
// 光标进不去）。本 spec 钉住芯片生命周期四条腿 + 一条 wire 腿：
//   M1 弹层：群窗输入 `@` ⇒ 候选弹层 = 本群 Bot 名册 + 本群成员；`#` 不弹（#5883 既有令）。
//   M2 拾取：点候选 ⇒ 正文 `@小红薯 ` + 芯片（头像 + @名 + ×）同步渲染。
//   M3 整块退格：光标在令牌尾 ⇒ 一次 Backspace 删净正文与芯片（既有能力，回归钉）。
//   M4 芯片 ×（REGRESSION）：移除域 = 渲染芯片的同一份群域 targets —— 改前拿全局
//      快照重推，群专属 Bot（小红薯不在"我名下 Bot"）/ 非好友成员（林一舟不在好友表）
//      匹配不到 ⇒ × 静默 no-op，芯片删不掉。
//   M5 发送后芯片收口（REGRESSION）：附件+正文腿清空走唯一入口 setComposerText ——
//      改前裸写 `value=''` 不发 `composer-text-set` ⇒ 群窗芯片残留（正文已空、退格
//      无字可删、芯片点不进 = 作者实拍形态）。乐观腿与成功腿都钉。
//   M6 mentions wire：发送正文含 @群Bot ⇒ 请求体带 [{ownerUserId,botId}]（GBP-SCN-008 回归钉）。
// 截图：亮/暗两色芯片态 + 弹层态 + × 后态 + 附件发送后态（改前跑 = 残留铁证）。
// 证据目录：env MENTION_CHIP_EVIDENCE_DIR（缺省 = 仓 tmp 惯例位）。
//
// 🔴 驱动面：真 web 树（真 index.html / 真模块图 / 真 CSS）+ route 桩（REST/WS 零后端）
//   —— 范式参照 tests/group-bot-web.spec.mjs。零宿主实例依赖（不碰 :6138 / :8080）。
//   夹具 = 群「产品设计评审组」（成员 Kai / Mashiro / 林一舟 / 我；群 Bot 小红薯、
//   设计搭子）；"我名下 Bot" 故意**不含**小红薯、好友表故意**不含**林一舟 ——
//   正是「只在群域存在」的回归形态。
//
// Run: node tests/group-mention-chip-lifecycle.spec.mjs   （退出码 0 = 全绿）

import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const EVIDENCE_DIR = process.env.MENTION_CHIP_EVIDENCE_DIR
  || join(HERE, '..', '..', 'tmp', 'task-mention-chip-bugs-20261223', 'evidence');
mkdirSync(EVIDENCE_DIR, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ── 夹具 ────────────────────────────────────────────────────────────────────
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
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const SELF_ID = 'me-account';
// "我名下 Bot"：故意**不含**群 Bot 小红薯/设计搭子（全局快照缺它 ⇒ × 回归形态）。
const OWN_BOTS = [
  { id: 'bot-own-1', name: '速记助手', isDefault: false, intro: '会议纪要与待办整理', avatar: null },
  { id: 'bot-default', name: 'Nebula', isDefault: true, intro: '默认智能体', avatar: null },
];
// 好友表：故意**不含** 林一舟（群成员芯片 × 的第二回归形态）。
const FRIENDS = [
  { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI },
  { userId: 'u-mashiro', username: 'mashiro', display_name: 'Mashiro', avatar: AV_MASHIRO },
];
const GROUPS = [
  {
    groupId: 'g-1', title: '产品设计评审组', role: 'owner', memberCount: 4, unreadCount: 0,
    memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }, { userId: 'u-mashiro', avatar: AV_MASHIRO }, { userId: 'u-lin', avatar: AV_LIN }, { userId: SELF_ID, avatar: AV_ME }],
    lastMessage: null, selfUserId: SELF_ID,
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
};
// 群 Bot 名册（服务端权威 owner/bot 对）：小红薯 = 群专属 Bot（不在全局快照）。
const ROSTER = {
  'g-1': {
    selfUserId: SELF_ID,
    bots: [
      { ownerUserId: 'u-kai', botId: 'bot-1', displayName: '小红薯', state: 'approved', intro: '产品群的答疑与盘点助手', hostDeviceId: 'dev-kai', hostDeviceOnline: true, createdAtMs: T0 - 86400e3, activatedAtMs: T0 - 3600e3 },
      { ownerUserId: 'u-mashiro', botId: 'bot-2', displayName: '设计搭子', state: 'approved', intro: '设计稿巡检提醒', hostDeviceId: 'dev-mashiro', hostDeviceOnline: false, createdAtMs: T0 - 72000e3, activatedAtMs: T0 - 70000e3 },
    ],
    pendingBots: [],
  },
};
const GROUP_MSGS = [
  { id: 101, senderId: 'u-kai', kind: 'text', body: '设计稿已经放到共享盘了，大家抽空看下第三版的交互标注。', createdAt: iso(T0 - 5400e3), attachments: [] },
  { id: 102, senderId: SELF_ID, kind: 'text', body: '收到，今晚我过一遍。', createdAt: iso(T0 - 4800e3), attachments: [] },
];

/** Node 侧捕获的群发请求（POST /api/groups/g-1/messages）。 */
const SENT = [];
let srvSeq = 100;

// ── 落点源 + 路由桩 ─────────────────────────────────────────────────────────
const originServer = http.createServer((_req, res) => { res.writeHead(200); res.end('fixture-origin'); });
const ORIGIN = await new Promise((resolve) => {
  originServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${originServer.address().port}`));
});

let push = () => {};
let consoleErrors = [];

async function newPage(browser, viewport = { width: 1280, height: 800 }, extraContext = {}) {
  const context = await browser.newContext({ viewport, ...extraContext });
  const page = await context.newPage();
  consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    if (p === '/' || p === '/index.html') {
      return route.fulfill({ status: 200, contentType: 'text/html', body: readFileSync(join(WEB, 'index.html')) });
    }
    if (p === '/api/conversations') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (p === '/api/neblink/status') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        loggedIn: true,
        relay: { available: true, authRejected: false, lastRejectedStatusCode: null, lastRejectedAt: null, selfHeal: 'not-attempted' },
        device: { id: 'self-1', name: '本机', platform: 'windows', userDescription: '', avatarUrl: AV_ME, email: 'qa@example.com' },
        peers: [],
      }) });
    }
    if (p === '/api/friends') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: FRIENDS, incoming: [], outgoing: [] }) });
    }
    if (p === '/api/groups') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUPS) });
    if (p === '/api/groups/invites') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"incoming":[]}' });
    if (p === '/api/bots' && method === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: OWN_BOTS }) });
    }
    // 群 Bot 名册（群窗 @ 候选/chips 数据源；开窗即拉）
    let m = p.match(/^\/api\/groups\/([^/]+)\/bots$/);
    if (m && method === 'GET') {
      const gid = decodeURIComponent(m[1]);
      const roster = ROSTER[gid];
      if (!roster) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [], selfUserId: SELF_ID }) });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(roster) });
    }
    // 群成员名册（群窗 @ 成员候选数据源）
    m = p.match(/^\/api\/groups\/([^/]+)\/members$/);
    if (m && method === 'GET') {
      const gid = decodeURIComponent(m[1]);
      const env = MEMBERS[gid] || { selfUserId: SELF_ID, members: [] };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(env) });
    }
    // 群发（批3 契约同形：POST /api/groups/{id}/messages）
    m = p.match(/^\/api\/groups\/([^/]+)\/messages$/);
    if (m && method === 'POST') {
      const gid = decodeURIComponent(m[1]);
      let body = {};
      try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* 容忍 */ }
      SENT.push({ gid, payload: body });
      srvSeq += 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        messageId: 'srv-' + srvSeq, conversationId: gid, createdAt: iso(T0), selfUserId: SELF_ID,
      }) });
    }
    // 附件整件上传桩
    if (p === '/api/attachments' && method === 'POST') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, attachmentId: 'att-1' }) });
    }
    m = p.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (m) {
      const cid = decodeURIComponent(m[1]);
      const after = Math.max(0, Math.floor(Number(url.searchParams.get('after')) || 0));
      const rows = (cid === 'g-1' ? GROUP_MSGS : []).filter((x) => Number.isFinite(Number(x.id)) && Number(x.id) > after);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    }
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    if (p === '/agents/sess-1/agent.json' || /^\/agents\/[^/]+\/agent\.json$/.test(p)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ name: 'Nebula', displayName: 'Nebula' }) });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    const send = (o) => ws.send(JSON.stringify(o));
    push = send;
    const sendConfig = () => send({ type: 'configData', config: '{"features":{"friends":true,"bot":true}}', configured: true, onboarding: 'done', models: [], defaults: {} });
    const sendSessions = () => send({ type: 'sessionList', sessions: [
      { id: 'sess-1', name: '主会话', agentName: 'Nebula' },
    ], folders: [], activeId: 'sess-1' });
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') { send({ type: 'pong' }); return; }
      if (msg.type === 'getConfig') sendConfig();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') sendSessions();
      else if (msg.type === 'getHistory') {
        send({ type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId, hasMore: false, offset: 0, total: 1,
          messages: [{ type: 'user', text: 'boot seed（群窗 @ 芯片生命周期夹具）', timestamp: T0 - 300000 }] });
      }
    });
  });

  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(async () => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === 'sess-1' && s.ws && s.ws.readyState === 1;
  }, undefined, { timeout: 20000 });
  await page.click('#messages-btn'); // 消息面导航（参照 group-bot-web.spec.mjs P4 步）
  try {
    await page.waitForSelector('#fm-conversations .fm-conv-row', { timeout: 10000 });
  } catch (e) {
    const dbg = await page.evaluate(() => ({
      hasBtn: !!document.querySelector('#messages-btn'),
      hasConvHost: !!document.querySelector('#fm-conversations'),
      convHostLen: (document.querySelector('#fm-conversations') || { innerHTML: '' }).innerHTML.length,
      bodyLen: document.body.innerHTML.length,
      overlays: Array.from(document.querySelectorAll('[id]')).map((n) => n.id).filter((id) => /fm|conv|overlay/.test(id)).slice(0, 20),
    }));
    console.error('[debug] conv list absent:', JSON.stringify(dbg), 'consoleErrors:', JSON.stringify(consoleErrors));
    throw e;
  }
  await page.waitForSelector('.fm-conv-row[data-conversation-id="g-1"]', { timeout: 10000 });
  await page.click('.fm-conv-row[data-conversation-id="g-1"]');
  await page.waitForSelector('#fm-chat-overlay textarea.fm-input', { timeout: 15000 });
  await page.waitForTimeout(600); // 名册/成员缓存落定（fetchGroupBotRoster 开窗腿）
  return { page, context };
}

// ── 页侧读数 helper ─────────────────────────────────────────────────────────
const composerSel = '#fm-chat-overlay textarea.fm-input';
const chipSel = '#fm-chat-overlay .composer-bot-chip';
const dropdownSel = '#mention-dropdown.mention-dropdown';

/** 输入框 + 芯片宿主联合读数。 */
const composerState = (page) => page.evaluate((sel) => {
  const input = document.querySelector(sel);
  const host = input && input.closest('.fm-input-wrap')?.querySelector('.composer-bot-chips');
  const chip = host && host.querySelector('.composer-bot-chip');
  return {
    value: input ? input.value : null,
    chipCount: host ? host.childElementCount : -1,
    chipKind: chip ? chip.getAttribute('data-mention-kind') : null,
    chipBotId: chip ? chip.getAttribute('data-bot-id') : null,
    chipName: chip ? (chip.querySelector('.composer-bot-chip-name') || {}).textContent || null : null,
  };
}, composerSel);

/** 打开群窗 + 经弹层拾取一名候选（真实用户路径：输入 @ → 点候选行）。 */
async function pickMention(page, name) {
  await page.fill(composerSel, '');
  await page.click(composerSel);
  await page.type(composerSel, '@');
  await page.waitForSelector(`${dropdownSel} .mention-item`, { timeout: 8000 });
  const row = page.locator(`${dropdownSel} .mention-item`, { hasText: name }).first();
  await row.click();
  await page.waitForTimeout(250);
}

async function waitSent(atLeast, timeoutMs = 8000) {
  const t0 = Date.now();
  while (SENT.length < atLeast && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 100));
}

// ════════════════════════════════════════════════════════════════════════
let passed = 0, failed = 0;
const check = (name, ok, extra = '') => {
  passed += ok ? 1 : 0; failed += ok ? 0 : 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};
const shot = (page, name) => page.screenshot({ path: join(EVIDENCE_DIR, name) });

const browser = await chromium.launch({ headless: process.env.HEADLESS !== '0' });
const { page } = await newPage(browser);
const theme = (t) => page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);

try {
  // ── M1 群窗 @ 弹层 = 本群 Bot + 本群成员；`#` 不弹 ─────────────────────────
  await page.fill(composerSel, '');
  await page.click(composerSel);
  await page.type(composerSel, '@');
  await page.waitForSelector(`${dropdownSel} .mention-item`, { timeout: 8000 });
  const popupNames = await page.evaluate((sel) =>
    Array.from(document.querySelectorAll(`${sel} .fm-row-name`)).map((n) => (n.textContent || '').trim()), dropdownSel);
  check('M1 群窗输入 @ ⇒ 弹层含本群 Bot（小红薯/设计搭子）与本群成员（林一舟）',
    popupNames.includes('小红薯') && popupNames.includes('设计搭子') && popupNames.includes('林一舟'),
    JSON.stringify(popupNames));
  await shot(page, '01-light-mention-popup.png');
  await page.keyboard.press('Escape');

  await page.fill(composerSel, '#');
  await page.waitForTimeout(400);
  // 弹层可见态 = `.on` 类（closeTokenDropdown 摘类 + 清行，见 tokenComplete.js:373）。
  const hashPopupGone = await page.evaluate((sel) => {
    const dd = document.querySelector(sel);
    return !dd || (!dd.classList.contains('on') && dd.querySelectorAll('.mention-item').length === 0);
  }, dropdownSel);
  check('M1b 群窗输入 # ⇒ 不弹项目/待办浮层（#5883 触发域白名单）', hashPopupGone === true);
  await page.fill(composerSel, '');

  // ── M2 拾取 ⇒ 芯片渲染 ────────────────────────────────────────────────────
  await pickMention(page, '小红薯');
  let st = await composerState(page);
  check('M2 点候选小红薯 ⇒ 正文 @小红薯 + 群 Bot 芯片（data-bot-id=bot-1）同步渲染',
    st.value === '@小红薯 ' && st.chipCount === 1 && st.chipKind === 'bot' && st.chipBotId === 'bot-1' && st.chipName === '@小红薯',
    JSON.stringify(st));
  await theme('light'); await page.waitForTimeout(200);
  await shot(page, '02-light-composer-chip.png');
  await theme('dark'); await page.waitForTimeout(200);
  await shot(page, '03-dark-composer-chip.png');
  await theme('light');

  // ── M3 整块退格 ───────────────────────────────────────────────────────────
  await page.focus(composerSel);
  await page.evaluate((sel) => {
    const input = document.querySelector(sel);
    input.setSelectionRange(input.value.length, input.value.length);
  }, composerSel);
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(200);
  st = await composerState(page);
  check('M3 光标在令牌尾一次 Backspace ⇒ 正文与芯片同时删净', st.value === '' && st.chipCount === 0, JSON.stringify(st));
  await shot(page, '04-light-after-backspace.png');

  // ── M4 芯片 × 移除（REGRESSION：群专属 Bot 不在全局快照）──────────────────
  await pickMention(page, '小红薯');
  st = await composerState(page);
  check('M4a 重新拾取 ⇒ 芯片在位', st.chipCount === 1 && st.value === '@小红薯 ', JSON.stringify(st));
  await page.click('#fm-chat-overlay .composer-bot-chip-remove');
  await page.waitForTimeout(250);
  st = await composerState(page);
  check('M4b 点芯片 × ⇒ 群专属 Bot 芯片与正文同时删净（改前：全局快照匹配不到 ⇒ no-op 残留）',
    st.value === '' && st.chipCount === 0, JSON.stringify(st));
  await shot(page, '05-light-after-x-remove.png');

  // ── M5 成员芯片 ×（REGRESSION：非好友成员不在全局快照）────────────────────
  await pickMention(page, '林一舟');
  st = await composerState(page);
  check('M5a 拾取成员林一舟 ⇒ friend 芯片渲染', st.chipCount === 1 && st.chipKind === 'friend' && st.chipName === '@林一舟', JSON.stringify(st));
  await page.click('#fm-chat-overlay .composer-bot-chip-remove');
  await page.waitForTimeout(250);
  st = await composerState(page);
  check('M5b 点成员芯片 × ⇒ 芯片与正文同时删净（改前：全局好友表无此人 ⇒ no-op 残留）',
    st.value === '' && st.chipCount === 0, JSON.stringify(st));

  // ── M6 附件+正文发送后芯片收口（REGRESSION：裸写 value 不发事件）────────────
  await pickMention(page, '小红薯');
  await page.type(composerSel, '看这张图');
  st = await composerState(page);
  check('M6a @小红薯 看这张图 ⇒ 芯片在位', st.value === '@小红薯 看这张图' && st.chipCount === 1, JSON.stringify(st));
  await page.setInputFiles('#fm-chat-overlay input[type="file"]', {
    name: 'board.png', mimeType: 'image/png', buffer: PNG_1PX,
  });
  await page.waitForTimeout(300);
  const sentBefore = SENT.length;
  await page.click('#fm-chat-overlay .fm-send-btn');
  await waitSent(sentBefore + 1);
  await page.waitForTimeout(500);
  st = await composerState(page);
  check('M6b 附件+正文发送 ⇒ 正文清空且芯片不残留（改前：乐观腿裸写 value ⇒ @Auto 残留 = 作者实拍）',
    st.value === '' && st.chipCount === 0, JSON.stringify(st));
  await shot(page, '06-light-after-attach-send.png');

  // ── M7 mentions wire（GBP-SCN-008 回归钉）─────────────────────────────────
  const sentBeforeM7 = SENT.length;
  await page.fill(composerSel, '@小红薯 会议几点开始？');
  await page.click('#fm-chat-overlay .fm-send-btn');
  await waitSent(sentBeforeM7 + 1);
  const sentM7 = SENT[sentBeforeM7] || SENT[SENT.length - 1];
  check('M7 群发正文含 @群Bot ⇒ 请求体 mentions=[{ownerUserId,botId}]（发送时才组装，正文逐字保留）',
    !!sentM7 && sentM7.payload.body === '@小红薯 会议几点开始？'
      && JSON.stringify(sentM7.payload.mentions) === JSON.stringify([{ ownerUserId: 'u-kai', botId: 'bot-1' }]),
    JSON.stringify(sentM7 && sentM7.payload));
  st = await composerState(page);
  check('M7b 文本发送后 ⇒ 芯片收口（setComposerText 唯一入口既有腿，回归钉）',
    st.value === '' && st.chipCount === 0, JSON.stringify(st));

  // ── 页面零报错 ────────────────────────────────────────────────────────────
  check('M8 全程无 pageerror', consoleErrors.length === 0, JSON.stringify(consoleErrors));
} finally {
  await browser.close();
  originServer.close();
}

console.log(`\n${passed} passed, ${failed} failed  — evidence: ${EVIDENCE_DIR}`);
process.exit(failed === 0 ? 0 : 1);
