// group-bot-avatar-grouprow.spec.mjs — 群窗 senderBot 行头像链回归（2026-12-23 报障）。
//
// 背景（作者报障 2026-12-23 IMG_2875 + 引擎 relay WARN 2026-12-22 22:38）：手机端群聊
// Bot 消息头与 footer 药丸恒空白。根因 = 字节请求**停滞**（relay bulk stall：「pipelined
// frame did not complete within 80000ms — bulk writer still draining」，path=
// /api/bots/bot-6b03c5c0/pet/sheet.png headSent=true）时 <img> 不发 error 也不发 load：
//   · 旧 buildUploadedAvatarEl 无看门狗 ⇒ 第一帧永久 pending，回落/升级链全不触发；
//   · 旧 probePetSheet 无超时 ⇒ upgrade 的 await 永不落定（共享探测缓存还钉死该挂起）。
// 被测面：
//   P1 健康路径：群行作者槽升级为 .bot-avatar-pet（28 动画面）+ footer 药丸静态支
//      （static.png 404 ⇒ 精灵表 idle 首帧）——旧 group-bot-web P1a 只断
//      childElementCount>0，像素兜底即过，掩盖本 bug 的盲区补上；
//   P2 双停滞（avatar+sheet 全挂）：8s 看门狗内回落身份标识（svg），槽位**永不**恒空白；
//   P3 仅 sheet 停滞（avatar 200）：12s 探测超时后 upgrade 落定、已载入的_uploaded
//      头像保持在场（不白圈、不挂起、无 pet 替换）。
//
// 🔴 驱动面：真 web 树 + route 桩（REST/WS 零后端，资产用合成 1×1 PNG——探针只认
//   可解码图，背景几何由 pet 声明驱动，与素材内积无关）。零宿主实例依赖。
//
// Run: node tests/group-bot-avatar-grouprow.spec.mjs   （退出码 0 = 全绿）

import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// 可解码 1×1 PNG（合成资产：P1 探针/背景只需可载入；P2/P3 用 route 挂起制造停滞）。
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const T0 = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const svgAv = (bg, ch) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="14" fill="${bg}"/>` +
  `<text x="32" y="43" font-family="sans-serif" font-size="30" fill="#ffffff" text-anchor="middle">${ch}</text></svg>`,
);
const AV_KAI = svgAv('#e07b39', 'K');
const AV_ME = svgAv('#4a90d9', 'M');

const SELF_ID = 'u-mashiro';
const BOT_ID = 'bot-av-1';
const BOT_UPDATED_AT = T0 - 3600e3;
/** pet 声明（几何最小合体：cols/rows 驱动 background-size，与素材内积无关）。 */
const PET = {
  kind: 'pet', sheet: null, frameSize: 8, baseline: 7, cols: 8, rows: 9,
  actions: [{ name: 'idle', row: 0, count: 8, frameMs: 200, once: false }],
  stateMap: { idle: 'idle' },
};
const AUTO_BOT = {
  id: BOT_ID, name: 'Auto', intro: '群窗头像链回归夹具', plugins: [], modelRef: null,
  createdAt: T0 - 86400e3, updatedAt: BOT_UPDATED_AT, isDefault: false,
  avatarUrl: `/api/bots/${BOT_ID}/avatar`, safetyMode: null, pet: PET,
  avatar: { color: '#FACC15', pattern: ['000000000000', '000001100000', '000111110000', '001121211000', '000111110000', '000300030000', '000000000000'], palette: ['#FACC15', '#111827', '#F97316'] },
};

const FRIENDS = [
  { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI },
  { userId: SELF_ID, username: 'mashiro', display_name: 'Mashiro', avatar: AV_ME },
];
const GROUP_MSGS = [
  { id: 200, senderId: 'u-kai', kind: 'text', body: '人类参照行：头像走 friends 数据，与 Bot 链无关。', createdAt: iso(T0 - 600e3), attachments: [] },
  { id: 201, senderId: SELF_ID, kind: 'text', body: '群窗 senderBot 行：作者槽头像 + footer 身份牌（本 spec 被测面）。', createdAt: iso(T0 - 300e3), attachments: [], senderBot: { id: BOT_ID, name: 'Auto', owner: { userId: SELF_ID, name: 'Mashiro' } } },
];
const GROUPS = [{
  groupId: 'g-1', title: '产品设计评审组', role: 'member', memberCount: 3, unreadCount: 0,
  memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }, { userId: SELF_ID, avatar: AV_ME }],
  lastMessage: GROUP_MSGS[1], selfUserId: SELF_ID,
}];
const MEMBERS = {
  'g-1': { selfUserId: SELF_ID, members: [
    { userId: SELF_ID, username: 'mashiro', display_name: 'Mashiro', avatar: AV_ME, role: 'member' },
    { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI, role: 'owner' },
  ] },
};

// ── 落点源（WebKit 不安全端口拒连的同款技法；请求仍走 page.route）────────────
const originServer = http.createServer((_req, res) => { res.writeHead(200); res.end('fixture-origin'); });
const ORIGIN = await new Promise((resolve) => {
  originServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${originServer.address().port}`));
});

