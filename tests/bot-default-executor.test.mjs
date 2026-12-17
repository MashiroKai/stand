// bot-default-executor.test.mjs — #5146 Bot 资料卡「默认执行器」下拉（浏览器规格）。
// 直跑：node --test tests/bot-default-executor.test.mjs（零端口：visual-harness 打桩）。
//
// 覆盖：
//   A. 下拉只列本机已装执行器（探测接口 ?installed=1），每项带原生 logo；选择并保存 → PUT 带 defaultExecutor + toast；
//   B. 当前值不可用：触发胶囊保留原值 + 行下「需要安装」指引 + 菜单项标灰；未改动保存不上送该键；改回全局默认 → 上送 null；
//   C. 本机只有内置（无外部执行器）：提示安装指引，不伪造选项/动作钮；
//   D. 手机层 390×844 零横向溢出。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSession, launchBrowser, loadPlaywright, settle } from '../scripts/lib/visual-harness.mjs';

const EVIDENCE_DIR = process.env.EVIDENCE_DIR || join(tmpdir(), 'bot-default-executor-5146-evidence');
mkdirSync(EVIDENCE_DIR, { recursive: true });

const OPEN_CONFIG = { llm: { providers: {} }, features: { friends: true, bot: true } };
const BOT_PATTERN = ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'];

function makeBot(extra = {}) {
  return {
    id: 'bot-custom',
    name: 'PsCube',
    avatar: { color: '#6366f1', pattern: BOT_PATTERN },
    intro: '初始人设',
    plugins: [],
    projectIds: [],
    sessionId: 'bot-sess-custom',
    isDefault: false,
    createdAt: 1764600000000,
    updatedAt: 1764600000000,
    ...extra,
  };
}

const INSTALLED_EXECUTORS = [
  {
    id: 'stand', name: 'Stand', displayName: 'Stand', installed: true,
    version: '2026.12.17-beta.1', logo: 'stand', external: false, unavailableReason: null,
  },
  {
    id: 'claude-code', name: 'Claude Code', displayName: 'Claude Code', installed: true,
    version: '1.2.3', logo: 'claude-code', external: true, unavailableReason: null,
  },
  {
    id: 'codex', name: 'Codex', displayName: 'Codex', installed: true,
    version: '0.9.0', logo: 'codex', external: true, unavailableReason: null,
  },
  {
    id: 'qoder-cn', name: 'Qoder CN', displayName: 'Qoder CN', installed: true,
    version: '0.5.0', logo: 'qoder-cn', external: true, unavailableReason: null,
  },
];

/**
 * 动态打桩：/api/executors（记录请求 URL）+ /api/bots/:id 与 /profile 的有状态读写。
 * @param {import('playwright').Page} page
 * @param {{ bot: any, installed: any[] }} opts
 */
async function stubBotFlow(page, { bot, installed }) {
  const state = { bot: { ...bot } };
  const putBotLog = [];
  const putProfileLog = [];
  const executorUrls = [];

  await page.route(/\/api\/executors(\?|$)/, async (route) => {
    executorUrls.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ executors: installed }),
    });
  });

  await page.route(/\/api\/bots\/[^/]+\/profile$/, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ bot: state.bot, soul: '' }),
      });
      return;
    }
    if (req.method() === 'PUT') {
      const body = req.postDataJSON();
      putProfileLog.push(body);
      if (typeof body.name === 'string') state.bot.name = body.name;
      if (typeof body.intro === 'string') state.bot.intro = body.intro;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ bot: state.bot, soul: '' }),
      });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not found"}' });
  });

  await page.route(/\/api\/bots\/[^/]+$/, async (route) => {
    const req = route.request();
    if (req.method() === 'PUT') {
      const body = req.postDataJSON();
      putBotLog.push(body);
      if (typeof body.name === 'string') state.bot.name = body.name;
      if (typeof body.intro === 'string') state.bot.intro = body.intro;
      if (Object.prototype.hasOwnProperty.call(body, 'defaultExecutor')) {
        state.bot.defaultExecutor = body.defaultExecutor === null ? undefined : body.defaultExecutor;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ bot: state.bot, pinnedRunningCount: 0 }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ bot: state.bot }),
    });
  });

  return { state, putBotLog, putProfileLog, executorUrls };
}

