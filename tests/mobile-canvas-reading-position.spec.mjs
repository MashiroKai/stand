#!/usr/bin/env node
// mobile-canvas-reading-position.spec.mjs — #5433 阅读位置记忆闸（真浏览器，390×844 / 320×568）
//
// 作者报障 2026-12-19 01:54：「切换标签页要记住上次阅读位置」。
// 验收口径：每个标签页各自记住滚动位置，切走再切回恢复到原位置；标签列表刷新后还在的话，
// 位置也跟着恢复（与标签持久化同生命周期）。测：滚到中部切走切回、刷新后切回，读数一致。
//
// 根因（手机层）：navController.adoptActiveDoc() 把活动 pane appendChild 进 .mf-cv-host
// 时 Chromium 把滚动盒 scrollTop 归零（re-parent artifact）；旧版 canvas-tab-activated
// 恢复在 append 之前（目标 pane 还在隐藏的 #canvas-content 里，写 scrollTop 无效）。
// 本档在真页面用真触摸点按小点切签（390×844 与 320 宽）：
//   R1  滚到中部切走：B 滚到中部 → 点小点切 A（active 真换 + A 未滚过起始 0 = 负控）
//   R2  切回恢复：A 滚到另一值 → 切回 B ⇒ B 读数 == B 目标（±2px）
//   R3  各自独立：再切到 A ⇒ A 读数 == A 目标（±2px）
//   R4  刷新后恢复：B 滚到新值 → 刷新页面（标签从持久化恢复）⇒ 活动签 B 读数 == 刷新前
//   R5  刷新后切回：刷新后切到 A ⇒ A 读数仍 == A 目标；切回 B ⇒ B 仍 == 刷新前
//   N1  负控：每次点按后 active 必须真的换签；未滚过的签起始读数为 0（判据不恒真）
//   N2  灵敏度负控：修前同一流程切回 B 读数为 0（见 evidence/before/repro-5433.json：
//       top=0 而 mdPos=6078/7696 等）；本档在修前源码上 R2/R3/R5 必红。
//
// 数据面 = 自包含（静态 servers + WS/ticket 夹具 + /api/canvas-tabs GET/PUT 内存归档）。
// 运行：node tests/mobile-canvas-reading-position.spec.mjs
// 证据：EVIDENCE_DIR（默认 /tmp/canvas-reading-position）。

import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installTicketMock } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '../src/main/resources/web');
const OUT = process.env.EVIDENCE_DIR || '/tmp/canvas-reading-position';
const PORT = Number(process.env.PORT || 8252);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const readings = { viewports: {} };
function ok(name, cond, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (cond) pass++; else fail++;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
};
const server = createServer((req, res) => {
  const url = new URL(req.url, BASE);
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const b = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' });
    res.end(b);
  } catch { if (!res.headersSent) { res.writeHead(404); res.end(); } else res.end(); }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();

const DOC_A = '/tmp/mf-reading/doc-a.md';
const DOC_B = '/tmp/mf-reading/doc-b.md';
const mdFixture = (title) => `# ${title}\n\n${Array.from({ length: 220 }, (_, i) => `## ${title} · 小节 ${i}\n\n这是 ${title} 的第 ${i} 段正文，用于产生足够长的滚动行程，验证每个标签页各自记住阅读位置。`).join('\n\n')}\n`;
const DOCS = [
  { path: DOC_A, title: 'doc-a.md', content: mdFixture('Reading A'), itemType: 'markdown' },
  { path: DOC_B, title: 'doc-b.md', content: mdFixture('Reading B'), itemType: 'markdown' },
];

async function bootContext(vp, archiveRef) {
  const ctx = await browser.newContext({
    viewport: vp, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: 'dark', locale: 'zh-CN',
  });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
    if (!localStorage.getItem('canvas_tabs_seeded')) {
      localStorage.setItem('nebflow_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
      localStorage.setItem('neblink_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
      localStorage.setItem('canvas_tabs_seeded', '1');
    }
    // 设备作用域：让 canvas_scroll* localStorage 键生效（生产由 ticket/设备身份播种）。
    window.__NF_DEVICE_ID__ = 'spec-dev';
  });
  await ctx.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    const method = route.request().method();
    if (p === '/api/canvas-tabs') {
      if (method === 'GET') return route.fulfill({ json: archiveRef.value || { v: 2, tabs: [] } });
      if (method === 'PUT') {
        try { archiveRef.value = route.request().postDataJSON(); } catch { /* ignore */ }
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: { ok: true } });
    }
    if (p === '/api/canvas-writer') return route.fulfill({ json: { role: 'writer', epoch: 1 } });
    if (p === '/api/canvas-writer/claim') return route.fulfill({ json: { role: 'writer', epoch: 1 } });
    if (p === '/api/canvas-writer/release') return route.fulfill({ json: { ok: true } });
    if (p === '/api/neblink/status') return route.fulfill({ json: { loggedIn: true, device: { id: 'dev-1', displayName: 'Kai', email: 'kai@stand.dev', githubLogin: 'kai-dev' }, peers: [] } });
    if (p === '/api/bots' && method === 'GET') return route.fulfill({ json: { bots: [] } });
    if (p === '/api/onboarding/v2') return route.fulfill({ json: { state: 'done', configured: true, profileSaved: true } });
    if (p === '/api/plugins') return route.fulfill({ json: { plugins: [], rejected: [] } });
    if (p === '/api/projects') return route.fulfill({ json: { projects: [] } });
    if (p === '/api/models') return route.fulfill({ json: { models: [] } });
    if (p === '/api/friends') return route.fulfill({ json: { friends: [], incoming: [], outgoing: [] } });
    if (p === '/api/conversations') return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  await installTicketMock(ctx);
  await ctx.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'sess-1', folders: [],
    }));
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      else if (m.type === 'pop.readFile' || m.type === 'readFile') {
        const doc = DOCS.find((d) => d.path === m.path);
        if (doc) {
          ws.send(JSON.stringify({
            type: 'fileContent', path: m.path, absPath: m.path,
            ...(m.requestId ? { requestId: m.requestId } : {}),
            content: doc.content, itemType: doc.itemType, fileName: doc.title, size: doc.content.length,
          }));
        }
      } else if (m.type === 'listDir') ws.send(JSON.stringify({ type: 'dirListing', path: m.path, entries: [] }));
    });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
  await page.goto(BASE + '/index.html');
  return { ctx, page, errors };
}

