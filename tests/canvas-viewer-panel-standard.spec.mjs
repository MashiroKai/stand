#!/usr/bin/env node
// canvas-viewer-panel-standard.spec.mjs — Canvas 查看器面板设计标准（#5208）
//
// 作者指令（2026-12-17 18:16）：「首先canvas的查看器都需要按我们canvas的面板设计标准来。
// 比如交互这些。顶部和底部显示等要求。现在就是顶部会被按钮遮挡」。
//
// 判据（真几何读数，全部在浏览器里量）：
//   V1 插件查看器：宿主把 --cv-safe-{top,right,bottom,left} 注入 srcdoc iframe；
//      VCD 示例插件首栏/画布围盒落在安全区内容盒内，与顶栏胶囊 / 关签钮 / 堆叠钮 /
//      手机 chrome 零交叠；底部与浮钮带零交叠。
//   V2 十六进制回落：.canvas-hex-wrap 挂 .cv-safe-pad（四边 = --cv-safe-*），
//      顶栏/十六进制行/下载入口零遮挡。
//   V3 内置查看器（markdown）：首块落在 --cv-safe-top 之下，与顶部浮层零交叠。
//   V4 安全区令牌四边 > 0 且 iframe 内 `--cv-safe-*` 与宿主 pane 实测一致。
//   V5 四档（桌面明/暗 1440×900 + 手机明/暗 390×844）截图落盘。
//
// 运行：node tests/canvas-viewer-panel-standard.spec.mjs [outDir]
//   NEBFLOW_WEB_ROOT=<before-web> VCD_HTML_FILE=<before-vcd.html> 可拍改前对照。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { loadPlaywright, launchBrowser, createSession, settle, webRoot } from '../scripts/lib/visual-harness.mjs';
import { installTicketMock } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = process.argv[2] || join(ROOT, 'reports-evidence', 'canvas-viewer-panel-standard');
const SHOTS = join(OUT, 'shots');
mkdirSync(SHOTS, { recursive: true });
const VCD_HTML = readFileSync(process.env.VCD_HTML_FILE || resolve(ROOT, 'examples/vcd-viewer/viewers/vcd.html'), 'utf8');
const SAMPLE_VCD = readFileSync(resolve(ROOT, 'examples/vcd-viewer/sample.vcd'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r2 = (n) => Math.round(n * 100) / 100;

const GDS_BYTES = Buffer.from([0x00, 0x06, 0x00, 0x02, 0x47, 0x44, 0x53, 0x49, 0x49, 0x0a, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46]);
const GDS_PATH = join(tmpdir(), 'nf-5208-sample.gds');
writeFileSync(GDS_PATH, GDS_BYTES);
const MD_DOC = [
  '# 安全区验收文档',
  '',
  '首行正文应落在 Canvas 顶栏胶囊之下。',
  '',
  ...Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 段：正文用于撑高滚动面，滚到底看末行。`),
  '',
  '末行标记：SAFE-END',
].join('\n');

const VCD_MANIFEST = {
  name: 'vcd-viewer', version: '0.1.0', trusted: true, blocked: false, contentChanged: false,
  kind: ['canvas'], engines: { stand: '>=2026.12.0' },
  skills: [], mcpServers: [], toolsExtension: [], engineTools: [],
  viewers: [{
    plugin: 'vcd-viewer', id: 'vcd', fullId: 'vcd-viewer/vcd', name: 'vcd',
    label: { en: 'VCD Waveform', zh: 'VCD 波形' },
    extensions: ['.vcd'], mimeTypes: ['text/x-vcd'], binary: false, priority: 100,
    entry: 'viewers/vcd.html', permissions: ['file.read', 'export'],
    minEngine: '2026.12.0', executable: true, enabled: true, effective: true, unavailableReason: null,
  }],
  warnings: [],
};

const results = [];
function ok(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : ` — ${detail}`}`);
  return !!cond;
}

const BOX = `(el) => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  return { x: Math.round(r.x * 100) / 100, y: Math.round(r.y * 100) / 100, w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100,
    right: Math.round(r.right * 100) / 100, bottom: Math.round(r.bottom * 100) / 100 };
}`;

const HOST_PROBE = `(() => {
  const box = ${BOX};
  const vis = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  };
  const pane = document.querySelector('.canvas-tab-pane.active');
  if (!pane) return { error: 'no active pane' };
  const pr = pane.getBoundingClientRect();
  const probe = document.createElement('div');
  probe.className = 'canvas-viewer-safe-top cv-safe-pad';
  probe.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;overflow:hidden;margin:0;border:0;';
  pane.appendChild(probe);
  const pcs = getComputedStyle(probe);
  const safe = {
    top: Math.round(parseFloat(pcs.paddingTop) || 0),
    right: Math.round(parseFloat(pcs.paddingRight) || 0),
    bottom: Math.round(parseFloat(pcs.paddingBottom) || 0),
    left: Math.round(parseFloat(pcs.paddingLeft) || 0),
  };
  // Plugin iframe bottom also reserves mobile dock band (same max() as
  // mobileLayer scroll surfaces); keep the raw .cv-safe-pad bottom for hex.
  const safeBaseBottom = safe.bottom;
  const p2 = document.createElement('div');
  p2.className = 'canvas-viewer-safe-top cv-safe-pad';
  p2.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;overflow:hidden;margin:0;border:0;';
  p2.style.paddingBottom = 'max(var(--cv-safe-bottom), var(--mobile-scroll-end, 0px))';
  pane.appendChild(p2);
  safe.bottom = Math.round(parseFloat(getComputedStyle(p2).paddingBottom) || 0);
  p2.remove();
  probe.remove();
  const floats = [];
  const selTop = ['#canvas-title', '#canvas-head-close', '#deck-fab', '.canvas-ref-back', '.mf-cv-close', '.mf-cv-stack', '.mf-cv-star', '.mf-strip', '.mf-strip-chip'];
  for (const sel of selTop) for (const el of document.querySelectorAll(sel)) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right <= pr.left || r.left >= pr.right || r.bottom <= pr.top || r.top >= pr.bottom) continue;
    floats.push({ sel, box: box(el) });
  }
  const floatsBottom = [];
  const selBottom = ['.canvas-source-toggle', '.canvas-ref-select', '.canvas-find-toggle', '.canvas-zoom-bar', '.ask-fab', '.note-fab', '.stand-fab-group--br', '.mf-dots'];
  for (const sel of selBottom) for (const el of document.querySelectorAll(sel)) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right <= pr.left || r.left >= pr.right || r.bottom <= pr.top || r.top >= pr.bottom) continue;
    floatsBottom.push({ sel, box: box(el) });
  }
  const paneBox = { x: Math.round(pr.x * 100) / 100, y: Math.round(pr.y * 100) / 100, w: Math.round(pr.width * 100) / 100, h: Math.round(pr.height * 100) / 100,
    right: Math.round(pr.right * 100) / 100, bottom: Math.round(pr.bottom * 100) / 100 };
  return {
    mobile: document.body.classList.contains('mobile-layer'),
    pane: paneBox,
    safe,
    safeBaseBottom,
    floats,
    floatsBottom,
    paneClass: pane.className,
    paneType: pane.dataset.type || '',
    iframe: box(pane.querySelector('iframe.plugin-viewer-frame')),
    hexWrap: box(pane.querySelector('.canvas-hex-wrap')),
    hexBar: box(pane.querySelector('.canvas-hex-bar')),
    hexDump: box(pane.querySelector('.canvas-hex-dump')),
    mdScroll: box(pane.querySelector('.canvas-md-scroll')),
    mdViewer: box(pane.querySelector('.canvas-md-viewer')),
    mdH1: box(pane.querySelector('.canvas-md-viewer h1, .canvas-md-viewer p')),
    mdPad: (() => { const el = pane.querySelector('.canvas-md-scroll'); if (!el) return null; const s = getComputedStyle(el); return { t: parseFloat(s.paddingTop) || 0, r: parseFloat(s.paddingRight) || 0, b: parseFloat(s.paddingBottom) || 0, l: parseFloat(s.paddingLeft) || 0 }; })(),
    hexPad: (() => { const el = pane.querySelector('.canvas-hex-wrap'); if (!el) return null; const s = getComputedStyle(el); return { t: parseFloat(s.paddingTop) || 0, r: parseFloat(s.paddingRight) || 0, b: parseFloat(s.paddingBottom) || 0, l: parseFloat(s.paddingLeft) || 0 }; })(),
  };
})()`;

const inter = (a, b) => {
  if (!a || !b) return 0;
  const w = Math.min(a.right, b.right) - Math.max(a.x, b.x);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
  return (w > 0.5 && h > 0.5) ? r2(w * h) : 0;
};

async function newCombo(browser, tag, opts) {
  const s = await createSession(browser, { width: opts.width, height: opts.height, colorScheme: opts.colorScheme, locale: 'zh-CN' });
  const { page } = s;
  await installTicketMock(page);
  await page.route('**/api/nf-file**', (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has('ticket')) return route.fulfill({ status: 401, body: 'Missing ticket' });
    return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: GDS_BYTES });
  });
  await page.route('**/api/plugins', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: { ok: true } });
    return route.fulfill({ json: { plugins: [VCD_MANIFEST], rejected: [], viewerPrefs: { openWith: {} } } });
  });
  await page.route('**/api/plugins/**', (route) => route.fulfill({ json: { ok: true } }));
  await page.route('**/api/plugin-assets/**', (route) => route.fulfill({
    status: 200, contentType: 'text/html; charset=utf-8', body: VCD_HTML,
  }));
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  if (opts.mobile) {
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
  }
  await page.evaluate((theme) => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('nf_theme', theme); } catch { /* ignore */ }
  }, opts.colorScheme);
  await sleep(250);
  return s;
}

