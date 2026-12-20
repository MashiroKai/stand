// profile-card-standard.spec.mjs — 资料卡统一设计标准 E2E 回归（好友资料卡、群资料卡、Bot 创建资料卡；桌面深色 + 390px 手机深浅色 + 交互保存 + 实拍）
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, createSession, launchBrowser, settle } from '../scripts/lib/visual-harness.mjs';

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_DIR = 'D:\\stand\\stand\\.stand\\tmp\\task-profile-card-standard-20261211\\evidence';
mkdirSync(EVIDENCE_DIR, { recursive: true });

let checks = 0;
function ok(name, cond, detail = '') {
  if (!cond) {
    console.error(`FAIL ${name} :: ${detail}`);
    throw new Error(name);
  }
  checks++;
  console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
}

const OPEN_CONFIG = { llm: { providers: {} }, features: { friends: true, bot: true } };
const BOT_PATTERN = ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'];

const friendsState = [
  {
    userId: 'friend-1',
    neblinkId: 'alice_dev',
    name: 'Alice',
    remark: 'Alice 备注',
    bio: '全栈工程师，负责前端架构',
    online: true,
    muted: false,
    pinned: true,
    blocked: false,
  },
  {
    userId: 'friend-2',
    neblinkId: 'bob_qa',
    name: 'Bob',
    remark: '',
    bio: 'QA 测试',
    online: false,
    muted: false,
    pinned: false,
    blocked: false,
  },
];

const groupsState = [
  {
    conversationId: 'group-1',
    title: '前端设计标准组',
    remark: '设计标准群',
    description: '讨论全站 UI 规范与自动化门禁',
    myRole: 'owner',
    memberCount: 2,
  },
];

const groupMembersState = {
  'group-1': [
    { userId: 'me', name: 'Kai', neblinkId: 'kai', role: 'owner' },
    { userId: 'friend-1', name: 'Alice', neblinkId: 'alice_dev', role: 'member' },
  ],
};

// 群 Bot 名册（方案① 合并面板：Hero 副题 / Bot 成员格 / 「群 Bot」行数据面）
const groupBotsState = {
  'group-1': {
    bots: [
      { ownerUserId: 'me', botId: 'bot-a', displayName: '群 Bot A', state: 'active', hostDeviceId: 'dev-1', hostDeviceOnline: true, createdAtMs: Date.now() },
      { ownerUserId: 'me', botId: 'bot-b', displayName: '群 Bot B', state: 'active', hostDeviceId: 'dev-1', hostDeviceOnline: true, createdAtMs: Date.now() },
    ],
    pendingBots: [
      { ownerUserId: 'friend-1', botId: 'bot-c', displayName: '待批 Bot', state: 'pending', hostDeviceId: 'dev-1', hostDeviceOnline: false, createdAtMs: Date.now() },
    ],
    selfUserId: 'me',
  },
};

const botsState = [];
const apiCalls = {
  remarkPuts: [],
  groupRemarkPuts: [],
  createBotPosts: [],
};

const API_STUBS = {
  '/api/neblink/status': {
    body: { loggedIn: true, relay: { available: true }, device: { id: 'dev-1', name: 'Local' }, peers: [] },
  },
  '/api/models': {
    body: {
      models: [
        { ref: 'mock/model-a', label: 'Mock Model A', description: '默认测试模型 A' },
        { ref: 'mock/model-b', label: 'Mock Model B', description: '备选测试模型 B' },
      ],
    },
  },
  '/api/projects': {
    body: {
      projects: [
        { name: 'proj-alpha', workspace: 'D:/work/alpha' },
        { name: 'proj-beta', workspace: 'D:/work/beta' },
      ],
    },
  },
  '/api/plugins': {
    body: {
      plugins: [
        { name: 'bot-mail', type: 'bot', description: 'Bot 邮件收发插件' },
        { name: 'bot-calendar', type: 'bot', description: 'Bot 日程提醒插件' },
        { name: 'stand-dev', type: 'project', description: '项目工程插件' },
      ],
      rejected: [],
    },
  },
  '/api/profile/sync-status': {
    body: {
      fields: {
        friendBio: { state: 'synced' },
        groupDescription: { state: 'synced' },
      },
    },
  },
  '/api/conversations/pinned': {
    body: { pinnedKeys: ['conv:group-1'] },
  },
};

