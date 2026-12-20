// temp-draft-list-state.spec.mjs — 临时会话草稿入消息列表 + 消息列表选中态（桌面/手机）
//
// 任务一（作者 2026-12-19 16:27）：「创建的临时会话，从输入有草稿开始，就应该在消息列表显示」
//   A 草稿非空 ⇒ 临时会话行立即出现在消息列表（POST /api/sessions 仍挂起时也出现，不依赖响应）；
//     无正式标题 ⇒ 标题 = 草稿首行截断；有正式标题（sessionRenamed）⇒ 换正式标题；
//     清空草稿且无正式标题、无消息 ⇒ 行从列表消失（回「未创建」观感）；发首条消息 ⇒ 常驻；
//     刷新后与本地草稿/已存会话一致（草稿仍显示草稿标题；有消息仍常驻）。
//   B 任务二（作者 2026-12-19 16:29）：「侧边栏的消息列表，应该要有选中态的显示，就是较深一点的灰色就行」
//     C 选中/非选中/hover 三态底色互不相同（亮/暗 × 1440/390 四组合），选中底 = --ds-row-active，
//       无内阴影/无边框装饰，行高/圆角不变；
//     D 点击切换、键盘上下（选中随焦点切换）、从别处跳转（openBotSession / openConversation）
//       选中态同步且无双选中（会话窗开着时仅会话行选中，否则仅 activeSessionId 行选中）。
//
// 用法：node tests/temp-draft-list-state.spec.mjs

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
const NOW = 1766100000000;

const FRIEND = { userId: 'u-kai', neblinkId: 'kai', name: 'Kai', avatarUrl: '' };
const BOT = {
  id: 'bot-spider', name: 'Spider', intro: 'helper', sessionId: 'bot-sess-spider',
  avatar: { color: '#ef4444', pattern: [] }, isDefault: true, projectIds: [], plugins: [], updatedAt: NOW - 60000,
};
const BASE_SESSIONS = [
  { id: 'main-1', name: 'Nebula', agentName: 'Nebula', updatedAt: NOW - 300000 },
  {
    id: 'bot-sess-spider', name: 'Spider', sessionKind: 'bot', botId: 'bot-spider',
    lastPreview: 'hi there', lastMessageAt: NOW - 60000, updatedAt: NOW - 60000,
  },
  {
    id: 'temp-named', name: '已命名的临时对话', sessionKind: 'temp',
    lastPreview: '临时对话预览', lastMessageAt: NOW - 120000, updatedAt: NOW - 120000,
  },
];
const CONVERSATIONS = [
  {
    conversationId: 'g-1', kind: 'group', title: 'Stand 视觉群', memberCount: 3, myRole: 'owner',
    members: [{ userId: 'u-kai', name: 'Kai' }],
    lastMessage: { id: 201, senderId: 'u-kai', senderName: 'Kai', kind: 'text', body: '群消息', createdAt: Math.floor(NOW / 1000) - 200 },
    unreadCount: 0,
  },
  {
    conversationId: 'c-kai', friend: FRIEND,
    lastMessage: { id: 202, senderId: 'u-kai', kind: 'text', body: '好友消息', createdAt: Math.floor(NOW / 1000) - 240 },
    unreadCount: 0,
  },
];

function baseStubs({ bots = [BOT], conversations = [] } = {}) {
  return {
    '/api/neblink/status': { body: { loggedIn: true, relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] } },
    '/api/projects': { body: { projects: [] } },
    '/api/plugins': { body: { plugins: [], rejected: [] } },
    '/api/models': { body: { models: [] } },
    '/api/bots': { body: { bots } },
    '/api/onboarding/v2': { body: { state: 'done', configured: true, profileSaved: true } },
    '/api/friends': { body: { friends: [], incoming: [], outgoing: [] } },
    '/api/conversations': { body: conversations },
    '/api/groups': { body: [] },
    '/api/groups/invites': { body: { incoming: [] } },
    '/api/event-tasks': { body: { tasks: [] } },
    '/api/subagent-tasks': { body: { tasks: [] } },
  };
}

