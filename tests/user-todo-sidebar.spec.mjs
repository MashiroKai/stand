#!/usr/bin/env node
// user-todo-sidebar.spec.mjs — 用户待办（2026-12-23 作者令批）自足验收流（真 Chromium）。
//
// 覆盖：
//  ① 侧边栏入口存在于「收藏」按钮之后（收藏下方），面板可打开（registerSidePanel 挂上）；
//  ② badge = open 数（启动 REST 快照驱动；完成一条后减一）；
//  ③ 列表渲染（open/done/cancelled 过滤 tab 计数、逾期芯片、来源芯片、详情展开）；
//  ④ 勾完成 round-trip：点 .ut-check → POST /api/user-todos/mutate op=complete →
//     本地视图翻转 + badge 减一（bot 写一条 → 侧边栏出现 → 勾完成 的 UI 半程；
//     bot 写腿半程由 UserTodoToolSpec/UserTodoRoutes（REST 面）在 JVM 侧覆盖）；
//  ⑤ 截图：dark 列表态 / light 列表态 / 展开详情+新建表单 / 空态。
// 装置同 canvas-favorites-flow.spec.mjs：API 由本文件 page.route 装桩（后注册者优先）。
// 截图落 <primary>/.stand/tmp/sidebar-user-todo-20261223/evidence/screenshots/（工作区外）。
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const PRIMARY = ROOT.replace(/[\\/]\.stand[\\/]worktrees[\\/].*$/, ''); // Windows 反斜杠路径同款判定
const SHOT_DIR = join(PRIMARY, '.stand', 'tmp', 'sidebar-user-todo-20261223', 'evidence', 'screenshots');
const NOW = Date.now();
/** 种子：2 open（其一逾期）+ 1 done + 1 cancelled（引擎顺序 = store displayOrder）。 */
const SEED = [
  { id: 'ut-a1', title: '轮换 GitHub token', detail: '旧 token 明天过期，去 Settings → Developer settings 生成并回填密钥库。', sourceBot: 'Nebula', sourceSession: 's-1', status: 'open', createdAt: NOW - 3600e3, updatedAt: NOW - 3600e3, closedAt: null, dueAt: NOW - 60e3 },
  { id: 'ut-a2', title: '确认发布 2026.12.23-beta.3', detail: 'merge-train 已绿，等你点头。', sourceBot: 'kai', sourceSession: 's-2', status: 'open', createdAt: NOW - 120e3, updatedAt: NOW - 120e3, closedAt: null, dueAt: null },
  { id: 'ut-b1', title: '已完成的旧条目', detail: null, sourceBot: 'Nebula', sourceSession: 's-1', status: 'done', createdAt: NOW - 86400e3, updatedAt: NOW - 43200e3, closedAt: NOW - 43200e3, dueAt: null },
  { id: 'ut-c1', title: '已取消的旧条目', detail: '重复了，取消了。', sourceBot: 'kai', sourceSession: 's-2', status: 'cancelled', createdAt: NOW - 90000e3, updatedAt: NOW - 80000e3, closedAt: NOW - 80000e3, dueAt: null },
];

let mutateCalls = [];
function wireStubs(page, list) {
  let current = list.slice();
  mutateCalls = [];
  const apply = (body) => {
    const op = body.op || '';
    if (op === 'create') {
      current = [{ id: `ut-n${current.length + 1}`, title: body.title, detail: body.detail || null, sourceBot: null, sourceSession: null, status: 'open', createdAt: Date.now(), updatedAt: Date.now(), closedAt: null, dueAt: body.dueAt || null }, ...current];
    } else if (op === 'complete' || op === 'cancel' || op === 'reopen') {
      current = current.map((x) => x.id === body.id
        ? { ...x, status: op === 'complete' ? 'done' : op === 'cancel' ? 'cancelled' : 'open', closedAt: op === 'reopen' ? null : Date.now(), updatedAt: Date.now() }
        : x);
    } else if (op === 'update') {
      current = current.map((x) => x.id === body.id
        ? { ...x, title: body.title ?? x.title, detail: body.detail === '' ? null : (body.detail ?? x.detail), dueAt: body.dueAt === '' ? null : (body.dueAt || x.dueAt), updatedAt: Date.now() }
        : x);
    }
    const order = (a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1);
    return current.slice().sort((a, b) => order(a, b));
  };
  page.route('**/api/user-todos/mutate', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    mutateCalls.push(body);
    const todos = apply(body);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, todos }) });
  });
  page.route(/\/api\/user-todos$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, todos: current.slice().sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1)) }) }));
  return { get current() { return current; } };
}

