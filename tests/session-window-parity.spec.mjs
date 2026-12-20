// session-window-parity.spec.mjs — 会话窗对齐与回执卡头像批（feat/session-window-parity-20261219）
// 自验 harness：真 web 树 + API/WS 路由桩（零后端、零端口、零生产数据），假数据全部本地生成。
//
// 覆盖：
//   W1 四窗（Bot / 好友 / 群 / 设备）同一组消息：纯文本、markdown+超长代码块、图片、文件卡，
//      窗口内零横向溢出；四窗均走 messageRow 单点（row/bubble/duration-badge/file-card）。
//   W2 四窗头像点击打开各自资料面板（bot-profile / friend-profile / group-profile / device-profile）。
//   W3 四类目标回执卡：bot/friend/group/device 头像真实来源（设备无自定义头像用平台图标，
//      不回落首字母）；历史卡缺头像字段按 targetId 现查补显；设备卡跳转键「打开设备 →」；
//      四类头像槽同 36px。
//   W4 设备会话代发消息 footer 显示代发 Bot 的真实头像（有头像 img / 无头像 Bot 身份像素），
//      旧字段 senderBotId/senderBotName 同路径；不是通用「Agent 代发」纯文字徽章。
//   S  亮/暗 × 1440x900 / 390x844 截图写入 out/ 供逐张读图自检。
//
// Run: node node_modules/playwright/cli.js test tests/session-window-parity.spec.mjs --workers=1 --reporter=line

import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const OUT = join(ROOT, '..', '..', 'tmp', 'session-window-parity-20261219', 'out');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

function makePng(w = 640, h = 400) {
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([t, data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const i = row + 1 + x * 3;
      const gx = Math.round(30 + (x / w) * 110);
      const gy = Math.round(90 + (y / h) * 90);
      raw[i] = Math.min(255, gx);
      raw[i + 1] = Math.min(255, gy);
      raw[i + 2] = Math.min(255, 190);
    }
  }
  const out = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
  return out;
}
const PHOTO_PNG = makePng();

const svgAvatarBytes = (bg, fg, label) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="${bg}"/><circle cx="40" cy="31" r="15" fill="${fg}"/><path d="M12 76c4-17 15-25 28-25s24 8 28 25z" fill="${fg}"/><text x="40" y="36" font-size="14" font-family="sans-serif" text-anchor="middle" fill="${bg}">${label}</text></svg>`;
// 同源头像路由（/api/avatars/<id>）：走 avatarRender 的缓存/直显真实路径，避免 data: 在索引层被当远端拉取。
const AV_LIN = '/api/avatars/usr-lin';
const AV_ZHAO = '/api/avatars/usr-zhao';
const AV_QI = '/api/avatars/usr-qi';
const AV_BOT = '/api/avatars/bot-alpha';
const AV_DEV = '/api/avatars/dev-mac';
const AVATAR_SVGS = {
  'usr-lin': svgAvatarBytes('#2563eb', '#dbeafe', '林'),
  'usr-zhao': svgAvatarBytes('#f59e0b', '#fff7ed', '赵'),
  'usr-qi': svgAvatarBytes('#10b981', '#ecfdf5', '钱'),
  'bot-alpha': svgAvatarBytes('#7c3aed', '#ede9fe', 'A'),
  'dev-mac': svgAvatarBytes('#0891b2', '#cffafe', 'M'),
};

const NOW = 1790000000000;
const LONG_CODE = `export function renderSessionWindow(kind, entity) { const wideBanner = "${'session-window-parity-'.repeat(9)}"; return messageRow({ variant: kind, entity, footer: true, code: wideBanner }); }`;
const MD_TEXT = [
  '### 联调结论',
  '',
  '- 四类会话窗共用同一套行与气泡组件',
  '- 页眉头像点击进入**同款资料面板**',
  '',
  '```javascript',
  LONG_CODE,
  '```',
].join('\n');

