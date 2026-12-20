#!/usr/bin/env node
// reply-md-image-load-fail.spec.mjs — #5381 回复（聊天消息气泡）里嵌入的本地绝对路径图片
// 报「图片加载失败 / 读不到这张图（路径无效或无权限）」（作者 2026-12-18 21:44 报）；
// 2026-12-20 同症状复发（S4 追加，作者报「图文并茂里嵌入的图片突然会失效」）。
//
// 被测真实链路（真实 web 树 + 真模块图 + 真聊天历史渲染 + WS 帧桩）：
//   WS historyPage → persistence 恢复历史 → #chat .row.ai > .bubble.ai →
//   renderMarkdownWithMath → enhanceChatMarkdownImages（chatMdImages.js）→
//   mdImagePass.resolveRelativeImages（Pass1 摘 src / Pass2 批量铸票 /
//   Pass3 nfViewerUrl）→ nfFileCache.nfViewerSource（`__CROSS_DEVICE_CACHE__`
//   开启时走 **P1 分支**：/api/nf-cache/describe → freshMeta 重铸 → /api/nf-obj）
//   → <img src=blob:>；失败 → mdImgFail（①′ 401/403 自愈 → ② 级联 → ③ 占位）。
//
// 钉住的契约（每条都对应 2026-12-18 生产取证的一个事实）：
//   S0 基线（健康）：作者那条回复的两枚绝对路径图（D:/stand-data/projects/PsCube/
//      .stand/docs/assets/pscube_neutron_coverage_20261218/fig1_…png / fig2_…png）
//      经 P1 分支真出图；路径形态**原样**进 /api/nf-ticket 与 /api/nf-cache/describe；
//      **对照路径**（同目录缺失文件 → 404 占位「文件不存在（HTTP 404）」；相对路径
//      → 无文档上下文占位、零网络）行为不变。
//   S1 回复图 + 瞬态铸票 401（P1 freshMeta 重铸那一轮 401 一次后恢复）：两枚图最终
//      都真出图，零终局失败占位（绝不落到「读不到这张图（路径无效或无权限）」）。
//   S2 nfViewerSource P1 分支 401 自愈（灯箱/附件腿无 <img> onerror 兜底，只能靠
//      取数腿自己重铸）：freshMeta 铸票 401（退避窗内无票 URL）⇒ P1 分支必须像
//      非 P1 分支一样 **reMint 恰一次重试**，返回 blob 而不是抛 HTTP 401。
//      负控：去掉 P1 分支的 401/403 重试（BREAK=1）⇒ 本站在 throw 上必红。
//   S3 终局占位诊断（mdImgFail ①′ 回填 nfMdErr）：无票 URL 失败（ds.nfMdErr 为空）
//      ⇒ 探到 401 后回填；重铸持续 401 至 rerolls 耗尽 ⇒ 占位必须报
//      「未取得读取凭据（HTTP 401）」而**不是**「读不到这张图（路径无效或无权限）」，
//      且 401 已诊断后不再每轮重试白探一次（探测请求有界）。
//   S4 终局 status-0 占位的**最后一击自愈**（md-embed-image-load 批 2026-12-20 ·
//      作者报「图文并茂里嵌入的图片突然会失效」，生产 relay 日志实证：手机隧道
//      瞬断窗内 8 图末位 fig5_channel_cost.png 的失败级联零追加请求、零 HTTP 诊断
//      ⇒ 占位冻结）：网络级失败（abort，无状态码）耗尽既有级联 ⇒ 占位落位（文案
//      改为如实的「图片传输未完成…自动重试一次」）；延迟窗后重铸新票 ⇒ **原 <img>
//      节点**换回占位处并真出图；有界（每图恰一次，nfMdLastResort）。确定性拒
//      （404/415）不排程。负控 BREAK=1：摘 scheduleTerminalHeal ⇒ 占位必须停死。
//
// 运行：node tests/reply-md-image-load-fail.spec.mjs
// 负控：BREAK=1 node tests/reply-md-image-load-fail.spec.mjs
// 可选 env：SHOTS_DIR=<dir>

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const WEB_DIR = resolve(ROOT, 'src/main/resources/web');
const BREAK = process.env.BREAK === '1';
const SHOTS_DIR = process.env.SHOTS_DIR || join(ROOT, '.nebflow', 'evidence', '20261218_reply-md-image-load-fail', BREAK ? 'break' : 'fixed');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 作者回复里的原路径形态（正斜杠、盘符 D:、`.stand/docs/assets` 段）——逐字钉住。 */
const TARGET_DIR = 'D:/stand-data/projects/PsCube/.stand/docs/assets/pscube_neutron_coverage_20261218';
const P1 = `${TARGET_DIR}/fig1_energy_coverage_benchmark.png`;
const P2 = `${TARGET_DIR}/fig2_band_sensitivity.png`;
const MISSING = `${TARGET_DIR}/fig_missing_control_20261218.png`; // 对照路径 1：同目录、文件不存在
const REL = 'assets/pscube_neutron_coverage_20261218/fig3_accuracy_status.png'; // 对照路径 2：相对路径（聊天无 docPath）

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const CID_P1 = '11111111222222223333333344444444';
const CID_P2 = 'aaaaaaaabbbbbbbbccccccccdddddddd';
const SHA_P1 = CID_P1 + CID_P1;
const SHA_P2 = CID_P2 + CID_P2;
const cidOf = (p) => (p === P1 ? CID_P1 : p === P2 ? CID_P2 : '');
const shaOf = (p) => (p === P1 ? SHA_P1 : p === P2 ? SHA_P2 : '');
const DEAD_LOCAL_PORT = 62999; // 回环 B 引擎探测一律 abort（不起真实连接、不碰生产 6138）