function installRoutes(page) {
  return Promise.all([
    page.route('**/api/friends', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: friendsState }) });
        return;
      }
      await route.continue();
    }),
    page.route('**/api/friends/*/remark', async (route) => {
      const body = route.request().postDataJSON();
      apiCalls.remarkPuts.push(body);
      friendsState[0].remark = body.remark ?? '';
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }),
    page.route('**/api/friends/*/bio', async (route) => {
      const body = route.request().postDataJSON();
      friendsState[0].bio = body.bio ?? '';
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }),
    page.route('**/api/friends/*/muted', async (route) => {
      const body = route.request().postDataJSON();
      friendsState[0].muted = !!body.muted;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }),
    page.route('**/api/friends/*/pinned', async (route) => {
      const body = route.request().postDataJSON();
      friendsState[0].pinned = !!body.pinned;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }),
    page.route('**/api/groups', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ groups: groupsState }) });
    }),
    page.route('**/api/groups/*/members', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ members: groupMembersState['group-1'] }) });
    }),
    page.route('**/api/groups/*/description', async (route) => {
      const body = route.request().postDataJSON();
      groupsState[0].description = body.description ?? '';
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }),
    page.route('**/api/groups/*/remark', async (route) => {
      const body = route.request().postDataJSON();
      apiCalls.groupRemarkPuts.push(body);
      groupsState[0].remark = body.remark ?? '';
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }),
    page.route('**/api/groups/*/bots', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(groupBotsState['group-1']) });
        return;
      }
      await route.continue();
    }),
    page.route((url) => url.pathname === '/api/bots', async (route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: botsState }) });
        return;
      }
      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        apiCalls.createBotPosts.push(body);
        const created = {
          id: `bot-${botsState.length + 1}`,
          name: body.name,
          avatar: body.avatar || { color: '#3b82f6', pattern: BOT_PATTERN },
          intro: body.intro || '',
          plugins: body.plugins || [],
          projectIds: body.projectIds || [],
          subagentModelRef: body.subagentModelRef || null,
          sessionId: `bot-sess-${botsState.length + 1}`,
          isDefault: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        botsState.push(created);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bot: created }) });
        return;
      }
      await route.continue();
    }),
  ]);
}

