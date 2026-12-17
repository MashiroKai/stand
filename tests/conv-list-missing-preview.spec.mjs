// conv-list-missing-preview.spec.mjs — #5161 消息列表会话隐身回归
//
// 症状：会话在索引/文件/history 接口全部健在，但 `GET /api/sessions` 没补出
// `lastPreview` / `lastMessageAt` 的 bot/temp 会话在消息列表里整条消失——
// `getBotAndTempSessions()` 旧判据要求 `lastMessageAt || lastPreview || unread > 0`，
// 且 `writeBotSessionsSnapshot` 用同一条件把它们从缓存快照里也滤掉。
//
// 判据：后端没带预览（例如缺 .ui.json 或预览补全失败）的 bot/temp 会话也必须
// 出列表行（名字 + 摘要回落文案 + 按 updatedAt 排序），并且进入持久化快照。
//
// 装置 = 仓内零端口夹具 `scripts/lib/visual-harness.mjs`（不起服务、不碰宿主实例）：
// page.route 从磁盘喂 src/main/resources/web，/api/* 走桩，WS 帧走真实 ws.js 分发。
//
// 负控（必须让 A 组变红）：把 messages.js 的 getBotAndTempSessions 判据改回
// `&& (s.lastMessageAt || s.lastPreview || getBotSessionUnreadCount(s.id) > 0)`
// ⇒ 两条无预览会话行消失，A1/A2 红。
//
// 用法：node tests/conv-list-missing-preview.spec.mjs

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

/** `features.bot` 缺席 = 默认开放（与 bot-release-hide 同口径）。 */
const OPEN_CONFIG = { llm: { providers: {} }, features: { friends: true } };

const T_PREVIEW = 1764600100000;
const T_TEMP_NO_PREVIEW = 1764600200000;
const T_BOT_NO_PREVIEW = 1764600300000;

/** 模拟真实故障响应：两条 bot/temp 会话既无 lastPreview 也无 lastMessageAt（只有 updatedAt）。 */
const SESSIONS = [
  { id: 'main-1', name: 'Nebula', agentName: 'Nebula', updatedAt: T_PREVIEW - 60000 },
  { id: 'bot-no-preview', name: '无预览的 Bot', sessionKind: 'bot', updatedAt: T_BOT_NO_PREVIEW },
  { id: 'temp-no-preview', name: '无预览的临时会话', sessionKind: 'temp', updatedAt: T_TEMP_NO_PREVIEW },
  {
    id: 'temp-with-preview',
    name: '有预览的临时会话',
    sessionKind: 'temp',
    lastPreview: '已有预览',
    lastMessageAt: T_PREVIEW,
    updatedAt: T_PREVIEW,
  },
];

const API_STUBS = {
  '/api/neblink/status': {
    body: { loggedIn: true, relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] },
  },
  '/api/conversations': { body: [] },
  '/api/friends': { body: { friends: [], incoming: [], outgoing: [] } },
  '/api/groups': { body: [] },
  '/api/groups/invites': { body: { incoming: [] } },
  '/api/plugins': { body: { plugins: [], rejected: [] } },
  '/api/models': { body: { models: [] } },
  '/api/bots': { body: { bots: [] } },
  // 后端列表响应：无预览会话保持无预览字段（就是本次 bug 的真实响应形状）。
  '/api/sessions': { body: { sessions: SESSIONS, activeId: 'main-1' } },
};

async function readRows(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('#fm-conversations .bot-conv-row')].map((r) => ({
      id: r.dataset.sessionId,
      name: (r.querySelector('.bot-conv-name') || {}).textContent || '',
      sub: (r.querySelector('.bot-conv-sub') || {}).textContent || '',
    }))
  );
}

async function readSnapshotIds(page) {
  return page.evaluate(() => {
    const ids = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.endsWith('_bot_sessions_cache')) continue;
      try {
        const raw = JSON.parse(localStorage.getItem(k) || 'null');
        if (raw && Array.isArray(raw.sessions)) ids.push(...raw.sessions.map((s) => s && s.id).filter(Boolean));
      } catch { /* ignore */ }
    }
    return ids;
  });
}

const loaded = loadPlaywright();
const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
let failures = 0;

try {
  const session = await createSession(browser, {
    width: 1280,
    height: 900,
    colorScheme: 'light',
    locale: 'zh-CN',
    apiStubs: API_STUBS,
  });
  await session.boot({ sessionId: 'main-1', sessions: SESSIONS, config: OPEN_CONFIG, messages: [] });

  await session.page.click('#messages-btn');
  await session.page.waitForFunction(() => !!document.querySelector('#panel-messages.active'), null, { timeout: 15000 });
  await session.page.waitForFunction(
    () => document.querySelectorAll('#fm-conversations .bot-conv-row').length >= 3,
    null,
    { timeout: 15000 }
  );
  // 等预览补全腿（/api/sessions GET）落地后再读一遍（旧代码此时仍会把无预览行滤掉）。
  await sleep(600);
  await settle(session.page, 200);

  const rows = await readRows(session.page);
  const byId = new Map(rows.map((r) => [r.id, r]));

  ok(
    'A1 无预览 Bot 会话仍出列表行（名字 + 回落摘要非空）',
    byId.has('bot-no-preview') &&
      byId.get('bot-no-preview').name === '无预览的 Bot' &&
      byId.get('bot-no-preview').sub.trim().length > 0,
    JSON.stringify(byId.get('bot-no-preview'))
  );
  ok(
    'A2 无预览临时会话仍出列表行（名字 + 回落摘要非空）',
    byId.has('temp-no-preview') &&
      byId.get('temp-no-preview').name === '无预览的临时会话' &&
      byId.get('temp-no-preview').sub.trim().length > 0,
    JSON.stringify(byId.get('temp-no-preview'))
  );
  ok(
    'A3 有预览会话行保持原样（回归不误伤）',
    byId.has('temp-with-preview') && byId.get('temp-with-preview').sub.includes('已有预览'),
    JSON.stringify(byId.get('temp-with-preview'))
  );
  ok(
    'A4 无预览会话按 updatedAt 排序（新→旧）',
    rows.length === 3 &&
      rows[0].id === 'bot-no-preview' &&
      rows[1].id === 'temp-no-preview' &&
      rows[2].id === 'temp-with-preview',
    JSON.stringify(rows.map((r) => r.id))
  );

  const snapIds = await readSnapshotIds(session.page);
  ok(
    'A5 持久化快照同样保留无预览会话（写快照不再按预览过滤）',
    snapIds.includes('bot-no-preview') && snapIds.includes('temp-no-preview'),
    JSON.stringify(snapIds)
  );
  ok('A6 页面无 JS 异常', session.errors.length === 0, session.errors.join('; '));

  await session.close();
} catch (e) {
  failures++;
  console.error(`conv-list-missing-preview: FAIL — ${e.message}`);
} finally {
  await browser.close();
}

if (failures) {
  console.error(`conv-list-missing-preview: ${checks} passed, ${failures} failed`);
  process.exit(1);
}
console.log(`conv-list-missing-preview: ${checks} passed, 0 failed`);
