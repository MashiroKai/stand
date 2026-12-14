// capture-group-bot-web.mjs — 群聊 Bot 批3 前端（任务 #4779）实拍取证。
//
// 用法：
//   node scripts/capture-group-bot-web.mjs <label> <webRoot> <outDir>
// 例：
//   node scripts/capture-group-bot-web.mjs before "<feat/base 导出树>/src/main/resources/web" "<evidence>/group-bot-web/before"
//   node scripts/capture-group-bot-web.mjs after  "$PWD/src/main/resources/web"                       "<evidence>/group-bot-web/after"
//
// 面位（作者口径：**全部真实内容** —— 真实 Bot 名与头像、真实样式的消息、真实时间戳、
// 真实群名与成员名；禁占位块 / Lorem / 灰假头像；群聊 Bot 的面落在一条真实群会话里）：
//   01 列表面   —— 产品设计评审组（未读徽标 + @Bot ×3 角标）/ 产品发布群（Bot 事件行摘要）
//   02 消息流   —— senderBot 行作者槽（Bot 头像 + 名 + 徽标 + 「某人的 Bot」）、出群行 footer 身份牌
//   03 问题卡   —— 同 requestId 聚合（逐题独立、已答态答者 chip、未答态选项/自由输入）
//   04 抽屉 Bot 区 —— 档案 / 创建者 / 托管设备在线 / 待批入群确认卡（仅 after 树；before 无此区）
//   05 批准翻面 —— 批准键 → 抽屉重建「已批准」（仅 after）
//   06 移出确认卡 —— confirm 弹窗带 Bot 名（仅 after）
//   07 作答翻面 —— 自由输入题提交 → 答者 chip=本机（仅 after）
//
// 四组合：{desktop 1280×800, mobile 390×844} × {light, dark}。同一 harness：静态文件面 =
// 真实 web 树（page.route 注入，goto localhost:1 不起端口）；REST/WS 全桩；零后端、零 sbt、
// 不碰 :6138 / :8080 / :8097、不写 D:\stand-data。
import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';

const [label = 'x', WEB_ARG = process.cwd(), OUT_ARG] = process.argv.slice(2);
if (!OUT_ARG) { console.error('usage: capture-group-bot-web.mjs <label> <webRoot> <outDir>'); process.exit(2); }
// Windows：调用方可能传正斜杠路径；与 normalize(join(...)) 产物比较前先归一。
const WEB = normalize(WEB_ARG);
const OUT = OUT_ARG;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const SID = 'group-bot-evidence-session';
mkdirSync(OUT, { recursive: true });

// ── 真实语料夹具（每次 context 重建，保证组合间状态独立）─────────────────────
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