async function assertProfileCardLayout(page, scopeSel, labelPrefix) {
  const res = await page.evaluate((sel) => {
    const scope = document.querySelector(sel);
    if (!scope) return { found: false };
    const hasShell = scope.classList.contains('profile-card-ap-shell');
    const hasHeroDot = !!scope.querySelector('.profile-hero-dot');
    const hasSecLabel = !!scope.querySelector('.profile-sec-label, .set-sec-title');
    const hasPfNote = !!scope.querySelector('.pf-note');
    const hasInfoTip = !!scope.querySelector('.info-tip');
    const hasLegacyBotField = !!scope.querySelector('.bot-field, .bot-btn-primary, .bot-btn-secondary');
    const hasForbiddenBotFields = !!scope.querySelector('.bot-profile-safety-picker, .bot-profile-model-picker');
    const setCardCount = scope.querySelectorAll('.set-card.profile-set-card').length;

    const rowChecks = [];
    for (const row of scope.querySelectorAll('.set-row.profile-card-row')) {
      const label = row.querySelector('.set-row-label');
      const ctrl = row.querySelector('.set-row-ctrl');
      if (!label || !ctrl) continue;
      const lr = label.getBoundingClientRect();
      const cr = ctrl.getBoundingClientRect();
      const lCenterY = (lr.top + lr.bottom) / 2;
      const cCenterY = (cr.top + cr.bottom) / 2;
      rowChecks.push({
        label: label.textContent?.trim(),
        inlineAligned: Math.abs(lCenterY - cCenterY) <= 12 && cr.left >= lr.left - 2,
        dy: Math.round(Math.abs(lCenterY - cCenterY)),
      });
    }
    const overflowX = scope.scrollWidth > scope.clientWidth + 2;
    return {
      found: true,
      hasShell,
      hasHeroDot,
      hasSecLabel,
      hasPfNote,
      hasInfoTip,
      hasLegacyBotField,
      hasForbiddenBotFields,
      setCardCount,
      rowChecks,
      overflowX,
      scrollWidth: scope.scrollWidth,
      clientWidth: scope.clientWidth,
    };
  }, scopeSel);

  ok(`${labelPrefix}: modal mounted`, res.found);
  ok(`${labelPrefix}: uses .profile-card-ap-shell`, res.hasShell);
  ok(`${labelPrefix}: no green hero dot`, !res.hasHeroDot);
  ok(`${labelPrefix}: no outer section labels`, !res.hasSecLabel);
  ok(`${labelPrefix}: no .pf-note`, !res.hasPfNote);
  ok(`${labelPrefix}: no (i) info-tip`, !res.hasInfoTip);
  ok(`${labelPrefix}: no legacy .bot-field / .bot-btn-*`, !res.hasLegacyBotField);
  ok(`${labelPrefix}: no forbidden main-model/safety fields`, !res.hasForbiddenBotFields);
  ok(`${labelPrefix}: uses .set-card.profile-set-card (${res.setCardCount})`, res.setCardCount >= 1);
  ok(`${labelPrefix}: no horizontal overflow (${res.scrollWidth} <= ${res.clientWidth})`, !res.overflowX);
  for (const rc of res.rowChecks) {
    ok(`${labelPrefix}: row "${rc.label}" single-row aligned (dy=${rc.dy}px)`, rc.inlineAligned);
  }
}

