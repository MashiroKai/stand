// bg-opener-label-follow-session.spec.mjs — 执行者标签跟会话批验收
//（作者令 2026-12-14「temp会话调用后台任务会出现spider…没有跟着你的botname走」）
//
// 契约（显示层单点 = js/bgSourceChain.js#bgOpenerSessionName，消费面 = 面板行链
// chip（main.js renderBgDropdown ← chainForTask 末分支 / bgTaskOrigin nebula 分支）
// 与输出详情卡来源行（bgTaskOutputPopup legacyOrigin 同源））：
//   · Bot 会话（sessionKind='bot' / botId）发起 → chip = 所属 Bot 现名
//     （活读 cached Bot 清单——uiBridge.getBotForSession 按 sessionId 命中），
//     不再一律读全局根名（本夹具根显示名 = Spider，旧缺陷正是把它张冠李戴）；
//   · temp 会话发起 → 无挂靠 = 产品既有称呼（usage.agentLabel.temp = 临时会话）；
//   · 挂靠 Bot 的 temp（botId 在场）→ 该 Bot 现名（uiBridge.getBotById 按 id 命中
//     ——Bot.sessionId ≠ temp sid，只有 id 腿能命中）；
//   · 根会话自开 → rootDisplayName（Nebula 退役批显示名权威，口径逐字回归）；
//   · Bot 改名后新渲染跟变（botUpdated 强制重拉 Bot 清单 → 重渲染读现名）。
//
// 数据面 = WS activeBgTasks 快照直种 + REST /api/bots 直种，零后端、零 sbt。
// 夹具注记：四行任务种在同一桶（ROOT_SID）只为单面板可断言——chip 解析只读
// task.sessionId（行级字段），桶位（rootSessionId || sessionId）不在本批契约面。
// Run: node <stand>/node_modules/@playwright/test/cli.js test tests/bg-opener-label-follow-session.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'resources', 'web');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const ROOT_SID = 'opener-root-session';
const BOT_SID = 'opener-bot-session';
const TEMP_SID = 'opener-temp-session';
const TEMP_OWNED_SID = 'opener-temp-owned-session';
const T0 = Date.now();

// WS mock 侧发送句柄（routeWebSocket 回调在 Playwright 进程内注册，测试用文件级
// 句柄重发真实帧——重渲染走 main.js 既有 WS 处理器，不走页内直调）。
let wsSend = null;

// Bot 清单可变载荷（T5 改名跟变：原地改 name，botUpdated 强制重拉后断言现名）。
let botsPayload = {
  bots: [
    { id: 'bot-default', name: 'Mashiro', sessionId: BOT_SID },
    // 故意让该 Bot 的 sessionId ≠ TEMP_OWNED_SID：挂靠 temp 行只能走 getBotById 腿。
    { id: 'bot-pscube', name: 'PsCube', sessionId: 'bot-sess-bot-pscube' },
  ],
};

function bgTasksFixture() {
  return { [ROOT_SID]: [
    { taskId: 'job-from-bot', description: 'Bot 会话发起的构建任务', status: 'running', startedAt: T0 - 120_000, sessionId: BOT_SID, kind: 'local', origin: 'nebula', originLabel: 'Nebula', heartbeat: { idleMs: 5_000, outputLines: 12 } },
    { taskId: 'job-from-temp', description: 'temp 会话发起的任务', status: 'running', startedAt: T0 - 90_000, sessionId: TEMP_SID, kind: 'local', origin: 'nebula', originLabel: 'Nebula', heartbeat: { idleMs: 5_000, outputLines: 3 } },
    { taskId: 'job-from-temp-owned', description: '挂靠 Bot 的 temp 任务', status: 'running', startedAt: T0 - 60_000, sessionId: TEMP_OWNED_SID, kind: 'local', origin: 'nebula', originLabel: 'Nebula', heartbeat: { idleMs: 5_000, outputLines: 7 } },
    { taskId: 'job-from-root', description: '根会话自开任务', status: 'running', startedAt: T0 - 30_000, sessionId: ROOT_SID, kind: 'local', origin: 'nebula', originLabel: 'Nebula', heartbeat: { idleMs: 5_000, outputLines: 42 } },
  ] };
}

const SESSION_ROWS = [
  { id: ROOT_SID, name: 'root', agentName: 'Nebula' },
  { id: BOT_SID, name: 'Mashiro', sessionKind: 'bot', botId: 'bot-default' },
  { id: TEMP_SID, name: '新对话', sessionKind: 'temp' },
  { id: TEMP_OWNED_SID, name: '项目临时问询', sessionKind: 'temp', botId: 'bot-pscube' },
];

