#!/usr/bin/env node
// touch-diag.spec.mjs — nf-touchdiag 真机触控取证探针硬闸（iOS 输入框内滚批
// 2026-12-14，作者令「交付一个真机取证探针……自测：模拟器里开着探针复现一次，
// 把记录面板拍下来」）。
//
// 被验契约（src/main/resources/web/js/touchDiag.js 头注的**零副作用契约** + 取证面）：
//   A 默认关（hash 未命中）：模块体一行不执行 —— 无面板、无 window.__nfTouchDiag、
//     Event.prototype.preventDefault 保持原生（toString 未变）；真触摸事件流过后
//     依旧无任何挂载痕迹；应用照常起（#input 在、手机层在）。
//   B 开（#nf-touchdiag）：
//     B1 面板在 + __nfTouchDiag.dump() 可用 + preventDefault 归因补丁已上
//     B2 真触摸拖动（CDP 390×844 触屏，作者设备档）：touchstart/touchend 快照里
//        #input scrollTop 前后值真实变化（仿真引擎内滚这一面照常工作）
//     B3 快照字段全：字号（本树 --ds-fs-bubble = 14.5px < 16px ⇒ 聚焦自动缩放
//        候选证据）· 选区 · activeElement · #input 包裹链 touch-action ·
//        visualViewport scale/offsetTop/width/height
//     B4 preventDefault 归因：textarea 起手的竖向拖动**零 pd 记录**（两个 document
//        级非 passive touchmove 都排除了 form 起手 —— 若有 pd，桌面仿真就该看见）
//     B5 面板按钮：标记 → k:'m' 记录；复制 → 剪贴板含探针 JSON
//   C 热更形态（build/web-dist 打包产物）：hash 开 → 面板在 + 同一拖动判据在
//     **bundle 形态**成立（esbuild minify + 动态 chunk 边界保留 —— 探针随下一次
//     热更上线的同一形态）。
//   G 全程零 pageerror。
//
// 跑法（先打包，C 腿验的就是产物）：
//   node scripts/build-web.mjs && node tests/touch-diag.spec.mjs
// 截图：EVID 目录（缺省 .stand/tmp/touch-diag/evidence/<label>）

import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const WEB = join(REPO, 'src', 'main', 'resources', 'web');
const DIST = join(REPO, 'build', 'web-dist');
const LABEL = process.env.LABEL || 'after';
const EVID = process.env.EVID || join(REPO, '.stand', 'tmp', 'touch-diag', 'evidence', LABEL);
mkdirSync(EVID, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.map': 'application/json',
};
const SID = 'sess-1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const passes = [];
const ok = (id, name, extra = '') => { passes.push(`${id} ${name}`); console.log(`PASS  ${id} ${name}${extra ? '  — ' + extra : ''}`); };
const bad = (id, name, detail = '') => { failures.push(`${id} ${name}`); console.log(`FAIL  ${id} ${name}${detail ? '  — ' + detail : ''}`); };

const HISTORY = Array.from({ length: 10 }, (_, i) => ({
  type: i % 2 === 0 ? 'user' : 'ai',
  text: `历史消息 ${i + 1}：一条足够长的消息，把列表撑出滚动余量。`,
  timestamp: Date.now() - (10 - i) * 60000,
}));

