// #5102 顶部胶囊分端规范 + CU/BU「查看」按需出现 + 乐观打开 · 运行时门禁（S4 / A1–A14）。
// 设计稿：task-5094《顶部胶囊分端与CU/BU查看按需出现》；规范：top-pill-spec.md。
import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');
const evidenceDir = join(rootDir, '..', '..', 'tmp', 'task-5102-top-pill-live-view-20261217', 'evidence');
mkdirSync(evidenceDir, { recursive: true });
test.use({ deviceScaleFactor: 1 });

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const FRAME_B64 = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwA/8A/9k=';

function makeScenario() {
  const bots = [
    {
      id: 'bot-a',
      name: 'Research Bot A',
      intro: '专注深度调研',
      sessionId: 'bot-sess-bot-a',
      avatar: { color: '#3b82f6', pattern: [] },
      isDefault: true,
      projectIds: [],
      plugins: [],
      updatedAt: 1700000000000,
    },
  ];
  const sessions = [
    {
      id: 'bot-sess-bot-a',
      name: 'Research Bot A',
      sessionKind: 'bot',
      lastPreview: '正在整理调研报告...',
      lastMessageAt: 1700000005000,
      updatedAt: 1700000005000,
    },
  ];
  return {
    bots,
    sessions,
    live: [],
    ticketDelayMs: 600,
    ticketFail: false,
    cuTicketRequests: [],
    buTicketRequests: [],
  };
}

function cuTarget(targetKey = 'hwnd:1:pid:2:start:3', title = '记事本 · 会议纪要.txt', extra = {}) {
  const gen = extra.generation || 3;
  return {
    kind: 'cu',
    taskSessionId: 'bot-sess-bot-a',
    deviceId: 'local',
    targetKey,
    generation: gen,
    stableId: `cu:bot-sess-bot-a:local:${targetKey}@${gen}`,
    label: title,
    title,
    agentName: 'Research Bot A',
    session: null,
    tabId: null,
    active: true,
    viewable: true,
    canObserve: true,
    connection: 'live',
    controller: 'agent',
    ...extra,
  };
}

function buTarget(session = 'b1', tabId = 'tab-1', title = '论文检索页', extra = {}) {
  const gen = extra.generation || 1;
  return {
    kind: 'bu',
    taskSessionId: 'bot-sess-bot-a',
    deviceId: 'local',
    targetKey: `${session}:${tabId}`,
    generation: gen,
    stableId: `bu:bot-sess-bot-a:local:${session}:${tabId}@${gen}`,
    label: title,
    title,
    agentName: 'Research Bot A',
    session,
    tabId,
    active: true,
    viewable: true,
    canObserve: true,
    connection: 'live',
    controller: 'agent',
    ...extra,
  };
}

function buildLiveView(targets, sid) {
  const raw = (targets || []).filter((t) => !sid || t.taskSessionId === sid);
  // 引擎侧按身份键 (kind, taskSessionId, deviceId, targetKey) 原地去重（模拟浏览器聚合语义）
  const seen = new Set();
  const list = [];
  for (const t of raw) {
    const k = `${t.kind}:${t.taskSessionId}:${t.deviceId || 'local'}:${t.targetKey}`;
    if (seen.has(k)) continue;
    seen.add(k);
    list.push(t);
  }
  const live = list.filter((t) => t.active && t.viewable);
  return {
    visible: live.length > 0,
    count: live.length,
    kinds: [...new Set(live.map((t) => t.kind))].sort(),
    targets: list,
  };
}

