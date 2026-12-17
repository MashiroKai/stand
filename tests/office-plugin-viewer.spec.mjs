#!/usr/bin/env node
// office-plugin-viewer.spec.mjs — 插件化 Canvas Office 查看器 E2E (#5202 / SPEC #5134 M1 宿主)
//
// 验证 `examples/office-viewers` 插件包（pptx/docx/xlsx 三个二进制插件查看器）在真实
// Canvas + pluginViewerHost 中：
//   O1 插件包静态契约：manifest 声明 kind=canvas + viewers.json 三项 binary/file.read，
//      入口 HTML 均 ≤2MB，渲染库位于 viewers/vendor/ 且只经 readAsset 取用（无外链），
//      随包许可证文件 LICENSE-mammoth.txt / LICENSE-xlsx.txt 存在且非空。
//   O2 打开 .pptx/.docx/.xlsx（itemType=plugin:office-viewers/<id>）→ iframe 渲染成功：
//      真实内容（幻灯片标题/翻页、Word 正文、Excel 单元格/多表切换）、
//      `pluginViewerState=rendered`、CSP 违规 = 0、零 pageerror、零外部网络请求。
//   O3 面板安全区：iframe 内 `--cv-safe-*` = 宿主 pane 实测；内容首块在安全区内，
//      与顶栏胶囊/角钮/手机 chrome 零交叠。
//   O4 桌面亮 / 手机暗两档截图落盘。
//
// 运行：node tests/office-plugin-viewer.spec.mjs [outDir]

import { mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';
import { installTicketMock } from './nf-ticket-mock.mjs';
import zlib from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = process.argv[2] || join(ROOT, 'reports-evidence', 'office-plugin-viewer');
const SHOTS = join(OUT, 'shots');
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PLUGIN = 'office-viewers';
const PLUGIN_DIR = resolve(ROOT, 'examples/office-viewers');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

/* ───────────── minimal OOXML fixtures (deflate zip; stdlib only) ───────────── */
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lh, 30);
    locals.push(lh, comp);
    const ch = Buffer.alloc(46 + nameBuf.length);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    nameBuf.copy(ch, 46);
    centrals.push(ch);
    offset += lh.length + comp.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

const DOCX_BYTES = buildZip([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
  ['word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>插件文档标题</w:t></w:r></w:p><w:p><w:r><w:t>Office 插件 DOCX 正文由 mammoth 经 readAsset 渲染。</w:t></w:r></w:p></w:body></w:document>'],
]);

const XLSX_BYTES = buildZip([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
  ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="插件表" sheetId="1" r:id="rId1"/><sheet name="第二表" sheetId="2" r:id="rId2"/></sheets></workbook>'],
  ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>'],
  ['xl/worksheets/sheet1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>模块</t></is></c><c r="B1" t="inlineStr"><is><t>数值</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Office 插件表格</t></is></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>'],
  ['xl/worksheets/sheet2.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>第二表内容</t></is></c></row></sheetData></worksheet>'],
]);

const PPTX_BYTES = buildZip([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
  ['ppt/presentation.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>'],
  ['ppt/_rels/presentation.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>'],
  ['ppt/slides/slide1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Office 插件 PPTX 幻灯片</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>插件沙箱内解析 OOXML</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'],
  ['ppt/slides/slide2.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>第二页插件标题</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'],
]);

const FIX_DIR = join(tmpdir(), 'nf-office-plugin-viewer');
mkdirSync(FIX_DIR, { recursive: true });
const PPTX_PATH = join(FIX_DIR, 'sample.pptx');
const DOCX_PATH = join(FIX_DIR, 'sample.docx');
const XLSX_PATH = join(FIX_DIR, 'sample.xlsx');
writeFileSync(PPTX_PATH, PPTX_BYTES);
writeFileSync(DOCX_PATH, DOCX_BYTES);
writeFileSync(XLSX_PATH, XLSX_BYTES);
const BY_EXT = { '.pptx': PPTX_BYTES, '.docx': DOCX_BYTES, '.xlsx': XLSX_BYTES };

