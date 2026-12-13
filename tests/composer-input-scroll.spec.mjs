#!/usr/bin/env node
// composer-input-scroll.spec.mjs — 输入框「超过高度上限必须能上下滚动查看之前的输入」
// 硬闸（输入框滚动缺陷批 2026-12-13，作者报障逐字「现在输入框怎么不能上下滚动了？
// 它应该可以上下滚动查看之前的输入啊，它现在滚动条好像被去掉了」）。
//
// 被验缺陷（实测复现，不是推测）：canvas Ask 输入框（`.ask-input textarea`，模板
// js/input/secondaryComposer.js）的**长高与滚动状态分家** —— 长高逻辑只写
// `height = min(scrollHeight, max)`，而 css/ask.css 那条共享输入件规则写着
// `overflow: hidden`。于是超过上限的内容既没有滚动条也滚不动：
//   改前实测 desktop clientH 200 / scrollH 768 / offsetWidth−clientWidth = 0（零
//   滚动条）/ 滚轮前后 scrollTop 恒 568（滚不动，只有程序化赋值能改）。
//
// 判据（EXIT 0 = 全绿；两端 × 双主题）：
//   A 封顶且内容不丢：scrollH > clientH（超出上限的部分仍在文本里，不是被扔掉）
//   B 滚动状态可滚：computed overflowY ∈ {auto, scroll}（改前 = hidden）
//   C 滚轮真能改 scrollTop：向上滚 → 变到 0（能看最早的输入）；向下滚 → 回到上限
//   D 触屏真能改 scrollTop（手机档，CDP 触摸拖动同一判据）
//   E 短内容仍紧凑：装得下时不出现滚动口（overflowY hidden 且 scrollH ≤ clientH+1）
//   F 主会话输入框回归：同一套判据（它改前靠 input.css 的 overflow-y:auto 侥幸成立，
//     现在与 ask 面同一份实现 —— 不能因为统一而反过来坏掉）
//   G 零 pageerror
// 负控（`--negative-control`）：把两处修复同时退回改前形态（ask.css 共享规则
// `overflow-x: hidden` → `overflow: hidden`；autosize.js 摘掉两条 overflow 写线）后
// 跑同一套判据 —— **必须红**。红 = 控制有效（exit 0）；中和后仍全绿 ⇒ 本闸无效。
//
// 跑法：
//   node tests/composer-input-scroll.spec.mjs                    # 当前树（应全绿）
//   node tests/composer-input-scroll.spec.mjs --negative-control # 中和修复（应红）
// 截图：EVID 目录（缺省 .stand/tmp/composer-input-scroll/evidence/<label>）

import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const WEB = join(REPO, 'src', 'main', 'resources', 'web');
const NEGATIVE = process.argv.includes('--negative-control');
// `--headed` = 实拍档（经典滚动条只在有头浏览器里占位；本闸的 A/B/C/D 判据在两种
// 模式同值，headed 只多给一张「滚动条真的在、真的能拖」的实拍）。
const HEADED = process.argv.includes('--headed');
const LABEL = NEGATIVE ? 'negative-control' : (process.env.LABEL || (HEADED ? 'after-headed' : 'after'));
const EVID = process.env.EVID || join(REPO, '.stand', 'tmp', 'composer-input-scroll', 'evidence', LABEL);
mkdirSync(EVID, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const SID = 'sess-1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const passes = [];
const ok = (id, name, extra = '') => { passes.push(`${id} ${name}${extra ? ' — ' + extra : ''}`); console.log(`PASS  ${id} ${name}${extra ? '  — ' + extra : ''}`); };
const bad = (id, name, detail = '') => { failures.push(`${id} ${name}${detail ? ' — ' + detail : ''}`); console.log(`FAIL  ${id} ${name}${detail ? '  — ' + detail : ''}`); };

/** 负控：两处修复同时退回改前形态（只改这一份响应，不动工作树）。 */
function neutralize(path, body) {
  const p = path.replace(/\\/g, '/');
  if (p.endsWith('/css/ask.css')) {
    // 改前：共享输入件规则写 overflow:hidden（纵轴不可滚 + 无滚动条）
    return body.replace('resize: none; overflow-x: hidden; display: block; margin: 0;',
      'resize: none; overflow: hidden; display: block; margin: 0;');
  }
  if (p.endsWith('/js/input/autosize.js')) {
    // 改前：只封顶，不接管滚动状态
    return body.replace(/\n\s*input\.style\.overflowX = 'hidden';\n\s*input\.style\.overflowY = contentH > max \? 'auto' : 'hidden';/, '');
  }
  return body;
}

async function boot(page) {
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('nebflow_input_history', '[]');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB))) return route.fulfill({ status: 403, body: 'forbidden' });
    let body;
    try { body = readFileSync(file); } catch { return route.fulfill({ status: 404, body: 'not found' }); }
    if (NEGATIVE) body = neutralize(file, body.toString('utf8'));
    return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body });
  });
  await page.route('**/api/neblink/status', (r) => r.fulfill({
    json: { loggedIn: true, device: { id: 'd1', name: '本机', platform: 'macos', userDescription: '', avatarUrl: '' }, peers: [] },
  }));
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getHistory') {
        // requestId 必须原样回显（chat/historyPagination.matchHistoryResponse 的判据）
        ws.send(JSON.stringify({ type: 'historyPage', requestId: m.requestId, sessionId: m.sessionId, messages: [], hasMore: false, offset: 0, total: 0 }));
      }
      if (m.type === 'askOpen') {
        ws.send(JSON.stringify({
          type: 'askState', sessionId: m.sessionId || 'ask-1', sessionKey: 'ask-1',
          file: (m.file && m.file.absPath) || '', fileName: (m.file && m.file.name) || 'doc.md', messages: [],
        }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, agentName: 'Stand', title: 'T', updatedAt: Date.now() }], activeId: SID, folders: [] }));
  });
  await page.goto('http://localhost:1/index.html', { waitUntil: 'domcontentloaded' });
  // 手机层把 #activity-bar 藏起来（手机走 dock）⇒ 只要求在场，不要求可见。
  await page.waitForSelector('#activity-bar', { state: 'attached', timeout: 20000 });
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 20000 });
  await page.waitForSelector('#input', { state: 'attached', timeout: 20000 });
  await sleep(700);
}