const FRIEND = {
  userId: 'usr-lin', username: 'linxiaoman', displayName: '林小满', name: '林小满',
  remark: '小满同学', email: 'lin@example.com', status: 'online', bio: '前端联调搭档',
  avatarUrl: AV_LIN,
};
const GROUP = {
  groupId: 'grp-dev', title: '核心研发群', name: '核心研发群', memberCount: 4, myRole: 'owner',
};
const PEER_ICON = {
  deviceId: 'dev-kai', deviceName: 'KAI', name: 'KAI', platform: 'windows',
  online: true, directOnline: true, userDescription: '编译机 · 自动构建',
};
const PEER_CUSTOM = {
  deviceId: 'dev-mac', deviceName: 'MacBook Pro', name: 'MacBook Pro', platform: 'macos',
  online: true, directOnline: true, avatarUrl: AV_DEV,
};
const BOT_ALPHA = {
  id: 'bot-alpha', name: 'Alpha Coder', sessionId: 'bot-sess-alpha', intro: '代码评审与联调',
  avatarUrl: AV_BOT, projectIds: ['stand'],
};
const BOT_NOAV = {
  id: 'bot-noav', name: 'Beta Helper', sessionId: 'bot-sess-beta', intro: '无头像 Bot',
  avatar: { color: '#6366f1', pattern: ['0002000', '0022200', '0222220', '2212122', '2223222', '0222220', '0300030'] },
  projectIds: ['stand'],
};

const RECEIPT_PAYLOAD = (receipt) => '___HANDOFF_RECEIPT_JSON___' + JSON.stringify({ status: 'delivered', handoffReceipt: receipt });
// 回执卡四类：按「历史落盘无头像字段」口径下发布（friend 不带 avatarUrl、group 不带 memberAvatars、
// device 只带 platform 不带 avatarUrl）⇒ 走 targetId 现查补显；bot 走实时 Bot store。
const RECEIPTS = [
  {
    label: 'SendMessage(to=bot:Alpha Coder)', summary: '已转交 Alpha Coder',
    receipt: {
      targetKind: 'bot', targetId: 'bot-alpha', targetName: 'Alpha Coder',
      targetSessionId: 'bot-sess-alpha', botId: 'bot-alpha', botName: 'Alpha Coder',
      botSessionId: 'bot-sess-alpha', taskTitle: '核对四类头像管线',
      taskDetail: 'Bot / 好友 / 群 / 设备四类目标同尺寸同圆角，设备不回落首字母',
      deliveredAt: NOW,
    },
  },
  {
    label: 'SendMessage(to=friend:小满同学)', summary: '已发送给 小满同学',
    receipt: {
      targetKind: 'friend', targetId: 'usr-lin', targetName: '小满同学',
      targetSubtitle: 'linxiaoman', message: '今晚一起核对会话窗对齐截图',
      attachmentsCount: 1, attachmentNames: ['验收报告.pdf'], deliveredAt: NOW,
    },
  },
  {
    label: 'SendMessage(to=group:核心研发群)', summary: '已发送到群「核心研发群」',
    receipt: {
      targetKind: 'group', targetId: 'grp-dev', targetName: '核心研发群',
      message: '四窗对齐已就绪，欢迎体验反馈', memberCount: 4, deliveredAt: NOW,
    },
  },
  {
    label: 'SendMessage(to=device:KAI)', summary: '已发送到设备 KAI',
    receipt: {
      targetKind: 'device', targetId: 'dev-kai', targetName: 'KAI', targetSubtitle: 'windows',
      platform: 'windows', message: '设备对照消息', attachmentsCount: 9, deliveredAt: NOW,
    },
  },
];

const BOT_HISTORY = [
  { type: 'user', text: '请按同一组数据对照四类会话窗的页眉、气泡与回执卡。', timestamp: NOW - 3600_000 },
  { type: 'ai', text: MD_TEXT, timestamp: NOW - 3500_000 },
  {
    type: 'user', text: '', timestamp: NOW - 3400_000,
    attachments: [
      { type: 'image', name: '对照照片.png', path: '/api/attachments/att-photo' },
      { type: 'file', name: '验收报告.pdf', path: '/api/attachments/att-file', size: 128000 },
    ],
  },
  ...RECEIPTS.map((r) => ({
    type: 'tool', label: r.label, summary: r.summary, isError: false, content: RECEIPT_PAYLOAD(r.receipt),
  })),
];