const OFFICE_MANIFEST = {
  name: PLUGIN,
  version: '0.1.0',
  description: 'Office plugin viewer example',
  author: 'Stand',
  trusted: true,
  blocked: false,
  contentChanged: false,
  kind: ['canvas'],
  engines: { stand: '>=2026.12.0' },
  skills: [], mcpServers: [], toolsExtension: [], engineTools: [],
  viewers: [
    { id: 'pptx', name: 'pptx', label: { en: 'Presentation (plugin)', zh: '演示文稿（插件）' }, extensions: ['.pptx'], mimeTypes: [], binary: true, priority: 100, entry: 'viewers/pptx.html', permissions: ['file.read'], executable: true, enabled: true, effective: true, unavailableReason: null },
    { id: 'docx', name: 'docx', label: { en: 'Word document (plugin)', zh: 'Word 文档（插件）' }, extensions: ['.docx'], mimeTypes: [], binary: true, priority: 100, entry: 'viewers/docx.html', permissions: ['file.read'], executable: true, enabled: true, effective: true, unavailableReason: null },
    { id: 'xlsx', name: 'xlsx', label: { en: 'Spreadsheet (plugin)', zh: '电子表格（插件）' }, extensions: ['.xlsx'], mimeTypes: [], binary: true, priority: 100, entry: 'viewers/xlsx.html', permissions: ['file.read'], executable: true, enabled: true, effective: true, unavailableReason: null },
  ].map((v) => ({ ...v, plugin: PLUGIN, fullId: `${PLUGIN}/${v.id}`, minEngine: '2026.12.0' })),
  warnings: [],
};

const results = [];
function ok(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : ` — ${detail}`}`);
  return !!cond;
}

/* ── O1 static plugin package contract ── */
const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8'));
const viewersDoc = JSON.parse(readFileSync(join(PLUGIN_DIR, 'org.nebflow/viewers.json'), 'utf8'));
ok('O1 plugin.json 声明 canvas 能力 + viewers 扩展', manifest.name === PLUGIN && Array.isArray(manifest.kind) && manifest.kind.includes('canvas') && manifest.extensions?.['org.nebflow/viewers'] === 'viewers.json');
for (const id of ['pptx', 'docx', 'xlsx']) {
  const v = viewersDoc.viewers.find((x) => x.id === id);
  const entry = v ? join(PLUGIN_DIR, v.entry) : '';
  const size = entry ? statSync(entry).size : 0;
  const html = entry ? readFileSync(entry, 'utf8') : '';
  ok(`O1 ${id} viewer 声明 binary/file.read 且入口 ≤2MB`,
    !!v && v.binary === true && v.permissions?.includes('file.read') && !v.permissions.includes('network') && size > 0 && size <= 2 * 1024 * 1024,
    JSON.stringify({ v, size }));
  ok(`O1 ${id} 入口无外链脚本/网络请求`, !!html && !/<script[^>]+src=/i.test(html) && !/fetch\s*\(/i.test(html) && !/XMLHttpRequest/i.test(html));
}
for (const asset of ['mammoth.min.js', 'xlsx.full.min.js']) {
  ok(`O1 渲染库随包 viewers/vendor/${asset} 存在`, statSync(join(PLUGIN_DIR, 'viewers/vendor', asset)).size > 10000);
}
const licenseChecks = ['LICENSE-mammoth.txt', 'LICENSE-xlsx.txt'].map((name) => {
  const file = join(PLUGIN_DIR, 'viewers/vendor', name);
  const st = statSync(file, { throwIfNoEntry: false });
  const nonEmpty = !!st?.isFile() && readFileSync(file, 'utf8').trim().length > 0;
  return { name, nonEmpty, size: st?.size ?? 0 };
});
ok('O1 随包许可证文件 LICENSE-mammoth.txt / LICENSE-xlsx.txt 存在且非空',
  licenseChecks.every((f) => f.nonEmpty), JSON.stringify(licenseChecks));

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
  probe.style.paddingBottom = 'max(var(--cv-safe-bottom), var(--mobile-scroll-end, 0px))';
  safe.bottom = Math.round(parseFloat(getComputedStyle(probe).paddingBottom) || 0);
  probe.remove();
  const floats = [];
  const selTop = ['#canvas-title', '#canvas-head-close', '#deck-fab', '.canvas-ref-back', '.mf-cv-close', '.mf-cv-stack', '.mf-cv-star', '.mf-strip', '.mf-strip-chip'];
  for (const sel of selTop) for (const el of document.querySelectorAll(sel)) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right <= pr.left || r.left >= pr.right || r.bottom <= pr.top || r.top >= pr.bottom) continue;
    floats.push({ sel, box: box(el) });
  }
  return {
    mobile: document.body.classList.contains('mobile-layer'),
    pane: { x: Math.round(pr.x * 100) / 100, y: Math.round(pr.y * 100) / 100, w: Math.round(pr.width * 100) / 100, h: Math.round(pr.height * 100) / 100,
      right: Math.round(pr.right * 100) / 100, bottom: Math.round(pr.bottom * 100) / 100 },
    safe, floats,
    iframe: box(pane.querySelector('iframe.plugin-viewer-frame')),
  };
})()`;

const inter = (a, b) => {
  if (!a || !b) return 0;
  const w = Math.min(a.right, b.right) - Math.max(a.x, b.x);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
  return (w > 0.5 && h > 0.5) ? Math.round(w * h * 100) / 100 : 0;
};
const shift = (b, dx, dy) => b ? { ...b, x: b.x + dx, y: b.y + dy, right: b.right + dx, bottom: b.bottom + dy } : null;
const hitsOf = (b, floats) => floats.filter((f) => inter(b, f.box) > 0).map((f) => `${f.sel}×${inter(b, f.box)}`);