async function openItem(page, item) {
  await page.evaluate((it) => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', { detail: { ...it, pinned: true } }));
  }, item);
  await page.waitForSelector(`.canvas-tab-pane[data-tab-id="${item.id}"]`, { timeout: 20000, state: 'attached' });
  await settle(page, 900);
}

async function probeVcdFrame(page) {
  const frame = page.frames().find((f) => f !== page.mainFrame() && f.url() === 'about:srcdoc');
  if (!frame) return { error: 'no srcdoc frame' };
  return frame.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x * 100) / 100, y: Math.round(r.y * 100) / 100, w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100,
        right: Math.round(r.right * 100) / 100, bottom: Math.round(r.bottom * 100) / 100 };
    };
    const root = getComputedStyle(document.documentElement);
    const bcs = getComputedStyle(document.body);
    const vars = {};
    for (const k of ['--cv-safe-top', '--cv-safe-right', '--cv-safe-bottom', '--cv-safe-left']) {
      vars[k] = root.getPropertyValue(k).trim();
    }
    return {
      vw: innerWidth, vh: innerHeight,
      vars,
      bodyPad: { t: parseFloat(bcs.paddingTop) || 0, r: parseFloat(bcs.paddingRight) || 0, b: parseFloat(bcs.paddingBottom) || 0, l: parseFloat(bcs.paddingLeft) || 0 },
      bar: box(document.getElementById('bar')),
      wrap: box(document.getElementById('wrap')),
      canvas: box(document.getElementById('wave')),
      title: document.getElementById('title')?.textContent || '',
      meta: document.getElementById('meta')?.textContent || '',
    };
  });
}

