#!/usr/bin/env node
// tests/bg-daemon-bot-groups.spec.mjs
// ─────────────────────────────────────────────────────────────────────────────
// #5820（常驻进程面板 UI：重排 + 按 Bot 区分）前端验收面。
// 唯一入口 = 后台面板（#bg-dropdown）「常驻进程」分节（bg-resident-section.spec
// 是既有契约 R1-R7，本文件只判新增行为，两份判据必须同时绿）：
//
//   G1 分组：ownerBotId 有归属 ⇒ 组头出镜（复用野节点分组头语言：
//      .bg-orphan-group + data-bg-orphan-group，标签不是行），组名 = Bot 快照名；
//      未归属条目归「未归属 / 全局」殿后。
//   G2 全无归属 ⇒ 零组头（单组平铺，不出「未归属」空签 —— 现状零回归）。
//   G3 状态语义化：crashed + exitCode 0 ⇒ 徽章「已退出」、点/徽章走中性档
//      （is-stopped，非红）；crashed + exitCode 1 ⇒ 「异常退出 (1)」红档不放宽。
//   G4 命令收敛：裸路径只显示可执行名 + 参数计数，完整命令走 title tooltip。
//   G5 头像注水：组头头像槽被 renderBotAvatarNode 节点填充（img 或 svg）。
//   G6 行集不破：组头是标签不是行 —— .bg-daemon-row 数 = 夹具数。
//
// 用法：
//   node tests/bg-daemon-bot-groups.spec.mjs                # 判当前源树
//   node tests/bg-daemon-bot-groups.spec.mjs --shots <dir>  # 另存截图
//   node tests/bg-daemon-bot-groups.spec.mjs --shots-only --shots <dir> [--web-root <dir>]
//                                                           # 只出图不判（改前/改后对照）
// 退出码：全 PASS → 0；有 FAIL → 1。
// ─────────────────────────────────────────────────────────────────────────────
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchBrowser, loadPlaywright, createSession, settle, setWebRoot, webRoot } from '../scripts/lib/visual-harness.mjs';

