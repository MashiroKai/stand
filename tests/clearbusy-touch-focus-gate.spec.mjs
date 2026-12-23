// clearbusy-touch-focus-gate.spec.mjs — 手机「回合结束自动聚焦」触屏闸（2026-12-24）红绿读数。
//
// 症状（作者报障 · #6015/#6033/#6024 手机实拍）：手机上回合结束的瞬间软键盘自动弹起、
// 底部 composer 被键盘盖住。根因 = chat.js clearBusy() 的「turn 结束聚焦主输入框」
// （既有行为，2026-09-15 起）在触屏上同样生效：终态帧族（done/error/interrupted/
// timeout/maxTokens/compactFailed）或同回合第二帧 sessionBusy{busy:false} 到场时编程
// focus()，而作者读屏的近期点按即构成 user-activation ⇒ iOS 壳 / Safari PWA 必弹软
// 键盘；键盘又不缩布局视口 ⇒ 输入框被盖。修法 = 触屏闸 finePointerActive()：只有
// matchMedia('(pointer: fine)')（桌面指针）才自动聚焦，触屏不抢焦。桌面行为不变
// （P1 钉住）。
//
// 本 spec 自包含：route 拦截直接读真源码 web 树（`FOCUSGATE_WEB_ROOT` 可指向改前树做
// 「转红」复现），/ws 用 routeWebSocket 走真握手。不起网关、不占端口、不依赖 sbt。
// 触屏仿真 = addInitScript 把 '(pointer: fine)' 单变量改判 false（其余 matchMedia 查询
// 原样放行，与 P1 唯一差异即本闸读到的指针判据）。真机等价性旁证：Playwright
// isMobile+hasTouch 仿真上下文实测同一查询 fine=false / coarse=true / hover=false
// （headless Chromium 探针，读数存交付批 evidence）。
//
// Run（改后绿，默认）:
//   node tests/clearbusy-touch-focus-gate.spec.mjs
// Run（改前红，同一 spec、同一读数口径）:
//   FOCUSGATE_WEB_ROOT=<改前 web 树> PIN_EXPECT=red node tests/clearbusy-touch-focus-gate.spec.mjs
//   （改前树上 red 全绿 = 负控证明：触屏腿 P2 在改前必红。改后树上 red 必红 = 闸在位。）
//
// 读数口径：document.activeElement 精确 selector（before/after clearBusy）。

import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = process.env.FOCUSGATE_WEB_ROOT
  ? normalize(process.env.FOCUSGATE_WEB_ROOT)
  : join(REPO, 'src', 'main', 'resources', 'web');
const EXPECT = process.env.PIN_EXPECT ?? 'green';
const SID = 'focus-gate-root-session';

