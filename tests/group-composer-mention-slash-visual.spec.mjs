// group-composer-mention-slash-visual.spec.mjs — 群聊输入框 @ 候选与 / 命令面板修复
// （#5883，作者 2026-12-22 手机实拍反馈）视觉验收：真 Chromium + 真 web 树 + route 桩
// （REST/WS 零后端；范式参照 tests/group-bot-web.spec.mjs）。
//
// 作者令五件（逐字验收）：
//   ① 「没有限定在群内有的 bot 的范围」——群 @ 弹层只列本群名册 Bot + 本群成员；
//      全局 Bot（小红书/Auto/Bob/Lean 夹具，复刻作者实拍）不得出现；
//   ② 「也要能@群友」——成员行可拾取，插入 `@成员名 `，芯片无边框，发送正文原样
//      保留 `@成员名` 且**不带** mentions 键（成员提及无 wire 形状 = 逐字节同形），
//      @ 本群 Bot 仍出结构化 mentions；
//   ③ 「用了专门的样式」——弹层行零徽标（「智能体」蓝徽退役）；
//   ④ 「不要有#误触发」——群窗输入 `#` 不弹任何候选浮层；
//   ⑤ 「/命令 要有可见说明限制 最多一行」——主会话斜杠面板 .slash-desc 单行钳
//      （超长 /email 说明截成一行省略号，完整说明挂 title）。
//
// 截图 = 手机 390 宽、暗/亮双主题（修后 by SHOT_PREFIX=after；基线修前照 =
// WEB_ROOT 指基线 web 树 + SHOT_PREFIX=before + CAPTURE_ONLY=1，断言只记不拦）。
// 截图落点：.stand/tmp/5883-group-composer-mention-slash/evidence/（检出外）。
//
// Run: node tests/group-composer-mention-slash-visual.spec.mjs

import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// WEB_ROOT 可指基线检出的 web 树（修前照）；缺省 = 本检出（修后）。
const WEB = normalize(process.env.WEB_ROOT || join(HERE, '..', 'src', 'main', 'resources', 'web'));
const SHOT_PREFIX = process.env.SHOT_PREFIX || 'after';
const CAPTURE_ONLY = process.env.CAPTURE_ONLY === '1';
// 证据目录 = <主检出>/.stand/tmp/<wt>/evidence（HERE=tests → 上四级 = D:/stand/stand）。
const EVID_DIR = process.env.EVID_DIR
  || join(HERE, '..', '..', '..', '..', '.stand', 'tmp', '5883-group-composer-mention-slash', 'evidence');
mkdirSync(EVID_DIR, { recursive: true });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ── 夹具（复刻作者实拍语料：全局 Bot 小红书/Auto/Bob/Lean；本群名册 Bot = 小红薯）──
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
const AV_BOT = svgAv('#c94f7c', '红');

const SELF_ID = 'me-account';
const FRIENDS = [
  { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI },
  { userId: 'u-mashiro', username: 'mashiro', display_name: 'Mashiro', avatar: AV_MASHIRO },
  { userId: 'u-lin', username: 'linyz', display_name: '林一舟', avatar: AV_LIN },
];

// 全局 Bot（GET /api/bots）——**全部不在本群**（作者实拍越界候选的复刻夹具）。
const GLOBAL_BOTS = [
  { id: 'gbot-xhs', name: '小红书', intro: '小红书账号内容运营Bot' },
  { id: 'gbot-auto', name: 'Auto', intro: '事件驱动型任务全链接Bot' },
  { id: 'gbot-bob', name: 'Bob', intro: 'Kai 的个人管家' },
  { id: 'gbot-lean', name: 'Lean', intro: 'Lean 工作流助手' },
];

const GROUP_MSGS = [
  { id: 101, senderId: 'u-kai', kind: 'text', body: '设计稿已经放到共享盘了，大家抽空看下第三版的交互标注。', createdAt: iso(T0 - 5400e3), attachments: [] },
  { id: 102, senderId: 'u-mashiro', kind: 'text', body: '收到，今晚我过一遍，有问题直接在群里说。', createdAt: iso(T0 - 4800e3), attachments: [] },
];

const GROUPS = [
  {
    groupId: 'g-1', title: '产品设计评审组', role: 'owner', memberCount: 4, unreadCount: 1,
    memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }, { userId: 'u-mashiro', avatar: AV_MASHIRO }, { userId: 'u-lin', avatar: AV_LIN }, { userId: SELF_ID, avatar: AV_ME }],
    lastMessage: GROUP_MSGS[1], selfUserId: SELF_ID,
  },
];