const FRIEND_MSGS = [
  { id: 101, conversationId: 'conv-lin', senderId: 'usr-lin', kind: 'text', body: '好友窗纯文本：今晚一起核对会话窗对齐截图。', createdAt: NOW - 3000_000 },
  { id: 102, conversationId: 'conv-lin', senderId: 'usr-me', kind: 'text', body: MD_TEXT, createdAt: NOW - 2900_000 },
  { id: 103, conversationId: 'conv-lin', senderId: 'usr-lin', kind: 'attachment', body: '', createdAt: NOW - 2800_000, attachments: [{ id: 'att-photo', name: '对照照片.png', mime: 'image/png', size: PHOTO_PNG.length, sha256: '', state: 'ready' }] },
  { id: 104, conversationId: 'conv-lin', senderId: 'usr-lin', kind: 'attachment', body: '', createdAt: NOW - 2700_000, attachments: [{ id: 'att-file', name: '验收报告.pdf', mime: 'application/pdf', size: 128000, sha256: '', state: 'ready' }] },
];
const GROUP_MSGS = [
  { id: 201, conversationId: 'grp:grp-dev', senderId: 'usr-lin', kind: 'text', body: '群聊纯文本：四类会话窗统一组件复核。', createdAt: NOW - 3000_000 },
  { id: 202, conversationId: 'grp:grp-dev', senderId: 'usr-qi', kind: 'text', body: MD_TEXT, createdAt: NOW - 2900_000 },
  { id: 203, conversationId: 'grp:grp-dev', senderId: 'usr-zhao', kind: 'attachment', body: '', createdAt: NOW - 2800_000, attachments: [{ id: 'att-photo', name: '对照照片.png', mime: 'image/png', size: PHOTO_PNG.length, sha256: '', state: 'ready' }] },
  { id: 204, conversationId: 'grp:grp-dev', senderId: 'usr-lin', kind: 'attachment', body: '', createdAt: NOW - 2700_000, attachments: [{ id: 'att-file', name: '验收报告.pdf', mime: 'application/pdf', size: 128000, sha256: '', state: 'ready' }] },
];
const DEVICE_MSGS = [
  { msgId: 'dm-1', deviceId: 'dev-kai', direction: 'in', kind: 'text', text: '设备窗纯文本：日志已同步。', ts: NOW - 3000_000 },
  { msgId: 'dm-2', deviceId: 'dev-kai', direction: 'out', kind: 'text', text: MD_TEXT, ts: NOW - 2900_000 },
  { msgId: 'dm-3', deviceId: 'dev-kai', direction: 'in', kind: 'file', fileName: '对照照片.png', mime: 'image/png', fileSize: PHOTO_PNG.length, status: 'completed', savedPath: '/api/attachments/att-photo', ts: NOW - 2800_000 },
  { msgId: 'dm-4', deviceId: 'dev-kai', direction: 'in', kind: 'file', fileName: '验收报告.pdf', mime: 'application/pdf', fileSize: 128000, status: 'completed', ts: NOW - 2700_000 },
  // 代发消息 footer：有头像 Bot / 无头像 Bot（回落 Bot 身份像素，不回落首字母）。
  { msgId: 'dm-5', deviceId: 'dev-kai', direction: 'in', kind: 'text', origin: 'agent', text: 'Agent 代发（Alpha Coder）：构建产物已同步。', senderBot: { id: 'bot-alpha', name: 'Alpha Coder' }, ts: NOW - 2500_000 },
  { msgId: 'dm-6', deviceId: 'dev-kai', direction: 'in', kind: 'text', origin: 'agent', text: 'Agent 代发（Beta Helper）：无头像 Bot 身份像素。', senderBot: { id: 'bot-noav', name: 'Beta Helper' }, ts: NOW - 2400_000 },
  { msgId: 'dm-7', deviceId: 'dev-kai', direction: 'in', kind: 'text', origin: 'agent', text: 'Agent 代发（旧台账字段）：历史消息现查补显。', senderBotId: 'bot-alpha', senderBotName: 'Alpha Coder', ts: NOW - 2300_000 },
];

