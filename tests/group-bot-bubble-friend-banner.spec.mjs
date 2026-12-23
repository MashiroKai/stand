// group-bot-bubble-friend-banner.spec.mjs — #6015 两回归的**真渲染**验收钉
// （作者 2026-12-23 21:36 报障 + 21:46 补充线索：群聊 Bot 消息绿色气泡 + 顶部
//   「对方已不是你的好友」横幅 + 搜索面板把 Bot 消息标成「用户」）
//
// 根因（分支 fix/group-friend-banner-bot-bubble-20261223）：
//   ① 群窗 Bot 桥代发行不带 `senderBot` 键（footer 降级「Agent 代发」徽章 = 铁证）
//      ⇒ oursBySenderId 群分支的 senderBot 短路（作者令 2026-12-20，93946785c）不
//      触发，sender_id=owner 腿把回复判回「我方」绿气泡；且 resolveOut 顶部缺
//      473a3c7a5 的「短路先于 m.ours」硬化（后被合并解决丢失），事件腿
//      message_new_self 的 markOurs(true) 把污染钉死。
//   ② 好友闸（applyBlockState）对「未知 kind / 好友档案缺席」的行也开闸 ⇒ 非
//      直聊形态被误指「对方已不是你的好友」。
//   ③ 检索适配层 convRowToUiMessage 对社交行恒 type='user'（2026-11-06 口径，
//      早于群 Bot 功能）⇒ 群 Bot 消息在搜索里标「用户」。
//
// 判据（二值，全部走真渲染器 / 真模块图 / 真 CSS，零宿主实例依赖）：
//   G1 群窗·Agent 代发行（senderBot 缺席） → 对方视角白泡（.theirs）+ footer
//      「Agent 代发」徽章 + 行首 Bot 头像（通用 Bot 兜底头像，禁 owner 人类头像/名
//      —— 补充令 2026-12-23 22:21「白色消息的第三人都得有头像，统一行为」；
//      **22:51 更正：头像要求只在群里**，直聊/设备不带头像）
//   G2 群窗·senderBot 行（12-20 既有口径） → 白泡 + 行首 Bot 身份（fm-msg-sender-bot）
//      + footer Bot 身份 pill
//   G3 群窗·我方人类行（sender_id=owner，无 origin） → 我方绿泡（不变）
//   G4 群窗·他人人类行 → 白泡 + 行首头像（既有形态钉）
//   G5 群窗·实时帧 message_new_self（origin=agent、无 senderBot，事件腿会打
//      markOurs(true)） → 仍白泡（「短路先于 ①腿」硬化钉）
//   D1 直聊窗·Agent 代发行 → 仍我方绿泡（P7 既有契约不变）
//   D2 直聊窗·对方行 → 白泡 + **不带头像**（22:51 更正撤回钉：b63f90ef0 的直聊
//      头像扩面超范围，本钉防回潜）
//   D3 设备窗·入站行 → 白泡 + **不带头像**（22:51 更正撤回钉：同上）
//   F1 直聊窗·真非好友（friend 档案在场但不在已装载名单） → 横幅仍在 + 输入禁用
//      （真非好友语义原样保留）
//   F2 无 kind 且无 friend 档案的行（误定型形态） → 无横幅
//   S1 检索 kind 出口：Bot 档 → 'ai'（「助手」）；人类行 → 'user'；注入 → 'agent'
//
// Run: node tests/group-bot-bubble-friend-banner.spec.mjs [--json] [--shots <dir>]
//      CHATFACE_WEB_ROOT=<导出树> 可跑「改前腿」（修前 G1/G2/G5/F2 应红）。

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 被测 web 树：缺省 = 本仓；CHATFACE_WEB_ROOT 可指到导出树跑「改前腿」。 */
const WEB = process.env.CHATFACE_WEB_ROOT
  ? normalize(process.env.CHATFACE_WEB_ROOT)
  : join(HERE, '..', 'src', 'main', 'resources', 'web');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

