// usage-filter-options-stable.spec.mjs — 用量面板标签筛选「选项恒全量」钉子
//（task-4755 批，作者令 2026-12-14「保留下拉框，只修内部逻辑」）。
//
// 钉的缺陷：loadSummary 此前把筛选下拉的选项源接在**带全量过滤**的 dim=agent
// 读数上 —— 选中某 agent 后同维聚合只剩它自己，下拉里其余标签全被藏掉，必须先点
// 「全部」才能换选。修复后选项源 = 不带维度过滤的独立读数，因此：
//   ① 选中「插件调度」后再展开，选项数仍 = 全部标签数（+「全部」）；
//   ② 当前项打勾（.is-cur + ✓），其余标签不隐藏、不置灰；
//   ③ 点另一项即完成切换（无需先点「全部」），展开后选项依旧全量；
//   ④ 点「全部」回到不筛选。
// 夹具刻意让 dim=agent **尊重 agent 过滤参数**（过滤态只回 1 个桶）——旧实现下
// 本 spec 必红（重开后只剩 2 行），修复后全绿，防复活。
//
// Run: node <stand>/node_modules/@playwright/test/cli.js test tests/usage-filter-options-stable.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

const AGENTS = [
  ['bot:bot-default', 'Bot（Mashiro）'],
  ['delegate-card-digest', '委派摘要'],
  ['delegate-judge', '委派评审'],
  ['plugin-alloc', '插件调度'],
  ['rule-judge', '规则评审'],
  ['selection-explain', '选型解释'],
  ['session-auto-title', '会话自动标题'],
  ['subagent', '子智能体'],
  ['temp', '临时会话'],
];
const ALL_ROW_COUNT = AGENTS.length + 1; // + 「全部」

function bucket([key, count]) {
  return { key, count, inputTokens: count * 1000, outputTokens: count * 200, cacheReadTokens: count * 600, cacheWriteTokens: count * 30 };
}

async function mountRoutes(page) {
  const aggCalls = [];
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('nebflow_theme', 'dark');
    localStorage.setItem('stand_theme', 'dark');
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p.startsWith('/api/usage/aggregate')) {
      const dim = url.searchParams.get('dim') || '';
      const agentF = url.searchParams.get('agent') || '';
      aggCalls.push({ dim, agent: agentF, url: route.request().url() });
      const totals = { totalInput: 3000, totalOutput: 600, totalCacheRead: 1800, totalCacheWrite: 90, count: 100, costEquivalent: 1980 };
      let buckets = [];
      if (dim === 'agent') {
        // 🔴 过滤态只回 1 个桶 = 旧缺陷下选项被藏空的复刻面（修复后选项源走
        // 无过滤读数，这里照旧只回 1 桶也不影响下拉全量）。
        buckets = agentF ? AGENTS.filter(([k]) => k === agentF).map(bucket) : AGENTS.map(bucket);
      } else if (dim === 'provider_model') {
        buckets = [bucket(['google/gpt-6-luna', 628])];
      } else if (dim === 'day') {
        buckets = [{ key: new Date().toISOString().slice(0, 10), count: 92, inputTokens: 3000, outputTokens: 600, cacheReadTokens: 1800, cacheWriteTokens: 90 }];
      } else if (dim === 'hour') {
        buckets = [{ key: `${new Date().toISOString().slice(0, 10)}T01`, count: 40, inputTokens: 3000, outputTokens: 600, cacheReadTokens: 1800, cacheWriteTokens: 90 }];
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...totals, buckets }) });
    }
    if (p === '/api/bots') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [{ id: 'bot-default', name: 'Mashiro', sessionId: 'bot-sess-bot-default', avatar: { color: '#6366f1', pattern: [], palette: [] } }] }) });
    }
    if (p === '/api/config') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ llm: { providers: { google: { models: [{ id: 'gemini-4-hydrogen' }] } } } }) });
    }
    if (p === '/api/plugins') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plugins: [], rejected: [] }) });
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    let rel = p === '/' ? '/index.html' : p;
    rel = normalize(rel).replace(/^(\.\.[/\\])+/, '');
    const filePath = join(WEB, rel);
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(filePath)] || 'application/octet-stream', body: readFileSync(filePath) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  return aggCalls;
}

function agentTrigger(page) {
  // nf-select 收编栈：wrap(span.nf-select) 内 trigger 按钮与原生 select 同格叠放。
  return page.locator('span.nf-select', { has: page.locator('#usage-filter-agent') }).locator('button.nf-select-trigger');
}

const SID = 'usage-opts-root-session';

/** 手机层导航（dock → 工作台 → 「token 用量」行），无动画直切 = live 即终态。 */
async function pushMobileUsagePage(page) {
  await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
  await page.waitForFunction(() => document.querySelector('.mobile-page[data-page="workbench"]')?.classList.contains('live'));
  await page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="usage"]').click();
  await page.waitForFunction(() => {
    const el = document.querySelector('.mobile-page[data-page="usage"]');
    return el && el.classList.contains('live') && document.querySelector('#usage-dashboard');
  }, { timeout: 10000 });
}