function makeFixture() {
  const botHongshu = { id: 'bot-1', name: '小红薯', owner: { userId: 'u-kai', name: 'Kai' } };
  const botJishu = { id: 'bot-me', name: '速记助手', owner: { userId: SELF_ID, name: '我' } };
  const ask1 = {
    requestId: 'ask-1',
    questions: [
      { id: 'q1', question: '发布窗口定在哪天？', options: ['周四晚 8 点', '周五晚 8 点', '周六下午 2 点'] },
      { id: 'q2', question: '宣传文案用哪一版？', options: ['A 版：主打一键部署', 'B 版：主打团队协作'] },
      { id: 'q3', question: '还有其他想同步的事项吗？（自由填写）', options: [] },
    ],
  };
  const messages = [
    { id: 101, senderId: 'u-kai', kind: 'text', body: '设计稿已经放到共享盘了，大家抽空看下第三版的交互标注。', createdAt: iso(T0 - 5400e3), attachments: [] },
    { id: 102, senderId: 'u-mashiro', kind: 'text', body: '收到，今晚我过一遍，有问题直接在群里说。', createdAt: iso(T0 - 4800e3), attachments: [] },
    { id: 103, senderId: 'u-kai', kind: 'text', body: '大家好，我是本群的答疑助手，发布节奏相关的问题可以直接 @我。', createdAt: iso(T0 - 4200e3), attachments: [], senderBot: botHongshu },
    { id: 104, senderId: SELF_ID, kind: 'text', body: '那我们把发布会节奏对一下，先定窗口再分工。', createdAt: iso(T0 - 3600e3), attachments: [] },
    { id: 105, senderId: SELF_ID, kind: 'text', body: '本周待办已整理好，共 6 项，明细见纪要文档。', createdAt: iso(T0 - 3000e3), attachments: [], senderBot: botJishu },
    { id: 106, senderId: 'u-kai', kind: 'ask', body: JSON.stringify(ask1), createdAt: iso(T0 - 2400e3), attachments: [], senderBot: botHongshu },
    { id: 107, senderId: 'u-mashiro', kind: 'ask_answer', body: JSON.stringify({ requestId: 'ask-1', questionId: 'q1', answer: '周五晚 8 点' }), createdAt: iso(T0 - 1800e3), attachments: [] },
    { id: 108, senderId: 'u-lin', kind: 'ask_answer', body: JSON.stringify({ requestId: 'ask-1', questionId: 'q2', answer: 'B 版：主打团队协作' }), createdAt: iso(T0 - 1700e3), attachments: [] },
    { id: 109, senderId: 'u-kai', kind: 'text', body: '收到，那我把日程锁在周五晚，纪要我今晚发出来。', createdAt: iso(T0 - 900e3), attachments: [] },
    { id: 111, senderId: 'u-kai', kind: 'text', body: '评审提醒：明天下午三点对齐验收清单，别迟到。', createdAt: iso(T0 - 300e3), attachments: [] },
  ];
  const groups = [
    {
      groupId: 'g-1', title: '产品设计评审组', role: 'owner', memberCount: 4, unreadCount: 2,
      memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }, { userId: 'u-mashiro', avatar: AV_MASHIRO }, { userId: 'u-lin', avatar: AV_LIN }, { userId: SELF_ID, avatar: AV_ME }],
      lastMessage: messages[messages.length - 1], selfUserId: SELF_ID, botMentionCount: 3,
      latestBotEvent: { eventId: 7, kind: 'bot_activated', at: T0 - 3600e3, actor: { userId: 'u-kai', name: 'Kai', display_name: 'Kai', avatar: AV_KAI }, bot: { ownerUserId: 'u-kai', botId: 'bot-1', displayName: '小红薯' } },
    },
    {
      groupId: 'g-3', title: '产品发布群（新）', role: 'member', memberCount: 2, unreadCount: 0,
      memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }], lastMessage: null, selfUserId: SELF_ID,
      latestBotEvent: { eventId: 9, kind: 'bot_activated', at: T0 - 7200e3, actor: { userId: 'u-kai', name: 'Kai', display_name: 'Kai', avatar: AV_KAI }, bot: { ownerUserId: 'u-kai', botId: 'bot-1', displayName: '小红薯' } },
    },
    {
      groupId: 'g-2', title: '周末爬山群', role: 'member', memberCount: 2, unreadCount: 0,
      memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }], lastMessage: null, selfUserId: SELF_ID,
    },
  ];
  const members = {
    selfUserId: SELF_ID,
    members: [
      { userId: SELF_ID, username: 'me', display_name: '我', avatar: AV_ME, role: 'owner' },
      { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI, role: 'member' },
      { userId: 'u-mashiro', username: 'mashiro', display_name: 'Mashiro', avatar: AV_MASHIRO, role: 'member' },
      { userId: 'u-lin', username: 'linyz', display_name: '林一舟', avatar: AV_LIN, role: 'member' },
    ],
  };
  const roster = () => ({
    selfUserId: SELF_ID,
    bots: [
      { ownerUserId: 'u-kai', botId: 'bot-1', displayName: '小红薯', state: 'approved', intro: '产品群的答疑与盘点助手', hostDeviceId: 'dev-kai', hostDeviceOnline: true, createdAtMs: T0 - 86400e3, activatedAtMs: T0 - 3600e3 },
      { ownerUserId: 'u-mashiro', botId: 'bot-2', displayName: '设计搭子', state: 'approved', intro: '设计稿巡检提醒', hostDeviceId: 'dev-mashiro', hostDeviceOnline: false, createdAtMs: T0 - 72000e3, activatedAtMs: T0 - 70000e3 },
    ],
    pendingBots: [
      { ownerUserId: 'u-lin', botId: 'bot-3', displayName: '日程管家', state: 'pending', intro: '会议纪要与日程提醒', hostDeviceId: 'dev-lin', hostDeviceOnline: true, createdAtMs: T0 - 600e3 },
    ],
  });
  return { groups, messages, members, roster, botHongshu };
}