const ROSTER = {
  bots: [{
    ownerUserId: 'u-kai', botId: 'bot-hs', displayName: '小红薯', state: 'active',
    intro: '本群答疑助手', hostDeviceId: 'dev-a', hostDeviceOnline: true, createdAtMs: T0 - 86400e3,
  }],
  selfUserId: SELF_ID,
};

const MEMBERS = {
  members: [
    { userId: 'u-kai', username: null, display_name: 'Kai', avatar: AV_KAI, role: 'owner', joinedAt: 0 },
    { userId: 'u-mashiro', username: null, display_name: 'Mashiro', avatar: AV_MASHIRO, role: 'member', joinedAt: 0 },
    { userId: 'u-lin', username: null, display_name: '林一舟', avatar: AV_LIN, role: 'member', joinedAt: 0 },
    { userId: SELF_ID, username: null, display_name: '我', avatar: AV_ME, role: 'member', joinedAt: 0 },
  ],
  selfUserId: SELF_ID,
};

// /email 夹具 = 作者实拍的超长多行说明（>300 字），修前会把面板撑爆。
const EMAIL_DESC = '邮件 Bot 插件首版（E0–E3 + E5a 来信提醒声明）：stdio MCP 服务端提供五件工具——ListEmails / SearchEmails / ReadEmail 非交互读信（调用时即时连 IMAP、无后台轮询、60 秒调用级缓存）、SendEmail 交互性发信（必出 structured_confirm 确认卡，作者点确认后才连 SMTP、取消即断、失败不自动重试），CheckNewEmails 来信拉取（记录参 since_uid，返回整回叫补降级并生成 58 张截图（在超长说明里继续堆字以验证单行钳确实生效）。';
const PLUGINS_AVAILABLE = {
  available: [
    { name: 'email', description: EMAIL_DESC, version: '0.1.0', type: 'project', kind: ['agent'], mounted: false, mountable: true },
    { name: 'recorder', description: '录音整理插件', version: '0.2.0', type: 'project', kind: ['agent'], mounted: true, mountable: true },
  ],
};

/** Node 侧捕获的群发请求体（POST /api/groups/g-1/messages）。 */
const SENT = [];
/** 未桩化的 API 路径（404 收集，调试登录门/缺桩用）。 */
const MISSING = [];

const originServer = http.createServer((_req, res) => { res.writeHead(200); res.end('fixture-origin'); });
await new Promise((r) => originServer.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${originServer.address().port}`;

const browser = await chromium.launch({ headless: process.env.HEADLESS !== '0' });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
// 引导种子（同 group-bot-web.spec.mjs：token/locale/SW 关停 —— 应用零后端自举）。
await context.addInitScript(() => {
  localStorage.setItem('nebflow_token', 'smoke-token');
  localStorage.setItem('neblink_token', 'smoke-token');
  localStorage.setItem('nebflow_locale', 'zh-CN');
  localStorage.setItem('neblink_locale', 'zh-CN');
  localStorage.setItem('stand_sw', '0');
});
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`console: ${m.text()}`); });
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e && e.message}`));

await page.route('**/*', async (route) => {
  const url = new URL(route.request().url());
  if (url.origin === ORIGIN && url.pathname === '/fixture-origin') return route.fulfill({ status: 200, contentType: 'text/html', body: 'fixture-origin' });
  let p = url.pathname;
  const method = route.request().method();
  if (p === '/api/conversations') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  if (p === '/api/friends') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: FRIENDS, incoming: [], outgoing: [] }) });
  if (p === '/api/groups') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUPS) });
  if (p === '/api/groups/invites') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"incoming":[]}' });
  if (p === '/api/bots' && method === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: GLOBAL_BOTS }) });
  if (p === '/api/groups/g-1/bots') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ROSTER) });
  if (p === '/api/groups/g-1/members') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MEMBERS) });
  if (p === '/api/groups/g-1/messages' && method === 'POST') {
    try { SENT.push(JSON.parse(route.request().postData() || '{}')); } catch { SENT.push({}); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messageId: 900 + SENT.length, conversationId: 'g-1', createdAt: iso(Date.now()) }) });
  }
  if (p.startsWith('/api/groups/g-1/messages')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUP_MSGS) });
  if (p.startsWith('/api/plugins/available')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PLUGINS_AVAILABLE) });
  if (p === '/api/nf-authcheck') return route.fulfill({ status: 204, headers: { 'x-nebula-credential': 'session' } });
  if (p === '/api/neblink/status') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ loggedIn: true, device: { id: 'self-dev', name: '工作台' }, peers: [] }) });
  if (p === '/api/brand') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ name: 'Nebula', displayName: 'Nebula' }) });
  if (p === '/') p = '/index.html';
  const file = normalize(join(WEB, p));
  if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
  try {
    return route.fulfill({ status: 200, contentType: MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream', body: readFileSync(file) });
  } catch {
    if (!p.startsWith('/js/') && !p.startsWith('/css/') && !p.startsWith('/brand/')) MISSING.push(method + ' ' + p);
    return route.fulfill({ status: 404, body: 'not found' });
  }
});

