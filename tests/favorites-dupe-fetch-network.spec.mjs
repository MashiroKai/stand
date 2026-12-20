#!/usr/bin/env node
// favorites-dupe-fetch-network.spec.mjs — 同资源重复拉取专项（2026-12-16）收藏页
// 缩略图 / 存在性探针风暴的**网络读数装置**（修前必红 / 修后必绿）。
//
// 缺陷形态（修前，feat/base 8ec91d24f）：
//   收藏页 paintList() 在搜索框逐键 input（5 次重绘）+ 收藏变化事件下整表重建
//   (`list.replaceChildren()`)，每行：
//     · buildThumb → ticketUrl(path) ⇒ <img src="/api/nf-file?path=…&ticket=…">
//       （`Cache-Control: private, no-cache` 每次重绘走网络 + 拉整张原图只为 32px 角位；
//        视频扩展名也挂 <img> ⇒ 整段视频字节被拉回解码失败）
//     · checkFavoriteStatus → 每行并发 Range 0-0 探针（每次重绘重复打同一路径）
//
// 修后（fix/dupe-fetch-sweep-20261216）：
//     · 缩略图 = contentAddressedUrl(path, 160) ⇒ `/api/nf-obj/<cid>/<name>?w=160`
//       （immutable 浏览器缓存）+ 路径 URL 记忆；非图片媒体（视频等）= 扩展名角标零请求；
//     · checkFavoriteStatus = in-flight 合流 + 30s 结果复用（点击打开 fresh=true 仍现判）。
//
// 装置：真 HTTP 服务器（响应头逐字镜像网关：/api/nf-file = `private, no-cache` + ETag +
// Last-Modified + Range；/api/nf-obj = `private, max-age=31536000, immutable` + 强 ETag +
// `?w=` 缩略腿；/api/nf-ticket 带 cid）+ 真 Chromium。**权威读数 = 服务端账**（被浏览器
// 缓存承接的请求根本不到服务端 ⇒ 不计网络请求），CDP Network.* 作交叉校验。
//
// 跑法：
//   node tests/favorites-dupe-fetch-network.spec.mjs                  # 当前树（修后）—— 绿
//   BEFORE_TREE=<before-web-tree> EXPECT=before node …                # 改前树（验红读数）
//   OUT=<dir> TAG=after node …                                        # 落读数 JSON 证据
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const TREE = process.env.BEFORE_TREE || resolve(HERE, '..');
const WEB = resolve(TREE, 'src/main/resources/web');
const EXPECT = process.env.EXPECT || 'after';
const TAG = process.env.TAG || EXPECT;
const OUT = process.env.OUT || '';
if (OUT) mkdirSync(OUT, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

// ── 夹具：5 张图（原图 ~300KB / 缩略 160 宽 ~小）+ 1 段视频（1MB）+ 1 篇笔记 ──
function makePng(w, h, seed, noisy = true) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rowLen = 1 + w * 3;
  const raw = Buffer.alloc(rowLen * h);
  let x = seed >>> 0;
  const rnd = () => { x = (x * 1664525 + 1013904223) >>> 0; return (x >>> 24) & 0xff; };
  for (let y = 0; y < h; y++) {
    const off = y * rowLen;
    raw[off] = 0;
    // 原图 = 渐变 + 噪声（~250KB/张）；缩略图 = 纯色（压缩到 ~1KB 内，代表真实 ?w= 缩略腿）。
    for (let px = 0; px < w; px++) {
      if (noisy) {
        const base = Math.floor((px / w) * 200);
        const jit = rnd() & 15;
        raw[off + 1 + px * 3] = (base + jit) & 0xff;
        raw[off + 2 + px * 3] = (Math.floor((y / h) * 200) + jit) & 0xff;
        raw[off + 3 + px * 3] = (120 + ((seed + px + y) % 100)) & 0xff;
      } else {
        raw[off + 1 + px * 3] = seed & 0xff;
        raw[off + 2 + px * 3] = 100;
        raw[off + 3 + px * 3] = 150;
      }
    }
  }
  const crc = (buf) => {
    let c = -1;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ -1) >>> 0;
  };
  const chunk = (t, d) => {
    const l = Buffer.alloc(4); l.writeUInt32BE(d.length, 0);
    const body = Buffer.concat([Buffer.from(t), d]);
    const cb = Buffer.alloc(4); cb.writeUInt32BE(crc(body), 0);
    return Buffer.concat([l, body, cb]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const files = new Map();
for (let i = 1; i <= 5; i++) files.set(`/w/fav-${i}.png`, makePng(360, 260, i * 7919));
files.set('/w/fav-6.mp4', Buffer.alloc(1024 * 1024, 0x2a));
files.set('/w/note-a.md', Buffer.from('# note\n\nhello\n'));
const thumbs = new Map();
for (const [p, buf] of files) {
  if (p.endsWith('.png')) thumbs.set(shaCid(buf), makePng(160, 116, 42, false));
}
const FAVORITES = [
  { path: '/w/fav-1.png', title: 'fav-1.png', savedAt: 1765000000000 },
  { path: '/w/fav-2.png', title: 'fav-2.png', savedAt: 1765000001000 },
  { path: '/w/fav-3.png', title: 'fav-3.png', savedAt: 1765000002000 },
  { path: '/w/fav-4.png', title: 'fav-4.png', savedAt: 1765000003000 },
  { path: '/w/fav-5.png', title: 'fav-5.png', savedAt: 1765000004000 },
  { path: '/w/fav-6.mp4', title: 'fav-6.mp4', savedAt: 1765000005000 },
  { path: '/w/note-a.md', title: 'note-a.md', savedAt: 1765000006000 },
];

function shaCid(buf) {
  return createHash('sha256').update(buf).digest('hex').slice(0, 32);
}
const etagOf = (buf) => '"' + createHash('sha1').update(buf).digest('hex') + '"';
const CID_TO_PATH = new Map();
for (const [p, buf] of files) CID_TO_PATH.set(shaCid(buf), p);

// ── 服务端请求账（权威读数）──
/** @type {{phase: string, kind: string, path: string, query: string, status: number, bytes: number}[]} */
let reqLog = [];
let tickets = new Map();
let ticketSeq = 0;

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = decodeURIComponent(url.pathname);
  const send = (status, headers, body, kind) => {
    const buf = body || Buffer.alloc(0);
    res.writeHead(status, { ...headers, 'Content-Length': String(buf.length) });
    res.end(buf);
    if (kind) {
      reqLog.push({
        kind, path: p, query: url.search.slice(0, 120), status,
        bytes: status === 304 ? 0 : buf.length,
      });
    }
  };

  // 静态面
  if (p === '/' || p === '/__harness.html') {
    return send(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, Buffer.from(SHELL));
  }
  if (p === '/__harness.js') {
    return send(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }, Buffer.from(HARNESS_JS));
  }

  if (p === '/api/canvas-favorites') {
    if (req.method === 'PUT') {
      req.resume();
      req.on('end', () => send(200, { 'Content-Type': 'application/json' }, Buffer.from(JSON.stringify({ ok: true, version: 2, list: FAVORITES }))));
      return;
    }
    return send(200, { 'Content-Type': 'application/json' }, Buffer.from(JSON.stringify({ list: FAVORITES, version: 1 })));
  }
  if (p === '/api/canvas-favorites/mutate') {
    req.resume();
    req.on('end', () => send(200, { 'Content-Type': 'application/json' }, Buffer.from(JSON.stringify({ ok: true, version: 3, list: FAVORITES }))));
    return;
  }

  // POST /api/nf-ticket → { tickets: {path:{t,exp,size,cid}} }（镜像 NfFileRoutes mint）
  if (p === '/api/nf-ticket' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = {};
      try { parsed = JSON.parse(body || '{}'); } catch { /* ignore */ }
      const paths = Array.isArray(parsed.paths) ? parsed.paths : [];
      const out = {};
      for (const path of paths) {
        const buf = files.get(path);
        if (!buf) continue;
        const tk = `TK${++ticketSeq}`;
        tickets.set(tk, path);
        out[path] = { t: tk, exp: Date.now() + 1800_000, size: buf.length, cid: shaCid(buf) };
      }
      const payload = Buffer.from(JSON.stringify({ tickets: out, rejected: [] }));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) });
      res.end(payload);
      reqLog.push({ kind: 'ticket', path: p, query: '', status: 200, bytes: payload.length });
    });
    return;
  }

  // GET /api/nf-file（镜像 NfFileRoutes：NfCacheControl = "private, no-cache" + ETag + Last-Modified + Range）
  if (p === '/api/nf-file') {
    const tk = url.searchParams.get('ticket') || '';
    const path = (tk && tickets.get(tk)) || url.searchParams.get('path') || '';
    const buf = files.get(path);
    const isRange = /^bytes=0-0$/.test(req.headers.range || '');
    if (!buf) {
      return send(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'private, no-cache' },
        Buffer.from('not found'), isRange ? 'fileProbe' : 'fileFull');
    }
    const etag = etagOf(buf);
    const lm = new Date(1765000000000).toUTCString();
    const common = { 'Cache-Control': 'private, no-cache', ETag: etag, 'Last-Modified': lm, 'Accept-Ranges': 'bytes' };
    if (isRange) {
      return send(206, {
        'Content-Type': MIME[extname(path)] || 'application/octet-stream',
        ...common, 'Content-Range': `bytes 0-0/${buf.length}`,
      }, buf.subarray(0, 1), 'fileProbe');
    }
    if (req.headers['if-none-match'] === etag) {
      return send(304, common, Buffer.alloc(0), 'fileFull');
    }
    return send(200, { 'Content-Type': MIME[extname(path)] || 'application/octet-stream', ...common }, buf, 'fileFull');
  }

  // GET /api/nf-obj/<cid>/<name>[?w=px]（镜像 NfFileRoutes：immutable + 强 ETag = "cid" / "thumbCid"）
  if (p.startsWith('/api/nf-obj/')) {
    const parts = p.split('/');
    const cid = decodeURIComponent(parts[3] || '');
    const wRaw = Number(url.searchParams.get('w') || 0);
    const isThumb = Number.isFinite(wRaw) && wRaw > 0;
    const origPath = CID_TO_PATH.get(cid);
    const buf = isThumb ? thumbs.get(cid) : files.get(origPath);
    if (!buf) {
      return send(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'private, max-age=31536000, immutable' },
        Buffer.from('nf'), isThumb ? 'objThumb' : 'objFull');
    }
    const etag = '"' + createHash('sha1').update(buf).digest('hex') + '"';
    const headers = {
      'Content-Type': isThumb ? 'image/png' : (MIME[extname(origPath || '')] || 'application/octet-stream'),
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: etag,
      'Last-Modified': new Date(1765000000000).toUTCString(),
    };
    if (req.headers['if-none-match'] === etag) {
      return send(304, headers, Buffer.alloc(0), isThumb ? 'objThumb' : 'objFull');
    }
    return send(200, headers, buf, isThumb ? 'objThumb' : 'objFull');
  }

  if (p.startsWith('/api/')) {
    return send(404, { 'Content-Type': 'application/json' }, Buffer.from('{"error":"not found"}'));
  }

  // 静态面：从 TREE 的 web 根读
  const file = resolve(WEB, '.' + p);
  if (!file.startsWith(WEB)) return send(403, {}, Buffer.from('forbidden'));
  if (!existsSync(file)) return send(404, { 'Content-Type': 'text/plain' }, Buffer.from('nf'));
  try {
    const buf = readFileSync(file);
    return send(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }, buf);
  } catch {
    return send(404, { 'Content-Type': 'text/plain' }, Buffer.from('nf'));
  }
});

