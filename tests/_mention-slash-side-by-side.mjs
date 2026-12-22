#!/usr/bin/env node
// _mention-slash-side-by-side.mjs — #5895 统一面板批（作者验收令 2026-12-22 22:39
// 「站内统一的不是应该像斜杆命令那样的吗」）的**并排对照证据**捕获脚本。
//
// 产出：.stand/tmp/5895-group-composer-unified-sheet/evidence/ 下
//   mention-slash-desktop-{light,dark}.png —— 桌面 1280×860：@ 弹层（群窗）与
//   / 命令面板（主会话）元素级截图并排（同视口同尺寸）；
//   mention-slash-mobile-{light,dark}.png —— 390×844 手机视口同款并排。
//
// 手机视口口径（探针实测 2026-12-22）：手机层 IA 的 .mobile-page 表（messages/
// contacts/canvas/workbench/…）**没有主会话聊天页** —— #input 只以桌面布局存在于
// 页底层、被 conversations 列表页覆盖（topElement=fm-conversations），/ 面板在手机
// 层没有诚实宿主面。按 app 自身口径「窄桌面窗仍走桌面档」（css/friends.css 头注：
// 手机层语义不随宽度漂移），390 宽的双面同拍取**窄桌面窗（isMobile=false）桌面层**
// —— @ 与 / 同页同视口同层；手机层（isMobile=true）的 @ 弹层原照另落
// mention-mobile-*.png 备查（作者实拍同面）。
//
// 夹具与桩 = tests/group-composer-mention-slash-visual.spec.mjs 同款（真 Chromium +
// 真 web 树 + route 桩，REST/WS 零后端）。Run: node tests/_mention-slash-side-by-side.mjs

import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = normalize(join(HERE, '..', 'src', 'main', 'resources', 'web'));
const EVID_DIR = process.env.EVID_DIR
  || join(HERE, '..', '..', '..', '..', '.stand', 'tmp', '5895-group-composer-unified-sheet', 'evidence');
mkdirSync(EVID_DIR, { recursive: true });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ── 夹具（= visual spec 同款语料：本群名册 Bot 小红薯 + 成员三名；/email 长说明插件）──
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
const EMAIL_DESC = '邮件 Bot 插件首版（E0–E3 + E5a 来信提醒声明）：stdio MCP 服务端提供五件工具——ListEmails / SearchEmails / ReadEmail 非交互读信（调用时即时连 IMAP、无后台轮询、60 秒调用级缓存）、SendEmail 交互性发信（必出 structured_confirm 确认卡，作者点确认后才连 SMTP、取消即断、失败不自动重试），CheckNewEmails 来信拉取（记录参 since_uid，返回整回叫补降级并生成 58 张截图（在超长说明里继续堆字以验证单行钳确实生效）。';
const PLUGINS_AVAILABLE = {
  available: [
    { name: 'email', description: EMAIL_DESC, version: '0.1.0', type: 'project', kind: ['agent'], mounted: false, mountable: true },
    { name: 'recorder', description: '录音整理插件', version: '0.2.0', type: 'project', kind: ['agent'], mounted: true, mountable: true },
  ],
};

