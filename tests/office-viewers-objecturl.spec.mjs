// office-viewers-objecturl.spec.mjs — Canvas Office 三 viewer 的 objectUrl 腿回归 + 真实 CSP 端到端 (#5202)
//
// 背景（作者 2026-12-17 17:39 报障，控制台 Canvas 打开 canvas-test.pptx 红条）：
//   `Failed to render: Cannot read properties of null (reading 'arrayBuffer')`
// 根因：`nfFileCache.js::nfViewerSource` 的 `objectUrl` 腿恒回 `{ blob: null }`（附件预览 /
// 乐观打开 / remotePointer 是唯一来源），而 viewers/{pptx,docx,xlsx}.js 直接
// `blob.arrayBuffer()`。本测试锁定该腿三格式全部可渲染，并同时覆盖票据/absPath 腿。
//
// 覆盖：
//   1. objectUrl 腿（真实入口 `attachmentPreview.previewBlob`）分别打开 pptx / docx / xlsx：
//      渲染出真实内容、零 `Failed to render` / `data-nf-error`；修复前此三腿必红（arrayBuffer）。
//   2. 真实文件 `D:/stand-data/projects/qoder-proxy/canvas-test.pptx`（只读；缺席时 SKIP）
//      经 objectUrl 腿打开渲染出幻灯片、零错误。
//   3. absPath 腿（POST /api/nf-ticket + GET /api/nf-file）三格式仍可渲染（防修 objectUrl 伤票据腿）。
//   4. 真实页面 CSP（与 StaticRoutes.scala:503 同口径：script-src 无 unsafe-eval，
//      connect-src 'self' blob:）下全程零 pageerror / console.error。
//   5. 旧格式降级：.ppt 非 zip 打开出现「旧版 .ppt 二进制格式暂不支持内嵌预览」人话提示（不报错）。
//
// 运行：node tests/office-viewers-objecturl.spec.mjs
// 可选 env：PORT=8196、SHOTS_DIR=<dir>、OFFICE_WEB_DIR=<web root>（默认 ../src/main/resources/web）

import { chromium } from 'playwright';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import zlib from 'node:zlib';
import { createServer } from 'node:http';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(process.env.OFFICE_WEB_DIR || join(HERE, '../src/main/resources/web'));
const PORT = Number(process.env.PORT || 8196);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS_DIR = process.env.SHOTS_DIR || '';
const REAL_PPTX = process.env.NF_REAL_PPTX || 'D:/stand-data/projects/qoder-proxy/canvas-test.pptx';

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' blob: http://127.0.0.1:* http://localhost:*",
  "style-src 'self' 'unsafe-inline' http://127.0.0.1:* http://localhost:*",
  "connect-src 'self' blob: http://127.0.0.1:* http://localhost:*",
  "img-src 'self' data: blob: http://127.0.0.1:* http://localhost:*",
  "font-src 'self' data: http://127.0.0.1:* http://localhost:*",
  "media-src 'self' blob: data: http://127.0.0.1:* http://localhost:*",
  "worker-src 'self' blob:",
  "frame-src 'self' blob: data:",
  "object-src 'none'",
].join('; ') + ';';

/* ───────────── 最小 OOXML 夹具（deflate zip；stdlib 零依赖） ───────────── */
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
  ['word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Office E2E DOCX 回归样本</w:t></w:r></w:p><w:p><w:r><w:t>objectUrl 腿经 readOfficeBlob 读入后由 mammoth 渲染。</w:t></w:r></w:p></w:body></w:document>'],
]);

const XLSX_BYTES = buildZip([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
  ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
  ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
  ['xl/worksheets/sheet1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>模块</t></is></c><c r="B1" t="inlineStr"><is><t>状态</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Office 查看器</t></is></c><c r="B2" t="inlineStr"><is><t>objectUrl 回归</t></is></c></row></sheetData></worksheet>'],
]);