/** 静态文件面 = 本仓真 web 树（零端口假设：listen(0) 后由调用方取实际端口）。 */
function startFmWebServer() {
  return createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = normalize(join(WEB, p));
    if (file !== WEB && !file.startsWith(WEB + sep)) { res.writeHead(403); res.end('forbidden'); return; }
    try {
      const body = readFileSync(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      if (!res.headersSent) { res.writeHead(404); res.end('not found'); }
    }
  });
}

const JSON_OUT = process.argv.includes('--json');
const shotsIdx = process.argv.indexOf('--shots');
const SHOTS_DIR = shotsIdx > -1 ? process.argv[shotsIdx + 1] : null;
let checks = 0;
let failures = 0;
const ok = (name, cond, extra = '') => {
  checks++;
  if (!cond) failures++;
  if (!JSON_OUT) console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

const iso = (t) => new Date(t).toISOString();
const now = Date.now();

// 群消息夹具：服务端落库口径 = Bot 代发行的 sender_id = owner（鉴权发送者），
// `senderBot` 为条件键（老服务端/桥形态缺键 —— 现场截图 footer 降级徽章 = 铁证）。
const GROUP_MSGS = [
  { id: 'm-g-self', senderId: 'owner-1', kind: 'text', body: '夹具·我的人类消息（我方）', createdAt: iso(now - 400e3) },
  { id: 'm-g-other', senderId: 'u-a', kind: 'text', body: '夹具·群友的人类消息（对方）', createdAt: iso(now - 300e3) },
  {
    id: 'm-g-botkey', senderId: 'owner-1', kind: 'text', body: '夹具·带 senderBot 的 Bot 回复',
    senderBot: { id: 'bot-1', name: 'Auto', owner: { userId: 'owner-1', name: '群主' } },
    createdAt: iso(now - 200e3),
  },
  { id: 'm-g-agent', senderId: 'owner-1', kind: 'text', body: '夹具·Agent 代发的 Bot 回复（桥形态，无 senderBot）', origin: 'agent', createdAt: iso(now - 100e3) },
];

const FRIEND_MSGS = [
  { id: 'm-d-1', senderId: 'u-a', kind: 'text', body: '夹具·好友甲的消息', createdAt: iso(now - 60e3) },
  { id: 'm-d-agent', senderId: 'owner-1', kind: 'text', body: '夹具·直聊 Agent 代发（P7：仍我方绿）', origin: 'agent', createdAt: iso(now - 30e3) },
];

// 设备窗夹具（D3）：服务端设备行按**发送设备**键（`dev:<senderDeviceId>`），窗由
// `deviceConvs` 从行派生（device 档案来自 neblink peers 单点）；方向逐条按
// `senderDeviceId` 比对本机（status 桩 device=dev-self ⇒ dev-x 行 = 入站白泡）。
// 🔴 id 必须**数值**（服务端 id 语义）：本地层 keyset 水位 = maxNumericId，字符串
// id ⇒ watermark 0 ⇒ readMessages「无可信水位」判空 ⇒ 窗恒空。
const DEV_MSGS = [
  { id: 1001, senderDeviceId: 'dev-x', kind: 'text', body: '夹具·设备窗入站行', createdAtMs: now - 20e3 },
];

const CONV_ROWS = [
  {
    conversationId: 'g-1', kind: 'group', title: '测试群', selfUserId: 'owner-1', unreadCount: 0,
    lastMessage: { id: 'm-g-agent', senderId: 'owner-1', kind: 'text', body: GROUP_MSGS[3].body, createdAt: GROUP_MSGS[3].createdAt },
  },
  {
    conversationId: 'c-a', friend: { userId: 'u-a', neblinkId: 'alice01', name: '好友甲' }, unreadCount: 0,
    lastMessage: { id: 'm-d-1', senderId: 'u-a', kind: 'text', body: FRIEND_MSGS[0].body, createdAt: FRIEND_MSGS[0].createdAt },
  },
  {
    // 真非好友：friend 档案在场，但不在已装载名单（friendsCache）⇒ 横幅语义保留
    conversationId: 'c-del', friend: { userId: 'u-del', neblinkId: 'gone01', name: '已删好友' }, unreadCount: 0,
    lastMessage: { id: 'm-x1', senderId: 'u-del', kind: 'text', body: '解除前的最后一条', createdAt: iso(now - 90e3) },
  },
  {
    // 误定型形态：无 kind 且无 friend 档案（#6015 现场横幅形态）⇒ 不得误指
    conversationId: 'c-weird', unreadCount: 0,
    lastMessage: { id: 'm-w1', senderId: 'someone', kind: 'text', body: '未知形态行', createdAt: iso(now - 120e3) },
  },
  {
    // 设备窗（D3）：服务端设备行（发送设备键 dev:dev-x）⇒ deviceConvs 派生窗
    // `dev:dev-x`；窗 device 档案 = neblink peers 单点（桩 peers 段给 dev-x）。
    conversationId: 'dev:dev-x', kind: 'device', unreadCount: 0,
    lastMessage: { id: 1001, senderDeviceId: 'dev-x', kind: 'text', body: DEV_MSGS[0].body, createdAtMs: DEV_MSGS[0].createdAtMs },
  },
];

const GROUP_ROW = CONV_ROWS[0];

/** 桩全部 REST + 主面 WS（Playwright 路由 = 后注册者先匹配：先兜底，再按
 *  「列表 → 逐会话消息」的顺序注册 —— 列表 glob（/api/conversations 前缀通配）会
 *  连带命中 /api/conversations/{id}/messages，故逐会话消息桩必须注册在列表之后）。 */
async function stubFmBackend(page) {
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/api/neblink/status', (r) => r.fulfill({ json: { loggedIn: true, device: { deviceId: 'dev-self', name: '测试机' }, peers: [{ deviceId: 'dev-x', name: '远程 iPhone', platform: 'ios', online: true }] } }));
  await page.route('**/api/groups/invites', (r) => r.fulfill({ json: { incoming: [] } }));
  await page.route('**/api/groups', (r) => r.fulfill({
    json: [{ ...GROUP_ROW, memberCount: 3 }], // 契约裸数组；viewer 身份随行内联 selfUserId
  }));
  await page.route('**/api/friends', (r) => r.fulfill({
    json: { friends: [{ userId: 'u-a', neblinkId: 'alice01', name: '好友甲', avatarUrl: '' }] }, // 名单非空且**不含** u-del
  }));
  await page.route('**/api/conversations*', (r) => r.fulfill({
    json: { conversations: CONV_ROWS, sync: { source: 'upstream', lastSyncedAt: now, upstreamOk: true } },
  }));
  await page.route('**/api/conversations/g-1/messages*', (r) => r.fulfill({ json: GROUP_MSGS }));
  await page.route('**/api/conversations/c-del/messages*', (r) => r.fulfill({ json: [{ id: 'm-x1', senderId: 'u-del', kind: 'text', body: '解除前的最后一条', createdAt: iso(now - 90e3) }] }));
  await page.route('**/api/conversations/c-weird/messages*', (r) => r.fulfill({ json: [{ id: 'm-w1', senderId: 'someone', kind: 'text', body: '未知形态行', createdAt: iso(now - 120e3) }] }));
  await page.route('**/api/conversations/c-a/messages*', (r) => r.fulfill({ json: FRIEND_MSGS }));
  await page.route(/\/api\/conversations\/dev[^/]*\/messages/, (r) => r.fulfill({ json: DEV_MSGS }));
  let serverWs = null;
  await page.routeWebSocket(/\/ws/, (ws) => {
    serverWs = ws;
    ws.onMessage(() => {});
    ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    ws.send(JSON.stringify({
      type: 'sessionList', sessions: [{ id: 'chat-face-geom-session', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'chat-face-geom-session', folders: [],
    }));
  });
  return { send: (obj) => serverWs && serverWs.send(JSON.stringify(obj)) };
}

async function bootFmPage(ctx, page, { width, height, theme }) {
  await page.setViewportSize({ width, height });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't');
    localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
  });
  return stubFmBackend(page);
}

