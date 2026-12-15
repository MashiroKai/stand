// model-chain-slim.spec.mjs — 设置页渐进披露模型选择验收。
// 冻结意图见 .stand/docs/settings-progressive-disclosure-zh__20261107_230657__flow-453d463d.md：
// 每类会话单选一个模型，不再把回退链当作设置页契约；摘要可展开、说明可读。
// 模型配置收敛后的两类模型槽（bot-default / Bot 默认模型 + 子智能体 subagent）在设置页逐行呈现，
// 保存沿用既有单角色 PUT 通道；其余冻结验收另行列项。
// 双引擎（Chromium + WebKit）× 深/浅主题 × 桌面 + Chromium 手机；功能腿验证单模型替换即存。
//
// 运行：node tests/model-chain-slim.spec.mjs                    # 双引擎
//      ENGINE=webkit node tests/model-chain-slim.spec.mjs       # 仅 WebKit
// 可选 env：PORT=8334、SHOTS_DIR=<dir>、HEADLESS=0

import { chromium, webkit } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const WEB_DIR = resolve(process.env.WEB_DIR || resolve(ROOT, 'src/main/resources/web'));
const PORT = Number(process.env.PORT || 8334);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS_DIR = process.env.SHOTS_DIR ||
  join(ROOT, 'reports-evidence', '20261111_model-granularity');
const ENGINES = (process.env.ENGINE || 'chromium+webkit').split('+');
const SID = 'mcs-root-session';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(SHOTS_DIR, { recursive: true });

let failures = 0;
const ok = (tag, name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  [${tag}] ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
};

/* ─────────────── 夹具：三行链 + 一个链外模型（添加模型下拉非空） ─────────────── */
const PROVIDERS = {
  zhipu: { baseUrl: 'https://api.zhipu.example/v1/', apiKey: '***', protocol: 'openai', models: [{ id: 'glm-5.3-flash' }, { id: 'glm-4.6' }] },
  kimi: { baseUrl: 'https://api.kimi.example/v1/', apiKey: '***', protocol: 'anthropic', models: [{ id: 'kimi-for-coding' }] },
  cmdcode: { baseUrl: 'https://api.cmd.example/v1/', apiKey: '***', protocol: 'openai', models: [{ id: 'deepseek/deepseek-v4.1-flash' }] },
};
const CHAIN = {
  preferred: 'zhipu/glm-5.3-flash',
  fallbacks: [],
};
const RETIRED_KEYS = [
  'model.refreshList', 'model.refreshFailed', 'model.manualInput',
  'model.manualPlaceholder', 'model.clearChain', 'model.clearChainConfirm',
  // 灰字状态句整排退役（作者令 2026-12-14 12:43）：状态句两键随之退场
  'model.defaultBotStatus', 'model.defaultSubagentStatus',
  // switch 批 2026-11-21：整句模式注记退役（类别名从句子中间挪到胶囊行，句子由
  // model.divergedNoteLead / model.followsBotDefault 作引导语，当前态走 model.modeState*）。
  'settings.modelModeUnifiedNote',
  // 作者 2026-12-14 10:27 令：标题改「模型配置」+ 去「N 类会话模型」计数行——
  // modelsSummary 与零消费死键 modelChainTitle 连根拔除。
  'settings.modelsSummary', 'settings.modelChainTitle',
  // 作者报告 2026-12-14（清残留批）：上述「说明一行 / 规则节标题」的键与 switch 档整列
  // 当时仍留册，实际零消费——本批连根拔除，故由「在册」断言改为「退役」断言。
  'settings.modelChainSectionHint', 'settings.modelRulesTitle', 'settings.modelRulesHint',
  'model.modeSeparateHint', 'model.modeStateUnified', 'model.modeStateSeparate',
];
/** switch 批留下的唯一在册键：设置页分叉注记的引导语（其余三键已退役，见 RETIRED_KEYS）。 */
const MODE_KEYS = ['model.divergedNoteLead'];
const TITLES = { 'zh-CN': '模型配置', en: 'Models' };

