// canvas-pdf-reading-position.spec.mjs — canvas PDF 页签阅读位（作者令 2026-12-21 10:50
// 「切换canvas标签页，保留阅读进度」；核实批结论：md/txt/epub 已由 #5433/#2769 落地，
// PDF 是剩余缺口 —— 此前 .pdf-pages 既无 pane 记账键（切签恢复缺失），也进不了
// attachReadingPosition 的滚动盒选择器（canvas_scroll* 跨刷新记录缺失））。
//
// 验收口径：
//   P1/M1  B 滚到中部 → 切 A → A 滚到另一值 → 切回 B ⇒ B 读数 == 切走前（±8px，
//          display 翻转归零伪影由 _pdfScrollPos + canvas-tab-activated 还位）；
//   P2/M2  刷新 ⇒ 标签从服务端归档恢复，活动签 B 由 canvas_scroll* 记录还位；
//          切到 A ⇒ A 也还位（两签各自独立）；
//   N1     未滚过的 A 起始读数为 0（负控：判据不恒真）。
//
// 字节面 = 自包含：/api/nf-ticket 铸票（nf-ticket-mock）+ /api/nf-file 回真 PDF
// 字节（viewers/pdf.js 经 nfViewerSource 票据腿取字节喂 pdf.js）；pdf.js 用
// web/vendor/pdfjs 真件。桌面 1440×900 + 手机 375×812（isMobile+hasTouch）。
//
// 运行：node tests/canvas-pdf-reading-position.spec.mjs

import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installTicketMock } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '../src/main/resources/web');
const OUT = process.env.EVIDENCE_DIR || '/tmp/canvas-pdf-reading-position';
const PORT = Number(process.env.PORT || 8261);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const readings = { viewports: {} };
function ok(name, cond, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (cond) pass++; else fail++;
}

// ── 最小 3 页 PDF 夹具（xref 偏移程序化计算，pdf.js 直接吃）─────────────────
function buildPdf(pageTexts) {
  const objs = [];
  const n = pageTexts.length;
  const kids = pageTexts.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${n} >>`;
  pageTexts.forEach((txt, i) => {
    const pageId = 3 + i * 2;
    objs[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageId + 1} 0 R /Resources << /Font << /F1 ${3 + n * 2} 0 R >> >> >>`;
  });
  pageTexts.forEach((txt, i) => {
    const stream = `BT /F1 26 Tf 72 716 Td (PDF Reading Fixture) Tj 0 -64 Td (Page ${i + 1} of ${n} - ${txt}) Tj ET`;
    objs[3 + i * 2 + 1] = { stream };
  });
  objs[3 + n * 2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let id = 1; id < objs.length; id++) {
    offsets[id] = out.length;
    const o = objs[id];
    out += (o && typeof o === 'object')
      ? `${id} 0 obj\n<< /Length ${o.stream.length} >>\nstream\n${o.stream}\nendstream\nendobj\n`
      : `${id} 0 obj\n${o}\nendobj\n`;
  }
  const xrefAt = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const PDF_A = '/tmp/mf-reading/doc-a.pdf';
const PDF_B = '/tmp/mf-reading/doc-b.pdf';
const pdfBytes = buildPdf(['alpha document body', 'beta document body', 'gamma document body']);
const DOCS = [
  { path: PDF_A, title: 'doc-a.pdf', itemType: 'pdf' },
  { path: PDF_B, title: 'doc-b.pdf', itemType: 'pdf' },
];

