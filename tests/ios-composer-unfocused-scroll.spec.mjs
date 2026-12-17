#!/usr/bin/env node
// ios-composer-unfocused-scroll.spec.mjs — iOS 非聚焦输入框内滚硬闸（2026-12-15 作者
// 线索批，task-4756 续做）。
//
// 作者线索（2026-12-15 14:25 网页控制台，逐字）：「我现在在输入框进行上下滑动来看
// 内容的时候，还是滑动不了。可能是触感反馈覆盖了滑动操作，反正我点击文字的话，它会
// 先给我一个触感反馈，而不是滚动文字」⇒ 假设 H2 坐实方向：**非聚焦**（键盘收起）的
// textarea 上，iOS 文本交互把触摸起手认领为选词/光标拖动（触感 + 放大镜），而不是
// 让框内滚动。桌面模拟引擎没有 iOS 文本交互层，所以只锁两件事：
//   ① 修法形态（CSS 单杠杆，非聚焦禁选词 / 聚焦恢复）；
//   ② 回归面（非聚焦触摸拖动照常能滚框内文字；点按仍聚焦；聚焦态编辑/选区不受影响）。
//
// 修法（css/input.css `#input, .fm-input` 块后）：
//   @media (hover: none) and (pointer: coarse) {
//     #input:not(:focus), .fm-input:not(:focus) {
//       -webkit-user-select: none; user-select: none; -webkit-touch-callout: none;
//     }
//   }
//   —— 非聚焦态关掉选字与长按菜单 ⇒ 文本交互不回抢手势，触摸回落给 textarea 自身
//   滚动层；`:focus` 命中即不再适用 ⇒ 选区/光标/长按照常恢复。触摸设备限定 ⇒
//   桌面鼠标形态零变化。
//
// 判据（EXIT 0 = 全绿；Chromium 390×844 触屏双主题 + WebKit 390×844 触屏）：
//   A 非聚焦（blur）computed user-select = none；聚焦后 ≠ none（恢复）。
//   B 非聚焦拖动仍能滚框内文字：Chromium = CDP 真触摸拖动；WebKit = wheel。
//   C tap 仍聚焦 textarea（user-select:none 不挡聚焦）+ 聚焦态可选中文字。
//   D blur 后规则重新生效（none 再次命中）。
//   E 零 pageerror。
//
// 跑法：node tests/ios-composer-unfocused-scroll.spec.mjs
// 截图/报告：.stand/tmp/ios-composer-unfocused-scroll/evidence/<label>/
import { chromium, webkit } from 'playwright';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const WEB = join(REPO, 'src', 'main', 'resources', 'web');
const LABEL = process.env.LABEL || 'after';
const EVID = process.env.EVID || join(REPO, '.stand', 'tmp', 'ios-composer-unfocused-scroll', 'evidence', LABEL);
mkdirSync(EVID, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const SID = 'sess-1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const IE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const LONG = Array.from({ length: 22 }, (_, i) => `第 ${i + 1} 行：输入框内文字滚动复现文本，超过封顶高度后应能在框内上下滑动查看开头与结尾。`).join('\n');
const HISTORY = Array.from({ length: 10 }, (_, i) => ({
  type: i % 2 === 0 ? 'user' : 'ai',
  text: `历史消息 ${i + 1}：一条足够长的消息，把列表撑出滚动余量。`,
  timestamp: Date.now() - (10 - i) * 60000,
}));

const failures = [];
const passes = [];
const ok = (id, name, extra = '') => { passes.push(`${id} ${name}`); console.log(`PASS  ${id} ${name}${extra ? '  — ' + extra : ''}`); };
const bad = (id, name, detail = '') => { failures.push(`${id} ${name}`); console.log(`FAIL  ${id} ${name}${detail ? '  — ' + detail : ''}`); };

function wsStub(ws) {
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
    if (m.type === 'getHistory') {
      ws.send(JSON.stringify({ type: 'historyPage', requestId: m.requestId, sessionId: m.sessionId, messages: HISTORY, hasMore: false, offset: 0, total: HISTORY.length }));
    }
  });
  ws.send(JSON.stringify({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
  ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, agentName: 'Stand', title: 'T', updatedAt: Date.now() }], activeId: SID, folders: [] }));
}