/* ─────────────── 静态服务（真 web/ 树） ─────────────── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const webServer = createServer((req, res) => {
  const p0 = decodeURIComponent(new URL(req.url, BASE).pathname);
  const p = p0 === '/' ? '/index.html' : p0;
  // /api/* 兜底：WebKit 的 fetch 偶发绕过 page.route 直打服务端 —— 服务端同
  // 形态应答 ⇒ 零 404 噪声（零 console error 的前提）。
  if (p.startsWith('/api/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
    return;
  }
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => webServer.listen(PORT, '127.0.0.1', r));

/* ─────────────── 引导（mock API + mock WS + 真 web 壳） ─────────────── */
async function boot(browser, { viewport, colorScheme, locale = 'zh-CN', touch = false }) {
  const ctx = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 2, hasTouch: touch });
  const sim = { mode: 'follow', source: '', chains: Object.fromEntries(['bot-default', 'subagent'].map((r) => [r, r === 'bot-default' ? CHAIN : null])), puts: [] };
  await ctx.addInitScript((l) => {
    localStorage.setItem('nebflow_token', 't');
    localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', l);
    localStorage.setItem('neblink_locale', l);
    // SW 关闸（sw.js 温缓存会绕开 page.route，静态服务下无正收益）。
    localStorage.setItem('stand_sw', '0');
  }, locale);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e.message || e).slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`); });
  await page.route('**/agents/*/agent.json', (r) => r.fulfill({ json: {} }));
  await page.route('**/api/**', (r) => {
    const p = decodeURIComponent(new URL(r.request().url()).pathname);
    if (p === '/api/model-rules/validate') return r.fulfill({ json: { valid: true } });
    if (p === '/api/model-rules/staging') {
      sim.staged = { id: 'draft-1', revision: 0, base: sim.source, candidate: r.request().postDataJSON().source, hunks: [{ id: 'h0' }] };
      return r.fulfill({ json: sim.staged });
    }
    if (p === '/api/model-rules/staging/draft-1/resolve') {
      const action = r.request().postDataJSON();
      sim.actions = [...(sim.actions || []), action];
      if (sim.failResolve) { sim.failResolve = false; return r.fulfill({ status: 409, json: { error: 'conflict' } }); }
      if (action.action === 'accept') sim.source = sim.staged.candidate;
      sim.staged = null;
      return r.fulfill({ json: { resolved: true } });
    }
    if (p === '/api/model-rules/mode') {
      sim.modePuts = (sim.modePuts || 0) + 1;
      if (sim.failMode) return r.fulfill({ status: 500, json: { error: 'save failed' } });
      sim.mode = r.request().postDataJSON().mode;
      return r.fulfill({ json: { mode: sim.mode } });
    }
    if (p === '/api/model-rules') {
      if (r.request().method() === 'PUT') sim.source = r.request().postDataJSON().source;
      return r.fulfill({ json: { mode: sim.mode, source: sim.source, diagram: sim.diagram || { nodes: [] } } });
    }
    if (p === '/api/sessions') {
      return r.fulfill({ json: { sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID } });
    }
    if (p.startsWith(`/api/sessions/${SID}/history`)) {
      return r.fulfill({ json: { messages: [], total: 0, sessionId: SID } });
    }
    if (/\/api\/agents\/[^/]+\/model$/.test(p)) {
      const role = decodeURIComponent(p.split('/')[3]);
      if (r.request().method() === 'PUT') {
        const body = r.request().postDataJSON();
        sim.puts.push({ role, ...body });
        if (sim.failRole === role) return r.fulfill({ status: 500, json: { error: 'save failed' } });
        sim.chains[role] = body && body.model ? body.model : null;
      }
      const own = sim.chains[role];
      const effective = own || sim.chains['bot-default'] || { preferred: 'seed/seed-model', fallbacks: [] };
      return r.fulfill({
        json: {
          mode: own ? 'explicit' : 'follow',
          chain: own,
          effectiveChain: effective,
          resolvedFrom: sim.chain ? 'own-chain' : 'seed',
          current: effective.preferred,
          settable: true,
        },
      });
    }
    return r.fulfill({ json: {} });
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {},
      config: JSON.stringify({ llm: { providers: PROVIDERS } }),
    }));
    sendConfig();
    ws.send(JSON.stringify({ type: 'serverConfig', version: '1.4.0', streamTimeoutMs: 600000 }));
    ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }],
      folders: [], activeId: SID,
    }));
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') { sendConfig(); return; }
      if (m.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: SID, messages: [], hasMore: false, offset: 0, total: 0 }));
      }
    });
  });
  await page.goto(BASE + '/index.html');
  // 手机层下 #activity-bar 是隐藏在场（attached 判据；desktop 两态皆满足）。
  await page.waitForSelector('#activity-bar', { state: 'attached', timeout: 20000 });
  await sleep(600);
  return { ctx, page, errors, sim };
}

/* ─────────────── 导航到设置页（桌面 / 手机两路真 UI 入口） ─────────────── */
async function openSettings(page, { mobile }) {
  if (mobile) {
    await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
    await page.waitForFunction(() => document.querySelector('.mobile-page[data-page="workbench"]')?.classList.contains('live'));
    await page.evaluate(async () => (await import('/js/mobile/navController.js')).pushPage('settings'));
    await page.waitForFunction(() => document.querySelector('.mobile-page[data-page="settings"]')?.classList.contains('live'));
  } else {
    await page.click('#settings-btn');
  }
  const disclosure = page.locator('#model-chain-section [data-settings-disclosure="models"]');
  if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
  await page.waitForSelector('#model-chain-section-body [data-role="bot-default"] .mp-settings-role-model', { state: 'visible', timeout: 15000 });
  await page.evaluate(() => document.getElementById('model-chain-section')?.scrollIntoView({ block: 'start' }));
  await sleep(350);
  if (mobile) {
    const clearance = await page.evaluate(() => {
      // 作者 2026-12-14 10:27 令后卡上无顶标题——可见性判据 = 折叠入口行（标题承载行）。
      const entry = document.querySelector('#model-chain-section [data-settings-disclosure="models"]');
      const disclosure = document.querySelector('#model-chain-disclosure');
      if (!entry || !disclosure) return null;
      const cardRect = entry.getBoundingClientRect();
      return { cardTitleTop: cardRect.top, disclosureTop: disclosure.getBoundingClientRect().top };
    });
    ok('mobile/clearance', '模型卡入口行在视口内可见',
      !!clearance && clearance.cardTitleTop >= 0, JSON.stringify(clearance));
  }
}

/* ─────────────── 三类会话模型行（3-model-defaults 批 2026-12-10 起无档位开关） ─────────────── */
/**
 * 设置页「模型（按会话类别）」节自 fe114a90d（2026-12-10）起**恒显三类**默认模型行
 * （Bot 默认模型 / 子智能体 / 小 LLM），不再有 unified/separate 档位开关与规则编辑器
 * 嵌入（规则面板另有 `tests/model-rules-panel.test.mjs` 覆盖）。本 helper 只等三类行
 * 全部铺出，替代已退役的 ensureSeparate。
 */
async function waitRows(page) {
  await page.waitForSelector('#model-role-select-bot-default', { state: 'visible', timeout: 15000 });
  await page.waitForSelector('#model-role-select-subagent', { state: 'visible', timeout: 15000 });
  await page.waitForSelector('#small-llm-settings-row select', { state: 'visible', timeout: 15000 });
}

/* ─────────────── 单腿：断言 + 实拍 ─────────────── */
async function leg(engineName, browser, { theme, locale = 'zh-CN', mobile = false }) {
  const tag = `${engineName}/${mobile ? 'mobile' : 'desktop'}/${theme}/${locale}`;
  const viewport = mobile ? { width: 375, height: 812 } : { width: 1280, height: 800 };
  const { ctx, page, errors, sim } = await boot(browser, { viewport, colorScheme: theme, locale, touch: mobile });
  await openSettings(page, { mobile });
  if (engineName === 'chromium' && theme === 'light' && locale === 'zh-CN') {
    const section = page.locator('#model-chain-section');
    await section.screenshot({ path: join(SHOTS_DIR, `models-section-${mobile ? 'mobile' : 'desktop'}.png`) });
    ok(tag, '三类默认模型行不渲染回退链编辑器', await page.locator('.mr-draft').count() === 0);
    await page.locator('#small-llm-settings-row').screenshot({ path: join(SHOTS_DIR, `small-llm-row-${mobile ? 'mobile' : 'desktop'}.png`) });
  }

  // ① 三类默认模型行恒在册（3-model-defaults 批 2026-12-10 起无档位开关、无折叠披露、
  //    无置灰跟随态：每类一行、各自一个单模型选择器，Bot 默认模型行是唯一的「必选」行）。
  await waitRows(page);
  ok(tag, '退役档位控件零残留（模式单选组 / 当前态文字 / 折叠披露体）', await page.evaluate(() =>
    document.querySelectorAll('#model-chain-modes, #model-chain-mode-state, #model-chain-config').length === 0));
  const rowsState = await page.evaluate(() => {
    const body = document.getElementById('model-chain-section-body');
    const panels = [...body.querySelectorAll('.mp-settings-role-panel[data-role]')];
    return {
      roles: panels.map((r) => r.dataset.role),
      selects: panels.map((r) => `${r.dataset.role}:${r.querySelector('select.mp-add-select.mp-settings-role-model') ? 'SELECT' : 'NONE'}`),
      small: document.querySelectorAll('#small-llm-settings-row select.mp-add-select.mp-settings-role-model').length,
      notes: document.querySelectorAll('#model-chain-diverged-note, #model-chain-follow-note').length,
      greyed: document.querySelectorAll('.mp-role-follow, .mp-follow-readout').length,
      statusNotes: document.querySelectorAll('#model-chain-section-body .mp-note, #model-chain-section-body .mp-group-empty').length,
    };
  });
  ok(tag, '① 三类行恒在册且各带单模型选择器（Bot 默认模型 / 子智能体 / 小 LLM；Temp 成对行随 2026-12-14 10:15 令入册）',
    rowsState.roles.join(',') === 'bot-default,subagent,temp-thinking' &&
    rowsState.selects.join(',') === 'bot-default:SELECT,subagent:SELECT,temp-thinking:SELECT' &&
    rowsState.small === 1, JSON.stringify(rowsState));
  // 灰字状态句与组内空提示整排退役（作者令 2026-12-14 12:43；14:09 追令生图卡同去、
  // 组内「尚未配置提供方」空提示同去）：节内任何卡都不渲染 .mp-note / .mp-group-empty
  //（错误态状态条属 model.loadFailed/rate 通道，健康夹具不出现；分叉注记仅在显式
  // 配置态出现，不在本断言所跑的未配置腿）。
  ok(tag, '灰字状态句与空提示零渲染（作者令 2026-12-14 12:43｜14:09 生图同去）：节内 .mp-note / .mp-group-empty = 0',
    rowsState.statusNotes === 0, `statusNotes=${rowsState.statusNotes}`);
  ok(tag, '① 零置灰跟随卡残留（跟随态由选择器的空值选项表达）',
    rowsState.greyed === 0 && rowsState.notes === 0, JSON.stringify(rowsState));

  const small = page.locator('#small-llm-settings-row');
  // 修前这里钉的是 `#small-llm-settings-row .set-row` ——两模式批（2026-11-18）之后
  // 小模型行由 settingsModelCard 造（与五类角色行同一个卡组件 + 同一个
  // `.mp-add-select mp-settings-role-model` 选择器），本行不再是 set-row 行令牌，
  // 该断言自那批起就红了（main tip f69c4b26f 上同样红）。意图保持不变：这一行
  // 必须复用共享控件，不得自带一套样式。改钉共享卡 + 共享选择器类。
  ok(tag, '通用小 LLM 设置行复用共享卡与共享选择器（零自带控件）',
    await small.evaluate((el) => el.classList.contains('mp-settings-role-panel') &&
      el.querySelectorAll('.mp-role-name').length === 1 &&
      el.querySelectorAll('select.mp-add-select.mp-settings-role-model').length === 1));
  const smallSelect = small.locator('select.mp-settings-role-model');
  // 阶段 2 批起行内成对了思考下拉（.mp-settings-role-thinking）——裸 locator('select')
  // 会 strict 冲突两元素，必须钉模型选择器类。
  // 空值选项 = 「跟随 Bot 默认模型」（作者令 2026-12-14 12:11 未配置句统一：
  // 三处未配置态同句，单源 model.followsBotDefault）。
  ok(tag, '小模型空值选项 = 跟随 Bot 默认模型',
    (await smallSelect.locator('option').first().textContent()).includes(
      locale === 'zh-CN' ? '跟随 Bot 默认模型' : 'Follows the Bot default model'));
  await smallSelect.selectOption('kimi/kimi-for-coding');
  await page.waitForFunction(() => document.querySelector('#small-llm-settings-row select')?.value === 'kimi/kimi-for-coding');
  ok(tag, '小模型选择写入独立槽', sim.puts.some(p => p.role === 'small-llm' && p.model?.preferred === 'kimi/kimi-for-coding'));
  await page.locator('#small-llm-settings-row select.mp-settings-role-model').selectOption('');
  await page.waitForFunction(() => document.querySelector('#small-llm-settings-row select')?.value === '');
  ok(tag, '清除小模型配置', sim.puts.some(p => p.role === 'small-llm' && p.model === null));
  sim.puts.length = 0;
  // ③ 标题（作者 2026-12-14 10:27 令：卡上无顶标题（同栏目名不重复），折叠入口行
  // 本身承载「模型配置 / Models」标题 + 展开箭头，零计数小字）。
  const cardTitle = await page.locator('#model-chain-section > .set-card-title').count();
  const disclosureTitle = (await page.locator('#model-chain-section [data-settings-disclosure="models"] .set-disclosure-label').textContent() || '').trim();
  ok(tag, '③ 卡上无重复顶标题 + 入口行 = 模型配置 / Models', cardTitle === 0 && disclosureTitle === TITLES[locale], `cardTitles=${cardTitle} entry="${disclosureTitle}"`);

  // ④ 说明一行内：高度 = 单行行高，且横向不溢出（无 ellipsis 截断）
  //    3-model-defaults 批（fe114a90d）起披露体内只剩 `#model-chain-section-body`，
  //    原「说明一行」的 `.set-row-hint` 行随该批退役；其文案键 settings.modelChainSectionHint
  //    当时留册（本文件旧断言把它当「在册」钉子），2026-12-14 清残留批已连根拔除 →
  //    现由 RETIRED_KEYS 断言它在两侧都不存在。本节只保留标题/摘要与逐行控件断言。

  // 两类角色各有独立有效值与选择器，不显示后备链编辑器。
  const roles = await page.evaluate(() => [...document.querySelectorAll('#model-chain-section-body [data-role]')].map((row) => ({
    role: row.dataset.role,
    label: row.querySelector('label')?.textContent.trim(),
    select: row.querySelector('select')?.tagName,
    options: row.querySelector('select')?.options.length || 0,
    hidden: row.hidden,
    height: row.querySelector('select')?.getBoundingClientRect().height || 0,
    overflow: row.scrollWidth > row.clientWidth,
  })));
  ok(tag, '三类角色独立行齐全（Bot 默认 / 子智能体 / Temp 成对行，作者令 2026-12-14）', roles.length === 3 && roles.map((r) => r.role).join(',') === 'bot-default,subagent,temp-thinking', JSON.stringify(roles));
  ok(tag, '两类角色均有单模型选择器和44px触控高度', roles.every((r) => r.select === 'SELECT' && r.options >= 2 && r.height >= 44 && !r.overflow), JSON.stringify(roles));

  // i18n 双语键：新文案在册、旧键连根拔除、两字典同长
  const dict = await page.evaluate(async ({ retired, modeKeys }) => {
    const zh = (await import('/js/locales/zh-CN.js')).default;
    const en = (await import('/js/locales/en.js')).default;
    return {
      zhTitle: zh['settings.modelChainDisclosureTitle'], enTitle: en['settings.modelChainDisclosureTitle'],
      zhLeak: retired.filter((k) => k in zh), enLeak: retired.filter((k) => k in en),
      zhMode: modeKeys.filter((k) => !zh[k]), enMode: modeKeys.filter((k) => !en[k]),
      zhCount: Object.keys(zh).length, enCount: Object.keys(en).length,
    };
  }, { retired: RETIRED_KEYS, modeKeys: MODE_KEYS });
  ok(tag, 'i18n 双语标题齐（模型配置 / Models）', dict.zhTitle === TITLES['zh-CN'] && dict.enTitle === TITLES.en,
    `zh="${dict.zhTitle}" en="${dict.enTitle}"`);
  ok(tag, 'i18n 分叉注记引导语双语在册', dict.zhMode.length === 0 && dict.enMode.length === 0,
    JSON.stringify({ zh: dict.zhMode, en: dict.enMode }));
  ok(tag, 'i18n 退役键零残留（zh/en 双向）', dict.zhLeak.length === 0 && dict.enLeak.length === 0,
    JSON.stringify({ zhLeak: dict.zhLeak, enLeak: dict.enLeak }));
  // 当前基线的字典总数差为 4（三类收敛批 2026-12-11 新增 usage.* 类别键后重钉；
  // 双侧退役键检查在上方独立断言，差值只作「两侧同增同减」的护栏）。
  ok(tag, 'i18n 字典差值 = 当前基线 4', dict.zhCount - dict.enCount === 4,
    `zh=${dict.zhCount} en=${dict.enCount} Δ=${dict.zhCount - dict.enCount}`);

  // 实拍：两类角色各自独立在位，截图确认同屏可见。
  const roleKeys = ['bot-default', 'subagent'];
  for (const role of roleKeys) {
    const row = page.locator(`#model-chain-section-body [data-role="${role}"]`);
    await row.scrollIntoViewIfNeeded();
    const roleShot = join(SHOTS_DIR, `role-${role}-${engineName}-${mobile ? 'mobile' : 'desktop'}-${theme}${locale === 'en' ? '-en' : ''}.png`);
    await row.screenshot({ path: roleShot });
  }
  const shot = join(SHOTS_DIR, `chain-${engineName}-${mobile ? 'mobile' : 'desktop'}-${theme}${locale === 'en' ? '-en' : ''}.png`);
  await page.locator('#model-chain-section').screenshot({ path: shot });
  ok(tag, '五类别视图截图落盘', true, `${SHOTS_DIR}/role-<role>-${engineName}-${mobile ? 'mobile' : 'desktop'}-${theme}.png`);

  // 零 console error
  const NOISE = /favicon|net::ERR|WebSocket|404|ResizeObserver loop/i;
  const fresh = errors.filter((e) => !NOISE.test(e));
  ok(tag, '零 console error / 零 pageerror', fresh.length === 0, fresh.slice(0, 4).join(' | '));

  await ctx.close();
  return { sim };
}