const res = [];
const check = (name, ok, detail = '') => { res.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`); };

async function openTodosPanel(page) {
  await page.waitForSelector('#usertodo-btn', { state: 'attached', timeout: 20000 });
  await page.click('#usertodo-btn');
  await page.waitForFunction(() => document.getElementById('panel-usertodos')?.classList.contains('active'), { timeout: 10000 });
  await settle(page, 250);
}

const BOOT = { config: { llm: { providers: {} }, features: {} }, sessionId: 'user-todo-flow', messages: [] };

async function mainCase(browser, colorScheme, tag, store) {
  const s = await createSession(browser, { colorScheme });
  const page = s.page;
  wireStubs(page, SEED); // 桩在 boot 前挂上：启动期 GET /api/user-todos 即命中。
  await s.boot(BOOT);
  // 启动期同步已走桩；再 force 一次兜底（badge/面板视图收敛）。
  await page.evaluate(async () => { const m = await import('/js/userTodoStore.js'); await m.syncUserTodos({ force: true }); });
  await settle(page, 200);

  // ① 入口位置：收藏下方（DOM 序），面板可打开。
  const orderOk = await page.evaluate(() => {
    const fav = document.getElementById('favorites-btn');
    const todo = document.getElementById('usertodo-btn');
    return !!(fav && todo) && !!(fav.compareDocumentPosition(todo) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  check(`${tag}: 待办按钮在收藏按钮之后（收藏下方）`, orderOk);
  await openTodosPanel(page);
  check(`${tag}: 点开待办面板激活`, await page.evaluate(() => document.getElementById('panel-usertodos')?.classList.contains('active')));

  // ② badge = open 数。
  const badge = await page.$eval('#usertodo-btn .activity-badge', (e) => ({ hidden: e.hidden, text: e.textContent }));
  check(`${tag}: badge 显示未完成数 2`, !badge.hidden && badge.text === '2', JSON.stringify(badge));

  // ③ 列表与过滤 tab。
  const tabs = await page.$$eval('#panel-usertodos .ut-tab', (els) => els.map((e) => e.textContent.replace(/\s+/g, '')));
  check(`${tag}: 过滤 tab 计数（待处理2/已完成1/已取消1）`, /待处理2/.test(tabs[0] || '') && /已完成1/.test(tabs[1] || '') && /已取消1/.test(tabs[2] || ''), tabs.join('|'));
  const rows = await page.$$eval('#panel-usertodos .ut-item', (els) => els.map((e) => e.dataset.todoId));
  check(`${tag}: open 列表 2 条且 open 在前`, rows.join() === 'ut-a1,ut-a2', rows.join());
  const overdue = await page.$$eval('#panel-usertodos .ut-chip--overdue', (els) => els.length);
  check(`${tag}: 逾期芯片出现`, overdue === 1);
  const src = await page.$$eval('#panel-usertodos .ut-chip--src', (els) => els.map((e) => e.textContent));
  check(`${tag}: 来源芯片（来自 Nebula / kai）`, src.some((s) => s.includes('Nebula')) && src.some((s) => s.includes('kai')), src.join('|'));

  // 详情展开。
  await page.click('#panel-usertodos .ut-item-title');
  await settle(page, 120);
  check(`${tag}: 详情展开显示 detail`, await page.$eval('#panel-usertodos .ut-detail-text', (e) => e.textContent.includes('旧 token')));

  // ④ 勾完成 round-trip。
  await page.click('#panel-usertodos .ut-item[data-todo-id="ut-a1"] .ut-check');
  await page.waitForFunction(() => document.querySelectorAll('#panel-usertodos .ut-item').length === 1, { timeout: 8000 });
  const badge2 = await page.$eval('#usertodo-btn .activity-badge', (e) => e.textContent);
  check(`${tag}: 勾完成 → 列表剩 1 条、badge 减为 1`, badge2 === '1', badge2);
  check(`${tag}: mutate 收到 op=complete ut-a1`, mutateCalls.some((c) => c.op === 'complete' && c.id === 'ut-a1'), JSON.stringify(mutateCalls));

  await page.screenshot({ path: join(SHOT_DIR, `${tag}-list.png`), timeout: 8000 });

  // 新建表单（编辑器形态证据）。
  await page.click('#usertodo-new-btn');
  await settle(page, 120);
  await page.fill('#panel-usertodos .ut-composer .ut-input', '把桌面外接屏线换一根');
  await page.fill('#panel-usertodos .ut-composer .ut-textarea', '左边屏闪条，可能是线材老化。');
  await page.screenshot({ path: join(SHOT_DIR, `${tag}-composer.png`), timeout: 8000 });
  await page.click('#panel-usertodos .ut-composer .ut-btn--primary');
  await page.waitForFunction(() => document.querySelectorAll('#panel-usertodos .ut-item').length === 2, { timeout: 8000 });
  check(`${tag}: 新建落库并回列表`, mutateCalls.some((c) => c.op === 'create' && c.title === '把桌面外接屏线换一根'));

  // 空态（清空种子重拉）。
  await page.unroute(/\/api\/user-todos$/);
  await page.route(/\/api\/user-todos$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, todos: [] }) }));
  await page.evaluate(async () => { const m = await import('/js/userTodoStore.js'); await m.syncUserTodos({ force: true }); });
  await settle(page, 150);
  check(`${tag}: 空态文案`, await page.$eval('#panel-usertodos .ut-state', (e) => e.textContent.includes('暂无待办') || e.textContent.includes('Nothing')));
  await page.screenshot({ path: join(SHOT_DIR, `${tag}-empty.png`), timeout: 8000 });

  // 已完成 tab。
  await page.unroute(/\/api\/user-todos$/);
  await page.route(/\/api\/user-todos$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, todos: SEED }) }));
  await page.evaluate(async () => { const m = await import('/js/userTodoStore.js'); await m.syncUserTodos({ force: true }); });
  await settle(page, 150);
  await page.click('#panel-usertodos .ut-tab:nth-child(2)');
  await settle(page, 120);
  const doneRows = await page.$$eval('#panel-usertodos .ut-item', (els) => els.map((e) => e.dataset.todoId));
  check(`${tag}: 已完成 tab 只见 done 条目`, doneRows.join() === 'ut-b1', doneRows.join());

  await page.close();
}

async function main() {
  mkdirSync(SHOT_DIR, { recursive: true });
  const pwRes = loadPlaywright();
  const pw = pwRes.mod.playwright || pwRes.mod;
  const { browser, label } = await launchBrowser(pw);
  console.log(`[user-todo-sidebar] browser=${label} shots=${SHOT_DIR}`);
  try {
    await mainCase(browser, 'dark', 'dark');
    await mainCase(browser, 'light', 'light');
  } finally {
    await browser.close();
  }
  const bad = res.filter((r) => !r.ok).length;
  console.log(`[user-todo-sidebar] checks=${res.length} pass=${res.length - bad}`);
  if (bad) { console.error(`user-todo-sidebar: ${bad} failure(s)`); process.exit(1); }
  console.log('user-todo-sidebar: green');
}

main().catch((e) => { console.error(`user-todo-sidebar: ${e && e.message ? e.message.split('\n')[0] : e}`); process.exit(1); });
