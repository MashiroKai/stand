#!/usr/bin/env node
// tests/bg-resident-section.spec.mjs
// ─────────────────────────────────────────────────────────────────────────────
// 常驻进程统一批（2026-12-21，作者令「常驻进程是需要跟随stand启动而启动的」）
// 前端验收面：常驻进程**唯一入口** = 后台面板（#bg-dropdown）分节。
//
//   R1 分节在场：开后台面板 ⇒ .bg-section-daemons 可见，签 = 「常驻进程 · N」。
//   R2 行渲染：/api/daemons 夹具 ⇒ 每条一行（状态点/名/状态词/端口链/命令）。
//   R3 失败可见：crashed 行显示「异常退出 (code)」——失败要有状态可见。
//   R4 动作链路：行内停止键 ⇒ POST /api/daemons/:id/stop（发到后端才算数）。
//   R5 旧入口退役：自动任务面板（#reminder-panel）内**零**常驻进程痕迹
//      （无 [data-tab="daemon"]、无 .v2-daemon-row、无「常驻进程」分节签）。
//   R6 空节收节：0 条 ⇒ 整节 hidden（无内容不摆空壳）。
//   R7 手机层同一载体：390×844 页面化后台面板同样渲染分节。
//
// 用法：node tests/bg-resident-section.spec.mjs
// 装置：scripts/lib/visual-harness.mjs（零端口、MockWS、磁盘服务源树）；
// /api/daemons 用本 spec 的 route 处理器动态应答（记录方法+路径供 R4 断言）。
// ─────────────────────────────────────────────────────────────────────────────
import { launchBrowser, loadPlaywright, createSession, settle } from '../scripts/lib/visual-harness.mjs';

/** @type {{id:string, ok:boolean, note:string}[]} */
const checks = [];
/** @param {string} id @param {boolean} ok @param {string} note */
function check(id, ok, note) { checks.push({ id, ok, note }); return ok; }

const RUNNING = {
  id: 'dm-vite',
  name: '前端 dev server',
  status: 'running',
  port: 5173,
  portOpen: true,
  command: 'npm run dev -- --port 5173',
  autoStart: true,
  hasConfigPanel: false,
  recentOutput: 'VITE ready in 380 ms',
};
const CRASHED = {
  id: 'dm-api',
  name: '本地 API 桩',
  status: 'crashed',
  exitCode: 1,
  port: null,
  portOpen: false,
  command: 'node scripts/mock-api.mjs',
  autoStart: true,
  hasConfigPanel: false,
  recentOutput: 'Error: listen EADDRINUSE',
};

/** 在 harness 的 catch-all 之前挂 /api/daemons 动态应答（后注册者先命中）。
 *  @param {any} page @param {{list:any[]}} state @returns {{hits:string[]}} */