const originServer = http.createServer((_req, res) => { res.writeHead(200); res.end('fixture-origin'); });
await new Promise((r) => originServer.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${originServer.address().port}`;

const browser = await chromium.launch({ headless: process.env.HEADLESS !== '0' });

/** 给一个 page 挂 route 桩 + WS 桩（桌面/窄窗两上下文同款）。 */
function wire(pg) {
  pg.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === ORIGIN && url.pathname === '/fixture-origin') return route.fulfill({ status: 200, contentType: 'text/html', body: 'fixture-origin' });
    let p = url.pathname;
    const method = route.request().method();
    if (p === '/api/conversations') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (p === '/api/friends') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: FRIENDS, incoming: [], outgoing: [] }) });
    if (p === '/api/groups') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUPS) });
    if (p === '/api/groups/invites') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"incoming":[]}' });
    if (p === '/api/bots' && method === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [] }) });
    if (p === '/api/groups/g-1/bots') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ROSTER) });
    if (p === '/api/groups/g-1/members') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MEMBERS) });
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
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  pg.routeWebSocket(/\/ws/, (ws) => {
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
          messages: [{ type: 'user', text: 'boot seed（#5895 夹具）', timestamp: T0 - 300000 }] });
      }
    });
  });
}

/** 引导一个桩化 page 到主会话就绪态（首帧偶发慢 → 一次重试兜底）。 */
async function boot(pg) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await pg.goto(`${ORIGIN}/`);
      await pg.waitForFunction(async () => {
        const s = (await import('/js/state.js')).default;
        return s.activeSessionId === 'sess-1' && s.ws && s.ws.readyState === 1;
      }, undefined, { timeout: 20000 });
      await pg.waitForSelector('#chat .row', { timeout: 15000 });
      await pg.waitForTimeout(400);
      return;
    } catch (e) {
      if (attempt === 2) throw e;
      console.log('boot retry:', String(e).split('\n')[0].slice(0, 140));
    }
  }
}

/** 桩化 page 工厂（种子 token/locale/SW 关停与 visual spec 同款）。 */
async function stubbedPage(viewport, mobile) {
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 2,
    ...(mobile ? { isMobile: true, hasTouch: true } : {}),
  });
  await context.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'smoke-token');
    localStorage.setItem('neblink_token', 'smoke-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
  });
  const pg = await context.newPage();
  wire(pg);
  return pg;
}

/** 面板操作 helpers（参数化 page —— 桌面腿与窄窗腿各持一页）。 */
const makeHelpers = (pg) => {
  const setTheme = async (theme) => { await pg.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); }, theme); await pg.waitForTimeout(200); };
  const shotEl = async (sel, name) => {
    await pg.locator(sel).first().screenshot({ path: join(EVID_DIR, `${name}.png`) });
    return join(EVID_DIR, `${name}.png`);
  };
  const slashShot = async (tag) => {
    await pg.fill('#input', '/');
    try {
      await pg.waitForSelector('#slash-dropdown.on', { timeout: 8000 });
    } catch { return null; }
    await pg.waitForTimeout(700); // 插件数据补渲（异步 kick）
    const p = await shotEl('#slash-dropdown', `slash-${tag}`);
    await pg.fill('#input', '');
    await pg.waitForTimeout(150);
    return p;
  };
  const mentionShot = async (tag) => {
    await pg.fill('.fm-modal textarea.fm-input', '@');
    await pg.waitForSelector('.fm-input-bar #mention-dropdown.on', { timeout: 8000 });
    await pg.waitForTimeout(400);
    return shotEl('.fm-input-bar #mention-dropdown.on', `mention-${tag}`);
  };
  const openGroupWindow = async () => {
    const rowSel = '.fm-conv-row[data-conversation-id="g-1"]';
    // 可见性感知：行不可见才点入口钮（避免 toggle 收起）。
    if (!(await pg.locator(rowSel).first().isVisible().catch(() => false))) {
      await pg.click('#messages-btn', { timeout: 10000 });
      await pg.waitForTimeout(500);
    }
    await pg.waitForSelector(rowSel, { state: 'visible', timeout: 10000 });
    await pg.click(rowSel);
    await pg.waitForSelector('.fm-modal .fm-flow', { timeout: 10000 });
    await pg.waitForTimeout(800); // 名册/成员缓存装载（开窗腿）
  };
  return { setTheme, shotEl, slashShot, mentionShot, openGroupWindow };
};

/** 并排合成：两元素照 → 一张对照图（同视口注记）。 */
async function composite(left, right, out, caption) {
  const b64 = (p) => readFileSync(p).toString('base64');
  const cpage = await browser.newPage();
  await cpage.setViewportSize({ width: 200, height: 200 });
  await cpage.setContent(`<div id="wrap" style="display:inline-flex;gap:20px;padding:20px;background:#eef0f3;align-items:flex-end">
    <figure style="margin:0"><img src="data:image/png;base64,${b64(left)}" style="display:block"><figcaption style="font:13px sans-serif;color:#333;padding-top:6px">${caption.left}</figcaption></figure>
    <figure style="margin:0"><img src="data:image/png;base64,${b64(right)}" style="display:block"><figcaption style="font:13px sans-serif;color:#333;padding-top:6px">${caption.right}</figcaption></figure>
  </div>`);
  const dims = await cpage.evaluate(() => {
    const w = document.getElementById('wrap').getBoundingClientRect();
    return { width: Math.ceil(w.width) + 40, height: Math.ceil(w.height) + 40 };
  });
  await cpage.setViewportSize({ width: Math.min(dims.width, 4000), height: Math.min(dims.height, 2000) });
  await cpage.waitForTimeout(150);
  await cpage.screenshot({ path: out, fullPage: true });
  await cpage.close();
  console.log(`composite: ${out}`);
}

// ══ 桌面腿（1280×860 桌面层）：/ 面板（主会话）+ @ 弹层（群窗），亮/暗各一张 ══
const pageD = await stubbedPage({ width: 1280, height: 860 }, false);
const hd = makeHelpers(pageD);
await boot(pageD);
for (const theme of ['light', 'dark']) {
  await hd.setTheme(theme);
  const slash = await hd.slashShot(`desktop-${theme}`);
  await hd.openGroupWindow();
  const mention = await hd.mentionShot(`desktop-${theme}`);
  if (slash && mention) {
    await composite(mention, slash, join(EVID_DIR, `mention-slash-desktop-${theme}.png`),
      { left: '@ 弹层（群窗）', right: `/ 命令面板（主会话）— desktop 1280×860 ${theme}` });
  } else {
    console.log(`SKIP desktop-${theme}: slash=${!!slash} mention=${!!mention}`);
  }
  // 亮→暗腿之间重载清场（群窗模态开着会盖住主会话 #input）
  if (theme === 'light') { await pageD.reload(); await boot(pageD); }
}

// ══ 手机视口腿（390×844 窄窗桌面层）：同页同层同视口拍 @ 与 /，亮/暗各一张 ══
// 口径见文件头注：手机层 IA 无主会话面 → 390 宽双面同拍取窄窗桌面层（app 语义
// 「窄桌面窗仍走桌面档」）；手机层（isMobile）的 @ 弹层原照另拍备查。
const pageM = await stubbedPage({ width: 390, height: 844 }, false);
const hm = makeHelpers(pageM);
const pagePhone = await stubbedPage({ width: 390, height: 844 }, true); // 手机层 @ 原照（备查）
const hp = makeHelpers(pagePhone);
await boot(pageM);
for (const theme of ['light', 'dark']) {
  await hm.setTheme(theme);
  const slash = await hm.slashShot(`mobile-${theme}`);
  await hm.openGroupWindow();
  const mention = await hm.mentionShot(`mobile-${theme}`);
  if (slash && mention) {
    await composite(mention, slash, join(EVID_DIR, `mention-slash-mobile-${theme}.png`),
      { left: '@ 弹层（群窗）', right: `/ 命令面板（主会话）— mobile 390×844 ${theme}（窄窗桌面层）` });
  } else {
    console.log(`SKIP mobile-${theme}: slash=${!!slash} mention=${!!mention}`);
  }
  if (theme === 'light') { await pageM.reload(); await boot(pageM); }
}
// 手机层（isMobile）@ 弹层原照两张（作者实拍同面；其 / 面板无手机层宿主，见头注）
try {
  await boot(pagePhone);
  await hp.setTheme('light');
  await hp.openGroupWindow();
  await hp.mentionShot('mobile-layer-light');
  await pagePhone.reload(); await boot(pagePhone);
  await hp.setTheme('dark');
  await hp.openGroupWindow();
  await hp.mentionShot('mobile-layer-dark');
} catch (e) {
  console.log('mobile-layer @ 备查照失败（不影响交付对照图）:', String(e).slice(0, 200));
}

await browser.close();
originServer.close();
console.log('done.');
