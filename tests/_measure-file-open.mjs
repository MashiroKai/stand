// _measure-file-open.mjs — Canvas 文件打开链分段计时器（perf/file-open-rust-20261222）。
//
// 目的：把「点击文件 → 内容挂载」拆成可复核的毫秒分段（冷/热各档），为
// 打开文件慢的定位与优化供数。只读测量：对被测实例只做正常打开会做的
// 事（铸票 + 取件 + 页面渲染），不改任何实例状态。
//
// 三档测量：
//   · server 腿（node fetch，无浏览器）：POST /api/nf-ticket + GET /api/nf-file
//     的毫秒数；MFO_TOUCH=1 时先 touch 文件副本改 mtime ⇒ 下一次铸票走服务端
//     整件 SHA-256 重算（冷哈希腿）。
//   · browser 腿（playwright，真实 UI 链）：workspace-open-item 派发 →
//     WS pop.readFile → fileContent 帧 → 铸票 → 取件 → mammoth 沙箱 →
//     .word-paper 挂载，逐段打点。
//   · live 腿（MFO_LIVE_BASE + MFO_LIVE_HOME）：对真实例只跑 server 腿
//     （铸票+取件各毫秒数），不做浏览器自动化（不打扰真实会话）。
//
// 运行：
//   MFO_BASE=http://127.0.0.1:8299 MFO_HOME=<scratch-home> MFO_DOCX=<docx> \
//     node tests/_measure-file-open.mjs
//   MFO_MODE=server|browser|both（缺省 both）
//   MFO_OUT=<json 落盘路径>（缺省 .stand/tmp/perf-file-open-20261222/evidence/）
//
// 纪律：auth.json 只在进程内读，token 不打印、不落盘、不进日志（凭据铁律）。

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const BASE = process.env.MFO_BASE || 'http://127.0.0.1:8299';
const HOME = process.env.MFO_HOME || '';
const DOCX = process.env.MFO_DOCX || '';
const MODE = process.env.MFO_MODE || 'both';
const TOUCH = process.env.MFO_TOUCH === '1';
const RUNS = Number(process.env.MFO_RUNS || '0'); // >0 时追加 page-reload 热开轮
const OUT = process.env.MFO_OUT ||
  join(ROOT, '.stand', 'tmp', 'perf-file-open-20261222', 'evidence', 'file-open-measure.json');
const LIVE_BASE = process.env.MFO_LIVE_BASE || '';
const LIVE_HOME = process.env.MFO_LIVE_HOME || '';
const LIVE_DOCX = process.env.MFO_LIVE_DOCX || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowMs = () => Number(process.hrtime.bigint() / 1000000n);

/** 读 home 的 auth.json 取 token（进程内用，绝不打印）。 */
function readToken(home) {
  if (!home) return '';
  try {
    const raw = readFileSync(join(home, 'auth.json'), 'utf8').trim();
    try {
      const j = JSON.parse(raw);
      return typeof j === 'string' ? j : (j.token || j.gatewayToken || raw);
    } catch { return raw; }
  } catch { return ''; }
}

const report = { at: new Date().toISOString(), base: BASE, live: LIVE_BASE || null, server: {}, browser: [], liveServer: {} };

/* ── server 腿 ──────────────────────────────────────────────────────────── */

async function mintOnce(token, path) {
  const t0 = nowMs();
  const r = await fetch(BASE + '/api/nf-ticket', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ paths: [path] }),
  });
  const j = await r.json().catch(() => ({}));
  const mintMs = nowMs() - t0;
  const tk = j && j.tickets && j.tickets[path] && j.tickets[path].t;
  return { status: r.status, mintMs, ticket: tk || '', cid: (j && j.tickets && j.tickets[path] && j.tickets[path].cid) || '', rejected: (j && j.rejected) || [] };
}

async function fetchOnce(token, path, ticket) {
  const t0 = nowMs();
  const r = await fetch(BASE + '/api/nf-file?path=' + encodeURIComponent(path) + '&ticket=' + encodeURIComponent(ticket), {
    headers: { Authorization: 'Bearer ' + token },
  });
  const ab = await r.arrayBuffer();
  return { status: r.status, fetchMs: nowMs() - t0, bytes: ab.byteLength };
}