/**
 * @param {import('playwright').Browser} browser
 * @param {Set<string>} hangSuffixes pathname 以任一后缀结尾 ⇒ 请求挂起（relay bulk stall 同构）
 */
async function newPage(browser, hangSuffixes = new Set()) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', reducedMotion: 'no-preference' });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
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

    if ([...hangSuffixes].some((sfx) => p.endsWith(sfx))) {
      await new Promise(() => {}); // 停滞：永不回应（无 error 无 load，同 relay bulk stall）
      return;
    }
    if (p === '/api/neblink/status') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        loggedIn: true,
        relay: { available: true, authRejected: false, lastRejectedStatusCode: null, lastRejectedAt: null, selfHeal: 'not-attempted' },
        device: { id: 'self-1', name: '本机', platform: 'macos', userDescription: '', avatarUrl: AV_ME, email: 'qa@example.com' },
        peers: [],
      }) });
    }
    if (p === '/api/conversations') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (p === '/api/friends') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: FRIENDS, incoming: [], outgoing: [] }) });
    if (p === '/api/groups') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUPS) });
    if (p === '/api/groups/invites') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"incoming":[]}' });
    if (p === '/api/bots' && method === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [AUTO_BOT] }) });
    if (p === `/api/bots/${BOT_ID}` && method === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bot: AUTO_BOT }) });
    if (p === `/api/bots/${BOT_ID}/pet/sheet.png`) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1PX });
    if (p === `/api/bots/${BOT_ID}/pet/static.png`) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not_found"}' });
    if (p === `/api/bots/${BOT_ID}/avatar`) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1PX });

    let m = p.match(/^\/api\/groups\/([^/]+)\/members$/);
    if (m) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MEMBERS[decodeURIComponent(m[1])] || { selfUserId: SELF_ID, members: [] }) });
    m = p.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (m) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(decodeURIComponent(m[1]) === 'g-1' ? GROUP_MSGS : []) });
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });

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
          messages: [{ type: 'user', text: 'boot seed（群窗头像链回归）', timestamp: T0 - 300000 }] });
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
  return { page, context, pageErrors };
}

/** 打开 g-1 群窗并等 201 行渲染。 */
async function openGroup(page) {
  await page.evaluate(async () => {
    const m = await import('/js/messages.js');
    await m.openConversation('g-1');
  });
  await page.waitForSelector('.fm-msg[data-message-id="201"]', { timeout: 15000 });
  await page.waitForFunction(() => {
    const line = document.querySelector('.fm-msg[data-message-id="201"] .fm-msg-sender-bot');
    return !!line && /Bot/.test(line.textContent || '');
  }, undefined, { timeout: 10000 });
}

/** 头部作者槽 + footer 药丸的当前节点形态。 */
function slotState(page) {
  return page.evaluate(() => {
    const row = document.querySelector('.fm-msg[data-message-id="201"]');
    const child = row?.querySelector('.fm-msg-avatar')?.firstElementChild || null;
    const pillAvChild = row?.querySelector('.bot-identity-pill-av')?.firstElementChild || null;
    // getAttribute('class')：SVG 元素的 className 是 SVGAnimatedString，不能直接 String()。
    const desc = (n) => n ? `${n.tagName}.${(n.getAttribute && n.getAttribute('class')) || ''}${n.tagName === 'IMG' ? (n.complete ? '{loaded}' : '{pending}') : ''}` : 'EMPTY';
    return { slot: desc(child), pillAv: desc(pillAvChild) };
  });
}

