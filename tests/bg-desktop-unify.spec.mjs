// bg-desktop-unify.spec.mjs — 桌面后台面板合并 + 独立后台任务面板退役 + 全空态白线根治
// （2026-12-12 · 作者令逐字：「电脑端的Bot后台智能体面板点开来也应该像手机那样可以看到
// 后台任务，之前单独的后台任务面板删掉。然后就是后台没有智能体的话，点击之后会有一条
// 白线」）。
//
// 本 spec 的判据（每条对应作者令的一句 + 验收要求的一项）：
//   T1 合并同显 … 桌面 Bot 会话点后台键 ⇒ 后台智能体节 + 后台任务节**同屏**在场；
//      桌面 pill 徽章 = 智能体活跃行 + 后台任务行（「桌面端徽章计数同步覆盖」）。
//   T2 仅任务   … 只有后台任务时：任务行在场、智能体节整节隐藏、徽章 = 任务行数
//      （旧「独立后台任务键」的读数能力移交后的等价证明）。
//   T3 仅智能体 … 只有后台智能体时：智能体行在场、任务节整节隐藏。
//   T4 全空态   … 两节皆空时点开：唯一空态行（「暂无后台智能体与任务」）在场，
//      载体**真实高度**（≥ 32px，明/暗双档 + 截图取证），彻底排除「空壳细白线」
//      （病根实测 = rect.height 2px = border 1+1 + ::before 1px 折射线，两节内容 0 高）。
//   T5 旧面板退役 … DOM 无 #bg-indicator / .bg-dot / .bg-count；载体无 bg-view-* 视图类；
//      源码面 index.html / main.js 零残留（防复活钉）。
//   T6 手机回归 … 手机层后台页收编同一载体：两节同显 + 同一空态口径（零分叉）。
//
// 数据面 = WS activeBgTasks / activeAgents 快照直种 + /api/bots 夹具，零后端、零 sbt。
// Run: node node_modules/@playwright/test/cli.js test tests/bg-desktop-unify.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');
// 交付取证目录（worktree 规则：证据落在 <project>/.stand/tmp/<wt>/evidence，绝不进仓）。
const evidenceDir = join(rootDir, '..', '..', 'tmp', 'task-4666-af3efc14', 'evidence');
mkdirSync(evidenceDir, { recursive: true });

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const BOT_SID = 'bot-sess-bot-default';
const T0 = Date.now();

const bots = [{
  id: 'bot-default', name: 'Stand', intro: '默认智能体助手', sessionId: BOT_SID,
  avatar: { color: '#10b981', pattern: [] }, isDefault: true, projectIds: [], plugins: [], updatedAt: 1,
}];
const sessions = [{ id: BOT_SID, name: 'Stand', sessionKind: 'bot', lastPreview: '就绪', lastMessageAt: 1, updatedAt: 1 }];

const TASK_FIXTURE = [{
  taskId: 'job-1', description: '后台任务夹具', status: 'running',
  startedAt: T0 - 60_000, sessionId: BOT_SID, kind: 'local', origin: 'nebula', originLabel: 'Nebula',
  heartbeat: { idleMs: 3_000, outputLines: 12 },
}];
const AGENT_FIXTURE = [{
  taskId: 'sub-1', sessionId: 'agent-a1', agentId: 'agent-a1', agentName: 'A-Crawler',
  parentSessionId: BOT_SID, rootSessionId: BOT_SID, task: '抓取对比数据',
  status: 'Processing', active: true, activeState: 'running', startedAt: T0 - 30_000,
}];

