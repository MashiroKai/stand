#!/usr/bin/env node
// mobile-bgpanel-avatar-badge.spec.mjs — 手机「后台任务」页头像一致性 + 顶部徽章稳定（独立 runner）
//
// 批：手机面板头像一致性（作者报障 2026-12-22 22:13「后台智能体为什么头像一半有
// 一半无 而且顶部的后台任务 好像会不显示」，真机截图 IMG_2869）。
//
// 口径（自足 mock，不依赖真实实例/登录）：
//   · web-root = 本仓 src/main/resources/web（静态树伺服）；4 个被改文件按 A/B
//     双 context 分别伺服——before = 本批基线 rev（--base-rev，默认 6b16346a5 =
//     #5848 合入适配二）的 git blob，after = 工作树现文件。唯一差异 = 4 文件。
//   · WS mock：sessionList（bot 会话）/ activeBgTasks（1 运行任务）/ activeAgents
//     （3 个 delegate 行，ownerBotId=bot-default，头像 = mock PNG）。
//   · 阶段一（基线一致）：头像 PNG 正常 ⇒ 面板智能体行胶囊全 img（两 context 同）。
//   · 阶段二（失败复现）：头像 API 翻 404 + WS 重推 activeAgents（触发 reconcile
//     重建 img）⇒ 胶囊回落像素身份标识（= 作者截图「● Mashiro」形态）。
//   · 阶段三（自愈分界）：头像 API 恢复 ⇒ after 靠 2s 退避重试拍把 img 换回
//     （自愈）；before 无重试链 ⇒ 永久回落（差异点 = 本批修复面）。
//   · 徽章稳定：开面板前后顶栏徽章数字不得跳变（badge == rows 同缝），before/after
//     各记录；after 断言相等，before 仅记录对照（其口径分歧即修复对象）。
//
// 用法：node tests/mobile-bgpanel-avatar-badge.spec.mjs [--base-rev <sha>] [--out <dir>]
//   退出码 0 = after 全绿；1 = 有 FAIL。截图/报告落 --out（默认 .stand/tmp/<批>/evidence）。

import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(REPO, 'src', 'main', 'resources', 'web');
// 证据落主检出的 .stand/tmp（worktree 内不落过程产物）。
const OUT = resolve(arg('--out', 'D:/stand/stand/.stand/tmp/bgpanel-avatar-badge-20261222/evidence'));
mkdirSync(OUT, { recursive: true });
const BASE_REV = arg('--base-rev', '6b16346a5');

const PATCHED = [
  'js/botAvatar.js',
  'js/components/botIdentityPill.js',
  'js/main/bgAgents.js',
  'js/mobile/chatChrome.js',
];

/** HEAD 基线版 4 文件内容（git blob 直读，缓存）。 */
const beforeFiles = new Map();
for (const rel of PATCHED) {
  const blob = execFileSync('git', ['-C', REPO, 'show', `${BASE_REV}:src/main/resources/web/${rel}`], { maxBuffer: 32 * 1024 * 1024 });
  beforeFiles.set(rel, blob);
}

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2',
};
// 1×1 蓝色 PNG（合法头像字节）。
const AVATAR_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const SID = 'bot-sess-test1';
const T0 = Date.now();
const NO_STORE = { 'Cache-Control': 'no-store' };
const agentsFrame = (tag) => JSON.stringify({
  type: 'activeAgents',
  agents: ['a', 'b', 'c'].map((k) => ({
    agentId: `subtask-${k}-${tag}`,
    agentName: `回归代理-${k}`,
    task: '头像一致性回归任务',
    sessionId: `subtask-${k}-${tag}`,
    rootSessionId: SID,
    ownerBotId: 'bot-default',
    ownerBotName: 'Mashiro',
    status: 'processing',
    startedAt: T0 - 120_000,
  })),
});
const bgTasksFrame = () => JSON.stringify({
  type: 'activeBgTasks',
  tasks: {
    [SID]: [
      { taskId: 'bg-1', description: '跑面板徽章回归', status: 'running', startedAt: T0 - 65_000, sessionId: SID, kind: 'local', origin: 'nebula', heartbeat: { idleMs: 3000, outputLines: 14 } },
    ],
  },
});

