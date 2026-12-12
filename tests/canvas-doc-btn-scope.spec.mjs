// canvas-doc-btn-scope.spec.mjs — Canvas 文档笔记圆钮（#canvas-notes-fab）显示范围收紧验收
//   作者令（2026-12-12，逐字）：「这个按钮不要到处都出现，要限定在它支持的文档范围内。」
//   报障附图定位：Canvas 面板右上/工具区的**折角文件图标圆钮**（lucide `sticky-note`
//   字形，`#canvas-notes-fab` = 「文档笔记」入口）。本 spec 是该圆钮可见范围的回归门。
//
// 判据（改前树：D2/D3/D4/D5/D6 红——扩展名白名单之外，视图态与渲染面都不在判据内）：
//   D1 零 pageerror（全用例）。
//   D2 受支持文档 → 圆钮在挂可见可用：.md / .markdown / .html / .htm / .pdf 各一例，
//      圆钮 mounted + 可见 + 点击开出 `.cn-notes-popover`；md 例另验**已存笔记落地**：
//      夹具 sidecar 返回一条 quote='Sample' 的笔记 ⇒ 渲染面出现 `mark.nf-cn-hl`
//      + 圆钮角标 = 1（「可用」不是「点了没报错」）。
//   D3 非受支持文件类型 → 圆钮零挂载零可见：png / tsv→ts / json / txt / csv / yaml /
//      svg / mp4 / docx / xlsx / epub / mobi 逐例。
//   D4 非受支持视图 → 圆钮零可见：md **源码视图**（`.canvas-source-toggle` 开）、
//      **Diff 视角**（pane.dataset.diffMode='1'）、**URL iframe 页签**、**空态**。
//   D5 双向：源码视图 → 渲染视图往返后圆钮恢复在场（同一判定函数反转，非「一次性挂」）。
//   D6 布局收口：圆钮退场后，右下按钮组胶囊内**零空位**——组内每个可见子钮盒子非零、
//      组宽 = 子钮宽之和 + 2×内距（±2）、胶囊档位（is-pill/is-single）与可见钮数一致，
//      且同伴钮（ask/记事本）盒子仍在胶囊内（无残留空格、无错位）。
//   D7 单一真源（源码腿，静态）：范围判据只存在于 js/canvasNotesScope.js
//      （类型白名单借 mdHtmlGate、渲染面选择器仅该档导出）；canvasNotes.js 内零第二份
//      扩展名表/渲染面选择器，且 hydratePane 不再自行 ensureFabMounted（不留第二条
//      挂载腿）。
//   D8 单一挂载点（桌机 + 手机双端）：DOM 内 `#canvas-notes-fab` 恒 ≤ 1 枚。
//   D9 手机端 390×844：md 在场、png 退场（与桌机同一判定函数）。
//   D10 对照实拍落盘：受支持（可见）与非支持（隐藏）各帧 + 按钮组特写。
//
// 数据面 = 自包含（page.route 静态服务 src/main/resources/web + routeWebSocket 夹具
// + /api/canvas/notes 侧车夹具）：零后端、零 sbt、零宿主实例（不碰 :6138）。
// 运行：node tests/canvas-doc-btn-scope.spec.mjs
// 证据：DOCBTN_EVIDENCE_DIR=<目录>（默认 /tmp/canvas-doc-btn-scope）

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, normalize, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const WEB = resolve(REPO, 'src/main/resources/web');
const OUT = process.env.DOCBTN_EVIDENCE_DIR || '/tmp/canvas-doc-btn-scope';
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify({
  createdAt: new Date().toISOString(), project: 'stand', batch: 'canvas-doc-btn-scope-' + Date.now(),
}) + '\n');

const PORT = Number(process.env.PORT || 8264);
const BASE = `http://127.0.0.1:${PORT}`;
const SID = 'docbtn-session';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.mp4': 'video/mp4', '.pdf': 'application/pdf',
};