async function enterCanvasPage(page) {
  await page.waitForSelector('body.mobile-layer', { timeout: 15000 });
  await sleep(600);
  await page.evaluate(() => document.querySelector('.onboarding-overlay #ob-skip, .onboarding-overlay #ob-no')?.click());
  if (!(await page.locator('.mobile-page.live[data-page="canvas"]').count())) {
    await page.locator('#mobile-dock .dock-key[data-dock="canvas"]').click().catch(() => {});
  }
  await page.waitForSelector('.mobile-page.live[data-page="canvas"]', { timeout: 8000 });
  await sleep(400);
}

const activeId = (page) => page.evaluate(() => {
  const bar = document.querySelector('#canvas-tab-bar .canvas-tab.active');
  const chip = document.querySelector('.mf-strip-chip.on');
  return (bar && bar.dataset.tabId) || (chip && chip.dataset.tabId) || null;
});

/** 读取指定 tab 的滚动读数（不要求它是活动签）。 */
const paneState = (page, tabId) => page.evaluate((id) => {
  const panes = [...document.querySelectorAll('.canvas-tab-pane')];
  const pane = panes.find((p) => p.dataset.tabId === id);
  if (!pane) return null;
  const sc = pane.querySelector('.canvas-md-scroll');
  return {
    active: pane.classList.contains('active'),
    inHost: pane.parentElement === document.querySelector('.mf-cv-host'),
    top: sc ? Math.round(sc.scrollTop) : null,
    max: sc ? Math.round(sc.scrollHeight - sc.clientHeight) : null,
    mdPos: typeof pane._mdScrollPos === 'number' ? Math.round(pane._mdScrollPos) : null,
    readingTop: typeof pane._mfReadingTop === 'number' ? Math.round(pane._mfReadingTop) : null,
  };
}, tabId);

/** 把指定 tab 的滚动盒滚到行程的 frac 处（仅活动签会记账——这是真实用户路径）。 */
async function scrollPaneTo(page, tabId, frac) {
  const target = await page.evaluate(({ id, f }) => {
    const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => p.dataset.tabId === id);
    const sc = pane?.querySelector('.canvas-md-scroll');
    if (!sc) return null;
    const max = sc.scrollHeight - sc.clientHeight;
    const want = Math.round(max * f);
    sc.scrollTop = want;
    return { want, max };
  }, { id: tabId, f: frac });
  await sleep(750); // 250ms debounce flush + 渲染落定
  return target;
}

async function tapDot(page, index) {
  const dots = page.locator('.mf-dots .mf-dot');
  const n = await dots.count();
  if (n <= index) throw new Error(`dot ${index} missing (count=${n})`);
  const b = await dots.nth(index).boundingBox();
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  await sleep(950);
}