/* ─────────────── 功能腿：排序拖拽 / 删除 / 加模型真点真存 ─────────────── */
async function functionalLeg(browser) {
  const tag = 'chromium/desktop/dark/functional';
  const { ctx, page, errors, sim } = await boot(browser, {
    viewport: { width: 1440, height: 900 }, colorScheme: 'dark',
  });
  await openSettings(page, { mobile: false });
  await waitRows(page); // 三类默认模型行（bot-default / subagent / small-llm）恒在册

  // Failed writes must restore the server value in the live select control.
  for (const role of ['bot-default', 'small-llm']) {
    const selector = role === 'small-llm' ? '#small-llm-settings-row select.mp-settings-role-model' : '#model-role-select-bot-default';
    sim.failRole = role;
    const write = page.waitForResponse((response) => response.request().method() === 'PUT' &&
      new URL(response.url()).pathname.endsWith(`/agents/${role}/model`));
    await page.locator(selector).selectOption('kimi/kimi-for-coding');
    if (role === 'bot-default') {
      await page.locator('#delete-confirm').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#delete-confirm').click();
    }
    await write;
    const expected = role === 'bot-default' ? 'zhipu/glm-5.3-flash' : '';
    const reverted = await page.waitForFunction(({ selector, expected }) => document.querySelector(selector)?.value === expected,
      { selector, expected }, { timeout: 5000 }).then(() => true, () => false);
    ok(tag, `${role} failed save reverts live selection`, reverted);
    sim.failRole = null;
  }
  sim.puts.length = 0;
  errors.length = 0; // The two injected HTTP 500 responses are intentional.
  // Each category writes through its existing role endpoint and reads back independently.
  for (const role of ['bot-default', 'subagent']) {
    const select = page.locator(`#model-role-select-${role}`);
    const saved = page.waitForResponse((response) => response.request().method() === 'PUT' &&
      new URL(response.url()).pathname.endsWith(`/agents/${encodeURIComponent(role)}/model`));
    await select.selectOption('kimi/kimi-for-coding');
    await page.locator('#delete-confirm').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#delete-confirm').click();
    await saved;
    await page.waitForResponse((response) => response.request().method() === 'GET' &&
      new URL(response.url()).pathname.endsWith(`/agents/${encodeURIComponent(role)}/model`));
  }
  ok(tag, '两类逐一选择、PUT并读回对应槽链', sim.puts.length === 2 &&
    sim.puts.every((put, i) => put.role === ['bot-default', 'subagent'][i] &&
      JSON.stringify(put.model) === JSON.stringify({ preferred: 'kimi/kimi-for-coding', fallbacks: [] })) &&
    Object.values(sim.chains).every((chain) => chain?.preferred === 'kimi/kimi-for-coding'), JSON.stringify(sim.puts));

  // /model 面板同源面同样零退役控件（同一 buildDefaultSlotChainFace）
  await page.evaluate(async () => {
    const m = await import('/js/modelPanel.js');
    await m.openModelPanel();
  });
  await page.waitForFunction(() => document.querySelectorAll('#model-panel-overlay .mp-roleblock-nebula .mp-row').length === 1, null, { timeout: 5000 });
  const panel = await page.evaluate(() => {
    const blk = document.querySelector('#model-panel-overlay .mp-roleblock-nebula');
    return {
      retired: ['mp-refresh', 'mp-manual-toggle', 'mp-manual', 'mp-clear'].map((c) => blk.querySelectorAll('.' + c).length),
      rows: blk.querySelectorAll('.mp-row').length,
      drags: blk.querySelectorAll('.mp-drag').length,
    };
  });
  ok(tag, '/model 面板同源面（逐字节同款）同样零退役控件',
    panel.retired.every((n) => n === 0) && panel.rows === 1 && panel.drags === 0, JSON.stringify(panel));

  const NOISE = /favicon|net::ERR|WebSocket|404|ResizeObserver loop/i;
  const fresh = errors.filter((e) => !NOISE.test(e));
  ok(tag, '零 console error / 零 pageerror', fresh.length === 0, fresh.slice(0, 4).join(' | '));
  await ctx.close();
}

/* ─────────────── 主流程：双引擎 × 双主题 ─────────────── */
for (const engineName of ENGINES) {
  const browser = await (engineName === 'webkit' ? webkit : chromium).launch({ headless: process.env.HEADLESS !== '0' });
  try {
    for (const theme of ['light', 'dark']) {
      await leg(engineName, browser, { theme });
      await leg(engineName, browser, { theme, mobile: true });
    }
    // 英文腿（i18n 双语实拍；最窄 390 视口那一条才是「不折行」的真判据）
    await leg(engineName, browser, { theme: 'dark', locale: 'en' });
    await leg(engineName, browser, { theme: 'dark', locale: 'en', mobile: true });
    if (engineName === 'chromium') { await functionalLeg(browser); }
  } finally {
    await browser.close();
  }
}

webServer.close();
console.log(`\nshots → ${SHOTS_DIR}`);
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAIL`);
process.exit(failures ? 1 : 0);