// ── 静态服务（真 web 树，含 vendor/pdfjs）────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
};
const server = createServer((req, res) => {
  const url = new URL(req.url, BASE);
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const b = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' });
    res.end(b);
  } catch { if (!res.headersSent) { res.writeHead(404); res.end(); } else res.end(); }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();

async function bootContext(vp, archiveRef, { mobile }) {
  const ctx = await browser.newContext({
    viewport: vp, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: mobile ? 2 : 1,
    colorScheme: 'light', locale: 'zh-CN',
  });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('nebflow_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
    localStorage.setItem('neblink_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
    // 设备作用域：canvas_scroll* 键生效前提（生产由 ticket/设备身份播种）。
    window.__NF_DEVICE_ID__ = 'spec-dev';
  });
  await ctx.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    const method = route.request().method();
    if (p === '/api/canvas-tabs') {
      if (method === 'GET') return route.fulfill({ json: archiveRef.value || { v: 2, tabs: [] } });
      if (method === 'PUT') {
        try { archiveRef.value = route.request().postDataJSON(); } catch { /* ignore */ }
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: { ok: true } });
    }
    // F1 存档走 canvasWriter 认领协议（claim 拿 role 才发 PUT）——缺这三条时
    // claim 得 {} ⇒ 永不落档 ⇒ 刷新后画布只剩默认 plugins 签（探针实证）。
    if (p === '/api/canvas-writer') return route.fulfill({ json: { role: 'writer', epoch: 1 } });
    if (p === '/api/canvas-writer/claim') return route.fulfill({ json: { role: 'writer', epoch: 1 } });
    if (p === '/api/canvas-writer/release') return route.fulfill({ json: { ok: true } });
    if (p === '/api/neblink/status') return route.fulfill({ json: { loggedIn: true, device: { id: 'dev-1', displayName: 'Kai', email: 'kai@stand.dev', githubLogin: 'kai-dev' }, peers: [] } });
    if (p === '/api/bots' && method === 'GET') return route.fulfill({ json: { bots: [] } });
    if (p === '/api/onboarding/v2') return route.fulfill({ json: { state: 'done', configured: true, profileSaved: true } });
    if (p === '/api/plugins') return route.fulfill({ json: { plugins: [], rejected: [] } });
    if (p === '/api/projects') return route.fulfill({ json: { projects: [] } });
    if (p === '/api/models') return route.fulfill({ json: { models: [] } });
    if (p === '/api/friends') return route.fulfill({ json: { friends: [], incoming: [], outgoing: [] } });
    if (p === '/api/conversations') return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  await installTicketMock(ctx);
  // PDF 字节腿：票据齐全的 /api/nf-file 才给字节（ticketGuard 同纪律）。
  await ctx.route('**/api/nf-file*', (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.get('ticket')) return route.fulfill({ status: 401, body: 'no ticket' });
    route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes });
  });
  // 归档恢复腿：刷新后 tab 记录带 device/remotePath ⇒ 字节走 remotePointer 的
  // /api/remote-file（mdImagePass.fetchRemotePointerBlob，仅 Bearer 无票据）——
  // 不答则恢复的 pane 永远停在错误占位（探针实证 len=463 无 .pdf-pages）。
  await ctx.route('**/api/remote-file*', (route) => {
    route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes });
  });
  await ctx.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'sess-1', folders: [],
    }));
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      else if (m.type === 'listDir') ws.send(JSON.stringify({ type: 'dirListing', path: m.path, entries: [] }));
      else if (m.type === 'pop.readFile' || m.type === 'readFile') {
        // 归档恢复腿（sendFileRestoreRequests）对带 device 的 tab 发 pop.readFile
        // 并等 fileContent 帧 —— 不应答则 pane 永挂「正在打开…」（探针实证）。
        // 帧形与 md 套件同构；字节面走票据链（/api/nf-file mock 应答）。
        const doc = DOCS.find((d) => d.path === m.path);
        if (doc) {
          ws.send(JSON.stringify({
            type: 'fileContent', path: m.path, absPath: m.path,
            ...(m.requestId ? { requestId: m.requestId } : {}),
            content: '', itemType: 'pdf', fileName: doc.title, size: pdfBytes.length,
          }));
        }
      }
    });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
  await page.goto(BASE + '/index.html');
  await page.waitForFunction(() => document.body.classList.contains('mobile-layer') || document.getElementById('activity-bar'), null, { timeout: 20000 });
  return { ctx, page, errors };
}

async function enterCanvas(page, mobile) {
  if (mobile) {
    await sleep(600);
    await page.evaluate(() => document.querySelector('.onboarding-overlay #ob-skip, .onboarding-overlay #ob-no')?.click());
    if (!(await page.locator('.mobile-page.live[data-page="canvas"]').count())) {
      await page.locator('#mobile-dock .dock-key[data-dock="canvas"]').click().catch(() => {});
    }
    await page.waitForSelector('.mobile-page.live[data-page="canvas"]', { timeout: 8000 });
  } else {
    await page.evaluate(async () => {
      const c = await import('/js/canvas.js');
      c.openCanvas();
    });
  }
  await sleep(400);
}

async function openPdf(page, doc) {
  await page.evaluate((d) => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', {
      detail: { id: 'file:' + d.path, itemType: d.itemType, title: d.title, absPath: d.path, pinned: true },
    }));
  }, doc);
  await page.waitForFunction((id) => {
    const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => p.dataset.tabId === id);
    const sc = pane?.querySelector('.pdf-pages');
    return !!(pane && sc && sc.scrollHeight > sc.clientHeight + 200);
  }, 'file:' + doc.path, { timeout: 30000 });
  await sleep(400);
}

const paneState = (page, tabId) => page.evaluate((id) => {
  const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => p.dataset.tabId === id);
  if (!pane) return null;
  const sc = pane.querySelector('.pdf-pages');
  return {
    active: pane.classList.contains('active'),
    top: sc ? Math.round(sc.scrollTop) : null,
    max: sc ? Math.round(sc.scrollHeight - sc.clientHeight) : null,
    pdfPos: typeof pane._pdfScrollPos === 'number' ? Math.round(pane._pdfScrollPos) : null,
    readingTop: typeof pane._mfReadingTop === 'number' ? Math.round(pane._mfReadingTop) : null,
  };
}, tabId);

