#!/usr/bin/env node
// check-office-dark-preview.mjs — Office 预览暗色读数闸 + 四组合截图
// （2026-12-23 作者报障「word 显示在暗色模式下有些不兼容」：暗色里预览区白底、
//   正文/表格文字发浅灰几乎不可见）。
//
// 被验对象：真实生产 CSS 字节（web 根下 index.html 声明的全部 css/*.css 按序
// 装载，--split-css 可单文件替换）+ 真实类名结构夹具（docx.js/xlsx.js/pptx.js
// 面板模板逐类复刻）。零端口、零进程、不碰 6138。
//
// 机制口径：本仓实际暗色 = 系统档（全仓无代码往 <html> 写 data-theme），显式档
// 是防御性约定 —— 四个机制组合逐个取计算样式读数：
//   C1 系统亮（无属性）      → 亮档纸面 #ffffff + 亮档正文 #1b1e26
//   C2 系统暗（无属性）      → 暗档纸面 #1b1e26 + 暗档正文 #e8eaed（修复面）
//   C3 属性 light + 系统暗   → 亮档（媒体暗档臂不得泄漏）
//   C4 属性 dark + 系统亮    → 暗档（显式暗档臂仍生效）
//
// --mode after（默认）：断言修复后读数（C2 纸面必须翻暗）。
// --mode before：断言「修复前缺陷在场」（C2 白纸 #ffffff 配浅字 #e8eaed），
//   供前后对照出证 —— 证明本装置确实复现报障，而非只验 happy path。
// 任一断言不满足 ⇒ exit 1。
//
// 截图（--out 目录下）：<tag>-<desktop|mobile>-<light|dark>.png 四组合 +
// readings-<tag>.json 全量读数。
//
// 用法：
//   node scripts/check-office-dark-preview.mjs --out <dir> [--mode after|before]
//        [--web-root <dir>] [--split-css <file>] [--tag <label>]

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser, settle } from './lib/visual-harness.mjs';

const argv = process.argv.slice(2);
const valOf = (f, d = null) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const OUT = valOf('--out');
const MODE = valOf('--mode', 'after');
const TAG = valOf('--tag', MODE);
const WEB_ROOT = resolve(valOf('--web-root', fileURLToPath(new URL('../src/main/resources/web', import.meta.url))));
const SPLIT_CSS = valOf('--split-css');

