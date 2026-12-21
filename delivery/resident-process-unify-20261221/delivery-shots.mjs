// delivery-shots.mjs — 生成 delivery/resident-process-unify-20261221/{before,after}.png
// before = feat/base 检出的自动任务面板常驻进程页签（旧宿主）；after = 本分支后台面板常驻进程分节（唯一入口）。
// 用法：node delivery/resident-process-unify-20261221/delivery-shots.mjs   （在 worktree 根运行）
import { launchBrowser, loadPlaywright, createSession, settle } from '../../scripts/lib/visual-harness.mjs';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = [
  { id: 'dm-vite', name: '前端 dev server', status: 'running', port: 5173, portOpen: true, command: 'npm run dev -- --port 5173', autoStart: true, hasConfigPanel: false, recentOutput: 'VITE ready in 380 ms' },
  { id: 'dm-api', name: '本地 API 桩', status: 'crashed', exitCode: 1, port: null, portOpen: false, command: 'node scripts/mock-api.mjs', autoStart: true, hasConfigPanel: false, recentOutput: 'Error: listen EADDRINUSE' },
];
const state = { list: structuredClone(FIXTURES) };

async function bootWithDaemons(session) {
  await session.page.route('**/api/daemons**', (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ daemons: state.list }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await session.boot({ sessionId: 'delivery-shots', messages: [] });
  await session.frame({ type: 'eventTaskList', tasks: [] });
  await settle(session.page, 800);
}

async function main() {
  const { browser } = await launchBrowser(loadPlaywright().mod, {});
  try {
    // BEFORE：feat/base web 根（外部传入 NEBFLOW_WEB_ROOT 指向 base-check 检出）——自动任务面板的常驻进程页签。
    if (process.env.NEBFLOW_WEB_ROOT) {
      const s1 = await createSession(browser, { width: 1440, height: 900, colorScheme: 'dark' });
      await bootWithDaemons(s1);
      await s1.page.evaluate(() => { document.getElementById('reminder-btn')?.click(); });
      await s1.page.waitForSelector('#reminder-panel.open', { state: 'attached', timeout: 8000 });
      await settle(s1.page, 500);
      await s1.page.screenshot({ path: join(HERE, 'before.png'), animations: 'disabled' });
      await s1.close();
      console.log('before.png written (NEBFLOW_WEB_ROOT=' + process.env.NEBFLOW_WEB_ROOT + ')');
    } else {
      console.log('skip before.png (set NEBFLOW_WEB_ROOT to the feat/base checkout web dir)');
    }
    // AFTER：本分支——后台面板常驻进程分节（唯一入口）。
    const s2 = await createSession(browser, { width: 1440, height: 900, colorScheme: 'dark' });
    await bootWithDaemons(s2);
    await s2.page.evaluate(() => { document.getElementById('bgagent-indicator')?.click(); });
    await s2.page.waitForSelector('#bg-dropdown:not(.hidden)', { state: 'attached', timeout: 8000 });
    await s2.page.waitForFunction(() => document.querySelectorAll('.bg-section-daemons .bg-daemon-row').length > 0, null, { timeout: 8000 });
    await settle(s2.page, 500);
    await s2.page.screenshot({ path: join(HERE, 'after.png'), animations: 'disabled' });
    await s2.close();
    console.log('after.png written (worktree web root)');
  } finally {
    await browser.close();
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