async function runDesktop(browser) {
  const ds = await createSession(browser, {
    width: 1440,
    height: 900,
    colorScheme: 'dark',
    locale: 'zh-CN',
    apiStubs: API_STUBS,
  });
  const { page } = ds;
  await installRoutes(page);
  await ds.boot({
    sessionId: 'main-1',
    sessions: [{ id: 'main-1', name: 'Nebula', agentName: 'Nebula' }],
    config: OPEN_CONFIG,
    messages: [],
  });
  await settle(page, 400);

  // 1. Friend Profile (Desktop Dark)
  await page.evaluate(async (f) => {
    const m = await import('/js/profileFace.js');
    await m.openFriendProfile(f);
  }, friendsState[0]);
  await settle(page, 400);
  await assertProfileCardLayout(page, '#profile-face-overlay .pf-modal', 'desktop-dark friend');
  ok('desktop-dark friend: has ui-pill-group', (await page.locator('#profile-face-overlay .pf-fab-bar .ui-pill-group').count()) === 1);
  await page.screenshot({ path: join(EVIDENCE_DIR, 'friend-profile-desktop-dark.png') });

  // Subpage + save flow
  await page.locator('#profile-face-overlay [data-pf-nav="bio"]').click();
  await settle(page, 250);
  ok('desktop-dark friend: bio subpage opened', (await page.locator('#profile-face-overlay [data-profile-subpage="bio"]').count()) === 1);
  await page.locator('#profile-face-overlay .profile-subpage-back-btn').click();
  await settle(page, 200);

  await page.locator('#profile-face-overlay [data-pf-input="remark"]').fill('Alice 新备注');
  await page.locator('#profile-face-overlay .pf-save-btn').click();
  await settle(page, 350);
  ok('desktop-dark friend: remark saved via API', apiCalls.remarkPuts.some((p) => p.remark === 'Alice 新备注'));

  // 2. Group Profile (Desktop Dark) — 方案① 合并面板批（2026-12-20）：群资料面整体
  //    迁 friendGroups.openGroupSettings（profileFace.openGroupProfile 仅存兼容转发），
  //    宿主 .fm-gs-backdrop / .fm-gs-modal，成员不再有独立子页（成员网格在面板内）。
  await page.evaluate(async (g) => {
    const m = await import('/js/profileFace.js');
    await m.openGroupProfile(g);
  }, groupsState[0]);
  await settle(page, 400);
  await assertProfileCardLayout(page, '.fm-gs-backdrop .fm-gs-modal', 'desktop-dark group');
  ok('desktop-dark group: hero sub counts members+bots', (await page.locator('.fm-gs-backdrop .profile-hero-sub').textContent()) === '2 名成员 · 2 个 Bot');
  ok('desktop-dark group: bot member cells badged', (await page.locator('.fm-gs-backdrop .fm-gs-mem[data-bot-id]').count()) === 2);
  ok('desktop-dark group: bots nav shows active+pending', (await page.locator('.fm-gs-backdrop [data-fm-gs-nav="bots"] .set-nav-val').textContent()) === '2 · 待批准 1');
  await page.screenshot({ path: join(EVIDENCE_DIR, 'group-profile-desktop-dark.png') });

  // 我的群备注子页（并项腿：导航 data-fm-gs-nav="group-remark"，桌面保存 = 拐角 #fm-gs-save-fab）
  await page.locator('.fm-gs-backdrop [data-fm-gs-nav="group-remark"]').click();
  await settle(page, 350);
  ok('desktop-dark group: remark subpage opened', (await page.locator('.fm-gs-backdrop [data-profile-subpage="group-remark"]').count()) === 1);
  await page.locator('.fm-gs-backdrop [data-fm-gs-input="remark"]').fill('群备注新值');
  await page.locator('.fm-gs-backdrop #fm-gs-save-fab').click();
  await settle(page, 350);
  ok('desktop-dark group: remark saved via API', apiCalls.groupRemarkPuts.some((p) => p.remark === '群备注新值'));
  await page.locator('.fm-gs-backdrop .profile-subpage-back-btn').click();
  await settle(page, 200);
  await page.locator('.fm-gs-backdrop .fm-gs-close').click();
  await settle(page, 200);

  // 3. Bot Create Card (Desktop Dark)
  await page.evaluate(async () => {
    const m = await import('/js/botMode.js');
    m.openCreateBotModal();
  });
  await settle(page, 400);
  await assertProfileCardLayout(page, '.bot-modal-backdrop .bot-profile-modal', 'desktop-dark bot-create');
  await page.screenshot({ path: join(EVIDENCE_DIR, 'bot-create-desktop-dark.png') });

  await page.locator('.bot-modal-backdrop .bot-profile-name-input').fill('测试新助手');
  await page.locator('.bot-modal-backdrop .bot-profile-intro-nav').click();
  await settle(page, 250);
  ok('desktop-dark bot-create: intro subpage opened', (await page.locator('.bot-modal-backdrop [data-profile-subpage="intro"]').count()) === 1);
  await page.locator('.bot-modal-backdrop .bot-profile-intro-input').fill('专注代码评审');
  await page.locator('.bot-modal-backdrop .profile-subpage-back-btn').click();
  await settle(page, 200);
  await page.locator('.bot-modal-backdrop .bot-profile-save-btn').click();
  await settle(page, 400);
  const botErr = await page.locator('.bot-modal-backdrop .bot-modal-error').textContent().catch(() => '');
  ok(
    'desktop-dark bot-create: POST /api/bots persisted name & intro',
    apiCalls.createBotPosts.some((p) => p.name === '测试新助手' && p.intro === '专注代码评审'),
    `posts=${JSON.stringify(apiCalls.createBotPosts)} err=${botErr}`
  );

  await ds.close();
}