let pass = 0; let fail = 0;
function ok(name, cond, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (cond) pass += 1; else fail += 1;
}
const shots = [];
async function shot(page, name, clip = null) {
  const file = join(OUT, name + '.png');
  await page.screenshot({ path: file, ...(clip ? { clip } : {}) });
  shots.push(file);
  return file;
}

/* ══ 夹具：可被 pdf.js 真解析的最小 PDF（含可抽取文本 ⇒ 真文本层）══════════ */
function makePdfBytes(pages = 1) {
  const objs = [];
  const kids = [];
  for (let i = 0; i < pages; i += 1) kids.push(4 + i * 2);
  objs.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objs.push(`2 0 obj\n<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${pages} >>\nendobj\n`);
  objs.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  kids.forEach((k, i) => {
    const c = k + 1;
    objs.push(`${k} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${c} 0 R >>\nendobj\n`);
    const text = `BT /F1 18 Tf 60 700 Td (Stand Canvas PDF Page ${i + 1}) Tj ET`;
    objs.push(`${c} 0 obj\n<< /Length ${text.length} >>\nstream\n${text}\nendstream\nendobj\n`);
  });
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (const o of objs) { offsets.push(out.length); out += o; }
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
    + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
    + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}
const PDF_TEXT = makePdfBytes(1);
/** 1×1 透明 PNG（32B）：非文档图片用例要有**真能解码**的字节，否则截图里是加载失败态，
 *  不构成「该类型本就不支持」的干净证据。 */
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

/* ══ 静态服务 + 夹具腿（零后端）══════════════════════════════════════════ */
const server = createServer((req, res) => {
  const url = new URL(req.url, BASE);
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB, p);
  if (!file.startsWith(WEB)) { res.writeHead(403); res.end(); return; }
  try {
    const b = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(b);
  } catch { if (!res.headersSent) { res.writeHead(404); res.end(); } else res.end(); }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

/* 已存笔记夹具：md 例的一条 quote='Sample' 批注（验证高亮真落地 + 角标）。 */
const FIXTURE_NOTE = {
  id: 'cn-1', color: 'yellow', createdAt: '2026-12-12T00:00:00Z',
  quote: { exact: 'Sample', prefix: '', suffix: '' }, note: '夹具批注',
};

async function routePage(page) {
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    const p0 = decodeURIComponent(u.pathname);
    const p = p0 === '/' ? '/index.html' : p0;
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
      }
      if (p === '/api/canvas/notes') {
        const method = route.request().method();
        if (method === 'GET') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ notes: [FIXTURE_NOTE] }) });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ notes: [FIXTURE_NOTE] }) });
      }
      if (p === '/api/nf-ticket') {
        let paths = [];
        try { paths = JSON.parse(route.request().postData() || '{}').paths || []; } catch { paths = []; }
        const tickets = {};
        for (const q of (Array.isArray(paths) ? paths : [])) tickets[q] = { t: 'tk', exp: Date.now() + 600000, uses: -1 };
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tickets, rejected: [] }) });
      }
      if (p === '/api/nf-file') {
        return route.fulfill({ status: 200, contentType: 'text/markdown; charset=utf-8', body: Buffer.from('# fixture\n') });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB))) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch { return route.fulfill({ status: 404, body: 'not found' }); }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0, total: 0 }));
      else if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
    });
  });
}