async function boot(page, { theme = 'light', mobile = false, tasks = [], agents = [] } = {}) {
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  // 明/暗双档走媒体查询面（stand-tokens.css 的暗档入口是 prefers-color-scheme /
  // html[data-theme]，本仓不读 localStorage 主题键 —— 这里用运行时媒体仿真取证）。
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'test');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
  });

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    const method = route.request().method();
    if (p === '/api/bots' && method === 'GET') return route.fulfill({ json: { bots } });
    if (p === '/api/projects') return route.fulfill({ json: { projects: [] } });
    if (p === '/api/plugins') return route.fulfill({ json: { plugins: [], rejected: [] } });
    if (p === '/api/models') return route.fulfill({ json: { models: [] } });
    if (p === '/api/onboarding/v2') return route.fulfill({ json: { state: 'done', configured: true, profileSaved: true } });
    if (p === '/api/neblink/status') return route.fulfill({ json: { loggedIn: true, device: { id: 'dev-1', displayName: 'Kai' }, peers: [] } });
    if (p.startsWith('/api/subagent-tasks/')) return route.fulfill({ json: { tasks: [] } });
    if (p.startsWith('/api/') || p.startsWith('/agents/')) return route.fulfill({ json: {} });
    const file = normalize(join(web, p === '/' ? '/index.html' : p));
    if (!file.startsWith(web)) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({ status: 200, contentType: mime[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch { return route.fulfill({ status: 404 }); }
  });

  const tasksSnapshot = tasks.length ? { [BOT_SID]: tasks } : {};
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{"llm":{"providers":{"openai":{}}}}', configured: true }));
    sendConfig();
    ws.send(JSON.stringify({ type: 'sessionList', sessions, folders: [], activeId: BOT_SID }));
    ws.send(JSON.stringify({ type: 'activeAgents', agents }));
    ws.send(JSON.stringify({ type: 'activeBgTasks', tasks: tasksSnapshot }));
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'getConfig') sendConfig();
      else if (msg.type === 'listSessions' || msg.type === 'getSessions') ws.send(JSON.stringify({ type: 'sessionList', sessions, folders: [], activeId: BOT_SID }));
      else if (msg.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: msg.sessionId, messages: [], hasMore: false, offset: 0 }));
      else if (msg.type === 'getActiveAgents') ws.send(JSON.stringify({ type: 'activeAgents', agents }));
      else if (msg.type === 'getActiveBgTasks') ws.send(JSON.stringify({ type: 'activeBgTasks', tasks: tasksSnapshot }));
    });
  });

  await page.goto('http://localhost:1/');
  await page.waitForFunction(() => {
    const pill = document.getElementById('bot-topbar-pill');
    return !!pill && !pill.hidden;
  }, null, { timeout: 20000 });
  await page.waitForTimeout(400);
}

/** 打开后台面板（Bot 顶栏胶囊 → 合并面板；桌面/手机同一开面臂）。 */
async function openPanel(page) {
  await page.click('#bot-topbar-pill [data-bot-action="bg-agents"]');
  await expect(page.locator('#bg-dropdown')).toBeVisible();
  await page.waitForTimeout(350);
}

async function panelState(page) {
  return page.evaluate(() => {
    const c = document.getElementById('bg-dropdown');
    const rect = c.getBoundingClientRect();
    const sec = (cls) => {
      const el = c.querySelector(cls);
      return el ? {
        hidden: el.hidden,
        display: getComputedStyle(el).display,
        rows: el.querySelectorAll('.bg-task-row').length,
      } : null;
    };
    return {
      height: Math.round(rect.height),
      width: Math.round(rect.width),
      className: c.className,
      tasks: sec('.bg-section-tasks'),
      agents: sec('.bg-section-agents'),
      emptyRows: [...c.querySelectorAll('.bg-dropdown-empty')].map((e) => ({
        text: e.textContent.trim(),
        hidden: e.hidden,
        height: Math.round(e.getBoundingClientRect().height),
        display: getComputedStyle(e).display,
      })),
      legacy: {
        bgIndicator: !!document.getElementById('bg-indicator'),
        bgDot: c.ownerDocument.querySelectorAll('.bg-dot').length,
        bgCount: c.ownerDocument.querySelectorAll('.bg-count').length,
        viewClasses: /bg-view-(tasks|agents)/.test(c.className),
      },
      badge: {
        pill: document.querySelector('#bot-topbar-pill [data-bot-action="bg-agents"] .bot-pill-badge')?.textContent || '',
        pillHidden: document.querySelector('#bot-topbar-pill [data-bot-action="bg-agents"] .bot-pill-badge')?.hidden,
        entryHidden: document.getElementById('bgagent-indicator')?.classList.contains('hidden'),
        entryCount: document.querySelector('#bgagent-indicator .bgagent-count')?.textContent || '',
      },
    };
  });
}

