// temp-bound-session-visibility.spec.mjs — 临时会话可见性判据（台账 #5868）。
//
// 作者 2026-12-22 17:54 口径逐字：「它不是绑定会话 资料页的那个只是创建按钮
//  可以创建多个的 它显示就是跟正常 temp 一样 修可见性就行」。
//
// 被钉行为（两处修动的回归面）：
//   F1 messages.js isTempSessionListVisible —— 只藏 doc 绑定（文档内嵌问档，
//      BTS-SCN-007 语义不变）；bot 绑定 temp（Bot 资料页「创建动态头像」旧批产物，
//      如现场会话 b68e8f3c-…）与普通 temp 同一条可见性判据出列表，可点开继续聊。
//   F2 botMode.js openBotAvatarDesignSession —— 按钮只是创建按钮：每次点击新建
//      （不再复用旧绑定会话），POST /api/sessions 不再带 boundTarget；新建会话
//      天然可见，多个并存互不覆盖。
//
// 装置 = 仓内既有零端口夹具 scripts/lib/visual-harness.mjs（page.route 从磁盘喂
// src/main/resources/web，/api/* 走桩；不起服务、不碰宿主实例 :6138、不跑 sbt）。
// 判据全打在真 DOM 与产品装配路径上（sessionList 帧 → messages.renderList；
// contacts 资料卡钮 → openBotProfileModal → .bot-profile-avatar-temp-btn）。
//
// 用法：node tests/temp-bound-session-visibility.spec.mjs

import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let checks = 0;
function ok(name, cond, detail) {
  if (!cond) {
    console.error(`FAIL ${name} :: ${detail}`);
    throw new Error(name);
  }
  checks++;
  console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
}

const OPEN_CONFIG = { llm: { providers: {} }, features: { friends: true, bot: true } };

/** Chromium 环境性噪音豁免：`ResizeObserver loop completed with undelivered
 *  notifications` 是浏览器渲染帧内布局抖动的既知告警（console error，非产品
 *  未捕获异常，创建假壳→真会话迁移的当口可触发）。只豁免该条，其余零容忍。 */
const BENIGN_ERROR_PATTERNS = [/ResizeObserver loop completed with undelivered notifications/];
function fatalErrors(errors) {
  return (errors || []).filter((e) => !BENIGN_ERROR_PATTERNS.some((re) => re.test(String(e))));
}

const BOT_PATTERN = ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'];
const BOT = {
  id: 'b1',
  name: '邮件小助手',
  avatar: { color: '#8b5cf6', pattern: BOT_PATTERN },
  intro: '只回答日程相关问题',
  plugins: [],
  modelRef: null,
  sessionId: 'bot-sess-b1',
  createdAt: 1764600000000,
  updatedAt: 1764600000000,
};
const FRIEND1 = { userId: 'u-1', neblinkId: 'f1', name: 'Alice', avatarUrl: '', remark: null, since: '2026-12-01T00:00:00Z' };

const TS = 1764590000000;
/** 会话清单：主会话 + bot 会话 + 普通 temp + bot 绑定 temp（旧批产物形态，等价
 *  现场 b68e8f3c：sessionKind=temp + boundTarget{type:"bot"}）+ doc 绑定 temp。 */
const SESSIONS = [
  { id: 'main-1', name: 'Nebula', agentName: 'Nebula' },
  { id: 'bot-sess-b1', name: '邮件小助手', sessionKind: 'bot', lastPreview: '好的，明天 9 点', lastMessageAt: TS },
  { id: 'temp-plain', name: '临时会话', sessionKind: 'temp', lastPreview: '一问一答', lastMessageAt: TS - 1000 },
  {
    id: 'temp-bot-bound', name: '设计 · 邮件小助手', sessionKind: 'temp', lastPreview: '好的，我先读 pet-creator…', lastMessageAt: TS - 2000,
    boundTarget: { type: 'bot', ref: 'b1', device: null, name: '邮件小助手', anchor: { field: 'pet' }, params: { botTask: 'pet-design' } },
  },
  {
    id: 'temp-doc-bound', name: '问 · guide.md', sessionKind: 'temp', lastPreview: '这份文档讲了什么？', lastMessageAt: TS - 3000,
    boundTarget: { type: 'doc', ref: 'D:/docs/guide.md', device: null, name: 'guide.md', anchor: null, params: { contextMode: 'structure' } },
  },
];

const API_STUBS = {
  '/api/neblink/status': {
    body: { loggedIn: true, relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] },
  },
  '/api/conversations': {
    body: [{ conversationId: 'c1', friend: FRIEND1, lastMessage: { id: 9, senderId: 'u-1', kind: 'text', body: 'hi', createdAt: '2026-12-02T00:00:00Z' }, unreadCount: 0 }],
  },
  '/api/friends': { body: { friends: [FRIEND1], incoming: [], outgoing: [] } },
  '/api/groups': { body: [] },
  '/api/groups/invites': { body: { incoming: [] } },
  '/api/plugins': { body: { plugins: [], rejected: [] } },
  '/api/models': { body: { models: [] } },
  '/api/bots': { body: { bots: [BOT] } },
};