await page.routeWebSocket(/\/ws/, (ws) => {
  const send = (o) => ws.send(JSON.stringify(o));
  const sendConfig = () => send({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {} });
  const sendSessions = () => send({ type: 'sessionList', sessions: [{ id: 'sess-1', name: '主会话', agentName: 'Nebula' }], folders: [], activeId: 'sess-1' });
  sendConfig(); sendSessions();
  ws.onMessage((raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'ping') { send({ type: 'pong' }); return; }
    if (msg.type === 'getConfig') sendConfig();
    else if (msg.type === 'getSessions' || msg.type === 'listSessions') sendSessions();
    else if (msg.type === 'getHistory') {
      send({ type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId, hasMore: false, offset: 0, total: 1,
        messages: [{ type: 'user', text: 'boot seed（#5883 夹具）', timestamp: T0 - 300000 }] });
    }
  });
});

await page.goto(`${ORIGIN}/`);
try {
  await page.waitForFunction(async () => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === 'sess-1' && s.ws && s.ws.readyState === 1;
  }, undefined, { timeout: 20000 });
  await page.waitForSelector('#chat .row', { timeout: 15000 });
} catch (e) {
  console.error('[boot-debug] console errors:', JSON.stringify(consoleErrors.slice(0, 12), null, 1));
  console.error('[boot-debug] body class:', await page.evaluate(() => document.body.className).catch(() => 'n/a'));
  console.error('[boot-debug] html len:', await page.evaluate(() => document.documentElement.outerHTML.length).catch(() => 'n/a'));
  throw e;
}
await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), undefined, { timeout: 15000 });
await page.waitForTimeout(400);

// ── 页侧 helpers ─────────────────────────────────────────────────────────
let passed = 0, failed = 0;
const check = (name, ok, extra = '') => {
  if (!CAPTURE_ONLY) { passed += ok ? 1 : 0; failed += ok ? 0 : 1; }
  console.log(`${ok ? 'PASS' : (CAPTURE_ONLY ? 'captured-only' : 'FAIL')}  ${name}${extra ? '  — ' + extra : ''}`);
};
const shot = async (name) => page.screenshot({ path: join(EVID_DIR, `${SHOT_PREFIX}-${name}.png`), fullPage: false });
const setTheme = async (theme) => { await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); }, theme); await page.waitForTimeout(200); };