async function bootProfile(browser, { width = 1280, height = 900, colorScheme = 'light', mobile = false, bot, installed }) {
  const preStubs = {
    '/api/models': { body: { models: [] } },
    '/api/projects': { body: { projects: [] } },
    '/api/plugins': { body: { plugins: [], rejected: [] } },
    '/api/neblink/status': { body: { loggedIn: false, relay: { available: false }, device: null, peers: [] } },
    '/api/bots': { body: { bots: [bot] } },
  };
  const s = await createSession(browser, {
    width,
    height,
    colorScheme,
    locale: 'zh-CN',
    hasTouch: mobile,
    isMobile: mobile,
    baseURL: 'https://stand.test/',
    apiStubs: preStubs,
  });
  const flow = await stubBotFlow(s.page, { bot, installed });
  await s.boot({ sessionId: 'main-1', sessions: [{ id: 'main-1', name: 'Nebula', agentName: 'Nebula' }], config: OPEN_CONFIG, messages: [] });
  if (mobile) {
    await s.page.evaluate(() => document.body.classList.add('mobile-layer'));
  }
  await s.page.evaluate(async (b) => {
    const mod = await import('/js/botMode.js');
    mod.openBotProfileModal(b);
  }, bot);
  await s.page.waitForSelector('.bot-profile-executor-picker .stand-select-trigger', { timeout: 10000 });
  // 等异步探测（/api/executors?installed=1）与 profile 重读完成。
  await s.page.waitForTimeout(400);
  await settle(s.page, 150);
  return { ...s, ...flow };
}

function executorTrigger(s) {
  return s.page.locator('.bot-profile-executor-picker .stand-select-trigger');
}

/** 保存成功 toast（canvas-open 时走 canvasNotify .cnx-pill；否则标准 .nebflow-toast-success）。 */
async function waitSavedToast(page, text = '已保存') {
  await page.waitForFunction((want) => {
    const std = [...document.querySelectorAll('.nebflow-toast-success .nebflow-toast-msg')].some((n) => (n.textContent || '').trim() === want);
    const cnx = [...document.querySelectorAll('#canvas-notify-host .cnx-pill-title, #canvas-notify-host .cnx-pill-text')].some((n) => (n.textContent || '').trim() === want);
    return std || cnx;
  }, text, { timeout: 8000 });
}

const { mod } = loadPlaywright();
const { browser } = await launchBrowser(mod);
test.after(async () => browser.close());