const LIGHT = 'light';
const DARK = 'dark';

test.describe('desktop merged background panel', () => {
  test('T1 agents + tasks co-render in one panel; pill badge covers both', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await boot(page, { theme: LIGHT, tasks: TASK_FIXTURE, agents: AGENT_FIXTURE });
    await openPanel(page);
    const st = await panelState(page);

    // 两节同屏（作者令「像手机那样可以看到后台任务」）。
    expect(st.tasks.display).not.toBe('none');
    expect(st.tasks.hidden).toBe(false);
    expect(st.tasks.rows).toBe(1);
    expect(st.agents.display).not.toBe('none');
    expect(st.agents.hidden).toBe(false);
    expect(st.agents.rows).toBeGreaterThanOrEqual(1);
    // 徽章同步覆盖：智能体 1 + 任务 1 = 2（桌面顶栏胶囊与后台面板唯一入口同数）。
    expect(st.badge.pill).toBe('2');
    expect(st.badge.pillHidden).toBe(false);
    expect(st.badge.entryHidden).toBe(false);
    expect(st.badge.entryCount).toBe('2');
    // 视图拆分退役：载体不带任何 bg-view-* 类。
    expect(st.legacy.viewClasses).toBe(false);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(evidenceDir, 'desktop-merged-both-light.png') });
  });

  test('T2 tasks-only: task rows render, agents section stays out of frame, badge = task rows', async ({ page }) => {
    await boot(page, { theme: LIGHT, tasks: TASK_FIXTURE, agents: [] });
    await openPanel(page);
    const st = await panelState(page);
    expect(st.tasks.rows).toBe(1);
    expect(st.tasks.display).not.toBe('none');
    expect(st.agents.hidden).toBe(true);
    expect(st.agents.display).toBe('none');
    // 合并徽章 = 任务行数（旧独立任务键的读数能力移交实证）。
    expect(st.badge.pill).toBe('1');
    expect(st.badge.entryCount).toBe('1');
    // 空态行不占位（有内容时绝不出现第二条文案）。
    expect(st.emptyRows.filter((e) => !e.hidden)).toHaveLength(0);
    await page.screenshot({ path: join(evidenceDir, 'desktop-merged-tasks-only-light.png') });
  });

  test('T3 agents-only: agent rows render, tasks section stays out of frame', async ({ page }) => {
    await boot(page, { theme: DARK, tasks: [], agents: AGENT_FIXTURE });
    await openPanel(page);
    const st = await panelState(page);
    expect(st.agents.rows).toBeGreaterThanOrEqual(1);
    expect(st.agents.display).not.toBe('none');
    expect(st.tasks.hidden).toBe(true);
    expect(st.tasks.display).toBe('none');
    expect(st.badge.pill).toBe('1');
    expect(st.emptyRows.filter((e) => !e.hidden)).toHaveLength(0);
    await page.screenshot({ path: join(evidenceDir, 'desktop-merged-agents-only-dark.png') });
  });

  for (const theme of [LIGHT, DARK]) {
    test(`T4 fully empty (${theme}): one compliant empty state with real height, no hairline shell`, async ({ page }) => {
      await boot(page, { theme, tasks: [], agents: [] });
      await openPanel(page);
      const st = await panelState(page);
      const visibleEmpty = st.emptyRows.filter((e) => !e.hidden && e.display !== 'none');
      // 唯一空态行在场，文案与手机层同口径。
      expect(visibleEmpty).toHaveLength(1);
      expect(visibleEmpty[0].text).toBe('暂无后台智能体与任务');
      // 几何断言：白线病根 = 载体 2px（border 1+1）+ ::before 1px 折射线；修后必须
      // 是**有内容的真面板**。44px = 空态行 12+12 内距 + 一行 18px 文本的实测值，
      // 门槛取 32px（= --ds-space-8 min-height 护栏）留 12px 余量。
      expect(st.height).toBeGreaterThanOrEqual(32);
      expect(visibleEmpty[0].height).toBeGreaterThanOrEqual(18);
      // 两节都不占位（无空签、无空壳）。
      expect(st.tasks.display).toBe('none');
      expect(st.agents.display).toBe('none');
      // 入口徽章归零即隐（无内容不摆假读数）。
      expect(st.badge.pillHidden).toBe(true);
      expect(st.badge.entryHidden).toBe(true);
      await page.screenshot({ path: join(evidenceDir, `desktop-empty-panel-${theme}.png`) });
      // 面板本体特写（交付报告用图）。
      await page.locator('#bg-dropdown').screenshot({ path: join(evidenceDir, `desktop-empty-panel-box-${theme}.png`) });
    });
  }

  test('T5 legacy standalone background-task panel is fully retired (no DOM, no view classes, no source residue)', async ({ page }) => {
    await boot(page, { theme: LIGHT, tasks: TASK_FIXTURE, agents: AGENT_FIXTURE });
    await openPanel(page);
    const st = await panelState(page);
    expect(st.legacy.bgIndicator).toBe(false);
    expect(st.legacy.bgDot).toBe(0);
    expect(st.legacy.bgCount).toBe(0);
    expect(st.legacy.viewClasses).toBe(false);
    // 源码残留（防复活钉）：宿主模板与主脚本不得再出现旧键接线。
    const html = readFileSync(join(web, 'index.html'), 'utf8');
    expect(html).not.toContain('id="bg-indicator"');
    const mainJs = readFileSync(join(web, 'js', 'main.js'), 'utf8');
    expect(mainJs).not.toContain('bgIndicatorEl');
    expect(mainJs).not.toContain('bg-view-tasks');
    expect(mainJs).not.toContain('bg-view-agents');
    const chatCss = readFileSync(join(web, 'css', 'chat.css'), 'utf8');
    expect(chatCss).not.toMatch(/#bg-indicator\s*\{/);
  });

  test('T6 mobile layer regression: same carrier, same merged copy, no fork', async ({ page }) => {
    await boot(page, { theme: LIGHT, mobile: true, tasks: TASK_FIXTURE, agents: AGENT_FIXTURE });
    // 手机层后台页（工作台 → 后台任务）收编同一载体；直接走页面入口以覆盖真实链路。
    await page.evaluate(() => { window.__nfLog = window.__nfLog || []; });
    await page.evaluate(async () => {
      const m = await import('/js/mobile/navController.js');
      m.pushPage('background');
    });
    await page.waitForTimeout(700);
    const st = await page.evaluate(() => {
      const c = document.getElementById('bg-dropdown');
      const page1 = document.querySelector('.mobile-page[data-page="background"]');
      return {
        inPage: !!page1 && page1.contains(c),
        tasksRows: c.querySelectorAll('.bg-section-tasks .bg-task-row').length,
        agentsRows: c.querySelectorAll('.bg-section-agents .bg-task-row').length,
        tasksDisplay: getComputedStyle(c.querySelector('.bg-section-tasks')).display,
        agentsDisplay: getComputedStyle(c.querySelector('.bg-section-agents')).display,
      };
    });
    expect(st.inPage).toBe(true);
    expect(st.tasksRows).toBe(1);
    expect(st.agentsRows).toBeGreaterThanOrEqual(1);
    expect(st.tasksDisplay).not.toBe('none');
    expect(st.agentsDisplay).not.toBe('none');
    await page.screenshot({ path: join(evidenceDir, 'mobile-background-page-merged.png') });
  });
});