const SHELL = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="stylesheet" href="/css/base.css">
<link rel="stylesheet" href="/css/design-system.css">
<link rel="stylesheet" href="/css/canvasFavorites.css">
<link rel="stylesheet" href="/css/mobileLayer.css">
<style>html,body{margin:0;min-height:100%;background:var(--color-bg,#f6f7f9)}</style>
</head><body>
<div id="host"></div>
<script type="module" src="/__harness.js"></script>
</body></html>`;

const HARNESS_JS = `
import { openFavoritesPage, closeFavoritesPage } from '/js/canvasFavoritesPage.js';
const host = document.getElementById('host');
window.__h = {
  open() { openFavoritesPage(); },
  close() { closeFavoritesPage(); },
  rows() { return document.querySelectorAll('#canvas-fav-page .cfp-row').length; },
  imgsLoaded() {
    const imgs = [...document.querySelectorAll('#canvas-fav-page .cfp-thumb img')];
    return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
  },
  thumbInfo() {
    return [...document.querySelectorAll('#canvas-fav-page .cfp-thumb')].map((el) => {
      const img = el.querySelector('img');
      const row = el.closest('.cfp-row');
      return {
        path: row ? (row.dataset.favPath || '') : '',
        cls: String(el.className),
        imgSrc: img ? (img.getAttribute('src') || '') : '',
        text: img ? '' : String(el.textContent || '').trim(),
      };
    });
  },
  openSearch() {
    const btn = document.querySelector('#canvas-fav-page .cfp-search-btn');
    if (!btn) return false;
    btn.click();
    return true;
  },
  typeSearch(value) {
    const input = document.querySelector('#canvas-fav-page .cfp-search-input');
    if (!input) return false;
    input.focus();   // 自动填充守卫判据（聚焦态才认作用户改值）
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  },
  invalidRows() { return document.querySelectorAll('#canvas-fav-page .cfp-row.is-invalid').length; },
};
window.__ready = true;
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function summarize(reqs, label) {
  const media = reqs.filter((r) => ['fileProbe', 'fileFull', 'objThumb', 'objFull'].includes(r.kind));
  const byKind = {};
  const bytesByKind = {};
  for (const r of media) {
    byKind[r.kind] = (byKind[r.kind] || 0) + 1;
    bytesByKind[r.kind] = (bytesByKind[r.kind] || 0) + r.bytes;
  }
  return {
    label,
    mediaRequests: media.length,
    byKind,
    bytesByKind,
    mediaBytes: media.reduce((s, r) => s + r.bytes, 0),
    ticketRequests: reqs.filter((r) => r.kind === 'ticket').length,
    otherApiRequests: reqs.filter((r) => r.kind === 'other' && r.path.startsWith('/api/')).length,
  };
}

async function attachCdp(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  try { await cdp.send('Network.setCacheDisabled', { cacheDisabled: false }); } catch { /* ignore */ }
  const events = [];
  cdp.on('Network.requestWillBeSent', (e) => {
    if (/\/api\/nf-(file|obj)|vendor\//.test(e.request.url)) events.push({ url: e.request.url });
  });
  return { events };
}

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const BASE = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  const cdp = await attachCdp(page);

  const report = { tree: TREE, tag: TAG, expect: EXPECT, port, phases: {}, pageErrors };
  const phase = async (name, fn) => {
    reqLog = [];
    cdp.events.length = 0;
    await fn();
    await sleep(500);
    const s = summarize(reqLog, name);
    s.cdpSeen = cdp.events.length;
    report.phases[name] = s;
    console.log(`── ${name} ── media=${s.mediaRequests} ${JSON.stringify(s.byKind)} bytes=${s.mediaBytes} ${JSON.stringify(s.bytesByKind)} ticket=${s.ticketRequests} cdp=${s.cdpSeen}`);
    return s;
  };

  try {
    await page.goto(BASE + '/__harness.html', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });

    const open = await phase('open', async () => {
      await page.evaluate(() => window.__h.open());
      await page.waitForFunction(() => window.__h.rows() === 7, null, { timeout: 15000 });
      await page.waitForFunction(() => window.__h.imgsLoaded(), null, { timeout: 15000 }).catch(() => {});
    });
    const thumbs = await page.evaluate(() => window.__h.thumbInfo());
    report.thumbs = thumbs;

    const search = await phase('search', async () => {
      assert.equal(await page.evaluate(() => window.__h.openSearch()), true, 'search row toggle present');
      await sleep(150);
      for (const q of ['f', 'fa', 'fav', 'fav-', 'fav-1']) {
        const ok = await page.evaluate((v) => window.__h.typeSearch(v), q);
        assert.equal(ok, true, 'search input present');
        await sleep(120);
      }
    });
    report.rowsAfterSearch = await page.evaluate(() => window.__h.rows());
    console.log(`rowsAfterSearch=${report.rowsAfterSearch}`);

    const reopen = await phase('reopen', async () => {
      await page.evaluate(() => window.__h.close());
      await sleep(80);
      await page.evaluate(() => window.__h.open());
      await page.waitForFunction(() => window.__h.rows() === 7, null, { timeout: 15000 });
      await page.waitForFunction(() => window.__h.imgsLoaded(), null, { timeout: 15000 }).catch(() => {});
    });

    if (OUT) await page.screenshot({ path: join(OUT, `favorites-${TAG}.png`) }).catch(() => {});

    // ── 断言 ──────────────────────────────────────────────────────────────
    assert.deepEqual(pageErrors, [], 'zero pageerror');

    if (EXPECT === 'before') {
      // 修前读数必须复现缺陷（否则装置失明）：
      assert.ok(open.mediaRequests > 7, `before: open 应有重复/整图请求 >7，实得 ${open.mediaRequests}`);
      assert.ok((open.byKind.fileFull || 0) >= 5, `before: 5 张图应走 /api/nf-file 整图腿（实得 ${open.byKind.fileFull || 0}）`);
      assert.ok((open.byKind.objThumb || 0) === 0, `before: 不应有内容寻址缩略请求（实得 ${open.byKind.objThumb || 0}）`);
      assert.ok(search.mediaRequests > 0, `before: 搜索逐键重绘应重复请求媒体（实得 ${search.mediaRequests}）`);
      assert.ok(reopen.mediaRequests > 0, `before: 关闭重开应重复请求媒体（实得 ${reopen.mediaRequests}）`);
    } else {
      // 修后判据（PERF-NET-007）：
      assert.equal(search.mediaRequests, 0, `after: 搜索逐键重绘期间媒体请求应为 0，实得 ${JSON.stringify(search.byKind)}`);
      assert.equal(reopen.mediaRequests, 0, `after: 关闭重开媒体请求应为 0，实得 ${JSON.stringify(reopen.byKind)}`);
      assert.equal(open.byKind.fileFull || 0, 0, 'after: 不应有 /api/nf-file 整图请求（应走内容寻址缩略）');
      assert.equal(open.byKind.objFull || 0, 0, 'after: 不应有原图 /api/nf-obj 请求');
      assert.equal(open.byKind.objThumb, 5, `after: 5 张图各 1 次 ?w=160 缩略请求，实得 ${open.byKind.objThumb}`);
      assert.equal(open.byKind.fileProbe, 7, `after: 7 条收藏各 1 次存在性探针（已合流/缓存），实得 ${open.byKind.fileProbe}`);
      const imgThumbs = thumbs.filter((t) => t.cls.includes('cfp-thumb-media') && t.imgSrc);
      assert.equal(imgThumbs.length, 5, 'after: 5 张图片缩略图');
      assert.ok(imgThumbs.every((t) => /^\/api\/nf-obj\/[0-9a-f]{32}\/[^?]+\?w=160$/.test(t.imgSrc)),
        `after: 缩略图 src 应为内容寻址 ?w=160，实得 ${JSON.stringify(imgThumbs.map((t) => t.imgSrc))}`);
      const videoThumb = thumbs.find((t) => t.path === '/w/fav-6.mp4');
      assert.ok(videoThumb && !videoThumb.imgSrc && videoThumb.text === 'MP4', `after: 视频条目应为 MP4 角标（零请求），实得 ${JSON.stringify(videoThumb)}`);
    }

    const imageBytesFull = (report.phases.open.bytesByKind.fileFull || 0);
    const imageBytesThumb = (report.phases.open.bytesByKind.objThumb || 0);
    console.log(`READING ${JSON.stringify({
      tag: TAG, open: report.phases.open, search: report.phases.search, reopen: report.phases.reopen,
      openMediaBytes: report.phases.open.mediaBytes,
      fullImageBytes: imageBytesFull, thumbImageBytes: imageBytesThumb,
    })}`);
    if (OUT) {
      writeFileSync(join(OUT, `favorites-dupe-fetch-network-${TAG}.json`), JSON.stringify(report, null, 2) + '\n');
    }
    console.log(`favorites-dupe-fetch-network: GREEN (${EXPECT})`);
  } finally {
    await browser.close().catch(() => {});
    await new Promise((r) => server.close(r));
  }
}

main().catch((e) => {
  console.error(`favorites-dupe-fetch-network: FAIL ${e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e}`);
  process.exit(1);
});
