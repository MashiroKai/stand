// bot-profile-avatar-temp-memory.spec.mjs — Bot 资料页两件（作者令 2026-12-21；
// 10:51 澄清「不是要文字说明，而是创建入口」）：
// ① heroActions「创建动态头像」**一等按钮**（is-primary + 行首）：点按 = 一键建/
//    复用绑定该 Bot 的宠物 temp 会话（boundTarget type:"bot" + anchor field:"pet"
//    + params botTask:"pet-design"，命名「设计 · <Bot 名>」），pet-creator 第 0–5 步
//    意图草稿进输入框；再点复用既有绑定会话（零二次 POST，去重腿）。
//    桌面 + 手机 375 两端同钮恒可见可点（有/无动态头像两态都覆盖）。
// ② per-bot Memory.md（与 Soul 同模式）：profile GET data.memory 预置 →
//    memoryNavRow 已配置/未配置 → memory 子页回显 → 整页 ✓ 保存时 PUT
//    /api/bots/:id/profile payload 携带 memory（走既有 profile REST memory 腿）。
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, createSession, launchBrowser, settle } from '../scripts/lib/visual-harness.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
// worktree 根在 .stand/worktrees/<name> ⇒ 上两级 = 仓库 .stand/（不要再拼一段 .stand，
// 否则落到 .stand/.stand 双层错位目录——首版踩过，同型错位目录已见于多批，此处修正）。
const evidenceDir = join(rootDir, '..', '..', 'tmp', 'bot-profile-avatar-temp-memory-20261221', 'evidence');
mkdirSync(evidenceDir, { recursive: true });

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
const MEMORY_MD = '# Memory.md\n\n- 视觉风格偏好 → 清透毛玻璃\n- 历史决策 → 独立 worktree 验证';
// 1×1 橙 PNG（头像 img 源桩，同 bot-profile-ux-polish 口径）
const AVATAR_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const botState = {
  id: 'bot-ava',
  name: 'PsCube',
  avatar: { color: '#3b82f6', pattern: BOT_PATTERN },
  // 桌面腿带自定义头像（作者口径：**有**动态头像/自定义头像时创建入口同样在场可点）
  avatarUrl: '/api/bots/bot-ava/avatar',
  intro: '初始人设',
  plugins: [],
  projectIds: [],
  sessionId: 'bot-sess-ava',
  isDefault: true,
  createdAt: 1764600000000,
  updatedAt: 1764600000000,
};

const putProfilePayloads = [];
const postSessionPayloads = [];

const API_STUBS = {
  '/api/neblink/status': { body: { loggedIn: false, relay: { available: false }, device: null, peers: [] } },
  '/api/models': { body: { models: [{ ref: 'mock/model-a', label: 'Mock Model A' }] } },
  '/api/plugins': { body: { plugins: [], rejected: [] } },
  '/api/projects': { body: { projects: [] } },
};

function installDynamicRoutes(page, bot = botState) {
  return Promise.all([
    page.route('**/api/bots', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ bots: [bot] }),
        });
        return;
      }
      await route.continue();
    }),
    page.route('**/api/bots/*/profile', async (route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ bot, soul: '', memory: MEMORY_MD }),
        });
        return;
      }
      if (req.method() === 'PUT') {
        putProfilePayloads.push(req.postDataJSON());
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ bot, soul: '', memory: MEMORY_MD }),
        });
        return;
      }
      await route.continue();
    }),
    // 头像 img 源（/api/bots/:id/avatar 两段路径，**/api/bots/* 的单段 glob 够不着）
    page.route('**/api/bots/*/avatar*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'image/png', body: AVATAR_PNG });
    }),
    page.route('**/api/bots/*', async (route) => {
      const req = route.request();
      // ✓ 保存链第一步 updateBot 的 PUT /api/bots/:id。
      if (req.method() === 'PUT') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ bot }),
        });
        return;
      }
      await route.continue();
    }),
    page.route('**/api/sessions', async (route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        postSessionPayloads.push(body);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: `temp-ava-${postSessionPayloads.length}`, ...body }),
        });
        return;
      }
      await route.continue();
    }),
  ]);
}