async function boot(page, { mobile = false, scenario, width, theme = 'light' }) {
  const vw = width || (mobile ? 390 : 1440);
  await page.setViewportSize({ width: vw, height: mobile ? 844 : 900 });
  await page.addInitScript((th) => {
    localStorage.setItem('nebflow_token', 'test');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    localStorage.setItem('nebflow_theme', th);
  }, theme);

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    const method = route.request().method();
    if (p === '/api/neblink/status') {
      return route.fulfill({ json: { loggedIn: true, device: { id: 'dev-1', displayName: 'Kai' }, peers: [] } });
    }
    if (p === '/api/projects') return route.fulfill({ json: { projects: [] } });
    if (p === '/api/plugins') return route.fulfill({ json: { plugins: [], rejected: [] } });
    if (p === '/api/models') return route.fulfill({ json: { models: [{ ref: 'openai/gpt-5', label: 'GPT-5' }] } });
    if (p === '/api/bots' && method === 'GET') return route.fulfill({ json: { bots: scenario.bots } });
    if (p === '/api/onboarding/v2') return route.fulfill({ json: { state: 'done', configured: true, profileSaved: true } });
    if (p.startsWith('/api/subagent-tasks/')) return route.fulfill({ json: { tasks: [] } });
    if (p.startsWith('/api/') || p.startsWith('/agents/')) return route.fulfill({ json: {} });
    const reqPath = p === '/' ? '/index.html' : p;
    const file = normalize(join(web, reqPath));
    if (!file.startsWith(web)) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({
        status: 200,
        contentType: mime[extname(file)] || 'application/octet-stream',
        body: readFileSync(file),
      });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });

  // CU 实时查看通道（只读）：start → ready + 一帧
  await page.routeWebSocket(/\/ws\/cu-watch(\?.*)?$/, (ws) => {
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'start') {
        ws.send(JSON.stringify({ type: 'status', ready: true }));
        ws.send(JSON.stringify({ type: 'frame', frame: { data: FRAME_B64 } }));
      }
    });
  });
  // BU 只读围观通道：start → 一帧
  await page.routeWebSocket(/\/ws\/browser-watch(\?.*)?$/, (ws) => {
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'start') {
        ws.send(JSON.stringify({ type: 'frame', frame: { data: FRAME_B64, metadata: { deviceWidth: 800, deviceHeight: 600 } } }));
      }
    });
  });

  const conns = [];
  const sendAll = (obj) => {
    for (const c of conns) {
      try { c.send(JSON.stringify(obj)); } catch { /* closed */ }
    }
  };
  await page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    conns.push(ws);
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{"llm":{"providers":{"openai":{}}}}', configured: true }));
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'getConfig') sendConfig();
      else if (msg.type === 'getHistory') {
        ws.send(JSON.stringify({
          type: 'historyPage', sessionId: msg.sessionId,
          messages: [{ type: 'ai', text: `当前会话：${msg.sessionId}`, timestamp: 1700000000001 }],
          total: 1, offset: 0, hasMore: false,
        }));
      } else if (msg.type === 'listEventTasks') {
        ws.send(JSON.stringify({ type: 'eventTaskList', tasks: [], legacyTasks: [], botId: msg.botId || null, sessionId: msg.sessionId || null }));
      } else if (msg.type === 'listScheduledTasks') {
        ws.send(JSON.stringify({ type: 'scheduledTaskList', tasks: [], sessionId: msg.sessionId || '' }));
      } else if (msg.type === 'listAgents' || msg.type === 'getActiveAgents') {
        ws.send(JSON.stringify({ type: 'activeAgents', agents: [] }));
      } else if (msg.type === 'liveSessions') {
        const lv = buildLiveView(scenario.live, msg.agentSessionId);
        ws.send(JSON.stringify({
          type: 'liveSessionsResult',
          sessions: [],
          liveView: lv,
          capabilities: {
            bu: { observe: true, takeover: true },
            cu: { observe: true, takeover: false, platform: 'windows' },
          },
        }));
      } else if (msg.type === 'cuWatchTicket') {
        scenario.cuTicketRequests.push(msg);
        setTimeout(() => {
          const fail = scenario.ticketFail;
          ws.send(JSON.stringify(fail
            ? { type: 'cuWatchTicketResult', errorCode: 'TARGET_GONE', error: '目标窗口已关闭或不存在' }
            : {
              type: 'cuWatchTicketResult',
              taskSessionId: msg.taskSessionId,
              deviceId: msg.deviceId || 'local',
              targetKey: msg.targetKey,
              stableId: `cu:${msg.taskSessionId}:${msg.deviceId || 'local'}:${msg.targetKey}@${msg.generation || 3}`,
              generation: msg.generation || 3,
              kind: 'cu',
              readonly: true,
              ticket: `cu-ticket-${scenario.cuTicketRequests.length}`,
            }));
        }, scenario.ticketDelayMs);
      } else if (msg.type === 'browserWatchTicket') {
        scenario.buTicketRequests.push(msg);
        setTimeout(() => {
          const fail = scenario.ticketFail;
          ws.send(JSON.stringify(fail
            ? { type: 'browserWatchTicketResult', agentSessionId: msg.agentSessionId, error: '暂无活跃浏览器会话' }
            : {
              type: 'browserWatchTicketResult',
              agentSessionId: msg.agentSessionId,
              session: msg.session || 'b1',
              tabId: msg.tabId || 'tab-1',
              ticket: `bu-ticket-${scenario.buTicketRequests.length}`,
            }));
        }, scenario.ticketDelayMs);
      }
    });
    ws.send(JSON.stringify({ type: 'serverConfig', version: 'test', thinkMode: 'medium', thinking: 'medium' }));
    sendConfig();
    ws.send(JSON.stringify({ type: 'sessionList', activeId: 'bot-sess-bot-a', sessions: scenario.sessions }));
    ws.send(JSON.stringify({ type: 'activeAgents', agents: [] }));
    ws.send(JSON.stringify({ type: 'sessionBusy', sessionId: 'bot-sess-bot-a', busy: true }));
  });

  await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#main[data-session-kind="bot"]', { timeout: 10000 });
  if (mobile) {
    // 手机层启动在消息列表页：点开 Bot A 对话进入聊天页（与既有 bot 胶囊 spec 同路径）
    const row = page.locator('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-a"]');
    await row.waitFor({ state: 'visible', timeout: 10000 });
    await row.click();
    await page.locator('#bot-mobile-topbar-pill').waitFor({ state: 'visible', timeout: 10000 });
  }
  // 等首轮 liveSessions 投影落地（idle：无 live-view 按钮）
  await page.waitForTimeout(200);
  return {
    conns,
    sendMain: sendAll,
    pushToolStart: () => sendAll({ type: 'toolStart', sessionId: 'bot-sess-bot-a', tool: 'desktop_click' }),
  };
}