async function scrollPaneTo(page, tabId, frac) {
  const target = await page.evaluate(({ id, f }) => {
    const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => p.dataset.tabId === id);
    const sc = pane?.querySelector('.pdf-pages');
    if (!sc) return null;
    const max = sc.scrollHeight - sc.clientHeight;
    const want = Math.round(max * f);
    sc.scrollTop = want;
    return { want, max };
  }, { id: tabId, f: frac });
  await sleep(900); // 250ms debounce flush + 懒渲染落定
  return target;
}

async function switchTab(page, tabId, mobile) {
  if (mobile) {
    // 小点按**文档序**分桶（navController.docTabs 过滤面板签）——索引取 DOCS
    // 打开序，与 md 套件 tapDot(0) 同口径；不探 #canvas-tab-bar（含面板签，会错位）。
    const idx = DOCS.findIndex((d) => 'file:' + d.path === tabId);
    const dots = page.locator('.mf-dots .mf-dot');
    const b = await dots.nth(idx).boundingBox();
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  } else {
    // 桌面 = setActiveTab 单点（canvas-tab-bar 点击腿的同一函数；tombstone 套件
    // 同款驱动 —— canvas-stack deck 模式下签条不可点，真实点击面在堆叠卡上）。
    await page.evaluate(async (id) => {
      const c = await import('/js/canvas.js');
      c.setActiveTab(id);
    }, tabId);
  }
  await sleep(950);
}