const loaded = loadPlaywright();
const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
try {
  const s = await createSession(browser, {
    width: 1280,
    height: 860,
    colorScheme: 'light',
    locale: 'zh-CN',
    apiStubs: API_STUBS,
  });
  await installDynamicRoutes(s.page);
  await s.boot({
    sessionId: 'main-1',
    sessions: [{ id: 'main-1', name: 'Nebula', agentName: 'Nebula' }],
    config: OPEN_CONFIG,
    messages: [],
  });

  const openProfile = async () => {
    // 面板开合幂等：进过 temp 会话后面板可能仍开/已关两种态，先探行可见性再决定
    // 是否点 #contacts-btn（盲点会把已开面板 toggle 成关闭）。
    const rowVisible = await s.page.locator('.fm-bot-row[data-bot-id="bot-ava"] .bot-avatar-clickable').isVisible().catch(() => false);
    if (!rowVisible) {
      await s.page.click('#contacts-btn');
      await s.page.waitForSelector('.fm-bot-row[data-bot-id="bot-ava"] .bot-avatar-clickable', { timeout: 8000 });
    }
    await s.page.click('.fm-bot-row[data-bot-id="bot-ava"] .bot-avatar-clickable');
    await s.page.waitForSelector('.bot-profile-modal', { timeout: 8000 });
    await settle(s.page, 300);
  };

  // ── ① 创建动态头像 temp 会话入口 ────────────────────────────────────────────
  await openProfile();
  // 桌面证据截图：资料卡 hero 首位主强调按钮（作者 10:51 澄清：要按钮不要文字说明）
  await s.page.screenshot({ path: join(evidenceDir, 'desktop-light-bot-profile-avatar-entry.png') });
  const tempBtn = s.page.locator('.bot-profile-modal .bot-profile-avatar-temp-btn');
  ok(
    'A1 资料卡 heroActions 首位有「创建动态头像」一等按钮（is-primary 主强调，带自定义头像 Bot 同样在场）',
    (await tempBtn.count()) === 1
      && await tempBtn.isVisible()
      && await tempBtn.evaluate((el) => el.classList.contains('is-primary')),
  );

  await s.page.click('.bot-profile-modal .bot-profile-avatar-temp-btn');
  await settle(s.page, 150);
  // 资料卡先收口，假壳会话即入主窗（closeProfile 先行，再进聊天）
  const modalGone = await s.page.locator('.bot-profile-modal').count();
  const draft = await s.page.locator('#input').inputValue();
  ok(
    'A2 点按后资料卡收口且 pet-creator 第 0–5 步意图草稿进输入框（含 Bot 名与 id）',
    modalGone === 0
      && draft.includes('动态头像')
      && draft.includes('pet-creator')
      && draft.includes('第 0–5 步')
      && draft.includes('PsCube')
      && draft.includes('bot-ava'),
    JSON.stringify({ modalGone, draftLen: draft.length })
  );

  await settle(s.page, 400);
  const post1 = postSessionPayloads[0];
  ok(
    'A3 建会话 POST /api/sessions 携带 temp 类型 + bot 绑定（ref/锚点/任务参数）与「设计 · 名」命名',
    !!post1
      && post1.name === '设计 · PsCube'
      && post1.sessionKind === 'temp'
      && post1.boundTarget?.type === 'bot'
      && String(post1.boundTarget?.ref) === 'bot-ava'
      && post1.boundTarget?.anchor?.field === 'pet'
      && post1.boundTarget?.params?.botTask === 'pet-design',
    JSON.stringify(post1)
  );

  // 再点 = 复用既有绑定会话（去重腿）：不开第二次 POST
  await openProfile();
  await s.page.click('.bot-profile-modal .bot-profile-avatar-temp-btn');
  await settle(s.page, 400);
  ok('A4 再次点按复用既有绑定会话（POST 仍 1 次，零重复建会话）', postSessionPayloads.length === 1, `posts=${postSessionPayloads.length}`);

  // ── ② per-bot Memory.md ─────────────────────────────────────────────────────
  await openProfile();
  await s.page.waitForFunction(
    () => document.querySelector('.bot-profile-memory-nav .set-nav-val')?.textContent === '已配置',
    null,
    { timeout: 8000 },
  );
  ok('A5 memoryNavRow 由 profile GET data.memory 预置为「已配置」', true);

  await s.page.click('.bot-profile-memory-nav');
  await s.page.waitForSelector('.bot-profile-subpage-panel[data-profile-subpage="memory"]', { timeout: 8000 });
  const memH1 = await s.page.locator('.bot-profile-subpage-panel[data-profile-subpage="memory"] .canvas-md-viewer h1').first().textContent();
  ok('A6 memory 子页打开且渲染预览回显 per-bot Memory.md 内容', (memH1 || '').includes('Memory.md'), memH1 || '');
  await s.page.screenshot({ path: join(evidenceDir, 'desktop-light-bot-memory-subpage.png') });
  await s.page.click('.profile-subpage-back-btn');
  await s.page.waitForSelector('.bot-profile-modal:not([hidden])', { timeout: 5000 });

  await s.page.click('.bot-profile-save-btn');
  await s.page.waitForSelector('.bot-profile-modal', { state: 'detached', timeout: 8000 });
  const profPut = putProfilePayloads[0];
  ok(
    'A7 整页 ✓ 保存 PUT /api/bots/:id/profile payload 携带 memory（per-bot 腿）',
    !!profPut && profPut.memory === MEMORY_MD,
    JSON.stringify({ hasMemory: Object.prototype.hasOwnProperty.call(profPut || {}, 'memory') })
  );

  // ResizeObserver loop 是浏览器布局循环自述告警（仓内多处 spec 同口径过滤，
  // 见 per-session-draft.spec.mjs :255——非产品 JS 异常）。
  const realErrors = s.errors.filter((e) => !/ResizeObserver loop/i.test(e));
  ok('A8 桌面端零 JS 异常（ResizeObserver 良性噪声按仓内口径过滤）', realErrors.length === 0, realErrors.join('; '));
  await s.close();

  // ── ③ 手机 375：创建入口恒为可点按钮（作者 10:51 澄清；无自定义头像 Bot 同样在场）──
  const m = await createSession(browser, {
    width: 375,
    height: 812,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
    locale: 'zh-CN',
    apiStubs: API_STUBS,
  });
  await installDynamicRoutes(m.page, { ...botState, avatarUrl: undefined });
  await m.boot({
    sessionId: 'bot-sess-ava',
    sessions: [
      { id: 'main-1', name: 'Nebula', agentName: 'Nebula' },
      { id: 'bot-sess-ava', name: 'PsCube', sessionKind: 'bot', botId: 'bot-ava' },
    ],
    config: OPEN_CONFIG,
    messages: [{ role: 'assistant', content: '你好，我是 PsCube。' }],
  });

  // 联系人 dock → Bot 行 → Bot 会话 → 头像进资料页（ux-polish M 腿同一路径）
  await m.page.click('#mobile-dock .dock-key[data-dock="contacts"]');
  await m.page.waitForSelector('.fm-bot-row[data-bot-id="bot-ava"]', { state: 'visible', timeout: 8000 });
  await m.page.click('.fm-bot-row[data-bot-id="bot-ava"] .fm-row-main, .fm-bot-row[data-bot-id="bot-ava"]');
  await settle(m.page, 350);
  await m.page.waitForSelector('#bot-header-avatar', { state: 'visible', timeout: 8000 });
  await m.page.click('#bot-header-avatar');
  await settle(m.page, 350);

  const mBtn = m.page.locator('.mobile-subpage[data-subpage="bot-profile"] .bot-profile-avatar-temp-btn');
  await mBtn.waitFor({ state: 'visible', timeout: 8000 });
  ok(
    'M1 手机 375 资料页「创建动态头像」为可见可点一等按钮（无动态头像 Bot 同样在场，非文字说明）',
    await mBtn.isVisible() && await mBtn.evaluate((el) => el.classList.contains('is-primary')),
  );
  await m.page.screenshot({ path: join(evidenceDir, 'mobile-375-light-bot-profile-avatar-entry.png') });

  const postsBefore = postSessionPayloads.length;
  await mBtn.click();
  await settle(m.page, 450);
  const mPost = postSessionPayloads[postSessionPayloads.length - 1];
  ok(
    'M2 手机点按一键建绑定会话（temp + bot 绑定 + 「设计 · 名」）且资料页收口',
    postSessionPayloads.length === postsBefore + 1
      && mPost.name === '设计 · PsCube'
      && mPost.sessionKind === 'temp'
      && mPost.boundTarget?.type === 'bot'
      && String(mPost.boundTarget?.ref) === 'bot-ava'
      && (await m.page.locator('.mobile-subpage[data-subpage="bot-profile"]').count()) === 0,
    JSON.stringify(mPost),
  );

  const mRealErrors = m.errors.filter((e) => !/ResizeObserver loop/i.test(e));
  ok('M3 手机端零 JS 异常（同 A8 口径）', mRealErrors.length === 0, mRealErrors.join('; '));
  await m.close();

  console.log(`bot-profile-avatar-temp-memory: ${checks} assertions passed`);
} finally {
  await browser.close();
}