async function serverLegs(label, base, home, docx, touchBefore) {
  const token = readToken(home);
  if (!token) { console.log(`  [${label}] 无 auth.json token，跳过`); return null; }
  const prevBase = BASE;
  try {
    if (base !== prevBase) throw new Error('serverLegs 用全局 BASE（见 fetchOnce/mintOnce）');
    if (touchBefore) { const m = utimesSync(docx, new Date(), new Date()); void m; }
    const mint = await mintOnce(token, docx);
    if (!mint.ticket) { console.log(`  [${label}] mint 无票 status=${mint.status} rejected=${JSON.stringify(mint.rejected).slice(0, 200)}`); return { mint }; }
    const f1 = await fetchOnce(token, docx, mint.ticket);
    const f2 = await fetchOnce(token, docx, mint.ticket); // 同票二读
    const mint2 = await mintOnce(token, docx);            // 热铸票（mtime 未变 ⇒ 命中 memo）
    console.log(`  [${label}] mint(cold) = ${mint.mintMs}ms (HTTP ${mint.status}${mint.cid ? ', cid 有' : ', cid 无'}) | fetch#1 = ${f1.fetchMs}ms (${f1.bytes}B) | fetch#2 = ${f2.fetchMs}ms | mint(hot) = ${mint2.mintMs}ms`);
    return { mint, f1, f2, mint2 };
  } finally { void prevBase; }
}

/* ── browser 腿 ─────────────────────────────────────────────────────────── */

const INSTRUMENT = () => {
  /** @type {{ marks: Array<[string, number]>, ws: Array<{url: string, t: number, events: Array<[string, number, string]>}> }} */
  const w = /** @type {any} */ (window);
  w.__mfo = { marks: [], ws: [] };
  const M = (n) => { try { performance.mark('mfo:' + n); w.__mfo.marks.push([n, Math.round(performance.now())]); } catch { /* 读数面禁抛 */ } };
  w.__mfoMark = M;
  // WS 帧打点：pop.readFile 发出 / fileContent 应答帧到达；WS 实例生命周期全记。
  const OrigWS = window.WebSocket;
  window.WebSocket = class extends OrigWS {
    constructor(...a) {
      super(...a);
      const rec = { url: String(a[0] || ''), t: Math.round(performance.now()), events: [] };
      w.__mfo.ws.push(rec);
      const ev = (n, x) => rec.events.push([n, Math.round(performance.now()), x || '']);
      this.addEventListener('open', () => ev('open'));
      this.addEventListener('error', () => ev('error'));
      this.addEventListener('close', (e) => ev('close', `code=${e && e.code} clean=${e && e.wasClean}`));
      this.addEventListener('message', (e) => {
        try {
          const d = typeof e.data === 'string' ? e.data : '';
          if (d.includes('"fileContent"')) M('ws:fileContent frame');
        } catch { /* ignore */ }
      });
      const origSend = this.send.bind(this);
      this.send = (d) => {
        try { if (typeof d === 'string' && d.includes('pop.readFile')) M('ws:pop.readFile sent'); } catch { /* ignore */ }
        return origSend(d);
      };
    }
  };
  window.addEventListener('workspace-open-item', () => M('ui:open dispatched'), { capture: true });
  const of = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const tag =
      url.includes('/api/nf-ticket') ? 'nf-ticket' :
      url.includes('/api/nf-file') ? 'nf-file' :
      url.includes('/api/nf-authcheck') ? 'nf-authcheck' :
      url.includes('console-ticket') ? 'console-ticket' :
      url.includes('/api/office-open-apps') ? 'office-open-apps' :
      url.includes('/vendor/mammoth') ? 'mammoth.js' : '';
    if (tag) M('net:' + tag + ' start');
    const t0 = performance.now();
    try {
      const res = await of(input, init);
      if (tag) M(`net:${tag} end ${Math.round(performance.now() - t0)}ms ${res.status}`);
      return res;
    } catch (e) {
      if (tag) M('net:' + tag + ' FAIL');
      throw e;
    }
  };
  // pane 生命周期打点：docx viewer 自有「加载 Word 文档中…」面、mammoth 沙箱 iframe、真容 .word-paper。
  const seen = new Set();
  const mo = new MutationObserver(() => {
    try {
      const pane = document.querySelector('.canvas-tab-pane.active');
      if (!pane) return;
      if (!seen.has('progress') && pane.querySelector('[data-nf-progress]')) { seen.add('progress'); M('ui:progress mounted'); }
      if (!seen.has('docxLoading') && /加载 Word 文档中/.test(pane.textContent || '')) { seen.add('docxLoading'); M('ui:docx viewer loading face'); }
      if (!seen.has('paper') && pane.querySelector('.word-paper')) { seen.add('paper'); M('ui:word-paper mounted'); }
    } catch { /* ignore */ }
  });
  const arm = setInterval(() => {
    const pane = document.querySelector('.canvas-tab-pane.active');
    if (pane) { mo.observe(pane, { childList: true, subtree: true }); clearInterval(arm); }
  }, 40);
  setTimeout(() => { clearInterval(arm); mo.disconnect(); }, 60000);
};