for (const vp of [{ width: 1440, height: 900, mobile: false }, { width: 375, height: 812, mobile: true }]) {
  const tag = `${vp.width}x${vp.height}`;
  console.log(`\n=== viewport ${tag} ===`);
  const archiveRef = { value: { v: 2, tabs: [] } };
  const { ctx, page, errors } = await bootContext(vp, archiveRef, { mobile: vp.mobile });
  const R = { steps: {} };
  readings.viewports[tag] = R;
  const idA = 'file:' + PDF_A;
  const idB = 'file:' + PDF_B;

  try {
    await enterCanvas(page, vp.mobile);
    await openPdf(page, DOCS[0]);
    await openPdf(page, DOCS[1]);
    const stateB0 = await paneState(page, idB);
    const stateA0 = await paneState(page, idA);
    R.steps.opened = { A: stateA0, B: stateB0 };
    await page.screenshot({ path: join(OUT, `pdf-01-${tag}-opened.png`) });
    // A 处于非活动签（display:none）⇒ 滚动盒几何恒 0（布局事实），只断「pane 在位
    // 且滚动盒存在」；行程判据只对活动签 B 断（渲染出行程 = scrollHeight 差）。
    ok(`P0 [${tag}] 两 PDF 页签就位 + active=B（行程在 B）+ 零 pageerror`,
      !!stateA0 && !!stateB0 && stateB0.active && !stateA0.active
      && stateA0.top === 0 && stateB0.max > 200 && errors.length === 0,
      `A.top=${stateA0 && stateA0.top} B.max=${stateB0 && stateB0.max} errors=${errors.length}`);

    // P1: B 滚到 0.4 → 切 A（A 滚到 0.7）→ 切回 B ⇒ B 恢复
    const bTarget = await scrollPaneTo(page, idB, 0.4);
    R.steps.bScrolled = { want: bTarget.want, max: bTarget.max, state: await paneState(page, idB) };
    await page.screenshot({ path: join(OUT, `pdf-02-${tag}-B-scrolled.png`) });

    await switchTab(page, idA, vp.mobile);
    const afterSwitchA = await paneState(page, idA);
    R.steps.switchToA = afterSwitchA;
    ok(`N1 [${tag}] 切到 A：active 真换签；未滚过的 A 起始读数为 0（负控）`,
      afterSwitchA.active && afterSwitchA.top === 0, `A.top=${afterSwitchA.top} pdfPos=${afterSwitchA.pdfPos}`);

    const aTarget = await scrollPaneTo(page, idA, 0.7);
    R.steps.aScrolled = { want: aTarget.want, max: aTarget.max, state: await paneState(page, idA) };

    await switchTab(page, idB, vp.mobile);
    await sleep(400);
    const backB = await paneState(page, idB);
    R.steps.backB = backB;
    await page.screenshot({ path: join(OUT, `pdf-03-${tag}-B-restored.png`) });
    ok(`P1 [${tag}] 切回 B ⇒ 阅读位置恢复（读数 == 切走前 ${bTarget.want}，±8px）`,
      Math.abs(backB.top - bTarget.want) <= 8, `B.top=${backB.top} want=${bTarget.want} pdfPos=${backB.pdfPos}`);

    await switchTab(page, idA, vp.mobile);
    await sleep(400);
    const backA = await paneState(page, idA);
    R.steps.backA = backA;
    ok(`P1b [${tag}] 再切到 A ⇒ A 恢复自己的位置（读数 == 切走前 ${aTarget.want}，±8px）`,
      Math.abs(backA.top - aTarget.want) <= 8, `A.top=${backA.top} want=${aTarget.want}`);

    // P2: 刷新 → 归档恢复 → 活动签 B 还位；切 A ⇒ A 还位
    await switchTab(page, idB, vp.mobile);
    const beforeReload = await paneState(page, idB);
    R.steps.beforeReload = beforeReload;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await sleep(1500);
    await enterCanvas(page, vp.mobile);
    // 诊断转储：刷新 + 进 canvas 后的签/pane 实况（定位 P2 等待超时的真实面）
    R.steps.afterReloadProbe = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('#canvas-tab-bar .canvas-tab')].map((t) => ({
        id: t.dataset.tabId, active: t.classList.contains('active'),
      }));
      const panes = [...document.querySelectorAll('.canvas-tab-pane')].map((p) => ({
        id: p.dataset.tabId, hidden: p.hidden, disp: getComputedStyle(p).display,
        len: (p.innerHTML || '').length, hasPdf: !!p.querySelector('.pdf-pages'),
        html: (p.innerHTML || '').slice(0, 600),
      }));
      return {
        tabs, panes,
        canvasVisible: !!document.querySelector('#canvas-tab-bar'),
        pageerrors: (window.__pageErrors || []).length,
      };
    }).catch((e) => ({ probeError: String(e) }));
    if (R.steps.afterReloadProbe && R.steps.afterReloadProbe.probeError) {
      console.log('[probe-error]', R.steps.afterReloadProbe.probeError);
    }
    await page.waitForFunction((id) => {
      const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => p.dataset.tabId === id);
      const sc = pane?.querySelector('.pdf-pages');
      return !!(pane && sc && sc.scrollHeight > sc.clientHeight + 200);
    }, idB, { timeout: 30000 });
    await sleep(2500); // attachReadingPosition ResizeObserver 随布局增长还位
    const afterReloadB = await paneState(page, idB);
    R.steps.afterReloadB = afterReloadB;
    await page.screenshot({ path: join(OUT, `pdf-04-${tag}-reload-B.png`) });
    ok(`P2 [${tag}] 刷新后活动签 B 阅读位置恢复（读数 == 刷新前 ${beforeReload.top}，±14px）`,
      afterReloadB.active && Math.abs(afterReloadB.top - beforeReload.top) <= 14,
      `B.top=${afterReloadB.top} want=${beforeReload.top}`);

    await switchTab(page, idA, vp.mobile);
    await page.waitForFunction((id) => {
      const pane = [...document.querySelectorAll('.canvas-tab-pane')].find((p) => p.dataset.tabId === id);
      const sc = pane?.querySelector('.pdf-pages');
      return !!(pane && sc && sc.scrollHeight > sc.clientHeight + 200);
    }, idA, { timeout: 30000 });
    await sleep(2500);
    const afterReloadA = await paneState(page, idA);
    R.steps.afterReloadA = afterReloadA;
    ok(`P2b [${tag}] 刷新后切到 A ⇒ A 也恢复（读数 == 刷新前 ${aTarget.want}，±14px）`,
      Math.abs(afterReloadA.top - aTarget.want) <= 14, `A.top=${afterReloadA.top} want=${aTarget.want}`);

    // R6: 阅读位落盘在 canvas_scroll* 本地记录
    const scrollKeys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('canvas_scroll')));
    R.steps.scrollKeys = scrollKeys;
    ok(`R6 [${tag}] 阅读位落盘在 canvas_scroll* 本地记录`, scrollKeys.length >= 2, `keys=${JSON.stringify(scrollKeys)}`);
    ok(`R0-end [${tag}] 全程零 pageerror`, errors.length === 0, `errors=${JSON.stringify(errors)}`);
  } catch (e) {
    fail++;
    console.log(`FATAL [${tag}] ${e.stack || e}`);
  } finally {
    await ctx.close().catch(() => {});
  }
}

writeFileSync(join(OUT, 'pdf-reading-position-readings.json'), JSON.stringify(readings, null, 2));
console.log(`\ncanvas-pdf-reading-position: ${pass} PASS / ${fail} FAIL`);
console.log(`EVIDENCE → ${OUT}`);
await browser.close();
await new Promise((r) => server.close(r));
process.exit(fail ? 1 : 0);