// ── 断言面读取（真 DOM 读数）───────────────────────────────────────────────
async function readGroupRows(page) {
  return page.evaluate(() => {
    const modal = document.querySelector('.fm-modal') || document;
    const rows = [...modal.querySelectorAll('.fm-msg[data-message-id]')];
    return rows.map((row) => {
      const bubble = row.querySelector('.bubble');
      const cls = String((bubble && bubble.className) || '');
      const cs = bubble ? getComputedStyle(bubble) : null;
      return {
        id: row.dataset.messageId,
        dir: row.classList.contains('out') ? 'out' : (row.classList.contains('in') ? 'in' : ''),
        side: /\btheirs\b/.test(cls) ? 'theirs' : (/\bours\b/.test(cls) ? 'ours' : ''),
        bg: cs ? cs.backgroundColor : '',
        agentBadge: !!row.querySelector('.fm-msg-agent-badge'),
        footerBotPill: !!row.querySelector('.fm-msg-agent-bot, .bot-identity-pill'),
        authorBot: !!row.querySelector('.fm-msg-sender-bot'),
        authorHumanName: !!row.querySelector('.fm-msg-sender:not(.fm-msg-sender-bot)'),
        authorAvatar: !!row.querySelector('.fm-msg-avatar'),
        authorAvatarBot: !!row.querySelector('.fm-msg-avatar [data-bot-avatar-surface]'),
      };
    });
  });
}