async function closeActiveTab(page) {
  await page.evaluate(() => {
    const tabs = document.querySelectorAll('.canvas-tab .canvas-tab-close, .canvas-tab-close');
    const el = /** @type {HTMLElement|null} */ (tabs[tabs.length - 1] || null);
    if (el) el.click();
  }).catch(() => {});
  await sleep(250);
}

async function openDocx(page, docx) {
  await page.evaluate((abs) => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', {
      detail: { id: 'file:' + abs, itemType: '', content: '', absPath: abs, size: 0, title: abs.split(/[\\/]/).pop() },
    }));
  }, docx);
}

async function collectRun(page) {
  const data = await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    const marks = (w.__mfo && w.__mfo.marks) ? w.__mfo.marks.slice() : [];
    if (w.__mfo) w.__mfo.marks = [];
    const ws = (w.__mfo && w.__mfo.ws) ? JSON.parse(JSON.stringify(w.__mfo.ws)) : [];
    const res = performance.getEntriesByType('resource')
      .filter((e) => /mammoth|nf-ticket|nf-file|office-open-apps|fileViewers|viewers\//.test(e.name))
      .map((e) => [e.name.split('/').pop().split('?')[0], Math.round(e.startTime), Math.round(e.duration)]);
    performance.clearResourceTimings();
    return { marks, ws, res };
  });
  return data;
}

async function browserLegs(docx) {
  const token = readToken(HOME);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript((tok) => {
    localStorage.setItem('nebflow_token', tok); localStorage.setItem('neblink_token', tok);
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
  }, token);
  await ctx.addInitScript(`(${INSTRUMENT.toString()})()`);
  const page = await ctx.newPage();
  page.setDefaultTimeout(60000);
  // 诊断面（MFO_DIAG=1）：console + 浏览器侧网络事件（独立于页内钩子，对表用）。
  const t0 = Date.now();
  const rel = () => `+${((Date.now() - t0) / 1000).toFixed(2)}s`;
  if (process.env.MFO_DIAG === '1') {
    page.on('console', (m) => console.log(`  [console ${rel()}] ${m.type()}: ${m.text().slice(0, 220)}`));
    page.on('request', (r) => {
      const u = r.url();
      if (!u.startsWith(BASE) || /\.(png|svg|woff2?|css)/.test(u)) return;
      console.log(`  [req ${rel()}] ${r.method()} ${u.slice(BASE.length).slice(0, 90)}`);
    });
    page.on('response', (r) => {
      const u = r.url();
      if (!u.startsWith(BASE) || /\.(png|svg|woff2?|css)/.test(u)) return;
      console.log(`  [res ${rel()}] ${r.status()} ${u.slice(BASE.length).slice(0, 90)}`);
    });
    page.on('websocket', (ws) => {
      console.log(`  [ws ${rel()}] open(srv) ${ws.url()}`);
      ws.on('close', () => console.log(`  [ws ${rel()}] close(srv) ${ws.url()}`));
    });
  }
  const bootT0 = nowMs();
  await page.goto(BASE + '/');
  await page.waitForSelector('#activity-bar', { timeout: 30000 });
  await page.evaluate(() => { document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove()); });
  await sleep(400);
  const bootMs = nowMs() - bootT0;
  console.log(`  [browser] 页面就绪（含首屏引导）= ${bootMs}ms`);

  const run = async (label) => {
    const seen = await page.evaluate(() => (/** @type {any} */ (window)).__mfo ? (/** @type {any} */ (window)).__mfo.marks.length : -1);
    await openDocx(page, docx);
    let ok = true;
    const t1 = nowMs();
    try {
      await page.waitForFunction(() => {
        const pane = document.querySelector('.canvas-tab-pane.active');
        return pane && pane.querySelector('.word-paper');
      }, null, { timeout: 45000 });
    } catch { ok = false; }
    const totalMs = nowMs() - t1;
    const data = await collectRun(page);
    console.log(`  [browser:${label}] 打开 → .word-paper = ${totalMs}ms ${ok ? '' : '(超时未挂载)'}`);
    for (const [n, t] of data.marks) console.log(`      +${String(t).padStart(6)}ms  ${n}`);
    for (const w of data.ws) {
      console.log(`      ws ${w.url.slice(0, 60)} t=${w.t}ms events=${w.events.map((e) => e[0] + '@' + e[1] + (e[2] ? '(' + e[2] + ')' : '')).join(',')}`);
    }
    for (const [n, st, du] of data.res) console.log(`      res ${n} start=${st}ms dur=${du}ms`);
    report.browser.push({ label, ok, totalMs, marks: data.marks, resources: data.res });
    return ok;
  };

  await run('cold-首次(全新浏览器档案)');
  await closeActiveTab(page);
  await run('hot-页内重开(账本+模块已热)');
  await page.reload({ waitUntil: 'load' });
  await page.evaluate(() => { document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove()); });
  await sleep(400);
  await run('warm-刷新后重开(HTTP缓存+持久账本)');
  if (RUNS > 0) {
    for (let i = 0; i < RUNS; i++) { await closeActiveTab(page); await run('hot-extra-' + (i + 1)); }
  }
  await browser.close();
}

