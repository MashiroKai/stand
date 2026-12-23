#!/usr/bin/env node
// _colresizer-ab.mjs — colResizer 拖拽路径新旧版确定性 A/B（离线夹具，零环境噪声）。
//
// 背景（作者 2026-12-23 20:15 报障）：拖侧栏调 Canvas 宽度「一卡一卡」。
// 真页取证（tests/_canvas-drag-perf.mjs 对 :6138）已定位：colResizer 每 mousemove
// 直写宽度并同步派发 `nebflow-col-resize`（colResizer.js:228/330），监听方
// （canvas.js syncDeckBox 的 offset 读 :6270→4918、refreshCanvasLayoutMode 的
// getBoundingClientRect 读 :7399→1150）写后读 ⇒ 每事件 2-3 次强制同步布局。
//
// 本夹具把变量隔离到**只有 colResizer.js 一个**：最小三列 DOM + 复刻 split.css 的
// 手柄命中区/过渡禁用规则 + 复刻 canvas.js 的「事件里读 gBCR」监听，分别装载
// 旧版（base 提交）与新版（rAF 合批修复）colResizer.js 各拖一轮，比：
//   · `nebflow-col-resize` 派发次数（每事件 vs 每帧）
//   · 监听内 gBCR 强制布局总耗时（写后读抖动的直接读数）
//   · 帧读数（rAF 间隔）
//
// 用法：node tests/_colresizer-ab.mjs [--old <old.js>] [--new <new.js>] [--out <json>]
//   --old/--new 缺省：old = git show <base>:colResizer.js 落临时文件，new = 本检出工作区文件。
// 退出码：0 = 两腿都采到读数。

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));

function findPlaywright() {
  let dir = HERE;
  for (let i = 0; i < 8; i++) {
    const cand = join(dir, 'node_modules', 'playwright', 'index.mjs');
    if (existsSync(cand)) return cand;
    dir = dirname(dir);
  }
  return '';
}
const PW_ENTRY = process.env.PLAYWRIGHT_ENTRY || findPlaywright();
if (!PW_ENTRY) {
  console.error('playwright 不可达：既无逐级 node_modules，也未设 PLAYWRIGHT_ENTRY');
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(resolve(PW_ENTRY)));

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};

const WT_ROOT = resolve(HERE, '..');
const NEW_FILE = resolve(arg('new', join(WT_ROOT, 'src', 'main', 'resources', 'web', 'js', 'colResizer.js')));
let OLD_FILE = arg('old', '');
if (!OLD_FILE) {
  // 从 base 提交（当前分支 merge-base）落临时旧版
  const base = execFileSync('git', ['-C', WT_ROOT, 'merge-base', 'HEAD', 'feat/base'], { encoding: 'utf8' }).trim();
  OLD_FILE = join(tmpdir(), `colResizer.old-${base.slice(0, 10)}.js`);
  writeFileSync(OLD_FILE, execFileSync('git', ['-C', WT_ROOT, 'show', `${base}:src/main/resources/web/js/colResizer.js`], { encoding: 'utf8' }));
}
OLD_FILE = resolve(OLD_FILE);
const OUT = arg('out', join(HERE, '..', '.stand', 'tmp', 'colresizer-ab', 'ab.json'));
const HEADED = argv.includes('--headed');
// 事件步进间隔 ms：8 ≈ 125Hz 普通鼠标；2 ≈ 333Hz（高回报率鼠标，作者游戏机常态）。
// 事件密度 > 帧率时 rAF 合批上限才咬合（实测本机 rAF ~160fps，8ms 步进下事件<帧不咬合）。
const INTERVAL = Number(arg('interval', '8'));

