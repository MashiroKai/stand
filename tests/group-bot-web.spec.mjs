// group-bot-web.spec.mjs — 群聊 Bot 批 3 前端（任务 #4779；设计 §9 / GBP-SCN-*）验收。
//
// 被测面（七条，tasks.md 43-51）：
//   ① senderBot 行：群窗入站 Bot 行作者槽 = Bot 头像 + Bot 名 + 徽标 + 「某人的 Bot」
//      （fm-msg-sender-bot / fm-msg-bot-name / fm-msg-bot-tag / fm-msg-bot-owner）；
//      出群（自己 Bot）行无作者槽、footer 身份牌不变（P7 既有契约）。GBP-SCN-013。
//   ② 方向按 owner 判（senderBot.owner.userId = 第二证据腿）：owner=viewer ⇒ out、
//      他人 ⇒ in。
//   ③ frameMessage / REST 同形透传：ws 帧与 REST 行都带 senderBot/mentions，同一结构。
//   ④ 列表行 @Bot ×N 角标已按作者令 2026-12-14 14:08 移除（P4a 翻转为断言不渲染；
//      wire 键 botMentionCount 仍随 normalizeGroupRow 照收）+
//      latestBotEvent 事件行（groupSummaryEmpty 的 Bot 事件腿）。GBP-SCN-001。
//   ⑤ 群内问题卡：同 requestId 聚合（逐题独立、答者头像+名字、已答只读态）；
//      ask_answer 行折叠不上独立气泡。GBP-SCN-020。
//   ⑥ 作答提交：POST body kind='ask_answer' + {requestId,questionId,answer}；
//      成功就地翻面（答者=本机档案）；409 already_answered ⇒ toast + 卡回滚未答态。
//   ⑦ composer 群发 @：正文保留 @显示名，请求体加 mentions=[{ownerUserId,botId}]
//      （命中空 ⇒ 请求体无该键 = 逐字节同形）。GBP-SCN-008。
//   ⑧ 未知 kind 降级为文本（dataset.unknownKind QA 面，行不丢）。GBP-SCN-022。
//   ⑨ 成员面板 Bot 区（档案/创建者/托管设备在线/待批/移出 + 批准流）；名册 404
//      ⇒ 整区静默缺席（GBP-SCN-025），零报错。
//   ⑩ 批 3 验收修（P5f）：名册晚于首帧到达 ⇒ 已渲染问题卡答者 chip 缺名态自愈
//      （applyGroupRoster 因果链就地重组，不等答者行、零新增请求）。
//
// 🔴 驱动面：真 web 树（真 index.html / 真模块图 / 真 CSS）+ route 桩（REST/WS 零后端）
//   —— 范式参照 tests/fm-chat-bridge.spec.mjs。零宿主实例依赖（不碰 :6138 / :8080）。
//   夹具内容全部为真实语料（真实 Bot 名「小红薯」/真实群会话/真实样式），无占位文本。
//
// Run: node tests/group-bot-web.spec.mjs   （退出码 0 = 全绿）

import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ── 夹具（真实语料；群 = 产品设计评审组，成员 Kai / Mashiro / 林一舟，Bot 小红薯）──
const T0 = Date.now();
const iso = (ms) => new Date(ms).toISOString();

/** 真实感头像（SVG data URI：实色底 + 首字母；禁灰假头像）。 */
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

const BOT_HONGSHU = { id: 'bot-1', name: '小红薯', owner: { userId: 'u-kai', name: 'Kai' } };
const BOT_JISHU = { id: 'bot-me', name: '速记助手', owner: { userId: SELF_ID, name: '我' } };

const ASK1 = {
  requestId: 'ask-1',
  questions: [
    { id: 'q1', question: '发布窗口定在哪天？', options: ['周四晚 8 点', '周五晚 8 点', '周六下午 2 点'] },
    { id: 'q2', question: '宣传文案用哪一版？', options: ['A 版：主打一键部署', 'B 版：主打团队协作'] },
    { id: 'q3', question: '还有其他想同步的事项吗？（自由填写）', options: [] },
  ],
};
const ASK2 = {
  requestId: 'ask-2',
  questions: [{ id: 'q1', question: '下次评审轮值主持人选？', options: ['Kai', 'Mashiro', '林一舟'] }],
};
const ASK3 = {
  requestId: 'ask-3',
  questions: [
    { id: 'q1', question: '周五几点开始布置会场？', options: ['下午 2 点', '下午 4 点', '晚上 7 点'] },
    { id: 'q2', question: '是否需要安排直播？', options: ['需要，全程直播', '不需要'] },
  ],
};
const ASK4 = {
  requestId: 'ask-4',
  questions: [
    { id: 'q1', question: '纪要模板沿用哪一版？', options: ['精简版', '完整版'] },
    { id: 'q2', question: '补充说明（自由填写）', options: [] },
  ],
};

const GROUP_MSGS = [
  { id: 101, senderId: 'u-kai', kind: 'text', body: '设计稿已经放到共享盘了，大家抽空看下第三版的交互标注。', createdAt: iso(T0 - 5400e3), attachments: [] },
  { id: 102, senderId: 'u-mashiro', kind: 'text', body: '收到，今晚我过一遍，有问题直接在群里说。', createdAt: iso(T0 - 4800e3), attachments: [] },
  { id: 103, senderId: 'u-kai', kind: 'text', body: '大家好，我是本群的答疑助手，发布节奏相关的问题可以直接 @我。', createdAt: iso(T0 - 4200e3), attachments: [], senderBot: BOT_HONGSHU },
  { id: 104, senderId: SELF_ID, kind: 'text', body: '那我们把发布会节奏对一下，先定窗口再分工。', createdAt: iso(T0 - 3600e3), attachments: [] },
  { id: 105, senderId: SELF_ID, kind: 'text', body: '本周待办已整理好，共 6 项，明细见纪要文档。', createdAt: iso(T0 - 3000e3), attachments: [], senderBot: BOT_JISHU },
  { id: 106, senderId: 'u-kai', kind: 'ask', body: JSON.stringify(ASK1), createdAt: iso(T0 - 2400e3), attachments: [], senderBot: BOT_HONGSHU },
  { id: 107, senderId: 'u-mashiro', kind: 'ask_answer', body: JSON.stringify({ requestId: 'ask-1', questionId: 'q1', answer: '周五晚 8 点' }), createdAt: iso(T0 - 1800e3), attachments: [] },
  { id: 108, senderId: 'u-lin', kind: 'ask_answer', body: JSON.stringify({ requestId: 'ask-1', questionId: 'q2', answer: 'B 版：主打团队协作' }), createdAt: iso(T0 - 1700e3), attachments: [] },
  { id: 109, senderId: 'u-kai', kind: 'text', body: '收到，那我把日程锁在周五晚，纪要我今晚发出来。', createdAt: iso(T0 - 900e3), attachments: [] },
  { id: 110, senderId: 'u-kai', kind: 'poll_v2', body: '投票组件灰度中，先用新格式发一版：本周满意度调查。', createdAt: iso(T0 - 600e3), attachments: [] },
  { id: 111, senderId: 'u-kai', kind: 'ask', body: JSON.stringify(ASK2), createdAt: iso(T0 - 300e3), attachments: [], senderBot: BOT_HONGSHU },
];

const GROUPS = [
  {
    groupId: 'g-1', title: '产品设计评审组', role: 'owner', memberCount: 4, unreadCount: 2,
    memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }, { userId: 'u-mashiro', avatar: AV_MASHIRO }, { userId: 'u-lin', avatar: AV_LIN }, { userId: SELF_ID, avatar: AV_ME }],
    lastMessage: GROUP_MSGS[8], selfUserId: SELF_ID,
    botMentionCount: 3,
    latestBotEvent: { eventId: 7, kind: 'bot_activated', at: T0 - 3600e3, actor: { userId: 'u-kai', name: 'Kai', display_name: 'Kai', avatar: AV_KAI }, bot: { ownerUserId: 'u-kai', botId: 'bot-1', displayName: '小红薯' } },
  },
  {
    groupId: 'g-2', title: '周末爬山群', role: 'member', memberCount: 2, unreadCount: 0,
    memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }], lastMessage: null, selfUserId: SELF_ID,
  },
  {
    groupId: 'g-3', title: '产品发布群（新）', role: 'member', memberCount: 2, unreadCount: 0,
    memberAvatars: [{ userId: 'u-kai', avatar: AV_KAI }], lastMessage: null, selfUserId: SELF_ID,
    latestBotEvent: { eventId: 9, kind: 'bot_activated', at: T0 - 7200e3, actor: { userId: 'u-kai', name: 'Kai', display_name: 'Kai', avatar: AV_KAI }, bot: { ownerUserId: 'u-kai', botId: 'bot-1', displayName: '小红薯' } },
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
  'g-3': { selfUserId: SELF_ID, members: MEMBERS_G3() },
};
function MEMBERS_G3() {
  return [
    { userId: SELF_ID, username: 'me', display_name: '我', avatar: AV_ME, role: 'member' },
    { userId: 'u-kai', username: 'kai', display_name: 'Kai', avatar: AV_KAI, role: 'owner' },
  ];
}

/** 群 Bot 名册（Node 侧可变态：批准/移出走同一路由真源）。 */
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
  'g-3': { selfUserId: SELF_ID, bots: [], pendingBots: [] },
};

const MESSAGES = { 'g-1': GROUP_MSGS, 'g-2': [], 'g-3': [] };

/** 我名下 Bot（GET /api/bots；添加 Bot 候选：默认 Bot 必填显示名 + 自定义 Bot）。 */
const OWN_BOTS = [
  { id: 'bot-own-1', name: '速记助手', isDefault: false, intro: '会议纪要与待办整理', avatar: null },
  { id: 'bot-default', name: 'Nebula', isDefault: true, intro: '默认智能体', avatar: null },
];

/** Node 侧捕获的群发请求（POST /api/groups/g-1/messages）。 */
const SENT = [];
/** Node 侧捕获的客户端 WS 上行帧（批4 项2：groupAskEarlySend 等）。 */
const WS_SENT = [];
const ROUTE_HITS = { botsG2: 0, applyBots: 0, approveBots: 0 };
const APPLY_REQ = [];
const APPROVE_REQ = [];
let applyFail404 = false;
let approveFailCode = '';
/** P5f 名册晚到门闩：置 Promise 则 /members 请求挂起（名册未落定态），置 null 放行。 */
let membersHold = null;
let srvSeq = 200;