const REPLY_MD = [
  '## 图 1：我们不是“所有能量都同样擅长”',
  '',
  `![PsCube 中子能量覆盖、外部探测器能区与 B0/S14160 本征效率曲线](${P1})`,
  '',
  '## 图 2：剂量大多落在“可测区”',
  '',
  `![GCR、SEP2000、SEP1972 的 0.25-dex 分能段剂量份额及效率分级](${P2})`,
  '',
  '## 对照路径 1（同目录缺失文件）',
  '',
  `![缺失对照](${MISSING})`,
  '',
  '## 对照路径 2（相对路径，聊天无文档上下文）',
  '',
  `![相对路径对照](${REL})`,
].join('\n');
const T0 = Date.parse('2026-12-18T21:39:42+08:00');
const HISTORY = [
  { type: 'user', text: '把三张图直接贴在回复里', timestamp: T0 - 60000 },
  { type: 'ai', text: REPLY_MD, timestamp: T0, durationMs: 1600, model: 'mock-model' },
];
const PLAIN_HISTORY = [
  { type: 'user', text: '无图的普通消息', timestamp: T0 - 60000 },
  { type: 'ai', text: '好的。', timestamp: T0 },
];

let failed = 0;
function ok(cond, label, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  — ' + extra : ''}`);
  if (!cond) failed++;
}