// ── 夹具页：最小三列 + 复刻关键 CSS 规则（手柄命中区 / 拖拽期过渡禁用）──
const FIXTURE = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  :root { --canvas-width: 45vw; }
  html, body { height: 100%; margin: 0; }
  body { display: flex; align-items: stretch; overflow: hidden; }
  #sidebar { flex: 0 0 208px; background: #202433; }
  #main { flex: 1 1 auto; background: #2a2f42; min-width: 320px; }
  #canvas-panel { flex: 0 0 var(--canvas-width, 45vw); background: #1c2030; }
  #sidebar, #main, #canvas-panel { transition: flex-basis .32s cubic-bezier(.4,0,.2,1); }
  .col-resizer { flex: 0 0 0; position: relative; z-index: 40; cursor: col-resize; display: block; border-radius: 6px; }
  .col-resizer::after { content: ''; position: absolute; top: calc(50% - 32px); height: 64px; left: -8px; width: 16px; z-index: 1; }
  .col-resizer::before { content: ''; position: absolute; top: 50%; left: 50%; transform: translate(-50%,-50%); width: 4px; height: 36px; border-radius: 6px; background: #888; opacity: .25; pointer-events: none; }
  body.col-resizing { cursor: col-resize; user-select: none; }
  body.col-resizing #sidebar, body.col-resizing #main, body.col-resizing #canvas-panel { transition: none; }
  .filler { color: #99a; font: 12px monospace; padding: 8px; white-space: pre-wrap; }
</style></head>
<body class="canvas-open">
  <div id="sidebar"><div class="filler">sidebar</div></div>
  <div class="col-resizer" id="rz-0"></div>
  <div id="main"><div class="filler" id="main-filler">main</div></div>
  <div class="col-resizer" id="rz-1"></div>
  <div id="canvas-panel"><div class="filler">canvas</div></div>
  <script type="module">
    // 复刻 canvas.js 拖拽期监听形态：事件里读 gBCR（写后读 = 强制布局）
    window.__m = { evts: 0, gcrMs: 0, gcrN: 0, engaged: false, frames: [] };
    window.addEventListener('nebflow-col-resize', () => {
      window.__m.evts++;
      const t0 = performance.now();
      document.getElementById('sidebar').getBoundingClientRect().width;
      document.getElementById('canvas-panel').getBoundingClientRect().width;
      window.__m.gcrMs += performance.now() - t0;
      window.__m.gcrN++;
    });
    const mo = new MutationObserver(() => {
      if (document.body.classList.contains('col-resizing')) window.__m.engaged = true;
    });
    mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    let last = 0;
    const loop = (t) => { if (last) window.__m.frames.push(t - last); last = t; requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    const { initColResizers } = await import('/js/colResizer.js');
    initColResizers();
    window.__ready = true;
  </script>
</body></html>`;

async function runLeg(browser, label, colResizerFile) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await context.newPage();
  // 只换被测件：colResizer.js = 指定版本；branding.js = 桩（key() 零依赖）
  await page.route('**/js/branding.js*', (route) =>
    route.fulfill({ body: 'export const key = (s) => "nf_" + s;\n', contentType: 'text/javascript' }));
  await page.route('**/js/colResizer.js*', (route) =>
    route.fulfill({ body: readFileSync(colResizerFile, 'utf8'), contentType: 'text/javascript' }));
  await page.route('**/fixture.html*', (route) =>
    route.fulfill({ body: FIXTURE, contentType: 'text/html' }));
  await page.goto('http://fixture.local/fixture.html');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 10_000 });
  await page.waitForTimeout(300);

  const b = await page.locator('#rz-1').boundingBox();
  const cx = b.x + b.width / 2;
  const cy = b.y + 450;
  await page.evaluate(() => { window.__m.evts = 0; window.__m.gcrMs = 0; window.__m.gcrN = 0; window.__m.engaged = false; window.__m.frames.length = 0; });
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 125; i++) {
    await page.mouse.move(cx + 40 * Math.sin((i / 125) * Math.PI * 4), cy);
    await page.waitForTimeout(INTERVAL);
  }
  await page.mouse.up();
  await page.waitForTimeout(200);
  const m = await page.evaluate(() => ({
    ...window.__m,
    frames: undefined,
    frameN: window.__m.frames.length,
    maxFrame: Math.round(Math.max(0, ...window.__m.frames) * 10) / 10,
    canvasWidth: getComputedStyle(document.getElementById('canvas-panel')).flexBasis,
    sidebarWidth: Math.round(document.getElementById('sidebar').getBoundingClientRect().width),
  }));
  m.frames = undefined;
  await context.close();
  return { label, file: colResizerFile, ...m };
}

const browser = await chromium.launch({
  // 🔴 必须 headed 跑结论腿：headless 的 rAF 不与 vsync 锁定（实测拖拽期 ~163fps），
  // rAF 合批上限不生效；真窗口（headed）才有 60Hz vsync —— 与作者实机同条件。
  headless: !HEADED,
  args: ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
});
if (!readFileSync(NEW_FILE, 'utf8').includes('pendingDx')) {
  console.error('新版 colResizer.js 未含 rAF 合批标记（pendingDx）——用错文件了');
  process.exit(2);
}
const legs = [];
try {
  for (const [label, file] of [['old(base)', OLD_FILE], ['new(rAF-batched)', NEW_FILE]]) {
    const r = await runLeg(browser, label, file);
    legs.push(r);
    console.log(`[${label}] engaged=${r.engaged} colResize=${r.evts} gcrN=${r.gcrN} gcrMs=${Math.round(r.gcrMs * 10) / 10}`
      + ` frames=${r.frameN} maxFrame=${r.maxFrame}ms sidebarW=${r.sidebarWidth} canvas=${r.canvasWidth}`);
  }
} finally {
  await browser.close();
}
const ok = legs.length === 2 && legs.every((l) => l.engaged);
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), old: OLD_FILE, new: NEW_FILE, legs }, null, 2));
console.log(`\nA/B → ${OUT}`);
process.exit(ok ? 0 : 1);