/** 会话端点桩（后注册覆盖 harness 的通配 route）：POST 可挂起（证明草稿出列表不依赖响应）。 */
async function attachSessionsRoute(page, sessionsState) {
  let seq = 0;
  let held = false;
  let release = null;
  let gate = null;
  const stats = { started: 0, completed: 0 };
  await page.route('**/api/sessions', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname !== '/api/sessions') return route.fallback();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ sessions: sessionsState.slice(), activeId: 'main-1' }),
      });
    }
    if (req.method() === 'POST') {
      stats.started++;
      if (held) {
        await new Promise((r) => { gate = r; });
      }
      let body = {};
      try { body = JSON.parse(req.postData() || '{}'); } catch { /* ignore */ }
      seq++;
      const created = {
        id: `temp-real-${seq}`,
        name: body.name || '新对话',
        sessionKind: body.sessionKind || 'temp',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      sessionsState.unshift(created);
      stats.completed++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(created) });
    }
    return route.fallback();
  });
  return {
    stats,
    hold() { held = true; },
    release() {
      held = false;
      if (gate) { const r = gate; gate = null; r(); }
      release = null;
    },
  };
}

async function bootCase(session, sessions, { openMessages = true } = {}) {
  await session.boot({ sessionId: 'main-1', sessions, config: OPEN_CONFIG, messages: [] });
  await session.frame({ type: 'sessionList', sessionId: 'main-1', activeId: 'main-1', folders: [], sessions });
  await settle(session.page, 250);
  if (openMessages) {
    if (await session.page.$('.mobile-layer')) {
      await session.page.evaluate(() => {
        const dock = document.querySelector('#mobile-dock [data-dock="messages"]');
        const back = document.querySelector('#bot-mobile-return-btn');
        if (back && back.offsetParent) back.click();
        else if (dock) dock.click();
      });
    } else if (!(await session.page.$('#panel-messages.active'))) {
      await session.page.click('#messages-btn');
    }
    await session.page.waitForFunction(() => !!document.querySelector('#fm-conversations'), null, { timeout: 15000 });
    await settle(session.page, 250);
  }
}

async function readRows(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('#fm-conversations .fm-conv-row')].map((r) => ({
      id: r.dataset.sessionId || null,
      convId: r.dataset.conversationId || null,
      name: (r.querySelector('.fm-row-name') || {}).textContent || '',
      summary: (r.querySelector('.fm-conv-summary') || {}).textContent || '',
      hasDraftTag: !!r.querySelector('.conv-draft-tag'),
      selected: r.getAttribute('aria-selected') === 'true',
      bg: getComputedStyle(r).backgroundColor,
      shadow: getComputedStyle(r).boxShadow,
      radius: getComputedStyle(r).borderRadius,
      height: Math.round(r.getBoundingClientRect().height),
    }))
  );
}

async function waitTempRow(page, pred, timeout = 4000) {
  await page.waitForFunction((src) => {
    const fn = new Function('r', src);
    return [...document.querySelectorAll('#fm-conversations .bot-conv-row')].some((r) => fn(r));
  }, pred, { timeout }).catch(() => {});
}

const loaded = loadPlaywright();
const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
let failures = 0;