/** 开一个可问文件页签 + 打开 Ask 面板（生产同一条开法 = workspace-open-item + .ask-fab）。 */
async function openAsk(page, mobile) {
  const absPath = '/tmp/composer-scroll-fixture/doc.md';
  await page.evaluate((ap) => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', {
      detail: { id: 'file:' + ap, itemType: 'markdown', title: 'doc.md', content: '# doc\n\nbody\n', absPath: ap, pinned: true },
    }));
  }, absPath);
  if (mobile) await page.waitForSelector('.mobile-page[data-page="canvas"].live', { timeout: 15000 }).catch(() => {});
  else await page.waitForSelector(`.canvas-tab-pane[data-tab-id="file:${absPath}"]`, { state: 'visible', timeout: 15000 });
  await sleep(400);
  await page.click('.ask-fab', { timeout: 15000 });
  await page.waitForSelector('.ask-dock:not(.closed) textarea', { state: 'visible', timeout: 15000 });
  await sleep(400);
}

const LONG = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 行：超长文本复现，用于验证上限后的内部滚动`).join('\n');
const SHORT = '一行短文本';

const MEASURE = (sel) => {
  const ta = document.querySelector(sel);
  if (!ta) return { missing: true };
  const cs = getComputedStyle(ta);
  const r = ta.getBoundingClientRect();
  return {
    overflowY: cs.overflowY, overflowX: cs.overflowX,
    styleH: ta.style.height, clientH: ta.clientHeight, scrollH: ta.scrollHeight,
    scrollTop: Math.round(ta.scrollTop), maxScrollTop: Math.max(0, ta.scrollHeight - ta.clientHeight),
    gutter: ta.offsetWidth - ta.clientWidth,
    cx: r.left + r.width / 2, cy: r.top + r.height / 2, top: r.top, left: r.left, w: r.width, h: r.height,
    lines: ta.value === '' ? 0 : ta.value.split('\n').length,
  };
};

/** 输入（真 input 事件 ⇒ 产品自己的长高逻辑跑起来，与用户输入同一条腿）。 */
async function typeInto(page, sel, text) {
  await page.fill(sel, '');
  await page.fill(sel, text);
  await page.waitForTimeout(320);
}

async function wheelScroll(page, sel, dy) {
  const m = await page.evaluate(MEASURE, sel);
  await page.mouse.move(m.cx, m.cy);
  await page.mouse.wheel(0, dy);
  await page.waitForTimeout(220);
  return page.evaluate(MEASURE, sel);
}

/**
 * 触屏拖动（CDP 真触摸事件）。手势**起点与终点都必须落在输入框内**（框只有
 * ~120px 高：起点落在框外时 Chromium 把这次手势判给框外的容器，输入框一动不动 ——
 * 这是本闸自测时踩到的第一个坑）。`dir='down'` = 手指下移 = 看更早的行；
 * `dir='up'` = 手指上移 = 回最新。`repeat` 次连拖（真机上就是连续几次滑动手势）。
 */
async function touchDrag(ctx, page, sel, dir, repeat = 1) {
  const cdp = await ctx.newCDPSession(page);
  let last = null;
  for (let n = 0; n < repeat; n++) {
    const m = await page.evaluate(MEASURE, sel);
    if (m.missing) return m;
    const half = Math.max(20, Math.min(m.h / 2 - 10, 70));
    const fromY = m.cy - (dir === 'down' ? half : -half);
    const toY = m.cy + (dir === 'down' ? half : -half);
    const tp = (y) => [{ x: Math.round(m.cx), y: Math.round(y), id: 1, radiusX: 8, radiusY: 8, force: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(fromY) });
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(fromY + ((toY - fromY) * i) / steps) });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(200);
    last = await page.evaluate(MEASURE, sel);
  }
  await cdp.detach().catch(() => {});
  return last;
}

const scrollable = (m) => m.overflowY === 'auto' || m.overflowY === 'scroll';

/** 一条面（ask / primary）的完整判据。 */
async function auditSurface({ idPrefix, page, sel, viewport, theme, touch, ctx }) {
  if (theme) await page.evaluate((th) => document.documentElement.setAttribute('data-theme', th), theme);
  const tag = `[${viewport}/${theme}${touch ? '/touch' : ''}]`;

  // ── A/B：封顶 + 内容不丢 + 滚动状态可滚 ──
  await typeInto(page, sel, LONG);
  const capped = await page.evaluate(MEASURE, sel);
  await page.screenshot({ path: join(EVID, `${idPrefix}-${viewport}-${theme}-${touch ? 'touch' : 'wheel'}-bottom.png`) });
  if (capped.missing) { bad(`${idPrefix}-A0${tag}`, '输入框必须在场'); return; }
  (capped.scrollH > capped.clientH + 1)
    ? ok(`${idPrefix}-A1${tag}`, '超上限内容仍在（未被裁掉）', `scrollH=${capped.scrollH} clientH=${capped.clientH} lines=${capped.lines}`)
    : bad(`${idPrefix}-A1${tag}`, '超上限时内容必须超出盒高', `scrollH=${capped.scrollH} clientH=${capped.clientH}`);
  scrollable(capped)
    ? ok(`${idPrefix}-B1${tag}`, '滚动状态 = 可滚（overflow-y auto/scroll）', `overflowY=${capped.overflowY} styleH=${capped.styleH}`)
    : bad(`${idPrefix}-B1${tag}`, '封顶后必须允许上下滚动', `overflowY=${capped.overflowY}（改前 hidden = 滚不动且无滚动条）scrollH=${capped.scrollH} clientH=${capped.clientH}`);

  // ── C/D：真手势改 scrollTop —— 向上看到最早的输入，向下回到最新 ──
  // 方向口径：手指**下拖** = 内容下移 = scrollTop 减小（看更早的输入）；手指**上拖**
  // = scrollTop 增大（回到最新）。装配到位时 scrollTop 已在底部（= 光标锚定），
  // 所以「能不能看之前的输入」的唯一判据是下拖能否把 scrollTop 拉小。
  if (touch) {
    const up = await touchDrag(ctx, page, sel, 'down');   // 手指下移 = 看更早的行
    (up.scrollTop < capped.scrollTop)
      ? ok(`${idPrefix}-D1${tag}`, '触屏上下滑动真能改变 scrollTop（查看之前的输入）', `${capped.scrollTop} → ${up.scrollTop}`)
      : bad(`${idPrefix}-D1${tag}`, '触屏滑动必须能查看之前的输入', `scrollTop ${capped.scrollTop} → ${up.scrollTop}（不变 = 滚不动）`);
    const toTop = await touchDrag(ctx, page, sel, 'down', 10);
    (toTop.scrollTop <= 1)
      ? ok(`${idPrefix}-D2${tag}`, '触屏可滑到最早一行（scrollTop=0）', `scrollTop=${toTop.scrollTop}`)
      : bad(`${idPrefix}-D2${tag}`, '必须能滑到最早一行', `scrollTop=${toTop.scrollTop}`);
    const down = await touchDrag(ctx, page, sel, 'up', 10);
    (down.scrollTop > toTop.scrollTop)
      ? ok(`${idPrefix}-D3${tag}`, '触屏可滑回最新一行', `scrollTop=${down.scrollTop}/${down.maxScrollTop}`)
      : bad(`${idPrefix}-D3${tag}`, '必须能滑回最新一行', `scrollTop ${toTop.scrollTop} → ${down.scrollTop}`);
    await page.screenshot({ path: join(EVID, `${idPrefix}-${viewport}-${theme}-touch-top.png`) });
  } else {
    const up = await wheelScroll(page, sel, -400);
    (up.scrollTop < capped.scrollTop)
      ? ok(`${idPrefix}-C1${tag}`, '滚轮向上真能改变 scrollTop（查看之前的输入）', `${capped.scrollTop} → ${up.scrollTop}`)
      : bad(`${idPrefix}-C1${tag}`, '滚轮必须能查看之前的输入', `scrollTop ${capped.scrollTop} → ${up.scrollTop}（不变 = 滚不动）`);
    const up2 = await wheelScroll(page, sel, -4000);
    (up2.scrollTop <= 1)
      ? ok(`${idPrefix}-C2${tag}`, '滚轮可滚到最早一行（scrollTop=0）', `scrollTop=${up2.scrollTop}`)
      : bad(`${idPrefix}-C2${tag}`, '必须能滚到最早一行', `scrollTop=${up2.scrollTop}`);
    await page.screenshot({ path: join(EVID, `${idPrefix}-${viewport}-${theme}-${touch ? 'touch' : 'wheel'}-top.png`) });
    const down = await wheelScroll(page, sel, 5000);
    (down.scrollTop >= down.maxScrollTop - 1)
      ? ok(`${idPrefix}-C3${tag}`, '滚轮可滚回最新一行（底部）', `scrollTop=${down.scrollTop}/${down.maxScrollTop}`)
      : bad(`${idPrefix}-C3${tag}`, '必须能滚回最新一行', `scrollTop=${down.scrollTop}/${down.maxScrollTop}`);
    // 滚动条真的占位（headed 才有经典滚动条；headless = 覆盖式 ⇒ 只记录不判红）
    console.log(`      info ${idPrefix}${tag} 滚动条占位 = ${capped.gutter}px${HEADED ? '' : '（headless 覆盖式滚动条恒 0 ⇒ 看 --headed 实拍）'}`);
  }

  // ── E：短内容仍紧凑（不留空槽/不出现滚动口）──
  await typeInto(page, sel, SHORT);
  const short = await page.evaluate(MEASURE, sel);
  (!short.missing && short.scrollH <= short.clientH + 1 && short.overflowY === 'hidden')
    ? ok(`${idPrefix}-E1${tag}`, '短内容保持紧凑（无多余滚动口）', `scrollH=${short.scrollH} clientH=${short.clientH} overflowY=${short.overflowY}`)
    : bad(`${idPrefix}-E1${tag}`, '短内容不得出现滚动口', `scrollH=${short.scrollH} clientH=${short.clientH} overflowY=${short.overflowY}`);
  await typeInto(page, sel, '');
}

async function run() {
  const browser = await chromium.launch({ headless: !HEADED });
  const pageErrors = [];
  try {
    // ── 桌面：ask 面（本次报障的那一面）+ 主会话（回归）──
    for (const theme of ['light', 'dark']) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', deviceScaleFactor: HEADED ? 2 : 1 });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(`desktop/${theme}: ${e}`));
      await boot(page);
      await openAsk(page, false);
      await auditSurface({ idPrefix: 'ASK', page, sel: '.ask-dock textarea', viewport: 'desktop', theme, touch: false, ctx });
      // F：主会话输入框同一套判据（统一不得反过来坏掉既有面）
      await auditSurface({ idPrefix: 'MAIN', page, sel: '#input', viewport: 'desktop', theme, touch: false, ctx });
      await ctx.close();
    }
    // ── 手机：ask 面触屏路径 ──
    {
      const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'zh-CN', hasTouch: true, isMobile: true });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(`mobile: ${e}`));
      await boot(page);
      await openAsk(page, true);
      await auditSurface({ idPrefix: 'ASK', page, sel: '.ask-dock textarea', viewport: 'mobile', theme: 'light', touch: true, ctx });
      await ctx.close();
    }
    pageErrors.length === 0 ? ok('G1', '零 pageerror') : bad('G1', '页面不得报错', pageErrors.slice(0, 3).join(' | '));
  } finally {
    await browser.close().catch(() => {});
  }
}

await run();

const summary = [
  `composer-input-scroll ${NEGATIVE ? '(negative control)' : ''} label=${LABEL}`,
  `passes=${passes.length} failures=${failures.length}`,
  ...passes.map((p) => '  PASS ' + p),
  ...failures.map((f) => '  FAIL ' + f),
].join('\n');
console.log(summary);
try { writeFileSync(join(EVID, NEGATIVE ? 'gate-negative-control.txt' : 'gate-after.txt'), summary + '\n'); } catch { /* optional */ }

if (NEGATIVE) {
  if (failures.length > 0) {
    console.log(`NEGATIVE-CONTROL: RED as expected (${failures.length} 条判据在修复中和后变红) — 闸有效`);
    process.exit(0);
  }
  console.log('NEGATIVE-CONTROL: still green with the fix neutralized — 本闸无效（判据没有真的盯住滚动）');
  process.exit(1);
}
if (failures.length) {
  console.log(`composer-input-scroll: FAILED (${failures.length})`);
  process.exit(1);
}
console.log('composer-input-scroll: OK（ask/主会话 × 桌面/手机 × 双主题：封顶后可滚、滚轮与触屏真能查看之前的输入、短内容仍紧凑）');
process.exit(0);