async function openGroupWindow(page) {
  await page.click('#messages-btn');
  await page.waitForTimeout(600);
  await page.click('.fm-conv-row[data-conversation-id="g-1"]').catch(async () => {
    await page.evaluate(() => import('/js/messages.js').then((m) => m.openConversation('g-1', null)));
  });
  await page.waitForSelector('.fm-msg[data-message-id="m-g-agent"]', { timeout: 10000 });
  await page.waitForTimeout(400);
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
const server = startFmWebServer();
await new Promise((res) => server.listen(0, '127.0.0.1', res));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const shots = [];

for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const { send } = await bootFmPage(ctx, page, { width: 1280, height: 900, theme });
  await page.goto(`${base}/index.html`);
  await page.waitForSelector('#messages-btn', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(900); // boot + neblink status + REST 名册

  await openGroupWindow(page);
  const rows = await readGroupRows(page);
  const by = (id) => rows.find((r) => r.id === id) || {};

  // G1 群窗 Agent 代发行（senderBot 缺席）→ 白泡 + 徽章 + 行首 Bot 头像（无人类名）
  const g1 = by('m-g-agent');
  ok(`[${theme}] G1 群·Agent 代发行 恒对方视角白泡`, g1.side === 'theirs' && g1.dir === 'in', JSON.stringify(g1));
  ok(`[${theme}] G1b 群·Agent 代发行 footer「Agent 代发」徽章`, g1.agentBadge === true);
  ok(`[${theme}] G1c 群·Agent 代发行 行首 Bot 头像（补充令：无人类头像/名/身份行）`,
    g1.authorAvatar === true && g1.authorAvatarBot === true && g1.authorHumanName === false && g1.authorBot === false,
    JSON.stringify({ avatar: g1.authorAvatar, avatarBot: g1.authorAvatarBot, humanName: g1.authorHumanName, bot: g1.authorBot }));

  // G2 群窗 senderBot 行 → 白泡 + 行首 Bot 身份 + footer Bot pill
  const g2 = by('m-g-botkey');
  ok(`[${theme}] G2 群·senderBot 行 白泡 + Bot 身份头`, g2.side === 'theirs' && g2.dir === 'in' && g2.authorBot === true && g2.authorAvatar === true, JSON.stringify(g2));
  ok(`[${theme}] G2b 群·senderBot 行 footer Bot 身份 pill`, g2.footerBotPill === true);

  // G3 群窗我方人类行 → 绿泡（不变）
  const g3 = by('m-g-self');
  ok(`[${theme}] G3 群·我方人类行 我方绿泡（不变）`, g3.side === 'ours' && g3.dir === 'out', JSON.stringify(g3));

  // G4 群窗他人人类行 → 白泡（不变）
  const g4 = by('m-g-other');
  ok(`[${theme}] G4 群·他人人类行 白泡（不变）`, g4.side === 'theirs' && g4.dir === 'in', JSON.stringify(g4));
  ok(`[${theme}] G4b 群·他人人类行 行首头像（既有形态钉）`, g4.authorAvatar === true && g4.authorAvatarBot === false, `authorAvatar=${g4.authorAvatar} avatarBot=${g4.authorAvatarBot}`);

  // 底色两档封闭（同一窗内 ours/theirs 计算色互异）
  const bgSet = new Set(rows.filter((r) => r.bg).map((r) => r.bg));
  ok(`[${theme}] G5b 底色两档（ours/theirs 计算色互异）`, bgSet.size === 2, [...bgSet].join(' | '));

  // G5 实时帧：message_new_self（origin=agent、无 senderBot）→ 事件腿 markOurs(true)
  // 也不许翻绿（resolveOut 顶部短路的硬化钉）。
  send({
    type: 'friend_event', event: 'message_new_self', conversationId: 'g-1',
    messageId: 'm-g-live', senderId: 'owner-1', kind: 'text',
    body: '夹具·实时桥回复（事件腿）', origin: 'agent', createdAt: iso(Date.now()),
  });
  await page.waitForSelector('.fm-msg[data-message-id="m-g-live"]', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
  const live = (await readGroupRows(page)).find((r) => r.id === 'm-g-live');
  ok(`[${theme}] G5 实时桥回复帧（markOurs(true) 污染形态）仍白泡`, !!live && live.side === 'theirs' && live.dir === 'in', JSON.stringify(live || {}));

  // 截图（桌面宽度）
  if (SHOTS_DIR) {
    const modal = await page.$('.fm-modal');
    if (modal) {
      const p = `${SHOTS_DIR}/group-window-desktop-${theme}.png`;
      await modal.screenshot({ path: p });
      shots.push(p);
    }
  }

  // ── D1 直聊窗 Agent 代发行（P7 保留）──
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.click('.fm-conv-row[data-conversation-id="c-a"]').catch(async () => {
    await page.evaluate(() => import('/js/messages.js').then((m) => m.openConversation('c-a', null)));
  });
  await page.waitForSelector('.fm-msg[data-message-id="m-d-agent"]', { timeout: 10000 });
  const dRows = await readGroupRows(page);
  const dAgent = dRows.find((r) => r.id === 'm-d-agent');
  ok(`[${theme}] D1 直聊·Agent 代发行 仍我方绿泡（P7 不变）`, !!dAgent && dAgent.side === 'ours' && dAgent.dir === 'out', JSON.stringify(dAgent || {}));

  // ── D2 直聊窗·对方行 → 白泡 + 不带头像（22:51 更正撤回钉；b63f90ef0 扩面超范围）──
  const dPeer = dRows.find((r) => r.id === 'm-d-1');
  ok(`[${theme}] D2 直聊·对方行 白泡 + 不带头像（22:51 更正）`,
    !!dPeer && dPeer.side === 'theirs' && dPeer.dir === 'in' && dPeer.authorAvatar === false,
    JSON.stringify(dPeer || {}));
  if (SHOTS_DIR) {
    const modal = await page.$('.fm-modal');
    if (modal) {
      const p = `${SHOTS_DIR}/direct-window-desktop-${theme}.png`;
      await modal.screenshot({ path: p });
      shots.push(p);
    }
  }

  // ── F1 真非好友 → 横幅仍在 + 输入禁用（语义保留）──
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.evaluate(() => import('/js/messages.js').then((m) => m.openConversation('c-del', null)));
  await page.waitForTimeout(500);
  const f1 = await page.evaluate(() => ({
    bar: !!document.querySelector('.fm-blocked-bar'),
    barText: document.querySelector('.fm-blocked-bar')?.textContent || '',
    inputDisabled: document.querySelector('.fm-modal textarea, .fm-modal input')?.disabled ?? null,
  }));
  ok(`[${theme}] F1 真非好友直聊 横幅仍在（语义保留）`, f1.bar && f1.barText.includes('对方已不是你的好友') && f1.inputDisabled === true, JSON.stringify(f1));

  // ── F2 无 kind 无 friend 档案的行 → 无横幅（#6015 修复钉）──
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.evaluate(() => import('/js/messages.js').then((m) => m.openConversation('c-weird', null)));
  await page.waitForTimeout(500);
  const f2 = await page.evaluate(() => ({
    bar: !!document.querySelector('.fm-blocked-bar'),
  }));
  ok(`[${theme}] F2 误定型行（无 kind 无 friend）不出横幅`, f2.bar === false, JSON.stringify(f2));

  // ── D3 设备窗·入站行 → 白泡 + 不带头像（22:51 更正撤回钉；b63f90ef0 扩面超范围）──
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.evaluate(() => import('/js/messages.js').then((m) => m.openConversation('dev:dev-x', null)));
  await page.waitForSelector('.fm-msg[data-message-id="1001"]', { timeout: 10000 });
  await page.waitForTimeout(300);
  const devRows = await readGroupRows(page);
  const devRow = devRows.find((r) => r.id === '1001');
  ok(`[${theme}] D3 设备窗·入站行 白泡 + 不带头像（22:51 更正）`,
    !!devRow && devRow.dir === 'in' && devRow.authorAvatar === false,
    JSON.stringify(devRow || {}));
  if (SHOTS_DIR) {
    const modal = await page.$('.fm-modal');
    if (modal) {
      const p = `${SHOTS_DIR}/device-window-desktop-${theme}.png`;
      await modal.screenshot({ path: p });
      shots.push(p);
    }
  }

  // ── S1 检索 kind 出口（chatSearch messageKind 单点）──
  const s1 = await page.evaluate(async () => {
    const cs = await import('/js/chatSearch.js');
    return {
      botRelay: cs.messageKind({ type: 'ai' }),
      user: cs.messageKind({ type: 'user' }),
      injected: cs.messageKind({ type: 'user', injected: true }),
    };
  });
  ok(`[${theme}] S1 检索 kind 出口：Bot 档='ai'（助手）/ 人类='user' / 注入='agent'`,
    s1.botRelay === 'ai' && s1.user === 'user' && s1.injected === 'agent', JSON.stringify(s1));

  for (const e of pageErrors) ok(`[${theme}] 页面零异常`, false, e);
  await ctx.close();
}

// 手机宽档（形态钉 + 截图）
if (SHOTS_DIR || true) {
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: theme });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await bootFmPage(ctx, page, { width: 390, height: 844, theme });
    await page.goto(`${base}/index.html`);
    await page.waitForSelector('#messages-btn', { state: 'attached', timeout: 15000 });
    await page.waitForTimeout(900);
    // 手机层（body.mobile-layer）把 activity bar 收进导航壳 ⇒ #messages-btn 对
    // Playwright 的可见性检查不可点；用 JS click 触发同一处理器（面板装载腿），
    // 群窗直接走 openConversation（与桌面同一开窗路径）。
    await page.evaluate(() => document.getElementById('messages-btn')?.click());
    await page.waitForTimeout(800);
    await page.evaluate(() => import('/js/messages.js').then((m) => m.openConversation('g-1', null)));
    await page.waitForSelector('.fm-msg[data-message-id="m-g-agent"]', { timeout: 10000 });
    await page.waitForTimeout(400);
    const rows = await readGroupRows(page);
    const g1 = rows.find((r) => r.id === 'm-g-agent');
    ok(`[${theme}] M1 手机宽档·群 Agent 代发行 白泡`, !!g1 && g1.side === 'theirs' && g1.dir === 'in', JSON.stringify(g1 || {}));
    ok(`[${theme}] M2 手机宽档·群 Agent 代发行 行首 Bot 头像（补充令）`, !!g1 && g1.authorAvatar === true && g1.authorAvatarBot === true && g1.authorHumanName === false, JSON.stringify(g1 || {}));
    if (SHOTS_DIR) {
      const modal = await page.$('.fm-modal');
      if (modal) {
        const p = `${SHOTS_DIR}/group-window-mobile-${theme}.png`;
        await modal.screenshot({ path: p });
        shots.push(p);
      }
    }
    for (const e of pageErrors) ok(`[${theme}] 手机宽档页面零异常`, false, e);
    await ctx.close();
  }
}

await browser.close();
server.close();

if (JSON_OUT) console.log(JSON.stringify({ checks, failures, shots }, null, 2));
process.exit(failures === 0 ? 0 : 1);