async function newCtx(browser, { width, height, colorScheme }) {
  const fx = makeFixture();
  const rosterState = fx.roster();
  const ctx = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 2,
    hasTouch: width < 768, colorScheme, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('neblink_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/api/neblink/status') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        loggedIn: true,
        relay: { available: true, authRejected: false, lastRejectedStatusCode: null, lastRejectedAt: null, selfHeal: 'not-attempted' },
        device: { id: 'self-1', name: '本机', platform: 'macos', userDescription: '', avatarUrl: AV_ME, email: 'qa@example.com', displayName: '我' },
        peers: [],
      }) });
    }
    if (p === '/api/conversations') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (p === '/api/friends') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      friends: [
        { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI },
        { userId: 'u-mashiro', username: 'mashiro', display_name: 'Mashiro', avatar: AV_MASHIRO },
        { userId: 'u-lin', username: 'linyz', display_name: '林一舟', avatar: AV_LIN },
      ], incoming: [], outgoing: [],
    }) });
    if (p === '/api/groups') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fx.groups) });
    if (p === '/api/groups/invites') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"incoming":[]}' });
    if (/^\/api\/groups\/g-1\/bots$/.test(p)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rosterState) });
    }
    if (/^\/api\/groups\/[^/]+\/bots$/.test(p)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [], selfUserId: SELF_ID }) });
    if (/^\/api\/groups\/g-1\/bots\/u-lin\/bot-3\/approve$/.test(p)) {
      const i = rosterState.pendingBots.findIndex((b) => b.botId === 'bot-3');
      if (i >= 0) { const row = rosterState.pendingBots.splice(i, 1)[0]; row.state = 'approved'; rosterState.bots.push(row); }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    if (/^\/api\/groups\/g-1\/bots\/u-mashiro\/bot-2$/.test(p)) {
      const i = rosterState.bots.findIndex((b) => b.botId === 'bot-2');
      if (i >= 0) rosterState.bots.splice(i, 1);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    if (/^\/api\/groups\/g-1\/messages$/.test(p)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        messageId: 'srv-' + Math.floor(Math.random() * 1e6), conversationId: 'g-1', createdAt: iso(T0), selfUserId: SELF_ID,
      }) });
    }
    if (/^\/api\/groups\/[^/]+\/members$/.test(p)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fx.members) });
    if (/^\/api\/conversations\/([^/]+)\/messages$/.test(p)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fx.messages) });
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    if (/^\/agents\/[^/]+\/agent\.json$/.test(p)) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"name":"Nebula","displayName":"Nebula"}' });
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: '' });
    try { return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const send = (o) => ws.send(JSON.stringify(o));
    const cfg = () => send({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {} });
    const ses = () => send({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID });
    cfg(); ses();
    ws.onMessage((raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') { send({ type: 'pong' }); return; }
      if (msg.type === 'getConfig') cfg();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') ses();
      else if (msg.type === 'getHistory') send({ type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId, hasMore: false, offset: 0, total: 1, messages: [{ type: 'user', text: '启动种子（取证会话）', timestamp: T0 - 600000 }] });
    });
  });
  await page.goto('http://localhost:1/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(async (sid) => { const s = (await import('/js/state.js')).default; return s.activeSessionId === sid && s.ws && s.ws.readyState === 1; }, SID, { timeout: 25000 });
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.waitForTimeout(600);
  return { ctx, page };
}

const hold = (ms) => new Promise((r) => setTimeout(r, ms));
/** 容错步进：步骤超时/元素缺席（before 树 = 批3 代码不在）⇒ 跳过并记录，不打断后续取证。 */
async function step(page, name, ms, fn) {
  try {
    await Promise.race([
      (async () => { await fn(); console.log(`  [${label}] ok ${name}`); })(),
      hold(ms).then(() => { throw new Error('timeout'); }),
    ]);
  } catch (e) {
    console.log(`  [${label}] SKIP ${name} — ${String(e && e.message || e).split('\n')[0]}`);
  }
}

