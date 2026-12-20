#!/usr/bin/env node
// upload-progress-monotonic.spec.mjs — 手机端附件上传进度：单调不回退 + 99% 后明确进入
// 「确认中（服务端确认/落盘）」阶段 + 失败给出明确原因（2026-12-16 线上报障批）。
//
// 现场（生产日志 2026-12-16 23:01–23:07，up-edb58b6c-…，link.mystand.space 隧道）：
//   · 2 MiB 分块单块服务端耗时 10.8–69.3 s（ms=65168/69279），超过旧固定 60 s XHR 超时
//     → 浏览器掐断已由服务端收下的块并重试（每块 4 次尝试，从未到 /complete）；
//   · 重试把 chunkLoaded[idx] 归零 → 进度总和回退；
//   · 百分比硬夹 99 且没有「服务端确认/落盘」阶段 → 99% 无限停留。
//
// 断言：
//   A1 uploader 单件上传：首次 500 重试后 loaded 单调不减，阶段进入 finalizing，最终成功
//   A2 uploader 分块上传：首块首次 500 重试后 loaded 单调不减（无回退），finalizing 在 /complete 之前出现
//   A3 /complete 业务 400：抛出错误含服务端原因，finalizing 已出现，不静默、不卡 99%
//   B1 手机主会话选 >2 MiB 文件：进度环数字单调不减（首块重试也不回退）
//   B2 字节发完后进入「确认中」环（data-upload-phase=finalizing，aria-valuenow=99），/complete 成功后环退场
//   B3 /complete 失败：错误芯片 + 重试键 + 摘要行常驻失败原因文案
//   E  Zero pageerror throughout
// Run: node tests/upload-progress-monotonic.spec.mjs

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '..', 'src', 'main', 'resources', 'web');
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  let body;
  try { body = readFileSync(file); } catch { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const BASE = `http://127.0.0.1:${PORT}`;

let pass = 0;
let fail = 0;
const failures = [];
function ok(tag, name, cond, detail = '') {
  const line = `${cond ? 'PASS' : 'FAIL'}  [${tag}]  ${name}${detail ? '  — ' + detail : ''}`;
  console.log(line);
  if (cond) pass++; else { fail++; failures.push(line); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHUNK = 2 * 1024 * 1024;

const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't');
    localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
  });

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));

  // ── 路由状态（每个场景重置）────────────────────────────────────────────
  const state = {
    // key: 路径前缀 → 行为；由各场景设置
    initHandler: null,
    chunkHandler: null,
    completeHandler: null,
    singleHandler: null,
    completeCalls: 0,
    chunkCalls: {},
  };
  const resetRoutes = (cfg = {}) => {
    Object.assign(state, {
      initHandler: cfg.initHandler || null,
      chunkHandler: cfg.chunkHandler || null,
      completeHandler: cfg.completeHandler || null,
      singleHandler: cfg.singleHandler || null,
      completeCalls: 0,
      chunkCalls: {},
    });
  };

  // catch-all 先注册，具体路由后注册以取得优先（同 mobile-attachment-select.spec.mjs）
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/api/neblink/friends', (r) => r.fulfill({ json: { friends: [] } }));
  await page.route('**/api/neblink/conversations', (r) => r.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/neblink/groups', (r) => r.fulfill({ json: { groups: [] } }));
  await page.route('**/api/neblink/devices', (r) => r.fulfill({ json: { devices: [] } }));
  await page.route('**/api/uploads/init', async (route) => {
    if (state.initHandler) return state.initHandler(route);
    return route.fulfill({ json: { ok: false, code: 'no_mock', error: 'no init mock' } });
  });
  await page.route('**/api/uploads/single*', async (route) => {
    if (state.singleHandler) return state.singleHandler(route);
    return route.fulfill({ json: { ok: false, code: 'no_mock', error: 'no single mock' } });
  });
  await page.route(/\/api\/uploads\/[^/]+\/chunks\/(\d+)$/, async (route) => {
    const m = route.request().url().match(/\/api\/uploads\/([^/]+)\/chunks\/(\d+)/);
    const uploadId = m ? m[1] : '';
    const idx = m ? Number(m[2]) : -1;
    const key = `${uploadId}#${idx}`;
    state.chunkCalls[key] = (state.chunkCalls[key] || 0) + 1;
    if (state.chunkHandler) return state.chunkHandler(route, { uploadId, idx, attempt: state.chunkCalls[key] });
    return route.fulfill({ json: { ok: true, uploadId, index: idx } });
  });
  await page.route(/\/api\/uploads\/[^/]+\/complete$/, async (route) => {
    state.completeCalls += 1;
    if (state.completeHandler) return state.completeHandler(route, { call: state.completeCalls });
    return route.fulfill({
      json: { ok: true, uploadId: 'up-mock', path: '/uploads/sess-1/x.bin', resourceKey: 'x.bin', name: 'x.bin', mimeType: 'application/octet-stream', size: 1, sha256: 'abc' },
    });
  });

  await page.routeWebSocket(/\/ws/, (sock) => {
    sock.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') {
        sock.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
    });
    sock.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    sock.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: 'sess-1', agentName: 'Stand', title: 'Mobile Chat', updatedAt: Date.now() }],
      activeId: 'sess-1',
      folders: [],
    }));
  });

  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#attach-btn', { timeout: 10000 });
  await sleep(400);

  const okJson = (name, size, uploadId) => ({
    ok: true,
    uploadId,
    path: `/uploads/sess-1/${name}`,
    resourceKey: name,
    name,
    mimeType: 'application/octet-stream',
    size,
    sha256: 'abc123',
  });

  // ── A1: 单件上传（首次 500 重试）——loaded 单调 + finalizing ─────────────
  {
    let singleAttempts = 0;
    resetRoutes({
      singleHandler: async (route) => {
        singleAttempts += 1;
        const name = new URL(route.request().url()).searchParams.get('name') || 'a.bin';
        if (singleAttempts === 1) {
          return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'temporary 500' }) });
        }
        return route.fulfill({ json: okJson(name, 100000, 'up-single-1') });
      },
    });
    const res = await page.evaluate(async () => {
      const mod = await import('/js/input/uploader.js');
      const blob = new Blob([new Uint8Array(100000)], { type: 'application/octet-stream' });
      const events = [];
      const out = await mod.uploadAttachmentBinary({
        sessionId: 'sess-1',
        blob,
        name: 'a.bin',
        mimeType: 'application/octet-stream',
        onProgress: (e) => events.push({ loaded: e.loaded, phase: e.phase, fraction: e.fraction }),
      });
      return { out, events };
    });
    const mono = res.events.every((e, i) => i === 0 || e.loaded >= res.events[i - 1].loaded);
    const sawFinalizing = res.events.some((e) => e.phase === 'finalizing');
    ok('A1', 'Single upload retry keeps progress monotonic & enters finalizing',
      res.out && res.out.ok === true && singleAttempts === 2 && mono && sawFinalizing,
      `attempts=${singleAttempts}, mono=${mono}, finalizing=${sawFinalizing}, events=${JSON.stringify(res.events.map(e => [e.loaded, e.phase]))}`);
  }

  // ── A2: 分块上传（首块首次 500 重试）——loaded 单调 + finalizing 在 complete 前 ──
  {
    let initCount = 0;
    let completeSawFinalizing = false;
    const total = CHUNK + 1024;
    resetRoutes({
      initHandler: async (route) => {
        initCount += 1;
        return route.fulfill({ json: { ok: true, uploadId: 'up-chunk-a2', chunkSize: CHUNK, totalChunks: 2 } });
      },
      chunkHandler: async (route, { uploadId, idx, attempt }) => {
        await sleep(idx === 0 ? 150 : 50);
        if (idx === 0 && attempt === 1) {
          return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'chunk temporary 500' }) });
        }
        return route.fulfill({ json: { ok: true, uploadId, index: idx, receivedBytes: idx === 0 ? CHUNK : 1024, sha256: 'x' } });
      },
      completeHandler: async (route) => {
        // 进入 /complete 时进度回调必须已报 finalizing（从页面内读事件表）
        completeSawFinalizing = await page.evaluate(() =>
          (window.__a2Events || []).some((e) => e.phase === 'finalizing'));
        return route.fulfill({ json: okJson('thesis.pdf', total, 'up-chunk-a2') });
      },
    });
    const res = await page.evaluate(async (size) => {
      const mod = await import('/js/input/uploader.js');
      const blob = new Blob([new Uint8Array(size)], { type: 'application/octet-stream' });
      const events = [];
      window.__a2Events = events;
      const out = await mod.uploadAttachmentBinary({
        sessionId: 'sess-1',
        blob,
        name: 'thesis.pdf',
        mimeType: 'application/pdf',
        onProgress: (e) => events.push({ loaded: e.loaded, phase: e.phase, fraction: e.fraction }),
      });
      return { out, events };
    }, total);
    const mono = res.events.every((e, i) => i === 0 || e.loaded >= res.events[i - 1].loaded);
    const sawFinalizing = res.events.some((e) => e.phase === 'finalizing' && e.loaded === total);
    const retries = Object.entries(state.chunkCalls);
    ok('A2', 'Chunked upload retry keeps progress monotonic & finalizes before complete',
      res.out && res.out.ok === true && mono && sawFinalizing && completeSawFinalizing
        && retries.some(([k, v]) => k === 'up-chunk-a2#0' && v === 2),
      `mono=${mono}, finalizing=${sawFinalizing}, beforeComplete=${completeSawFinalizing}, chunkAttempts=${JSON.stringify(retries)}, events=${JSON.stringify(res.events.map(e => [e.loaded, e.phase]))}`);
  }

  // ── A3: /complete 失败（业务 400）——明确原因 + finalizing 已进入 ────────────
  {
    const total = CHUNK + 1024;
    resetRoutes({
      initHandler: async (route) => route.fulfill({ json: { ok: true, uploadId: 'up-chunk-a3', chunkSize: CHUNK, totalChunks: 2 } }),
      completeHandler: async (route) => route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'disk_full', error: '磁盘空间不足，无法保存附件' }),
      }),
    });
    const res = await page.evaluate(async (size) => {
      const mod = await import('/js/input/uploader.js');
      const blob = new Blob([new Uint8Array(size)], { type: 'application/octet-stream' });
      const events = [];
      let error = null;
      try {
        await mod.uploadAttachmentBinary({
          sessionId: 'sess-1', blob, name: 'thesis.pdf', mimeType: 'application/pdf',
          onProgress: (e) => events.push({ loaded: e.loaded, phase: e.phase }),
        });
      } catch (e) {
        error = { message: e && e.message, status: e && e.status, code: e && e.code };
      }
      return { events, error };
    }, total);
    ok('A3', 'Complete failure surfaces clear reason after finalizing (no silent 99%)',
      !!res.error && String(res.error.message).includes('磁盘空间不足')
        && res.events.some((e) => e.phase === 'finalizing'),
      JSON.stringify({ error: res.error, phases: res.events.map(e => e.phase) }));
  }

  // ── B1/B2: 手机主会话 DOM 上传（3 块，首块首次失败重试；中间进度不回退 + 确认中 + 完成后环退场）──
  {
    const total = CHUNK + CHUNK + 1024;
    let holdComplete = null;
    let holdChunk0 = null;
    resetRoutes({
      initHandler: async (route) => route.fulfill({ json: { ok: true, uploadId: 'up-dom-1', chunkSize: CHUNK, totalChunks: 3 } }),
      chunkHandler: async (route, { uploadId, idx, attempt }) => {
        if (idx === 0 && attempt === 1) {
          // 挂住首块首次尝试（其余块先完成 → DOM 显示中间进度），随后返回 500 触发重试
          await new Promise((r) => { holdChunk0 = r; });
          return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'retry me' }) });
        }
        await sleep(40);
        const receivedBytes = idx < 2 ? CHUNK : 1024;
        return route.fulfill({ json: { ok: true, uploadId, index: idx, receivedBytes, sha256: 'x' } });
      },
      completeHandler: async (route) => {
        // 挂住 /complete，让「确认中」阶段可被观察（模拟服务端落盘确认窗口）
        await new Promise((r) => { holdComplete = r; });
        return route.fulfill({ json: okJson('thesis-dom.pdf', total, 'up-dom-1') });
      },
    });
    // 观察器：记录芯片环内的百分比文本变化序列
    await page.evaluate(() => {
      window.__pctSeq = [];
      const root = document.querySelector('#attachment-preview');
      const record = () => {
        const el = root && root.querySelector('.att-progress-pct');
        const txt = el ? el.textContent.trim() : '';
        if (txt && window.__pctSeq[window.__pctSeq.length - 1] !== txt) window.__pctSeq.push(txt);
      };
      window.__pctObserver = new MutationObserver(record);
      if (root) window.__pctObserver.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
    });
    const big = Buffer.alloc(total, 7);
    await page.setInputFiles('#input-bar input[type="file"]', {
      name: 'thesis-dom.pdf', mimeType: 'application/pdf', buffer: big,
    });
    // 首块被挂住期间其余两块完成 → 环上应出现非零中间百分比（50%）
    await page.waitForFunction(() => {
      const el = document.querySelector('#attachment-preview .att-progress-pct');
      const m = el && el.textContent.trim().match(/^(\d+)%$/);
      return !!m && Number(m[1]) > 0;
    }, null, { timeout: 8000 });
    await page.waitForFunction(() => {
      const el = document.querySelector('#attachment-preview .att-progress-pct');
      return el && el.textContent.trim() === '50%';
    }, null, { timeout: 8000 });
    if (holdChunk0) holdChunk0();
    // 等待进入 finalizing 阶段（字节已发完、等 /complete）
    await page.waitForSelector('#attachment-preview .att-progress-ring.att-finalizing', { timeout: 8000 });
    const fin = await page.evaluate(() => {
      const wrap = document.querySelector('#attachment-preview .att-uploading');
      const ring = wrap && wrap.querySelector('.att-progress-ring');
      const pct = ring && ring.querySelector('.att-progress-pct');
      return {
        text: pct ? pct.textContent.trim() : '',
        phase: wrap ? wrap.dataset.uploadPhase : '',
        ringPhase: ring ? ring.dataset.uploadPhase : '',
        aria: ring ? ring.getAttribute('aria-valuenow') : '',
        pctSeq: window.__pctSeq.slice(),
      };
    });
    // 数字序列单调不减（忽略非数字阶段文案）；中间进度（50%）必须出现且早于「确认中」
    const nums = fin.pctSeq.map((s) => (/%$/.test(s) ? parseInt(s, 10) : NaN)).filter((n) => Number.isFinite(n));
    const mono = nums.every((n, i) => i === 0 || n >= nums[i - 1]);
    const iMid = fin.pctSeq.indexOf('50%');
    const iFin = fin.pctSeq.indexOf('确认中');
    ok('B1', 'Mobile DOM progress never rewinds across chunk retry (50% → 确认中)',
      nums.length >= 2 && mono && iMid >= 0 && iFin > iMid,
      `seq=${JSON.stringify(fin.pctSeq)}`);
    ok('B2a', 'After all bytes sent the chip enters explicit finalizing stage (确认中)',
      fin.text === '确认中' && fin.phase === 'finalizing' && fin.ringPhase === 'finalizing' && fin.aria === '99',
      JSON.stringify(fin));
    // 放行 /complete → 芯片退出 uploading/确认中（先等 /complete 请求确实被挂住）
    for (let i = 0; i < 100 && !holdComplete; i++) await sleep(20);
    if (holdComplete) holdComplete();
    await page.waitForFunction(() => {
      const root = document.querySelector('#attachment-preview');
      return root && root.querySelectorAll('.att-uploading').length === 0 && root.querySelectorAll('.att-file').length >= 1;
    }, null, { timeout: 8000 });
    const after = await page.evaluate(() => ({
      uploading: document.querySelectorAll('#attachment-preview .att-uploading').length,
      rings: document.querySelectorAll('#attachment-preview .att-progress-ring').length,
      files: document.querySelectorAll('#attachment-preview .att-file').length,
    }));
    ok('B2b', 'After /complete succeeds the progress ring is gone (deterministic ready state)',
      after.uploading === 0 && after.rings === 0 && after.files >= 1 && state.completeCalls >= 1,
      JSON.stringify({ ...after, completeCalls: state.completeCalls }));
  }

  // ── B3: DOM 上传失败（/complete 400）——错误芯片 + 重试键 + 常驻原因 ─────────
  {
    const total = CHUNK + 2048;
    resetRoutes({
      initHandler: async (route) => route.fulfill({ json: { ok: true, uploadId: 'up-dom-fail', chunkSize: CHUNK, totalChunks: 2 } }),
      completeHandler: async (route) => route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'disk_full', error: '磁盘空间不足，无法保存附件' }),
      }),
    });
    const big = Buffer.alloc(total, 9);
    await page.setInputFiles('#input-bar input[type="file"]', {
      name: 'thesis-fail.pdf', mimeType: 'application/pdf', buffer: big,
    });
    await page.waitForSelector('#attachment-preview .att-upload-error', { timeout: 8000 });
    const failState = await page.evaluate(() => {
      const errChip = document.querySelector('#attachment-preview .att-upload-error');
      const retry = errChip && errChip.querySelector('.att-retry-btn');
      const summary = document.querySelector('#attachment-preview .att-upload-summary-text');
      return {
        errChips: document.querySelectorAll('#attachment-preview .att-upload-error').length,
        hasRetry: !!retry,
        title: errChip ? (errChip.title || '') : '',
        dataError: errChip ? (errChip.dataset.uploadError || '') : '',
        summary: summary ? summary.textContent.trim() : '',
      };
    });
    ok('B3', 'Failed upload shows error chip, retry button and persistent reason text',
      failState.errChips >= 1 && failState.hasRetry
        && failState.summary.includes('磁盘空间不足')
        && (failState.title.includes('磁盘空间不足') || failState.dataError.includes('磁盘空间不足')),
      JSON.stringify(failState));
  }

  ok('E', 'Zero pageerror throughout', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}

console.log(`\nSummary: ${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log(failures.join('\n'));
  process.exit(1);
}