/* ─────────────── 真 web/ 树静态服务（同 _chat-face-harness，另加 /api 兜底 {}） ─────────────── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
};
function startWebServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    // harness 纪律：/sw.js 一律 404（SW 活体化会绕过 page.route mock）。
    if (p === '/sw.js') { res.writeHead(404); res.end('nf'); return; }
    if (p.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (p === '/api/sessions') {
        res.end(JSON.stringify({ sessions: [{ id: 'sess-5381', name: 'root', agentName: 'Nebula' }], activeId: 'sess-5381' }));
      } else {
        res.end('{}');
      }
      return;
    }
    const file = normalize(join(WEB_DIR, p));
    if (file !== WEB_DIR && !file.startsWith(WEB_DIR + sep)) { res.writeHead(403); res.end('forbidden'); return; }
    try {
      let body = readFileSync(file);
      if (BREAK && p === '/js/nfFileCache.js') {
        // 负控：把 P1 分支的 401/403 自愈循环改死（只留第一击 fetch 直抛/出循环）。
        const src = body.toString('utf8');
        const anchor = 'let fetched = null;\n        for (let attempt = 0; attempt < 2; attempt++) {';
        if (src.split(anchor).length !== 2) throw new Error('BREAK anchor not found — 控制组不可信');
        body = Buffer.from(src.replace(anchor, 'let fetched = null;\n        for (let attempt = 0; attempt < 1; attempt++) {'));
      }
      if (BREAK && p === '/js/mdImagePass.js') {
        // S4 负控：摘掉终局占位的最后一击自愈腿（③ 的排程两行一起摘，避免悬空引用）⇒
        // status-0 终局必须**停死在占位**；若仍自愈则判据不可信。
        const src = body.toString('utf8');
        const anchor = 'const box = showMdImageFailure(img);\n  scheduleTerminalHeal(img, box);';
        if (src.split(anchor).length !== 2) throw new Error('BREAK anchor(mdImagePass) not found — 控制组不可信');
        body = Buffer.from(src.replace(anchor, 'showMdImageFailure(img);'));
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch (e) {
      if (!res.headersSent) { res.writeHead(404); res.end('not found'); }
    }
  });
  return new Promise((resolveP, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      resolveP({ server, port: server.address().port });
    });
  });
}

/* ─────────────── 端点替身（语义照服务端：无票 401 / 票不认 403+reason / 有效 200） ─────────────── */
async function installMocks(page, cfg = {}) {
  const state = {
    cidMode: cfg.cidMode || 'with', // 'with' = 铸票带 cid；'none' = 铸票 cid=null（大件/不可读诚实降级形态）
    failMintAt: Array.isArray(cfg.failMintAt) ? cfg.failMintAt.slice() : [], // 第 N 发 POST nf-ticket（1 起）回 401
    staleMintIndices: Array.isArray(cfg.staleMintIndices) ? cfg.staleMintIndices.slice() : [], // 第 N 发发出的票是「废票」（端点不认 ⇒ 403 invalid-ticket）
    ticketFailAlways: !!cfg.ticketFailAlways,
    failNfFilePerPath: Number(cfg.failNfFilePerPath || 0), // 每条路径的前 N 发 GET /api/nf-file 一律 abort（网络级失败，无状态码）
    nfFileFailsByPath: new Map(),
    seq: 0,
    validTickets: new Set(),
    mints: [], describes: [], nfFiles: [], objs: [],
  };
  const mintResp = (paths, stale) => {
    const tickets = {};
    const rejected = [];
    for (const p of paths) {
      if (p === MISSING || (p !== P1 && p !== P2)) {
        rejected.push({ path: p, reason: 'not-found' });
        continue;
      }
      const t = `tk-${++state.seq}`;
      if (!stale) state.validTickets.add(t);
      tickets[p] = {
        t, exp: Date.now() + 1800000, uses: -1, size: PNG.length,
        cid: state.cidMode === 'with' ? cidOf(p) : null,
        sha256: shaOf(p), authorityId: 'auth-1', accountSub: 'acct-1',
        resourceId: p.replace(/\//g, '\\'),
      };
    }
    return { tickets, rejected };
  };

  await page.route('**/api/nf-ticket*', async (route) => {
    let paths = [];
    try { paths = JSON.parse(route.request().postData() || '{}').paths || []; } catch { paths = []; }
    paths = Array.isArray(paths) ? paths : [];
    state.mints.push({ paths: paths.slice(), at: Date.now() });
    const mintIdx = state.mints.length;
    if (state.ticketFailAlways || state.failMintAt.includes(mintIdx)) {
      return route.fulfill({ status: 401, contentType: 'text/plain', body: 'mock mint 401' });
    }
    return route.fulfill({ json: mintResp(paths, state.staleMintIndices.includes(mintIdx)) });
  });

  await page.route('**/api/nf-cache/describe', async (route) => {
    let items = [];
    try { items = JSON.parse(route.request().postData() || '{}').items || []; } catch { items = []; }
    items = Array.isArray(items) ? items : [];
    state.describes.push({ items: items.slice(), at: Date.now() });
    const out = items.map((it) => {
      const p = String(it.path || '');
      if (p !== P1 && p !== P2) return { allowed: false, path: p, reason: 'not-found' };
      return {
        allowed: true, path: p, size: PNG.length, mtimeMs: 1700000000000,
        sha256: shaOf(p), cid: state.cidMode === 'with' ? cidOf(p) : null,
        representation: it.width ? `thumb:w=${it.width}` : 'full',
        authorityId: 'auth-1', accountSub: 'acct-1', resourceId: p.replace(/\//g, '\\'),
      };
    });
    return route.fulfill({ json: { authorityId: 'auth-1', accountSub: 'acct-1', items: out } });
  });

  await page.route('**/api/nf-obj/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const cid = decodeURIComponent(pathname.split('/')[3] || '');
    state.objs.push({ cid, pathname });
    if (cid === CID_P1 || cid === CID_P2) {
      return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Cache-Control': 'no-store' }, body: PNG });
    }
    return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
  });

  await page.route('**/api/nf-file**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.searchParams.get('path') || '';
    const tk = url.searchParams.get('ticket') || '';
    const rec = { path: p, hasTicket: !!tk, ticket: tk, status: 0 };
    if ((state.nfFileFailsByPath.get(p) || 0) < state.failNfFilePerPath) {
      // S4 负相：网络级失败（abort ⇒ fetch/加载拿不到任何状态码）——生产隧道瞬断窗形态。
      // 按路径计预算：P1/P2 各自的失败级联互不挤占，自愈时点确定。
      state.nfFileFailsByPath.set(p, (state.nfFileFailsByPath.get(p) || 0) + 1);
      state.nfFiles.push({ ...rec, aborted: true });
      return route.abort();
    }
    if (!tk) {
      rec.status = 401;
      state.nfFiles.push(rec);
      return route.fulfill({ status: 401, contentType: 'text/plain', headers: { 'Cache-Control': 'no-store' }, body: "Missing 'ticket' parameter" });
    }
    if (!state.validTickets.has(tk)) {
      rec.status = 403;
      state.nfFiles.push(rec);
      return route.fulfill({
        status: 403, contentType: 'text/plain',
        headers: { 'Cache-Control': 'no-store', 'X-Nf-Reason': 'invalid-ticket' }, body: 'ticket rejected',
      });
    }
    rec.status = 200;
    state.nfFiles.push(rec);
    return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Cache-Control': 'no-store' }, body: PNG });
  });

  // 回环 B 引擎探测一律 abort ⇒ P1 分支的本地引擎读不命中，走 A 取数腿（真生产取证同形）。
  await page.route(`http://127.0.0.1:${DEAD_LOCAL_PORT}/**`, (route) => route.abort());
  return state;
}