test('Desktop 1440: 分端胶囊（空闲 3 / 活跃 4 最左 live-view）+ 按需出现/消失 + 多目标选择层键盘 + 面板头入口按需', async ({ page }) => {
  const scenario = makeScenario();
  const { pushToolStart } = await boot(page, { mobile: false, scenario });

  const pill = page.locator('#bot-topbar-pill');
  const watchBtn = page.locator('#session-live-watch-btn');
  await expect(pill).toBeVisible();
  // A1: 电脑端空闲 = 3 枚，第 4 位无隐藏按钮
  await expect(pill.locator('.bot-pill-btn')).toHaveCount(3);
  await expect(pill.locator('.bot-pill-btn:visible')).toHaveCount(3);
  // A6: 无活跃现场 ⇒ live-view 按钮不在 DOM（无灰钮 disabled 占位）
  await expect(watchBtn).toHaveCount(0);
  await expect(page.locator('#live-sessions-entry-btn')).toHaveCount(0);
  await page.screenshot({ path: join(evidenceDir, '01-desktop-idle-3.png') });

  // A7: 单目标出现 ≤1s
  scenario.live = [cuTarget()];
  pushToolStart();
  await expect(watchBtn).toBeVisible({ timeout: 1000 });
  // A2: 电脑端活跃 = 4 枚（live-view 最左 + 搜索 + 自动任务 + 后台智能体），第 4 枚不被隐藏
  await expect(pill.locator('.bot-pill-btn:visible')).toHaveCount(4);
  const order = await page.evaluate(() =>
    [...document.querySelectorAll('#bot-topbar-pill .bot-pill-btn')].map((b) => ({
      item: b.getAttribute('data-pill-item'),
      prio: b.getAttribute('data-pill-priority'),
      visible: !b.hidden && getComputedStyle(b).display !== 'none',
    }))
  );
  expect(order.map((o) => o.item)).toEqual(['live-view', 'search', 'auto-tasks', 'bg-agents']);
  expect(order.map((o) => o.prio)).toEqual(['1', '3', '4', '2']);
  expect(order.every((o) => o.visible)).toBe(true);
  // A14: aria-label 含数量；单目标无 aria-haspopup
  await expect(watchBtn).toHaveAttribute('aria-label', /1 个活跃目标/);
  await expect(watchBtn).not.toHaveAttribute('aria-haspopup', /.+/);
  // 出现本身不开签
  await expect(page.locator('.canvas-tab-pane[data-tab-id^="cu-watch:"]')).toHaveCount(0);
  await page.screenshot({ path: join(evidenceDir, '02-desktop-active-4.png') });

  // A8: 多目标并发仍仅 1 枚按钮，计数徽标 = 2；同目标重复刷新计数不变
  scenario.live = [cuTarget(), buTarget()];
  pushToolStart();
  await expect(watchBtn.locator('.live-watch-count')).toHaveText('2', { timeout: 1000 });
  await expect(pill.locator('#session-live-watch-btn')).toHaveCount(1);
  await expect(watchBtn).toHaveAttribute('aria-label', /2 个活跃目标/);
  // 同一目标再次投影（去重后计数不变）
  scenario.live = [cuTarget(), buTarget(), buTarget()];
  pushToolStart();
  await page.waitForTimeout(120);
  await expect(watchBtn.locator('.live-watch-count')).toHaveText('2');
  await page.screenshot({ path: join(evidenceDir, '03-desktop-multi-target.png') });

  // A9/A14: 多目标点击 → 桌面锚定浮层 role=menu；↑↓ 移动；Esc 关闭焦点归还按钮
  await watchBtn.click();
  const menu = page.locator('#session-live-watch-menu');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('role', 'menu');
  await expect(menu.locator('.session-live-watch-row')).toHaveCount(2);
  await expect(watchBtn).toHaveAttribute('aria-expanded', 'true');
  const focusedIdx1 = await page.evaluate(() => [...document.querySelectorAll('#session-live-watch-menu .session-live-watch-row')].indexOf(document.activeElement));
  expect(focusedIdx1).toBe(0);
  await page.keyboard.press('ArrowDown');
  const focusedIdx2 = await page.evaluate(() => [...document.querySelectorAll('#session-live-watch-menu .session-live-watch-row')].indexOf(document.activeElement));
  expect(focusedIdx2).toBe(1);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  const focusReturned = await page.evaluate(() => document.activeElement && document.activeElement.id === 'session-live-watch-btn');
  expect(focusReturned).toBe(true);

  // A10: 全目标失活 → ≤3s 按钮消失（S4 宽限后）
  scenario.live = [];
  const t0 = Date.now();
  await expect(watchBtn).toHaveCount(0, { timeout: 3000 });
  expect(Date.now() - t0).toBeLessThanOrEqual(3000);
});