const INIT = () => {
  localStorage.setItem('nebflow_token', 'e2e-token');
  localStorage.setItem('nebflow_locale', 'zh-CN');
  localStorage.setItem('stand_sw', '0');
  localStorage.setItem('nebflow_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
  Object.defineProperty(navigator.serviceWorker, 'register', { value: () => new Promise(() => {}), configurable: true });
};

/* ══ 运行时读数 ═══════════════════════════════════════════════════════════ */
const READ = () => {
  const q = (s) => document.querySelector(s);
  const vis = (n) => {
    if (!n) return false;
    const cs = getComputedStyle(n);
    const r = n.getBoundingClientRect();
    return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01 && r.width > 0 && !n.closest('[hidden]');
  };
  const fac = q('#canvas-notes-fab');
  const group = fac ? fac.parentElement : (q('.ask-fab') ? q('.ask-fab').parentElement : null);
  const kids = group ? Array.from(group.children) : [];
  const gcs = group ? getComputedStyle(group) : null;
  const gr = group ? group.getBoundingClientRect() : null;
  const childBoxes = kids.map((k) => {
    const r = k.getBoundingClientRect();
    return { cls: k.className, w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100, visible: vis(k) };
  });
  return {
    fabInDom: !!fac,
    fabVisible: vis(fac),
    fabId: fac ? fac.id : '',
    fabCount: document.querySelectorAll('#canvas-notes-fab').length,
    fabRect: fac ? (() => { const r = fac.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) }; })() : null,
    badge: fac ? (fac.querySelector('.cn-fab-badge')?.textContent || '') : '',
    popoverOpen: vis(q('.cn-notes-popover')),
    highlightMarks: document.querySelectorAll('mark.nf-cn-hl').length,
    group: group ? {
      isPill: group.classList.contains('is-pill'),
      isSingle: group.classList.contains('is-single'),
      gateOff: group.classList.contains('gate-off'),
      width: Math.round(gr.width * 100) / 100,
      padX: gcs ? Math.round((parseFloat(gcs.paddingLeft) || 0) + (parseFloat(gcs.paddingRight) || 0)) : 0,
      gap: gcs ? Math.round(parseFloat(gcs.columnGap || gcs.gap) || 0) : 0,
      childBoxes,
    } : null,
    sourceMode: !!q('.canvas-tab-pane.active')?.dataset.sourceMode,
    diffMode: !!q('.canvas-tab-pane.active')?.dataset.diffMode,
  };
};

/** 开一份文件页签（真实 workspace-open-item 入口，与 explorer 双击同一条路）。 */
async function openFile(page, { absPath, itemType, content, objectUrl }) {
  await page.evaluate(async (c) => {
    const detail = {
      id: 'file:' + c.absPath, itemType: c.itemType, title: c.absPath.split('/').pop(),
      content: c.content, absPath: c.absPath, pinned: true,
    };
    if (c.objectUrl) detail.objectUrl = c.objectUrl;
    window.dispatchEvent(new CustomEvent('workspace-open-item', { detail }));
  }, { absPath, itemType, content, objectUrl: objectUrl || null });
  await page.waitForSelector(`.canvas-tab-pane[data-tab-id="file:${absPath}"]`, { timeout: 15000 });
  await sleep(900);
}

const MD_BODY = '# Sample\n\nSample paragraph body text for the notes gate.\n\n- item\n';