try {
  // ══ ⑤ 主会话斜杠面板（先跑，避免群窗遮罩干扰）══════════════════════════
  await page.fill('#input', '/');
  await page.waitForSelector('#slash-dropdown.on', { timeout: 10000 });
  await page.waitForTimeout(700); // 插件数据补渲（异步 kick）
  const slash = await page.evaluate(() => {
    const dd = document.getElementById('slash-dropdown');
    const rows = [...dd.querySelectorAll('.slash-item')];
    const emailRow = rows.find((r) => (r.querySelector('.slash-cmd') || {}).textContent === '/email');
    const desc = emailRow && emailRow.querySelector('.slash-desc');
    if (!desc) return null;
    const cs = getComputedStyle(desc);
    return {
      rows: rows.map((r) => (r.querySelector('.slash-cmd') || {}).textContent),
      descLines: Math.round(desc.clientHeight / parseFloat(cs.lineHeight || '16')),
      clientHeight: desc.clientHeight,
      whiteSpace: cs.whiteSpace,
      truncated: desc.scrollWidth > desc.clientWidth,
      titleLen: (desc.getAttribute('title') || '').length,
      itemHeight: emailRow.getBoundingClientRect().height,
    };
  });
  check('⑤ / 面板列出 /model 与 /email（长说明插件在场）',
    !!slash && slash.rows.includes('/model') && slash.rows.includes('/email'), JSON.stringify(slash && slash.rows));
  check('⑤ /email 说明单行钳：不换行 + 省略号截断 + 高度 ≈ 1 行（≤20px）',
    !!slash && slash.whiteSpace === 'nowrap' && slash.truncated && slash.clientHeight <= 20,
    JSON.stringify(slash && { clientHeight: slash.clientHeight, truncated: slash.truncated, whiteSpace: slash.whiteSpace }));
  check('⑤ 完整说明在 title（悬浮/长按可读，不撑高列表项）',
    !!slash && slash.titleLen > 200 && slash.itemHeight < 80,
    JSON.stringify(slash && { titleLen: slash.titleLen, itemHeight: slash.itemHeight }));
  await setTheme('dark');
  await shot('slash-panel-dark');
  await setTheme('light');
  await shot('slash-panel-light');
  await page.fill('#input', '');

  // ══ ①②③④ 群窗 @ 弹层 ═══════════════════════════════════════════════
  // 手机层（body.mobile-layer，≤768px）活动栏不渲染 ⇒ 消息入口 = 底部 dock 键
  // （tests/contact-shell.spec.mjs:341 同款判据）。
  await page.click('[data-dock="messages"]', { timeout: 10000 });
  await page.waitForTimeout(900);
  try {
    await page.waitForSelector('.fm-conv-row[data-conversation-id="g-1"]', { timeout: 10000 });
  } catch (e) {
    const dbg = await page.evaluate(() => {
      const box = document.getElementById('fm-conversations');
      return {
        boxPresent: !!box,
        rows: box ? box.querySelectorAll('.fm-conv-row').length : 0,
        text: box ? (box.innerText || '').slice(0, 200) : null,
        activePanel: document.querySelector('.mobile-panel.active') ? 'has-active' : (document.body.className || ''),
      };
    }).catch(() => 'eval-fail');
    console.error('[conv-debug]', JSON.stringify(dbg));
    console.error('[conv-debug] missing endpoints:', JSON.stringify([...new Set(MISSING)].slice(0, 15)));
    console.error('[conv-debug] console errors:', JSON.stringify(consoleErrors.slice(0, 8)));
    throw e;
  }
  await page.click('.fm-conv-row[data-conversation-id="g-1"]');
  try {
    // 手机层：窗壳被 page controller 收养（modal 挂进 .mobile-page-body，overlay 留空）
    // ⇒ 面向 document 全域找 .fm-modal（desktop 才是 #fm-chat-overlay 直挂）。
    await page.waitForSelector('.fm-modal .fm-flow', { timeout: 10000 });
  } catch (e) {
    const dbg = await page.evaluate(() => {
      const ov = document.getElementById('fm-chat-overlay');
      const modal = ov && ov.querySelector('.fm-modal');
      const anyModal = document.querySelector('.fm-modal');
      const flow = modal && modal.querySelector('.fm-flow');
      return {
        overlay: !!ov, modal: !!modal, flow: !!flow,
        anyModal: !!anyModal,
        anyModalParent: anyModal ? (anyModal.parentElement && (anyModal.parentElement.id || anyModal.parentElement.className)) : null,
        anyModalHasFlow: anyModal ? !!anyModal.querySelector('.fm-flow') : false,
        flowVisible: flow ? !!(flow.offsetWidth || flow.offsetHeight) : false,
        modalClass: modal ? modal.className : null,
        overlayHTMLHead: ov ? (ov.innerHTML || '').slice(0, 150) : null,
      };
    }).catch(() => 'eval-fail');
    console.error('[win-debug]', JSON.stringify(dbg));
    console.error('[win-debug] console errors:', JSON.stringify(consoleErrors.slice(0, 6)));
    console.error('[win-debug] missing endpoints:', JSON.stringify([...new Set(MISSING)].slice(0, 10)));
    throw e;
  }
  await page.waitForTimeout(800); // 名册/成员缓存装载（开窗腿）

  const composer = '.fm-modal textarea.fm-input';
  await page.fill(composer, '@');
  await page.waitForSelector('.fm-input-wrap #mention-dropdown.on', { timeout: 10000 });
  await page.waitForTimeout(400);
  const popup = await page.evaluate(() => {
    const dd = document.querySelector('.fm-input-wrap #mention-dropdown.on');
    if (!dd) return null;
    return {
      title: (dd.querySelector('.dd-group-title') || {}).textContent || '',
      names: [...dd.querySelectorAll('.mention-item .mention-name')].map((n) => n.textContent.trim()),
      badgeCount: dd.querySelectorAll('.mention-badge').length,
    };
  });
  check('① 弹层标题 = 群域词条（成员与 Bot）', !!popup && popup.title === '本群可 @ 的成员与 Bot', JSON.stringify(popup && popup.title));
  check('① 候选 = 本群名册 Bot + 本群成员（小红薯/Kai/Mashiro/林一舟）',
    !!popup && ['小红薯', 'Kai', 'Mashiro', '林一舟'].every((n) => popup.names.includes(n)),
    JSON.stringify(popup && popup.names));
  check('① 🔴 全局 Bot 零兜底：小红书/Auto/Bob/Lean 不得出现在群 @ 弹层',
    !!popup && !['小红书', 'Auto', 'Bob', 'Lean'].some((n) => popup.names.includes(n)),
    JSON.stringify(popup && popup.names));
  check('③ 弹层行零徽标：「智能体」蓝徽整件退役',
    !!popup && popup.badgeCount === 0, `badges=${popup && popup.badgeCount}`);
  await setTheme('dark');
  await shot('mention-popup-dark');
  await setTheme('light');
  await shot('mention-popup-light');
  await setTheme('dark');

  // ② 拾取成员 Mashiro → 插入 @Mashino␣ + 无边框芯片
  const pick = await page.evaluate(() => {
    const dd = document.querySelector('.fm-input-wrap #mention-dropdown.on');
    if (!dd) return null;
    const rows = [...dd.querySelectorAll('.mention-item')];
    const row = rows.find((r) => (r.querySelector('.mention-name') || {}).textContent?.trim() === 'Mashiro');
    if (!row) return null;
    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return true;
  });
  await page.waitForTimeout(300);
  const chip = await page.evaluate(() => {
    const input = document.querySelector('.fm-modal textarea.fm-input');
    const c = document.querySelector('.fm-input-wrap .composer-bot-chip[data-mention-kind="friend"]');
    if (!c) return { value: input ? input.value : null, chip: false };
    const cs = getComputedStyle(c);
    return {
      value: input ? input.value : null,
      chip: true,
      kind: c.getAttribute('data-mention-kind'),
      borderWidth: cs.borderTopWidth,
      borderStyle: cs.borderTopStyle,
    };
  });
  check('② @群友可拾取：插入 `@Mashiro `（尾随空格）+ friend 芯片', !!pick && !!chip && chip.value === '@Mashiro ' && chip.chip === true,
    JSON.stringify(chip));
  check('③ 已插入 @ 芯片无边框（既往令沿用，亮/暗同法）',
    !!chip && chip.chip && chip.borderWidth === '0px' && chip.borderStyle === 'none',
    JSON.stringify(chip && { borderWidth: chip.borderWidth, borderStyle: chip.borderStyle }));

  // ③/④ `#` 不误触发 + 发送 mentions 形状
  await page.fill(composer, '');
  await page.fill(composer, '#');
  await page.waitForTimeout(500);
  const hashState = await page.evaluate(() => {
    const dd = document.querySelector('.fm-input-wrap #mention-dropdown');
    return { open: !!dd && dd.classList.contains('on'), rows: dd ? dd.querySelectorAll('.mention-item').length : 0 };
  });
  check('④ 群窗输入 # 不弹任何候选浮层', hashState.open === false, JSON.stringify(hashState));

  await page.fill(composer, '@小红薯 会议纪要放哪了？');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  const botSend = SENT[SENT.length - 1];
  check('④ @本群 Bot 仍出结构化 mentions（服务端裁决面不回退）',
    !!botSend && JSON.stringify(botSend.mentions) === JSON.stringify([{ ownerUserId: 'u-kai', botId: 'bot-hs' }]),
    JSON.stringify(botSend && botSend.mentions));

  await page.fill(composer, '@Mashiro 收到，今晚对一遍。');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  const memberSend = SENT[SENT.length - 1];
  check('② @群友发送：正文原样保留 @Mashiro，无 mentions 键（请求体逐字节同形）',
    !!memberSend && memberSend.body === '@Mashiro 收到，今晚对一遍。' && !('mentions' in memberSend),
    JSON.stringify(memberSend && { body: memberSend.body, hasMentions: 'mentions' in memberSend }));

  // 零后端 harness 的未桩化端点会刷 "Failed to load resource" 404（良性、与本批无关）
  // —— console 门只拦**非资源加载**错误（JS 异常/断言），页面级 pageerror 一票否决。
  // ResizeObserver loop 通知 = 浏览器逐帧重试的良性提示（规范语义），不计异常。
  const jsErrors = consoleErrors.filter((m) => !m.startsWith('console: Failed to load resource')
    && !m.includes('ResizeObserver loop'));
  check('页面零 JS 异常（console/pageerror 除资源 404 噪声）', jsErrors.length === 0, JSON.stringify(jsErrors.slice(0, 3)));
} finally {
  await browser.close();
  originServer.close();
}

console.log(`\n${SHOT_PREFIX}: ${passed} passed, ${failed} failed  (evidence: ${EVID_DIR})`);
process.exit(CAPTURE_ONLY ? 0 : (failed === 0 ? 0 : 1));