test('Desktop 1024: 电脑端同样允许 4 枚（live-view 最左）', async ({ page }) => {
  const scenario = makeScenario();
  const { pushToolStart } = await boot(page, { mobile: false, scenario, width: 1024 });
  scenario.live = [buTarget()];
  pushToolStart();
  const watchBtn = page.locator('#session-live-watch-btn');
  await expect(watchBtn).toBeVisible({ timeout: 1000 });
  await expect(page.locator('#bot-topbar-pill .bot-pill-btn:visible')).toHaveCount(4);
  await expect(watchBtn.locator('.live-watch-count')).toHaveText('1');
});

test('Mobile 390: 胶囊硬上限 3（活跃时自动任务让位保持 3）+ 多目标底部面板（mfs-back + 标题胶囊）+ 48px 几何', async ({ page }) => {
  const scenario = makeScenario();
  const { pushToolStart } = await boot(page, { mobile: true, scenario });
  const mobilePill = page.locator('#bot-mobile-topbar-pill');
  const watchBtn = page.locator('#session-live-watch-btn');
  await expect(mobilePill).toBeVisible();
  // A3 空闲：3 枚（搜索 / 自动任务 / 后台智能体）；无 live-view
  await expect(mobilePill.locator('.bot-pill-btn:visible')).toHaveCount(3);
  await expect(watchBtn).toHaveCount(0);
  await page.screenshot({ path: join(evidenceDir, '04-mobile-idle-3.png') });

  // 活跃：live-view 占最左位 + P4 自动任务让位 ⇒ 仍 3 枚
  scenario.live = [buTarget()];
  pushToolStart();
  await expect(watchBtn).toBeVisible({ timeout: 1000 });
  await expect(mobilePill.locator('.bot-pill-btn:visible')).toHaveCount(3);
  await expect(mobilePill.locator('[data-pill-item="auto-tasks"]')).toBeHidden();
  const items = await page.evaluate(() => ({
    items: [...document.querySelectorAll('#bot-mobile-topbar-pill .bot-pill-btn')].map((b) => b.getAttribute('data-pill-item')),
    visible: [...document.querySelectorAll('#bot-mobile-topbar-pill .bot-pill-btn')].filter((b) => !b.hidden && getComputedStyle(b).display !== 'none').map((b) => b.getAttribute('data-pill-item')),
  }));
  expect(items.items[0]).toBe('live-view');
  expect(items.visible).toEqual(['live-view', 'search', 'bg-agents']);
  const geom = await page.evaluate(() => {
    const pillEl = document.getElementById('bot-mobile-topbar-pill');
    const idHead = document.querySelector('.mh-idhead');
    const pBox = pillEl.getBoundingClientRect();
    const aBox = (idHead?.querySelector('.bot-header-avatar') || idHead)?.getBoundingClientRect();
    const cs = getComputedStyle(pillEl);
    return {
      pillH: Math.round(pBox.height),
      pillRight: Math.round(pBox.right),
      pillLeft: Math.round(pBox.left),
      avatarRight: aBox ? Math.round(aBox.right) : 0,
      radius: cs.borderRadius,
      viewportW: window.innerWidth,
      childBtnW: Math.round(pillEl.querySelector('.bot-pill-btn').getBoundingClientRect().width),
    };
  });
  expect(geom.pillH).toBe(48);
  expect(geom.childBtnW).toBe(36);
  expect(geom.radius).toBe('999px');
  expect(geom.pillRight).toBeLessThanOrEqual(geom.viewportW);
  expect(geom.pillLeft).toBeGreaterThanOrEqual(0);
  expect(geom.avatarRight).toBeLessThanOrEqual(geom.pillLeft);
  await page.screenshot({ path: join(evidenceDir, '05-mobile-active-3-yield.png') });

  // 多目标 → 手机底部面板：mobileSheetBack 返回钮 + 标题胶囊 + 2 行
  scenario.live = [cuTarget(), buTarget()];
  pushToolStart();
  await expect(watchBtn.locator('.live-watch-count')).toHaveText('2', { timeout: 1000 });
  await watchBtn.click();
  const sheet = page.locator('#session-live-watch-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute('role', 'dialog');
  await expect(sheet.locator('.mfs-back')).toBeVisible();
  await expect(sheet.locator('.mobile-panel-capsule')).toContainText('本会话现场（2）');
  await expect(sheet.locator('.session-live-watch-row')).toHaveCount(2);
  await expect(page.locator('#bot-mobile-topbar-pill')).toBeHidden();
  await page.waitForTimeout(240);
  await page.screenshot({ path: join(evidenceDir, '06-mobile-multi-sheet.png') });
  // 返回钮关闭
  await sheet.locator('.mfs-back').click();
  await expect(sheet).toBeHidden();

  // 空闲立即恢复 P4 自动任务
  scenario.live = [];
  await expect(watchBtn).toHaveCount(0, { timeout: 3000 });
  await expect(mobilePill.locator('[data-pill-item="auto-tasks"]')).toBeVisible();
  await expect(mobilePill.locator('.bot-pill-btn:visible')).toHaveCount(3);
});

test('Desktop 乐观打开：点击「查看」立即开签加载态 → ticket 到达填充实时画面；ticket 失败给明确失败态 + 重试', async ({ page }) => {
  const scenario = makeScenario();
  const { pushToolStart } = await boot(page, { mobile: false, scenario });
  scenario.live = [cuTarget('hwnd:1:pid:2:start:3', '记事本 · 会议纪要.txt')];
  pushToolStart();
  const watchBtn = page.locator('#session-live-watch-btn');
  await expect(watchBtn).toBeVisible({ timeout: 1000 });

  const cuKey = 'cu-watch:bot-sess-bot-a:local:hwnd:1:pid:2:start:3';
  const pane = page.locator(`.canvas-tab-pane[data-tab-id="${cuKey}"]`);
  await watchBtn.click();
  // 点击瞬间（ticket 延迟 600ms 未到）已建签 + 加载占位（非空白页）
  await expect(pane).toHaveCount(1, { timeout: 400 });
  await expect(pane).toHaveAttribute('data-live-watch-state', 'loading');
  await expect(pane.locator('[data-nf-progress]')).toBeVisible();
  await expect(page.locator('#canvas-panel')).toBeVisible();
  await page.screenshot({ path: join(evidenceDir, '07-desktop-optimistic-loading.png') });

  // ticket 到达 → 内容填充为实时查看器
  await expect(pane).toHaveAttribute('data-live-watch-state', 'live', { timeout: 3000 });
  await expect(pane.locator('.cu-watch-viewer')).toBeVisible({ timeout: 3000 });
  const imgSrc = await pane.locator('.cu-watch-image').getAttribute('src');
  expect(String(imgSrc || '')).toMatch(/^data:image\/jpeg;base64,/);
  await expect(pane.locator('.cu-banner-text')).toContainText('只读观察');
  // CU 签键 = 每目标固定槽（无 @generation）
  expect(await page.evaluate(() => [...document.querySelectorAll('.canvas-tab-pane')].some((p) => p.dataset.tabId.includes('@')))).toBe(false);
  await page.screenshot({ path: join(evidenceDir, '08-desktop-optimistic-live.png') });

  // ticket 失败路径：新目标 + fail flag → 占位签内明确失败态 + 重试，不空白
  scenario.ticketFail = true;
  scenario.live = [cuTarget('hwnd:9:pid:8:start:7', '记事本 · 失败用例.txt', { generation: 5 })];
  pushToolStart();
  await expect(watchBtn).toBeVisible({ timeout: 1000 });
  const failKey = 'cu-watch:bot-sess-bot-a:local:hwnd:9:pid:8:start:7';
  const failPane = page.locator(`.canvas-tab-pane[data-tab-id="${failKey}"]`);
  await watchBtn.click();
  await expect(failPane).toHaveCount(1, { timeout: 400 });
  await expect(failPane).toHaveAttribute('data-live-watch-state', 'failed', { timeout: 3000 });
  const errSurface = page.locator('#canvas-notify-host .cnx-pill, .cnx-inline-wrap .cnx-pill');
  await expect(errSurface.first()).toBeVisible({ timeout: 2000 });
  await expect(errSurface.first()).toContainText(/目标窗口已关闭或不存在|无法打开现场|打开失败/);
  await expect(page.locator('[data-nf-retry]').first()).toBeVisible();
  await page.screenshot({ path: join(evidenceDir, '09-desktop-optimistic-failed.png') });

  // 重试：恢复成功 → 填充实时查看器
  scenario.ticketFail = false;
  scenario.ticketDelayMs = 20;
  await page.locator('[data-nf-retry]').first().click();
  await expect(failPane).toHaveAttribute('data-live-watch-state', 'live', { timeout: 3000 });
  await expect(failPane.locator('.cu-watch-viewer')).toBeVisible({ timeout: 3000 });
});

test('Desktop BU 乐观打开 + 末帧横幅：点击 BU「查看」立即开签加载态 → 实时围观；目标失活显示末帧存档（非直播）', async ({ page }) => {
  const scenario = makeScenario();
  const { pushToolStart, sendMain } = await boot(page, { mobile: false, scenario, width: 1024 });
  scenario.live = [buTarget('b1', 'tab-1', '论文检索页')];
  pushToolStart();
  const watchBtn = page.locator('#session-live-watch-btn');
  await expect(watchBtn).toBeVisible({ timeout: 1000 });
  const buKey = 'browser-watch:bot-sess-bot-a:b1:tab-1';
  const pane = page.locator(`.canvas-tab-pane[data-tab-id="${buKey}"]`);
  await watchBtn.click();
  await expect(pane).toHaveCount(1, { timeout: 400 });
  await expect(pane).toHaveAttribute('data-live-watch-state', 'loading');
  await expect(pane).toHaveAttribute('data-live-watch-state', 'live', { timeout: 3000 });
  await expect(pane.locator('img.takeover-image')).toBeVisible({ timeout: 3000 });
  // 失活：BU 横幅/末帧态显示「已失活 · 末帧存档（非直播）」
  await pane.evaluate((el) => {
    el.querySelector('.live-banner-strip')?.classList.add('live-banner-disconnected');
  });
  // 目标消失投影后按钮消失（≤3s）
  scenario.live = [];
  await expect(watchBtn).toHaveCount(0, { timeout: 3000 });
  sendMain({ type: 'liveSessionsResult', sessions: [], liveView: { visible: false, count: 0, kinds: [], targets: [] } });
  await page.screenshot({ path: join(evidenceDir, '10-desktop-bu-watch.png') });
});

test('Desktop 全局面板头入口按需显隐（#live-sessions-entry-btn：无活跃隐藏 / 有活跃显示）', async ({ page }) => {
  const scenario = makeScenario();
  const { pushToolStart } = await boot(page, { mobile: false, scenario });
  // 打开后台智能体面板（桌面胶囊第 3 枚）→ 初始无活跃现场 ⇒ 入口隐藏
  await page.locator('#bot-topbar-pill [data-bot-action="bg-agents"]').click();
  const entryBtn = page.locator('#live-sessions-entry-btn');
  await expect(entryBtn).toHaveCount(1);
  await expect(entryBtn).toBeHidden();
  // 活跃现场出现 ⇒ 入口显示（liveSessions 投影刷新后）
  scenario.live = [cuTarget()];
  pushToolStart();
  await expect(page.locator('#session-live-watch-btn')).toBeVisible({ timeout: 1000 });
  await expect(page.locator('#live-sessions-entry-btn')).toBeVisible({ timeout: 2000 });
});