async function bootRoute(page, theme) {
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
    return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body });
  });
  await page.routeWebSocket(/\/ws/, wsStub);
  await page.goto('http://localhost:1/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { state: 'attached', timeout: 20000 });
  await page.waitForFunction(() => !!window.__nfMobileNav, null, { timeout: 20000 });
  await page.evaluate(async () => {
    const nav = await import('/js/mobile/navController.js');
    nav.focusMobileChatDock();
  });
  await page.waitForFunction(() => {
    const nav = window.__nfMobileNav;
    return nav && nav.stack && nav.stack[nav.stack.length - 1] === 'chat';
  }, null, { timeout: 20000 });
  await page.evaluate((th) => document.documentElement.setAttribute('data-theme', th), theme);
  await sleep(600);
}

const readSel = () => {
  const ta = document.querySelector('#input');
  if (!ta) return { missing: true };
  const cs = getComputedStyle(ta);
  const pick = (k) => (cs.getPropertyValue(k) || '').trim();
  return {
    focused: document.activeElement === ta,
    userSelect: pick('user-select') || pick('-webkit-user-select'),
    touchCallout: pick('-webkit-touch-callout'),
    scrollTop: Math.round(ta.scrollTop),
    max: Math.max(0, ta.scrollHeight - ta.clientHeight),
    selection: `${ta.selectionStart}-${ta.selectionEnd}`,
    valueLen: ta.value.length,
  };
};