async function openPanel(page, panel) {
  const btn = panel === 'contacts' ? '#contacts-btn' : '#messages-btn';
  const sel = panel === 'contacts' ? '#panel-contacts' : '#panel-messages';
  const body = panel === 'contacts' ? '#fm-contacts-body' : '#fm-conversations';
  // 幂等：面板已 active 时再点按钮是「切换关闭」而非打开（创建后 contacts 仍在前台）。
  const alreadyActive = await page.evaluate((s) => !!document.querySelector(s + '.active'), sel);
  if (!alreadyActive) {
    await page.click(btn);
    await page.waitForFunction((s) => !!document.querySelector(s + '.active'), sel, { timeout: 15000 });
  }
  await page.waitForFunction((s) => !!document.querySelector(s), body, { timeout: 15000 });
  await settle(page, 400);
}

/** 会话列表帧重放（产品路径：WS sessionList → 侧栏 + 消息页 renderList）。 */
async function pushSessions(session, sessions) {
  await session.frame({
    type: 'sessionList', sessionId: 'main-1', activeId: 'main-1', folders: [], sessions,
  });
  await settle(session.page, 400);
}

const loaded = loadPlaywright();
const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
let failures = 0;

try {
  // ══════════════════════════════════════════════════════════════════════
  // A 组 = 列表可见性（F1）：bot 绑定 temp 出列表、可点开；doc 绑定仍隐藏
  // ══════════════════════════════════════════════════════════════════════
  const a = await createSession(browser, { width: 1280, height: 900, colorScheme: 'light', locale: 'zh-CN', apiStubs: API_STUBS });
  await a.boot({ sessionId: 'main-1', sessions: SESSIONS, config: OPEN_CONFIG, messages: [] });
  await pushSessions(a, SESSIONS);
  await openPanel(a.page, 'messages');
  await a.page.waitForFunction(() => document.querySelectorAll('.bot-conv-row').length >= 3, null, { timeout: 15000 });

  const readRow = (sel) => a.page.evaluate((s) => {
    const row = document.querySelector(s);
    if (!row) return null;
    return { id: row.dataset.sessionId || '', kind: row.dataset.sessionKind || '', name: row.querySelector('.bot-conv-name')?.textContent || '' };
  }, sel);

  const botBoundRow = await readRow('.bot-conv-row[data-session-id="temp-bot-bound"]');
  ok('A1 bot 绑定 temp 出列表（旧批产物 b68e8f3c 同形态：temp+boundTarget{bot}）',
    !!botBoundRow && botBoundRow.kind === 'temp' && (botBoundRow.name || '').includes('设计 · 邮件小助手'),
    JSON.stringify(botBoundRow));
  ok('A2 doc 绑定 temp 仍隐藏（文档内嵌问档语义不变）',
    await a.page.locator('.bot-conv-row[data-session-id="temp-doc-bound"]').count() === 0,
    `count=${await a.page.locator('.bot-conv-row[data-session-id="temp-doc-bound"]').count()}`);
  const plainRow = await readRow('.bot-conv-row[data-session-id="temp-plain"]');
  ok('A3 不误伤：普通 temp 行照常在列', !!plainRow && plainRow.kind === 'temp', JSON.stringify(plainRow));

  await a.page.click('.bot-conv-row[data-session-id="temp-bot-bound"]');
  await a.page.waitForFunction(() => document.getElementById('main')?.dataset.sessionKind === 'temp', null, { timeout: 8000 });
  const opened = await a.page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    return { active: st.activeSessionId, kind: document.getElementById('main')?.dataset.sessionKind ?? null };
  });
  ok('A4 bot 绑定 temp 可点开继续聊（activeSessionId 迁移 + 会话类型标 temp）',
    opened.active === 'temp-bot-bound' && opened.kind === 'temp', JSON.stringify(opened));
  ok('A5 页面无 JS 异常（A 组）', fatalErrors(a.errors).length === 0, fatalErrors(a.errors).join('; '));
  await a.close();

  // ══════════════════════════════════════════════════════════════════════
  // B 组 = 创建路径（F2）：资料页按钮=纯创建；不带 boundTarget；可多个并存
  // ══════════════════════════════════════════════════════════════════════
  const b = await createSession(browser, { width: 1280, height: 900, colorScheme: 'light', locale: 'zh-CN', apiStubs: API_STUBS });
  const posts = [];
  const createdMetas = [];
  await b.page.route('**/api/sessions', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      posts.push(body);
      const meta = {
        id: `design-new-${posts.length}`,
        name: body.name || '新对话',
        sessionKind: body.sessionKind || null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      createdMetas.push(meta);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(meta) });
    }
    // GET = 真源回写（refreshSessionPreviews）：基础清单 + 桩已落成的创建产物。
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [...SESSIONS, ...createdMetas] }) });
  });
  await b.boot({ sessionId: 'main-1', sessions: SESSIONS, config: OPEN_CONFIG, messages: [] });
  await pushSessions(b, SESSIONS);
  await b.page.evaluate(async () => {
    const bot = await import('/js/botMode.js');
    bot.setCachedBots([{ id: 'b1', name: '邮件小助手', sessionId: 'bot-sess-b1', avatar: { pattern: ['0111110','1000001','1010101','1000001','1011101','1000001','0111110'] } }]);
  });

  /** 产品路径开资料卡：联系人页 bot 行头像（资料卡钮）→ openBotProfileModal。 */
  async function openProfileAndCreate(page) {
    await openPanel(page, 'contacts');
    await page.waitForFunction(() => !!document.querySelector('.fm-bot-row[data-bot-id="b1"]'), null, { timeout: 15000 });
    await page.click('.fm-bot-row[data-bot-id="b1"] .bot-avatar-clickable');
    await page.waitForFunction(() => !!document.querySelector('.bot-modal-backdrop .bot-profile-avatar-temp-btn'), null, { timeout: 8000 });
    await page.click('.bot-modal-backdrop .bot-profile-avatar-temp-btn');
  }

  await openProfileAndCreate(b.page);
  for (let i = 0; i < 80 && posts.length === 0; i++) await sleep(100);
  ok('B1 点击创建：POST /api/sessions 恰 1 次，sessionKind=temp',
    posts.length === 1 && posts[0].sessionKind === 'temp', JSON.stringify(posts));
  ok('B2 创建体不再带 boundTarget（会话从创建起就是普通 temp）',
    posts.length === 1 && !('boundTarget' in posts[0]), JSON.stringify(Object.keys(posts[0] || {})));
  ok('B3 会话名「设计 · <Bot 名>」仍在创建体上',
    posts.length === 1 && posts[0].name === '设计 · 邮件小助手', `name=${posts[0]?.name}`);
  await b.page.waitForFunction(() => {
    const stReady = document.getElementById('main')?.dataset.sessionKind === 'temp';
    return stReady;
  }, null, { timeout: 8000 });
  const afterCreate1 = await b.page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    return {
      active: st.activeSessionId,
      kind: document.getElementById('main')?.dataset.sessionKind ?? null,
      draft: document.getElementById('input')?.value || '',
      modalGone: !document.querySelector('.bot-modal-backdrop'),
    };
  });
  ok('B4 创建即进入新会话（非复用旧绑定会话）+ 资料卡收起 + 意图草稿预填',
    afterCreate1.active === 'design-new-1' && afterCreate1.kind === 'temp'
      && afterCreate1.modalGone === true && afterCreate1.draft.includes('目标 Bot：邮件小助手'),
    JSON.stringify(afterCreate1));
  await pushSessions(b, [...SESSIONS, ...createdMetas]);
  ok('B5 新建会话天然出列表（与旧 bot 绑定行并存）',
    await b.page.locator('.bot-conv-row[data-session-id="design-new-1"]').count() === 1
      && await b.page.locator('.bot-conv-row[data-session-id="temp-bot-bound"]').count() === 1,
    `new=${await b.page.locator('.bot-conv-row[data-session-id="design-new-1"]').count()} legacy=${await b.page.locator('.bot-conv-row[data-session-id="temp-bot-bound"]').count()}`);

  await openProfileAndCreate(b.page);
  for (let i = 0; i < 80 && posts.length < 2; i++) await sleep(100);
  const afterCreate2 = await b.page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    return { active: st.activeSessionId };
  });
  ok('B6 再点再建（按钮=纯创建，不复用）：两次 POST、各不带 boundTarget、active 落第二个新会话',
    posts.length === 2 && afterCreate2.active === 'design-new-2'
      && !('boundTarget' in posts[0]) && !('boundTarget' in posts[1]),
    JSON.stringify({ posts: posts.length, active: afterCreate2.active, keys: posts.map((p) => Object.keys(p)) }));
  await pushSessions(b, [...SESSIONS, ...createdMetas]);
  const tempRowCount = await b.page.locator('.bot-conv-row[data-session-kind="temp"]').count();
  ok('B7 多个并存互不覆盖：temp 行 = 普通 + 旧 bot 绑定 + 两个新建',
    tempRowCount === 4
      && await b.page.locator('.bot-conv-row[data-session-id="design-new-1"]').count() === 1
      && await b.page.locator('.bot-conv-row[data-session-id="design-new-2"]').count() === 1,
    `tempRows=${tempRowCount}`);
  ok('B8 doc 绑定 temp 在创建后仍隐藏',
    await b.page.locator('.bot-conv-row[data-session-id="temp-doc-bound"]').count() === 0,
    `count=${await b.page.locator('.bot-conv-row[data-session-id="temp-doc-bound"]').count()}`);
  ok('B9 页面无 JS 异常（B 组）', fatalErrors(b.errors).length === 0, fatalErrors(b.errors).join('; '));
  await b.close();
} catch (e) {
  failures++;
  console.error(`temp-bound-session-visibility: FAIL — ${e.message}`);
} finally {
  await browser.close();
}

if (failures) {
  process.exitCode = 1;
} else {
  console.log(`temp-bound-session-visibility: ${checks} assertions passed (bot-bound temp visible + openable, doc-bound still hidden, create button = pure create without boundTarget)`);
}