/** 真聊天页启动（真 web 树静态服务 + WS 帧桩 + 端点替身）。 */
async function openChat(browser, cfg = {}) {
  const { server, port } = await startWebServer();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  page.once('close', () => { server.closeAllConnections?.(); server.close(); });
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(String(m.text()).slice(0, 300)); });
  // 生产页头注入的跨设备缓存开关 + 本机回环端口（裸静态树手动补，同 _chat-face-harness）。
  // playwright addInitScript 只带一个参数 ⇒ 打包成单对象。
  const initPayload = { localPort: DEAD_LOCAL_PORT, healMs: cfg.terminalHealMs == null ? null : Number(cfg.terminalHealMs) };
  await page.addInitScript((p) => {
    window.__ASSET_CDN__ = { enabled: false, base: '', localPort: p.localPort };
    window.__CROSS_DEVICE_CACHE__ = { privateFileCacheEnabled: true, messageCacheEnabled: false };
    if (p.healMs != null) window.__NF_MD_TERMINAL_HEAL_MS = p.healMs; // S4 测试 seam：终局自愈延迟
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  }, initPayload);
  const state = await installMocks(page, cfg);
  const history = cfg.history || HISTORY;
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList', sessions: [{ id: 'sess-5381', name: 'root', agentName: 'Nebula' }], folders: [], activeId: 'sess-5381',
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') {
        ws.send(JSON.stringify({
          type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId, messages: history,
          hasMore: false, offset: 0, total: history.length,
        }));
      }
    });
  });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.waitForSelector('#input-bar', { state: 'visible', timeout: 20000 });
  await sleep(600); // 让位反算落地（同 _chat-face-harness.bootChat）
  return { page, ctx, state, pageErrors, consoleErrors };
}

const READ_STATE = () => {
  const bubbles = [...document.querySelectorAll('#chat .bubble.ai')];
  const root = bubbles[bubbles.length - 1] || document;
  const imgs = [...root.querySelectorAll('img.nf-zoom-img')].map((im) => ({
    alt: im.getAttribute('alt') || '',
    nw: Number(im.naturalWidth || 0),
    nh: Number(im.naturalHeight || 0),
    src: String(im.getAttribute('src') || ''),
    path: im.dataset.nfMdPath || '',
    err: String(im.dataset.nfMdErr || ''),
  }));
  const fails = [...root.querySelectorAll('[data-nf-md-img-fail]')].map((el) => ({
    status: el.getAttribute('data-nf-md-img-status') || '',
    nodoc: el.getAttribute('data-nf-md-img-nodoc') || '',
    reason: (el.querySelector('.nf-md-img-fail-reason') || {}).textContent || '',
    path: (el.querySelector('.nf-md-img-fail-path') || {}).textContent || '',
  }));
  return { imgs, fails };
};

async function copyStrings(page) {
  return page.evaluate(async () => {
    const m = await import('/js/i18n.js');
    return {
      noCred401: m.t('canvas.imgFailNoCredential', { status: '401' }),
      denied403: m.t('canvas.imgFailDenied', { status: '403' }),
      missing404: m.t('canvas.imgFailMissing', { status: '404' }),
      unreachable: m.t('canvas.imgFailUnreachable'),
      noDoc: m.t('canvas.imgFailNoDoc'),
    };
  });
}

const WAIT_S0_S1 = () => {
  const root = document.querySelector('#chat .bubble.ai');
  if (!root) return false;
  const imgs = [...root.querySelectorAll('img.nf-zoom-img')];
  const fails = [...root.querySelectorAll('[data-nf-md-img-fail]')];
  return imgs.length >= 2 && imgs.every((i) => i.naturalWidth > 0) && fails.length >= 2;
};

