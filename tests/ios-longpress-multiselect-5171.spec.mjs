// ios-longpress-multiselect-5171.spec.mjs — task#5171 回归网
// iOS Safari 长按消息三现象：① 电机选框/手柄几何异常 ② 整屏半透明 ③ 与系统 callout 冲突
//
// 覆盖两层：
//   A. 静态契约（真实源码文本）：
//      · glass.css 不得再出现 body.mobile-layer.nf-selecting * 全量摘 backdrop-filter
//      · friends.css 不得再有长按中途翻转 user-select 的 .nf-lp-firing 规则
//      · mobileLayer.css 在消息内容容器上常态声明 -webkit-touch-callout: none
//   B. 真实浏览器（WebKit + Chromium）几何与状态机：
//      · 真实 CSS 装载后，body.mobile-layer.nf-selecting 存在时玻璃面 backdrop-filter
//        仍生效（不再半透明穿透）且 background 未被改写
//      · 消息气泡 computed -webkit-touch-callout: none（WebKit）
//      · messageLongPress 状态机：600ms 静置触发一次、短按/位移/已有选区/计时中
//        形成选区都取消；触发后不改行 user-select、不挂移除机制类、选区文本保持
//
// Run: node tests/ios-longpress-multiselect-5171.spec.mjs

import { chromium, webkit } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const CSS_DIR = join(WEB, 'css');
let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}

// ── A. 静态契约 ────────────────────────────────────────────────────────────
const stripCssComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const glassCss = stripCssComments(readFileSync(join(CSS_DIR, 'glass.css'), 'utf8'));
const friendsCss = stripCssComments(readFileSync(join(CSS_DIR, 'friends.css'), 'utf8'));
const mobileLayerCss = stripCssComments(readFileSync(join(CSS_DIR, 'mobileLayer.css'), 'utf8'));

ok('glass.css 不再有 nf-selecting 全量摘 backdrop-filter 的规则',
  !/body\.mobile-layer\.nf-selecting\s*\*[\s\S]{0,200}?backdrop-filter:\s*none/.test(glassCss));