for (const vp of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
  const tag = `${vp.width}x${vp.height}`;
  console.log(`\n=== viewport ${tag} ===`);
  const archiveRef = { value: { v: 2, tabs: [] } };
  const { ctx, page, errors } = await bootContext(vp, archiveRef);
  const R = { steps: {} };
  readings.viewports[tag] = R;
  const idA = 'file:' + DOC_A;
  const idB = 'file:' + DOC_B;

  await enterCanvasPage(page);
  // 打开两篇长文档（真实内容，scrollHeight > clientHeight + 1000）
  for (const d of DOCS) {
    await page.evaluate((doc) => {
      window.dispatchEvent(new CustomEvent('workspace-open-item', {
        detail: { id: 'file:' + doc.path, itemType: doc.itemType, title: doc.title, content: doc.content, absPath: doc.path, pinned: true },
      }));
    }, d);
    await page.waitForFunction((id) => {
      const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => p.dataset.tabId === id);
      const sc = pane?.querySelector('.canvas-md-scroll');
      return !!(pane && sc && sc.scrollHeight > sc.clientHeight + 1000);
    }, 'file:' + d.path, { timeout: 20000 });
    await sleep(400);
  }
  // 确保 canvas 页在位、活动签 = B（最后打开的）
  await enterCanvasPage(page);
  await page.waitForFunction((id) => {
    const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => p.dataset.tabId === id);
    return !!(pane && pane.classList.contains('active'));
  }, idB, { timeout: 8000 });
  await sleep(300);
  const dotCount = await page.locator('.mf-dots .mf-dot').count();
  ok(`R0 [${tag}] canvas 页在位 + 两文档签（小点 ${dotCount} 枚）+ active=B + 零 pageerror`,
    dotCount === 2 && (await activeId(page)) === idB && errors.length === 0,
    `dots=${dotCount} active=${await activeId(page)}`);

  // ── R1: B 滚到中部 → 点小点切 A ──
  const bTarget = await scrollPaneTo(page, idB, 0.35);
  R.steps.bScrolled = { want: bTarget.want, max: bTarget.max, state: await paneState(page, idB) };
  await page.screenshot({ path: join(OUT, `5433-01-${tag}-docB-scrolled.png`) });
  await tapDot(page, 0);
  const afterSwitchA = await activeId(page);
  const aInit = await paneState(page, idA);
  R.steps.switchToA = { active: afterSwitchA, paneA: aInit };
  ok(`R1 [${tag}] 点小点切到 A：active 真换签（负控）`, afterSwitchA === idA, `active=${afterSwitchA}`);
  ok(`N1 [${tag}] 未滚过的 A 起始读数为 0（负控：判据不恒真）`,
    !!aInit && aInit.top === 0, `A.top=${aInit && aInit.top}`);

  // ── R2: A 滚到另一值 → 切回 B ⇒ B 恢复 ──
  const aTarget = await scrollPaneTo(page, idA, 0.55);
  R.steps.aScrolled = { want: aTarget.want, max: aTarget.max, state: await paneState(page, idA) };
  await page.screenshot({ path: join(OUT, `5433-02-${tag}-docA-scrolled.png`) });
  await tapDot(page, 1);
  const afterBackB = await activeId(page);
  const bRestored = await paneState(page, idB);
  R.steps.backToB = { active: afterBackB, paneB: bRestored, want: R.steps.bScrolled.state.top };
  await page.screenshot({ path: join(OUT, `5433-03-${tag}-back-to-docB.png`) });
  ok(`R2 [${tag}] 切回 B ⇒ 阅读位置恢复（读数 == 切走前 ${R.steps.bScrolled.state.top}，±2px）`,
    afterBackB === idB && !!bRestored && Math.abs(bRestored.top - R.steps.bScrolled.state.top) <= 2,
    `B.top=${bRestored && bRestored.top} want=${R.steps.bScrolled.state.top} mdPos=${bRestored && bRestored.mdPos} readingTop=${bRestored && bRestored.readingTop}`);

  // ── R3: 切到 A ⇒ A 恢复自己的位置 ──
  await tapDot(page, 0);
  const afterBackA = await activeId(page);
  const aRestored = await paneState(page, idA);
  R.steps.backToA = { active: afterBackA, paneA: aRestored, want: R.steps.aScrolled.state.top };
  ok(`R3 [${tag}] 再切到 A ⇒ A 恢复自己的位置（读数 == 切走前 ${R.steps.aScrolled.state.top}，±2px）`,
    afterBackA === idA && !!aRestored && Math.abs(aRestored.top - R.steps.aScrolled.state.top) <= 2,
    `A.top=${aRestored && aRestored.top} want=${R.steps.aScrolled.state.top} mdPos=${aRestored && aRestored.mdPos} readingTop=${aRestored && aRestored.readingTop}`);

  // ── R4: 切回 B，滚到新值 → 刷新页面 ──
  await tapDot(page, 1);
  R.steps.bBackBeforeRefresh = { active: await activeId(page), paneB: await paneState(page, idB) };
  const bRefresh = await scrollPaneTo(page, idB, 0.40);
  const beforeRefresh = await paneState(page, idB);
  R.steps.beforeRefresh = { want: bRefresh.want, state: beforeRefresh, archiveTabs: (archiveRef.value?.tabs || []).map((t) => t.id) };
  await page.reload({ waitUntil: 'load' });
  await enterCanvasPage(page);
  // 等标签恢复 + 活动签 B 恢复内容与阅读位置（attachReadingPosition 的 rAF/ResizeObserver 恢复）
  let afterRefresh = null;
  for (let i = 0; i < 24; i++) {
    const st = await paneState(page, idB);
    if (st && st.max > 1000 && Math.abs(st.top - beforeRefresh.top) <= 2) { afterRefresh = st; break; }
    await sleep(350);
    afterRefresh = st;
  }
  const activeAfterRefresh = await activeId(page);
  R.steps.afterRefresh = { active: activeAfterRefresh, paneB: afterRefresh };
  await page.screenshot({ path: join(OUT, `5433-04-${tag}-after-refresh.png`) });
  ok(`R4 [${tag}] 刷新后活动签仍为 B 且阅读位置恢复（读数 == 刷新前 ${beforeRefresh.top}，±2px）`,
    activeAfterRefresh === idB && !!afterRefresh && Math.abs(afterRefresh.top - beforeRefresh.top) <= 2,
    `active=${activeAfterRefresh} B.top=${afterRefresh && afterRefresh.top} want=${beforeRefresh.top} mdPos=${afterRefresh && afterRefresh.mdPos}`);

  // ── R5: 刷新后切到 A（位置跟着标签持久化一起恢复）→ 再切回 B ──
  await tapDot(page, 0);
  const aAfterRefresh = await paneState(page, idA);
  const activeA2 = await activeId(page);
  R.steps.afterRefreshToA = { active: activeA2, paneA: aAfterRefresh, want: R.steps.aScrolled.state.top };
  ok(`R5a [${tag}] 刷新后切到 A ⇒ A 位置仍 == 原读数 ${R.steps.aScrolled.state.top}（±2px）`,
    activeA2 === idA && !!aAfterRefresh && Math.abs(aAfterRefresh.top - R.steps.aScrolled.state.top) <= 2,
    `A.top=${aAfterRefresh && aAfterRefresh.top} want=${R.steps.aScrolled.state.top}`);

  await tapDot(page, 1);
  const bAfterRefresh2 = await paneState(page, idB);
  const activeB2 = await activeId(page);
  R.steps.afterRefreshBackToB = { active: activeB2, paneB: bAfterRefresh2, want: beforeRefresh.top };
  ok(`R5b [${tag}] 刷新后切回 B ⇒ B 位置仍 == 刷新前 ${beforeRefresh.top}（±2px）`,
    activeB2 === idB && !!bAfterRefresh2 && Math.abs(bAfterRefresh2.top - beforeRefresh.top) <= 2,
    `B.top=${bAfterRefresh2 && bAfterRefresh2.top} want=${beforeRefresh.top}`);

  const lsKeys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('canvas_scroll')).map((k) => k.slice(0, 110)));
  R.scrollKeys = lsKeys;
  ok(`R6 [${tag}] 阅读位落盘在 canvas_scroll* 本地记录（标签持久化周期内可随刷新恢复）`,
    lsKeys.length >= 2 && lsKeys.some((k) => k.includes('canvas_scroll_path:')),
    `keys=${JSON.stringify(lsKeys)}`);

  ok(`R0-end [${tag}] 全程零 pageerror`, errors.length === 0, errors.slice(0, 3).join(' | '));
  R.errors = errors;
  await ctx.close();
}

try {
  writeFileSync(join(OUT, 'readings-reading-position.json'), JSON.stringify(readings, null, 2));
} catch { /* ignore */ }
await browser.close();
server.close();
console.log(`\nmobile-canvas-reading-position: ${pass} PASS / ${fail} FAIL`);
console.log(`EVIDENCE → ${OUT}`);
process.exit(fail ? 1 : 0);