// ═════════════════════════════════════════════════════════════════════════════
let passed = 0, failed = 0;
const check = (name, ok, extra = '') => {
  passed += ok ? 1 : 0; failed += ok ? 0 : 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

const browser = await chromium.launch({ headless: process.env.HEADLESS !== '0' });

// ── P1 健康路径：作者槽升级动画面 + 药丸静态支 ────────────────────────────────
try {
  const { page, context, pageErrors } = await newPage(browser);
  await openGroup(page);
  let s1 = null;
  try {
    await page.waitForFunction(() => {
      const c = document.querySelector('.fm-msg[data-message-id="201"] .fm-msg-avatar')?.firstElementChild;
      return !!c && c.classList.contains('bot-avatar-pet') && !c.classList.contains('bot-avatar-pet-static');
    }, undefined, { timeout: 8000 });
    s1 = await slotState(page);
  } catch { s1 = await slotState(page); }
  check('P1a 健康路径：群 senderBot 行作者槽 28px 升级为动画面 .bot-avatar-pet（盲区回归：非仅「有子节点」）',
    !!s1 && /SPAN\.bot-avatar-pet(?!-static)/.test(s1.slot), JSON.stringify(s1));
  check('P1b 健康路径：footer 药丸 16px 静态支（static.png 404 ⇒ 精灵表 idle 首帧 .bot-avatar-pet-static）',
    !!s1 && s1.pillAv.includes('bot-avatar-pet-static'), JSON.stringify(s1));
  check('P1c 健康路径：无 pageerror（升级链零异常）', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 3)));
  await context.close();
} catch (e) {
  check('P1 健康路径（用例体异常）', false, String(e.message || e).split('\n')[0]);
}

// ── P2 双停滞（avatar+sheet 全挂）：看门狗回落，槽位永不恒空白 ────────────────
try {
  const { page, context, pageErrors } = await newPage(browser, new Set([`/bots/${BOT_ID}/avatar`, '/pet/sheet.png']));
  await openGroup(page);
  await page.waitForTimeout(2000);
  const sEarly = await slotState(page);
  await page.waitForTimeout(8500); // 越过 8s 看门狗（行渲染后 ~10.5s，稳态回落）
  const sLate = await slotState(page);
  check('P2a 双停滞：首帧 = 上传图 <img> pending（第一帧语义保留）',
    /IMG\.bot-avatar-img\{pending\}/.test(sEarly.slot), JSON.stringify(sEarly));
  check('P2b 双停滞：8s 看门狗后作者槽回落身份标识 svg（2026-12-23 报障主断言：不再恒空白）',
    /svg\.bot-avatar-svg/.test(sLate.slot) && !/IMG.*\{pending\}/.test(sLate.slot), JSON.stringify(sLate));
  check('P2c 双停滞：footer 药丸同步回落身份标识（灰圆内可见像素）',
    /svg\.bot-avatar-svg/.test(sLate.pillAv), JSON.stringify(sLate));
  check('P2d 双停滞：无 pageerror（看门狗回落零异常）', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 3)));
  await context.close();
} catch (e) {
  check('P2 双停滞（用例体异常）', false, String(e.message || e).split('\n')[0]);
}

// ── P3 仅 sheet 停滞（avatar 200）：探测超时落定，已载入头像保持在场 ─────────
try {
  const { page, context, pageErrors } = await newPage(browser, new Set(['/pet/sheet.png']));
  await openGroup(page);
  await page.waitForTimeout(2500); // avatar 已载入；sheet 探测停滞中
  const sEarly = await slotState(page);
  await page.waitForTimeout(12500); // 越过 12s 探测超时（upgrade 落定：无 pet 可换，保持首帧）
  const sLate = await slotState(page);
  check('P3a 仅 sheet 停滞：已载入的上传头像在场（探测停滞期间不白圈）',
    /IMG\.bot-avatar-img\{loaded\}/.test(sEarly.slot), JSON.stringify(sEarly));
  check('P3b 仅 sheet 停滞：12s 探测超时后 upgrade 落定，头像仍可见（无 pet 替换、无挂起白圈）',
    (/IMG\.bot-avatar-img\{loaded\}/.test(sLate.slot) || /svg\.bot-avatar-svg/.test(sLate.slot))
      && !/IMG.*\{pending\}/.test(sLate.slot) && !sLate.slot.includes('bot-avatar-pet'), JSON.stringify(sLate));
  check('P3c 仅 sheet 停滞：无 pageerror（超时链路零异常）', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 3)));
  await context.close();
} catch (e) {
  check('P3 仅 sheet 停滞（用例体异常）', false, String(e.message || e).split('\n')[0]);
}

await browser.close();
originServer.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