function interceptDaemons(page, state) {
  const hits = [];
  void page.route('**/api/daemons**', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname + (url.search || '');
    hits.push(`${req.method()} ${path}`);
    if (req.method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ daemons: state.list }) });
    }
    // 动作端点（start/stop/restart）与 autostart PUT：按乐观语义受理，并真正
    // 改夹具（状态迁移由后端 DaemonService 做的事在桩里同形复刻，供回读）。
    const m = path.match(/^\/api\/daemons\/([^/]+)(?:\/(start|stop|restart))?$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const act = m[2];
      const d = state.list.find((x) => x.id === id);
      if (d && act) d.status = act === 'stop' ? 'stopped' : 'running';
      if (d && req.method() === 'PUT') {
        try { Object.assign(d, JSON.parse(req.postData() || '{}')); } catch { /* 桩宽松 */ }
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    if (req.method() === 'DELETE') {
      const id = decodeURIComponent(path.replace(/^\/api\/daemons\//, ''));
      state.list = state.list.filter((x) => x.id !== id);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  return { hits };
}

/** 桌面：点后台智能体键开合并面板（唯一桌面入口，main.js 同路径；开合真源 = .hidden 取反）。 */
async function openBgPanel(session) {
  await session.page.evaluate(() => { /** @type {any} */ (document.getElementById('bgagent-indicator'))?.click(); });
  await session.page.waitForSelector('#bg-dropdown:not(.hidden)', { state: 'attached', timeout: 8000 });
  await settle(session.page, 500);
}

/** 自动任务面板（旧常驻进程宿主，证退役）。 */
async function openAutoTasks(session) {
  await session.page.evaluate(() => { /** @type {any} */ (document.getElementById('reminder-btn'))?.click(); });
  await session.page.waitForSelector('#reminder-panel.open', { state: 'attached', timeout: 8000 });
  await settle(session.page, 400);
}

async function runLeg(browser, spec, state) {
  const session = await createSession(browser, {
    width: spec.width, height: spec.height, hasTouch: spec.mobile, isMobile: spec.mobile, colorScheme: 'dark',
  });
  const tag = spec.id;
  // 腿间夹具隔离：拦截器会改写条目（stop/PUT），腿与腿不得共享对象引用。
  const legState = { list: structuredClone(state.list) };
  try {
    const { hits } = interceptDaemons(session.page, legState);
    await session.boot({ sessionId: 'resident-e2e-root', messages: [] });
    await session.frame({ type: 'eventTaskList', tasks: [] });
    await settle(session.page, 600);

    // 开后台面板前先开自动任务面板：证 R5（旧宿主零常驻痕迹）。
    if (!spec.mobile) {
      await openAutoTasks(session);
      const staleTab = await session.page.locator('#reminder-panel [data-tab="daemon"]').count();
      const staleRow = await session.page.locator('#reminder-panel .v2-daemon-row').count();
      const staleSec = await session.page.locator('#reminder-panel .v2-sec-label:has-text("常驻进程")').count();
      check(`${tag} R5 自动任务面板无常驻进程页签`, staleTab === 0, `data-tab=daemon ×${staleTab}`);
      check(`${tag} R5 自动任务面板无常驻进程行`, staleRow === 0, `v2-daemon-row ×${staleRow}`);
      check(`${tag} R5 自动任务面板无常驻进程分节`, staleSec === 0, `sec-label ×${staleSec}`);
      // 收回自动任务面板再继续：玻璃下拉与后台面板同域重叠，开着会拦截真实指针点击。
      await session.page.evaluate(() => { /** @type {any} */ (document.getElementById('reminder-btn'))?.click(); });
      await session.page.waitForFunction(
        () => !document.getElementById('reminder-panel')?.classList.contains('open'),
        null, { timeout: 8000 },
      );
      await settle(session.page, 400);
    }

    // R1/R2/R3：后台面板分节
    if (spec.mobile) {
      await session.page.evaluate(() => import('/js/mobile/navController.js').then((m) => m.pushPage('background')));
      await session.page.waitForSelector('#bg-dropdown:not(.hidden)', { state: 'attached', timeout: 8000 });
      await settle(session.page, 500);
    } else {
      await openBgPanel(session);
    }
    const sec = session.page.locator('.bg-section-daemons');
    await sec.waitFor({ state: 'attached', timeout: 8000 });
    // 启动取数到位再计数（init hydration；截住 5s 轮询间隙的「· 0」假空）。
    await session.page.waitForFunction(
      () => document.querySelectorAll('.bg-section-daemons .bg-daemon-row').length > 0,
      null, { timeout: 8000 },
    ).catch(() => { /* 由下方计数断言如实记失败 */ });
    const secVisible = await sec.isVisible();
    const label = (await sec.locator('.mh-bg-grp').textContent().catch(() => '')) || '';
    check(`${tag} R1 常驻进程分节在场`, secVisible, `visible=${secVisible}`);
    check(`${tag} R1b 分节签文案`, /常驻进程 · 1/.test(label.trim()), `label="${label.trim()}"`);

    const rows = await session.page.locator('.bg-section-daemons .bg-daemon-row').count();
    check(`${tag} R2 每条夹具一行`, rows === legState.list.length, `rows=${rows} fixtures=${legState.list.length}`);

    const crashedPill = (await session.page.locator('.bg-daemon-row[data-daemon-id="dm-api"] .bg-daemon-badge').textContent().catch(() => '')) || '';
    check(`${tag} R3 失败可见（异常退出+退出码）`, /异常退出\s*\(1\)/.test(crashedPill.trim()), `pill="${crashedPill.trim()}"`);
    const runningPill = (await session.page.locator('.bg-daemon-row[data-daemon-id="dm-vite"] .bg-daemon-badge').textContent().catch(() => '')) || '';
    check(`${tag} R3b 运行中状态词`, runningPill.trim() === '运行中', `pill="${runningPill.trim()}"`);
    const portLink = await session.page.locator('.bg-daemon-row[data-daemon-id="dm-vite"] .bg-daemon-port').count();
    check(`${tag} R2b 端口链在场`, portLink === 1, `portLink ×${portLink}`);

    // R4 动作链路：停止键 → POST /api/daemons/dm-vite/stop
    if (!spec.mobile) {
      await session.page.locator('.bg-daemon-row[data-daemon-id="dm-vite"] [data-daemon-act="stop"]').click();
      await settle(session.page, 600);
      const stopHit = hits.some((h) => h === 'POST /api/daemons/dm-vite/stop');
      check(`${tag} R4 停止键打到后端端点`, stopHit, `hits=${hits.filter((h) => h.includes('dm-vite')).join(' ; ') || '∅'}`);
      const stoppedPill = (await session.page.locator('.bg-daemon-row[data-daemon-id="dm-vite"] .bg-daemon-badge').textContent().catch(() => '')) || '';
      check(`${tag} R4b 停止后状态回读`, stoppedPill.trim() === '已停止', `pill="${stoppedPill.trim()}"`);
    }
  } finally {
    await session.close();
  }
}

// R6 空节收节（0 条 ⇒ hidden，不摆空壳）
async function runEmptyLeg(browser) {
  const session = await createSession(browser, { width: 1440, height: 900, colorScheme: 'dark' });
  try {
    interceptDaemons(session.page, { list: [] });
    await session.boot({ sessionId: 'resident-e2e-empty', messages: [] });
    await session.frame({ type: 'eventTaskList', tasks: [] });
    await settle(session.page, 600);
    await openBgPanel(session);
    const sec = session.page.locator('.bg-section-daemons');
    const attached = await sec.count();
    const hidden = attached > 0 ? !(await sec.isVisible()) : true;
    check('desktop R6 空节收节', hidden, `attached=${attached} hidden=${hidden}`);
  } finally {
    await session.close();
  }
}

const { browser } = await launchBrowser(loadPlaywright().mod, {});
try {
  await runLeg(browser, { id: 'desktop-1440x900', width: 1440, height: 900, mobile: false }, { list: [RUNNING, CRASHED] });
  await runLeg(browser, { id: 'mobile-390x844', width: 390, height: 844, mobile: true }, { list: [RUNNING, CRASHED] });
  await runEmptyLeg(browser);
} finally {
  await browser.close();
}

for (const c of checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.id} — ${c.note}`);
const failed = checks.filter((c) => !c.ok);
console.log(`\nbg-resident-section: ${checks.length - failed.length} PASS / ${failed.length} FAIL`);
process.exitCode = failed.length ? 1 : 0;