const browser = await chromium.launch();
mkdirSync(SHOTS_DIR, { recursive: true });
const readings = {};
try {
  /* ═══════════ S0 基线（健康）：真实取值路径 + 对照路径 ═══════════ */
  {
    const { page, ctx, state, pageErrors } = await openChat(browser, { cidMode: 'with' });
    await page.waitForFunction(WAIT_S0_S1, null, { timeout: 20000 });
    await sleep(300);
    const st = await page.evaluate(READ_STATE);
    const copy = await copyStrings(page);
    readings.S0 = { st, copy, mints: state.mints, describes: state.describes, objs: state.objs, nfFiles: state.nfFiles };

    const okImgs = st.imgs.filter((i) => i.nw > 0 && i.src.startsWith('blob:'));
    ok(okImgs.length === 2, 'S0a 两枚绝对路径回复图真出图（blob:, naturalWidth>0）', JSON.stringify(st.imgs.map((i) => ({ nw: i.nw, src: i.src.slice(0, 24), path: i.path.slice(-40) }))));
    ok(st.imgs.some((i) => i.path === P1) && st.imgs.some((i) => i.path === P2),
      'S0b 作者原路径形态逐字在场（D:/stand-data/projects/PsCube/.stand/docs/assets/…）', JSON.stringify(st.imgs.map((i) => i.path)));
    const mintedPaths = state.mints.flatMap((m) => m.paths);
    ok(mintedPaths.includes(P1) && mintedPaths.includes(P2),
      'S0c /api/nf-ticket 请求体逐字带原路径形态（正斜杠 + 盘符）', JSON.stringify(mintedPaths.slice(0, 4)));
    const describedPaths = state.describes.flatMap((d) => d.items.map((i) => i.path));
    ok(describedPaths.includes(P1) && describedPaths.includes(P2),
      'S0d /api/nf-cache/describe 收到两枚原路径（P1 分支真走了）', JSON.stringify(describedPaths.slice(0, 4)));
    ok(state.objs.some((o) => o.cid === CID_P1) && state.objs.some((o) => o.cid === CID_P2),
      'S0e 内容寻址出口 /api/nf-obj/<cid>/ 真被取数（P1 分支吐 blob）', JSON.stringify(state.objs.map((o) => o.cid.slice(0, 8))));
    const noCred = state.nfFiles.filter((r) => !r.hasTicket);
    ok(noCred.length === 0, 'S0f 健康流零无票 /api/nf-file 请求', JSON.stringify(noCred.length));

    const missingFail = st.fails.find((f) => f.path === MISSING);
    ok(!!missingFail && missingFail.reason === copy.missing404,
      'S0g 对照路径 1（同目录缺失文件）→ 文件不存在占位（HTTP 404）', JSON.stringify(missingFail));
    const relFail = st.fails.find((f) => f.path === REL);
    ok(!!relFail && relFail.nodoc === '1' && relFail.reason === copy.noDoc,
      'S0h 对照路径 2（相对路径，无文档上下文）→ 无上下文占位（零网络）', JSON.stringify(relFail));
    ok(!mintedPaths.includes(REL) && !describedPaths.includes(REL),
      'S0i 相对路径对照零网络（不进铸票/describe）');
    ok(pageErrors.length === 0, 'S0j 零 pageerror', pageErrors.join(' | '));
    await page.screenshot({ path: join(SHOTS_DIR, 'S0-reply-md-images.png') });
    await ctx.close();
  }

  /* ═══════════ S1 回复图 + 瞬态铸票失败 / 旧票失效 → P1 分支自愈出图 ═══════════ */
  {
    // 第 1 发 nf-ticket（Pass2 批量铸票）成功但发的是**废票**（端点不认 ⇒ 403
    // invalid-ticket，模拟网关重启票仓清零/票 TTL 过期）；第 2、3 发（P1/P2 的
    // freshMeta 重铸轮：无 Cookie 401 + 带 Bearer 重试 401 —— 整轮失败、退避窗内
    // 无新票）⇒ 取数只能拿旧废票去吃 403。非 P1 分支早已有 403 重铸自愈，P1 分支
    // 此前没有 ⇒ 修前回复两图必落占位；修后重铸恰一次恢复出图。
    // cidMode 'none'：票不带 cid（无内容寻址 URL 可兜底），与 2026-12-18 22:06 生产
    // 日志里无票/废票 GET /api/nf-file 失败的形态一致。
    const { page, ctx, state, pageErrors } = await openChat(browser, { cidMode: 'none', staleMintIndices: [1], failMintAt: [2, 3] });
    await page.waitForFunction(WAIT_S0_S1, null, { timeout: 25000 });
    await sleep(400);
    const st = await page.evaluate(READ_STATE);
    const copy = await copyStrings(page);
    readings.S1 = { st, copy, mints: state.mints, nfFiles: state.nfFiles };
    const okImgs = st.imgs.filter((i) => i.nw > 0 && i.src.startsWith('blob:'));
    ok(okImgs.length === 2, 'S1a 瞬态铸票失败 / 旧票失效后两枚回复图仍真出图', JSON.stringify(st.imgs.map((i) => ({ nw: i.nw, src: i.src.slice(0, 20) }))));
    ok(!st.fails.some((f) => f.path === P1 || f.path === P2), 'S1b 零终局失败占位（绝不停在错误态）', JSON.stringify(st.fails));
    ok(state.mints.length >= 5, 'S1c 确有重铸发生（nf-ticket 调用 ≥5：Pass2 + 401 整轮×2 + 两图各重铸）', String(state.mints.length));
    ok(state.nfFiles.some((x) => x.status === 403) && state.nfFiles.filter((x) => x.status === 200).length >= 2,
      'S1d 旧票先吃 403（invalid-ticket）→ 重铸后带新票 200（两图都取回）', JSON.stringify(state.nfFiles.map((x) => ({ s: x.status, tk: !!x.ticket, p: x.path.slice(-20) }))));
    ok(pageErrors.length === 0, 'S1e 零 pageerror', pageErrors.join(' | '));
    await page.screenshot({ path: join(SHOTS_DIR, 'S1-transient-401-healed.png') });
    await ctx.close();
  }

  /* ═══════════ S2 nfViewerSource P1 分支 401 自愈（无 <img> onerror 兜底的腿） ═══════════ */
  {
    // 铸票不带 cid（cid=null，服务端大件/不可读的诚实降级形态）⇒ P1 取数只可能走票据 URL；
    // 第 1 发铸票与其 Bearer 重试（第 2 发）均 401 = 整轮失败（进 500ms 鉴权退避窗 ⇒
    // contentAddressedUrl 交出无票 URL）⇒ 取数 401。非 P1 分支早已有「401/403 重铸一次
    // 重试」，P1 分支此前没有 ⇒ 本站在修前/负控必抛；修后必须自愈并返回 blob。
    // 空图历史 ⇒ 本页只有 evaluate 这一条取数。
    const { page, ctx, state, pageErrors } = await openChat(browser, { cidMode: 'none', failMintAt: [1, 2], history: PLAIN_HISTORY });
    // 直接在真页面里调真实模块（灯箱/附件面同一条取数单点，无 <img> onerror 兜底）。
    const r = await page.evaluate(async (p) => {
      const m = await import('/js/nfFileCache.js');
      try {
        const out = await m.nfViewerSource({ absPath: p, objectUrl: null, width: 800 });
        return { ok: true, url: String(out.url || '').slice(0, 24), cached: !!out.cached, blobSize: out.blob ? out.blob.size : 0 };
      } catch (e) {
        return { ok: false, status: e && e.status, message: String((e && e.message) || e) };
      }
    }, P1);
    readings.S2 = { r, mints: state.mints, nfFiles: state.nfFiles, describes: state.describes, objs: state.objs };
    ok(r.ok === true && r.blobSize > 0, 'S2a P1 分支 401 后重铸一次重试成功（返回 blob 而非抛 HTTP 401）', JSON.stringify(r));
    ok(state.mints.length >= 3, 'S2b 自愈靠重铸（nf-ticket 调用 ≥3：失败整轮×2 + 重铸成功轮）', JSON.stringify(state.mints.map((m) => m.paths)));
    ok(state.nfFiles.some((x) => x.status === 401) && state.nfFiles.some((x) => x.status === 200),
      'S2c 先吃 401（退避窗无票 URL）→ 重试带新票 200', JSON.stringify(state.nfFiles.map((x) => ({ s: x.status, tk: !!x.ticket }))));
    ok(pageErrors.length === 0, 'S2d 零 pageerror', pageErrors.join(' | '));
    await ctx.close();
  }

  /* ═══════════ S3 终局占位诊断：401 已诊断必须回填 nfMdErr，不误报「路径无效或无权限」 ═══════════ */
  {
    const { page, ctx, state, pageErrors } = await openChat(browser, { cidMode: 'with' });
    await page.waitForFunction(WAIT_S0_S1, null, { timeout: 20000 });
    await sleep(300);
    const copy = await copyStrings(page);
    // 切到「铸票恒 401」的终局形态，把第一枚图重赋为**无票** URL 且清掉渲染期回填/候选
    // （= 作者实拍起点：失败面只知道「加载失败」，没有任何状态读数）。
    state.ticketFailAlways = true;
    const forced = await page.evaluate((p) => {
      const root = document.querySelector('#chat .bubble.ai');
      const im = [...root.querySelectorAll('img.nf-zoom-img')].find((x) => x.dataset.nfMdPath === p);
      if (!im) return 0;
      im.setAttribute('data-nf-md-alt', '[]');
      im.removeAttribute('data-nf-md-fb');
      im.setAttribute('data-nf-md-err', '');
      im.removeAttribute('data-nf-md-err-url');
      im.dataset.nfMdRerolls = '0';
      im.setAttribute('src', `/api/nf-file?path=${encodeURIComponent(p)}`);
      return 1;
    }, P1);
    ok(forced === 1, 'S3a 已把目标图重赋为无票 nf-file URL（ds.nfMdErr 清空）');
    await page.waitForFunction((p) => {
      const root = document.querySelector('#chat .bubble.ai');
      if (!root) return false;
      return [...root.querySelectorAll('[data-nf-md-img-fail]')]
        .some((el) => ((el.querySelector('.nf-md-img-fail-path') || {}).textContent || '') === p);
    }, P1, { timeout: 20000 });
    await sleep(300);
    const st = await page.evaluate(READ_STATE);
    const nfAfter = state.nfFiles.filter((x) => x.path === P1);
    const probes = nfAfter.length - 1; // 减去 <img> 自身那一次加载
    readings.S3 = { st, copy, nfAfter, mints: state.mints, probes };
    const fail = st.fails.find((f) => f.path === P1);
    ok(!!fail, 'S3b 终局落失败占位', JSON.stringify(st.fails));
    ok(!!fail && fail.reason === copy.noCred401,
      'S3c 占位文案 = 「未取得读取凭据（HTTP 401）」（真实诊断）', JSON.stringify(fail && fail.reason));
    ok(!!fail && fail.reason !== copy.unreachable,
      'S3d 占位**不得**误报「读不到这张图（路径无效或无权限）」（作者逐字那句）', JSON.stringify(fail && fail.reason));
    ok(probes <= 1, 'S3e 401 诊断回填后不再每轮白探（探测请求 ≤1）', `probes=${probes} nfAfter=${nfAfter.length}`);
    ok(pageErrors.length === 0, 'S3f 零 pageerror', pageErrors.join(' | '));
    await page.screenshot({ path: join(SHOTS_DIR, 'S3-terminal-401-placeholder.png') });
    await ctx.close();
  }

  /* ═══════════ S4 终局 status-0 占位的最后一击自愈（隧道瞬断窗恢复，md-embed-image-load 批 2026-12-20）═══════════
   * 生产实证（作者报障 2026-12-20，PsCube Bot 8 图消息末位 fig5_channel_cost.png）：
   * 手机经门户隧道渲染，8 张图各恰一次字节请求（网关侧全 200），紧随其后的失败
   * 级联**零追加请求** ⇒ 终局占位带 status 0（无任何 HTTP 诊断）冻结。同日
   * 13:29 fig1/fig1b 首击失败重试即愈 —— 隧道瞬断窗（≈4.5s）内级联整体失明才是
   * 罕见态。本场景：P1 的**全部**级联字节腿（P1 分支取数×2 + <img> 回落 + ①′ 探测×3
   * + 终局精修探测 = 7 发）一律 abort（网络级失败 ⇒ 零状态码，= 断窗里级联失明）
   * ⇒ 占位落位（新文案「图片传输未完成…自动重试」）；
   * 自愈延迟 seam 2500ms（留出中间态观察窗）后重铸新票 ⇒ 原节点换回 + 字节 200
   * ⇒ 占位消失、真出图。
   * 负控（BREAK=1 摘 scheduleTerminalHeal）：占位必须停死，不得自愈。 */
  {
    const { page, ctx, state, pageErrors } = await openChat(browser, { cidMode: 'none', failNfFilePerPath: 7, terminalHealMs: 2500 });
    // 先等终局占位落位（status 0 形态）。自愈延迟 2500ms ⇒ 占位有足够窗口先被
    // 观察到（openChat 返回前的 sleep(600) 不会吞掉中间态），再等自愈换回。
    await page.waitForFunction((p) => {
      const root = document.querySelector('#chat .bubble.ai');
      if (!root) return false;
      return [...root.querySelectorAll('[data-nf-md-img-fail]')]
        .some((el) => ((el.querySelector('.nf-md-img-fail-path') || {}).textContent || '') === p);
    }, P1, { timeout: 20000 });
    await sleep(200);
    const copy = await copyStrings(page);
    const midState = await page.evaluate(READ_STATE);
    const midFail = midState.fails.find((f) => f.path === P1);
    readings.S4 = { midState, copy, mints: state.mints, nfFiles: state.nfFiles };
    ok(!!midFail, 'S4a 网络级失败（零状态码）落终局占位', JSON.stringify(midState.fails));
    ok(!!midFail && midFail.reason === copy.unreachable,
      'S4b 占位文案 = 新 unreachable（传输未完成…自动重试；不再是「路径无效或无权限」）', JSON.stringify(midFail && midFail.reason));
    ok(!!midFail && midFail.reason !== '读不到这张图（路径无效或无权限）',
      'S4c 旧误导文案已退役（健康路径不再被写成路径问题）', JSON.stringify(midFail && midFail.reason));
    // 自愈窗（2500ms + 铸票/取数余量）后：占位换回真 <img> 且真出图。
    // BREAK 负控腿：scheduleTerminalHeal 已被摘 ⇒ 占位必须**停死**——观察窗
    // （2500ms + 余量）内换回真图 = 判据不可信；停死 = 负控预期红（S4d 起判据不再跑）。
    let breakFrozen = false;
    if (BREAK) {
      await sleep(4000);
      const stB = await page.evaluate(READ_STATE);
      const still = stB.fails.some((f) => f.path === P1);
      const healedB = stB.imgs.some((i) => i.path === P1 && i.nw > 0);
      ok(still && !healedB, 'S4-BREAK 摘自愈腿后占位停死（不得自愈）', JSON.stringify({ still, healedB }));
      await page.screenshot({ path: join(SHOTS_DIR, 'S4-break-frozen.png') });
      breakFrozen = true;
    }
    if (!breakFrozen) {
    await page.waitForFunction((p) => {
      const root = document.querySelector('#chat .bubble.ai');
      if (!root) return false;
      const im = [...root.querySelectorAll('img.nf-zoom-img')].find((x) => x.dataset.nfMdPath === p);
      return !!im && im.naturalWidth > 0;
    }, P1, { timeout: 15000 });
    await sleep(300);
    const st = await page.evaluate(READ_STATE);
    readings.S4.after = st;
    ok(!st.fails.some((f) => f.path === P1), 'S4d 自愈后占位消失', JSON.stringify(st.fails));
    const healed = st.imgs.find((i) => i.path === P1);
    ok(!!healed && healed.nw > 0 && /\bticket=/.test(healed.src),
      'S4e 原节点换回并真出图（新票 URL，naturalWidth>0）', JSON.stringify(healed && { nw: healed.nw, src: healed.srcHead }));
    const healImgs = await page.evaluate((p) => {
      const root = document.querySelector('#chat .bubble.ai');
      const im = [...root.querySelectorAll('img.nf-zoom-img')].find((x) => x.dataset.nfMdPath === p);
      return im ? { lastResort: im.dataset.nfMdLastResort || '', rerolls: im.dataset.nfMdRerolls || '0' } : {};
    }, P1);
    ok(healImgs.lastResort === '1', 'S4f 自愈有界（nfMdLastResort 恰一次）', JSON.stringify(healImgs));
    ok(state.mints.length >= 5, 'S4g 自愈靠重铸新票（nf-ticket ≥5：Pass2 批 + P1/P2 freshMeta + 两图自愈轮）', String(state.mints.length));
    ok(state.nfFiles.some((x) => x.aborted) && state.nfFiles.some((x) => x.status === 200),
      'S4h 先网络级失败（abort）后 200（隧道恢复形态）', JSON.stringify(state.nfFiles.filter((x) => x.path === P1).map((x) => ({ a: !!x.aborted, s: x.status }))));
    ok(pageErrors.length === 0, 'S4i 零 pageerror', pageErrors.join(' | '));
    await page.screenshot({ path: join(SHOTS_DIR, 'S4-terminal-healed.png') });
    }
    await ctx.close();
  }

  writeFileSync(join(SHOTS_DIR, 'readings.json'), JSON.stringify({ break: BREAK, readings }, null, 2));
} finally {
  await browser.close();
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAIL`);
if (BREAK) {
  // 负控：P1 401/403 重试被摘 ⇒ S2 必须红；若仍全绿则判据不可信。
  console.log(failed > 0 ? 'CONTROL OK (BREAK=1) — 摘掉 P1 重试 ⇒ 必红' : 'CONTROL BROKEN — 摘掉 P1 重试后仍全绿 ⇒ 判据不可信');
  process.exit(failed > 0 ? 0 : 1);
}
process.exit(failed === 0 ? 0 : 1);