const PPTX_BYTES = buildZip([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
  ['ppt/presentation.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
  ['ppt/_rels/presentation.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
  ['ppt/slides/slide1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Office E2E PPTX 幻灯片</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'],
]);

const LEGACY_PPT_BYTES = Buffer.concat([Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]), Buffer.alloc(256, 0x42)]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const server = createServer((req, res) => {
  const url = new URL(req.url, BASE);
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  if (p === '/sw.js') { res.writeHead(404); res.end('nf'); return; }
  if (p === '/api/nf-ticket' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let reqPath = 'D:/__office_fixture__/sample.pptx';
      try { const j = JSON.parse(body); if (j && j.path) reqPath = j.path; } catch {}
      const q = `path=${encodeURIComponent(reqPath)}&ticket=tk-office-5202`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ url: `/api/nf-file?${q}`, ticket: 'tk-office-5202', cid: 'cid-' + encodeURIComponent(reqPath) }));
    });
    return;
  }
  if (p === '/api/nf-file') {
    const reqPath = (url.searchParams.get('path') || '').toLowerCase();
    let buf = PPTX_BYTES;
    let ct = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    if (reqPath.endsWith('.docx')) {
      buf = DOCX_BYTES;
      ct = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    } else if (reqPath.endsWith('.xlsx')) {
      buf = XLSX_BYTES;
      ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    }
    res.writeHead(200, { 'Content-Type': ct, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=300' });
    res.end(buf);
    return;
  }
  if (p.startsWith('/api/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
    return;
  }
  const file = resolve(WEB_DIR, '.' + p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    const ext = extname(file).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (p === '/index.html') headers['Content-Security-Policy'] = CSP_HEADER;
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('nf');
  }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

let pass = 0;
let fail = 0;
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (cond) pass++; else fail++;
}

async function openAppPage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('nebflow_token', 't');
      localStorage.setItem('neblink_token', 't');
      localStorage.setItem('stand_token', 't');
      localStorage.setItem('nebflow_locale', 'zh-CN');
      localStorage.setItem('neblink_locale', 'zh-CN');
    } catch {}
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e)));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    const loc = msg.location()?.url || '';
    if (loc.endsWith('/sw.js') || loc.endsWith('/favicon.ico')) return;
    if (text.includes('fetching the script') || text.includes('status of 404')) return;
    consoleErrors.push(text);
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: 'sess-1', agentName: 'Stand', title: 'Office objectUrl 回归', updatedAt: Date.now() }],
      activeId: 'sess-1',
      folders: [],
    }));
  });
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#canvas-panel', { state: 'attached', timeout: 20000 });
  await page.waitForTimeout(400);
  return { ctx, page, pageErrors, consoleErrors };
}

/** 真实入口（attachmentPreview.previewBlob）经 objectUrl 腿打开。 */
async function openViaObjectUrl(page, { id, name, itemType, bytes }) {
  const b64 = bytes ? bytes.toString('base64') : '';
  await page.evaluate(async ({ id, name, itemType, b64 }) => {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const blob = new Blob([arr]);
    const mod = await import('/js/attachmentPreview.js');
    await mod.previewBlob({ id, title: name, blob, fileName: name });
  }, { id, name, itemType, b64 });
}

/** 票据/absPath 腿：Canvas tab + renderFile(absPath) → 票据路由 /api/nf-ticket + /api/nf-file。 */
async function openViaAbsPath(page, absPath, fileName, itemType) {
  await page.evaluate(async ({ p, fn, it }) => {
    const canvas = await import('/js/canvas.js');
    const { renderFile } = await import('/js/fileViewers.js');
    const entry = canvas.openTab('file:' + p, fn, { type: it, absPath: p });
    canvas.setActiveTab(entry.id);
    await renderFile(entry.paneEl, { itemType: it, absPath: p, fileName: fn, content: '', size: 0 });
  }, { p: absPath, fn: fileName, it: itemType });
}

const paneInfo = (page) => page.evaluate(() => {
  const pane = document.querySelector('.canvas-tab-pane.active');
  const host = document.getElementById('canvas-notify-host');
  const noticeText = host ? (host.textContent || '') : '';
  const text = pane ? pane.textContent || '' : '';
  return {
    hasPane: !!pane,
    text: (text + ' || ' + noticeText).slice(0, 600),
    noticeText,
    error: !!(document.querySelector('[data-nf-error="1"], [data-nf-error]') || noticeText.includes('Failed to render')),
    hasSlideTitle: !!pane?.querySelector('.ppt-slide-title'),
    slideTitle: pane?.querySelector('.ppt-slide-title')?.textContent || '',
    hasWordPaper: !!pane?.querySelector('.word-paper'),
    hasExcelTable: !!pane?.querySelector('.excel-table'),
    bodyText: (pane?.textContent || '') + '\n' + noticeText,
  };
});