try {
  // ── 任务一：临时会话草稿入列表（桌面 1440 light）────────────────────────────
  {
    const sessionsState = BASE_SESSIONS.map((s) => ({ ...s }));
    const session = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', locale: 'zh-CN', apiStubs: baseStubs(),
    });
    const ctl = await attachSessionsRoute(session.page, sessionsState);
    await bootCase(session, sessionsState);
    const page = session.page;

    const tempRows = (rows) => rows.filter((r) => r.id && (r.id.startsWith('pending-temp-') || r.id.startsWith('temp-real-')));
    ok('T1 初始无临时草稿行', tempRows(await readRows(page)).length === 0, JSON.stringify(await readRows(page)));

    // A1 点「发起临时会话」：仅有假壳、无草稿 ⇒ 不进列表
    await page.click('.bot-fab-wrap[data-bot-fab="messages"] .bot-fab-btn--bubble');
    await settle(page, 150);
    ok('T2 假壳无草稿时不入列表', tempRows(await readRows(page)).length === 0, JSON.stringify(tempRows(await readRows(page))));

    // A2 输入草稿（POST 挂起中）⇒ 列表立即出现 pending 行，标题 = 草稿首行截断
    ctl.hold();
    const longLine = '这是一段用来测试草稿首行截断的非常长的第一行草稿内容文字'.repeat(2);
    const expectedTitle = longLine.slice(0, 40) + '…';
    await page.fill('#input', longLine + '\n第二行草稿内容');
    await page.waitForFunction(
      () => !!document.querySelector('#fm-conversations .bot-conv-row[data-session-id^="pending-temp-"]'),
      null, { timeout: 1500 }
    );
    for (let i = 0; i < 30 && ctl.stats.started === 0; i++) await sleep(50);
    const pendingRows = tempRows(await readRows(page));
    const pending = pendingRows.find((r) => r.id.startsWith('pending-temp-'));
    ok('T3 草稿非空 ⇒ 临时会话行立即出现（POST 尚未响应）',
      !!pending && ctl.stats.completed === 0 && ctl.stats.started >= 1,
      `row=${JSON.stringify(pending)} stats=${JSON.stringify(ctl.stats)}`);
    ok('T4 无正式标题 ⇒ 标题 = 草稿首行截断（40 字 + 省略号）',
      pending && pending.name === expectedTitle,
      `title=${pending && pending.name} expected=${expectedTitle}`);
    ok('T5 标题取草稿首行时副行不重复草稿（回落文案、无 [草稿] 标签）',
      pending && !pending.hasDraftTag && pending.summary === '一问一答临时会话',
      JSON.stringify(pending));

    // A3 清空草稿 ⇒ 行从列表消失；放行 POST 后（空临时会话，无标题/消息/草稿）仍隐藏
    await page.fill('#input', '');
    await page.waitForFunction(
      () => ![...document.querySelectorAll('#fm-conversations .bot-conv-row')]
        .some((r) => r.dataset.sessionId && (r.dataset.sessionId.startsWith('pending-temp-') || r.dataset.sessionId.startsWith('temp-real-'))),
      null, { timeout: 2000 }
    );
    await settle(page, 200);
    ok('T6 清空草稿 ⇒ 临时会话行从列表消失',
      tempRows(await readRows(page)).length === 0,
      JSON.stringify(tempRows(await readRows(page))));
    ctl.release();
    await page.waitForFunction(() => document.querySelectorAll('#fm-conversations .fm-conv-row').length >= 3, null, { timeout: 5000 }).catch(() => {});
    await settle(page, 300);
    const activeAfterRelease = await page.evaluate(async () => (await import('/js/state.js')).default.activeSessionId);
    const rowsAfterRelease = tempRows(await readRows(page));
    ok('T7 空临时会话（无正式标题/无消息/无草稿）隐藏，即使已落成真实会话',
      rowsAfterRelease.filter((r) => r.id === activeAfterRelease).length === 0 &&
        rowsAfterRelease.every((r) => r.id !== 'temp-real-1' || false),
      `active=${activeAfterRelease} rows=${JSON.stringify(rowsAfterRelease)}`);

    // A4 再次创建并输入草稿（POST 立即返回）⇒ 真实临时会话行出现，标题 = 草稿首行
    await page.click('.bot-fab-wrap[data-bot-fab="messages"] .bot-fab-btn--bubble');
    await settle(page, 100);
    await page.fill('#input', '第二段草稿\n更多内容');
    await page.waitForFunction(
      () => [...document.querySelectorAll('#fm-conversations .bot-conv-row')]
        .some((r) => r.dataset.sessionId && r.dataset.sessionId.startsWith('temp-real-')),
      null, { timeout: 4000 }
    );
    await settle(page, 200);
    let rows = await readRows(page);
    let realRow = rows.find((r) => r.id && r.id.startsWith('temp-real-') && r.name === '第二段草稿');
    ok('T8 草稿落成真实临时会话后行仍在列表，标题 = 草稿首行', !!realRow, JSON.stringify(rows));
    const realId2 = realRow && realRow.id;

    // 刷新一致性（草稿仍在 localStorage ⇒ 刷新后仍显示草稿标题）
    await bootCase(session, sessionsState);
    await waitTempRow(page, `return r.dataset.sessionId === ${JSON.stringify(realId2)}`, 4000);
    rows = await readRows(page);
    const afterReload = rows.find((r) => r.id === realId2);
    ok('T9 刷新后草稿保留一致：临时会话行仍在，标题仍为草稿首行',
      !!afterReload && afterReload.name === '第二段草稿',
      JSON.stringify(afterReload));

    // 正式标题替换（sessionRenamed 帧）
    await session.frame({ type: 'sessionRenamed', sessionId: realId2, name: '已命名的临时会话' });
    await settle(page, 200);
    rows = await readRows(page);
    const renamedRow = rows.find((r) => r.id === realId2);
    ok('T10 有正式标题后换正式标题', !!renamedRow && renamedRow.name === '已命名的临时会话', JSON.stringify(renamedRow));
    // 打开该行并清空草稿：有正式标题 ⇒ 行常驻
    await page.click(`.bot-conv-row[data-session-id="${realId2}"]`);
    await settle(page, 200);
    await page.fill('#input', '');
    await settle(page, 250);
    rows = await readRows(page);
    ok('T11 有正式标题的临时会话清空草稿后仍在列表（常驻）',
      rows.some((r) => r.id === realId2 && r.name === '已命名的临时会话'),
      JSON.stringify(rows.find((r) => r.id === realId2)));

    // A5 发首条消息 ⇒ 清空草稿后行常驻（有消息），刷新后一致
    await page.click('.bot-fab-wrap[data-bot-fab="messages"] .bot-fab-btn--bubble');
    await settle(page, 150);
    await page.fill('#input', '首条消息发送测试');
    await page.waitForFunction(
      () => [...document.querySelectorAll('#fm-conversations .bot-conv-row')]
        .filter((r) => r.dataset.sessionId && r.dataset.sessionId.startsWith('temp-real-')).length >= 2,
      null, { timeout: 4000 }
    );
    await settle(page, 200);
    rows = await readRows(page);
    const sendRow = rows.find((r) => r.id && r.id.startsWith('temp-real-') && r.name === '首条消息发送测试');
    ok('T12 新临时会话草稿标题就位，准备发送', !!sendRow, JSON.stringify(rows));
    const sendId = sendRow && sendRow.id;
    await page.click('#send-btn');
    await page.waitForFunction(() => {
      try { return !(localStorage.getItem('nebflow.perSessionDrafts.v1') || '').includes('首条消息发送测试'); }
      catch { return true; }
    }, null, { timeout: 4000 });
    await settle(page, 300);
    rows = await readRows(page);
    const resident = rows.find((r) => r.id === sendId);
    ok('T13 发首条消息后清空草稿 ⇒ 行仍常驻且摘要显示消息',
      !!resident && resident.summary.includes('首条消息发送测试'),
      JSON.stringify(resident));

    // 更新模拟服务端会话（消息已落盘）后刷新：仍常驻
    const targetSession = sessionsState.find((s) => s.id === sendId);
    if (targetSession) {
      targetSession.lastPreview = '首条消息发送测试';
      targetSession.lastMessageAt = Date.now();
      targetSession.updatedAt = Date.now();
    }
    await bootCase(session, sessionsState);
    await waitTempRow(page, `return r.dataset.sessionId === ${JSON.stringify(sendId)}`, 4000);
    rows = await readRows(page);
    const residentReload = rows.find((r) => r.id === sendId);
    ok('T14 刷新后已发消息的临时会话仍常驻且摘要一致',
      !!residentReload && residentReload.summary.includes('首条消息发送测试'),
      JSON.stringify(residentReload));
    ok('T15 桌面零 JS 异常', session.errors.length === 0, session.errors.join('; '));
    await session.close();
  }

  // ── 任务一：临时会话草稿入列表（手机 390 light）──────────────────────────────
  {
    const sessionsState = BASE_SESSIONS.map((s) => ({ ...s }));
    const session = await createSession(browser, {
      width: 390, height: 844, colorScheme: 'light', locale: 'zh-CN',
      apiStubs: baseStubs(), isMobile: true, hasTouch: true,
    });
    const ctl = await attachSessionsRoute(session.page, sessionsState);
    await bootCase(session, sessionsState);
    const page = session.page;
    ok('T16 手机层处于 mobile-layer', await page.evaluate(() => document.body.classList.contains('mobile-layer')), '');

    await page.evaluate(() => {
      const dock = document.querySelector('#mobile-dock [data-dock="messages"]');
      const back = document.querySelector('#bot-mobile-return-btn');
      if (back && back.offsetParent) back.click();
      else if (dock) dock.click();
    });
    await settle(page, 250);
    await page.click('.bot-fab-wrap[data-bot-fab="messages"] .bot-fab-btn--bubble');
    await settle(page, 200);
    await page.fill('#input', '手机草稿首行\n第二行');
    await page.waitForFunction(
      () => [...document.querySelectorAll('#fm-conversations .bot-conv-row')]
        .some((r) => r.dataset.sessionId && r.dataset.sessionId.startsWith('temp-real-') && r.querySelector('.fm-row-name')?.textContent === '手机草稿首行'),
      null, { timeout: 4000 }
    );
    let rows = await readRows(page);
    const mRow = rows.find((r) => r.name === '手机草稿首行');
    ok('T17 手机端草稿非空 ⇒ 列表行出现，标题 = 草稿首行', !!mRow, JSON.stringify(rows));

    // 回消息页查看该行可见（经手机返回钮）
    await page.click('#bot-mobile-return-btn');
    await settle(page, 300);
    const visibleInMessages = await page.evaluate((id) => {
      const row = document.querySelector(`.bot-conv-row[data-session-id="${id}"]`);
      if (!row) return false;
      const r = row.getBoundingClientRect();
      const pageEl = row.closest('.mobile-page');
      return r.height > 0 && !!pageEl && pageEl.classList.contains('live');
    }, mRow.id);
    rows = await readRows(page);
    ok('T18 手机端消息页列表可见该草稿行', visibleInMessages && rows.some((r) => r.name === '手机草稿首行'), JSON.stringify(rows));

    // 打开该行，清空草稿 ⇒ 行消失
    await page.click(`.bot-conv-row[data-session-id="${mRow.id}"]`);
    await settle(page, 300);
    await page.fill('#input', '');
    await settle(page, 250);
    rows = await readRows(page);
    ok('T19 手机端清空草稿（空临时会话）⇒ 行消失', !rows.some((r) => r.id === mRow.id), JSON.stringify(rows));

    // 再输入 ⇒ 行重现（同一真实会话）
    await page.fill('#input', '手机第二条草稿\n补充');
    await waitTempRow(page, `return r.dataset.sessionId === ${JSON.stringify(mRow.id)} && r.querySelector('.fm-row-name')?.textContent === '手机第二条草稿'`, 4000);
    rows = await readRows(page);
    ok('T20 手机端再次输入草稿 ⇒ 行重现且标题更新',
      rows.some((r) => r.id === mRow.id && r.name === '手机第二条草稿'),
      JSON.stringify(rows));

    // 发首条消息 ⇒ 常驻
    await page.click('#send-btn');
    await sleep(400);
    await settle(page, 200);
    rows = await readRows(page);
    ok('T21 手机端发首条消息后行常驻', rows.some((r) => r.id === mRow.id && r.summary.includes('手机第二条草稿')), JSON.stringify(rows.find((r) => r.id === mRow.id)));

    const targetSession = sessionsState.find((s) => s.id === mRow.id);
    if (targetSession) {
      targetSession.lastPreview = '手机第二条草稿';
      targetSession.lastMessageAt = Date.now();
      targetSession.updatedAt = Date.now();
    }
    await bootCase(session, sessionsState);
    await settle(page, 300);
    rows = await readRows(page);
    ok('T22 手机端刷新后有消息的临时会话仍常驻',
      rows.some((r) => r.id === mRow.id && r.summary.includes('手机第二条草稿')),
      JSON.stringify(rows));
    // 布局循环告警是 Playwright 静态桩常见噪声（同 anchored-menu-and-subpanel 等既有用例口径）。
    const mobileErrors = session.errors.filter((e) => !/ResizeObserver loop/i.test(e));
    ok('T23 手机端零 JS 异常', mobileErrors.length === 0, mobileErrors.join('; '));
    await session.close();
  }

  // ── 任务二：选中态计算样式（1440/390 × 亮/暗）＋ 交互同步 ────────────────────
  const combos = [
    { tag: 'desktop-light', width: 1440, height: 900, colorScheme: 'light', mobile: false, expected: 'rgb(216, 217, 221)' },
    { tag: 'desktop-dark', width: 1440, height: 900, colorScheme: 'dark', mobile: false, expected: 'rgb(42, 45, 54)' },
    { tag: 'mobile-light', width: 390, height: 844, colorScheme: 'light', mobile: true, expected: 'rgb(216, 217, 221)' },
    { tag: 'mobile-dark', width: 390, height: 844, colorScheme: 'dark', mobile: true, expected: 'rgb(42, 45, 54)' },
  ];
  for (const combo of combos) {
    const session = await createSession(browser, {
      width: combo.width, height: combo.height, colorScheme: combo.colorScheme, locale: 'zh-CN',
      apiStubs: baseStubs({ conversations: CONVERSATIONS }),
      isMobile: combo.mobile, hasTouch: combo.mobile,
    });
    await bootCase(session, BASE_SESSIONS);
    const page = session.page;
    // 先清掉外部 active 态干扰：打开消息面板后主区无选中会话行（activeId=main-1）
    // 点 Bot 行选中（手机端点击行会进入会话页，点返回钮回到消息页列表再量样式）
    await page.click('.bot-conv-row[data-session-id="bot-sess-spider"]');
    await settle(page, 300);
    if (combo.mobile) {
      await page.click('#bot-mobile-return-btn');
      await settle(page, 300);
    }
    const sample = async (sel) => page.evaluate((s) => {
      const row = document.querySelector(s);
      if (!row) return null;
      const cs = getComputedStyle(row);
      const probe = document.createElement('div');
      document.body.appendChild(probe);
      probe.style.backgroundColor = 'var(--ds-row-active)';
      const activeToken = getComputedStyle(probe).backgroundColor;
      probe.style.backgroundColor = 'var(--glass-control-bg-hover)';
      const hoverToken = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        bg: cs.backgroundColor,
        shadow: cs.boxShadow,
        border: cs.borderTopWidth + ' ' + cs.borderTopStyle,
        radius: cs.borderRadius,
        height: Math.round(row.getBoundingClientRect().height),
        selected: row.getAttribute('aria-selected'),
        activeToken,
        hoverToken,
      };
    }, sel);

    const selected = await sample('.bot-conv-row[data-session-id="bot-sess-spider"]');
    const nonSelected = await sample('.bot-conv-row[data-session-id="temp-named"]');
    ok(`S1[${combo.tag}] 选中行底色 = --ds-row-active（${combo.expected}）且无内阴影/边框`,
      selected && selected.selected === 'true' && selected.bg === combo.expected &&
        selected.bg === selected.activeToken && selected.shadow === 'none' && selected.border === '0px none',
      JSON.stringify(selected));

    // hover 非选中行
    await page.locator('.bot-conv-row[data-session-id="temp-named"]').hover();
    await settle(page, 200);
    const hovered = await sample('.bot-conv-row[data-session-id="temp-named"]');
    ok(`S2[${combo.tag}] 选中/非选中/hover 三态底色互不相同，hover 与选中均可区分`,
      selected && nonSelected && hovered &&
        selected.bg !== nonSelected.bg && selected.bg !== hovered.bg &&
        hovered.bg !== nonSelected.bg &&
        hovered.bg === hovered.hoverToken,
      `selected=${selected && selected.bg} hover=${hovered && hovered.bg} rest=${nonSelected && nonSelected.bg}`);

    // 行高/圆角不随选中态变化（同一行族）
    ok(`S3[${combo.tag}] 选中不改变行高/圆角`,
      selected && nonSelected && selected.height === nonSelected.height && selected.radius === nonSelected.radius,
      `sel=${selected && selected.height}/${selected && selected.radius} rest=${nonSelected && nonSelected.height}/${nonSelected && nonSelected.radius}`);
    await page.mouse.move(2, 2);
    await settle(page, 120);

    if (!combo.mobile) {
      // 点击好友会话行：仅会话行选中，旧 Bot 行取消选中（无双选中）
      await page.click('.fm-conv-row[data-conversation-id="c-kai"]');
      await settle(page, 400);
      let rows = await readRows(page);
      const selectedRows = rows.filter((r) => r.selected);
      ok('S4[desktop-light] 点击会话窗行 ⇒ 仅该会话行选中（无双选中），Bot/临时行取消选中',
        selectedRows.length === 1 && selectedRows[0].convId === 'c-kai',
        JSON.stringify(selectedRows));

      // 键盘上下切换：焦点移动到下一行并打开/切换它（选中随焦点同步）
      await page.click('.bot-conv-row[data-session-id="bot-sess-spider"]');
      await settle(page, 300);
      await page.locator('.bot-conv-row[data-session-id="bot-sess-spider"]').focus();
      const firstOrder = await readRows(page);
      const targetIdx = firstOrder.findIndex((r) => r.id === 'bot-sess-spider');
      const nextExpected = firstOrder[targetIdx + 1] || firstOrder[targetIdx - 1];
      await page.keyboard.press(targetIdx + 1 < firstOrder.length ? 'ArrowDown' : 'ArrowUp');
      await settle(page, 400);
      rows = await readRows(page);
      const focused = await page.evaluate(() => {
        const a = document.activeElement;
        if (!a || !a.classList || !a.classList.contains('fm-conv-row')) return { tag: a?.tagName || null, cls: a?.className || null };
        return { id: a.dataset.sessionId || null, convId: a.dataset.conversationId || null, selected: a.getAttribute('aria-selected') === 'true' };
      });
      const selectedAfterKey = rows.filter((r) => r.selected);
      ok('S5[desktop-light] 键盘 ArrowDown/Up 切换：焦点与选中态同步到目标行',
        focused && focused.selected &&
          ((nextExpected.id && focused.id === nextExpected.id) || (nextExpected.convId && focused.convId === nextExpected.convId)) &&
          selectedAfterKey.length === 1,
        JSON.stringify({ nextExpected, focused, selectedAfterKey }));

      // 从别处跳转会话（openBotSession）⇒ 选中态回到该 Bot 行且仅一行选中
      await page.evaluate(async () => {
        const m = await import('/js/botMode.js');
        m.openBotSession({ id: 'bot-spider', name: 'Spider', sessionId: 'bot-sess-spider', avatar: { color: '#ef4444', pattern: [] }, isDefault: true });
      });
      await settle(page, 400);
      rows = await readRows(page);
      const selectedJump = rows.filter((r) => r.selected);
      ok('S6[desktop-light] 从别处跳转（openBotSession）⇒ 选中态同步到目标 Bot 行且唯一',
        selectedJump.length === 1 && selectedJump[0].id === 'bot-sess-spider',
        JSON.stringify(selectedJump));
    }
    ok(`S7[${combo.tag}] 零 JS 异常`, session.errors.length === 0, session.errors.join('; '));
    await session.close();
  }
} catch (e) {
  failures++;
  console.error(`temp-draft-list-state: FAIL — ${e.message}`);
} finally {
  await browser.close();
}

if (failures) {
  console.error(`temp-draft-list-state: ${checks} passed, ${failures} failed`);
  process.exit(1);
}
console.log(`temp-draft-list-state: ${checks} passed, 0 failed`);