/** rootDir: 源树（默认）或打包产物 build/web-dist（热更形态腿）。 */
async function boot(page, { hash = '', theme = 'dark', rootDir = WEB } = {}) {
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('nebflow_input_history', '[]');
    window.__nfNativePDToString = Event.prototype.preventDefault.toString();
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    const file = normalize(join(rootDir, p));
    if (!file.startsWith(normalize(rootDir))) return route.fulfill({ status: 403, body: 'forbidden' });
    let body;
    try { body = readFileSync(file); } catch { return route.fulfill({ status: 404, body: 'not found' }); }
    return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body });
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', requestId: m.requestId, sessionId: m.sessionId, messages: HISTORY, hasMore: false, offset: 0, total: HISTORY.length }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, agentName: 'Stand', title: 'T', updatedAt: Date.now() }], activeId: SID, folders: [] }));
  });
  await page.goto(`http://localhost:1/index.html${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { state: 'attached', timeout: 20000 });
  await page.waitForFunction(() => !!window.__nfMobileNav, null, { timeout: 20000 });
  const viaModule = await page.evaluate(async () => {
    try {
      const nav = await import('/js/mobile/navController.js');
      nav.focusMobileChatDock();
      return true;
    } catch {
      return false; // bundle 形态：/js/… 模块路由不存在（已打包，探针面注册表也不含 nav）
    }
  });
  if (viaModule) {
    // 源树腿：等生产同款导航栈顶。
    await page.waitForFunction(() => {
      const nav = window.__nfMobileNav;
      return nav && nav.stack && nav.stack[nav.stack.length - 1] === 'chat';
    }, null, { timeout: 20000 });
  } else {
    // bundle 腿的**夹具动作**（本腿验的是「探针在打包形态工作」，不是导航形态）：
    // 默认栈顶 'messages' 的 .mobile-page.live 全视口盖住聊天根（audit 实测坑），
    // 触摸坐标全被盖板截走 ⇒ 隐藏盖板让真实 composer 落到命中点上。产品 DOM
    // 只动 display，不动 composer 本体。
    await sleep(1200);
    await page.evaluate(() => {
      for (const p of document.querySelectorAll('.mobile-page.live')) p.style.display = 'none';
    });
    await sleep(300);
  }
  await page.evaluate((th) => document.documentElement.setAttribute('data-theme', th), theme);
  await sleep(700);
}

// 上面 addInitScript 记下原生 pd 的 toString，供 A2（默认关）比对。

const LONG = Array.from({ length: 22 }, (_, i) => `第 ${i + 1} 行：输入框内文字滚动复现文本，超过封顶高度后应能在框内上下滑动查看开头与结尾。`).join('\n');

async function touchDragY(ctx, page, sel, dir, repeat = 1) {
  const cdp = await ctx.newCDPSession(page);
  let last = null;
  for (let n = 0; n < repeat; n++) {
    const m = await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height };
    }, sel);
    if (!m) break;
    const amp = Math.max(24, Math.min(m.h / 2 - 10, 80));
    const dy = dir === 'down' ? amp : -amp;
    const tp = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1, radiusX: 8, radiusY: 8, force: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(m.x, m.y - dy / 2) });
    for (let i = 1; i <= 10; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(m.x, (m.y - dy / 2) + (dy * i) / 10) });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(240);
    last = await page.evaluate((s) => {
      const el = document.querySelector(s);
      return el ? { scrollTop: Math.round(el.scrollTop), max: Math.max(0, el.scrollHeight - el.clientHeight) } : null;
    }, sel);
  }
  await cdp.detach().catch(() => {});
  return last;
}

async function run() {
  const browser = await chromium.launch({ headless: process.env.HEADED ? false : true });
  const report = { meta: { label: LABEL, at: new Date().toISOString() }, legs: {} };
  try {
    // ── Leg A：默认关（零副作用契约） ──
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
        locale: 'zh-CN', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(String(e)));
      await boot(page, { theme: 'dark' });
      const A = report.legs.off = {};
      A.panelAbsent = await page.evaluate(() => !document.getElementById('nf-touchdiag-panel'));
      A.globalAbsent = await page.evaluate(() => !window.__nfTouchDiag);
      A.pdNative = await page.evaluate(() => Event.prototype.preventDefault.toString() === window.__nfNativePDToString);
      A.appBooted = await page.evaluate(() => !!document.querySelector('#input') && document.body.classList.contains('mobile-layer'));
      await touchDragY(ctx, page, '#input', 'down', 2);
      A.stillAbsent = await page.evaluate(() => !window.__nfTouchDiag && !document.getElementById('nf-touchdiag-panel'));
      A.pageErrors = errs.length;
      A.panelAbsent && A.globalAbsent && A.pdNative && A.appBooted && A.stillAbsent && !errs.length
        ? ok('A', '默认关：零挂载（无面板/无全局/pd 原生/应用照常/触摸后仍零挂载）')
        : bad('A', '默认关零副作用', JSON.stringify(A));
      await ctx.close();
    }

    // ── Leg B：开（#nf-touchdiag），dark + light ──
    for (const theme of ['dark', 'light']) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
        locale: 'zh-CN', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      });
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost:1' }).catch(() => {});
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(String(e)));
      await boot(page, { hash: '#nf-touchdiag', theme });
      const B = report.legs[theme] = {};

      B.panel = await page.evaluate(() => !!document.getElementById('nf-touchdiag-panel'));
      B.dumpWorks = await page.evaluate(() => {
        const d = window.__nfTouchDiag && window.__nfTouchDiag.dump();
        return !!(d && d.meta && Array.isArray(d.records));
      });
      B.pdPatched = await page.evaluate(() => {
        const d = window.__nfTouchDiag.dump();
        return d.meta.pdPatched === true;
      });
      B.panel && B.dumpWorks && B.pdPatched
        ? ok(`B1 ${theme}`, '面板在 + dump 可用 + pd 归因补丁已上')
        : bad(`B1 ${theme}`, '探针激活面', JSON.stringify({ panel: B.panel, dumpWorks: B.dumpWorks, pdPatched: B.pdPatched }));

      // 长文本 + 真触摸拖动（作者复现动作）
      await page.evaluate(() => document.getElementById('input').focus());
      await page.fill('#input', LONG);
      await sleep(380);
      const before = await page.evaluate(() => Math.round(document.getElementById('input').scrollTop));
      const drag = await touchDragY(ctx, page, '#input', 'down', 3);
      await page.screenshot({ path: join(EVID, `panel-${theme}-after-drag.png`) });
      const dump = await page.evaluate(() => window.__nfTouchDiag.dump());
      B.records = dump.records.length;
      B.touchstartOnTa = dump.records.some((r) => r.k === 'e' && r.ev === 'touchstart' && /textarea#input/.test(r.tgt || ''));
      B.snapshots = dump.records.filter((r) => r.k === 's' && (r.ev === 'touchstart' || r.ev === 'touchend')).length;
      B.scrolled = !!(drag && drag.scrollTop > 0 && drag.max > 0);
      B.pdOnTextareaGesture = dump.records.filter((r) => r.k === 'pd' && /textarea#input/.test(r.tgt || '')).length;
      const snap = dump.records.filter((r) => r.k === 's' && r.ev === 'touchend').pop() || {};
      B.fields = {
        font: snap.ta && snap.ta.font,
        vv: snap.vv,
        touchAction: snap.touchAction,
        ae: snap.ae,
        sel: snap.ta && snap.ta.sel,
        before,
        after: drag && drag.scrollTop,
      };
      const fieldsOk = snap.ta && snap.ta.font === '16px'   // 手机层显式档（css/mobile.css:90-95
        // + design-system.css:471 --ds-fs-mobile-callout:16px「iOS 不缩放硬下限」）——
        // 探针实测读数，非 token 14.5px（那是桌面/气泡档，手机层有覆盖）
        && snap.vv && Math.abs(snap.vv.scale - 1) < 0.01 && typeof snap.vv.offsetTop === 'number'
        && snap.vv.h === 844 && snap.touchAction && Object.keys(snap.touchAction).length >= 4
        && typeof snap.ta.sel === 'string';
      B.touchstartOnTa && B.snapshots >= 2 && B.scrolled && B.pdOnTextareaGesture === 0 && fieldsOk
        ? ok(`B2-4 ${theme}`, '真触摸拖动记录完整：起手在 textarea / 快照前后 / 内滚真实发生 / 零 pd', `scrollTop ${before}→${drag.scrollTop}/${drag.max}, font ${snap.ta.font}, vv s${snap.vv.scale} oy${snap.vv.offsetTop} h${snap.vv.h}`)
        : bad(`B2-4 ${theme}`, '取证面/判据', JSON.stringify(B));

      // B5 按钮腿：标记 + 复制
      await page.click('[data-act="mark"]');
      await sleep(120);
      const hasMark = await page.evaluate(() => window.__nfTouchDiag.dump().records.some((r) => r.k === 'm'));
      await page.click('[data-act="copy"]').catch(() => {});
      await sleep(300);
      const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
      B.mark = hasMark;
      B.copy = clip.includes('"tag":"nf-touchdiag"') && clip.includes('"records"');
      hasMark && B.copy
        ? ok(`B5 ${theme}`, '标记 + 复制 JSON（剪贴板含探针记录）', `clip ${clip.length}B`)
        : bad(`B5 ${theme}`, '面板按钮', JSON.stringify({ hasMark, copyLen: clip.length }));
      B.pageErrors = errs.length;
      if (errs.length) bad(`G ${theme}`, '零 pageerror', errs.join(' | '));
      await ctx.close();
    }

    // ── Leg C：热更形态（build/web-dist） ──
    if (!existsSync(join(DIST, 'index.html'))) {
      bad('C', '打包产物缺 index.html —— 先跑 node scripts/build-web.mjs（C 腿验的就是热更形态）');
    } else {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
        locale: 'zh-CN', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(String(e)));
      await boot(page, { hash: '#nf-touchdiag', theme: 'dark', rootDir: DIST });
      const C = report.legs.dist = {};
      C.panel = await page.evaluate(() => !!document.getElementById('nf-touchdiag-panel'));
      await page.evaluate(() => document.getElementById('input').focus());
      await page.fill('#input', LONG);
      await sleep(380);
      const drag = await touchDragY(ctx, page, '#input', 'down', 3);
      const dump = await page.evaluate(() => window.__nfTouchDiag.dump());
      C.records = dump.records.length;
      C.scrolled = !!(drag && drag.scrollTop > 0);
      C.touchstartOnTa = dump.records.some((r) => r.k === 'e' && r.ev === 'touchstart' && /textarea#input/.test(r.tgt || ''));
      C.pageErrors = errs.length;
      C.panel && C.records > 10 && C.scrolled && C.touchstartOnTa && !errs.length
        ? ok('C', '热更形态（bundle）探针工作：面板 + 记录 + 内滚判据', `records ${C.records}, scrollTop→${drag.scrollTop}`)
        : bad('C', 'bundle 形态取证', JSON.stringify(C));
      await ctx.close();
    }
  } finally {
    await browser.close().catch(() => {});
  }

  writeFileSync(join(EVID, 'touch-diag-spec.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${passes.length} pass / ${failures.length} fail — report: ${join(EVID, 'touch-diag-spec.json')}`);
  if (failures.length) {
    console.log('FAILURES:\n- ' + failures.join('\n- '));
    process.exit(1);
  }
}

await run();