async function runMobile(browser, theme) {
  const ms = await createSession(browser, {
    width: 390,
    height: 844,
    isMobile: true,
    colorScheme: theme,
    locale: 'zh-CN',
    apiStubs: API_STUBS,
  });
  const { page } = ms;
  await installRoutes(page);
  await ms.boot({
    sessionId: 'main-1',
    sessions: [{ id: 'main-1', name: 'Nebula', agentName: 'Nebula' }],
    config: OPEN_CONFIG,
    messages: [],
  });
  await settle(page, 400);

  // 1. Friend Profile (Mobile 390px)
  await page.evaluate(async (f) => {
    const m = await import('/js/profileFace.js');
    await m.openFriendProfile(f);
  }, friendsState[0]);
  await settle(page, 400);
  await assertProfileCardLayout(page, '#profile-face-overlay .mobile-subpage-scroll', `mobile-${theme} friend`);
  ok(`mobile-${theme} friend: has mobile-panel-capsule`, (await page.locator('#profile-face-overlay .mobile-panel-capsule').count()) === 1);
  ok(`mobile-${theme} friend: primary save fab present`, (await page.locator('#profile-face-overlay #pf-save-fab.ui-pill-btn-primary').count()) === 1);
  await page.screenshot({ path: join(EVIDENCE_DIR, `friend-profile-mobile-${theme}.png`) });
  await page.evaluate(async () => {
    const m = await import('/js/profileFace.js');
    m.closeProfile();
  });
  await settle(page, 200);

  // 2. Group Profile (Mobile 390px) — 方案① 合并面板批：body 级 .mobile-subpage
  //    （页头 = buildPanelPageHeader 胶囊「群资料」）；关闭走返回键（closeProfile
  //    只管 #profile-face-overlay，不涉本面）。
  await page.evaluate(async (g) => {
    const m = await import('/js/profileFace.js');
    await m.openGroupProfile(g);
  }, groupsState[0]);
  await settle(page, 400);
  await assertProfileCardLayout(page, '.mobile-subpage[data-subpage="group-settings"] .mobile-subpage-scroll', `mobile-${theme} group`);
  ok(`mobile-${theme} group: capsule is 群资料`, (await page.locator('.mobile-subpage[data-subpage="group-settings"] .mobile-panel-capsule').textContent()) === '群资料');
  ok(`mobile-${theme} group: add member + add bot fabs (owner)`, (await page.locator('.mobile-subpage[data-subpage="group-settings"] .fm-gs-add').count()) === 1 && (await page.locator('.mobile-subpage[data-subpage="group-settings"] .fm-gs-add-bot').count()) === 1);
  await page.screenshot({ path: join(EVIDENCE_DIR, `group-profile-mobile-${theme}.png`) });
  await page.locator('.mobile-subpage[data-subpage="group-settings"] .mobile-back-btn').click();
  await settle(page, 200);

  // 3. Bot Create Card (Mobile 390px)
  await page.evaluate(async () => {
    const m = await import('/js/botMode.js');
    m.openCreateBotModal();
  });
  await settle(page, 400);
  await assertProfileCardLayout(page, '.mobile-subpage[data-subpage="bot-form"] .mobile-subpage-scroll', `mobile-${theme} bot-create`);
  ok(`mobile-${theme} bot-create: primary save fab present`, (await page.locator('.mobile-subpage[data-subpage="bot-form"] #bot-form-save-fab.ui-pill-btn-primary').count()) === 1);
  await page.screenshot({ path: join(EVIDENCE_DIR, `bot-create-mobile-${theme}.png`) });

  await ms.close();
}

const loaded = loadPlaywright();
const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
try {
  await runDesktop(browser);
  await runMobile(browser, 'dark');
  await runMobile(browser, 'light');
  console.log(`\nALL PROFILE CARD STANDARD CHECKS PASSED (${checks} assertions)`);
} finally {
  await browser.close();
}
