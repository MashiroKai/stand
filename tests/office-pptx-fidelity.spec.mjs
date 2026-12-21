// office-pptx-fidelity.spec.mjs — PPTX 保真查看器端到端（office-viewer-fidelity 批 2026-12-21）
//
// 背景（作者 2026-12-21 15:49 报障，deck.pptx 打开只剩纯文字大纲 + 灰占位缩略图）：
//   Light Office UI（191682761，12-11）把 pptx 砍成纯文字大纲；本批恢复保真渲染阶梯：
//   服务端 PDF 腿（/api/nf-office → pdf.js 按页）→ 前端 staging 渲染腿（vendored
//   @aiden0z/pptx-renderer，路线 A 复活）→ 大纲回退（横幅明示）＋ 手动切换 FAB。
//
// 覆盖：
//   1. 真实 31 页 deck（NF_FIDELITY_PPTX，缺席 SKIP）经 objectUrl 腿（无 absPath ⇒ PDF 腿
//      跳过、staging 腿接管）：保真产物帧、31 枚真实缩略图（iframe）、演讲备注在场、
//      零 pageerror / console.error、截图。
//   2. 模式切换 FAB：保真 → 大纲（.ppt-slide-title 在场）→ 切回保真。
//   3. 服务端 PDF 腿（absPath 腿 + /api/nf-office 回 200 最小 PDF）：.ppt-pdf-canvas
//      按页渲染 + 真实页缩略图 img + 切换 FAB 出现。
//   4. 渲染库 404（staging 腿败）+ PDF 腿缺席 ⇒ 自动回退大纲 + .ppt-mode-banner 明示原因，
//      无错误条（不许裸失败）。
//   5. /api/nf-office 501（转换器缺席常态）⇒ 静默落 staging 腿，不横幅不报错。
//
// 运行：node tests/office-pptx-fidelity.spec.mjs
// 可选 env：PORT=8198、SHOTS_DIR=<dir>、OFFICE_WEB_DIR=<web root>、NF_FIDELITY_PPTX=<真实deck>

import { chromium } from 'playwright';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import zlib from 'node:zlib';
import { createServer } from 'node:http';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(process.env.OFFICE_WEB_DIR || join(HERE, '../src/main/resources/web'));
const PORT = Number(process.env.PORT || 8198);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS_DIR = process.env.SHOTS_DIR || '';
const REAL_PPTX = process.env.NF_FIDELITY_PPTX || 'D:/stand/stand/.stand/tmp/office-viewer-fidelity-20261221/probe/deck.pptx';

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

/* ───────────── 最小 OOXML 夹具（deflate zip；stdlib 零依赖，同 objecturl 批） ───────────── */
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] >>> 0;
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