async function openMessages(page) {
  await page.click('#messages-btn');
  await page.waitForSelector('.fm-conv-row[data-conversation-id="g-1"]', { timeout: 12000 });
  await hold(600);
}

async function openGroup(page) {
  await page.click('.fm-conv-row[data-conversation-id="g-1"]');
  await page.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 12000 });
  await page.waitForSelector('.fm-msg[data-message-id="111"]', { timeout: 15000 });
  // 等发送者名回填（名册到达 ⇒ 气泡名/头像/答者 chip 全部就位再拍）
  await page.waitForFunction(() => {
    const s = document.querySelector('.fm-msg[data-message-id="101"] .fm-msg-sender[data-sender-id]');
    return !!s && s.textContent.trim() === 'Kai';
  }, undefined, { timeout: 12000 }).catch(() => {});
  await hold(700);
}

async function desktopWalk(page, tag) {
  const shot = (n) => page.screenshot({ path: join(OUT, `${tag}-${n}.png`) });
  await openMessages(page);
  await shot('01-messages-list');
  await openGroup(page);
  // 底部 = 最新消息（111 提醒行）+ 出群 footer 身份牌（105 速记助手）
  await page.evaluate(() => { const f = document.querySelector('#fm-chat-overlay .fm-flow'); if (f) f.scrollTop = f.scrollHeight; });
  await hold(600);
  await shot('02-group-flow-bottom');
  // 问题卡：滚到卡行（106）
  await page.evaluate(() => {
    const row = document.querySelector('.fm-msg[data-message-id="106"]');
    const f = document.querySelector('#fm-chat-overlay .fm-flow');
    if (row && f) f.scrollTop = Math.max(0, row.getBoundingClientRect().top - f.getBoundingClientRect().top - 40 + f.scrollTop);
  });
  await hold(600);
  await shot('03-ask-card');
  // 抽屉 Bot 区（after 树独有；before 树该区不存在 ⇒ 自动跳过）
  await step(page, 'drawer-bots', 12000, async () => {
    await page.click('.fm-gs-open');
    await page.waitForSelector('#fm-chat-overlay .fm-group-settings .fm-gs-bots:not([hidden])', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('.fm-group-settings .fm-gs-bot-row').length >= 3, undefined, { timeout: 8000 });
    // 抽屉内容超高时可滚：把 Bot 区滚进视口再拍
    await page.evaluate(() => {
      const sec = document.querySelector('#fm-chat-overlay .fm-group-settings .fm-gs-bots');
      if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'start' });
      const root = document.querySelector('#fm-chat-overlay .fm-group-settings');
      if (root && root.scrollHeight > root.clientHeight) root.scrollTop = root.scrollHeight;
    });
    await hold(500);
    await shot('04-drawer-bots');
    // 批准翻面
    await page.click('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-3"] .fm-gs-bot-approve');
    await page.waitForFunction(() => {
      const row = document.querySelector('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-3"]');
      return !!row && !row.querySelector('.fm-gs-bot-approve');
    }, undefined, { timeout: 8000 });
    // 抽屉重建 ⇒ 滚动复位：重新把 Bot 区滚进视口
    await page.evaluate(() => {
      const sec = document.querySelector('#fm-chat-overlay .fm-group-settings .fm-gs-bots');
      if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'start' });
      const root = document.querySelector('#fm-chat-overlay .fm-group-settings');
      if (root && root.scrollHeight > root.clientHeight) root.scrollTop = root.scrollHeight;
    });
    await hold(500);
    await shot('05-drawer-approved');
    // 移出确认卡
    await page.click('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-2"] .fm-gs-bot-remove');
    await page.waitForSelector('#delete-box', { state: 'visible', timeout: 8000 });
    await hold(400);
    await shot('06-remove-confirm');
    await page.click('#delete-confirm');
    await page.waitForFunction(() => !document.querySelector('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-2"]'), undefined, { timeout: 8000 });
    await hold(300);
  });
  // 回消息流：自由输入题作答翻面（after 树独有）
  await step(page, 'ask-answer-flip', 12000, async () => {
    await page.evaluate(() => {
      const row = document.querySelector('.fm-msg[data-message-id="106"]');
      const f = document.querySelector('#fm-chat-overlay .fm-flow');
      if (row && f) f.scrollTop = Math.max(0, row.getBoundingClientRect().top - f.getBoundingClientRect().top - 40 + f.scrollTop);
    });
    await page.fill('.fm-msg[data-message-id="106"] [data-question-id="q3"] .fm-group-ask-input', '下周起每周同步一次风险清单，我来跟进度。');
    await hold(300);
    await page.click('.fm-msg[data-message-id="106"] [data-question-id="q3"] .fm-group-ask-submit');
    await page.waitForFunction(() => {
      const q3 = document.querySelector('.fm-msg[data-message-id="106"] [data-question-id="q3"]');
      return !!q3 && q3.classList.contains('is-answered');
    }, undefined, { timeout: 8000 });
    await hold(500);
    await shot('07-ask-answered');
  });
  // 收尾：回到列表（角标/事件行仍在场）
  await step(page, 'close-back-to-list', 8000, async () => {
    await page.evaluate(() => { const b = document.querySelector('#header .fm-modal-close'); if (b) b.click(); });
    await page.waitForFunction(() => !document.getElementById('fm-chat-overlay'), undefined, { timeout: 6000 });
    await hold(500);
    await shot('08-messages-list-end');
  });
}