const argv = process.argv.slice(2);
const argOf = (/** @type {string} */ n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const shotsAt = argOf('--shots');
const shotsOnly = argv.includes('--shots-only');
const shotsDir = shotsAt ? resolve(shotsAt) : null;
const webRootArg = argOf('--web-root');
if (webRootArg) setWebRoot(webRootArg);

/** @type {{id:string, ok:boolean, note:string}[]} */
const checks = [];
/** @param {string} id @param {boolean} ok @param {string} note */
function check(id, ok, note) { checks.push({ id, ok, note }); return ok; }

const BOT_SPIDER = 'bot-spider';
const BOT_GUARD = 'bot-guard';

/** 混合夹具：两个 Bot 有归属 + 一条未归属；覆盖 running / crashed(0) / crashed(1) / stopped。 */
const MIXED = [
  {
    id: 'dm-vite', name: '前端 dev server', status: 'running', port: 5173, portOpen: true,
    command: ['npm', 'run', 'dev', '--', '--port', '5173'], autoStart: true, hasConfigPanel: false,
    recentOutput: 'VITE ready in 380 ms', ownerBotId: BOT_SPIDER,
  },
  {
    id: 'dm-proxy', name: 'USTC 中转号池代理', status: 'crashed', exitCode: 0, port: null, portOpen: false,
    command: ['D:\\stand-cache\\toolchain\\node\\node-v22.20.0-win-x64\\node.exe', 'pool-proxy.mjs'],
    autoStart: true, hasConfigPanel: false, recentOutput: '', ownerBotId: BOT_GUARD,
  },
  {
    id: 'dm-api', name: '本地 API 桩', status: 'crashed', exitCode: 1, port: null, portOpen: false,
    command: ['node', 'scripts/mock-api.mjs'], autoStart: true, hasConfigPanel: false,
    recentOutput: 'Error: listen EADDRINUSE', ownerBotId: BOT_SPIDER,
  },
  {
    id: 'dm-plain', name: '无归属服务', status: 'stopped', exitCode: null, port: null, portOpen: false,
    command: 'node scripts/mock-api.mjs', autoStart: false, hasConfigPanel: false, recentOutput: '',
  },
];

/** 全无归属夹具（G2：零组头回归钉）。 */
const UNASSIGNED_ONLY = [
  {
    id: 'dm-vite', name: '前端 dev server', status: 'running', port: 5173, portOpen: true,
    command: ['npm', 'run', 'dev'], autoStart: true, hasConfigPanel: false,
    recentOutput: 'VITE ready in 380 ms',
  },
];

/** 在 harness 的 catch-all 之前挂 /api/daemons 动态应答。 */
function interceptDaemons(page, state) {
  void page.route('**/api/daemons**', (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ daemons: state.list }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
}

/** Bot 快照注种（组名/头像数据面；setCachedBots 自带 BOT_CACHE_UPDATED 广播）。
 *  avatar 取 botAvatarMark 口径（color/pattern/palette）。 */
async function seedBots(session) {
  await session.page.evaluate(async () => {
    const m = await import('/js/botMode.js');
    m.setCachedBots([
      { id: 'bot-spider', name: 'Spider', avatar: { color: '#5b7fbf', pattern: '123456789' } },
      { id: 'bot-guard', name: '守卫', avatar: { color: '#07c160', pattern: '987654321' } },
    ]);
  });
}

async function openBgPanel(session) {
  await session.page.evaluate(() => { /** @type {any} */ (document.getElementById('bgagent-indicator'))?.click(); });
  await session.page.waitForSelector('#bg-dropdown:not(.hidden)', { state: 'attached', timeout: 8000 });
  await settle(session.page, 500);
}

async function runLeg(browser, spec, fixtures) {
  const session = await createSession(browser, {
    width: spec.width, height: spec.height, colorScheme: spec.colorScheme,
  });
  const tag = `${spec.id}/${spec.colorScheme}`;
  const state = { list: structuredClone(fixtures) };
  try {
    interceptDaemons(session.page, state);
    await session.boot({ sessionId: 'daemon-groups-root', messages: [] });
    await session.frame({ type: 'eventTaskList', tasks: [] });
    await settle(session.page, 600);
    await seedBots(session);
    await openBgPanel(session);
    await session.page.waitForFunction(
      () => document.querySelectorAll('.bg-section-daemons .bg-daemon-row').length > 0,
      null, { timeout: 8000 },
    ).catch(() => { /* 由下方断言如实记失败 */ });
    await settle(session.page, 300);

    if (shotsDir) {
      mkdirSync(shotsDir, { recursive: true });
      const sec = await session.page.locator('.bg-section-daemons').boundingBox().catch(() => null);
      if (sec) {
        await session.page.screenshot({
          path: join(shotsDir, `bg-daemon-groups-${tag.replace('/', '-')}.png`),
          animations: 'disabled',
          clip: { x: Math.max(0, sec.x - 8), y: Math.max(0, sec.y - 8), width: sec.width + 16, height: sec.height + 16 },
        });
      } else {
        await session.page.screenshot({ path: join(shotsDir, `bg-daemon-groups-${tag.replace('/', '-')}-full.png`), animations: 'disabled' });
      }
    }
    if (shotsOnly) return;

    const list = session.page.locator('.bg-section-daemons .bg-daemon-list');

    // ── G1 分组 ────────────────────────────────────────────────────────────
    const heads = await list.locator('.bg-orphan-group[data-bg-orphan-group="1"]').count();
    check(`${tag} G1a 组头出镜（3 组：Spider/守卫/未归属）`, heads === 3, `heads=${heads}`);
    const headNames = await list.locator('.bg-orphan-group .bg-orphan-group-name').allTextContents();
    check(`${tag} G1b 组名顺序（未归属殿后）`,
      JSON.stringify(headNames.map((s) => s.trim())) === JSON.stringify(['Spider', '守卫', '未归属 / 全局']),
      `names=${JSON.stringify(headNames.map((s) => s.trim()))}`);
    // DOM 序 = 组头与其行交错（Spider: vite+api → 守卫: proxy → 未归属: plain）
    const domSeq = await session.page.evaluate(() => {
      const el = document.querySelector('.bg-section-daemons .bg-daemon-list');
      if (!el) return [];
      return [...el.children].map((n) => (n.classList.contains('bg-daemon-row') ? `row:${n.getAttribute('data-daemon-id')}` : 'head'));
    });
    check(`${tag} G1c 组内条目随组头`,
      JSON.stringify(domSeq) === JSON.stringify(['head', 'row:dm-vite', 'row:dm-api', 'head', 'row:dm-proxy', 'head', 'row:dm-plain']),
      `seq=${JSON.stringify(domSeq)}`);

    // ── G3 状态语义化 ──────────────────────────────────────────────────────
    const proxyBadge = await list.locator('.bg-daemon-row[data-daemon-id="dm-proxy"] .bg-daemon-badge').textContent();
    check(`${tag} G3a 退出码 0 =「已退出」`, proxyBadge.trim() === '已退出', `pill="${proxyBadge.trim()}"`);
    const proxyBadgeCls = await session.page.evaluate(() => {
      const el = document.querySelector('.bg-daemon-row[data-daemon-id="dm-proxy"] .bg-daemon-badge');
      return el ? el.className : '';
    });
    check(`${tag} G3b 退出码 0 非红档（is-stopped）`, /\bis-stopped\b/.test(proxyBadgeCls) && !/\bis-crashed\b/.test(proxyBadgeCls), `cls="${proxyBadgeCls}"`);
    const proxyDotCls = await session.page.evaluate(() => {
      const el = document.querySelector('.bg-daemon-row[data-daemon-id="dm-proxy"] .bg-daemon-dot');
      return el ? el.className : '';
    });
    check(`${tag} G3c 退出码 0 点不红`, /\bstopped\b/.test(proxyDotCls) && !/\bcrashed\b/.test(proxyDotCls), `dot="${proxyDotCls}"`);
    const apiBadge = await list.locator('.bg-daemon-row[data-daemon-id="dm-api"] .bg-daemon-badge').textContent();
    check(`${tag} G3d 退出码 1 仍「异常退出 (1)」`, apiBadge.trim() === '异常退出 (1)', `pill="${apiBadge.trim()}"`);
    const apiDotCls = await session.page.evaluate(() => {
      const el = document.querySelector('.bg-daemon-row[data-daemon-id="dm-api"] .bg-daemon-dot');
      return el ? el.className : '';
    });
    check(`${tag} G3e 退出码 1 点仍红`, /\bcrashed\b/.test(apiDotCls), `dot="${apiDotCls}"`);

    // ── G4 命令收敛 ────────────────────────────────────────────────────────
    const cmd = await session.page.evaluate(() => {
      const el = document.querySelector('.bg-daemon-row[data-daemon-id="dm-proxy"] .bg-daemon-cmd');
      return el ? { text: el.textContent, title: el.getAttribute('title') } : null;
    });
    check(`${tag} G4a 只亮可执行名 + 参数计数`, !!cmd && cmd.text.trim() === 'node.exe · 1 参数', `text="${cmd ? cmd.text.trim() : ''}"`);
    check(`${tag} G4b 完整命令走 tooltip`,
      !!cmd && cmd.title === 'D:\\stand-cache\\toolchain\\node\\node-v22.20.0-win-x64\\node.exe pool-proxy.mjs',
      `title="${cmd ? cmd.title : ''}"`);

    // ── G5 头像注水 / G6 行集 ──────────────────────────────────────────────
    const avatarInfo = await session.page.evaluate(() => {
      const slots = [...document.querySelectorAll('.bg-section-daemons .bg-daemon-group-avatar')];
      return {
        total: slots.length,
        filled: slots.filter((s) => s.querySelector('img, svg')).length,
      };
    });
    check(`${tag} G5 组头头像注水（2 个 Bot 组槽全填）`, avatarInfo.total === 2 && avatarInfo.filled === 2,
      `slots=${avatarInfo.total} filled=${avatarInfo.filled}`);
    const rowCount = await list.locator('.bg-daemon-row').count();
    check(`${tag} G6 行集 = 夹具数（组头不是行）`, rowCount === fixtures.length, `rows=${rowCount} fixtures=${fixtures.length}`);
  } catch (error) {
    check(`${tag} 运行`, false, String(error && error.message ? error.message : error).split('\n')[0]);
  } finally {
    await session.close();
  }
}

/** G2 回归钉：全无归属 ⇒ 零组头（现状平铺零回归）。 */
async function runUnassignedLeg(browser) {
  const session = await createSession(browser, { width: 1440, height: 900, colorScheme: 'dark' });
  try {
    const state = { list: structuredClone(UNASSIGNED_ONLY) };
    interceptDaemons(session.page, state);
    await session.boot({ sessionId: 'daemon-groups-plain', messages: [] });
    await session.frame({ type: 'eventTaskList', tasks: [] });
    await settle(session.page, 600);
    await openBgPanel(session);
    await session.page.waitForFunction(
      () => document.querySelectorAll('.bg-section-daemons .bg-daemon-row').length > 0,
      null, { timeout: 8000 },
    ).catch(() => { /* 由下方断言如实记失败 */ });
    const heads = await session.page.locator('.bg-section-daemons .bg-daemon-list .bg-orphan-group').count();
    const rows = await session.page.locator('.bg-section-daemons .bg-daemon-row').count();
    check('desktop/dark G2 全无归属零组头', heads === 0 && rows === 1, `heads=${heads} rows=${rows}`);
  } finally {
    await session.close();
  }
}

const { browser } = await launchBrowser(loadPlaywright().mod, {});
const legs = [
  { id: 'desktop-1440x900', width: 1440, height: 900, colorScheme: 'dark' },
  { id: 'desktop-1440x900', width: 1440, height: 900, colorScheme: 'light' },
];
try {
  for (const leg of legs) await runLeg(browser, leg, MIXED);
  if (!shotsOnly) await runUnassignedLeg(browser);
} finally {
  await browser.close();
}

if (shotsOnly) {
  console.log(`bg-daemon-bot-groups: shots-only done → ${shotsDir || '(no --shots dir)'} · web-root = ${webRoot()}`);
} else {
  for (const c of checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.id} — ${c.note}`);
  const failed = checks.filter((c) => !c.ok);
  console.log(`\nbg-daemon-bot-groups: ${checks.length - failed.length} PASS / ${failed.length} FAIL · web-root = ${webRoot()}`);
  process.exitCode = failed.length ? 1 : 0;
}