/** 单 slide 最小 pptx（标题 + 一条正文；供 staging 腿 / 回退腿夹具）。 */
const PPTX_BYTES = buildZip([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
  ['ppt/presentation.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
  ['ppt/_rels/presentation.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
  ['ppt/slides/slide1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Fidelity 夹具幻灯片</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'],
]);

/** 最小合法 PDF（1 页 960×540，含文字；xref 偏移真实计算，pdf.js 直读）。 */
function buildMinimalPdf() {
  const stream = 'BT /F1 24 Tf 72 500 Td (NF Office PDF leg) Tj ET\n';
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 960 540]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>\nstream\n${stream}endstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += String(off).padStart(10, '0') + ' 00000 n \n';
  out += `trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const PDF_BYTES = buildMinimalPdf();

let nfOfficeMode = 'off'; // 'off' | 'pdf' | '501'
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
      let reqPath = 'D:/__office_fixture__/deck.pptx';
      try { const j = JSON.parse(body); if (j && j.path) reqPath = j.path; } catch {}
      const q = `path=${encodeURIComponent(reqPath)}&ticket=tk-fidelity`;
      // tickets 映射是 mintRound 的硬要求（nfTicket.js:309——缺它整轮作废走熔断），
      // 且值必须是 {t, exp} 对象形状（nfTicket.js:311-323——裸字符串值被静默跳过，
      // 票据缓存不落、fetchConvertedPdf 拿空票）。url/ticket/cid 为 nfViewerSource 票据腿形状。
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        url: `/api/nf-file?${q}`,
        ticket: 'tk-fidelity',
        cid: 'cid-' + encodeURIComponent(reqPath),
        tickets: { [reqPath]: { t: 'tk-fidelity', exp: Date.now() + 1800000 } },
      }));
    });
    return;
  }
  if (p === '/api/nf-office') {
    if (nfOfficeMode === 'pdf') {
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': PDF_BYTES.length,
        'X-Nf-Office-Converter': 'soffice-test',
        'X-Nf-Office-Cache': 'miss',
      });
      res.end(PDF_BYTES);
      return;
    }
    if (nfOfficeMode === '501') {
      res.writeHead(501, { 'Content-Type': 'application/json', 'X-Nf-Reason': 'converter-absent' });
      res.end(JSON.stringify({ error: 'converter-absent' }));
      return;
    }
    res.writeHead(404); res.end('nf');
    return;
  }
  if (p === '/api/nf-file') {
    const reqPath = (url.searchParams.get('path') || '').toLowerCase();
    const buf = reqPath.endsWith('.pdf') ? PDF_BYTES : PPTX_BYTES;
    const ct = reqPath.endsWith('.pdf')
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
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
  const consoleWarns = [];
  page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e)));
  page.on('console', (msg) => {
    if (msg.type() === 'warning') { consoleWarns.push(msg.text().slice(0, 300)); return; }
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
      sessions: [{ id: 'sess-1', agentName: 'Stand', title: 'PPTX 保真回归', updatedAt: Date.now() }],
      activeId: 'sess-1',
      folders: [],
    }));
  });
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#canvas-panel', { state: 'attached', timeout: 20000 });
  await page.waitForTimeout(400);
  return { ctx, page, pageErrors, consoleErrors, consoleWarns };
}

/** 真实入口（attachmentPreview.previewBlob）经 objectUrl 腿打开（无 absPath ⇒ PDF 腿跳过）。 */
async function openViaObjectUrl(page, { id, name, bytes }) {
  const b64 = bytes.toString('base64');
  await page.evaluate(async ({ id, name, b64 }) => {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const blob = new Blob([arr]);
    const mod = await import('/js/attachmentPreview.js');
    await mod.previewBlob({ id, title: name, blob, fileName: name });
  }, { id, name, b64 });
}

/** absPath 腿：Canvas tab + renderFile(absPath) → 票据 + /api/nf-office。 */
async function openViaAbsPath(page, absPath, fileName) {
  await page.evaluate(async ({ p, fn }) => {
    const canvas = await import('/js/canvas.js');
    const { renderFile } = await import('/js/fileViewers.js');
    const entry = canvas.openTab('file:' + p, fn, { type: 'pptx', absPath: p });
    canvas.setActiveTab(entry.id);
    await renderFile(entry.paneEl, { itemType: 'pptx', absPath: p, fileName: fn, content: '', size: 0 });
  }, { p: absPath, fn: fileName });
}

const paneInfo = (page) => page.evaluate(() => {
  const pane = document.querySelector('.canvas-tab-pane.active');
  const host = document.getElementById('canvas-notify-host');
  const noticeText = host ? (host.textContent || '') : '';
  return {
    hasPane: !!pane,
    noticeText,
    error: !!(document.querySelector('[data-nf-error="1"], [data-nf-error]') || noticeText.includes('Failed to render')),
    hasProductFrame: !!pane?.querySelector('.ppt-frame-product'),
    hasPdfCanvas: !!pane?.querySelector('.ppt-pdf-canvas'),
    canvasW: pane?.querySelector('.ppt-pdf-canvas')?.width || 0,
    hasSlideTitle: !!pane?.querySelector('.ppt-slide-title'),
    slideTitle: pane?.querySelector('.ppt-slide-title')?.textContent || '',
    kickerText: pane?.querySelector('.ppt-slide-kicker')?.textContent || '',
    thumbCount: pane ? pane.querySelectorAll('.ppt-thumb-item').length : 0,
    shotCount: pane ? pane.querySelectorAll('.ppt-thumb-shot').length : 0,
    thumbIframeCount: pane ? pane.querySelectorAll('.ppt-thumb-shot iframe').length : 0,
    thumbImgCount: pane ? pane.querySelectorAll('.ppt-thumb-shot img').length : 0,
    bannerText: pane?.querySelector('.ppt-mode-banner')?.textContent || '',
    bannerVisible: pane ? !pane.querySelector('.ppt-mode-banner')?.hidden : false,
    notesValue: pane?.querySelector('.ppt-notes-input')?.value || '',
    hasNotesLabel: !!pane?.querySelector('.ppt-notes-label'),
    pendingText: pane?.querySelector('.ppt-frame-pending')?.textContent || '',
  };
});

async function shot(page, name) {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, name) });
}

const browser = await chromium.launch();
try {
  // ── 1. 真实 31 页 deck（staging 腿保真 + 真实缩略图 + 备注）──
  if (existsSync(REAL_PPTX)) {
    nfOfficeMode = 'off';
    const { ctx, page, pageErrors, consoleErrors } = await openAppPage(browser);
    const realBytes = readFileSync(REAL_PPTX);
    const tOpen = Date.now();
    await openViaObjectUrl(page, { id: 'att-real-deck', name: 'deck.pptx', bytes: realBytes });
    await page.waitForFunction(() => {
      const p = document.querySelector('.canvas-tab-pane.active');
      // 只认保真产物/回退横幅/错误条——大纲标题元素虽在但 hidden，不作就绪信号
      return p && (p.querySelector('.ppt-frame-product') || p.querySelector('.ppt-mode-banner:not([hidden])') || p.querySelector('[data-nf-error], .canvas-error'));
    }, undefined, { timeout: 90000 }).catch(() => {});
    const openMs = Date.now() - tOpen;
    let info = await paneInfo(page);
    check('1a 真实 deck 走 staging 保真腿（产物帧在场、零错误条）',
      info.hasProductFrame && !info.error,
      JSON.stringify({ hasProductFrame: info.hasProductFrame, error: info.error, pending: info.pendingText, openMs }));
    // 缩略图懒挂载是 IO 异步拍——独立等待首个 iframe 落地
    await page.waitForFunction(() => {
      const p = document.querySelector('.canvas-tab-pane.active');
      return p && p.querySelectorAll('.ppt-thumb-shot iframe').length >= 1;
    }, undefined, { timeout: 8000 }).catch(() => {});
    info = await paneInfo(page);
    check('1b 缩略图为真实渲染盒（31 枚 shot 盒，≥1 已挂载 iframe）',
      info.thumbCount === 31 && info.shotCount === 31 && info.thumbIframeCount >= 1,
      JSON.stringify({ thumbCount: info.thumbCount, shotCount: info.shotCount, thumbIframeCount: info.thumbIframeCount }));
    check('1c 演讲备注在场（备注条 + 首页备注文本）',
      info.hasNotesLabel && info.notesValue.includes('汇报说明'),
      JSON.stringify({ hasNotesLabel: info.hasNotesLabel, notesHead: info.notesValue.slice(0, 40) }));
    check('1d 无回退横幅（保真腿成功）', !info.bannerVisible, JSON.stringify({ banner: info.bannerText }));
    await shot(page, 'fidelity-real-deck-stage.png');
    // 翻页到第 13 页再截图（图文页，保真对照最直观）
    for (let i = 0; i < 12; i++) await page.click('.canvas-tab-pane.active [data-ppt-nav="next"]');
    await page.waitForTimeout(300);
    await shot(page, 'fidelity-real-deck-slide13.png');

    // ── 2. 模式切换：保真 → 大纲 → 保真 ──
    await page.click('.canvas-tab-pane.active [title="切换大纲视图"]');
    await page.waitForTimeout(150);
    info = await paneInfo(page);
    check('2a 切大纲：大纲页眉在场（SLIDE 13）且无错误条',
      info.hasSlideTitle && info.kickerText.includes('SLIDE 13') && !info.error,
      JSON.stringify({ kickerText: info.kickerText, slideTitle: info.slideTitle, error: info.error }));
    check('2b 大纲模式缩略图为文字 mini（非 shot 盒）', info.shotCount === 0 && info.thumbCount === 31,
      JSON.stringify({ shotCount: info.shotCount, thumbCount: info.thumbCount }));
    await shot(page, 'fidelity-toggle-outline.png');
    await page.click('.canvas-tab-pane.active [title="切换保真视图"]');
    await page.waitForTimeout(250);
    info = await paneInfo(page);
    check('2c 切回保真：产物帧回到场', info.hasProductFrame && !info.error,
      JSON.stringify({ hasProductFrame: info.hasProductFrame, error: info.error }));
    check('1e 真实 CSP 下零 pageerror / console.error（deck 全程）',
      pageErrors.length === 0 && consoleErrors.length === 0,
      JSON.stringify({ pageErrors, consoleErrors }));
    await ctx.close();
  } else {
    console.log(`SKIP  1/2 真实 deck 不存在（${REAL_PPTX}）`);
  }

  // ── 3. 服务端 PDF 腿（absPath + /api/nf-office 200 最小 PDF）──
  nfOfficeMode = 'pdf';
  {
    const { ctx, page, pageErrors, consoleErrors, consoleWarns } = await openAppPage(browser);
    await openViaAbsPath(page, 'D:/__office_fixture__/deck.pptx', 'deck.pptx');
    await page.waitForFunction(() => {
      const p = document.querySelector('.canvas-tab-pane.active');
      return p && (p.querySelector('.ppt-pdf-canvas') || p.querySelector('[data-nf-error], .canvas-error'));
    }, undefined, { timeout: 30000 }).catch(() => {});
    let info = await paneInfo(page);
    check('3a PDF 腿：/api/nf-office 200 → .ppt-pdf-canvas 按页渲染（非零位图）',
      info.hasPdfCanvas && info.canvasW > 0 && !info.error,
      JSON.stringify({ hasPdfCanvas: info.hasPdfCanvas, canvasW: info.canvasW, error: info.error, hasProductFrame: info.hasProductFrame, pending: info.pendingText, banner: info.bannerText, warns: consoleWarns.filter((w) => w.includes('pptx-fidelity')) }));
    // 页缩略图 = IO 懒挂载 + pdf.js 异步渲染——独立等待首个 dataURL img 落地
    await page.waitForFunction(() => {
      const p = document.querySelector('.canvas-tab-pane.active');
      return p && p.querySelectorAll('.ppt-thumb-shot img').length >= 1;
    }, undefined, { timeout: 8000 }).catch(() => {});
    info = await paneInfo(page);
    check('3b PDF 腿：真实页缩略图（img dataURL）挂载', info.thumbImgCount >= 1,
      JSON.stringify({ thumbImgCount: info.thumbImgCount }));
    check('3c PDF 腿：切换 FAB 在场（保真就绪）',
      await page.locator('.canvas-tab-pane.active [title="切换大纲视图"]').count() === 1);
    await shot(page, 'fidelity-pdf-leg.png');
    check('3d PDF 腿全程零 pageerror / console.error', pageErrors.length === 0 && consoleErrors.length === 0,
      JSON.stringify({ pageErrors, consoleErrors }));
    await ctx.close();
  }

  // ── 4. 渲染库 404 + PDF 腿缺席 ⇒ 自动回退大纲 + 横幅明示 ──
  nfOfficeMode = 'off';
  {
    const { ctx, page, pageErrors, consoleErrors } = await openAppPage(browser);
    await page.route('**/vendor/pptx-renderer/**', (route) => route.fulfill({ status: 404, body: 'nf' }));
    await openViaObjectUrl(page, { id: 'att-fallback', name: 'sample.pptx', bytes: PPTX_BYTES });
    await page.waitForFunction(() => {
      const p = document.querySelector('.canvas-tab-pane.active');
      return p && (p.querySelector('.ppt-mode-banner:not([hidden])') || p.querySelector('[data-nf-error], .canvas-error'));
    }, undefined, { timeout: 30000 }).catch(() => {});
    const info = await paneInfo(page);
    check('4a 双腿全败 → 大纲回退（标题在场）+ 横幅明示原因 + 无错误条',
      info.hasSlideTitle && info.bannerVisible && info.bannerText.includes('保真预览不可用') && !info.error,
      JSON.stringify({ slideTitle: info.slideTitle, banner: info.bannerText, error: info.error }));
    await shot(page, 'fidelity-fallback-banner.png');
    check('4b 回退腿零 pageerror / console.error', pageErrors.length === 0 && consoleErrors.length === 0,
      JSON.stringify({ pageErrors, consoleErrors }));
    await ctx.close();
  }

  // ── 5. /api/nf-office 501（转换器缺席常态）⇒ 静默落 staging 腿 ──
  nfOfficeMode = '501';
  {
    const { ctx, page, pageErrors, consoleErrors } = await openAppPage(browser);
    await openViaAbsPath(page, 'D:/__office_fixture__/deck.pptx', 'deck.pptx');
    await page.waitForFunction(() => {
      const p = document.querySelector('.canvas-tab-pane.active');
      // 最小夹具对渲染库的支持度未知：产物帧（腿成）或横幅+大纲（腿败回退）都算落地
      return p && (p.querySelector('.ppt-frame-product') || p.querySelector('.ppt-mode-banner:not([hidden])') || p.querySelector('[data-nf-error], .canvas-error'));
    }, undefined, { timeout: 30000 }).catch(() => {});
    const info = await paneInfo(page);
    check('5a 501 静默落 staging 腿：最小夹具得到产物帧或回退大纲（不卡死不报错）',
      (info.hasProductFrame || (info.hasSlideTitle && info.bannerVisible)) && !info.error,
      JSON.stringify({ hasProductFrame: info.hasProductFrame, hasSlideTitle: info.hasSlideTitle, banner: info.bannerText, error: info.error }));
    // 501 是本腿的预期响应（转换器缺席常态）——Chromium 会为非 2xx fetch 打一条
    // 「Failed to load resource」资源级 log，属服务端语义而非页面缺陷，剔除后判零。
    const leg5Errors = consoleErrors.filter((t) => !t.includes('501'));
    check('5b 501 腿零 pageerror / console.error', pageErrors.length === 0 && leg5Errors.length === 0,
      JSON.stringify({ pageErrors, consoleErrors }));
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}

console.log(`\n[office-pptx-fidelity] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