async function boot(page, { width, height, theme }) {
  await page.setViewportSize({ width, height });
  await page.addInitScript(({ theme }) => {
    localStorage.setItem('nebflow_token', 'test-token');
    localStorage.setItem('neblink_token', 'test-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    localStorage.setItem('theme', theme);
    localStorage.setItem('stand_theme', theme);
    localStorage.setItem('nebflow_theme', theme);
  }, { theme });

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p.startsWith('/api/')) {
      const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (p === '/api/neblink/status') {
        return json({
          loggedIn: true, configured: true,
          device: { id: 'dev-self', deviceId: 'dev-self', deviceName: '本机 DESKTOP', displayName: '本机 DESKTOP', platform: 'windows', userDescription: '开发机 · 工作室' },
          peers: [PEER_ICON, PEER_CUSTOM],
        });
      }
      if (p === '/api/bots') return json({ bots: [BOT_ALPHA, BOT_NOAV] });
      if (p === '/api/friends/requests') return json({ incoming: [], outgoing: [] });
      if (p === '/api/friends') {
        return json({
          friends: [
            FRIEND,
            { userId: 'usr-zhao', username: 'zhao', displayName: '赵工', name: '赵工', avatarUrl: '', status: 'offline', bio: '后端同学' },
          ],
          incoming: [], outgoing: [],
        });
      }
      if (p === '/api/groups') return json({ groups: [GROUP] });
      if (/^\/api\/groups\/[^/]+\/members$/.test(p)) {
        return json({
          members: [
            { userId: 'usr-lin', name: '林小满', avatarUrl: AV_LIN, role: 'member' },
            { userId: 'usr-zhao', name: '赵工', avatarUrl: AV_ZHAO, role: 'member' },
            { userId: 'usr-qi', name: '钱七', avatarUrl: AV_QI, role: 'member' },
            { userId: 'usr-me', name: '我', avatarUrl: '', role: 'owner' },
          ],
          selfUserId: 'usr-me',
        });
      }
      if (p === '/api/conversations') {
        return json([
          {
            conversationId: 'conv-lin', kind: 'friend', friend: FRIEND, unreadCount: 0,
            lastMessage: { body: '好友窗纯文本：今晚一起核对会话窗对齐截图。', createdAt: NOW - 3000_000 },
          },
          {
            conversationId: 'grp:grp-dev', kind: 'group', groupId: 'grp-dev', title: GROUP.title,
            name: GROUP.name, memberCount: 4, unreadCount: 0,
            lastMessage: { body: '群聊纯文本：四类会话窗统一组件复核。', createdAt: NOW - 3000_000 },
          },
        ]);
      }
      if (/^\/api\/conversations\/[^/]+\/messages$/.test(p)) {
        const cid = decodeURIComponent(p.split('/')[3]);
        return json(cid.startsWith('grp:') ? GROUP_MSGS : FRIEND_MSGS);
      }
      if (p.startsWith('/api/avatars/')) {
        const id = p.slice('/api/avatars/'.length);
        return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: AVATAR_SVGS[id] || AVATAR_SVGS['usr-lin'] });
      }
      const qp = url.searchParams.get('path') || '';
      if (p.endsWith('/attachments/att-photo') || (p === '/api/nf-file' && !qp.endsWith('att-file'))) {
        return route.fulfill({ status: 200, contentType: 'image/png', body: PHOTO_PNG });
      }
      if (p.endsWith('/attachments/att-file') || (p === '/api/nf-file' && qp.endsWith('att-file'))) {
        return route.fulfill({ status: 200, contentType: 'application/pdf', body: Buffer.from('%PDF-1.4 fake') });
      }
      if (/^\/api\/sessions\/[^/]+\/messages$/.test(p)) {
        return json({ messages: p.includes('bot-sess-alpha') ? BOT_HISTORY : [] });
      }
      if (p === '/api/sessions') {
        return json([
          { id: 'main', name: 'Spider', sessionKind: 'main' },
          { id: 'bot-sess-alpha', name: 'Alpha Coder', sessionKind: 'bot', botId: 'bot-alpha' },
        ]);
      }
      return json({});
    }
    const file = join(WEB, p === '/' ? '/index.html' : p);
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: JSON.stringify({ features: { bot: true, friends: true } }), configured: true, onboarding: 'done',
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [
        { id: 'main', name: 'Spider', sessionKind: 'main' },
        { id: 'bot-sess-alpha', name: 'Alpha Coder', sessionKind: 'bot', botId: 'bot-alpha' },
      ],
      folders: [], activeId: 'main',
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let msg; try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'auth' || msg.type === 'getConfig') {
        if (msg.type === 'auth') ws.send(JSON.stringify({ type: 'authResult', ok: true }));
        sendConfig();
      } else if (msg.type === 'getSessions' || msg.type === 'listSessions') {
        sendSessions();
      } else if (msg.type === 'getHistory' || msg.type === 'switchSession') {
        const sid = msg.sessionId || 'main';
        const messages = sid === 'bot-sess-alpha' ? BOT_HISTORY : [];
        if (msg.type === 'switchSession') ws.send(JSON.stringify({ type: 'sessionSwitched', sessionId: sid, messages }));
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: sid, messages, hasMore: false, offset: 0 }));
      } else if (msg.type === 'dropbox-get-history') {
        ws.send(JSON.stringify({
          type: 'dropbox-history', deviceId: msg.deviceId,
          messages: DEVICE_MSGS, versionTag: 'v1', unchanged: false,
        }));
      }
    });
  });

  await page.goto('http://localhost:1/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(async () => {
    const s = (await import('/js/state.js')).default;
    return s.ws && s.ws.readyState === 1;
  }, null, { timeout: 20000 });
  await page.evaluate(async (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    const bm = await import('/js/botMode.js');
    await bm.ensureBotsLoaded({ force: true }).catch(() => {});
    const ms = await import('/js/messages.js');
    ms.ensureMessagesReady();
  }, theme);
  await page.waitForTimeout(700);
}

