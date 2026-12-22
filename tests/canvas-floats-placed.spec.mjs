// canvas-floats-placed.spec.mjs — #5797「× 与堆叠胶囊乱跑」落位门回归
//
// 现状锚点（修前）：
//   · #canvas-head-close / #canvas-tr-pill = body 级 position:fixed 画布浮钮，
//     坐标唯一写点 = canvas.js syncDeckBox（读 deckPanelRect → 写 top/left/right）。
//   · display 档 = body.canvas-open:not(.mobile-layer)（split.css）——canvas-open
//     落类**即刻** display:inline-flex，而坐标首次写入要等开板动画收尾
//     （initDeck transitionend / openCanvas 380ms 尾补）。整段开板动画里两钮钉在
//     CSS 缺省位（top 10 / left 12、right 12）= 视口左上 = 消息面板/侧栏行上方
//     （z-250 盖过面板内容），动画收尾才跳到面板角 —— 作者实拍「有时候会出现
//     这个叉号乱跑的现象」。重开且面板盒未变时 syncDeckBox 缓存全等
//     early-return 同样永不落笔。
//   修法（本批）：落位门 —— 缺省 visibility:hidden；body.canvas-floats-placed
//   由 syncDeckBox「读到当前面板盒并写过坐标」后开启；openCanvas 摘类复位 +
//   deckBoxDirty 置脏。
//
// 覆盖：
//   A. 文本契约：两浮钮缺省 visibility:hidden；placed 类开启 visible；display 档
//      既有守卫（canvas-open / mobile-layer）原样；JS 侧 openCanvas 复位+置脏、
//      syncDeckBox 独立于 `same` 短路落类、两钮缺席不加。
//   B. 行为（真实 split.css + 真实 DOM 骨架，Playwright chromium）：
//      B1 canvas-open 未落位 ⇒ 两钮 display:inline-flex 且 computed
//         visibility:hidden —— elementFromPoint 打不到（修前此处命中 ×）；
//      B2 加 placed ⇒ visibility:visible 且 elementFromPoint 命中 ×；
//      B3 mobile-layer 守卫仍在（display:none !important 不被本批改动）。
//   C. 前后实拍（EV 环境变量目录，shots/ 前后两张）。
//
// 用法：node tests/canvas-floats-placed.spec.mjs （无实例依赖；EV 可选）。
import { chromium } from '@playwright/test';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const CSS_DIR = join(ROOT, 'src', 'main', 'resources', 'web', 'css');
const EV = process.env.CANVAS_FLOATS_EV || join(tmpdir(), 'canvas-floats-placed');
mkdirSync(join(EV, 'shots'), { recursive: true });

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra: String(extra) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) process.exitCode = 1;
};

// ── A. 文本契约 ──────────────────────────────────────────────────────────
const splitCss = readFileSync(join(CSS_DIR, 'split.css'), 'utf8');
const canvasJs = readFileSync(join(ROOT, 'src', 'main', 'resources', 'web', 'js', 'canvas.js'), 'utf8');