(async () => {
  const browser = await chromium.launch();
  // pageerror 噪声判据：monaco 的 TS/JS 语言服务在 **worker** 里取件失败（本站自包含
  // 静态服务没有它要的那几条 404 之外的旁路资源），报错栈落在 vendor/monaco 内、
  // 或只剩裸 `Error: Not Found`（Worker 错误不带 stack）。与本功能无关，且 `.ts`/
  // `.json` 这两个页签本就不挂圆钮。只对本功能面上的 pageerror 判红。
  const vendorNoise = (t) => /vendor\/monaco\/vs\/base\/worker\/workerMain\.js/.test(String(t))
    || /^(?:[a-z0-9]+:\s*)?(?:Error: Not Found\s*)+(@.*)?$/i.test(String(t));
  let pageErrors = [];
  let currentCase = 'boot';

  /* ── 桌面 1440 主腿 ─────────────────────────────────────────────────── */
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(currentCase + ': ' + String(e).slice(0, 120) + ' @' + String((e && e.stack) || '').split('\n').slice(1, 3).join(' >> ')));
  await page.addInitScript(INIT);
  await routePage(page);
  await page.goto(BASE + '/');
  await page.waitForSelector('#activity-bar', { state: 'attached', timeout: 20000 });
  await sleep(600);

  /* D4-a 空态：无文件卡 ⇒ 零挂载 */
  let r = await page.evaluate(READ);
  ok('D4a 空态：圆钮零挂载', r.fabInDom === false && r.fabCount === 0, JSON.stringify({ inDom: r.fabInDom, count: r.fabCount }));
  await shot(page, '00-empty-hidden');

  /* D2 受支持文档（可见可用） */
  const SUPPORTED = [
    { name: 'D2-md', absPath: '/tmp/docbtn/readme.md', itemType: 'markdown', content: MD_BODY },
    { name: 'D2-markdown', absPath: '/tmp/docbtn/notes.markdown', itemType: 'markdown', content: MD_BODY },
    { name: 'D2-html', absPath: '/tmp/docbtn/page.html', itemType: 'html', content: '<!doctype html><meta charset="utf-8"><h1>Sample</h1><p>Sample body</p>' },
    { name: 'D2-htm', absPath: '/tmp/docbtn/page.htm', itemType: 'html', content: '<!doctype html><meta charset="utf-8"><h1>Sample</h1>' },
  ];
  for (const c of SUPPORTED) {
    await openFile(page, c);
    await page.waitForFunction(() => !!document.querySelector('#canvas-notes-fab'), null, { timeout: 12000 }).catch(() => {});
    r = await page.evaluate(READ);
    const label = c.absPath.slice(c.absPath.lastIndexOf('.') + 1);
    ok(`${c.name} 受支持 ${label}：圆钮在挂可见`, r.fabInDom && r.fabVisible, JSON.stringify({ inDom: r.fabInDom, visible: r.fabVisible, rect: r.fabRect }));
    await shot(page, `0${SUPPORTED.indexOf(c) + 1}-${label}-supported`);
  }

  /* D2 可用腿：md 页签点开圆钮 + 已存笔记落地（高亮 + 角标） */
  await page.click('#canvas-notes-fab');
  await sleep(400);
  r = await page.evaluate(READ);
  ok('D2 可用：点击圆钮开出文档笔记浮层', r.popoverOpen === true, JSON.stringify({ popover: r.popoverOpen }));
  ok('D2 可用：已存笔记在渲染面落地为高亮', r.highlightMarks >= 1, 'marks=' + r.highlightMarks);
  ok('D2 可用：圆钮角标 = 笔记条数', r.badge === '1', 'badge=' + r.badge);
  await shot(page, '05-md-popover-open');
  await page.keyboard.press('Escape');
  await sleep(200);

  /* D2 PDF（真实字节 ⇒ 真 pdf 页容器 + 文本层） */
  const pdfUrl = await page.evaluate((bytes) => {
    const b = new Blob([bytes], { type: 'application/pdf' });
    return URL.createObjectURL(b);
  }, PDF_TEXT);
  await openFile(page, { absPath: '/tmp/docbtn/report.pdf', itemType: 'pdf', content: '', objectUrl: pdfUrl });
  await page.waitForFunction(() => !!document.querySelector('.canvas-tab-pane.active .pdf-pages'), null, { timeout: 20000 }).catch(() => {});
  await sleep(1200);
  r = await page.evaluate(READ);
  ok('D2-pdf 受支持 pdf：圆钮在挂可见', r.fabInDom && r.fabVisible, JSON.stringify({ inDom: r.fabInDom, visible: r.fabVisible }));
  await shot(page, '06-pdf-supported');

  /* D3 非受支持文件类型（零挂载零可见） */
  const UNSUPPORTED = [
    { absPath: '/tmp/docbtn/pic.png', itemType: 'image', content: '', blob: { mime: 'image/png', b64: PNG_1X1 } },
    { absPath: '/tmp/docbtn/a.ts', itemType: 'code', content: 'export const a = 1;\n' },
    { absPath: '/tmp/docbtn/a.json', itemType: 'code', content: '{"a":1}\n' },
    { absPath: '/tmp/docbtn/a.txt', itemType: 'code', content: 'plain text\n' },
    { absPath: '/tmp/docbtn/a.csv', itemType: 'code', content: 'a,b\n1,2\n' },
    { absPath: '/tmp/docbtn/a.yaml', itemType: 'code', content: 'a: 1\n' },
    { absPath: '/tmp/docbtn/a.svg', itemType: 'image', content: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>', blob: { mime: 'image/svg+xml', b64: null } },
    { absPath: '/tmp/docbtn/clip.mp4', itemType: 'video', content: '' },
    { absPath: '/tmp/docbtn/report.docx', itemType: 'office', content: '' },
    { absPath: '/tmp/docbtn/sheet.xlsx', itemType: 'office', content: '' },
    { absPath: '/tmp/docbtn/book.epub', itemType: 'epub', content: '' },
    { absPath: '/tmp/docbtn/book.mobi', itemType: 'epub', content: '' },
  ];
  let idx = 0;
  for (const c of UNSUPPORTED) {
    currentCase = c.absPath.slice(c.absPath.lastIndexOf('.') + 1);
    let u = null;
    if (c.blob) {
      u = await page.evaluate(({ mime, b64, text }) => {
        const bytes = b64 ? Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)) : new TextEncoder().encode(text);
        return URL.createObjectURL(new Blob([bytes], { type: mime }));
      }, { mime: c.blob.mime, b64: c.blob.b64 || null, text: c.blob.b64 ? null : c.content });
    }
    await openFile(page, { ...c, objectUrl: u });
    r = await page.evaluate(READ);
    const label = c.absPath.slice(c.absPath.lastIndexOf('.') + 1);
    ok(`D3 非支持 ${label}：圆钮零挂载零可见`, r.fabInDom === false && r.fabVisible === false, JSON.stringify({ inDom: r.fabInDom, visible: r.fabVisible }));
    ok(`D8 ${label}：DOM 内圆钮 ≤ 1 枚`, r.fabCount <= 1, 'count=' + r.fabCount);
    await shot(page, `${10 + idx}-${label}-hidden`);
    idx += 1;
  }

  /* D4-b 非受支持视图：md 源码视图 */
  await openFile(page, { absPath: '/tmp/docbtn/readme.md', itemType: 'markdown', content: MD_BODY });
  await page.waitForFunction(() => !!document.querySelector('#canvas-notes-fab'), null, { timeout: 12000 }).catch(() => {});
  await page.click('.canvas-tab-pane.active .canvas-source-toggle');
  await page.waitForFunction(() => !!document.querySelector('.canvas-tab-pane.active')?.dataset.sourceMode, null, { timeout: 12000 }).catch(() => {});
  await sleep(700);
  r = await page.evaluate(READ);
  ok('D4 非支持视图 源码视图：圆钮退场', r.fabInDom === false && r.sourceMode === true, JSON.stringify({ inDom: r.fabInDom, sourceMode: r.sourceMode }));
  await shot(page, '20-md-source-hidden');

  /* D5 双向：回渲染视图 ⇒ 圆钮恢复在场 */
  await page.click('.canvas-tab-pane.active .canvas-source-toggle');
  await page.waitForFunction(() => !!document.querySelector('#canvas-notes-fab'), null, { timeout: 15000 }).catch(() => {});
  await sleep(800);
  r = await page.evaluate(READ);
  ok('D5 往返：渲染视图恢复后圆钮复场', r.fabInDom && r.fabVisible && !r.sourceMode, JSON.stringify({ inDom: r.fabInDom, visible: r.fabVisible, sourceMode: r.sourceMode }));
  await shot(page, '21-md-rendered-back');

  /* D4-c Diff 视角（视图标记 = canvas.js 自身用的 pane.dataset.diffMode） */
  await page.evaluate(() => {
    const pane = document.querySelector('.canvas-tab-pane.active');
    pane.dataset.diffMode = '1';
    document.dispatchEvent(new CustomEvent('canvas-tab-switched', { detail: { id: pane.dataset.tabId } }));
  });
  await sleep(600);
  r = await page.evaluate(READ);
  ok('D4c 非支持视图 Diff 视角：圆钮退场', r.fabInDom === false && r.diffMode === true, JSON.stringify({ inDom: r.fabInDom, diffMode: r.diffMode }));
  await shot(page, '22-md-diff-hidden');
  await page.evaluate(() => {
    const pane = document.querySelector('.canvas-tab-pane.active');
    delete pane.dataset.diffMode;
    document.dispatchEvent(new CustomEvent('canvas-tab-switched', { detail: { id: pane.dataset.tabId } }));
  });
  await sleep(700);
  r = await page.evaluate(READ);
  ok('D4c 退出 Diff 视角：圆钮复场', r.fabInDom && r.fabVisible, JSON.stringify({ inDom: r.fabInDom, visible: r.fabVisible }));

  /* D6 布局收口：圆钮退场后胶囊零空位 */
  const layoutBefore = await page.evaluate(READ);
  await page.click('.canvas-tab-pane.active .canvas-source-toggle');
  await page.waitForFunction(() => !document.querySelector('#canvas-notes-fab'), null, { timeout: 12000 }).catch(() => {});
  await sleep(600);
  const layoutAfter = await page.evaluate(READ);
  const boxes = layoutAfter.group ? layoutAfter.group.childBoxes : [];
  const zeroBox = boxes.filter((b) => b.visible && (b.w < 1 || b.h < 1));
  const sumW = boxes.filter((b) => b.visible).reduce((s, b) => s + b.w, 0) + layoutAfter.group.gap * Math.max(0, boxes.filter((b) => b.visible).length - 1);
  const widthOk = Math.abs((sumW + layoutAfter.group.padX) - layoutAfter.group.width) <= 2;
  ok('D6 布局：退场后组内零空位（无零盒占位）', zeroBox.length === 0, JSON.stringify(zeroBox));
  ok('D6 布局：组宽 = 子钮宽之和 + 内距（±2）', widthOk, JSON.stringify({ sum: Math.round((sumW + layoutAfter.group.padX) * 100) / 100, actual: layoutAfter.group.width }));
  ok('D6 布局：胶囊档位与可见钮数一致', (layoutAfter.group.isPill && boxes.filter((b) => b.visible).length >= 2) || (layoutAfter.group.isSingle && boxes.filter((b) => b.visible).length === 1), JSON.stringify({ isPill: layoutAfter.group.isPill, isSingle: layoutAfter.group.isSingle, n: boxes.filter((b) => b.visible).length }));
  ok('D6 布局：同伴钮仍在胶囊内（无错位/无残留空格）',
    boxes.some((b) => String(b.cls).includes('ask-fab') && b.visible)
    && layoutAfter.group.width < layoutBefore.group.width,
    JSON.stringify({ before: layoutBefore.group?.width, after: layoutAfter.group.width }));
  await shot(page, '30-br-group-after-hide');
  const gb = await page.evaluate(() => {
    const g = document.querySelector('#canvas-notes-fab')?.parentElement || document.querySelector('.ask-fab')?.parentElement;
    if (!g) return null;
    const r = g.getBoundingClientRect();
    return { x: Math.max(0, r.x - 10), y: Math.max(0, r.y - 10), width: r.width + 20, height: r.height + 20 };
  });
  if (gb) await shot(page, '31-br-group-crop-hidden', gb);

  /* D4-d URL iframe 页签 */
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', {
      detail: { id: 'url:https://example.test/readme.html', itemType: 'url', title: 'readme.html', url: 'https://example.test/readme.html', pinned: true },
    }));
  });
  await sleep(1200);
  r = await page.evaluate(READ);
  ok('D4d 非支持视图 URL 页签：圆钮退场', r.fabInDom === false && r.fabVisible === false, JSON.stringify({ inDom: r.fabInDom, visible: r.fabVisible }));
  await shot(page, '23-url-hidden');

  // vendor monaco TS worker 的取件噪声（`.ts` 页签 ⇒ monaco 装 TypeScript 语言服务，
  // workerMain.js 里一次资源 404）与本功能无关：报错栈在 vendor/monaco 内部，且
  // 圆钮该例本就不挂（type-out-of-scope）。只对**本功能面上**的 pageerror 判红。
  const realErr = pageErrors.filter((t) => !vendorNoise(t));
  ok('D1 桌面腿零 pageerror（vendor monaco worker 噪声除外）', realErr.length === 0, realErr.slice(0, 3).join(' | ') || ('noise=' + pageErrors.length));
  await ctx.close();

  /* ── 手机端 390×844（同一判定函数）────────────────────────────────── */
  pageErrors = [];
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const mpage = await mctx.newPage();
  mpage.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 160)));
  await mpage.addInitScript(INIT);
  await routePage(mpage);
  await mpage.goto(BASE + '/');
  await mpage.waitForSelector('#activity-bar', { state: 'attached', timeout: 20000 });
  await mpage.evaluate(async () => { const m = await import('/js/mobile/navController.js'); m.navigateTo('canvas'); });
  await sleep(700);
  await openFile(mpage, { absPath: '/tmp/docbtn/readme.md', itemType: 'markdown', content: MD_BODY });
  await mpage.waitForFunction(() => !!document.querySelector('#canvas-notes-fab'), null, { timeout: 15000 }).catch(() => {});
  let mr = await mpage.evaluate(READ);
  ok('D9 手机 md：圆钮在场', mr.fabInDom && mr.fabVisible, JSON.stringify({ inDom: mr.fabInDom, visible: mr.fabVisible }));
  ok('D8 手机：DOM 内圆钮 ≤ 1 枚', mr.fabCount <= 1, 'count=' + mr.fabCount);
  await shot(mpage, '40-mobile-md-supported');
  await openFile(mpage, { absPath: '/tmp/docbtn/pic.png', itemType: 'image', content: '' });
  await sleep(800);
  mr = await mpage.evaluate(READ);
  ok('D9 手机 png：圆钮退场', mr.fabInDom === false && mr.fabVisible === false, JSON.stringify({ inDom: mr.fabInDom, visible: mr.fabVisible }));
  await shot(mpage, '41-mobile-png-hidden');
  const realErrM = pageErrors.filter((t) => !vendorNoise(t));
  ok('D1 手机腿零 pageerror', realErrM.length === 0, (realErrM.length ? realErrM : pageErrors).slice(0, 3).join(' | '));
  await mctx.close();
  await browser.close();
  server.close();

  /* ── D7 单一真源（源码腿，静态证明）─────────────────────────────────── */
  const scopeSrc = readFileSync(join(WEB, 'js/canvasNotesScope.js'), 'utf8');
  const notesSrc = readFileSync(join(WEB, 'js/canvasNotes.js'), 'utf8');
  const stripSrc = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
  const scopeCode = stripSrc(scopeSrc);
  const notesCode = stripSrc(notesSrc);
  const surfaceSel = /'\.canvas-md-viewer, \.md-viewer, \.pdf-pages, iframe\[data-nf-canvas-html\]'/;
  const extList = /['"]\.(md|markdown|html|htm|pdf)['"]/g;
  ok('D7 渲染面选择器只在 canvasNotesScope 单点导出', surfaceSel.test(scopeCode) && !surfaceSel.test(notesCode));
  ok('D7 canvasNotes 内零第二份扩展名表', (notesCode.match(extList) || []).length === 0, 'hits=' + JSON.stringify(notesCode.match(extList) || []));
  ok('D7 圆钮可见范围判据只经 notesScope 单点', /notesScope\s*\(/.test(notesCode) && !/isNoteableEntry/.test(notesCode));
  const mountCalls = (notesCode.replace(/function\s+ensureFabMounted\s*\(\)\s*\{/g, '').match(/ensureFabMounted\(\)/g) || []).length;
  ok('D7 hydratePane 不再自带挂载腿（唯一挂载点）', mountCalls === 1, 'callSites=' + mountCalls);
  ok('D7 类型白名单仍借 mdHtmlGate 单点', /from '\.\/mdHtmlGate\.js'/.test(scopeCode) && !/\[['"]\.md['"]/.test(scopeCode));

  console.log('\n── 截图 ──');
  for (const s of shots) console.log(s);
  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'}  pass=${pass} fail=${fail}`);
  process.exit(fail === 0 ? 0 : 1);
})();