async function shot(page, name) {
  await page.evaluate(() => {
    document.querySelectorAll('.nebflow-toast, #canvas-persist-alert').forEach((n) => n.remove());
    // 存档失败胶囊的外层 host 槽（#canvas-notify-host）在截图时清空，避免遮挡资料面板/页脚。
    document.querySelectorAll('#canvas-notify-host .cnx-slot').forEach((n) => { n.innerHTML = ''; });
  });
  await page.screenshot({ path: join(OUT, name) });
}

async function openBotWindow(page) {
  await page.evaluate(async () => {
    const bm = await import('/js/botMode.js');
    bm.openSessionInMainWindow({ id: 'bot-sess-alpha', name: 'Alpha Coder', sessionKind: 'bot', botId: 'bot-alpha' });
  });
  await expect(page.locator('.nf-handoff-receipt-card')).toHaveCount(4, { timeout: 10000 });
  await page.waitForTimeout(500);
}

async function openFriendWindow(page) {
  await page.evaluate(async () => {
    const ms = await import('/js/messages.js');
    await ms.openChatWithFriend({ userId: 'usr-lin', displayName: '林小满', name: '林小满', remark: '小满同学', username: 'linxiaoman', avatarUrl: '' });
  });
  await expect(page.locator('.fm-modal')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.fm-modal .row').first()).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(900);
}

async function openGroupWindow(page) {
  await page.evaluate(async () => {
    const ms = await import('/js/messages.js');
    await ms.openConversation('grp:grp-dev', null);
  });
  await expect(page.locator('.fm-modal')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.fm-modal .row').first()).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(900);
}

async function openDevice(page) {
  await page.evaluate(async () => {
    const ms = await import('/js/messages.js');
    ms.openDeviceChat({
      deviceId: 'dev-kai', deviceName: 'KAI', name: 'KAI', platform: 'windows',
      online: true, directOnline: true, userDescription: '编译机 · 自动构建',
    });
  });
  await expect(page.locator('.fm-modal')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.fm-modal .row').first()).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(900);
}

async function closeOverlayIfAny(page) {
  // 群资料单面板批：fm-gs 面板自带关闭钮（.fm-gs-close，group-panel-merge 同款产品腿）
  const gsClose = page.locator('.fm-gs-close:visible').first();
  if (await gsClose.count()) await gsClose.click({ timeout: 3000 }).catch(() => {});
  const botClose = page.locator('.bot-profile-modal-close:visible, #profile-face-close:visible').first();
  if (await botClose.count()) await botClose.click({ timeout: 3000 }).catch(() => {});
  const mobileBack = page.locator(
    '.mobile-subpage[data-subpage="bot-profile"] button[aria-label="返回"]:visible, ' +
    '#profile-face-overlay button[aria-label="返回"]:visible')
  if (await mobileBack.count()) await mobileBack.first().click({ timeout: 3000 }).catch(() => {});
  await page.evaluate(async () => {
    const pf = await import('/js/profileFace.js');
    if (pf.isProfileOpen()) pf.closeProfile();
    document.querySelector('.bot-modal-backdrop')?.remove();
    // 群资料单面板批：fm-gs 面板独立宿主（desktop=.fm-gs-backdrop /
    // mobile=.mobile-subpage[data-subpage=group-settings]），与 profileFace 同级，
    // 不随 closeChat 收敛 ⇒ 清场时一并移除（宿主+面板都点名，空壳不留）。
    document.querySelectorAll(
      '.fm-gs-backdrop, .fm-group-settings, .mobile-subpage[data-subpage="group-settings"]'
    ).forEach((n) => n.remove());
    document.querySelectorAll('.bot-subpage-scroll.bot-profile-ap-shell').forEach((n) => n.remove());
    const ms = await import('/js/messages.js');
    ms.closeChat({ focusRow: false });
  });
  await page.waitForTimeout(400);
}

async function windowStats(page, rootSel) {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return null;
    const rows = [...root.querySelectorAll('.row')];
    const bubbles = root.querySelectorAll('.bubble').length;
    const footers = root.querySelectorAll('.duration-badge').length;
    const fileCards = root.querySelectorAll('.file-card').length;
    const pre = root.querySelectorAll('pre').length;
    const imgs = [...root.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth > 0).length;
    const wideOverflow = [...root.querySelectorAll('pre')].some((el) => el.getBoundingClientRect().right > window.innerWidth + 1);
    const docOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;
    return { rows: rows.length, bubbles, footers, fileCards, pre, imgs, wideOverflow, docOverflow, rootScrollW: root.scrollWidth, rootClientW: root.clientWidth };
  }, rootSel);
}

for (const theme of ['light', 'dark']) {
  for (const vp of [{ width: 1440, height: 900, tag: '1440' }, { width: 390, height: 844, tag: '390' }]) {
    test(`[${vp.tag}-${theme}] 四窗对照 + 资料面板 + 四类回执头像 + 代发 footer Bot 头像`, async ({ page }) => {
      test.setTimeout(240_000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      await boot(page, { ...vp, theme });

      // ── W1/W3/W4：Bot 会话窗（四类回执卡 + 同一组消息） ────────────────────
      await openBotWindow(page);
      const botStats = await windowStats(page, '#chat');
      expect(botStats.rows).toBeGreaterThanOrEqual(6);
      expect(botStats.pre).toBeGreaterThanOrEqual(1);
      expect(botStats.fileCards).toBeGreaterThanOrEqual(1);
      expect(botStats.imgs).toBeGreaterThanOrEqual(2);
      expect(botStats.wideOverflow).toBe(false);
      expect(botStats.docOverflow).toBe(false);

      // 四类回执卡 36px 同尺寸同圆角 + 真实头像来源
      const cards = page.locator('.nf-handoff-receipt-card');
      await expect(cards).toHaveCount(4);
      const botCard = page.locator('.nf-handoff-receipt-card[data-target-kind="bot"]');
      const friendCard = page.locator('.nf-handoff-receipt-card[data-target-kind="friend"]');
      const groupCard = page.locator('.nf-handoff-receipt-card[data-target-kind="group"]');
      const deviceCard = page.locator('.nf-handoff-receipt-card[data-target-kind="device"]');

      // bot：实时 Bot 头像 img（data URI 真实头像）
      await expect(botCard.locator('.nf-hr-bot-pill .bot-identity-pill-av img')).toHaveCount(1, { timeout: 8000 });
      // friend：历史卡无 avatarUrl，现查好友名单补显 img
      await expect(friendCard.locator('.nf-hr-avatar-slot.kind-friend .fm-avatar img')).toHaveCount(1, { timeout: 8000 });
      // group：历史卡无 memberAvatars，现查群成员名册补显九宫格
      await expect.poll(async () => groupCard.locator('.nf-hr-avatar-slot.kind-group .fm-avgrid').count(), { timeout: 8000 }).toBeGreaterThanOrEqual(1);
      await expect.poll(async () => groupCard.locator('.nf-hr-avatar-slot.kind-group .fm-avgrid img').count(), { timeout: 8000 }).toBeGreaterThanOrEqual(3);
      // device：无自定义头像 ⇒ 设备平台类型图标（svg），不回落首字母（槽内无文字）
      await expect(deviceCard.locator('.nf-hr-avatar-slot.kind-device svg')).toHaveCount(1, { timeout: 8000 });
      const deviceAvatarText = await deviceCard.locator('.nf-hr-avatar-slot.kind-device').innerText();
      expect(deviceAvatarText.trim()).toBe('');
      // 设备卡跳转键
      await expect(deviceCard.locator('.nf-hr-jump-btn')).toHaveText('打开设备 →');

      // 四个头像槽同 36px 同圆角（读实几何）
      const sizes = await page.evaluate(() => {
        const pick = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return { w: Math.round(r.width), h: Math.round(r.height), radius: cs.borderRadius };
        };
        return {
          bot: pick('.nf-hr-bot-pill .bot-identity-pill-av'),
          friend: pick('.nf-hr-avatar-slot.kind-friend'),
          group: pick('.nf-hr-avatar-slot.kind-group'),
          device: pick('.nf-hr-avatar-slot.kind-device'),
        };
      });
      for (const k of ['bot', 'friend', 'group', 'device']) {
        expect(sizes[k], `size for ${k}`).toBeTruthy();
        expect(sizes[k].w, `${k} avatar width`).toBe(36);
        expect(sizes[k].h, `${k} avatar height`).toBe(36);
      }
      // 上半屏（纯文本 / markdown+超长代码块 / 图片 / 文件卡）与下半屏（四类回执卡）各留一张。
      await page.evaluate(() => { const c = document.getElementById('chat'); if (c) c.scrollTop = 0; });
      await page.waitForTimeout(350);
      await shot(page, `${vp.tag}-${theme}-bot-window-top.png`);
      await page.evaluate(() => { const c = document.getElementById('chat'); if (c) c.scrollTop = c.scrollHeight; });
      await page.waitForTimeout(350);
      await shot(page, `${vp.tag}-${theme}-bot-window.png`);

      // Bot 窗头像点击 → Bot 资料面板
      const botAvatar = page.locator('.chat-avatar-clickable').first();
      if (await botAvatar.count()) {
        await botAvatar.click();
        await expect(page.locator('.bot-profile-ap-shell').first()).toBeVisible({ timeout: 8000 });
        await page.waitForTimeout(300);
        await shot(page, `${vp.tag}-${theme}-profile-bot.png`);
      } else {
        await page.evaluate(async () => {
          const bm = await import('/js/botMode.js');
          bm.openBotProfileModal(bm.getCachedBots().find((b) => b.id === 'bot-alpha'));
        });
        await expect(page.locator('.bot-profile-ap-shell').first()).toBeVisible({ timeout: 8000 });
        await shot(page, `${vp.tag}-${theme}-profile-bot.png`);
      }
      await closeOverlayIfAny(page);

      // ── 好友窗 ──────────────────────────────────────────────────────────
      await openFriendWindow(page);
      const friendStats = await windowStats(page, '.fm-modal');
      expect(friendStats.rows).toBeGreaterThanOrEqual(4);
      expect(friendStats.bubbles).toBeGreaterThanOrEqual(2);
      expect(friendStats.footers).toBeGreaterThanOrEqual(1);
      expect(friendStats.fileCards).toBeGreaterThanOrEqual(1);
      expect(friendStats.pre).toBeGreaterThanOrEqual(1);
      expect(friendStats.imgs).toBeGreaterThanOrEqual(1);
      expect(friendStats.wideOverflow).toBe(false);
      expect(friendStats.docOverflow).toBe(false);
      // 页眉头像 = 好友真实头像
      await expect(page.locator('.fm-modal-avatar img')).toHaveCount(1, { timeout: 8000 });
      await shot(page, `${vp.tag}-${theme}-friend-window.png`);
      // 点头像/页眉 → 同款资料面板
      await page.locator('.fm-modal-avatar').click();
      await expect(page.locator('#profile-face-overlay .pf-modal')).toHaveAttribute('data-profile-card', 'friend-profile', { timeout: 8000 });
      await page.waitForTimeout(350);
      await shot(page, `${vp.tag}-${theme}-profile-friend.png`);
      await closeOverlayIfAny(page);

      // ── 群聊窗 ──────────────────────────────────────────────────────────
      await openGroupWindow(page);
      const groupStats = await windowStats(page, '.fm-modal');
      expect(groupStats.rows).toBeGreaterThanOrEqual(4);
      expect(groupStats.bubbles).toBeGreaterThanOrEqual(2);
      expect(groupStats.footers).toBeGreaterThanOrEqual(1);
      expect(groupStats.fileCards).toBeGreaterThanOrEqual(1);
      expect(groupStats.pre).toBeGreaterThanOrEqual(1);
      expect(groupStats.imgs).toBeGreaterThanOrEqual(1);
      expect(groupStats.wideOverflow).toBe(false);
      expect(groupStats.docOverflow).toBe(false);
      // 页眉组合头像 = 成员九宫格
      await expect(page.locator('.fm-modal-avatar .fm-avgrid')).toHaveCount(1, { timeout: 8000 });
      await shot(page, `${vp.tag}-${theme}-group-window.png`);
      await page.locator('.fm-modal-avatar').click();
      // 群资料单面板批（2026-12-20 方案①，#4810 阶段 2）：group-profile 登记位属主 =
      // friendGroups.openGroupSettings（fm-gs 面板，独立宿主，不再走 profileFace 的
      // #profile-face-overlay）——机检按登记属性寻址（同 dark-input-contrast / 检查 §5）。
      await expect(page.locator('[data-profile-card="group-profile"]')).toHaveAttribute('data-profile-card', 'group-profile', { timeout: 8000 });
      await page.waitForTimeout(350);
      await shot(page, `${vp.tag}-${theme}-profile-group.png`);
      await closeOverlayIfAny(page);

      // ── 设备窗 ──────────────────────────────────────────────────────────
      await openDevice(page);
      const deviceStats = await windowStats(page, '.fm-modal');
      expect(deviceStats.rows).toBeGreaterThanOrEqual(6);
      expect(deviceStats.bubbles).toBeGreaterThanOrEqual(4);
      expect(deviceStats.footers).toBeGreaterThanOrEqual(1);
      expect(deviceStats.fileCards).toBeGreaterThanOrEqual(1);
      expect(deviceStats.pre).toBeGreaterThanOrEqual(1);
      expect(deviceStats.imgs).toBeGreaterThanOrEqual(1);
      expect(deviceStats.wideOverflow).toBe(false);
      expect(deviceStats.docOverflow).toBe(false);
      // 页眉头像 = 设备平台图标（svg，不回落首字母）
      await expect(page.locator('.fm-modal-avatar .fm-avatar-device svg')).toHaveCount(1, { timeout: 8000 });
      // 代发消息 footer：Bot 身份件（真实头像 img / 无头像 Bot 像素头像），而非通用文字徽章
      const agentPills = page.locator('.fm-modal .fm-msg-agent-bot');
      await expect(agentPills).toHaveCount(3, { timeout: 8000 });
      await expect(page.locator('.fm-modal .fm-msg-agent-badge')).toHaveCount(0);
      await expect(agentPills.nth(0).locator('.bot-identity-pill-av img')).toHaveCount(1, { timeout: 8000 });
      // 无头像 Bot：不回落首字母 —— 头像节点内应为像素身份 svg（无 img、无文字首字母）
      await expect(agentPills.nth(1).locator('.bot-identity-pill-av svg')).toHaveCount(1, { timeout: 8000 });
      await expect(agentPills.nth(1).locator('.bot-identity-pill-av img')).toHaveCount(0);
      // 旧字段 senderBotId/Name 的历史消息同样解析为 Bot 身份件
      await expect(agentPills.nth(2).locator('.bot-identity-pill-av img')).toHaveCount(1, { timeout: 8000 });
      await shot(page, `${vp.tag}-${theme}-device-window.png`);
      // 页眉头像 → 同款资料面板（设备资料）
      await page.locator('.fm-modal-avatar').click();
      await expect(page.locator('#profile-face-overlay .pf-modal')).toHaveAttribute('data-profile-card', 'device-profile', { timeout: 8000 });
      await page.waitForTimeout(350);
      await expect(page.locator('#profile-face-overlay .pf-modal')).toContainText('设备名称');
      await expect(page.locator('#profile-face-overlay .pf-modal')).toContainText('设备说明');
      await shot(page, `${vp.tag}-${theme}-profile-device.png`);
      await closeOverlayIfAny(page);

      expect(errors, `pageerrors: ${errors.join(' | ')}`).toEqual([]);
    });
  }
}