check('A1 #canvas-tr-pill 缺省 visibility:hidden（落位门）',
  /#canvas-tr-pill\s*\{[^}]*visibility:\s*hidden/s.test(splitCss));
check('A2 #canvas-head-close 缺省 visibility:hidden（落位门）',
  /#canvas-head-close\s*\{[^}]*visibility:\s*hidden/s.test(splitCss));
check('A3 placed 类单点开启两钮 visible',
  /body\.canvas-floats-placed #canvas-head-close,\s*\nbody\.canvas-floats-placed #canvas-tr-pill\s*\{\s*visibility:\s*visible;/.test(splitCss));
check('A4 display 档守卫原样（canvas-open → inline-flex）',
  splitCss.includes('body.canvas-open:not(.mobile-layer) #canvas-head-close { display: inline-flex; }')
  && splitCss.includes('body.canvas-open:not(.mobile-layer) #canvas-tr-pill { display: inline-flex; }'));
check('A5 mobile-layer 显隐守卫原样（本批零触碰）',
  /body\.mobile-layer #canvas-tr-pill,\s*\n\s*body\.mobile-layer #canvas-head-close,/.test(splitCss));
check('A6 openCanvas 复位落位门 + 置脏',
  /classList\.add\('canvas-open'\);[\s\S]{0,600}?classList\.remove\('canvas-floats-placed'\);\s*\n\s*deckBoxDirty = true;/.test(canvasJs));
check('A7 syncDeckBox 落类独立于 same 短路（deckBoxDirty = false 之后、same 判定之前）',
  /deckBoxDirty = false;[\s\S]{0,700}?classList\.add\('canvas-floats-placed'\);[\s\S]{0,400}?const same = deckBoxLast/.test(canvasJs));
check('A8 两钮缺席不加类（宁不可见，不可钉缺省位）',
  /getElementById\('canvas-head-close'\)\s*\n?\s*&&\s*document\.getElementById\('canvas-tr-pill'\)/.test(canvasJs));

// ── B. 行为（真实 split.css + DOM 骨架）──────────────────────────────────
const FIXTURE = `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(join(CSS_DIR, 'stand-tokens.css')).href}">
<link rel="stylesheet" href="${pathToFileURL(join(CSS_DIR, 'design-system.css')).href}">
<link rel="stylesheet" href="${pathToFileURL(join(CSS_DIR, 'glass.css')).href}">
<link rel="stylesheet" href="${pathToFileURL(join(CSS_DIR, 'split.css')).href}">
<style>
  body { margin: 0; display: flex; height: 100vh; overflow: hidden; }
  #activity-bar { width: 56px; }
  #sidebar-panel { width: 206px; background: #eceef1; }
  .fm-conv-row { display: flex; align-items: center; gap: 8px; padding: 10px 12px; }
  .fm-avatar-40 { width: 40px; height: 40px; border-radius: 50%; border: 1px solid #dcdfe6;
                  background: #eaecf0; display: flex; align-items: center; justify-content: center; }
  .fm-row-name { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #main-col { flex: 1; }
  #canvas-panel { flex: 0 0 0; }
</style></head><body>
<div id="activity-bar"></div>
<div id="sidebar-panel">
  <div class="fm-conv-row conv-swipe-item"><div class="fm-avatar-40">
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#4b505c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
  </div><span class="fm-row-name">把我ustc的中…</span></div>
  <div class="fm-conv-row conv-swipe-item"><div class="fm-avatar-40">B</div><span class="fm-row-name">对照行</span></div>
</div>
<div id="main-col"></div>
<div id="canvas-panel"></div>
<button id="canvas-head-close" class="g2-fab canvas-button" type="button" title="关闭页签"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
<div id="canvas-tr-pill" class="stand-fab-group is-pill action-pill-group canvas-tr-pill"><button id="deck-fab" class="stand-fab-pill-btn deck-fab g2-fab canvas-button" type="button" title="叠卡切换"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2.5 8.5 4.8L12 12 3.5 7.3 12 2.5Z"/><path d="m3.5 12.2 8.5 4.8 8.5-4.8"/><path d="m3.5 17.1 8.5 4.8 8.5-4.8"/></svg></button></div>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 560, height: 360 }, deviceScaleFactor: 2 });
// 夹具必须落盘后走 file:// 打开：setContent 的 about:blank 源加载 file:// 子资源
// 会被 Chromium 拦（修前实证：split.css 静默不生效，B 组全空转）。
const fixturePath = join(EV, 'fixture-canvas-floats.html');
writeFileSync(fixturePath, FIXTURE);
await page.goto(pathToFileURL(fixturePath).href);
await page.waitForTimeout(150);

// B1. canvas-open 未落位：display 已 inline-flex，可见性仍 hidden，点不到
await page.evaluate(() => document.body.classList.add('canvas-open'));
await page.waitForTimeout(60);
const b1 = await page.evaluate(() => {
  const hc = document.getElementById('canvas-head-close');
  const pill = document.getElementById('canvas-tr-pill');
  const cs = getComputedStyle(hc);
  const hit = document.elementFromPoint(32, 30); // × 缺省位圆心 (12+20, 10+20)
  return {
    hcDisplay: cs.display, hcVis: cs.visibility, pillVis: getComputedStyle(pill).visibility,
    hitIsClose: hit === hc || (hit && hc.contains(hit)),
    placedOn: document.body.classList.contains('canvas-floats-placed'),
  };
});
check('B1a canvas-open 未落位 ⇒ × display 档开启（非 none；flex 容器子级 inline-flex 会被 blockification 读成 flex，故只钉非 none）',
  b1.hcDisplay !== 'none', b1.hcDisplay);
check('B1b canvas-open 未落位 ⇒ ×/胶囊 computed visibility:hidden（修前=visible 钉在视口左上）',
  b1.hcVis === 'hidden' && b1.pillVis === 'hidden', `hc=${b1.hcVis} pill=${b1.pillVis}`);
check('B1c 未落位 ⇒ elementFromPoint 打不到 ×（消息面板行不再被盖）',
  !b1.hitIsClose, `hitIsClose=${b1.hitIsClose}`);
check('B1d 未落位 ⇒ placed 类不在 body 上', !b1.placedOn);
// 修前实拍（对照证据）：强行可见 = 旧缺陷形态（× 钉在视口左上、盖住消息面板行）
await page.evaluate(() => {
  document.getElementById('canvas-head-close').style.visibility = 'visible';
});
await page.waitForTimeout(60);
await page.screenshot({ path: join(EV, 'shots', 'before-fix-x-over-messages-panel.png'), clip: { x: 0, y: 0, width: 280, height: 200 } });
await page.evaluate(() => { document.getElementById('canvas-head-close').style.visibility = ''; });

// B2. 落位后：visible 且可点中（模拟 syncDeckBox 落位：写坐标 + 加类）
await page.evaluate(() => {
  // 模拟 syncDeckBox 的落位腿：先写坐标（面板角），再开落位门
  const hc = document.getElementById('canvas-head-close');
  const pill = document.getElementById('canvas-tr-pill');
  hc.style.top = '10px'; hc.style.left = '420px';           // 假想面板左 +12
  pill.style.top = '10px'; pill.style.right = '12px';       // 面板右 -12
  document.body.classList.add('canvas-floats-placed');
});
await page.waitForTimeout(60);
const b2 = await page.evaluate(() => {
  const hc = document.getElementById('canvas-head-close');
  const hit = document.elementFromPoint(440, 30); // 落位后 × 圆心 (420+20, 10+20)
  return { vis: getComputedStyle(hc).visibility, hitIsClose: hit === hc || (hit && hc.contains(hit)) };
});
check('B2a 落位后 ⇒ visibility:visible', b2.vis === 'visible', b2.vis);
check('B2b 落位后 ⇒ elementFromPoint 命中 ×（面板角可点）', b2.hitIsClose, `hitIsClose=${b2.hitIsClose}`);
await page.screenshot({ path: join(EV, 'shots', 'after-fix-placed-at-panel-corner.png'), clip: { x: 280, y: 0, width: 280, height: 200 } });

// B3. mobile-layer 守卫仍在：display:none !important 压过一切
await page.evaluate(() => { document.body.classList.add('mobile-layer'); });
await page.waitForTimeout(60);
const b3 = await page.evaluate(() => getComputedStyle(document.getElementById('canvas-head-close')).display);
check('B3 mobile-layer ⇒ × display:none（既有守卫零回归）', b3 === 'none', b3);

await browser.close();

writeFileSync(join(EV, 'readings.json'), JSON.stringify({
  spec: 'canvas-floats-placed', when: new Date().toISOString(), results,
}, null, 2));
console.log(`\nevidence → ${EV}`);
const fails = results.filter((r) => !r.ok).length;
console.log(`总计 ${results.length} 项：${results.length - fails} PASS / ${fails} FAIL`);