const shift = (b, dx, dy) => b ? { ...b, x: r2(b.x + dx), y: r2(b.y + dy), right: r2(b.right + dx), bottom: r2(b.bottom + dy) } : null;
const insideSafe = (b, pane, safe, tol = 1.5) => !!b && b.x >= pane.x + safe.left - tol && b.y >= pane.y + safe.top - tol
  && b.right <= pane.right - safe.right + tol && b.bottom <= pane.bottom - safe.bottom + tol;
const hitsOf = (b, floats) => floats.filter((f) => inter(b, f.box) > 0).map((f) => `${f.sel}×${inter(b, f.box)}`);

const { mod: pw } = loadPlaywright();
const { browser, label } = await launchBrowser(pw);
console.log(`canvas-viewer-panel-standard: web=${webRoot()} browser=${label} out=${OUT}`);

const COMBOS = [
  { tag: 'desktop-light', width: 1440, height: 900, colorScheme: 'light', mobile: false },
  { tag: 'desktop-dark', width: 1440, height: 900, colorScheme: 'dark', mobile: false },
  { tag: 'mobile-light', width: 390, height: 844, colorScheme: 'light', mobile: true },
  { tag: 'mobile-dark', width: 390, height: 844, colorScheme: 'dark', mobile: true },
];

for (const combo of COMBOS) {
  console.log(`\n== ${combo.tag} (${combo.width}×${combo.height} ${combo.colorScheme}) ==`);
  const s = await newCombo(browser, combo.tag, combo);
  const { page } = s;

  // ── VCD plugin viewer ──
  await openItem(page, {
    id: 'file:safe-vcd', title: 'sample.vcd', itemType: 'plugin:vcd-viewer/vcd',
    content: SAMPLE_VCD, absPath: 'C:/tmp/5208/sample.vcd', size: SAMPLE_VCD.length,
  });
  await page.waitForFunction(() => {
    const pane = document.querySelector('.canvas-tab-pane.active');
    return pane && pane.dataset.pluginViewerState === 'rendered';
  }, null, { timeout: 15000 }).catch(() => {});
  await settle(page, 600);
  const host = await page.evaluate(HOST_PROBE);
  const vf = await probeVcdFrame(page);
  writeFileSync(join(OUT, `probe-${combo.tag}-vcd.json`), JSON.stringify({ host, frame: vf }, null, 2));
  const fr = host.iframe;
  const barG = shift(vf.bar, fr?.x || 0, fr?.y || 0);
  const wrapG = shift(vf.wrap, fr?.x || 0, fr?.y || 0);
  const canvasG = shift(vf.canvas, fr?.x || 0, fr?.y || 0);
  const vcdState = await page.evaluate(() => {
    const pane = document.querySelector('.canvas-tab-pane.active');
    return { state: pane?.dataset.pluginViewerState, viewer: pane?.dataset.pluginViewer, csp: pane?.dataset.pluginViewerCspViolations || '0' };
  });
  ok(`[${combo.tag}] VCD plugin rendered · CSP 0`, vcdState.state === 'rendered' && vcdState.viewer === 'vcd-viewer/vcd' && vcdState.csp === '0', JSON.stringify(vcdState));
  ok(`[${combo.tag}] V1 安全区四边就位（top/right/bottom/left > 0）`,
    host.safe?.top > 0 && host.safe?.right > 0 && host.safe?.bottom > 0 && host.safe?.left > 0, JSON.stringify(host.safe));
  const frameVarsPx = (k) => parseFloat((vf.vars || {})[k]) || 0;
  ok(`[${combo.tag}] V4 iframe 内 --cv-safe-* 与宿主 pane 实测一致`,
    Math.abs(frameVarsPx('--cv-safe-top') - host.safe.top) <= 1
    && Math.abs(frameVarsPx('--cv-safe-right') - host.safe.right) <= 1
    && Math.abs(frameVarsPx('--cv-safe-bottom') - host.safe.bottom) <= 1
    && Math.abs(frameVarsPx('--cv-safe-left') - host.safe.left) <= 1,
    JSON.stringify({ vars: vf.vars, safe: host.safe }));
  ok(`[${combo.tag}] V1 VCD 首栏/内容在安全区内容盒内`,
    insideSafe(barG, host.pane, host.safe) && insideSafe(canvasG, host.pane, host.safe) && wrapG.bottom <= host.pane.bottom - host.safe.bottom + 1.5,
    JSON.stringify({ barG, wrapG, canvasG, pane: host.pane, safe: host.safe }));
  const vcdHitsTop = hitsOf(barG, host.floats);
  const vcdHitsBottom = hitsOf(wrapG, host.floatsBottom);
  ok(`[${combo.tag}] V1 VCD 与顶栏胶囊/角钮/手机 chrome 零交叠`,
    vcdHitsTop.length === 0, JSON.stringify({ hits: vcdHitsTop, barG, floats: host.floats }));
  ok(`[${combo.tag}] V1 VCD 内容区与底部浮钮带零交叠`,
    vcdHitsBottom.length === 0, JSON.stringify({ hits: vcdHitsBottom, wrapG, floatsBottom: host.floatsBottom }));
  ok(`[${combo.tag}] VCD 波形数据仍解析（3 signals）`, /3 signals/.test(vf.meta || ''), vf.meta);
  await page.screenshot({ path: join(SHOTS, `vcd-${combo.tag}.png`), animations: 'disabled' });

  // ── Hex preview ──
  await openItem(page, {
    id: 'file:safe-gds', title: 'sample.gds', itemType: 'hex',
    absPath: GDS_PATH, size: GDS_BYTES.length,
  });
  await page.waitForFunction(() => {
    const pane = document.querySelector('.canvas-tab-pane.active');
    const dump = pane?.querySelector('.canvas-hex-dump');
    return !!(dump && (dump.textContent || '').length > 0);
  }, null, { timeout: 12000 }).catch(() => {});
  await settle(page, 500);
  const h = await page.evaluate(HOST_PROBE);
  writeFileSync(join(OUT, `probe-${combo.tag}-hex.json`), JSON.stringify(h, null, 2));
  const hexHitsTop = [...hitsOf(h.hexBar, h.floats), ...hitsOf(h.hexDump, h.floats)];
  const hexHitsBottom = [...hitsOf(h.hexBar, h.floatsBottom), ...hitsOf(h.hexDump, h.floatsBottom)];
  ok(`[${combo.tag}] V2 hex 内容在安全区内容盒内`,
    insideSafe(h.hexBar, h.pane, h.safe) && insideSafe(h.hexDump, h.pane, h.safe),
    JSON.stringify({ hexBar: h.hexBar, hexDump: h.hexDump, pane: h.pane, safe: h.safe }));
  ok(`[${combo.tag}] V2 hex 外壳 .cv-safe-pad 四边 = --cv-safe-*`,
    !!h.hexPad && Math.abs(h.hexPad.t - h.safe.top) <= 1 && Math.abs(h.hexPad.r - h.safe.right) <= 1
    && Math.abs(h.hexPad.b - h.safeBaseBottom) <= 1 && Math.abs(h.hexPad.l - h.safe.left) <= 1,
    JSON.stringify({ hexPad: h.hexPad, safeBaseBottom: h.safeBaseBottom, safe: h.safe }));
  ok(`[${combo.tag}] V2 hex 与顶栏浮层零交叠`, hexHitsTop.length === 0, JSON.stringify({ hits: hexHitsTop, floats: h.floats }));
  ok(`[${combo.tag}] V2 hex 与底部浮钮带零交叠`, hexHitsBottom.length === 0, JSON.stringify({ hits: hexHitsBottom, floatsBottom: h.floatsBottom }));
  await page.screenshot({ path: join(SHOTS, `hex-${combo.tag}.png`), animations: 'disabled' });

  // ── Built-in markdown viewer ──
  await openItem(page, {
    id: 'file:safe-md', title: 'safe-area.md', itemType: 'markdown',
    content: MD_DOC, absPath: 'C:/tmp/5208/safe-area.md', size: MD_DOC.length,
  });
  await page.waitForFunction(() => document.querySelector('.canvas-tab-pane.active .canvas-md-scroll'), null, { timeout: 12000 }).catch(() => {});
  await settle(page, 700);
  const m = await page.evaluate(HOST_PROBE);
  writeFileSync(join(OUT, `probe-${combo.tag}-markdown.json`), JSON.stringify(m, null, 2));
  const mdH1G = m.mdH1;
  const mdHitsTop = [...hitsOf(m.mdH1, m.floats), ...hitsOf(m.mdViewer, m.floats)];
  ok(`[${combo.tag}] V3 markdown 首块在安全区之下（顶垫 = --cv-safe-top）`,
    !!m.mdPad && m.mdPad.t >= m.safe.top - 1 && !!mdH1G && mdH1G.y >= m.pane.y + m.safe.top - 1.5,
    JSON.stringify({ mdPad: m.mdPad, mdH1: mdH1G, pane: m.pane, safe: m.safe }));
  ok(`[${combo.tag}] V3 markdown 首块与顶栏浮层零交叠`, mdHitsTop.length === 0, JSON.stringify({ hits: mdHitsTop, floats: m.floats }));
  await page.screenshot({ path: join(SHOTS, `markdown-${combo.tag}.png`), animations: 'disabled' });

  const pageErrs = [...s.errors];
  ok(`[${combo.tag}] 零 pageerror`, pageErrs.length === 0, pageErrs.join(' | ').slice(0, 300));
  await s.close();
}

await browser.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n== ${results.length - failed.length}/${results.length} 项通过 ==`);
if (failed.length) {
  console.log('失败项：\n' + failed.map((f) => `  ✗ ${f.name} — ${f.detail}`).join('\n'));
  process.exit(1);
}