/* ── 主流程 ─────────────────────────────────────────────────────────────── */

if (!DOCX) { console.error('MFO_DOCX 未设置'); process.exit(2); }
mkdirSync(dirname(OUT), { recursive: true });

if ((MODE === 'server' || MODE === 'both') && BASE && HOME) {
  console.log('== server 腿（scratch 实例 ' + BASE + '） ==');
  report.server.scratch = await serverLegs('scratch', BASE, HOME, DOCX, TOUCH);
}

if (MODE === 'browser' || MODE === 'both') {
  console.log('== browser 腿（真实 UI 链） ==');
  await browserLegs(DOCX);
}

if (LIVE_BASE && LIVE_HOME && LIVE_DOCX) {
  console.log('== live 腿（真实例 ' + LIVE_BASE + '，仅 server 腿） ==');
  const token = readToken(LIVE_HOME);
  if (!token) console.log('  [live] 无 auth.json token，跳过');
  else {
    const liveMint = async (path) => {
        const t0 = nowMs();
        const r = await fetch(LIVE_BASE + '/api/nf-ticket', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ paths: [path] }),
        });
        const j = await r.json().catch(() => ({}));
        return { status: r.status, mintMs: nowMs() - t0, ticket: (j && j.tickets && j.tickets[path] && j.tickets[path].t) || '', cid: (j && j.tickets && j.tickets[path] && j.tickets[path].cid) || '', rejected: (j && j.rejected) || [] };
      };
      const liveFetch = async (path, ticket) => {
        const t0 = nowMs();
        const r = await fetch(LIVE_BASE + '/api/nf-file?path=' + encodeURIComponent(path) + '&ticket=' + encodeURIComponent(ticket), { headers: { Authorization: 'Bearer ' + token } });
        const ab = await r.arrayBuffer();
        return { status: r.status, fetchMs: nowMs() - t0, bytes: ab.byteLength };
      };
      const m1 = await liveMint(LIVE_DOCX);
      const f1 = m1.ticket ? await liveFetch(LIVE_DOCX, m1.ticket) : null;
      const f2 = m1.ticket ? await liveFetch(LIVE_DOCX, m1.ticket) : null;
      const m2 = await liveMint(LIVE_DOCX);
      console.log(`  [live] mint(cold) = ${m1.mintMs}ms (HTTP ${m1.status}${m1.cid ? ', cid 有' : ', cid 无'}) | fetch#1 = ${f1 ? f1.fetchMs + 'ms (' + f1.bytes + 'B)' : '无票'} | fetch#2 = ${f2 ? f2.fetchMs + 'ms' : '-'} | mint(hot) = ${m2.mintMs}ms`);
      if (m1.rejected && m1.rejected.length) console.log('  [live] rejected =', JSON.stringify(m1.rejected).slice(0, 200));
      report.liveServer = { mint1: { ms: m1.mintMs, status: m1.status, hasCid: !!m1.cid }, f1, f2, mint2: { ms: m2.mintMs } };
    }
  }

writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log('\n[evidence] ' + OUT);