test('A. 下拉只列本机已装执行器（带原生 logo），选择并保存 → PUT defaultExecutor + toast', async () => {
  const bot = makeBot({ defaultExecutor: 'stand' });
  const s = await bootProfile(browser, { bot, installed: INSTALLED_EXECUTORS, colorScheme: 'light' });
  const { page } = s;

  // 探测接口带 ?installed=1（只列已装）
  assert.equal(s.executorUrls.length >= 1, true, 'probe endpoint must be called');
  assert.ok(s.executorUrls[0].includes('installed=1'), `probe must ask only installed: ${s.executorUrls[0]}`);

  // 行存在；触发胶囊显示当前值 + 原生 logo
  const trigger = executorTrigger(s);
  assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'Stand');
  assert.equal(await trigger.locator('.stand-select-icon svg, .stand-select-icon img').count(), 1, 'trigger shows executor logo');
  // 提示态：装齐外部执行器时无提示
  assert.equal(await page.locator('.bot-profile-executor-hint').isVisible(), false, 'no hint when value installed');

  // 打开下拉：跟随全局 + 4 个已装 = 5 项；未装执行器（hermes 等）不出现
  await trigger.click();
  await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
  const items = page.locator('.stand-select-menu .stand-select-item');
  assert.equal(await items.count(), 5, 'follow + 4 installed executors');
  assert.equal(await page.locator('.stand-select-menu .stand-select-item[data-value="hermes"]').count(), 0, 'uninstalled executor must not be listed');
  assert.equal(await page.locator('.stand-select-menu .stand-select-item[data-value="stand"] .stand-select-item-icon svg').count(), 1, 'built-in native logo');
  const claudeItem = page.locator('.stand-select-menu .stand-select-item[data-value="claude-code"]');
  assert.equal(await claudeItem.locator('.stand-select-item-icon img').count(), 1, 'claude-code native logo');
  assert.ok((await claudeItem.locator('.stand-select-item-icon img').getAttribute('src')).includes('claude-code.svg'));
  assert.equal(await page.locator('.stand-select-menu .stand-select-item[data-value="codex"] .stand-select-item-icon img').count(), 1, 'codex native logo');
  const qoderItem = page.locator('.stand-select-menu .stand-select-item[data-value="qoder-cn"]');
  assert.equal(await qoderItem.locator('.stand-select-item-icon img').count(), 1, 'qoder-cn native logo');
  assert.ok((await qoderItem.locator('.stand-select-item-icon img').getAttribute('src')).includes('qoder-cn.png'));
  assert.ok((await claudeItem.locator('.stand-select-item-desc').textContent()).includes('1.2.3'), 'version shown');

  await page.screenshot({ path: join(EVIDENCE_DIR, 'default-executor-dropdown-light.png'), animations: 'disabled' });

  // 选择 Claude Code → 触发胶囊更新
  await claudeItem.click();
  await page.waitForFunction(
    () => document.querySelector('.bot-profile-executor-picker .stand-select-val')?.textContent === 'Claude Code',
    null,
    { timeout: 4000 }
  );
  assert.equal(await executorTrigger(s).locator('.stand-select-icon img').count(), 1, 'trigger logo follows selection');

  await settle(page, 150);
  await page.screenshot({ path: join(EVIDENCE_DIR, 'default-executor-profile-light.png'), animations: 'disabled' });

  // 保存 → PUT /api/bots/:id 带 defaultExecutor；profile PUT 不带；toast 反馈「已保存」
  await page.locator('.bot-profile-save-btn').click();
  await waitSavedToast(page);
  assert.equal(s.putBotLog.length, 1);
  assert.equal(s.putBotLog[0].defaultExecutor, 'claude-code');
  assert.equal(Object.prototype.hasOwnProperty.call(s.putProfileLog[0], 'defaultExecutor'), false, 'profile PUT must not carry executor');
  await page.waitForSelector('.bot-profile-modal', { state: 'detached', timeout: 8000 });
  assert.equal(s.state.bot.defaultExecutor, 'claude-code');

  await s.close();
});