async function openUsagePanel(page) {
  // WS mock + 就绪等待 = mobile-p11-usage 的成熟 bootApp 腿（无 WS mock 时桌面壳
  // 停在启动态，#usage-btn 不可见）。
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let parsed; try { parsed = JSON.parse(raw); } catch { return; }
      if (parsed.type === 'getConfig') sendConfig();
      else if (parsed.type === 'getSessions' || parsed.type === 'listSessions') sendSessions();
      else if (parsed.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: parsed.sessionId, messages: [], hasMore: false, offset: 0 }));
    });
  });
  await page.goto('http://127.0.0.1/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 15000 });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const isMobile = page.viewportSize()?.width < 700;
  if (isMobile) await pushMobileUsagePage(page);
  else await page.locator('#usage-btn').click();
  await expect(page.locator('#usage-dashboard')).toBeVisible();
  await expect(page.locator('#usage-summary .ud-card').first()).toBeVisible();
}

async function openAgentMenu(page) {
  await agentTrigger(page).click();
  const menu = page.locator('.stand-select-menu.nf-select-menu');
  await expect(menu).toBeVisible();
  return menu;
}

const rowOf = (menu, value) => menu.locator(`button.nf-select-opt[data-value="${value}"]`);

test('agent 筛选选中后重开下拉：选项仍全量、当前项打勾（desktop, dark, zh-CN）', async ({ page }) => {
  const aggCalls = await mountRoutes(page);
  await openUsagePanel(page);

  // 初始：下拉全量 + 「全部」为当前项
  let menu = await openAgentMenu(page);
  await expect(menu.locator('button.nf-select-opt')).toHaveCount(ALL_ROW_COUNT);
  await rowOf(menu, 'plugin-alloc').click();
  await expect(menu).toHaveCount(0);
  // 切换生效：带 agent=plugin-alloc 的重拉发生，最耗卡面更新
  await expect.poll(() => aggCalls.filter((c) => c.dim === 'agent' && c.agent === 'plugin-alloc').length).toBeGreaterThan(0);
  await expect(page.locator('#usage-summary .ud-topagent-name')).toHaveText('插件调度');

  // 🔴 钉子本体：过滤态重开下拉 —— 选项仍 = 全部标签数；当前项打勾
  menu = await openAgentMenu(page);
  await expect(menu.locator('button.nf-select-opt')).toHaveCount(ALL_ROW_COUNT);
  const cur = rowOf(menu, 'plugin-alloc');
  await expect(cur).toHaveClass(/is-cur/);
  await expect(cur.locator('.stand-select-check')).toHaveText('✓');
  // 其余标签不置灰（可点击）
  await expect(rowOf(menu, 'subagent')).toBeEnabled();

  // ③ 点另一项即切换（无需先点「全部」）
  await rowOf(menu, 'subagent').click();
  await expect(menu).toHaveCount(0);
  await expect.poll(() => aggCalls.filter((c) => c.dim === 'agent' && c.agent === 'subagent').length).toBeGreaterThan(0);
  await expect(page.locator('#usage-summary .ud-topagent-name')).toHaveText('子智能体');

  // 重开：依旧全量 + 勾选位已随切换移动
  menu = await openAgentMenu(page);
  await expect(menu.locator('button.nf-select-opt')).toHaveCount(ALL_ROW_COUNT);
  await expect(rowOf(menu, 'subagent')).toHaveClass(/is-cur/);
  await expect(rowOf(menu, 'plugin-alloc')).not.toHaveClass(/is-cur/);

  // ④ 点「全部」回到不筛选（重拉不带 agent 参数）
  await rowOf(menu, '').click();
  await expect(menu).toHaveCount(0);
  await expect.poll(() => aggCalls.filter((c) => c.dim === 'agent' && c.agent === '').length).toBeGreaterThan(0);
  const lastTotalsCall = aggCalls.filter((c) => c.dim === '').pop();
  expect(new URL(lastTotalsCall.url).searchParams.get('agent')).toBeNull();

  // 原生 select 的 option 面（dropdown.js 菜单的数据源）保持全量
  const opts = await page.locator('#usage-filter-agent option').evaluateAll((els) => els.map((o) => o.value));
  expect(opts).toEqual(['', ...AGENTS.map(([k]) => k)]);
});

test('手机层同律：选中「插件调度」后重开下拉选项仍全量（mobile 390, dark, zh-CN）', async ({ page }) => {
  await mountRoutes(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openUsagePanel(page);

  let menu = await openAgentMenu(page);
  await expect(menu.locator('button.nf-select-opt')).toHaveCount(ALL_ROW_COUNT);
  await rowOf(menu, 'plugin-alloc').click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('#usage-summary .ud-topagent-name')).toHaveText('插件调度');

  menu = await openAgentMenu(page);
  await expect(menu.locator('button.nf-select-opt')).toHaveCount(ALL_ROW_COUNT);
  await expect(rowOf(menu, 'plugin-alloc')).toHaveClass(/is-cur/);
  await expect(rowOf(menu, 'plugin-alloc').locator('.stand-select-check')).toHaveText('✓');
  await page.screenshot({ path: join(ROOT, '..', '..', 'tmp', 'task-4755-b212b68a', 'evidence', 'spec-mobile-menu-full-options.png') });
  await rowOf(menu, 'subagent').click();
  await expect(page.locator('#usage-summary .ud-topagent-name')).toHaveText('子智能体');
});