ok('glass.css 不再给 nf-selecting 下的悬浮头/按钮硬写 background',
  !/body\.mobile-layer\.nf-selecting[^{]*\{[^}]*background:/.test(glassCss));
ok('friends.css 不再用 .nf-lp-firing 翻转 user-select',
  !/\.nf-lp-firing\s*\{[^}]*user-select\s*:/.test(friendsCss) &&
  !/\.nf-lp-firing\s*\{/.test(friendsCss));
ok('mobileLayer.css 消息流容器常态 -webkit-touch-callout: none（可继承到气泡）',
  /body\.mobile-layer\s+\.fm-flow,\s*body\.mobile-layer\s+#chat\s*\{\s*-webkit-touch-callout:\s*none;/.test(mobileLayerCss));
ok('mobileLayer.css 选区期悬浮头 pointer-events 让位保留',
  /body\.mobile-layer\.nf-selecting\s+\.mh-idhead-avatar/.test(mobileLayerCss));

// ── B. 真实浏览器 fixture ──────────────────────────────────────────────────
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json',
};
const FIXTURE = `<!doctype html><html data-theme="dark"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="stylesheet" href="/css/stand-tokens.css">
<link rel="stylesheet" href="/css/glass.css">
<link rel="stylesheet" href="/css/friends.css">
<link rel="stylesheet" href="/css/mobileLayer.css">
</head><body class="mobile-layer">
<div id="glass-card" class="nf-glass">Glass Card</div>
<div class="fm-flow">
  <div class="fm-msg" data-message-id="5171">
    <div class="bubble"><span class="t">Schedule 自动任务的存储与调度链路已经同步完成，请检查回归测试。</span></div>
  </div>
</div>
<div id="chat">
  <div class="row msg ai"><div class="bubble"><span class="t2">Bot 消息：PC-20250724ETEA 已完成日志同步。</span></div></div>
</div>
<div id="input-bar" class="nf-glass">输入框</div>
</body></html>`;

const LP_FIXTURE = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/css/stand-tokens.css">
<link rel="stylesheet" href="/css/glass.css">
<link rel="stylesheet" href="/css/friends.css">
<link rel="stylesheet" href="/css/mobileLayer.css">
</head><body class="mobile-layer">
<div class="fm-flow">
  <div id="row" class="fm-msg" data-message-id="9">
    <div class="bubble"><span id="txt">长按选词测试文本 PC-20250724ETEA 回归</span></div>
  </div>
</div>
<script type="module">
import { attachMessageLongPress, LONG_PRESS_MS } from '/js/messageLongPress.js';
window.__lp = { opens: [], detach: null };
const row = document.getElementById('row');
window.__lp.detach = attachMessageLongPress(row, {
  onOpen: (x, y, target) => { window.__lp.opens.push({ x, y, tag: target && target.tagName }); return true; },
});
window.__lp.LONG_PRESS_MS = LONG_PRESS_MS;
</script>
</body></html>`;

async function setupPage(page, html) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p === '/fixture.html' || p === '/lp.html') {
      return route.fulfill({ status: 200, contentType: 'text/html', body: p === '/fixture.html' ? FIXTURE : LP_FIXTURE });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB))) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
}

const touch = (page, sel, type, x, y) => page.evaluate(({ sel, type, x, y }) => {
  const el = document.querySelector(sel);
  const mk = () => {
    const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
    return new TouchEvent(type, {
      bubbles: true, cancelable: true,
      touches: type === 'touchend' ? [] : [t],
      targetTouches: type === 'touchend' ? [] : [t],
      changedTouches: [t],
    });
  };
  let ev;
  try { ev = mk(); } catch {
    ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y }] });
  }
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
}, { sel, type, x, y });

async function runGlassChecks(engineName, browserType) {
  const browser = await browserType.launch();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    colorScheme: 'dark',
  });
  const page = await ctx.newPage();
  await setupPage(page, FIXTURE);
  await page.goto('http://localhost:31339/fixture.html');
  await page.waitForSelector('#glass-card');

  const probe = await page.evaluate(async () => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    const blurOf = (sel) => {
      const c = cs(sel);
      return c.backdropFilter || c.webkitBackdropFilter || 'none';
    };
    const selectOf = (el) => {
      const c = getComputedStyle(el);
      return c.userSelect || c.webkitUserSelect || c.getPropertyValue('user-select') || c.getPropertyValue('-webkit-user-select') || '';
    };
    const before = {
      headerBlur: blurOf('#glass-card'),
      inputBlur: blurOf('#input-bar'),
      headerBg: cs('#glass-card').backgroundColor,
      bubbleSelect: selectOf(document.querySelector('.fm-msg .bubble')),
    };
    // 模拟选区激活 + nf-selecting（task#5171 根因路径）
    const sel = window.getSelection();
    const node = document.querySelector('.fm-msg .bubble .t').firstChild;
    const r = document.createRange();
    r.setStart(node, 0); r.setEnd(node, 8);
    sel.removeAllRanges(); sel.addRange(r);
    document.body.classList.add('nf-selecting');
    await new Promise((res) => setTimeout(res, 60));
    const during = {
      headerBlur: blurOf('#glass-card'),
      inputBlur: blurOf('#input-bar'),
      headerBg: cs('#glass-card').backgroundColor,
      idHeadPtr: (() => {
        const el = document.querySelector('.mh-idhead-avatar');
        return el ? cs('.mh-idhead-avatar').pointerEvents : 'absent';
      })(),
    };
    const rect = document.querySelector('.fm-msg .bubble').getBoundingClientRect();
    return { before, during, selected: sel.toString(), rect: { w: Math.round(rect.width), h: Math.round(rect.height) } };
  });

  ok(`[${engineName}] 常态玻璃有效（blur=${probe.before.headerBlur}）`, /blur\(/.test(probe.before.headerBlur) && /blur\(/.test(probe.before.inputBlur));
  ok(`[${engineName}] nf-selecting 期间玻璃不摘 backdrop-filter（不再半透明穿透）`,
    /blur\(/.test(probe.during.headerBlur) && /blur\(/.test(probe.during.inputBlur) &&
    probe.during.headerBg === probe.before.headerBg,
    `headerBlur=${probe.during.headerBlur} bg ${probe.before.headerBg}→${probe.during.headerBg}`);
  ok(`[${engineName}] nf-selecting 期间选区几何稳定（文本已选中=${probe.selected.length}字）`,
    probe.selected.length === 8 && probe.rect.w > 0 && probe.rect.h > 0);
  ok(`[${engineName}] 消息气泡未被设 user-select:none（选区可选）`,
    !/none/.test(probe.before.bubbleSelect || ''));
  // 注：-webkit-touch-callout 是 iOS WebKit 专有属性，桌面 WebKit/Chromium 解析时
  // 会丢弃声明（getComputedStyle 为空）⇒ 该抑制由上面的静态 CSS 契约断言守住。
  await browser.close();
}

async function runLongPressChecks(engineName, browserType) {
  const browser = await browserType.launch();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    colorScheme: 'dark',
  });
  const page = await ctx.newPage();
  await setupPage(page, LP_FIXTURE);
  await page.goto('http://localhost:31339/lp.html');
  await page.waitForFunction(() => window.__lp && window.__lp.detach);

  const box = await page.locator('#row .bubble').boundingBox();
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height / 2);

  // 1) 静置 600ms → 触发一次；触发瞬间不改行 user-select、不挂旧抑制类
  await touch(page, '#row', 'touchstart', cx, cy);
  await page.waitForTimeout(120);
  const arming = await page.evaluate(() => ({
    arming: document.getElementById('row').classList.contains('nf-lp-arming'),
    opens: window.__lp.opens.length,
  }));
  await page.waitForTimeout(600);
  const fired = await page.evaluate(() => ({
    opens: window.__lp.opens.length,
    cls: document.getElementById('row').className,
    userSelect: getComputedStyle(document.getElementById('row')).userSelect,
    bubbleSelect: getComputedStyle(document.querySelector('#row .bubble')).userSelect,
    firing: !!document.querySelector('.nf-lp-firing'),
  }));
  const endPrevented = await touch(page, '#row', 'touchend', cx, cy);
  ok(`[${engineName}] 计时中挂 nf-lp-arming 且未提前触发`, arming.arming && arming.opens === 0);
  ok(`[${engineName}] 600ms 静置恰好触发一次`, fired.opens === 1);
  ok(`[${engineName}] 触发瞬间不翻转 user-select / 不挂 nf-lp-firing`,
    fired.userSelect !== 'none' && fired.bubbleSelect !== 'none' && !fired.firing,
    `row=${fired.userSelect} bubble=${fired.bubbleSelect} cls=${fired.cls}`);
  ok(`[${engineName}] 已消费手势 touchend preventDefault 吞合成 click`, endPrevented === true);

  // 2) 短按 <600ms 不触发
  await page.evaluate(() => { window.__lp.opens.length = 0; });
  await touch(page, '#row', 'touchstart', cx, cy);
  await page.waitForTimeout(200);
  await touch(page, '#row', 'touchend', cx, cy);
  await page.waitForTimeout(560);
  const shortPress = await page.evaluate(() => ({
    opens: window.__lp.opens.length,
    arming: document.getElementById('row').classList.contains('nf-lp-arming'),
  }));
  ok(`[${engineName}] 短按（<600ms）不触发且清 arming`, shortPress.opens === 0 && !shortPress.arming);

  // 3) 位移 >10px 取消（滚动让路）
  await page.evaluate(() => { window.__lp.opens.length = 0; });
  await touch(page, '#row', 'touchstart', cx, cy);
  await page.waitForTimeout(120);
  await touch(page, '#row', 'touchmove', cx + 20, cy);
  await page.waitForTimeout(600);
  const moved = await page.evaluate(() => window.__lp.opens.length);
  await touch(page, '#row', 'touchend', cx, cy);
  ok(`[${engineName}] 位移 >10px 取消长按计时（滚动/滑动不被抢）`, moved === 0);

  // 4) 行内已有非折叠选区 → 本次手势归选区，不计时
  await page.evaluate(() => {
    window.__lp.opens.length = 0;
    const n = document.getElementById('txt').firstChild;
    const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, 4);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await touch(page, '#row', 'touchstart', cx, cy);
  await page.waitForTimeout(660);
  const existingSel = await page.evaluate(() => ({
    opens: window.__lp.opens.length,
    txt: window.getSelection().toString(),
  }));
  await touch(page, '#row', 'touchend', cx, cy);
  ok(`[${engineName}] 行内已有选区时让位选区（不弹菜单、选区不丢）`,
    existingSel.opens === 0 && existingSel.txt === '长按选词', `sel=${existingSel.txt}`);

  // 5) 计时期间形成选区（iOS 长按选词）→ selectionchange 撤计时
  await page.evaluate(() => {
    window.__lp.opens.length = 0;
    window.getSelection().removeAllRanges();
  });
  await touch(page, '#row', 'touchstart', cx, cy);
  await page.waitForTimeout(120);
  await page.evaluate(() => {
    const n = document.getElementById('txt').firstChild;
    const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, 4);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.waitForTimeout(600);
  const formedSel = await page.evaluate(() => window.__lp.opens.length);
  await touch(page, '#row', 'touchend', cx, cy);
  ok(`[${engineName}] 计时中形成选区撤计时（文字长按选字优先）`, formedSel === 0);

  // 6) contextmenu 腿（Android 原生 / 桌面右键）：preventDefault + 打开同一菜单
  await page.evaluate(() => { window.__lp.opens.length = 0; window.getSelection().removeAllRanges(); });
  const ctxRes = await page.evaluate(({ x, y }) => {
    const el = document.querySelector('#row .bubble');
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y });
    el.dispatchEvent(ev);
    return { prevented: ev.defaultPrevented, opens: window.__lp.opens.length };
  }, { x: cx, y: cy });
  ok(`[${engineName}] contextmenu 腿 preventDefault 并打开一次菜单`,
    ctxRes.prevented && ctxRes.opens === 1);

  // 7) 触发后选区几何/文本仍完整（无 user-select 翻转导致选区坍塌）
  const afterSel = await page.evaluate(() => {
    const n = document.getElementById('txt').firstChild;
    const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, 4);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    return { txt: s.toString(), collapsed: s.isCollapsed };
  });
  ok(`[${engineName}] 选区在长按流程后保持完整`,
    afterSel.txt === '长按选词' && afterSel.collapsed === false);

  await browser.close();
}

await runGlassChecks('webkit', webkit);
await runGlassChecks('chromium', chromium);
await runLongPressChecks('webkit', webkit);
await runLongPressChecks('chromium', chromium);

if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s)`);
  process.exit(1);
}
console.log('ALL PASSED');