async function shot(page, name) {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, name) });
}

const browser = await chromium.launch();
try {
  const { ctx, page, pageErrors, consoleErrors } = await openAppPage(browser);

  // ── 1. objectUrl 腿：pptx / docx / xlsx（修前 → arrayBuffer TypeError；修后 → 渲染） ──
  await openViaObjectUrl(page, { id: 'att-pptx', name: 'canvas-test.pptx', itemType: 'pptx', bytes: PPTX_BYTES });
  await page.waitForFunction(() => {
    const p = document.querySelector('.canvas-tab-pane.active');
    return p && (p.querySelector('.ppt-slide-title') || p.querySelector('[data-nf-error], .canvas-error'));
  }, undefined, { timeout: 15000 }).catch(() => {});
  let info = await paneInfo(page);
  check('1a objectUrl 腿 PPTX 渲染成功（标题可见且无错误条）',
    info.hasSlideTitle && info.slideTitle.includes('Office E2E PPTX') && !info.error,
    JSON.stringify({ slideTitle: info.slideTitle, error: info.error, text: info.text }));
  await shot(page, 'after-objecturl-pptx.png');

  await openViaObjectUrl(page, { id: 'att-docx', name: 'sample.docx', itemType: 'docx', bytes: DOCX_BYTES });
  await page.waitForFunction(() => {
    const p = document.querySelector('.canvas-tab-pane.active');
    const t = p?.textContent || '';
    return (p?.querySelector('.word-paper') && t.includes('Office E2E DOCX')) || p?.querySelector('[data-nf-error], .canvas-error');
  }, undefined, { timeout: 20000 }).catch(() => {});
  info = await paneInfo(page);
  check('1b objectUrl 腿 DOCX 渲染成功（正文可见且无错误条）',
    info.hasWordPaper && info.bodyText.includes('Office E2E DOCX') && !info.error,
    JSON.stringify({ hasWordPaper: info.hasWordPaper, error: info.error, text: info.text }));
  await shot(page, 'after-objecturl-docx.png');

  await openViaObjectUrl(page, { id: 'att-xlsx', name: 'sample.xlsx', itemType: 'xlsx', bytes: XLSX_BYTES });
  await page.waitForFunction(() => {
    const p = document.querySelector('.canvas-tab-pane.active');
    const t = p?.textContent || '';
    return (p?.querySelector('.excel-table') && t.includes('objectUrl 回归')) || p?.querySelector('[data-nf-error], .canvas-error');
  }, undefined, { timeout: 15000 }).catch(() => {});
  info = await paneInfo(page);
  check('1c objectUrl 腿 XLSX 渲染成功（单元格可见且无错误条）',
    info.hasExcelTable && info.bodyText.includes('Office 查看器') && info.bodyText.includes('objectUrl 回归') && !info.error,
    JSON.stringify({ hasExcelTable: info.hasExcelTable, error: info.error, text: info.text }));
  await shot(page, 'after-objecturl-xlsx.png');

  // ── 2. 真实文件 canvas-test.pptx（作者报障样本，只读）经 objectUrl 腿 ──
  if (existsSync(REAL_PPTX)) {
    const realBytes = readFileSync(REAL_PPTX);
    await openViaObjectUrl(page, { id: 'att-canvas-test', name: 'canvas-test.pptx', itemType: 'pptx', bytes: realBytes });
    await page.waitForFunction(() => {
      const p = document.querySelector('.canvas-tab-pane.active');
      return p && (p.querySelector('.ppt-slide-title') || p.querySelector('[data-nf-error], .canvas-error'));
    }, undefined, { timeout: 15000 }).catch(() => {});
    info = await paneInfo(page);
    const slideCount = await page.evaluate(() => document.querySelectorAll('.canvas-tab-pane.active .ppt-thumb-item').length);
    check('2a 真实 canvas-test.pptx 经 objectUrl 腿打开渲染成功（无 red error）',
      info.hasSlideTitle && !info.error && slideCount >= 1,
      JSON.stringify({ slideTitle: info.slideTitle, slideCount, error: info.error, text: info.text.slice(0, 200) }));
    await shot(page, 'after-real-canvas-test-pptx.png');
  } else {
    console.log(`SKIP  2a 真实文件不存在（${REAL_PPTX}）`);
  }

  // ── 3. absPath 票据腿三格式（防修 objectUrl 伤原票据腿） ──
  await openViaAbsPath(page, 'D:/__office_fixture__/deck.pptx', 'deck.pptx', 'pptx');
  await page.waitForFunction(() => {
    const p = document.querySelector('.canvas-tab-pane.active');
    return (p?.querySelector('.ppt-slide-title') && p.textContent.includes('Office E2E PPTX')) || p?.querySelector('[data-nf-error], .canvas-error');
  }, undefined, { timeout: 15000 }).catch(() => {});
  info = await paneInfo(page);
  check('3a absPath 票据腿 PPTX 仍渲染成功', info.hasSlideTitle && info.slideTitle.includes('Office E2E PPTX') && !info.error,
    JSON.stringify({ slideTitle: info.slideTitle, error: info.error }));

  await openViaAbsPath(page, 'D:/__office_fixture__/report.docx', 'report.docx', 'docx');
  await page.waitForFunction(() => {
    const p = document.querySelector('.canvas-tab-pane.active');
    return (p?.querySelector('.word-paper') && p.textContent.includes('Office E2E DOCX')) || p?.querySelector('[data-nf-error], .canvas-error');
  }, undefined, { timeout: 20000 }).catch(() => {});
  info = await paneInfo(page);
  check('3b absPath 票据腿 DOCX 仍渲染成功', info.hasWordPaper && info.bodyText.includes('Office E2E DOCX') && !info.error,
    JSON.stringify({ hasWordPaper: info.hasWordPaper, error: info.error }));

  await openViaAbsPath(page, 'D:/__office_fixture__/budget.xlsx', 'budget.xlsx', 'xlsx');
  await page.waitForFunction(() => {
    const p = document.querySelector('.canvas-tab-pane.active');
    return (p?.querySelector('.excel-table') && p.textContent.includes('objectUrl 回归')) || p?.querySelector('[data-nf-error], .canvas-error');
  }, undefined, { timeout: 15000 }).catch(() => {});
  info = await paneInfo(page);
  check('3c absPath 票据腿 XLSX 仍渲染成功', info.hasExcelTable && info.bodyText.includes('objectUrl 回归') && !info.error,
    JSON.stringify({ hasExcelTable: info.hasExcelTable, error: info.error }));

  // ── 4. 旧版 .ppt 二进制：可见人话降级，不抛错误（objectUrl 腿） ──
  await openViaObjectUrl(page, { id: 'att-legacy-ppt', name: 'legacy.ppt', itemType: 'pptx', bytes: LEGACY_PPT_BYTES });
  await page.waitForFunction(() => {
    const p = document.querySelector('.canvas-tab-pane.active');
    return (p?.textContent || '').includes('旧版 .ppt 二进制格式暂不支持内嵌预览') || p?.querySelector('[data-nf-error], .canvas-error');
  }, undefined, { timeout: 15000 }).catch(() => {});
  info = await paneInfo(page);
  check('4 legacy .ppt 走可见降级提示且无错误条',
    info.bodyText.includes('旧版 .ppt 二进制格式暂不支持内嵌预览') && !info.error,
    JSON.stringify({ text: info.text.slice(0, 160), error: info.error }));

  // ── 5. 全程真实 CSP 下零 pageerror / console.error ──
  check('5 真实 CSP 下零 pageerror / console.error', pageErrors.length === 0 && consoleErrors.length === 0,
    JSON.stringify({ pageErrors, consoleErrors }));

  await ctx.close();
} finally {
  await browser.close();
  server.close();
}

console.log(`\n[office-viewers-objecturl] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