async function mobileWalk(page, tag) {
  const shot = (n) => page.screenshot({ path: join(OUT, `${tag}-${n}.png`) });
  await step(page, 'open-messages-page', 12000, async () => {
    await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
    await page.waitForFunction(() => !!document.querySelector('.mobile-page[data-page="messages"].live'));
    await page.waitForSelector('.fm-conv-row[data-conversation-id="g-1"]', { timeout: 10000 });
    await hold(700);
    await shot('01-messages-list');
  });
  await step(page, 'open-group-flow', 15000, async () => {
    await page.locator('.fm-conv-row[data-conversation-id="g-1"]').click();
    await page.waitForFunction(() => !!document.querySelector('.mobile-page[data-page="conversation"].live'), undefined, { timeout: 10000 });
    await page.waitForSelector('.fm-msg[data-message-id="111"]', { timeout: 12000 });
    await page.waitForFunction(() => {
      const s = document.querySelector('.fm-msg[data-message-id="101"] .fm-msg-sender[data-sender-id]');
      return !!s && s.textContent.trim() === 'Kai';
    }, undefined, { timeout: 10000 }).catch(() => {});
    await hold(700);
    await shot('02-group-flow-bottom');
  });
  await step(page, 'ask-card-scroll', 10000, async () => {
    await page.evaluate(() => {
      const row = document.querySelector('.fm-msg[data-message-id="106"]');
      const f = document.querySelector('.mobile-page[data-page="conversation"] .fm-flow');
      if (row && f) f.scrollTop = Math.max(0, row.getBoundingClientRect().top - f.getBoundingClientRect().top - 40 + f.scrollTop);
    });
    await hold(600);
    await shot('03-ask-card');
  });
}

const COMBOS = [
  { tag: 'desktop-light', width: 1280, height: 800, scheme: 'light', walk: desktopWalk },
  { tag: 'desktop-dark', width: 1280, height: 800, scheme: 'dark', walk: desktopWalk },
  { tag: 'mobile-light', width: 390, height: 844, scheme: 'light', walk: mobileWalk },
  { tag: 'mobile-dark', width: 390, height: 844, scheme: 'dark', walk: mobileWalk },
];

const browser = await chromium.launch();
for (const c of COMBOS) {
  console.log(`[${label}] combo ${c.tag}`);
  const { ctx, page } = await newCtx(browser, { width: c.width, height: c.height, colorScheme: c.scheme });
  try { await c.walk(page, c.tag); }
  catch (e) { console.log(`[${label}] walk ${c.tag} aborted — ${String(e && e.message || e).split('\n')[0]}`); }
  await ctx.close();
}
await browser.close();
console.log(`[${label}] done → ${OUT}`);