async function probeFrame(frame) {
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
    for (const k of ['--cv-safe-top', '--cv-safe-right', '--cv-safe-bottom', '--cv-safe-left']) vars[k] = root.getPropertyValue(k).trim();
    return {
      vw: innerWidth, vh: innerHeight,
      vars,
      bodyPad: { t: parseFloat(bcs.paddingTop) || 0, r: parseFloat(bcs.paddingRight) || 0, b: parseFloat(bcs.paddingBottom) || 0, l: parseFloat(bcs.paddingLeft) || 0 },
      top: box(document.querySelector('.op-top')),
      main: box(document.querySelector('.op-main')),
      pager: box(document.querySelector('.ppt-slide-pager')),
      title: document.querySelector('.op-title')?.textContent || '',
      slideTitle: document.querySelector('.ppt-slide-title')?.textContent || '',
      thumbCount: document.querySelectorAll('.ppt-thumb-item').length,
      wordText: document.querySelector('.word-paper')?.innerText || '',
      excelText: document.querySelector('.excel-table')?.innerText || '',
      tabs: [...document.querySelectorAll('.excel-tab')].map((b) => b.textContent),
      error: document.querySelector('[data-nf-error]')?.textContent || '',
    };
  });
}

async function newSession(browser, opts) {
  const s = await createSession(browser, { width: opts.width, height: opts.height, colorScheme: opts.colorScheme, locale: 'zh-CN' });
  const { page } = s;
  s.external = [];
  page.on('request', (r) => {
    const u = r.url();
    if (/^https?:\/\//i.test(u) && !u.startsWith('http://localhost:1/')) s.external.push(u);
  });
  await installTicketMock(page);
  await page.route('**/api/nf-file**', (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has('ticket')) return route.fulfill({ status: 401, contentType: 'text/plain', body: 'Missing ticket' });
    const p = url.searchParams.get('path') || '';
    const ext = extname(p).toLowerCase();
    const body = BY_EXT[ext];
    if (!body) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    return route.fulfill({ status: 200, contentType: 'application/octet-stream', body });
  });
  await page.route('**/api/plugins', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: { ok: true } });
    return route.fulfill({ json: { plugins: [OFFICE_MANIFEST], rejected: [], viewerPrefs: { openWith: {} } } });
  });
  await page.route(/\/api\/plugin-assets\/office-viewers\//, (route) => {
    const u = new URL(route.request().url());
    const rel = decodeURIComponent(u.pathname.split('/api/plugin-assets/' + PLUGIN + '/')[1] || '');
    const file = resolve(PLUGIN_DIR, rel);
    if (!file.startsWith(PLUGIN_DIR) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    }
    return route.fulfill({ status: 200, contentType: MIME[extname(file).toLowerCase()] || 'application/octet-stream', body: readFileSync(file) });
  });
  await page.route('**/api/plugins/**', (route) => route.fulfill({ json: { ok: true } }));
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  if (opts.mobile) await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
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
  await page.waitForFunction(() => {
    const pane = document.querySelector('.canvas-tab-pane.active');
    return !!pane && pane.dataset.pluginViewerState === 'rendered';
  }, null, { timeout: 20000 }).catch(() => {});
  await settle(page, 600);
}

async function frameOf(page) {
  const fh = await page.waitForSelector('.canvas-tab-pane.active iframe.plugin-viewer-frame', { timeout: 8000 });
  const frame = await fh.contentFrame();
  if (!frame) throw new Error('no plugin iframe contentFrame');
  return frame;
}

const { mod: pw } = loadPlaywright();
const { browser, label } = await launchBrowser(pw);
console.log(`office-plugin-viewer: browser=${label} out=${OUT}`);

const COMBOS = [
  { tag: 'desktop-light', width: 1440, height: 900, colorScheme: 'light', mobile: false },
  { tag: 'mobile-dark', width: 390, height: 844, colorScheme: 'dark', mobile: true },
];