async function cdpTap(ctx, page) {
  const cdp = await ctx.newCDPSession(page);
  const m = await page.evaluate(() => {
    const r = document.querySelector('#input').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  const tp = [{ x: m.x, y: m.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach().catch(() => {});
  await sleep(260);
}

async function cdpDragY(ctx, page, dir) {
  const cdp = await ctx.newCDPSession(page);
  const m = await page.evaluate(() => {
    const r = document.querySelector('#input').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), h: r.height };
  });
  const amp = Math.max(24, Math.min(m.h / 2 - 10, 70));
  const dy = dir === 'down' ? amp : -amp;
  const tp = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1, radiusX: 8, radiusY: 8, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(m.x, m.y - dy / 2) });
  for (let i = 1; i <= 10; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(m.x, (m.y - dy / 2) + (dy * i) / 10) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach().catch(() => {});
  await sleep(300);
}

async function run() {
  const report = { meta: { label: LABEL, at: new Date().toISOString() }, chromium: {}, webkit: {} };

  // ── Chromium 触屏（源树 route 腿，dark + light） ──
  {
    const browser = await chromium.launch({ headless: process.env.HEADED ? false : true });
    try {
      for (const theme of ['dark', 'light']) {
        const ctx = await browser.newContext({
          viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
          locale: 'zh-CN', userAgent: IE_UA,
        });
        const page = await ctx.newPage();
        const errs = [];
        page.on('pageerror', (e) => errs.push(String(e)));
        await bootRoute(page, theme);
        const R = report.chromium[theme] = {};

        await page.evaluate(() => document.getElementById('input').focus());
        await page.fill('#input', LONG);
        await sleep(360);
        await page.evaluate(() => document.getElementById('input').blur());
        await sleep(120);
        R.blurred = await page.evaluate(readSel);
        R.focused0 = null;

        // A 非聚焦：user-select = none
        R.blurred.focused === false && R.blurred.userSelect === 'none'
          ? ok(`A ${theme}`, '非聚焦 user-select=none', JSON.stringify({ us: R.blurred.userSelect }))
          : bad(`A ${theme}`, '非聚焦 user-select 应为 none', JSON.stringify(R.blurred));

        // C tap 仍聚焦 + 聚焦态 user-select 恢复 + 可编辑/可选中
        // （放拖动前独立验：Chromium 对「滚动后的第一下 tap」有 tap 抑制，
        //   会把首击吞掉——那是引擎滚动后抑制，不是 user-select:none 挡聚焦。）
        await page.touchscreen.tap(
          await page.evaluate(() => { const r = document.querySelector('#input').getBoundingClientRect(); return Math.round(r.left + r.width / 2); }),
          await page.evaluate(() => { const r = document.querySelector('#input').getBoundingClientRect(); return Math.round(r.top + r.height / 2); }),
        );
        await sleep(280);
        R.tapped = await page.evaluate(readSel);
        R.tapped.focused === true && R.tapped.userSelect !== 'none'
          ? ok(`C ${theme}`, 'tap 聚焦 & 聚焦态 user-select 恢复', JSON.stringify({ us: R.tapped.userSelect }))
          : bad(`C ${theme}`, 'tap 后应聚焦且 user-select 非 none', JSON.stringify(R.tapped));

        // D blur 后规则重新生效
        await page.evaluate(() => document.getElementById('input').blur());
        await sleep(120);
        R.reblurred = await page.evaluate(readSel);
        R.reblurred.focused === false && R.reblurred.userSelect === 'none'
          ? ok(`D ${theme}`, 'blur 后规则重新生效（none）')
          : bad(`D ${theme}`, 'blur 后 user-select 应回 none', JSON.stringify(R.reblurred));

        // B 非聚焦拖动仍能滚（先置中位）
        await page.evaluate(() => { const ta = document.getElementById('input'); ta.scrollTop = Math.round((ta.scrollHeight - ta.clientHeight) / 2); });
        await sleep(80);
        const mid = await page.evaluate(readSel);
        await cdpDragY(ctx, page, 'down');
        const afterDown = await page.evaluate(readSel);
        await page.screenshot({ path: join(EVID, `unfocused-after-drag-${theme}.png`) });
        afterDown.scrollTop !== mid.scrollTop && afterDown.focused === false
          ? ok(`B ${theme}`, '非聚焦拖动滚动框内文字', `${mid.scrollTop}→${afterDown.scrollTop}/${afterDown.max}`)
          : bad(`B ${theme}`, '非聚焦拖动应滚动且不抢焦点', JSON.stringify({ mid, afterDown }));

        // F 触摸内滚安全（2026-12-17 作者报障批：「手机端的输入框不可上下滑动 /
        //   多选手柄可以滑、手势触摸不行」）：触屏上下文里裸件静息圆角已预对齐按压
        //   圆角（--nf-field-press-radius = 12px）⇒ 按下不再改 border-radius。
        //   平台机理：iOS WebKit 在起手瞬间 0→12px 的圆角跳变会取消原生内滚手势
        //   （Simulator 实测 touch 事件到达、defaultPrevented=0、scrollTop 恒 0）；
        //   桌面 Chromium 复现不出该手势取消，故本闸锁「几何不跳变」这一修法形态
        //   （改前树：静息 0px / 按下 12px ⇒ 红）。
        await page.evaluate(() => document.getElementById('input').blur());
        await sleep(120);
        const radiusRest = await page.evaluate(() => getComputedStyle(document.getElementById('input')).borderRadius);
        const pressR = await page.evaluate(() => {
          const el = document.getElementById('input');
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        });
        // 真 mouse.down 按住（trusted 指针事件、命中 Chromium :active；CDP touchStart
        // 在触屏模拟上下文不会立刻置 :active，读数 active 恒 false）。
        await page.mouse.move(pressR.x, pressR.y);
        await page.mouse.down();
        await sleep(160);
        const pressed = await page.evaluate(() => {
          const ta = document.getElementById('input');
          const cs = getComputedStyle(ta);
          return { radius: cs.borderRadius, bg: cs.backgroundColor, active: ta.matches(':active') };
        });
        await page.mouse.up();
        await sleep(120);
        const coarse = await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches);
        R.touchRadius = { coarse, rest: radiusRest, pressed };
        coarse && parseFloat(radiusRest) === 12 && radiusRest === pressed.radius && pressed.active
          ? ok(`F ${theme}`, '触屏静息圆角=按压圆角=12px（按下不改 border-radius）', JSON.stringify(R.touchRadius))
          : bad(`F ${theme}`, '触屏裸件静息圆角应预对齐按压圆角 12px（按下不得改 border-radius）', JSON.stringify(R.touchRadius));

        // 拖后回归：仍不聚焦（拖动不抢焦点）
        R.afterDrag = afterDown;
        R.pageErrors = errs.length;
        if (errs.length) bad(`E ${theme}`, '零 pageerror', errs.join(' | '));
        await ctx.close();
      }
    } finally {
      await browser.close().catch(() => {});
    }
  }

  // ── WebKit（本地 HTTP/WS 服务器腿；WebKit 的 page.route 假源在 Windows 下挂） ──
  {
    const wss = new WebSocketServer({ noServer: true });
    const port = 18924;
    const server = createServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      let p = decodeURIComponent(url.pathname);
      if (p === '/') p = '/index.html';
      if (p.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
      const file = normalize(join(WEB, p));
      if (!file.startsWith(normalize(WEB))) { res.writeHead(403); res.end('forbidden'); return; }
      let body;
      try { body = readFileSync(file); } catch { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(body);
    });
    server.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, wsStub);
    });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const browser = await webkit.launch({ headless: true });
    try {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'zh-CN', userAgent: IE_UA });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
      await page.addInitScript(() => {
        localStorage.setItem('nebflow_token', 'e2e-token');
        localStorage.setItem('nebflow_locale', 'zh-CN');
        localStorage.setItem('nebflow_input_history', '[]');
      });
      await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'load', timeout: 30000 });
      await page.waitForSelector('#input', { state: 'attached', timeout: 25000 });
      await page.waitForFunction(() => !!window.__nfMobileNav, null, { timeout: 25000 });
      await page.evaluate(async () => { const nav = await import('/js/mobile/navController.js'); nav.focusMobileChatDock(); });
      await sleep(900);
      const R = report.webkit = { engine: `webkit ${browser.version()}` };

      await page.evaluate(() => document.getElementById('input').focus());
      await page.fill('#input', LONG);
      await sleep(360);
      await page.evaluate(() => document.getElementById('input').blur());
      await sleep(150);
      R.blurred = await page.evaluate(readSel);
      // A 非聚焦：user-select=none；touch-callout 在 WPE 引擎不支持计算属性（CSS.supports=false）
      // ⇒ 走 CSS 静态断言（规则确实带 -webkit-touch-callout:none；iOS Safari 才生效）。
      const cssText = readFileSync(join(WEB, 'css', 'input.css'), 'utf8');
      const calloutRule = /@media\s*\(hover:\s*none\)\s*and\s*\(pointer:\s*coarse\)[\s\S]*?#input:not\(:focus\)[\s\S]*?-webkit-touch-callout:\s*none/.test(cssText);
      R.calloutRule = calloutRule;
      R.blurred.focused === false && R.blurred.userSelect === 'none' && calloutRule
        ? ok('A webkit', '非聚焦 user-select=none（+ 规则含 touch-callout:none 静态断言）', JSON.stringify({ us: R.blurred.userSelect }))
        : bad('A webkit', '非聚焦应 none', JSON.stringify({ blurred: R.blurred, calloutRule }));
      // B 非聚焦 wheel 仍滚（WebKit 无 CDP 触摸通道，沿用 audit-webkit 口径）
      await page.evaluate(() => { const ta = document.getElementById('input'); ta.scrollTop = Math.round((ta.scrollHeight - ta.clientHeight) / 2); });
      await sleep(80);
      const mid = await page.evaluate(readSel);
      const box = await page.evaluate(() => document.querySelector('#input').getBoundingClientRect().toJSON());
      await page.mouse.move(box.left + box.width / 2, box.top + box.height / 2);
      await page.mouse.wheel(0, -300);
      await sleep(280);
      const afterWheel = await page.evaluate(readSel);
      await page.screenshot({ path: join(EVID, 'webkit-unfocused.png') });
      afterWheel.scrollTop !== mid.scrollTop
        ? ok('B webkit', '非聚焦 wheel 滚动框内文字', `${mid.scrollTop}→${afterWheel.scrollTop}/${afterWheel.max}`)
        : bad('B webkit', '非聚焦 wheel 应改变 scrollTop', JSON.stringify({ mid, afterWheel }));
      // C 聚焦后恢复
      await page.evaluate(() => document.getElementById('input').focus());
      await sleep(120);
      R.focused = await page.evaluate(readSel);
      R.focused.focused === true && R.focused.userSelect !== 'none' && R.focused.touchCallout !== 'none'
        ? ok('C webkit', '聚焦后 user-select/touch-callout 恢复')
        : bad('C webkit', '聚焦后应恢复', JSON.stringify(R.focused));
      // D blur 重新生效
      await page.evaluate(() => document.getElementById('input').blur());
      await sleep(120);
      R.reblurred = await page.evaluate(readSel);
      R.reblurred.userSelect === 'none'
        ? ok('D webkit', 'blur 后规则重新生效（none）')
        : bad('D webkit', 'blur 后应回 none', JSON.stringify(R.reblurred));
      // F 触摸内滚安全（2026-12-17）：WPE 无 iOS 原生触摸内滚通道，同 A 条走静态规则
      //   断言（inputSurface.css 的 coarse-pointer 圆角预对齐块）+ 运行时读数（若该引擎
      //   也命中 coarse media 则静息圆角必须 12px，不得在按下时跳变）。
      const surfaceCss = readFileSync(join(WEB, 'css', 'inputSurface.css'), 'utf8');
      const touchRadiusRule = /@media\s*\(hover:\s*none\)\s*and\s*\(pointer:\s*coarse\)[\s\S]*?#input[\s\S]*?border-radius:\s*var\(--nf-field-press-radius\)/.test(surfaceCss);
      R.touchRadius = await page.evaluate(() => ({
        coarse: matchMedia('(hover: none) and (pointer: coarse)').matches,
        rest: getComputedStyle(document.getElementById('input')).borderRadius,
      }));
      R.touchRadiusRule = touchRadiusRule;
      touchRadiusRule && (!R.touchRadius.coarse || parseFloat(R.touchRadius.rest) === 12)
        ? ok('F webkit', '触摸圆角预对齐规则在位（按下不改 border-radius）', JSON.stringify({ rule: touchRadiusRule, ...R.touchRadius }))
        : bad('F webkit', '缺 coarse-pointer 圆角预对齐规则 / 静息圆角非 12px', JSON.stringify({ rule: touchRadiusRule, ...R.touchRadius }));
      // 既有噪声（上一轮 webkit 审计同页同报）：ResizeObserver loop completed ...
      const realErrs = errs.filter((e) => !/ResizeObserver loop/.test(e));
      R.pageErrors = errs.length;
      R.realPageErrors = realErrs.length;
      if (realErrs.length) bad('E webkit', '零 pageerror（除既有 ResizeObserver 噪声）', realErrs.join(' | '));
      else ok('E webkit', '零 pageerror（ResizeObserver 噪声为既有，记录在案）');
    } finally {
      await browser.close().catch(() => {});
      server.close();
      wss.close();
    }
  }

  writeFileSync(join(EVID, 'ios-composer-unfocused-scroll.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${passes.length} pass / ${failures.length} fail — report: ${join(EVID, 'ios-composer-unfocused-scroll.json')}`);
  if (failures.length) {
    console.log('FAILURES:\n- ' + failures.join('\n- '));
    process.exit(1);
  }
}

await run();