let failures = 0;
function ok(id, cond, detail) {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  [${id}] ${detail}`);
  if (!cond) failures++;
}

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

async function openPage(browser, { touchGate }) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  if (touchGate) {
    // 触屏仿真：只把 '(pointer: fine)' 单变量改判 false —— 与 P1 唯一差异就是
    // 触屏闸读到的指针判据（真机等价性旁证见文件头注）。
    await page.addInitScript(() => {
      const real = window.matchMedia.bind(window);
      window.matchMedia = (q) => (q === '(pointer: fine)'
        ? { matches: false, media: q, onchange: null,
            addEventListener() {}, removeEventListener() {},
            addListener() {}, removeListener() {}, dispatchEvent() { return false; } }
        : real(q));
    });
  }
  await page.addInitScript(() => localStorage.setItem('nebflow_token', 'spec-token'));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch { return route.fulfill({ status: 404, body: 'not found' }); }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'serverConfig', streamTimeoutMs: 600000, version: 'spec', thinking: null, workSchedule: null }));
    const sendConfigLegacy = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'focus-gate', agentName: 'Nebula' }], folders: [], activeId: SID }));
    sendConfig(); sendConfigLegacy(); sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
    });
  });
  await page.goto('http://localhost:1/');
  await page.waitForFunction(async (sid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === sid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 15000 });
  await page.waitForTimeout(250);
  return { ctx, page, pageErrors };
}

// 焦点读数：activeElement 精确 selector（同 uidefect-askcard-focus 口径）。
const activeSel = (page) => page.evaluate(() => {
  const ae = document.activeElement;
  if (!ae) return 'null';
  if (ae.id) return '#' + ae.id;
  if (ae.classList && ae.classList.length) return ae.tagName.toLowerCase() + '.' + [...ae.classList].join('.');
  return ae.tagName.toLowerCase();
});

/** 焦点摘到 body（body.focus() 不触发 blur 链）——「无进行中的输入」前置态。 */
const blurToBody = (page) => page.evaluate(() => {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  document.body.focus();
});

/** 直呼 clearBusy（ime-guard / fwdguard-refonly-gate 同款路径）：activeView 会话即当前会话。 */
const callClearBusy = (page) => page.evaluate(async () => {
  const s = (await import('/js/state.js')).default;
  (await import('/js/chat.js')).clearBusy(s.activeSessionId);
});

const browser = await chromium.launch();
try {
  // ── P1 桌面指针（pointer: fine 真值）：clearBusy 后仍聚焦主输入框（既有行为钉住）──
  {
    console.log('\n── P1-fine-pointer-still-focuses ──');
    const { ctx, page, pageErrors } = await openPage(browser, { touchGate: false });
    await blurToBody(page);
    const before = await activeSel(page);
    await callClearBusy(page);
    await page.waitForTimeout(120);
    const after = await activeSel(page);
    console.log(`  activeElement: before=${before} after=${after}`);
    ok('P1-pageerrors', pageErrors.length === 0, `pageerrors=${pageErrors.length}`);
    ok('P1-precondition-body', before.startsWith('body'), `before=${before} (前置：无进行中的输入)`);
    ok('P1-desktop-focus-kept', after === '#input', `after=${after} (pointer:fine ⇒ 既有「turn 结束聚焦主输入框」保留)`);
    await ctx.close();
  }

  // ── P2 触屏（pointer: fine 改判 false）：clearBusy 不抢焦 —— 改前树本腿必红 ──
  {
    console.log(`\n── P2-touch-no-steal @ PIN_EXPECT=${EXPECT} ──`);
    const { ctx, page, pageErrors } = await openPage(browser, { touchGate: true });
    await blurToBody(page);
    const before = await activeSel(page);
    await callClearBusy(page);
    await page.waitForTimeout(120);
    const after = await activeSel(page);
    console.log(`  activeElement: before=${before} after=${after}`);
    ok('P2-pageerrors', pageErrors.length === 0, `pageerrors=${pageErrors.length}`);
    ok('P2-precondition-body', before.startsWith('body'), `before=${before}`);
    if (EXPECT === 'red') {
      // 改前形态：无闸 ⇒ 照旧抢焦到主输入框（= 手机软键盘自动弹起的直接成因）。
      ok('P2-R-steals', after === '#input', `after=${after} (改前：编程 focus 照旧发生)`);
    } else {
      ok('P2-G-no-steal', after.startsWith('body'), `after=${after} (触屏：不抢焦，软键盘无从弹起)`);
    }
    await ctx.close();
  }

  // ── P3 触屏 + 焦点已在主输入框：闸不得扰动既有焦点（边界回归）──
  {
    console.log('\n── P3-touch-composer-focus-untouched ──');
    const { ctx, page, pageErrors } = await openPage(browser, { touchGate: true });
    await page.locator('#input').click();
    const before = await activeSel(page);
    await callClearBusy(page);
    await page.waitForTimeout(120);
    const after = await activeSel(page);
    console.log(`  activeElement: before=${before} after=${after}`);
    ok('P3-pageerrors', pageErrors.length === 0, `pageerrors=${pageErrors.length}`);
    ok('P3-precondition-composer', before === '#input', `before=${before} (前置：焦点已在主输入框)`);
    ok('P3-composer-kept', after === '#input', `after=${after} (闸不扰动既有焦点)`);
    await ctx.close();
  }
} finally {
  await browser.close();
}

console.log(`\nRESULT: ${failures ? `FAIL (${failures} failures)` : 'PASS'}  [PIN_EXPECT=${EXPECT} web=${WEB}]`);
process.exit(failures ? 1 : 0);