if (!OUT) { console.error('--out <dir> required'); process.exit(2); }
if (!['after', 'before'].includes(MODE)) { console.error('--mode must be after|before'); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const norm = (s) => String(s ?? '').replace(/\s+/g, '');

// ── 夹具：真实类名结构（docx.js:120 word 模板 / pptx.js:338 slide 模板 /
//    xlsx.js:73-102 excel 模板），三面纵向堆叠，高度给死保证全部入镜 ──
const FIXTURE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head>
<body style="margin:0">
<div class="office-shell" id="shell" style="height:1020px;width:100%">
  <div class="office-main">
    <div class="word-workspace" style="flex:0 0 auto;height:360px">
      <article class="word-paper" style="flex:0 0 auto">
        <h1>附件1-报名表</h1>
        <p>这是一段正文文字，用于在暗色模式下核对正文对比度。</p>
        <table><thead><tr><th>姓名</th><th>部门</th></tr></thead>
        <tbody><tr><td>张三</td><td>工程部</td></tr><tr><td>李四</td><td>产品部</td></tr></tbody></table>
        <p>带 <mark>高亮标记</mark> 的段落。</p>
      </article>
    </div>
    <div class="ppt-workspace" style="flex:0 0 auto;height:330px">
      <div class="ppt-stage-col" style="width:100%">
        <div class="ppt-slide-frame is-outline">
          <div class="ppt-slide-outline">
            <h2 class="ppt-slide-title">季度演示</h2>
            <div class="ppt-slide-body"><ul class="ppt-bullets"><li>要点一：暗色纸面读数</li><li>要点二：正文对比度</li></ul></div>
          </div>
          <div class="ppt-slide-footer"><span class="ppt-slide-docname">deck.pptx</span><div class="ppt-slide-pager"><span class="ppt-slide-page">1 / 2</span></div></div>
        </div>
      </div>
    </div>
    <div class="excel-workspace" style="flex:0 0 auto;height:300px">
      <div class="excel-grid-scroll"><table class="excel-table">
        <thead><tr><th class="excel-row-num">#</th><th>项目</th><th>数量</th></tr></thead>
        <tbody>
          <tr><td class="excel-row-num">1</td><td>报名人数</td><td class="is-num">42</td></tr>
          <tr><td class="excel-row-num">2</td><td class="is-selected">选中单元格</td><td class="is-num">7</td></tr>
        </tbody></table></div>
    </div>
  </div>
</div>
</body></html>`;

// 读数点：{ name, selector, prop }。逐组合取计算样式。
const PROBES = [
  { name: 'word.paper.bg', selector: '.word-paper', prop: 'backgroundColor' },
  { name: 'word.paper.color', selector: '.word-paper', prop: 'color' },
  { name: 'word.th.border', selector: '.word-paper th', prop: 'borderBottomColor' },
  { name: 'word.mark.bg', selector: '.word-paper mark', prop: 'backgroundColor' },
  { name: 'ppt.frame.bg', selector: '.ppt-slide-frame', prop: 'backgroundColor' },
  { name: 'ppt.title.color', selector: '.ppt-slide-title', prop: 'color' },
  { name: 'excel.grid.bg', selector: '.excel-grid-scroll', prop: 'backgroundColor' },
  { name: 'excel.thead.bg', selector: '.excel-table thead th', prop: 'backgroundColor' },
  { name: 'excel.td.border', selector: '.excel-table td', prop: 'borderBottomColor' },
  { name: 'excel.sel.bg', selector: '.excel-table td.is-selected', prop: 'backgroundColor' },
];

// 期望值（计算样式 rgb 串，空格无关）。
// after：C2 纸面翻暗 = 修复面；before：C2 白纸浅字 = 报障缺陷在场。
const LIGHT = {
  'word.paper.bg': 'rgb(255,255,255)', 'word.paper.color': 'rgb(27,30,38)',
  'word.th.border': 'rgb(221,221,221)',
  'word.mark.bg': 'rgba(250,204,21,0.38)',
  'ppt.frame.bg': 'rgb(255,255,255)', 'ppt.title.color': 'rgb(27,30,38)',
  'excel.grid.bg': 'rgb(255,255,255)', 'excel.thead.bg': 'rgb(247,248,250)',
  'excel.td.border': 'rgb(230,232,236)',
  'excel.sel.bg': 'rgba(91,127,191,0.08)',
};
const DARK_PAPER = 'rgb(27,30,38)';   // --office-paper-bg 暗 #1b1e26
const DARK_TEXT = 'rgb(232,234,237)'; // --color-text 暗 #e8eaed（base.css 系统档镜像）
const DARK = {
  'word.paper.bg': DARK_PAPER, 'word.paper.color': DARK_TEXT,
  'word.th.border': 'rgb(42,45,53)',
  'word.mark.bg': 'rgba(234,179,8,0.32)',
  'ppt.frame.bg': DARK_PAPER, 'ppt.title.color': DARK_TEXT,
  'excel.grid.bg': DARK_PAPER, 'excel.thead.bg': 'rgb(32,36,46)',
  'excel.td.border': 'rgb(42,46,57)',
  'excel.sel.bg': 'rgba(91,127,191,0.16)',
};
// before 模式的 C2 期望 = 修复前真实机制读数：office 令牌组整组停在亮档
//（.office-shell 无系统暗臂），而 --color-text / --color-border 走 base.css 的
// :root 系统暗镜像变浅字 —— 恰即报障的「白纸配浅字」（对比度 ~1.07:1）。
const BUG_DARK = {
  ...LIGHT,
  'word.paper.color': DARK_TEXT,
  'word.th.border': 'rgb(42,45,53)',
  'ppt.title.color': DARK_TEXT,
};

const COMBOS = [
  { id: 'C1', label: '系统亮·无属性', colorScheme: 'light', attr: null, expect: LIGHT },
  { id: 'C2', label: '系统暗·无属性', colorScheme: 'dark', attr: null, expect: MODE === 'after' ? DARK : BUG_DARK },
  { id: 'C3', label: '属性light+系统暗', colorScheme: 'dark', attr: 'light', expect: LIGHT },
  { id: 'C4', label: '属性dark+系统亮', colorScheme: 'light', attr: 'dark', expect: DARK },
];

// index.html 声明的 app css 清单（vendor 除外——highlight 双档带 media 属性，
// 与 office 面无关；text_layer_builder.css 属 PDF 文本层，同无关）。
function appCssList() {
  const html = readFileSync(join(WEB_ROOT, 'index.html'), 'utf8');
  const out = [];
  for (const m of html.matchAll(/<link rel="stylesheet" href="(css\/[^"]+\.css)"/g)) out.push(m[1]);
  if (!out.length) throw new Error(`index.html 中未解析到 css 清单：${WEB_ROOT}`);
  return out;
}

async function readProbes(page) {
  return page.evaluate((probes) => {
    const o = {};
    for (const p of probes) {
      const el = document.querySelector(p.selector);
      o[p.name] = el ? getComputedStyle(el)[p.prop] : null;
    }
    return o;
  }, PROBES);
}

function lum(rgb) {
  const m = rgb.match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (!m) return null;
  const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(+m[1]) + 0.7152 * f(+m[2]) + 0.0722 * f(+m[3]);
}
function contrast(a, b) {
  const l1 = lum(a); const l2 = lum(b);
  if (l1 == null || l2 == null) return null;
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

const errors = [];
const report = { mode: MODE, tag: TAG, webRoot: WEB_ROOT, combos: {} };

const pwRes = loadPlaywright();
const { browser } = await launchBrowser(pwRes.mod.playwright || pwRes.mod);
try {
  // CSS 装载顺序 = index.html 顺序（级联忠实）；--split-css 单文件替换 split.css。
  const cssFiles = appCssList().map((rel) => (SPLIT_CSS && rel === 'css/split.css' ? SPLIT_CSS : join(WEB_ROOT, rel)));
  for (const f of cssFiles) if (!existsSync(f)) throw new Error(`css 缺席：${f}`);

  for (const device of [
    { name: 'desktop', width: 1280, height: 800, isMobile: false, hasTouch: false },
    { name: 'mobile', width: 390, height: 844, isMobile: true, hasTouch: true },
  ]) {
    const page = await browser.newPage({
      viewport: { width: device.width, height: device.height },
      isMobile: device.isMobile, hasTouch: device.hasTouch,
      deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'zh-CN',
    });
    await page.setContent(FIXTURE, { waitUntil: 'load' });
    for (const f of cssFiles) await page.addStyleTag({ path: f });
    await settle(page, 100);

    for (const combo of COMBOS) {
      await page.evaluate((attr) => {
        if (attr) document.documentElement.setAttribute('data-theme', attr);
        else document.documentElement.removeAttribute('data-theme');
      }, combo.attr);
      await page.emulateMedia({ colorScheme: combo.colorScheme });
      await settle(page, 60);

      const reads = await readProbes(page);
      const perProbe = {};
      for (const p of PROBES) {
        const e = combo.expect[p.name];
        const a = norm(reads[p.name]);
        const ok = a === norm(e);
        perProbe[p.name] = { expected: e, actual: reads[p.name], ok };
        if (!ok) errors.push(`${device.name}/${combo.id}(${combo.label}) ${p.name}：期望 ${e} · 实际 ${reads[p.name]}`);
      }
      const wc = contrast(reads['word.paper.bg'], reads['word.paper.color']);
      report.combos[`${device.name}.${combo.id}`] = { label: combo.label, reads: perProbe, wordContrast: wc == null ? null : +wc.toFixed(2) };

      // 四组合截图 = 设备（desktop/mobile）× 机制档（C1 亮 / C2 暗）。
      if (combo.id === 'C1' || combo.id === 'C2') {
        const scheme = combo.id === 'C1' ? 'light' : 'dark';
        await page.screenshot({ path: join(OUT, `${TAG}-${device.name}-${scheme}.png`), fullPage: true, animations: 'disabled' });
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
}

writeFileSync(join(OUT, `readings-${TAG}.json`), JSON.stringify(report, null, 2));

if (errors.length) {
  console.error(`office-dark-preview FAIL（${MODE}，${errors.length} 条不一致）：`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
for (const [k, v] of Object.entries(report.combos)) {
  console.log(`${k.padEnd(16)} ${v.label.padEnd(14)} word纸面=${v.reads['word.paper.bg'].actual} 正文=${v.reads['word.paper.color'].actual} 对比度=${v.wordContrast}:1`);
}
console.log(`office-dark-preview PASS（${MODE}）：4 组合 × ${PROBES.length} 读点逐值一致；截图 + readings-${TAG}.json → ${OUT}`);