/** 组一个 context 的全量 route（before/after 仅 4 文件内容不同）。 */
async function runScenario(browser, { label, usePatched }) {
  const report = { label, usePatched, steps: [], asserts: [], screenshots: [] };
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: 'light',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  let avatarFail = false;
  let wsRef = null;
  page.on('pageerror', (e) => report.steps.push({ pageError: String(e).slice(0, 200) }));

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'bgpanel-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    try { Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve() }); } catch { /* ignore */ }
  });

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    // 4 个被改文件：after = 工作树，before = 基线 blob
    for (const rel of PATCHED) {
      if (p === `/js/${rel.slice(3)}` || p === `/${rel}` || p.endsWith('/' + rel)) {
        const body = usePatched ? readFileSync(join(WEB, rel)) : beforeFiles.get(rel);
        return route.fulfill({ status: 200, contentType: 'text/javascript', body });
      }
    }
    if (url.pathname === '/favicon.ico') return route.fulfill({ status: 200, contentType: 'image/x-icon', body: '' });
    if (p === '/api/bots') {
      return route.fulfill({ status: 200, headers: NO_STORE, contentType: 'application/json', body: JSON.stringify({ bots: [{ id: 'bot-default', name: 'Mashiro', avatarUrl: '/api/bots/bot-default/avatar', updatedAt: '7' }] }) });
    }
    if (p === '/api/bots/bot-default/avatar') {
      return avatarFail
        ? route.fulfill({ status: 404, headers: NO_STORE, contentType: 'text/plain', body: 'mock avatar down' })
        : route.fulfill({ status: 200, headers: NO_STORE, contentType: 'image/png', body: AVATAR_PNG });
    }
    if (p.startsWith('/api/subagent-tasks')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rootSessionId: SID, tasks: [] }) });
    }
    if (p.startsWith('/api/sessions')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: '回归主会话', agentName: 'Nebula' }], activeId: SID }) });
    }
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    wsRef = ws;
    const send = (s) => { try { ws.send(s); } catch { /* ignore */ } };
    send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: '回归主会话', agentName: 'Nebula' }], folders: [], activeId: SID }));
    send(bgTasksFrame());
    send(agentsFrame('v1'));
  });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const snapshot = () => page.evaluate(() => {
    const dd = document.getElementById('bg-dropdown');
    const agentRows = dd ? dd.querySelectorAll('.bg-section-agents .bg-task-row').length : 0;
    const taskRows = dd ? dd.querySelectorAll('.bg-section-tasks .bg-task-row').length : 0;
    const pills = dd ? [...dd.querySelectorAll('.bg-section-agents .bg-task-row')].map((row) => {
      const key = row.getAttribute('data-bg-key') || row.getAttribute('data-node-session-id') || '';
      const pill = row.querySelector('[data-bot-identity-pill="1"]');
      const av = pill ? pill.querySelector(':scope > .bot-identity-pill-av') : null;
      return {
        key,
        av: av ? [...av.children].map((c) => c.tagName.toLowerCase()) : ['NO-AV'],
      };
    }) : [];
    const badge = document.querySelector('#bot-mobile-topbar-pill [data-bot-action="bg-agents"] .bot-pill-badge');
    return {
      panelHidden: dd ? dd.classList.contains('hidden') : null,
      agentRows, taskRows, pills,
      badgeHidden: badge ? badge.hidden : null,
      badgeText: badge ? badge.textContent : null,
      pillVisible: (() => { const el = document.querySelector('#bot-mobile-topbar-pill'); return el ? !el.hidden : null; })(),
    };
  });

  const openPanel = async () => {
    const via = await page.evaluate(() => {
      const pill = document.querySelector('#bot-mobile-topbar-pill [data-bot-action="bg-agents"]');
      if (pill && !pill.closest('#bot-mobile-topbar-pill').hidden) { pill.click(); return 'pill'; }
      const ind = document.getElementById('bgagent-indicator');
      if (ind) { ind.click(); return 'indicator'; }
      return null;
    });
    await sleep(1800);
    return via;
  };

  await page.goto('http://localhost.bgpanel.test/', { waitUntil: 'load' });
  await sleep(3500);
  const beforeOpen = await snapshot();
  report.steps.push({ phase: 'before-open', beforeOpen });
  const via = await openPanel();
  await sleep(1500);
  const opened = await snapshot();
  report.steps.push({ phase: 'opened', via, opened });
  report.screenshots.push(await page.screenshot({ path: join(OUT, `${label}-01-opened.png`) }).then(() => join(OUT, `${label}-01-opened.png`)));

  // ── 阶段一：基线（头像可用）⇒ 胶囊全 img ──
  const phase1Ok = opened.pills.length > 0 && opened.pills.every((p) => p.av.length === 1 && p.av[0] === 'img');
  report.asserts.push({ name: 'phase1-baseline-all-img', pass: phase1Ok, detail: opened.pills });

  // ── 阶段二：头像 404 复现（真实链路）⇒ 全列表回落像素身份标识。
  //    CDP 禁缓存：同 URL 已解码图像否则被 Chromium 内存缓存复用（不进网络栈、
  //    route/404 不可达）。注意：每帧 hydrate 会全量重建所有行头像（applyPillState
  //    replaceChildren），故旧行也随帧重新请求而一起回落——作者截图「一半有一半无」
  //    的行间差异源于网络层逐请求时序，机械复现取「全体回落」等价形态（同一回落链）。
  //    A/B 分界在阶段三：before 无重试链永久回落，after 退避自愈回到 img。──
  avatarFail = true;
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (wsRef) wsRef.send(agentsFrame('v2'));
  await sleep(1800);
  const failed = await snapshot();
  report.steps.push({ phase: 'avatar-404', failed });
  report.screenshots.push(await page.screenshot({ path: join(OUT, `${label}-02-fallback.png`) }).then(() => join(OUT, `${label}-02-fallback.png`)));
  const phase2Ok = failed.pills.length > 0 && failed.pills.every((p) => p.av.length === 1 && p.av[0] === 'svg');
  report.asserts.push({ name: 'phase2-fallback-all-svg', pass: phase2Ok, detail: failed.pills });

  // ── 阶段三：头像恢复 ⇒ after 靠 2s 退避重试拍把 img 换回（自愈、全列表一致）；
  //    before 无重试链 ⇒ 新行永久回落（仍两副面孔）──
  avatarFail = false;
  await sleep(4000); // 第一拍 2s（原 URL）+ 余量
  const healed = await snapshot();
  report.steps.push({ phase: 'avatar-restored', healed });
  report.screenshots.push(await page.screenshot({ path: join(OUT, `${label}-03-settled.png`) }).then(() => join(OUT, `${label}-03-settled.png`)));
  const phase3Ok = healed.pills.length > 0 && healed.pills.every((p) => p.av.length === 1 && p.av[0] === 'img');
  report.asserts.push({ name: 'phase3-selfheal-all-img', pass: phase3Ok, detail: healed.pills, expectHeal: usePatched });

  // ── 徽章稳定（开面板前后不跳变；badge == 面板行数）──
  const badgeStable = beforeOpen.badgeText !== null
    && String(beforeOpen.badgeText) === String(opened.badgeText)
    && beforeOpen.badgeHidden === opened.badgeHidden;
  const badgeEqualsRows = opened.badgeHidden === false
    && Number(opened.badgeText) === (opened.agentRows + opened.taskRows);
  report.asserts.push({ name: 'badge-stable-across-open', pass: badgeStable, detail: { beforeOpen: beforeOpen.badgeText, opened: opened.badgeText } });
  report.asserts.push({ name: 'badge-equals-rows', pass: badgeEqualsRows, warnOnly: true, detail: { badge: opened.badgeText, rows: opened.agentRows + opened.taskRows } });

  // ── 暗色主题（after only）：面板可读 + 截图 ──
  if (usePatched) {
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(600);
    report.screenshots.push(await page.screenshot({ path: join(OUT, `${label}-04-dark.png`) }).then(() => join(OUT, `${label}-04-dark.png`)));
    const dark = await snapshot();
    report.asserts.push({ name: 'dark-theme-pills-img', pass: dark.pills.every((p) => p.av.length === 1 && p.av[0] === 'img'), detail: dark.pills });
    await page.emulateMedia({ colorScheme: 'light' });
  }

  await ctx.close();
  return report;
}

const browser = await chromium.launch();
const results = [];
try {
  results.push(await runScenario(browser, { label: 'before', usePatched: false }));
  results.push(await runScenario(browser, { label: 'after', usePatched: true }));
} finally {
  await browser.close();
}

const after = results.find((r) => r.label === 'after');
const hardFails = after.asserts.filter((a) => !a.warnOnly && !a.pass);
const warns = after.asserts.filter((a) => a.warnOnly && !a.pass);
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ baseRev: BASE_REV, results, hardFails, warns }, null, 2));
console.log('=== BEFORE asserts ===');
for (const a of results[0].asserts) console.log(`[${a.pass ? 'PASS' : 'FAIL'}]${a.warnOnly ? '(warn)' : ''} ${a.name} ${JSON.stringify(a.detail).slice(0, 160)}`);
console.log('=== AFTER asserts ===');
for (const a of after.asserts) console.log(`[${a.pass ? 'PASS' : 'FAIL'}]${a.warnOnly ? '(warn)' : ''} ${a.name} ${JSON.stringify(a.detail).slice(0, 160)}`);
console.log(`screenshots: ${after.screenshots.concat(results[0].screenshots).join(', ')}`);
process.exit(hardFails.length ? 1 : 0);