for (const combo of COMBOS) {
  console.log(`\n== ${combo.tag} (${combo.width}×${combo.height} ${combo.colorScheme}) ==`);
  const s = await newSession(browser, combo);
  const { page } = s;

  const cases = [
    {
      id: 'file:plugin-pptx', title: 'sample.pptx', itemType: 'plugin:office-viewers/pptx', absPath: PPTX_PATH, size: PPTX_BYTES.length,
      shot: 'pptx',
      verify: async (fr) => {
        const first = await probeFrame(fr);
        await fr.click('[data-ppt-nav="next"]');
        await sleep(200);
        const second = await probeFrame(fr);
        return {
          pass: first.slideTitle.includes('Office 插件 PPTX 幻灯片') && first.thumbCount === 2 && second.slideTitle.includes('第二页插件标题'),
          detail: JSON.stringify({ first: { title: first.slideTitle, thumbs: first.thumbCount }, second: { title: second.slideTitle } }),
          probe: first,
        };
      },
    },
    {
      id: 'file:plugin-docx', title: 'sample.docx', itemType: 'plugin:office-viewers/docx', absPath: DOCX_PATH, size: DOCX_BYTES.length,
      shot: 'docx',
      verify: async (fr) => {
        const p = await probeFrame(fr);
        return {
          pass: p.wordText.includes('插件文档标题') && p.wordText.includes('Office 插件 DOCX 正文'),
          detail: JSON.stringify({ wordText: p.wordText.slice(0, 120), error: p.error }),
          probe: p,
        };
      },
    },
    {
      id: 'file:plugin-xlsx', title: 'sample.xlsx', itemType: 'plugin:office-viewers/xlsx', absPath: XLSX_PATH, size: XLSX_BYTES.length,
      shot: 'xlsx',
      verify: async (fr) => {
        const first = await probeFrame(fr);
        await fr.click('.excel-tab:nth-child(2)');
        await sleep(200);
        const second = await probeFrame(fr);
        return {
          pass: first.excelText.includes('Office 插件表格') && first.excelText.includes('42') && first.tabs.length === 2 && second.excelText.includes('第二表内容'),
          detail: JSON.stringify({ first: first.excelText.slice(0, 100), tabs: first.tabs, second: second.excelText.slice(0, 100) }),
          probe: first,
        };
      },
    },
  ];

  for (const c of cases) {
    await openItem(page, { id: c.id, title: c.title, itemType: c.itemType, absPath: c.absPath, size: c.size });
    const paneState = await page.evaluate(() => {
      const pane = document.querySelector('.canvas-tab-pane.active');
      return { state: pane?.dataset.pluginViewerState, viewer: pane?.dataset.pluginViewer, csp: pane?.dataset.pluginViewerCspViolations || '0' };
    });
    ok(`[${combo.tag}] ${c.shot} 插件查看器 rendered · fullId · CSP 0`,
      paneState.state === 'rendered' && paneState.viewer === `office-viewers/${c.shot}` && paneState.csp === '0',
      JSON.stringify(paneState));

    let fr;
    try { fr = await frameOf(page); } catch (e) { fr = null; }
    let vr = { pass: false, detail: 'no frame', probe: null };
    if (fr) vr = await c.verify(fr);
    ok(`[${combo.tag}] ${c.shot} 真实内容渲染成功`, vr.pass, vr.detail);

    const host = await page.evaluate(HOST_PROBE);
    const probe = vr.probe;
    const frameVarsPx = (k) => parseFloat((probe?.vars || {})[k]) || 0;
    ok(`[${combo.tag}] ${c.shot} 安全区四边一致（iframe = 宿主 pane）`,
      host.safe?.top > 0 && Math.abs(frameVarsPx('--cv-safe-top') - host.safe.top) <= 1
      && Math.abs(frameVarsPx('--cv-safe-right') - host.safe.right) <= 1
      && Math.abs(frameVarsPx('--cv-safe-bottom') - host.safe.bottom) <= 1
      && Math.abs(frameVarsPx('--cv-safe-left') - host.safe.left) <= 1 && !!probe?.bodyPad,
      JSON.stringify({ vars: probe?.vars, safe: host.safe }));

    const topG = shift(probe?.top, host.iframe?.x || 0, host.iframe?.y || 0);
    const hits = hitsOf(topG, host.floats);
    const inside = !!topG && topG.x >= host.pane.x + host.safe.left - 1.5 && topG.y >= host.pane.y + host.safe.top - 1.5;
    ok(`[${combo.tag}] ${c.shot} 首栏在安全区内且与顶栏浮层零交叠`, inside && hits.length === 0, JSON.stringify({ topG, pane: host.pane, safe: host.safe, hits }));

    await page.screenshot({ path: join(SHOTS, `${c.shot}-${combo.tag}.png`), animations: 'disabled' });
  }

  ok(`[${combo.tag}] 零外部网络请求`, s.external.length === 0, s.external.join(' | ').slice(0, 300));
  ok(`[${combo.tag}] 零 pageerror`, s.errors.length === 0, s.errors.join(' | ').slice(0, 300));
  await s.close();
}

await browser.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n== ${results.length - failed.length}/${results.length} 项通过 ==`);
if (failed.length) {
  console.log('失败项：\n' + failed.map((f) => `  ✗ ${f.name} — ${f.detail}`).join('\n'));
  process.exit(1);
}