// ── 落点源（WebKit 不安全端口拒连的同款技法；全部请求仍走 page.route）──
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

    // 我名下 Bot（添加 Bot 候选）
    if (p === '/api/bots' && method === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: OWN_BOTS }) });
    }

    // 群 Bot 名册路由（先于通配；g-2 = 旧服务端 404 面；POST = 成员申请入群）
    let m = p.match(/^\/api\/groups\/([^/]+)\/bots$/);
    if (m) {
      const gid = decodeURIComponent(m[1]);
      if (gid === 'g-2') { ROUTE_HITS.botsG2++; return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not_found"}' }); }
      const roster = ROSTER[gid];
      if (method === 'POST') {
        ROUTE_HITS.applyBots++;
        let body = {};
        try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* 容忍 */ }
        if (applyFail404) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not_found"}' });
        APPLY_REQ.push({ gid, body });
        if (!roster) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"group_not_found"}' });
        if (!body.displayName) return route.fulfill({ status: 422, contentType: 'application/json', body: '{"error":"invalid_display_name"}' });
        const row = {
          ownerUserId: SELF_ID, botId: String(body.botId || ''), displayName: String(body.displayName),
          state: 'pending', intro: body.intro || '', avatar: body.avatar || null,
          hostDeviceId: null, hostDeviceOnline: false, createdAtMs: T0,
        };
        roster.pendingBots = Array.isArray(roster.pendingBots) ? roster.pendingBots : [];
        roster.pendingBots.push(row);
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ok: true, bot: row, selfUserId: SELF_ID }) });
      }
      if (!roster) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [], selfUserId: SELF_ID }) });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(roster) });
    }
    m = p.match(/^\/api\/groups\/([^/]+)\/bots\/([^/]+)\/([^/]+)\/approve$/);
    if (m && method === 'POST') {
      const gid = decodeURIComponent(m[1]);
      const owner = decodeURIComponent(m[2]);
      const botId = decodeURIComponent(m[3]);
      ROUTE_HITS.approveBots++;
      APPROVE_REQ.push({ gid, owner, botId });
      if (approveFailCode) {
        return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: approveFailCode }) });
      }
      const roster = ROSTER[gid];
      const i = roster && Array.isArray(roster.pendingBots) ? roster.pendingBots.findIndex((b) => b.ownerUserId === owner && b.botId === botId) : -1;
      if (i < 0) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"bot_not_found"}' });
      const row = roster.pendingBots.splice(i, 1)[0];
      row.state = 'approved';
      roster.bots.push(row);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    m = p.match(/^\/api\/groups\/([^/]+)\/bots\/([^/]+)\/([^/]+)$/);
    if (m && method === 'DELETE') {
      const gid = decodeURIComponent(m[1]);
      const owner = decodeURIComponent(m[2]);
      const botId = decodeURIComponent(m[3]);
      const roster = ROSTER[gid];
      let done = false;
      for (const key of ['bots', 'pendingBots']) {
        const list = roster && Array.isArray(roster[key]) ? roster[key] : [];
        const i = list.findIndex((b) => b.ownerUserId === owner && b.botId === botId);
        if (i >= 0) { list.splice(i, 1); done = true; break; }
      }
      if (!done) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"bot_not_found"}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }

    // 群发（批3 契约同形：POST /api/groups/{id}/messages）
    m = p.match(/^\/api\/groups\/([^/]+)\/messages$/);
    if (m && method === 'POST') {
      const gid = decodeURIComponent(m[1]);
      let payload = {};
      try { payload = JSON.parse(route.request().postData() || '{}'); } catch { /* 容忍 */ }
      SENT.push({ path: p, payload });
      // 409 先答先得裁决：ask-2/q1 已被 林一舟 抢答（服务端权威语义演练）。
      if (payload.kind === 'ask_answer' && gid === 'g-1') {
        let reqBody = {};
        try { reqBody = JSON.parse(payload.body || '{}'); } catch { /* 容忍 */ }
        if (reqBody.requestId === 'ask-2' && reqBody.questionId === 'q1') {
          return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'already_answered', answeredBy: 'u-lin' }) });
        }
      }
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
      if (membersHold) await membersHold;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(env) });
    }
    m = p.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (m) {
      const cid = decodeURIComponent(m[1]);
      const after = Math.max(0, Math.floor(Number(url.searchParams.get('after')) || 0));
      ROUTE_HITS[`msgs_${cid}`] = (ROUTE_HITS[`msgs_${cid}`] || 0) + 1;
      ROUTE_HITS[`msgsAfter_${cid}_${after}`] = (ROUTE_HITS[`msgsAfter_${cid}_${after}`] || 0) + 1;
      const rows = (MESSAGES[cid] || []).filter((x) => Number.isFinite(Number(x.id)) && Number(x.id) > after);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    }
    // 附件字节（批2 #5768 卡脸）：应用内鉴权取字节路由的桩（真面 = /api/friends/attachments/{id}）。
    m = p.match(/^\/api\/friends\/attachments\/([^/]+)$/);
    if (m) {
      const aid = decodeURIComponent(m[1]);
      if (aid === 'att-card-1') {
        return route.fulfill({ status: 200, contentType: 'text/html', body:
          '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
          '<h1 style="color:#e07b39;font-family:sans-serif">发布会数据看板</h1>' +
          '<p style="font-family:sans-serif">沙箱 iframe 渲染的卡片正文（批2 #5768 夹具）。</p>' +
          '</body></html>' });
      }
      return route.fulfill({ status: 404, body: 'no attachment' });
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
    const sendConfig = () => send({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {} });
    // 批2 #5768：绑定 Bot 会话随 sessionList 下发（bridges = 群绑定面，
    // GroupBotReconciler 唯一写；群 → Bot 跳转判据 groupBoundBotSessionsOf 的数据源）。
    const sendSessions = () => send({ type: 'sessionList', sessions: [
      { id: 'sess-1', name: '主会话', agentName: 'Nebula' },
      { id: 'bot-sess-bot-1', name: '小红薯', sessionKind: 'bot', botId: 'bot-1',
        bridges: { 'neblink-group': { conversationId: 'g-1', title: '产品设计评审组' } } },
    ], folders: [], activeId: 'sess-1' });
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      WS_SENT.push(msg);
      if (msg.type === 'ping') { send({ type: 'pong' }); return; }
      if (msg.type === 'getConfig') sendConfig();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') sendSessions();
      else if (msg.type === 'getHistory') {
        send({ type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId, hasMore: false, offset: 0, total: 1,
          messages: [{ type: 'user', text: 'boot seed（群聊 Bot 批3 夹具）', timestamp: T0 - 300000 }] });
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

// ── 页侧读数 helper ─────────────────────────────────────────────────────────
const rowText = (page, sel) => page.evaluate((s) => {
  const n = document.querySelector(s);
  return n ? (n.textContent || '').trim() : null;
}, sel);

/** Node 侧等待群发请求捕获（POST 路由 → SENT.push 同步发生）。 */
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

const browser = await chromium.launch({ headless: process.env.HEADLESS !== '0' });
const { page, context } = await newPage(browser);

try {
  // ── P4 列表面：@Bot 角标 + Bot 事件行（GBP-SCN-001）───────────────────────
  await page.click('#messages-btn');
  await page.waitForSelector('#fm-conversations .fm-conv-row', { timeout: 10000 });
  await page.waitForSelector('.fm-conv-row[data-conversation-id="g-1"]', { timeout: 10000 });

  const botBadge = await page.evaluate(() => {
    const row = document.querySelector('.fm-conv-row[data-conversation-id="g-1"]');
    return { chip: row ? !!row.querySelector('.fm-row-badge--bot') : null, anyBotTag: /@Bot/i.test(row ? (row.textContent || '') : '') };
  });
  check('P4a 列表行不渲染 @Bot ×N 计数 chip（作者令 2026-12-14 14:08 移除；wire 键 botMentionCount 照收不渲染）',
    botBadge.chip === false && botBadge.anyBotTag === false, JSON.stringify(botBadge));

  const g3Summary = await rowText(page, '.fm-conv-row[data-conversation-id="g-3"] .fm-conv-summary');
  check('P4b g-3（无消息）摘要 = latestBotEvent 事件行（actor 有名 ⇒ 带 owner）',
    g3Summary === 'Kai 的 Bot「小红薯」加入了群聊，可读取本群消息', JSON.stringify(g3Summary));

  const g2Summary = await page.evaluate(async () => {
    const { t } = await import('/js/i18n.js');
    const row = document.querySelector('.fm-conv-row[data-conversation-id="g-2"] .fm-conv-summary');
    return { actual: row ? row.textContent.trim() : null, expect: t('messages.groupNoMessagesNamed', { name: '周末爬山群' }) };
  });
  check('P4c g-2（无消息/无事件）摘要落群名腿（Bot 事件腿缺席 = 正常态）',
    g2Summary.actual === g2Summary.expect, JSON.stringify(g2Summary));

  // ── P1/P2/P3/P5/P8 群窗面 ────────────────────────────────────────────────
  await page.click('.fm-conv-row[data-conversation-id="g-1"]');
  await page.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 10000 });
  await page.waitForSelector('.fm-msg[data-message-id="111"]', { timeout: 15000 });
  // 等发送者名回填（名册到达）——human 行的 .fm-msg-sender[data-sender-id] 落值。
  await page.waitForFunction(() => {
    const s = document.querySelector('.fm-msg[data-message-id="101"] .fm-msg-sender[data-sender-id]');
    return !!s && s.textContent.trim() === 'Kai';
  }, undefined, { timeout: 15000 });



  const r103 = await page.evaluate(() => {
    const row = document.querySelector('.fm-msg[data-message-id="103"]');
    if (!row) return null;
    const line = row.querySelector('.fm-msg-sender.fm-msg-sender-bot');
    return {
      dir: row.classList.contains('out') ? 'out' : (row.classList.contains('in') ? 'in' : '?'),
      hasAvatar: !!row.querySelector('.fm-msg-avatar') && row.querySelector('.fm-msg-avatar').childElementCount > 0,
      botName: line && line.querySelector('.fm-msg-bot-name') ? line.querySelector('.fm-msg-bot-name').textContent : null,
      botTag: line && line.querySelector('.fm-msg-bot-tag') ? line.querySelector('.fm-msg-bot-tag').textContent : null,
      botOwner: line && line.querySelector('.fm-msg-bot-owner') ? line.querySelector('.fm-msg-bot-owner').textContent : null,
      noSenderId: !(line && line.hasAttribute('data-sender-id')),
      body: row.dataset.body,
    };
  });
  check('P1a 入站 Bot 行作者槽：Bot 头像 + Bot 名「小红薯」+ 徽标「Bot」（作者裁定 2026-12-14 14:04）+ 「Kai 的 Bot」',
    !!r103 && r103.hasAvatar && r103.botName === '小红薯' && r103.botTag === 'Bot' && r103.botOwner === 'Kai 的 Bot',
    JSON.stringify(r103));
  check('P1b Bot 作者行不落 data-sender-id（名册回填腿不改写 Bot 身份行）',
    !!r103 && r103.noSenderId, JSON.stringify(r103));
  check('P2a 方向按 owner 判：owner=u-kai（他人）⇒ in',
    !!r103 && r103.dir === 'in', JSON.stringify(r103));

  const r105 = await page.evaluate(() => {
    const row = document.querySelector('.fm-msg[data-message-id="105"]');
    if (!row) return null;
    const pill = row.querySelector('[data-bot-identity-pill]');
    return {
      dir: row.classList.contains('out') ? 'out' : (row.classList.contains('in') ? 'in' : '?'),
      noAuthorSlot: !row.querySelector('.fm-msg-sender') && !row.querySelector('.fm-msg-avatar'),
      footerPill: !!pill,
      pillText: pill ? (pill.textContent || '').trim() : null,
    };
  });
  // 2026-12-20 作者令（IMG_2761，「回复应该是对方视角的白色气泡」）：senderBot 行
  // **恒为对方视角**（in/左白 + 作者槽在场），不再按 owner 判 out —— 本机 Bot 代发
  // 回群时服务端落库的 sender_id = 本人，旧判据把回复画成我方绿气泡。批2 #5768 顺手
  // 对齐这组**既有 spec 债**（pristine HEAD 实测同两断言红，非本批回归）。
  check('P1c 自己 Bot 行（2026-12-20 作者令：senderBot 行恒对方视角）：作者槽在场 + footer 身份牌',
    !!r105 && !r105.noAuthorSlot && r105.footerPill && (r105.pillText || '').includes('速记助手') && r105.dir === 'in', JSON.stringify(r105));
  check('P2b 方向（2026-12-20 作者令）：senderBot 行恒 in（对方视角白气泡，不再按 owner 判 out）',
    !!r105 && r105.dir === 'in', JSON.stringify(r105));

  const r101 = await page.evaluate(() => {
    const row = document.querySelector('.fm-msg[data-message-id="101"]');
    const s = row && row.querySelector('.fm-msg-sender[data-sender-id]');
    return { sender: s ? s.dataset.senderId : null, text: s ? s.textContent.trim() : null, noBotLine: !(row && row.querySelector('.fm-msg-sender-bot')) };
  });
  check('P1d 人类行作者槽不受批3 影响（Kai / data-sender-id / 无 -bot 复合行）',
    !!r101 && r101.sender === 'u-kai' && r101.text === 'Kai' && r101.noBotLine, JSON.stringify(r101));

  // P3 ws 帧腿（frameMessage 白名单透传 senderBot/mentions ⇒ 与 REST 行同形）
  push({
    type: 'friend_event', event: 'message_new', conversationId: 'g-1', messageId: 'm-fr-1',
    senderId: 'u-kai', kind: 'text', body: '评审纪要已归档到共享盘「V3 发布评审」，需要回看的同学说一声。',
    createdAt: iso(T0 - 300e3), attachments: [], senderBot: BOT_HONGSHU, mentions: [{ ownerUserId: 'u-kai', botId: 'bot-1' }],
  });
  await page.waitForSelector('.fm-msg[data-message-id="m-fr-1"]', { timeout: 10000 });
  const rFr = await page.evaluate(() => {
    const row = document.querySelector('.fm-msg[data-message-id="m-fr-1"]');
    if (!row) return null;
    const line = row.querySelector('.fm-msg-sender.fm-msg-sender-bot');
    return {
      dir: row.classList.contains('out') ? 'out' : (row.classList.contains('in') ? 'in' : '?'),
      botName: line && line.querySelector('.fm-msg-bot-name') ? line.querySelector('.fm-msg-bot-name').textContent : null,
      botTag: line && line.querySelector('.fm-msg-bot-tag') ? line.querySelector('.fm-msg-bot-tag').textContent : null,
      botOwner: line && line.querySelector('.fm-msg-bot-owner') ? line.querySelector('.fm-msg-bot-owner').textContent : null,
      bodyHasText: (row.textContent || '').includes('评审纪要已归档到共享盘'),
    };
  });
  check('P3 ws 帧腿与 REST 行同形：作者槽三件 + in 方向 + 正文不丢',
    !!rFr && rFr.dir === 'in' && rFr.botName === '小红薯' && rFr.botTag === 'Bot' && rFr.botOwner === 'Kai 的 Bot' && rFr.bodyHasText,
    JSON.stringify(rFr));

  // ── P5 群内问题卡（GBP-SCN-020）─────────────────────────────────────────
  const card = await page.evaluate(() => {
    const row = document.querySelector('.fm-msg[data-message-id="106"]');
    const box = row && row.querySelector('.option-box[data-request-id="ask-1"]');
    if (!box) return null;
    const q = (qid) => box.querySelector(`.fm-group-ask-q[data-question-id="${qid}"]`);
    const q1 = q('q1'), q2 = q('q2'), q3 = q('q3');
    return {
      questions: box.querySelectorAll('.fm-group-ask-q').length,
      q1: q1 && {
        answered: q1.classList.contains('is-answered'),
        answer: q1.querySelector('.fm-group-ask-answer-text') ? q1.querySelector('.fm-group-ask-answer-text').textContent : null,
        noSubmit: !q1.querySelector('.fm-group-ask-submit'),
        noInput: !q1.querySelector('.fm-group-ask-input'),
      },
      q2: q2 && {
        answered: q2.classList.contains('is-answered'),
        answer: q2.querySelector('.fm-group-ask-answer-text') ? q2.querySelector('.fm-group-ask-answer-text').textContent : null,
      },
      q3: q3 && {
        answered: q3.classList.contains('is-answered'),
        hasInput: !!q3.querySelector('.fm-group-ask-input'),
        submitDisabled: q3.querySelector('.fm-group-ask-submit') ? q3.querySelector('.fm-group-ask-submit').disabled : null,
      },
      secretSkip: !box.querySelector('[data-question-id="secret-1"]'),
    };
  });
  check('P5a 卡聚合：ask-1 三题（含自由输入题）',
    !!card && card.questions === 3 && !!card.q1 && !!card.q2 && !!card.q3, JSON.stringify(card));
  check('P5b q1 已答态：答案「周五晚 8 点」+ 只读（无提交键/无输入面）',
    !!card && card.q1.answered === true && card.q1.answer === '周五晚 8 点' && card.q1.noSubmit && card.q1.noInput, JSON.stringify(card.q1));
  check('P5c q2 已答态：答案「B 版：主打团队协作」',
    !!card && card.q2.answered === true && card.q2.answer === 'B 版：主打团队协作', JSON.stringify(card.q2));
  check('P5d q3 未答态：自由输入面 + 提交键禁用',
    !!card && card.q3.answered === false && card.q3.hasInput && card.q3.submitDisabled === true, JSON.stringify(card.q3));

  const folded = await page.evaluate(() => ({
    r107: !!document.querySelector('.fm-msg[data-message-id="107"]'),
    r108: !!document.querySelector('.fm-msg[data-message-id="108"]'),
    msgCount: document.querySelectorAll('#fm-chat-overlay .fm-flow .fm-msg').length,
  }));
  // 11 REST 行 − 2 折叠 = 9；+ P3 已推的 ws 帧行（m-fr-1）= 10。
  check('P5e ask_answer 行折叠：107/108 无独立气泡（渲染 .fm-msg = 11 REST 行 − 2 折叠 + 1 帧行）',
    !folded.r107 && !folded.r108 && folded.msgCount === 10, JSON.stringify(folded));

  // ── P6 作答提交（GBP-SCN-020）───────────────────────────────────────────
  const q3SubmitBefore = SENT.length;
  await page.fill('.fm-msg[data-message-id="106"] [data-question-id="q3"] .fm-group-ask-input', '下周起每周同步一次风险清单。');
  await page.click('.fm-msg[data-message-id="106"] [data-question-id="q3"] .fm-group-ask-submit');
  await page.waitForFunction(() => {
    const q3 = document.querySelector('.fm-msg[data-message-id="106"] [data-question-id="q3"]');
    return !!q3 && q3.classList.contains('is-answered');
  }, undefined, { timeout: 10000 });
  await waitSent(q3SubmitBefore + 1);
  const sent6 = SENT[q3SubmitBefore] || SENT[SENT.length - 1];
  let body6 = {};
  try { body6 = JSON.parse((sent6 && sent6.payload.body) || '{}'); } catch { /* 容忍 */ }
  check('P6a 作答提交 payload：kind=ask_answer + {requestId,questionId,answer} + 幂等键',
    !!sent6 && sent6.payload.kind === 'ask_answer' && body6.requestId === 'ask-1' && body6.questionId === 'q3'
      && body6.answer === '下周起每周同步一次风险清单。' && typeof sent6.payload.clientMsgId === 'string' && sent6.payload.clientMsgId.length > 0,
    JSON.stringify(sent6 && sent6.payload));

  const r6 = await page.evaluate(() => {
    const box = document.querySelector('.fm-msg[data-message-id="106"] .option-box');
    const q1 = box.querySelector('[data-question-id="q1"]');
    const q2 = box.querySelector('[data-question-id="q2"]');
    const q3 = box.querySelector('[data-question-id="q3"]');
    const chipOf = (q) => {
      const c = q.querySelector('.fm-group-ask-answerer');
      return c ? {
        name: c.querySelector('.fm-group-ask-answerer-name') ? c.querySelector('.fm-group-ask-answerer-name').textContent : null,
        avatar: !!c.querySelector('img'),
      } : null;
    };
    return {
      q3: q3 && { answer: q3.querySelector('.fm-group-ask-answer-text') ? q3.querySelector('.fm-group-ask-answer-text').textContent : null, chip: chipOf(q3) },
      q1Chip: chipOf(q1), q2Chip: chipOf(q2),
    };
  });
  check('P6b q3 就地翻面：我的答案 + 答者 chip（本机档案名）',
    !!r6 && r6.q3 && r6.q3.answer === '下周起每周同步一次风险清单。' && !!r6.q3.chip && r6.q3.chip.name === '本机', JSON.stringify(r6.q3));
  check('P6c 已答者身份面：q1 = Mashiro（头像+名）、q2 = 林一舟（重组腿与首帧同一份 spec）',
    !!r6 && r6.q1Chip && r6.q1Chip.name === 'Mashiro' && r6.q1Chip.avatar && r6.q2Chip && r6.q2Chip.name === '林一舟',
    JSON.stringify({ q1: r6 && r6.q1Chip, q2: r6 && r6.q2Chip }));

  // P6d/P6e 409 先答先得：ask-2/q1 被 林一舟 抢答 ⇒ toast（点名答者）+ 冲突态（提示 + 既有答者 chip）
  const sentBefore409 = SENT.length;
  await page.click('.fm-msg[data-message-id="111"] [data-question-id="q1"] .option-btn[data-label="Mashiro"]');
  await page.click('.fm-msg[data-message-id="111"] [data-question-id="q1"] .fm-group-ask-submit');
  await waitSent(sentBefore409 + 1);
  let toastSeen = null;
  try {
    await page.waitForFunction(() => {
      const t = document.querySelector('#fm-chat-overlay .fm-modal-toast');
      return !!t && t.hidden === false && t.textContent.includes('林一舟') && t.textContent.includes('先答');
    }, undefined, { timeout: 6000 });
    toastSeen = true;
  } catch { toastSeen = false; }
  const sent409 = SENT[sentBefore409] || SENT[SENT.length - 1];
  let body409 = {};
  try { body409 = JSON.parse((sent409 && sent409.payload.body) || '{}'); } catch { /* 容忍 */ }
  const rolled = await page.evaluate(() => {
    const box = document.querySelector('.fm-msg[data-message-id="111"] .option-box[data-request-id="ask-2"]');
    const q = box && box.querySelector('[data-question-id="q1"]');
    return q && {
      answered: q.classList.contains('is-answered'),
      conflict: q.classList.contains('is-conflict'),
      conflictText: q.querySelector('.fm-group-ask-conflict-text') ? q.querySelector('.fm-group-ask-conflict-text').textContent : null,
      conflictWho: q.querySelector('.fm-group-ask-conflict .fm-group-ask-answerer-name') ? q.querySelector('.fm-group-ask-conflict .fm-group-ask-answerer-name').textContent : null,
      submitGone: !q.querySelector('.fm-group-ask-submit'),
      inputGone: !q.querySelector('.fm-group-ask-input'),
      earlyBtn: !!box.querySelector('.fm-group-ask-early-send'),
    };
  });
  check('P6d 409 already_answered：payload 同形（ask-2/q1）+ 可见 toast 点名既有答者',
    toastSeen && !!sent409 && sent409.payload.kind === 'ask_answer' && body409.requestId === 'ask-2' && body409.questionId === 'q1',
    `toast=${toastSeen} payload=${JSON.stringify(sent409 && sent409.payload)}`);
  check('P6e 409 后该题落冲突态：冲突提示「该题已被他人先答」+ 既有答者 chip「林一舟」，不再给作答面',
    !!rolled && rolled.answered === false && rolled.conflict === true && rolled.conflictText === '该题已被他人先答'
      && rolled.conflictWho === '林一舟' && rolled.submitGone && rolled.inputGone,
    JSON.stringify(rolled));
  const earlyOnAsk1 = await page.evaluate(() => !!document.querySelector('.fm-msg[data-message-id="106"] .fm-group-ask-early-send'));
  check('P6e-1 提前送回入口可见性：零已答题（ask-2）与全题已答（ask-1）均不出现提前送回键',
    !!rolled && rolled.earlyBtn === false && earlyOnAsk1 === false, JSON.stringify({ ask2: rolled && rolled.earlyBtn, ask1: earlyOnAsk1 }));

  // P6f 失效推送（`groupAskClosed`）：ask-2 被 turn 中断 ⇒ 卡整枚只读（is-closed + 「已失效」，无作答/冲突面）
  push({ type: 'groupAskClosed', conversationId: 'g-1', requestId: 'ask-2', reason: 'interrupted' });
  await page.waitForFunction(() => {
    const box = document.querySelector('.fm-msg[data-message-id="111"] .option-box[data-request-id="ask-2"]');
    return !!box && box.classList.contains('is-closed');
  }, undefined, { timeout: 6000 });
  const closedAsk2 = await page.evaluate(() => {
    const box = document.querySelector('.fm-msg[data-message-id="111"] .option-box[data-request-id="ask-2"]');
    const q = box && box.querySelector('[data-question-id="q1"]');
    return box && {
      closed: box.classList.contains('is-closed'),
      status: box.querySelector('.fm-group-ask-status') ? box.querySelector('.fm-group-ask-status').textContent : null,
      conflictGone: !box.querySelector('.fm-group-ask-conflict'),
      noSubmit: !(q && q.querySelector('.fm-group-ask-submit')),
      noInput: !(q && q.querySelector('.fm-group-ask-input')),
      noEarly: !box.querySelector('.fm-group-ask-early-send'),
    };
  });
  check('P6f groupAskClosed 推帧 ⇒ 卡失效只读态（is-closed + 文案「已失效」+ 清空作答/冲突/提前送回面）',
    !!closedAsk2 && closedAsk2.closed && closedAsk2.status === '已失效' && closedAsk2.conflictGone
      && closedAsk2.noSubmit && closedAsk2.noInput && closedAsk2.noEarly, JSON.stringify(closedAsk2));

  // P6g 提前送回（部分已答）：真实群会话推一张两题新卡（ask-3）并由 Mashiro 答 q1
  push({ type: 'friend_event', event: 'message_new', conversationId: 'g-1', messageId: 301, senderId: 'u-kai', kind: 'ask', body: JSON.stringify(ASK3), createdAt: iso(T0 - 200e3), attachments: [], senderBot: BOT_HONGSHU });
  await page.waitForSelector('.fm-msg[data-message-id="301"] .option-box[data-request-id="ask-3"]', { timeout: 8000 });
  push({ type: 'friend_event', event: 'message_new', conversationId: 'g-1', messageId: 302, senderId: 'u-mashiro', kind: 'ask_answer', body: JSON.stringify({ requestId: 'ask-3', questionId: 'q1', answer: '下午 4 点' }), createdAt: iso(T0 - 190e3), attachments: [] });
  await page.waitForFunction(() => {
    const box = document.querySelector('.fm-msg[data-message-id="301"] .option-box[data-request-id="ask-3"]');
    return !!box && !!box.querySelector('[data-question-id="q1"].is-answered');
  }, undefined, { timeout: 8000 });
  const earlyVisible = await page.evaluate(() => {
    const box = document.querySelector('.fm-msg[data-message-id="301"] .option-box[data-request-id="ask-3"]');
    const q2 = box && box.querySelector('[data-question-id="q2"]');
    const btn = box && box.querySelector('.fm-group-ask-early-send');
    return {
      q1Answered: !!(box && box.querySelector('[data-question-id="q1"].is-answered')),
      q2Interactive: !!(q2 && q2.querySelector('.fm-group-ask-submit') && q2.querySelector('.option-btn[data-label="需要，全程直播"]')),
      earlyText: btn ? btn.textContent : null,
      earlyDisabled: btn ? btn.disabled : null,
    };
  });
  check('P6g 部分已答（ask-3 1/2 题已答）⇒ 卡尾出现「提前送回」键；未答题仍可作答',
    earlyVisible.q1Answered && earlyVisible.q2Interactive && earlyVisible.earlyText === '提前送回' && earlyVisible.earlyDisabled === false,
    JSON.stringify(earlyVisible));

  const wsBeforeEarly = WS_SENT.length;
  await page.click('.fm-msg[data-message-id="301"] .fm-group-ask-early-send');
  const tEarly0 = Date.now();
  while (!WS_SENT.slice(wsBeforeEarly).some((m) => m && m.type === 'groupAskEarlySend') && Date.now() - tEarly0 < 6000) await new Promise((r) => setTimeout(r, 80));
  const earlyFrame = WS_SENT.slice(wsBeforeEarly).find((m) => m && m.type === 'groupAskEarlySend') || null;
  check('P6h 点「提前送回」⇒ WS 上行帧 groupAskEarlySend {conversationId:g-1, requestId:ask-3}',
    !!earlyFrame && earlyFrame.conversationId === 'g-1' && earlyFrame.requestId === 'ask-3', JSON.stringify(earlyFrame));

  // 服务端受理：结果帧 ok=true + closed(early) ⇒ 卡只读「已送回」
  push({ type: 'groupAskEarlySendResult', conversationId: 'g-1', requestId: 'ask-3', ok: true, reason: null });
  push({ type: 'groupAskClosed', conversationId: 'g-1', requestId: 'ask-3', reason: 'early' });
  await page.waitForFunction(() => {
    const box = document.querySelector('.fm-msg[data-message-id="301"] .option-box[data-request-id="ask-3"]');
    return !!box && box.classList.contains('is-closed');
  }, undefined, { timeout: 6000 });
  const closedAsk3 = await page.evaluate(() => {
    const box = document.querySelector('.fm-msg[data-message-id="301"] .option-box[data-request-id="ask-3"]');
    const q2 = box && box.querySelector('[data-question-id="q2"]');
    return box && {
      closed: box.classList.contains('is-closed'),
      status: box.querySelector('.fm-group-ask-status') ? box.querySelector('.fm-group-ask-status').textContent : null,
      q1Answered: !!box.querySelector('[data-question-id="q1"].is-answered'),
      q2Readonly: !!(q2 && !q2.querySelector('.fm-group-ask-submit') && !q2.querySelector('.fm-group-ask-input') && !q2.querySelector('.option-btn')),
      noEarly: !box.querySelector('.fm-group-ask-early-send'),
    };
  });
  check('P6i 提前送回成功 ⇒ 卡只读「已送回」（已答题保留、未答题收走作答面、提前送回键退役）',
    !!closedAsk3 && closedAsk3.closed && closedAsk3.status === '已送回' && closedAsk3.q1Answered && closedAsk3.q2Readonly && closedAsk3.noEarly,
    JSON.stringify(closedAsk3));

  // P6j 提前送回被拒（帧 ok=false）：toast 可见 + 卡仍可作答（提前送回键恢复可重试）
  push({ type: 'friend_event', event: 'message_new', conversationId: 'g-1', messageId: 303, senderId: 'u-kai', kind: 'ask', body: JSON.stringify(ASK4), createdAt: iso(T0 - 180e3), attachments: [], senderBot: BOT_HONGSHU });
  await page.waitForSelector('.fm-msg[data-message-id="303"] .option-box[data-request-id="ask-4"]', { timeout: 8000 });
  push({ type: 'friend_event', event: 'message_new', conversationId: 'g-1', messageId: 304, senderId: 'u-lin', kind: 'ask_answer', body: JSON.stringify({ requestId: 'ask-4', questionId: 'q1', answer: '精简版' }), createdAt: iso(T0 - 170e3), attachments: [] });
  await page.waitForFunction(() => {
    const box = document.querySelector('.fm-msg[data-message-id="303"] .option-box[data-request-id="ask-4"]');
    return !!box && !!box.querySelector('.fm-group-ask-early-send');
  }, undefined, { timeout: 8000 });
  const wsBeforeFail = WS_SENT.length;
  await page.click('.fm-msg[data-message-id="303"] .fm-group-ask-early-send');
  const tFail0 = Date.now();
  while (!WS_SENT.slice(wsBeforeFail).some((m) => m && m.type === 'groupAskEarlySend' && m.requestId === 'ask-4') && Date.now() - tFail0 < 6000) await new Promise((r) => setTimeout(r, 80));
  push({ type: 'groupAskEarlySendResult', conversationId: 'g-1', requestId: 'ask-4', ok: false, reason: 'no_answers' });
  let failToast = null;
  try {
    await page.waitForFunction(() => {
      const t = document.querySelector('#fm-chat-overlay .fm-modal-toast');
      return !!t && t.hidden === false && t.textContent.includes('提前送回失败');
    }, undefined, { timeout: 6000 });
    failToast = true;
  } catch { failToast = false; }
  const ask4AfterFail = await page.evaluate(() => {
    const box = document.querySelector('.fm-msg[data-message-id="303"] .option-box[data-request-id="ask-4"]');
    const btn = box && box.querySelector('.fm-group-ask-early-send');
    const q2 = box && box.querySelector('[data-question-id="q2"]');
    return {
      stillOpen: !!box && !box.classList.contains('is-closed'),
      earlyBack: !!btn && btn.disabled === false,
      q2Input: !!(q2 && q2.querySelector('.fm-group-ask-input')),
    };
  });
  check('P6j 提前送回被拒（ok=false）⇒ toast「提前送回失败」+ 卡仍可作答、提前送回键恢复可重试',
    failToast === true && ask4AfterFail.stillOpen && ask4AfterFail.earlyBack && ask4AfterFail.q2Input,
    JSON.stringify({ failToast, ...ask4AfterFail }));

  // ── P7 composer 群发 @ → 结构化 mentions（GBP-SCN-008）───────────────────
  const composer = '#fm-chat-overlay textarea.fm-input';
  const sentBeforeP7 = SENT.length;
  await page.fill(composer, '@小红薯 发布纪要了吗？');
  await page.click('#fm-chat-overlay .fm-send-btn');
  await waitSent(sentBeforeP7 + 1);
  const sentP7a = SENT[sentBeforeP7] || SENT[SENT.length - 1];
  check('P7a 命中 @小红薯：正文逐字保留 + mentions=[{ownerUserId:u-kai,botId:bot-1}] + 幂等键 + 无 kind 键',
    !!sentP7a && sentP7a.payload.body === '@小红薯 发布纪要了吗？'
      && JSON.stringify(sentP7a.payload.mentions) === JSON.stringify([{ ownerUserId: 'u-kai', botId: 'bot-1' }])
      && typeof sentP7a.payload.clientMsgId === 'string' && sentP7a.payload.clientMsgId.length > 0
      && !('kind' in sentP7a.payload),
    JSON.stringify(sentP7a && sentP7a.payload));

  const sentBeforeP7b = SENT.length;
  await page.fill(composer, '收到，周五见。');
  await page.click('#fm-chat-overlay .fm-send-btn');
  await waitSent(sentBeforeP7b + 1);
  const sentP7b = SENT[sentBeforeP7b] || SENT[SENT.length - 1];
  check('P7b 无命中：请求体无 mentions 键（与加键前逐字节同形）',
    !!sentP7b && sentP7b.payload.body === '收到，周五见。' && !('mentions' in sentP7b.payload),
    JSON.stringify(sentP7b && sentP7b.payload));

  // ── P8 未知 kind 降级（GBP-SCN-022）─────────────────────────────────────
  const r110 = await page.evaluate(() => {
    const row = document.querySelector('.fm-msg[data-message-id="110"]');
    return row && {
      unknownKind: row.dataset.unknownKind || null,
      textKept: (row.textContent || '').includes('投票组件灰度中'),
      hasBubble: !!row.querySelector('[data-nf-bubble]'),
    };
  });
  check('P8 未知 kind（poll_v2）按文本渲染不丢行 + dataset.unknownKind QA 面',
    !!r110 && r110.unknownKind === 'poll_v2' && r110.textKept && r110.hasBubble, JSON.stringify(r110));

  // ── P9 群聊配置面板 · 群 Bot 页（GBP-SCN-003/006 + 025 降级；#4810 阶段 2）────
  // 入口不变（窗头 .fm-gs-open）；面板 = Bot 资料卡同壳、body 级模态（不再挂
  // #fm-chat-overlay 内）；群 Bot 页 = 主页导航行「群 Bot」进入。
  await page.click('.fm-gs-open');
  await page.waitForSelector('.fm-gs-modal.fm-group-settings[data-fm-gs-panel="group-settings"]', { timeout: 8000 });
  await page.waitForFunction(() => document.querySelectorAll('.fm-gs-modal .fm-gs-mem[data-user-id]').length === 4, undefined, { timeout: 10000 });
  const panel1 = await page.evaluate(() => {
    const root = document.querySelector('.fm-gs-modal.fm-group-settings');
    const nav = root ? root.querySelector('[data-fm-gs-nav="bots"]') : null;
    return {
      closeBtns: root ? root.querySelectorAll('.ui-close-btn').length : 0,
      navVisible: !!nav && !nav.hidden && nav.offsetParent !== null,
      members: root ? root.querySelectorAll('.fm-gs-mem[data-user-id]').length : 0,
    };
  });
  check('P9o 面板打开：Bot 资料卡同壳 + 唯一左上 × + 成员网格 4 人 + 群 Bot 导航行可见',
    panel1.closeBtns === 1 && panel1.navVisible && panel1.members === 4, JSON.stringify(panel1));
  await page.click('.fm-group-settings [data-fm-gs-nav="bots"]');
  await page.waitForSelector('.fm-group-settings[data-profile-subpage="bots"]', { timeout: 8000 });
  await page.waitForFunction(() => document.querySelectorAll('.fm-group-settings .fm-gs-bot-row').length >= 3, undefined, { timeout: 10000 });

  const drawer1 = await page.evaluate(() => {
    const root = document.querySelector('.fm-group-settings[data-profile-subpage="bots"]');
    const rowOf = (id) => root.querySelector(`.fm-gs-bot-row[data-bot-id="${id}"]`);
    const b1 = rowOf('bot-1'), b2 = rowOf('bot-2'), b3 = rowOf('bot-3');
    const pick = (row) => row && ({
      name: row.querySelector('.fm-member-name') ? row.querySelector('.fm-member-name').textContent : null,
      stateTag: row.querySelector('.fm-role-tag') ? row.querySelector('.fm-role-tag').textContent : null,
      pendingTag: !!row.querySelector('.fm-role-tag-pending'),
      hostOnline: !!row.querySelector('.fm-gs-bot-host.is-online'),
      hostTitle: row.querySelector('.fm-gs-bot-host') ? row.querySelector('.fm-gs-bot-host').getAttribute('title') : null,
      sub: row.querySelector('.fm-gs-bot-sub') ? row.querySelector('.fm-gs-bot-sub').textContent : null,
      approve: !!row.querySelector('.fm-gs-bot-approve'),
      remove: !!row.querySelector('.fm-gs-bot-remove'),
      avatar: !!row.querySelector('.fm-gs-bot-av') && row.querySelector('.fm-gs-bot-av').childElementCount > 0,
      addEntry: !!root.querySelector('[data-fm-gs-nav="add-bot"]'),
    });
    return { count: root.querySelectorAll('.fm-gs-bot-row').length, b1: pick(b1), b2: pick(b2), b3: pick(b3), addEntry: !!(root.querySelector('[data-fm-gs-nav="add-bot"]')) };
  });
  check('P9a 群 Bot 页三行（2 在册 + 1 待批），行头像为 Bot 头像（非灰占位）+ 添加入口始终可见',
    drawer1.count === 3 && drawer1.b1 && drawer1.b1.avatar && drawer1.b2 && drawer1.b2.avatar && drawer1.b3 && drawer1.b3.avatar && drawer1.addEntry,
    JSON.stringify(drawer1));
  check('P9b bot-1 档案：名「小红薯」+ 已批准 chip + 托管设备在线 + 创建者/介绍副行',
    drawer1.b1.name === '小红薯' && drawer1.b1.stateTag === '已批准' && drawer1.b1.hostOnline
      && drawer1.b1.hostTitle === '托管设备在线' && (drawer1.b1.sub || '').includes('创建者 Kai') && (drawer1.b1.sub || '').includes('产品群的答疑与盘点助手'),
    JSON.stringify(drawer1.b1));
  check('P9c bot-2 托管设备离线提示（Display hint only）+ 移出键在场（owner 入口闸）',
    drawer1.b2.name === '设计搭子' && !drawer1.b2.hostOnline && drawer1.b2.hostTitle === '托管设备离线' && drawer1.b2.remove, JSON.stringify(drawer1.b2));
  check('P9d bot-3 入群确认卡：待批 chip + 批准键 + 拒绝键',
    drawer1.b3.name === '日程管家' && drawer1.b3.pendingTag && drawer1.b3.stateTag === '待批准' && drawer1.b3.approve && drawer1.b3.remove,
    JSON.stringify(drawer1.b3));

  // 批准流：POST approve → 名册失效重取 → 群 Bot 页就地重渲染（bot-3 翻已批准、批准键消失）
  await page.click('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-3"] .fm-gs-bot-approve');
  await page.waitForFunction(() => {
    const row = document.querySelector('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-3"]');
    return !!row && !row.querySelector('.fm-gs-bot-approve') && !!row.querySelector('.fm-role-tag')
      && row.querySelector('.fm-role-tag').textContent === '已批准';
  }, undefined, { timeout: 10000 });
  check('P9e 批准流：approve POST 后群 Bot 页重渲染，bot-3 翻「已批准」、批准键退役', true);

  // 移出流：confirm 弹窗（#delete-box）→ DELETE → 群 Bot 页重渲染（bot-2 行消失）
  await page.click('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-2"] .fm-gs-bot-remove');
  await page.waitForSelector('#delete-box', { state: 'visible', timeout: 8000 });
  const confirmText = await page.evaluate(() => {
    const msg = document.getElementById('delete-msg');
    return msg ? msg.textContent : null;
  });
  check('P9f 移出确认卡文案带 Bot 名（禁裸动作）', (confirmText || '').includes('设计搭子'), JSON.stringify(confirmText));
  await page.click('#delete-confirm');
  await page.waitForFunction(() => {
    const root = document.querySelector('.fm-group-settings');
    return !!root && !root.querySelector('.fm-gs-bot-row[data-bot-id="bot-2"]');
  }, undefined, { timeout: 10000 });
  check('P9g 移出流：DELETE 后群 Bot 页重渲染，bot-2 行消失', true);

  // 关闭面板（子页先退 → 主面板 ×）再关窗
  await page.click('.fm-group-settings[data-profile-subpage="bots"] .profile-subpage-back-btn');
  await page.waitForSelector('.fm-gs-modal.fm-group-settings:not([hidden])', { timeout: 5000 });
  await page.click('.fm-gs-modal .fm-gs-close');
  await page.waitForFunction(() => !document.querySelector('.fm-group-settings'), undefined, { timeout: 5000 });

  // ── P9' 404 降级（GBP-SCN-025）：旧服务端名册路由缺席 ⇒ 群 Bot 导航行静默缺席 ──
  await page.evaluate(() => { const b = document.querySelector('#header .fm-modal-close'); if (b) b.click(); });
  await page.waitForFunction(() => !document.getElementById('fm-chat-overlay'), undefined, { timeout: 8000 });
  await page.click('.fm-conv-row[data-conversation-id="g-2"]');
  await page.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.click('.fm-gs-open');
  await page.waitForSelector('.fm-gs-modal.fm-group-settings', { timeout: 8000 });
  await page.waitForFunction(() => document.querySelectorAll('.fm-gs-modal .fm-gs-mem[data-user-id]').length >= 2, undefined, { timeout: 10000 });
  await page.waitForTimeout(700); // 名册腿（404）落地窗口
  const degraded = await page.evaluate(() => {
    const root = document.querySelector('.fm-gs-modal.fm-group-settings');
    const nav = root ? root.querySelector('[data-fm-gs-nav="bots"]') : null;
    return {
      navHidden: !nav || nav.hidden === true || nav.offsetParent === null,
      noBotRows: !document.querySelector('.fm-gs-bot-row'),
    };
  });
  check("P9h 名册 404 ⇒ 群 Bot 导航行静默缺席（无空壳页、无报错）且 GET …/bots 确实打到 404",
    degraded.navHidden && degraded.noBotRows && ROUTE_HITS.botsG2 >= 1, JSON.stringify({ ...degraded, hits: ROUTE_HITS.botsG2 }));

  // ── P10 群聊配置面板（#4810 阶段 2）：主页 / 移出模式 / 群 Bot / 成员详情 /
  //    群公告 / 添加成员 / 添加 Bot / 批准圆角 / 唯一 × / 空态与申请链路 ──────
  await page.click('.fm-gs-modal .fm-gs-close');
  await page.waitForFunction(() => !document.querySelector('.fm-group-settings'), undefined, { timeout: 5000 });
  await page.evaluate(() => { const b = document.querySelector('#header .fm-modal-close'); if (b) b.click(); });
  await page.waitForFunction(() => !document.getElementById('fm-chat-overlay'), undefined, { timeout: 8000 });
  await page.click('.fm-conv-row[data-conversation-id="g-1"]');
  await page.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 10000 });
  await page.click('.fm-gs-open');
  await page.waitForSelector('.fm-gs-modal.fm-group-settings', { timeout: 8000 });
  await page.waitForFunction(() => document.querySelectorAll('.fm-gs-modal .fm-gs-mem[data-user-id]').length === 4, undefined, { timeout: 10000 });

  const p10home = await page.evaluate(() => {
    const root = document.querySelector('.fm-gs-modal.fm-group-settings');
    const close = root.querySelector('.fm-gs-close');
    const rect = close ? close.getBoundingClientRect() : null;
    const box = root.getBoundingClientRect();
    return {
      closeCount: root.querySelectorAll('.ui-close-btn').length,
      closeTopLeft: !!rect && (rect.left - box.left) < 130 && (rect.top - box.top) < 130 && rect.left >= box.left && rect.top >= box.top,
      heroName: root.querySelector('.profile-hero-name') ? root.querySelector('.profile-hero-name').textContent : '',
      badge: root.querySelector('.profile-hero-pill') ? root.querySelector('.profile-hero-pill').textContent : '',
      titleInput: root.querySelector('.profile-inline-input') ? root.querySelector('.profile-inline-input').value : '',
      dangerLabel: root.querySelector('.profile-danger-btn') ? root.querySelector('.profile-danger-btn').textContent : '',
      state: root.dataset.state,
    };
  });
  check('P10a 主页：唯一左上 × + 群名 hero/群聊徽标 + 群聊名称输入 + owner 危险键=解散群聊',
    p10home.closeCount === 1 && p10home.closeTopLeft && p10home.heroName === '产品设计评审组'
      && p10home.badge === '群聊' && p10home.titleInput === '产品设计评审组' && p10home.dangerLabel === '解散群聊'
      && p10home.state === 'default', JSON.stringify(p10home));

  await page.click('.fm-gs-modal .fm-gs-minus');
  await page.waitForFunction(() => document.querySelector('.fm-gs-modal.fm-group-settings')?.dataset.state === 'remove', undefined, { timeout: 5000 });
  const p10remove = await page.evaluate(() => {
    const root = document.querySelector('.fm-gs-modal.fm-group-settings');
    const badgeKai = root.querySelector('.fm-gs-mem[data-user-id="u-kai"] .fm-gs-rmbadge');
    const badgeOwner = root.querySelector('.fm-gs-mem[data-user-id="me-account"] .fm-gs-rmbadge');
    const minus = root.querySelector('.fm-gs-minus');
    const done = root.querySelector('.fm-gs-done');
    return {
      state: root.dataset.state,
      kaiBadge: badgeKai ? getComputedStyle(badgeKai).display : null,
      ownerBadge: badgeOwner ? getComputedStyle(badgeOwner).display : null,
      minusDisplay: minus ? getComputedStyle(minus).display : null,
      doneDisplay: done ? getComputedStyle(done).display : null,
    };
  });
  check('P10b 移出模式：data-state=remove + 可踢成员红减号徽标 + 减号钮隐/完成钮显 + 群主无徽标',
    p10remove.state === 'remove' && p10remove.kaiBadge !== 'none' && p10remove.ownerBadge === 'none'
      && p10remove.minusDisplay === 'none' && p10remove.doneDisplay !== 'none', JSON.stringify(p10remove));
  await page.click('.fm-gs-modal .fm-gs-done');
  await page.waitForFunction(() => document.querySelector('.fm-gs-modal.fm-group-settings')?.dataset.state === 'default', undefined, { timeout: 5000 });
  const p10default = await page.evaluate(() => {
    const root = document.querySelector('.fm-gs-modal.fm-group-settings');
    return { minus: getComputedStyle(root.querySelector('.fm-gs-minus')).display, done: getComputedStyle(root.querySelector('.fm-gs-done')).display };
  });
  check('P10c 完成移出：回 data-state=default（减号钮回场 / 完成钮退场）', p10default.minus !== 'none' && p10default.done === 'none', JSON.stringify(p10default));

  await page.click('.fm-gs-modal .fm-gs-mem[data-user-id="u-kai"]');
  await page.waitForSelector('.fm-group-settings[data-profile-subpage="member-u-kai"]', { timeout: 8000 });
  const p10mem = await page.evaluate(() => {
    const sub = document.querySelector('.fm-group-settings[data-profile-subpage="member-u-kai"]');
    const roleNav = sub.querySelector('[data-fm-gs-nav="member-role"]');
    return {
      title: sub.querySelector('.profile-subpage-title-pill') ? sub.querySelector('.profile-subpage-title-pill').textContent : '',
      name: sub.querySelector('.fm-gs-detail-name') ? sub.querySelector('.fm-gs-detail-name').textContent : '',
      roleTag: sub.querySelector('.fm-gs-member-hero .fm-role-tag') ? sub.querySelector('.fm-gs-member-hero .fm-role-tag').textContent : '',
      roleNav: roleNav ? roleNav.textContent.trim() : null,
      kickBtn: sub.querySelector('.profile-danger-btn') ? sub.querySelector('.profile-danger-btn').textContent : '',
    };
  });
  check('P10d 成员详情子页：Kai / 成员标签 / 设为管理员 / 移出群聊',
    p10mem.name === 'Kai' && p10mem.roleTag === '成员' && (p10mem.roleNav || '').includes('设为管理员') && p10mem.kickBtn === '移出群聊' && p10mem.title === 'Kai', JSON.stringify(p10mem));
  await page.click('.fm-group-settings[data-profile-subpage="member-u-kai"] .profile-subpage-back-btn');
  await page.waitForSelector('.fm-gs-modal.fm-group-settings:not([hidden])', { timeout: 5000 });

  await page.click('.fm-gs-modal [data-fm-gs-nav="announcement"]');
  await page.waitForSelector('.fm-group-settings[data-profile-subpage="announcement"]', { timeout: 8000 });
  const p10desc = await page.evaluate(() => {
    const sub = document.querySelector('.fm-group-settings[data-profile-subpage="announcement"]');
    const ta = sub.querySelector('textarea');
    return { hasTextarea: !!ta, maxLength: ta ? ta.maxLength : null, saveFab: !!sub.querySelector('#fm-gs-save-fab') };
  });
  check('P10e 群公告子页：textarea 上限 64 + 桌面右下保存圆钮', p10desc.hasTextarea && p10desc.maxLength === 64 && p10desc.saveFab, JSON.stringify(p10desc));
  await page.click('.fm-group-settings[data-profile-subpage="announcement"] .profile-subpage-back-btn');
  await page.waitForSelector('.fm-gs-modal.fm-group-settings:not([hidden])', { timeout: 5000 });

  await page.click('.fm-gs-modal .fm-gs-add');
  await page.waitForSelector('.fm-group-settings[data-profile-subpage="add-member"]', { timeout: 8000 });
  const p10add = await page.evaluate(() => {
    const sub = document.querySelector('.fm-group-settings[data-profile-subpage="add-member"]');
    return {
      title: sub.querySelector('.profile-subpage-title-pill') ? sub.querySelector('.profile-subpage-title-pill').textContent : '',
      send: sub.querySelector('.fm-gs-invite-send') ? sub.querySelector('.fm-gs-invite-send').textContent : '',
      picker: !!sub.querySelector('.fm-pick-list'),
    };
  });
  check('P10f 添加成员子页：标题「添加成员」+ 好友选择器 + 发出邀请键',
    p10add.title === '添加成员' && p10add.send === '发出邀请' && p10add.picker, JSON.stringify(p10add));
  await page.click('.fm-group-settings[data-profile-subpage="add-member"] .profile-subpage-back-btn');
  await page.waitForSelector('.fm-gs-modal.fm-group-settings:not([hidden])', { timeout: 5000 });

  await page.click('.fm-gs-modal [data-fm-gs-nav="bots"]');
  await page.waitForSelector('.fm-group-settings[data-profile-subpage="bots"]', { timeout: 8000 });
  await page.click('.fm-group-settings[data-profile-subpage="bots"] [data-fm-gs-nav="add-bot"]');
  await page.waitForSelector('.fm-group-settings[data-profile-subpage="add-bot"]', { timeout: 8000 });
  await page.waitForFunction(() => document.querySelectorAll('.fm-group-settings .fm-gs-bot-pick').length === 2, undefined, { timeout: 8000 });
  await page.click('.fm-group-settings .fm-gs-bot-pick[data-fm-gs-bot-id="bot-default"]');
  const p10pick = await page.evaluate(() => {
    const sub = document.querySelector('.fm-group-settings[data-profile-subpage="add-bot"]');
    const input = sub.querySelector('.fm-gs-bot-display-input');
    const apply = sub.querySelector('[data-fm-gs-nav="apply-bot"]');
    return { inputDisabled: input.disabled, inputValue: input.value, applyDisabled: apply.disabled };
  });
  check('P10g 候选选中默认 Bot：群内显示名输入启用且留空（须显式填写）+ 申请键禁用',
    p10pick.inputDisabled === false && p10pick.inputValue === '' && p10pick.applyDisabled === true, JSON.stringify(p10pick));

  applyFail404 = true;
  await page.fill('.fm-group-settings .fm-gs-bot-display-input', 'Nebula 群助手');
  await page.waitForFunction(() => { const b = document.querySelector('.fm-group-settings [data-fm-gs-nav="apply-bot"]'); return b && b.disabled === false; }, undefined, { timeout: 5000 });
  await page.click('.fm-group-settings [data-fm-gs-nav="apply-bot"]');
  await page.waitForFunction(() => {
    const t = document.querySelector('.fm-modal-toast');
    return !!t && !t.hidden && (t.textContent || '').includes('服务端未就绪');
  }, undefined, { timeout: 6000 });
  const p10notready = await page.evaluate(() => ({
    stillOnAdd: !!document.querySelector('.fm-group-settings[data-profile-subpage="add-bot"]'),
    rowCount: document.querySelectorAll('.fm-group-settings .fm-gs-bot-row').length,
  }));
  check('P10h 申请 404（旧服务端）：单点提示「服务端未就绪」，不落本地待批准行、停在添加页',
    p10notready.stillOnAdd && p10notready.rowCount === 0, JSON.stringify(p10notready));
  applyFail404 = false;
  approveFailCode = 'not_group_admin';
  await page.click('.fm-group-settings [data-fm-gs-nav="apply-bot"]');
  await page.waitForFunction(() => {
    const sub = document.querySelector('.fm-group-settings[data-profile-subpage="bots"]');
    return !!sub && !!sub.querySelector('.fm-gs-bot-row[data-bot-id="bot-default"]');
  }, undefined, { timeout: 10000 });
  await page.waitForFunction(() => {
    const globalText = [...document.querySelectorAll('.nebflow-toast')].map((t) => t.textContent || '').join(' ')
      + ' ' + (document.querySelector('#canvas-notify-host')?.innerText || '');
    return globalText.includes('权限');
  }, undefined, { timeout: 6000 });
  const p10pending = await page.evaluate(() => {
    const row = document.querySelector('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-default"]');
    const applyBtn = row.querySelector('.fm-gs-bot-approve');
    const removeBtn = row.querySelector('.fm-gs-bot-remove');
    const toastText = [...document.querySelectorAll('.nebflow-toast')].map((el) => el.textContent || '').join(' | ')
      + ' ' + (document.querySelector('#canvas-notify-host')?.innerText || '');
    return {
      name: row.querySelector('.fm-member-name') ? row.querySelector('.fm-member-name').textContent : '',
      pending: !!row.querySelector('.fm-role-tag-pending'),
      stateTag: row.querySelector('.fm-role-tag') ? row.querySelector('.fm-role-tag').textContent : '',
      hasApprove: !!applyBtn,
      approveRadius: applyBtn ? getComputedStyle(applyBtn).borderRadius : null,
      removeText: removeBtn ? removeBtn.textContent : '',
      removeRadius: removeBtn ? getComputedStyle(removeBtn).borderRadius : null,
      addEntry: !!document.querySelector('.fm-group-settings[data-profile-subpage="bots"] [data-fm-gs-nav="add-bot"]'),
      toast: toastText,
    };
  });
  const lastReq = APPLY_REQ[APPLY_REQ.length - 1] || null;
  const lastApprove = APPROVE_REQ[APPROVE_REQ.length - 1] || null;
  check('P10i 群主申请成功（201 pending）→ 自动批准调用发出且失败不吞（权限单点提示），群 Bot 页保留待批准行 + 请求体符合批 1 协议',
    p10pending.name === 'Nebula 群助手' && p10pending.pending && p10pending.stateTag === '待批准'
      && p10pending.hasApprove && p10pending.removeText === '拒绝' && p10pending.addEntry
      && lastReq && lastReq.gid === 'g-1'
      && lastReq.body.botId === 'bot-default' && lastReq.body.displayName === 'Nebula 群助手'
      && lastApprove && lastApprove.gid === 'g-1' && lastApprove.owner === SELF_ID && lastApprove.botId === 'bot-default'
      && (p10pending.toast || '').includes('权限'),
    JSON.stringify({ ...p10pending, lastReq, lastApprove }));
  check('P10j 批准 / 拒绝按钮圆角计算值 = 10px（.fm-group-settings button 单源；作者 12-14 裁定）',
    p10pending.approveRadius === '10px' && p10pending.removeRadius === '10px',
    JSON.stringify({ approve: p10pending.approveRadius, remove: p10pending.removeRadius }));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(150);
  const darkRadius = await page.evaluate(() => {
    const row = document.querySelector('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-default"]');
    const a = row ? row.querySelector('.fm-gs-bot-approve') : null;
    const r = row ? row.querySelector('.fm-gs-bot-remove') : null;
    return { approve: a ? getComputedStyle(a).borderRadius : null, remove: r ? getComputedStyle(r).borderRadius : null };
  });
  await page.emulateMedia({ colorScheme: 'light' });
  check('P10k 暗色下批准 / 拒绝按钮圆角计算值仍 = 10px', darkRadius.approve === '10px' && darkRadius.remove === '10px', JSON.stringify(darkRadius));

  // 自动批准失败留下的待批准行 → 清理失败注入后手动批准（沿用既有批准流）。
  approveFailCode = '';
  await page.click('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-default"] .fm-gs-bot-approve');
  await page.waitForFunction(() => {
    const row = document.querySelector('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-default"]');
    const tag = row ? row.querySelector('.fm-role-tag') : null;
    return !!row && !row.querySelector('.fm-gs-bot-approve') && !!tag && tag.textContent === '已批准';
  }, undefined, { timeout: 10000 });
  check('P10k2 群主手动批准待批准行：翻「已批准」、批准键退役', true);

  // 群主一键添加成功路径：申请后自动批准，名册直接就绪（无待批准态）。
  await page.click('.fm-group-settings[data-profile-subpage="bots"] [data-fm-gs-nav="add-bot"]');
  await page.waitForFunction(() => document.querySelectorAll('.fm-group-settings .fm-gs-bot-pick').length === 2, undefined, { timeout: 8000 });
  await page.click('.fm-group-settings .fm-gs-bot-pick[data-fm-gs-bot-id="bot-own-1"]');
  await page.waitForFunction(() => {
    const b = document.querySelector('.fm-group-settings [data-fm-gs-nav="apply-bot"]');
    return !!b && b.disabled === false;
  }, undefined, { timeout: 5000 });
  await page.click('.fm-group-settings [data-fm-gs-nav="apply-bot"]');
  await page.waitForFunction(() => {
    const t = document.querySelector('.fm-modal-toast');
    return !!t && !t.hidden && (t.textContent || '').includes('已添加并批准');
  }, undefined, { timeout: 8000 });
  await page.waitForFunction(() => {
    const sub = document.querySelector('.fm-group-settings[data-profile-subpage="bots"]');
    const row = sub && sub.querySelector('.fm-gs-bot-row[data-bot-id="bot-own-1"]');
    return !!row && !row.querySelector('.fm-role-tag-pending') && !!row.querySelector('.fm-role-tag');
  }, undefined, { timeout: 10000 });
  const p10ownerAuto = await page.evaluate(() => {
    const row = document.querySelector('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-own-1"]');
    const removeBtn = row ? row.querySelector('.fm-gs-bot-remove') : null;
    const toast = document.querySelector('.fm-modal-toast');
    return {
      name: row && row.querySelector('.fm-member-name') ? row.querySelector('.fm-member-name').textContent : '',
      pending: !!(row && row.querySelector('.fm-role-tag-pending')),
      stateTag: row && row.querySelector('.fm-role-tag') ? row.querySelector('.fm-role-tag').textContent : '',
      hasApprove: !!(row && row.querySelector('.fm-gs-bot-approve')),
      removeText: removeBtn ? removeBtn.textContent : '',
      toast: toast && !toast.hidden ? toast.textContent : '',
    };
  });
  const lastReqAuto = APPLY_REQ[APPLY_REQ.length - 1] || null;
  const lastApproveAuto = APPROVE_REQ[APPROVE_REQ.length - 1] || null;
  check('P10k3 群主一键添加成功：申请后自动批准（POST approve）→ 名册直落「已批准」、无待批 chip/批准键、提示「已添加并批准该 Bot」',
    p10ownerAuto.name === '速记助手' && !p10ownerAuto.pending && p10ownerAuto.stateTag === '已批准'
      && !p10ownerAuto.hasApprove && p10ownerAuto.removeText === '移出'
      && (p10ownerAuto.toast || '').includes('已添加并批准')
      && lastReqAuto && lastReqAuto.gid === 'g-1' && lastReqAuto.body.botId === 'bot-own-1'
      && lastApproveAuto && lastApproveAuto.gid === 'g-1' && lastApproveAuto.owner === SELF_ID && lastApproveAuto.botId === 'bot-own-1',
    JSON.stringify({ ...p10ownerAuto, lastReqAuto, lastApproveAuto }));

  // 空态 + 普通成员申请（g-3 普通成员 · 空名册）
  await page.click('.fm-group-settings[data-profile-subpage="bots"] .profile-subpage-back-btn');
  await page.waitForSelector('.fm-gs-modal.fm-group-settings:not([hidden])', { timeout: 5000 });
  await page.click('.fm-gs-modal .fm-gs-close');
  await page.waitForFunction(() => !document.querySelector('.fm-group-settings'), undefined, { timeout: 5000 });
  await page.evaluate(() => { const b = document.querySelector('#header .fm-modal-close'); if (b) b.click(); });
  await page.waitForFunction(() => !document.getElementById('fm-chat-overlay'), undefined, { timeout: 8000 });
  await page.click('.fm-conv-row[data-conversation-id="g-3"]');
  await page.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.click('.fm-gs-open');
  await page.waitForSelector('.fm-gs-modal.fm-group-settings', { timeout: 8000 });
  await page.waitForFunction(() => document.querySelectorAll('.fm-gs-modal .fm-gs-mem[data-user-id]').length === 2, undefined, { timeout: 10000 });
  await page.waitForFunction(() => {
    const n = document.querySelector('.fm-gs-modal [data-fm-gs-nav="bots"]');
    return !!n && !n.hidden && n.offsetParent !== null;
  }, undefined, { timeout: 10000 });
  const p10m = await page.evaluate(() => {
    const root = document.querySelector('.fm-gs-modal.fm-group-settings');
    const danger = root.querySelector('.profile-danger-btn') ? root.querySelector('.profile-danger-btn').textContent : '';
    const navVal = root.querySelector('[data-fm-gs-nav="bots"] .set-nav-val');
    return { danger, navVal: navVal ? navVal.textContent : '', members: root.querySelectorAll('.fm-gs-mem[data-user-id]').length };
  });
  check('P10l 普通成员主页：危险键=退出群聊 + 群 Bot 导航行可见（空名册值空）',
    p10m.danger === '退出群聊' && p10m.navVal === '' && p10m.members === 2, JSON.stringify(p10m));
  await page.click('.fm-gs-modal [data-fm-gs-nav="bots"]');
  await page.waitForSelector('.fm-group-settings[data-profile-subpage="bots"]', { timeout: 8000 });
  const p10empty = await page.evaluate(() => {
    const sub = document.querySelector('.fm-group-settings[data-profile-subpage="bots"]');
    const add = sub.querySelector('[data-fm-gs-nav="add-bot"]');
    const empty = sub.querySelector('.fm-gs-empty');
    return {
      emptyText: empty ? empty.textContent : '',
      hasHeading: !!sub.querySelector('.set-card-title, .fm-gs-title'),
      addVisible: !!add && add.offsetParent !== null,
      rows: sub.querySelectorAll('.fm-gs-bot-row').length,
    };
  });
  check('P10m 群 Bot 空态：说明一行「群里还没有 Bot」+ 添加入口可见、无空标题',
    (p10empty.emptyText || '').includes('群里还没有 Bot') && !p10empty.hasHeading && p10empty.addVisible && p10empty.rows === 0,
    JSON.stringify(p10empty));
  await page.click('.fm-group-settings[data-profile-subpage="bots"] [data-fm-gs-nav="add-bot"]');
  await page.waitForFunction(() => document.querySelectorAll('.fm-group-settings .fm-gs-bot-pick').length === 2, undefined, { timeout: 8000 });
  await page.click('.fm-group-settings .fm-gs-bot-pick[data-fm-gs-bot-id="bot-own-1"]');
  const p10own = await page.evaluate(() => {
    const sub = document.querySelector('.fm-group-settings[data-profile-subpage="add-bot"]');
    const input = sub.querySelector('.fm-gs-bot-display-input');
    const apply = sub.querySelector('[data-fm-gs-nav="apply-bot"]');
    return { value: input.value, disabled: input.disabled, applyDisabled: apply.disabled };
  });
  check('P10n 选中自定义 Bot：群内显示名预填自身名（可改）+ 申请键可用',
    p10own.value === '速记助手' && p10own.disabled === false && p10own.applyDisabled === false, JSON.stringify(p10own));
  const approveBeforeG3 = APPROVE_REQ.length;
  await page.click('.fm-group-settings [data-fm-gs-nav="apply-bot"]');
  await page.waitForFunction(() => {
    const sub = document.querySelector('.fm-group-settings[data-profile-subpage="bots"]');
    return !!sub && !!sub.querySelector('.fm-gs-bot-row[data-bot-id="bot-own-1"]');
  }, undefined, { timeout: 10000 });
  const p10memberPending = await page.evaluate(() => {
    const row = document.querySelector('.fm-group-settings .fm-gs-bot-row[data-bot-id="bot-own-1"]');
    const removeBtn = row.querySelector('.fm-gs-bot-remove');
    const toast = document.querySelector('.fm-modal-toast');
    return {
      name: row.querySelector('.fm-member-name') ? row.querySelector('.fm-member-name').textContent : '',
      pending: !!row.querySelector('.fm-role-tag-pending'),
      approve: !!row.querySelector('.fm-gs-bot-approve'),
      remove: removeBtn ? removeBtn.textContent : '',
      toast: toast && !toast.hidden ? toast.textContent : '',
    };
  });
  const lastReqG3 = APPLY_REQ[APPLY_REQ.length - 1] || null;
  check('P10o 普通成员申请成功：待批准行「速记助手」+ 无批准键（仅群主/管理员）+ 有移出键（创建者本人）+ 不自动批准（提示等待群主/管理员）',
    p10memberPending.name === '速记助手' && p10memberPending.pending && !p10memberPending.approve && p10memberPending.remove === '移出'
      && (p10memberPending.toast || '').includes('等待群主或管理员批准')
      && lastReqG3 && lastReqG3.gid === 'g-3' && APPROVE_REQ.length === approveBeforeG3,
    JSON.stringify({ ...p10memberPending, lastReqG3, approveCount: APPROVE_REQ.length, approveBeforeG3 }));

  // ── 零报错（白名单化已知噪声）────────────────────────────────────────────
  // 已知噪声（与本批代码无关，登记不判红）：
  //   · `Failed to load resource … 409/404` = 本 spec 故意打的错误响应（先答先得裁决
  //     / 旧服务端名册 404 面），浏览器对失败响应的固有 console 记录；
  //   · `resource load failed: <img> blob:…` = avatarRender 头像池（本地层 blob URL
  //     复用）在抽屉重建/关窗时的撤 maurice 竞态 —— 既有基建行为（本批改动面零
  //     createObjectURL；成员抽屉 rebuild 腿改前即存在），头像本身已验证渲染成功
  //    （P9a-P9d avatar=true）。
  const noise = [
    { re: /Failed to load resource.*409/, why: 'intentional already_answered 409' },
    { re: /Failed to load resource.*404/, why: 'intentional roster 404' },
    { re: /Failed to load resource.*403/, why: 'intentional auto-approve 403 not_group_admin' },
    { re: /resource load failed: <img> blob:/, why: 'avatar pool blob revocation (pre-existing)' },
  ];
  const realErrors = [];
  const noiseSeen = [];
  for (const e of consoleErrors) {
    const hit = noise.find((n) => n.re.test(e));
    if (hit) noiseSeen.push(hit.why);
    else realErrors.push(e);
  }
  check('每腿零 console error / 零 pageerror（白名单噪声之外）',
    realErrors.length === 0, realErrors.join(' | ') || `noise=${noiseSeen.length}`);

  // ── P5f 名册晚到自愈（批 3 验收修；独立页 = 不扰动主流程的名册竞速时序）──────
  // 场景（GBP-SCN-020 验收补）：群窗首帧渲染时成员名册未落定 ⇒ 答者 chip 缺名态；
  // 名册到达（applyGroupRoster 因果链）⇒ 已渲染问题卡的答者 chip **就地**有名，
  // 不必等答者行到达、零新增请求。
  {
    const { page: p2, context: ctx2 } = await newPage(browser);
    try {
      let releaseMembers;
      membersHold = new Promise((r) => { releaseMembers = r; });
      await p2.click('#messages-btn');
      await p2.waitForSelector('.fm-conv-row[data-conversation-id="g-1"]', { timeout: 10000 });
      await p2.click('.fm-conv-row[data-conversation-id="g-1"]');
      await p2.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 10000 });
      await p2.waitForSelector('.fm-msg[data-message-id="106"] .option-box[data-request-id="ask-1"]', { timeout: 15000 });

      const chipsBefore = await p2.evaluate(() => {
        const box = document.querySelector('.fm-msg[data-message-id="106"] .option-box[data-request-id="ask-1"]');
        const hasChip = (qid) => { const q = box && box.querySelector(`[data-question-id="${qid}"]`); return q ? !!q.querySelector('.fm-group-ask-answerer') : null; };
        return { q1: hasChip('q1'), q2: hasChip('q2') };
      });
      check('P5f-a 名册未到：答者 chip 缺席（identityOf 无名 ⇒ 不造假名/不造假头像）',
        chipsBefore.q1 === false && chipsBefore.q2 === false, JSON.stringify(chipsBefore));

      membersHold = null;
      releaseMembers();
      await p2.waitForFunction(() => {
        const box = document.querySelector('.fm-msg[data-message-id="106"] .option-box[data-request-id="ask-1"]');
        const nameOf = (qid) => { const q = box && box.querySelector(`[data-question-id="${qid}"]`); const c = q && q.querySelector('.fm-group-ask-answerer'); return c ? (c.textContent || '').trim() : null; };
        return nameOf('q1') === 'Mashiro' && nameOf('q2') === '林一舟';
      }, undefined, { timeout: 10000 }).catch(() => {});
      const chipsAfter = await p2.evaluate(() => {
        const box = document.querySelector('.fm-msg[data-message-id="106"] .option-box[data-request-id="ask-1"]');
        const nameOf = (qid) => { const q = box && box.querySelector(`[data-question-id="${qid}"]`); const c = q && q.querySelector('.fm-group-ask-answerer'); return c ? (c.textContent || '').trim() : null; };
        return { q1: nameOf('q1'), q2: nameOf('q2') };
      });
      check('P5f-b 名册到达：答者 chip 就地有名（Mashiro / 林一舟；不等答者行，零新增请求）',
        chipsAfter.q1 === 'Mashiro' && chipsAfter.q2 === '林一舟', JSON.stringify(chipsAfter));

      const realErrors2 = [];
      const noiseSeen2 = [];
      for (const e of consoleErrors) {
        const hit = noise.find((n) => n.re.test(e));
        if (hit) noiseSeen2.push(hit.why);
        else realErrors2.push(e);
      }
      check('P5f 页零 console error / 零 pageerror（白名单噪声之外）',
        realErrors2.length === 0, realErrors2.join(' | ') || `noise=${noiseSeen2.length}`);
    } finally {
      await ctx2.close();
    }
  }

  // ── 批2（台账 #5768，2026-12-22）：对象选项卡 / 卡脸 / uicard+mermaid 围栏 /
  //    群→Bot 原会话跳转 ──────────────────────────────────────────────────────
  {
    // newPage 助手 = 真 web 树 + route 桩 + init 脚本 + 启动等待（P5f 同款二页范式）。
    const { page: p2, context: ctx2 } = await newPage(browser);
    try {
      // 批2 语料（开群前推入 ⇒ 冷路径拉全量）：对象选项 ask + 卡行 + uicard/mermaid 围栏文本。
      MESSAGES['g-1'].push(
        { id: 120, senderId: 'u-kai', kind: 'ask', createdAt: iso(T0 - 120e3), attachments: [], senderBot: BOT_HONGSHU,
          body: JSON.stringify({
            requestId: 'ask-5',
            questions: [
              { id: 'q1', question: '主视觉走哪个方向？', multiple: false, options: [
                { label: '活力橙', description: '高饱和暖色，突出「一键部署」', preview: { type: 'swatch', colors: ['#e07b39', '#f0a868'] } },
                { label: '科技蓝', description: '冷色稳重，突出「团队协作」', preview: { type: 'swatch', colors: ['#4a90d9', '#9ec5ee'] } },
              ] },
            ],
          }) },
        { id: 121, senderId: 'u-kai', kind: 'card', body: '发布会数据看板', createdAt: iso(T0 - 100e3),
          attachments: [{ id: 'att-card-1', name: 'board.html', state: 'ready' }], senderBot: BOT_HONGSHU },
        { id: 122, senderId: 'u-kai', kind: 'text', createdAt: iso(T0 - 80e3), attachments: [],
          body: '流程也放一份：\n\n```uicard\n{"type":"flow-v","steps":[{"t":"需求评审"},{"t":"视觉设计"}]}\n```\n\n```mermaid\ngraph TD; A-->B;\n```' },
      );
      await p2.click('#messages-btn');
      await p2.waitForSelector('.fm-conv-row[data-conversation-id="g-1"]', { timeout: 10000 });
      await p2.click('.fm-conv-row[data-conversation-id="g-1"]');
      await p2.waitForSelector('.fm-msg[data-message-id="120"] .option-box[data-request-id="ask-5"]', { timeout: 10000 });

      // B1 对象选项卡（批2 #5768）：description + swatch 预览 + radio 语义。
      const b1 = await p2.evaluate(() => {
        const q = document.querySelector('.fm-msg[data-message-id="120"] [data-question-id="q1"]');
        if (!q) return { ok: false };
        const btns = [...q.querySelectorAll('.option-btn')];
        const first = btns[0];
        return {
          ok: true,
          desc: first ? ((first.querySelector('.option-desc') || {}).textContent || null) : null,
          swatch: !!(first && first.querySelector('.option-preview .preview-swatch')),
          previewCount: q.querySelectorAll('.option-preview').length,
          role: first ? first.getAttribute('role') : null,
          aria0: first ? first.getAttribute('aria-checked') : null,
        };
      });
      check('B1 对象选项卡还原 askuser 体验：description 渲染 + swatch 预览 + radio 语义（批2 #5768）',
        b1.ok && (b1.desc || '').includes('高饱和暖色') && b1.swatch && b1.previewCount === 2 && b1.role === 'radio' && b1.aria0 === 'false',
        JSON.stringify(b1));

      // B2 卡脸（批2 #5768）：标题行 + 沙箱 iframe + is-ready；files 槽零重复文件卡。
      await p2.waitForSelector('.fm-msg[data-message-id="121"] .fm-group-card.is-ready iframe[data-nf-card-id]', { timeout: 15000 }).catch(() => {});
      const b2 = await p2.evaluate(() => {
        const row = document.querySelector('.fm-msg[data-message-id="121"]');
        const card = row && row.querySelector('.fm-group-card');
        return {
          card: !!card,
          title: card ? ((card.querySelector('.fm-group-card-title') || {}).textContent || null) : null,
          iframe: !!(card && card.querySelector('iframe[data-nf-card-id]')),
          ready: !!(card && card.classList.contains('is-ready')),
          fileCardDup: !!(row && row.querySelector('.fm-att')),
        };
      });
      check('B2 Card 富产物出群行：卡脸标题 + 沙箱 iframe 渲染 + is-ready；files 槽零重复（批2 #5768）',
        b2.card && b2.title === '发布会数据看板' && b2.iframe && b2.ready && !b2.fileCardDup, JSON.stringify(b2));

      // B3 uicard / mermaid 围栏在群消息行内渲染（fmTextNode markdown 安全档即含两闸；
      // uicard 节点类族 = nf-uicard-*（uicard.js 渲染单点），flow 步进格 = .nf-uicard-step）。
      const b3 = await p2.evaluate(() => {
        const row = document.querySelector('.fm-msg[data-message-id="122"]');
        return { uicard: !!(row && row.querySelector('.nf-uicard-step')), mermaid: !!(row && row.querySelector('.nf-mermaid')) };
      });
      check('B3 uicard / mermaid 围栏在群消息行内渲染（卡节点 + 图占位）', b3.uicard && b3.mermaid, JSON.stringify(b3));

      // B4 群 → Bot 原会话跳转钮：绑定群可见（title 带会话名）。窗头在主窗形态挂
      // #header（.fm-main-head）、弹窗形态挂 .fm-modal-header ⇒ 判据用按钮自身类。
      await p2.waitForSelector('.fm-bot-jump:not([hidden])', { timeout: 10000 }).catch(() => {});
      const b4 = await p2.evaluate(() => {
        const btn = document.querySelector('.fm-bot-jump');
        return { present: !!btn, hidden: btn ? btn.hidden : null, title: btn ? btn.title : null };
      });
      check('B4 群→Bot 跳转钮：绑定群可见（title 带会话名）',
        b4.present && b4.hidden === false && (b4.title || '').includes('小红薯'), JSON.stringify(b4));

      // B5 点击跳转 ⇒ 主会话切到 bot-sess-bot-1（#main session-kind=bot）。
      // JS 派发 click：消息流卡 iframe 与窗头钮存在命中点重叠的几何（Playwright 物理
      // click 会落进 iframe），本断言面 = onclick 语义（openSessionInMainWindow）。
      await p2.evaluate(() => { const b = document.querySelector('.fm-bot-jump'); if (b) b.click(); });
      await p2.waitForFunction(async () => {
        const s = (await import('/js/state.js')).default;
        return s.activeSessionId === 'bot-sess-bot-1';
      }, undefined, { timeout: 10000 }).catch(() => {});
      const b5 = await p2.evaluate(async () => {
        const s = (await import('/js/state.js')).default;
        return { active: s.activeSessionId, kind: (document.getElementById('main') || {}).dataset ? document.getElementById('main').dataset.sessionKind || null : null };
      });
      check('B5 点击跳转 ⇒ 主会话切到 bot-sess-bot-1（#main session-kind=bot）',
        b5.active === 'bot-sess-bot-1' && b5.kind === 'bot', JSON.stringify(b5));

      // B6 未绑定群（g-2）⇒ 跳转钮隐藏（判据单点零假入口）。先关窗再开 g-2（P9' 同款关窗腿）。
      await p2.evaluate(() => { const b = document.querySelector('#header .fm-modal-close'); if (b) b.click(); });
      await p2.waitForFunction(() => !document.getElementById('fm-chat-overlay'), undefined, { timeout: 8000 });
      await p2.click('.fm-conv-row[data-conversation-id="g-2"]');
      await p2.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 10000 });
      await p2.waitForTimeout(400);
      const b6 = await p2.evaluate(() => {
        const btn = document.querySelector('.fm-bot-jump');
        return { present: !!btn, hidden: btn ? btn.hidden : null };
      });
      check('B6 未绑定群（g-2）⇒ 跳转钮隐藏（判据单点零假入口）', !b6.present || b6.hidden === true, JSON.stringify(b6));

      const noise2 = [
        { re: /Failed to load resource.*409/, why: 'intentional already_answered 409' },
        { re: /Failed to load resource.*404/, why: 'intentional roster 404' },
        { re: /Failed to load resource.*403/, why: 'intentional auto-approve 403 not_group_admin' },
        { re: /resource load failed: <img> blob:/, why: 'avatar pool blob revocation (pre-existing)' },
        { re: /favicon/, why: 'favicon 桩缺席' },
      ];
      const realErrors2 = [];
      const noiseSeen2 = [];
      for (const e of consoleErrors) {
        const hit = noise2.find((n) => n.re.test(e));
        if (hit) noiseSeen2.push(hit.why);
        else realErrors2.push(e);
      }
      check('B7 批2 页零 console error / 零 pageerror（白名单噪声之外）',
        realErrors2.length === 0, realErrors2.join(' | ') || `noise=${noiseSeen2.length}`);
    } finally {
      await ctx2.close();
    }
  }
} catch (err) {
  failed++;
  console.log(`FAIL  spec aborted — ${err && err.message}`);
} finally {
  await context.close();
  await browser.close();
  const srvClosed = new Promise((resolve) => originServer.close(() => resolve()));
  console.log(`\ngroup-bot-web: ${passed}/${passed + failed} passed`);
  await srvClosed;
  process.exit(failed === 0 ? 0 : 1);
}