test('B. 当前值不可用：保留原值 + 标灰 + 安装指引；未改不动存量；改回全局默认上送 null', async () => {
  const bot = makeBot({ defaultExecutor: 'qoder-cn' });
  const s = await bootProfile(browser, {
    bot,
    installed: INSTALLED_EXECUTORS.filter((ex) => ex.id !== 'qoder-cn'),
    colorScheme: 'dark',
  });
  const { page } = s;

  // 触发胶囊保留原值；行下出现「需要安装」指引（无伪造动作钮）
  assert.equal((await executorTrigger(s).locator('.stand-select-val').textContent()).trim(), 'qoder-cn');
  const hint = page.locator('.bot-profile-executor-hint');
  assert.equal(await hint.isVisible(), true, 'unavailable hint must be visible');
  const hintText = await hint.textContent();
  assert.ok(hintText.includes('qoder-cn'), hintText);
  assert.ok(hintText.includes('请先安装 CLI'), hintText);
  assert.ok(hintText.includes('PATH'), hintText);
  assert.equal(await page.locator('.bot-profile-executor-row button', { hasText: /安装/ }).count(), 0, 'no fake install action');

  // 下拉里当前值以标灰项保留（disabled），已装项正常可选
  await executorTrigger(s).click();
  await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
  const greyed = page.locator('.stand-select-menu .stand-select-item[data-value="qoder-cn"]');
  assert.equal(await greyed.count(), 1, 'unavailable current value kept as greyed option');
  assert.equal(await greyed.isDisabled(), true, 'greyed option disabled');
  assert.ok((await greyed.locator('.stand-select-item-desc').textContent()).includes('当前值不可用'));
  assert.equal(await greyed.getAttribute('aria-selected'), 'true');
  await page.screenshot({ path: join(EVIDENCE_DIR, 'default-executor-unavailable-dark.png'), animations: 'disabled' });

  // 关菜单；只改名字保存 → 不上送 defaultExecutor（后端保留存量不可用值）
  await page.keyboard.press('Escape');
  await page.locator('.bot-profile-name-input').fill('PsCube Renamed');
  await page.locator('.bot-profile-save-btn').click();
  await waitSavedToast(page);
  assert.equal(s.putBotLog.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(s.putBotLog[0], 'defaultExecutor'), false, 'unchanged unavailable value must not be sent');
  assert.equal(s.putBotLog[0].name, 'PsCube Renamed');
  assert.equal(s.state.bot.defaultExecutor, 'qoder-cn', 'stored value kept by backend');
  await page.waitForSelector('.bot-profile-modal', { state: 'detached', timeout: 8000 });

  // 重新打开 → 选择「跟随全局默认」→ 保存上送 defaultExecutor: null
  await page.evaluate(async (b) => {
    const m = await import('/js/botMode.js');
    m.openBotProfileModal(b);
  }, s.state.bot);
  await page.waitForSelector('.bot-profile-executor-picker .stand-select-trigger', { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.locator('.bot-profile-executor-picker .stand-select-trigger').click();
  await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
  await page.locator('.stand-select-menu .stand-select-item[data-value=""]').click();
  await page.locator('.bot-profile-save-btn').click();
  await waitSavedToast(page);
  assert.equal(s.putBotLog.length, 2);
  assert.equal(s.putBotLog[1].defaultExecutor, null, 'follow global sends null');
  assert.equal(s.state.bot.defaultExecutor, undefined);

  await s.close();
});

test('C. 本机只有内置（无外部执行器）：给出安装指引，不伪造选项与动作钮', async () => {
  const bot = makeBot();
  const s = await bootProfile(browser, { bot, installed: [INSTALLED_EXECUTORS[0]], colorScheme: 'light' });
  const { page } = s;

  assert.equal((await executorTrigger(s).locator('.stand-select-val').textContent()).trim(), '跟随全局默认');
  const hint = page.locator('.bot-profile-executor-hint');
  assert.equal(await hint.isVisible(), true);
  assert.ok((await hint.textContent()).includes('未检测到外部执行器'), await hint.textContent());

  await executorTrigger(s).click();
  await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
  assert.equal(await page.locator('.stand-select-menu .stand-select-item').count(), 2, 'follow + built-in only');
  await page.keyboard.press('Escape');
  await settle(page, 150);
  await page.screenshot({ path: join(EVIDENCE_DIR, 'default-executor-no-external-light.png'), animations: 'disabled' });
  await s.close();
});

test('D. 手机层 390×844：默认执行器行渲染且零横向溢出', async () => {
  const bot = makeBot({ defaultExecutor: 'claude-code' });
  const s = await bootProfile(browser, {
    bot,
    installed: INSTALLED_EXECUTORS,
    colorScheme: 'light',
    width: 390,
    height: 844,
    mobile: true,
  });
  const { page } = s;
  await page.waitForSelector('.mobile-subpage[data-subpage="bot-profile"] .bot-profile-executor-row', { timeout: 10000 });
  const overflow = await page.evaluate(() => {
    const row = document.querySelector('.mobile-subpage[data-subpage="bot-profile"] .bot-profile-executor-row');
    const r = row.getBoundingClientRect();
    return { docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1, rowRight: Math.round(r.right), vw: window.innerWidth };
  });
  assert.equal(overflow.docOverflow, false, `horizontal overflow: ${JSON.stringify(overflow)}`);
  assert.ok(overflow.rowRight <= overflow.vw + 1, JSON.stringify(overflow));
  assert.equal((await page.locator('.bot-profile-executor-picker .stand-select-val').textContent()).trim(), 'Claude Code');
  await settle(page, 200);
  await page.screenshot({ path: join(EVIDENCE_DIR, 'default-executor-profile-mobile-light.png'), animations: 'disabled' });
  await s.close();
});