async function bootApp(page) {
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
  });
  // Bot 清单请求句柄（自 arming 于 goto 前）：挂靠腿与改名跟变都要求清单已拉取。
  const botsFetched = page.waitForRequest(/\/api\/bots/, { timeout: 15000 });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: SESSION_ROWS, activeId: ROOT_SID }) });
      }
      if (p === '/api/bots') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(botsPayload) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    // 根 agent 的持久化显示名（显示名权威的落盘面，Nebula 退役批）：
    // 夹具 = 已命名 home（displayName = Spider）——旧缺陷正是拿它张冠李戴。
    if (p === '/agents/Nebula/agent.json') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ name: 'Nebula', displayName: 'Spider' }) });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{}', configured: true, onboarding: 'done',
      selfDevice: { id: 'self-dev-1', name: 'Mashiros-MacBook-Pro-iso-a659864a' },
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList', sessions: SESSION_ROWS, folders: [], activeId: ROOT_SID,
    }));
    sendConfig();
    sendSessions();
    wsSend = (obj) => ws.send(JSON.stringify(obj));
    ws.onMessage((raw) => {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return; }
      if (parsed.type === 'getConfig') sendConfig();
      else if (parsed.type === 'getSessions' || parsed.type === 'listSessions') sendSessions();
      else if (parsed.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: parsed.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
    });
  });
  await page.goto('http://localhost:1/');
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, ROOT_SID, { timeout: 15000 });
  // Bot 清单就绪后再种任务快照：挂靠腿（getBotById）首渲染即命中，断言无竞态。
  await botsFetched;
  wsSend({ type: 'activeBgTasks', tasks: bgTasksFixture() });
  await page.waitForTimeout(300);
}

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  return errors;
}

async function openPanel(page) {
  // 合并面板单一化批（2026-12-12）：入口 = 后台智能体键（同一 #bg-dropdown 载体）。
  await page.evaluate(() => document.getElementById('bgagent-indicator').click());
  await expect(page.locator('#bg-dropdown')).toBeVisible();
}

function taskRow(page, taskId) {
  return page.locator('#bg-dropdown .bg-section-tasks .bg-dropdown-list').first()
    .locator(`.bg-task-row[data-task-id="${taskId}"]`);
}

function openerChip(page, taskId) {
  // 行内双 chip（设备 + 谁开启）：本批断言面 = 「谁开启」槽位（排除设备 chip）。
  return taskRow(page, taskId).locator('.bg-task-meta .bg-task-origin:not(.bg-origin-device)');
}

test.beforeEach(async ({ page }) => {
  wsSend = null;
  await bootApp(page);
});

test('T1 bot-session task: chip = the owning Bot live name (Mashiro), not the root display name', async ({ page }) => {
  const errors = watchErrors(page);
  await openPanel(page);
  const chip = openerChip(page, 'job-from-bot');
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveText('Mashiro');
  // 链在场（单段）= 归属槽位样式；title 回答「谁开启」。
  await expect(chip).toHaveClass(/bg-origin-delegate/);
  await expect(chip).toHaveAttribute('title', '由 Mashiro 开启');
  expect(errors).toEqual([]);
});

test('T2 temp-session task: chip = the product temp appellation (临时会话), zero invented copy', async ({ page }) => {
  const errors = watchErrors(page);
  await openPanel(page);
  const chip = openerChip(page, 'job-from-temp');
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveText('临时会话');
  await expect(chip).toHaveAttribute('title', '由 临时会话 开启');
  expect(errors).toEqual([]);
});

test('T3 root-session task: chip = root display name (Spider) — legacy reading byte-identical', async ({ page }) => {
  const errors = watchErrors(page);
  await openPanel(page);
  const chip = openerChip(page, 'job-from-root');
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveText('Spider');
  await expect(chip).toHaveAttribute('title', '由 Spider 开启');
  expect(errors).toEqual([]);
});

test('T4 temp session attached to a Bot: chip = that Bot name via the botId leg (PsCube)', async ({ page }) => {
  const errors = watchErrors(page);
  await openPanel(page);
  const chip = openerChip(page, 'job-from-temp-owned');
  await expect(chip).toHaveCount(1);
  // fixture Bot 的 sessionId ≠ temp sid ⇒ 唯一命中腿 = uiBridge.getBotById(botId)。
  await expect(chip).toHaveText('PsCube');
  await expect(chip).toHaveAttribute('title', '由 PsCube 开启');
  expect(errors).toEqual([]);
});

test('T5 bot rename: after botUpdated force-refetch + re-render, chip follows the new name', async ({ page }) => {
  const errors = watchErrors(page);
  await openPanel(page);
  const chip = openerChip(page, 'job-from-bot');
  await expect(chip).toHaveText('Mashiro');
  // 改名（作者令：Bot 改名后新渲染要跟着变）：改载荷 → botUpdated（无 projectIds
  // ⇒ 强制重拉 Bot 清单）→ 重发任务快照（真实 WS 帧 → 既有处理器重渲染）。
  botsPayload = {
    bots: [
      { id: 'bot-default', name: 'Mashiro-Renamed', sessionId: BOT_SID },
      { id: 'bot-pscube', name: 'PsCube', sessionId: 'bot-sess-bot-pscube' },
    ],
  };
  const refetch = page.waitForRequest(/\/api\/bots/, { timeout: 15000 });
  wsSend({ type: 'botUpdated', botId: 'bot-default' });
  await refetch;
  // 等缓存真正落新名（botMode.getCachedBots 导出读点）再发快照——缓存更新本身
  // 不触发面板重绘，重绘触发器 = 重发的 activeBgTasks 帧（既有 WS 处理器）。
  await page.waitForFunction(async () => {
    const { getCachedBots } = await import('/js/botMode.js');
    const b = (getCachedBots() || []).find((x) => x && x.id === 'bot-default');
    return !!b && b.name === 'Mashiro-Renamed';
  }, null, { timeout: 15000 });
  wsSend({ type: 'activeBgTasks', tasks: bgTasksFixture() });
  await expect(chip).toHaveText('Mashiro-Renamed');
  await expect(chip).toHaveAttribute('title', '由 Mashiro-Renamed 开启');
  expect(errors).toEqual([]);
});
