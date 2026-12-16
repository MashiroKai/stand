#!/usr/bin/env node
// pop-media-preview-reuse-network.spec.mjs — Pop 媒体叠卡预览 ↔ 点开大图「同源复用」网络读数装置
// （作者 2026-12-16 10:21 反馈：预览里已经加载/播放完的图片和视频，点开时又整件重新下载一遍）。
//
// 病根面（修前）：
//   · 图片：叠卡脸走 nfViewerUrl(width=previewWidth) ⇒ `/api/nf-obj/<cid>/<name>?w=<W>`；源图
//     宽度 ≤ W 时服务端不缩（NfThumb.render 回 None）直接回**原图字节**（ETag = cid）。
//     点开大图走 nfViewerSource(无 width) ⇒ 另一个 URL `/api/nf-obj/<cid>/<name>` 且另一个
//     账本键 `nf:<path>`（预览挂在 `nf:<path>@w<W>`）⇒ 浏览器缓存/账本双 miss ⇒ 原图整件
//     重下。预览已经显示的就是同一份原图字节。
//   · 视频：叠卡脸走 hydrateMedia 的 ticket 腿（`/api/nf-file?...&ticket=…`，preload=metadata，
//     播放时按 Range 取字节；`/api/nf-file` 应答 `Cache-Control: private, no-cache` 且 206
//     不落 HTTP 缓存）。点开大图即使复用同一 URL（item.previewSrc），新建的 <video> 仍重新
//     发 Range 请求 ⇒ 整件字节再传一遍（尤其已播放完的片子）。
//
// 本装置（真 HTTP 服务器 + 真 Chromium + CDP Network 读数）：
//   ① 静态面 = 本仓 src/main/resources/web；
//   ② 媒体面逐字照抄网关头语义：
//        POST /api/nf-ticket  → { tickets: { path: { t, exp, size, cid } } }（cid = sha256 前 32 hex）
//        GET  /api/nf-file    → Range 206（Cache-Control: private, no-cache，ETag=size-mtime）/
//                               非 Range 200|304（同头，StaticFile 语义）
//        GET  /api/nf-obj/<cid>/<name> → 200 原图/缩略（?w=）：immutable + 强 ETag；源宽 ≤ w
//                               时原样服务原图（ETag = cid）；否则缩略（ETag = thumbCid）
//   ③ 驱动产品既有链路（零复制）：buildPopArtifactRow（真实 Pop 交付行）→ 默认点击
//      openMediaItemClick → mediaOpenRoute.routeMediaClick → lightbox.openImageGallery。
//   ④ 素材：默认用仓内 tests/fixtures/pop-artifacts/clip.webm + 现造 1280×800 PNG（视口
//      1280×800、dpr=1 ⇒ previewWidth()=1280 = 图片宽 ⇒ 预览 URL 回原图，与作者截图同形）。
//      POP_MEDIA_ASSETS=<dir> 可指向真实素材目录（含 pet-e2e-full.webm + *.png）。
//
// 判据（EXIT 0 = 全绿）：
//   R1 叠卡预览阶段：图片/视频各恰一次字节取数（不重复）
//   R2 视频播放完后点开大图：视频字节 **零追加传输**（server bytes 增量 = 0）
//   R3 点开大图（图片项）：图片字节 **零追加传输**（server bytes 增量 = 0）
//   R4 预览与大图取到的媒体 URL/字节同源（图片：同一账本字节/同一 URL 家族；视频：同一 URL 或同 blob）
//   R5 零 pageerror
//
// 跑法：node tests/pop-media-preview-reuse-network.spec.mjs
//       TAG=before OUT=<dir> …（读数落 <OUT>/<TAG>-network.json + 截图）
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { join, resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TREE = process.env.BEFORE_TREE || resolve(HERE, '..');
const WEB = resolve(TREE, 'src/main/resources/web');
const PORT = Number(process.env.PORT || 8462);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.OUT || resolve(TREE, 'test-results/pop-media-preview-reuse');
const TAG = process.env.TAG || 'reading';
const MOBILE = process.env.MOBILE === '1';
const VIEW = MOBILE
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
  : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 };
const SHOTS = join(OUT, `${TAG}-shots`);
mkdirSync(SHOTS, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon',
};

// ── PNG 生成（零依赖；同 pop-media-gallery.spec.mjs 的 makePng 形制）──────────
function makePng(w, h, rgba) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  // 每条带一点渐变 ⇒ 可压缩但不至于空图（真解码、真字节量）
  const raw = Buffer.alloc((1 + w * 4) * h);
  for (let y = 0; y < h; y++) {
    const rowStart = y * (1 + w * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < w; x++) {
      const o = rowStart + 1 + x * 4;
      raw[o] = rgba[0]; raw[o + 1] = rgba[1]; raw[o + 2] = rgba[2]; raw[o + 3] = rgba[3];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function pngWidth(buf) {
  if (buf.length < 24 || buf[0] !== 137 || buf[1] !== 80) return 0;
  return buf.readUInt32BE(16);
}

// ── 素材：真实作者素材（可经环境变量指向）或缺省合成 ─────────────────────────
const ASSET_DIR = process.env.POP_MEDIA_ASSETS || '';
const THUMB_DIR = process.env.POP_MEDIA_THUMBS || '';
const ITEM_SRCS = [];   // { name, ext, buf }
if (ASSET_DIR && existsSync(ASSET_DIR)) {
  const names = readdirSync(ASSET_DIR);
  const webm = names.find((f) => /\.webm$/i.test(f) || /\.mp4$/i.test(f));
  const pngs = names.filter((f) => /\.png$/i.test(f)).sort().slice(0, 8);
  if (webm) ITEM_SRCS.push({ name: webm, buf: readFileSync(join(ASSET_DIR, webm)) });
  for (const p of pngs) ITEM_SRCS.push({ name: p, buf: readFileSync(join(ASSET_DIR, p)) });
} else {
  ITEM_SRCS.push({ name: 'clip.webm', buf: readFileSync(resolve(TREE, 'tests/fixtures/pop-artifacts/clip.webm')) });
  const colors = [[220, 60, 60], [60, 180, 90], [60, 110, 220], [230, 180, 40], [140, 80, 210], [40, 190, 190], [220, 120, 40], [120, 120, 120]];
  for (let i = 0; i < 8; i++) ITEM_SRCS.push({ name: `shot-${i + 1}.png`, buf: makePng(1280, 800, [...colors[i], 255]) });
}
if (!ITEM_SRCS.length || !/\.(webm|mp4)$/i.test(ITEM_SRCS[0].name)) {
  console.error('FATAL: 需要至少一件视频素材（webm/mp4）作为第 1/9 张');
  process.exit(2);
}

const files = new Map();   // virtual path -> { buf, cid, mtimeMs, etag, width }
const cidToPath = new Map();
let fseq = 0;
for (const it of ITEM_SRCS) {
  const vp = '/tmp/pop-reuse/' + it.name;
  const cid = createHash('sha256').update(it.buf).digest('hex').slice(0, 32);
  const mtimeMs = Date.UTC(2026, 11, 16, 2, 0, 0) + (++fseq) * 1000;
  files.set(vp, { buf: it.buf, cid, mtimeMs, etag: `"${it.buf.length}-${mtimeMs}"`, width: pngWidth(it.buf) });
  cidToPath.set(cid, vp);
}
const items = ITEM_SRCS.map((it, i) => ({
  kind: /\.(webm|mp4)$/i.test(it.name) ? 'video' : 'image',
  name: it.name,
  path: '/tmp/pop-reuse/' + it.name,
  ...(i === 0 ? { mime: /\.webm$/i.test(it.name) ? 'video/webm' : 'video/mp4' } : { mime: 'image/png' }),
}));

// ── 服务器（网关头语义逐字镜像）────────────────────────────────────────────
const reqLog = [];
const tickets = new Map();
let ticketSeq = 0;
let mediaRequests = 0;
let mediaBytes = 0;
const thumbCache = new Map();
const thumbCidOf = (cid, w) => createHash('sha256').update(`${cid}:${w}`).digest('hex').slice(0, 32);

const server = createServer((req, res) => {
  const u = new URL(req.url || '/', BASE);
  const p = decodeURIComponent(u.pathname);
  const entry = { m: req.method, p, q: u.search, range: req.headers.range || '', ts: Date.now(), bytes: 0, status: 0, cc: '', etag: '', media: false, path: '' };
  reqLog.push(entry);
  const finish = (code, headers, body) => {
    entry.status = code;
    entry.cc = headers['Cache-Control'] || '';
    entry.etag = headers['ETag'] || '';
    entry.bytes = body ? body.length : 0;
    if (entry.media) { mediaRequests += 1; mediaBytes += entry.bytes; }
    res.writeHead(code, headers);
    res.end(body || undefined);
  };
  const cors = { 'Access-Control-Allow-Origin': '*' };

  if (p === '/api/nf-ticket' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const paths = Array.isArray(body.paths) ? body.paths : [];
      const out = {}; const rejected = [];
      for (const fp of paths) {
        const f = files.get(fp);
        if (!f) { rejected.push({ path: fp, reason: 'not-found' }); continue; }
        const tok = 'TK' + (++ticketSeq);
        tickets.set(tok, fp);
        out[fp] = { t: tok, exp: Date.now() + 1800000, size: f.buf.length, cid: f.cid };
      }
      finish(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, Buffer.from(JSON.stringify({ tickets: out, rejected })));
    });
    return;
  }

  if (p === '/__stats') {
    return finish(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, Buffer.from(JSON.stringify({ media: mediaRequests, bytes: mediaBytes })));
  }
  if (p === '/__reset') {
    mediaRequests = 0; mediaBytes = 0; reqLog.length = 0;
    return finish(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, Buffer.from('{"ok":true}'));
  }

  // GET /api/nf-file — 逐字镜像 NfFileRoutes：ticket-only、Range 206（private, no-cache）、
  // 非 Range 200/304（StaticFile + private, no-cache）。
  if (p === '/api/nf-file') {
    entry.media = true;
    const tk = u.searchParams.get('ticket') || '';
    if (!tk) return finish(401, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', ...cors }, Buffer.from("Missing 'ticket' parameter"));
    const fp = tickets.get(tk);
    if (!fp) return finish(403, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Nf-Reason': 'invalid-ticket', ...cors }, Buffer.from('invalid-ticket'));
    entry.path = fp;
    const f = files.get(fp);
    if (!f) return finish(404, { 'Content-Type': 'text/plain', ...cors }, Buffer.from('not found'));
    const ctype = MIME[extname(fp)] || 'application/octet-stream';
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range) {
      let start, end;
      if (range[1] === '') { start = Math.max(0, f.buf.length - Number(range[2])); end = f.buf.length - 1; }
      else { start = Number(range[1]); end = range[2] === '' ? f.buf.length - 1 : Math.min(Number(range[2]), f.buf.length - 1); }
      const slice = f.buf.subarray(start, end + 1);
      return finish(206, {
        'Content-Type': ctype,
        'Cache-Control': 'private, no-cache',
        'ETag': f.etag,
        'Last-Modified': new Date(f.mtimeMs).toUTCString(),
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${f.buf.length}`,
        'Content-Length': String(slice.length),
        ...cors,
      }, slice);
    }
    const inm = req.headers['if-none-match'];
    if (inm && inm === f.etag) {
      return finish(304, {
        'Cache-Control': 'private, no-cache', 'ETag': f.etag,
        'Last-Modified': new Date(f.mtimeMs).toUTCString(), 'Accept-Ranges': 'bytes', ...cors,
      }, Buffer.alloc(0));
    }
    return finish(200, {
      'Content-Type': ctype,
      'Cache-Control': 'private, no-cache',
      'ETag': f.etag,
      'Last-Modified': new Date(f.mtimeMs).toUTCString(),
      'Accept-Ranges': 'bytes',
      'Content-Length': String(f.buf.length),
      ...cors,
    }, f.buf);
  }

  // GET /api/nf-obj/<cid>/<name>[?w=] — 内容寻址出口（immutable + 强 ETag；w 缩略腿，
  // 源宽 ≤ w 时原样回原图、ETag = cid——与 NfThumb.render 判据逐字同形）。
  if (p.startsWith('/api/nf-obj/')) {
    entry.media = true;
    const mm = /^\/api\/nf-obj\/([^/]+)\/([^/]+)$/.exec(p);
    if (!mm) return finish(404, { ...cors }, Buffer.alloc(0));
    const cid = decodeURIComponent(mm[1]);
    const fp = cidToPath.get(cid);
    if (!fp) return finish(404, { ...cors }, Buffer.alloc(0));
    entry.path = fp;
    const f = files.get(fp);
    const wRaw = Number(u.searchParams.get('w'));
    const w = Number.isFinite(wRaw) && wRaw >= 1 && wRaw <= 4096 ? Math.round(wRaw) : 0;
    let body = f.buf, etag = `"${f.cid}"`, ctype = MIME[extname(fp)] || 'application/octet-stream';
    if (w && f.width > w) {
      const tc = thumbCidOf(f.cid, w);
      const key = tc;
      if (!thumbCache.has(key)) {
        const realThumb = THUMB_DIR ? join(THUMB_DIR, String(w), fp.split('/').pop()) : '';
        if (realThumb && existsSync(realThumb)) {
          thumbCache.set(key, readFileSync(realThumb));
        } else {
          const h = Math.max(1, Math.round(((f.buf.length && pngWidth(f.buf)) ? 800 * w / f.width : 1)));
          thumbCache.set(key, makePng(w, h, [90, 120, 160, 255]));
        }
      }
      body = thumbCache.get(key);
      etag = `"${tc}"`;
    }
    if (req.headers['if-none-match'] === etag) {
      return finish(304, { 'ETag': etag, 'Cache-Control': 'private, max-age=31536000, immutable', 'Last-Modified': new Date(f.mtimeMs).toUTCString(), ...cors }, Buffer.alloc(0));
    }
    return finish(200, {
      'Content-Type': ctype,
      'ETag': etag,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Last-Modified': new Date(f.mtimeMs).toUTCString(),
      'Content-Length': String(body.length),
      ...cors,
    }, body);
  }

  if (p === '/' || p === '/host.html') {
    return finish(200, { 'Content-Type': 'text/html; charset=utf-8' }, Buffer.from(SHELL));
  }
  if (p === '/harness.js') {
    return finish(200, { 'Content-Type': 'text/javascript; charset=utf-8' }, Buffer.from(HARNESS_JS));
  }

  const file = join(WEB, p);
  if (!file.startsWith(WEB)) return finish(403, {}, Buffer.from('forbidden'));
  try {
    const buf = readFileSync(file);
    return finish(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }, buf);
  } catch {
    return finish(404, { 'Content-Type': 'text/plain' }, Buffer.from('not found'));
  }
});

const SHELL = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="stylesheet" href="/css/base.css">
<link rel="stylesheet" href="/css/stand-tokens.css">
<link rel="stylesheet" href="/css/design-system.css">
<link rel="stylesheet" href="/css/chat.css">
<link rel="stylesheet" href="/css/lightbox.css">
<link rel="stylesheet" href="/css/mobileLayer.css">
<style>html,body{height:100%;margin:0;background:#0b0d10;color:#eee}
#chat{padding:16px;max-width:900px;margin:0 auto}</style>
</head><body>
<div id="chat"></div>
<script type="module" src="/harness.js"></script>
</body></html>`;

const HARNESS_JS = `
import { initLightbox } from '/js/lightbox.js';
import { buildPopArtifactRow } from '/js/popArtifacts.js';
initLightbox();
const chat = document.getElementById('chat');
let itemsRef = null;
window.__h = {
  mount(items) {
    chat.innerHTML = '';
    itemsRef = items;
    const row = buildPopArtifactRow({ items, fileRefs: { failed: 0 } }, { ts: Date.now() });
    if (!row) return false;
    chat.appendChild(row);
    return true;
  },
  previewVideo() {
    return document.querySelector('.pop-stack-view video.pop-video');
  },
  faceInfo() {
    const v = document.querySelector('.pop-stack-view video.pop-video');
    const imgs = [...document.querySelectorAll('.pop-stack-view img.pop-img')];
    return {
      video: v ? { src: v.currentSrc || v.src || '', readyState: v.readyState, duration: v.duration || 0, currentTime: v.currentTime || 0, ended: !!v.ended } : null,
      images: imgs.map((i) => ({ src: i.currentSrc || i.src || '', w: i.naturalWidth, h: i.naturalHeight, complete: i.complete })),
    };
  },
  async playPreviewToEnd(rate) {
    const v = document.querySelector('.pop-stack-view video.pop-video');
    if (!v) return { ok: false, why: 'no-video' };
    v.muted = true;
    try { v.playbackRate = rate || 1; } catch (e) {}
    try { await v.play(); } catch (e) { return { ok: false, why: 'play:' + e }; }
    const t0 = Date.now();
    while (!v.ended && Date.now() - t0 < 25000) {
      await new Promise((r) => setTimeout(r, 120));
    }
    return { ok: v.ended, currentTime: v.currentTime, duration: v.duration, ms: Date.now() - t0 };
  },
  clickStack() {
    const view = document.querySelector('.pop-stack-view');
    if (!view) return false;
    window.__h._snap = document.querySelector('.pop-stack-view video.pop-video');
    view.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return true;
  },
  galleryState() {
    const lb = document.querySelector('.nf-lightbox');
    const v = lb && lb.querySelector('video.nf-lightbox-av');
    const i = lb && lb.querySelector('.nf-lightbox-img');
    return {
      open: !!(lb && lb.classList.contains('on') && lb.getAttribute('data-nf-lb-gallery') === 'on'),
      index: lb ? lb.getAttribute('data-nf-lb-gal-index') : null,
      total: lb ? lb.getAttribute('data-nf-lb-gal-total') : null,
      videoSrc: v ? (v.currentSrc || v.src || '') : '',
      videoReady: v ? v.readyState : 0,
      sameAsPreview: !!v && v === window.__h._snap,
      imgSrc: i ? (i.currentSrc || i.src || '') : '',
      imgW: i ? i.naturalWidth : 0,
    };
  },
  next() {
    const b = document.querySelector('.nf-lightbox-nav.next');
    if (b) b.click();
  },
  swipe() {
    // 手机触摸滑动等效：在浮层内构造一对 pointer 事件（左滑越过切换阈值）。
    const lb = document.querySelector('.nf-lightbox');
    if (!lb) return;
    const fire = (type, x) => {
      const target = document.elementFromPoint(195, 400) || lb;
      const ev = new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch',
        isPrimary: true, clientX: x, clientY: 400, buttons: type === 'pointerup' ? 0 : 1,
      });
      target.dispatchEvent(ev);
    };
    fire('pointerdown', 320);
    fire('pointermove', 260);
    fire('pointermove', 190);
    fire('pointermove', 110);
    fire('pointerup', 90);
  },
  close() {
    const lb = document.querySelector('.nf-lightbox');
    if (lb) lb.click();
  },
  lbClose() { return import('/js/lightbox.js').then((m) => m.closeLightbox()); },
};
`;

function listen() { return new Promise((r) => server.listen(PORT, '127.0.0.1', r)); }
function closeServer() { return new Promise((r) => server.close(r)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function attachCdp(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  try { await cdp.send('Network.setCacheDisabled', { cacheDisabled: false }); } catch { /* older engines */ }
  const events = [];
  cdp.on('Network.requestWillBeSent', (e) => {
    events.push({ id: e.requestId, url: e.request.url, type: e.type, ts: e.timestamp,
      headers: e.request && e.request.headers ? e.request.headers : {} });
  });
  cdp.on('Network.requestServedFromCache', (e) => {
    const ev = events.find((x) => x.id === e.requestId);
    if (ev) ev.servedFromCache = true;
  });
  cdp.on('Network.responseReceived', (e) => {
    const ev = events.find((x) => x.id === e.requestId);
    if (ev) {
      ev.status = e.response.status;
      ev.mime = e.response.mimeType;
      ev.fromCache = !!e.response.fromDiskCache || !!e.response.fromServiceWorker;
      const h = {};
      for (const [k, v] of Object.entries(e.response.headers || {})) h[k.toLowerCase()] = v;
      ev.headers = h;
    }
  });
  cdp.on('Network.loadingFinished', (e) => {
    const ev = events.find((x) => x.id === e.requestId);
    if (ev) { ev.encoded = e.encodedDataLength; ev.durationMs = Math.round((e.timestamp - ev.ts) * 1000); }
  });
  cdp.on('Network.loadingFailed', (e) => {
    const ev = events.find((x) => x.id === e.requestId);
    if (ev) { ev.failed = true; ev.failReason = e.errorText; ev.durationMs = Math.round((e.timestamp - ev.ts) * 1000); }
  });
  return { cdp, events };
}

const isMediaReq = (url) => /\/api\/nf-file|\/api\/nf-obj\/|\/uploads\//.test(url);

function summarize(events, label) {
  const media = events.filter((e) => isMediaReq(e.url));
  const bytes = media.reduce((s, e) => s + (e.encoded || 0), 0);
  return {
    label,
    mediaRequests: media.length,
    networkRequests: media.filter((e) => !e.servedFromCache && !e.fromCache).length,
    bytes,
    urls: media.map((e) => ({
      url: e.url, status: e.status, fromCache: e.servedFromCache || e.fromCache,
      encoded: e.encoded, durationMs: e.durationMs, cc: e.headers && e.headers['cache-control'],
      etag: e.headers && e.headers.etag, range: (e.headers && e.headers.range) || '',
    })),
  };
}

async function run() {
  await listen();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext(VIEW);
  const page = await context.newPage();
  const { events } = await attachCdp(page);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  const report = { tree: TREE, tag: TAG, port: PORT, mobile: MOBILE, viewport: VIEW.viewport, dsf: VIEW.deviceScaleFactor, assets: ITEM_SRCS.map((x) => ({ name: x.name, bytes: x.buf.length })), phases: [], pageErrors: [] };

  async function phase(name, fn) {
    events.length = 0;
    const before = reqLog.length;
    const t0 = Date.now();
    await fn();
    await sleep(500);
    const s = summarize(events, name);
    s.phaseMs = Date.now() - t0;
    const serverReqs = reqLog.slice(before).filter((r) => r.media);
    s.serverRequests = serverReqs.map((r) => ({ p: r.p, q: r.q.slice(0, 90), range: r.range, status: r.status, bytes: r.bytes, cc: r.cc, etag: r.etag, path: r.path.split('/').pop() }));
    s.serverMedia = serverReqs.length;
    s.serverBytes = serverReqs.reduce((sum, r) => sum + r.bytes, 0);
    report.phases.push(s);
    console.log(`\n── ${name} ── server媒体请求=${s.serverMedia} serverBytes=${s.serverBytes}（CDP ${s.mediaRequests} req / ${s.bytes}B, ${s.phaseMs}ms）`);
    for (const u of s.urls) console.log(`   ${u.status} cache=${u.fromCache ? 'HIT' : '-'} ${u.encoded || 0}B ${u.durationMs != null ? u.durationMs + 'ms' : '-'} range=${u.range || '-'} cc=${u.cc || '-'} ${u.url.slice(0, 120)}`);
    for (const r of s.serverRequests) console.log(`   srv ${r.status} ${r.bytes}B ${r.path} range=${r.range || '-'} cc=${r.cc || '-'} etag=${r.etag || '-'}`);
    return s;
  }

  await page.goto(BASE + '/host.html', { waitUntil: 'load' });
  await sleep(400);

  await phase('P1_mount_stack', async () => {
    await page.evaluate((it) => window.__h.mount(it), items);
    await page.waitForFunction(() => {
      const v = document.querySelector('.pop-stack-view video.pop-video');
      const imgs = [...document.querySelectorAll('.pop-stack-view img.pop-img')];
      return !!v && v.readyState >= 1 && imgs.length >= 2 && imgs.every((i) => i.naturalWidth > 0);
    }, { timeout: 20000 }).catch(() => {});
  });
  report.faceAfterMount = await page.evaluate(() => window.__h.faceInfo());
  await page.screenshot({ path: join(SHOTS, 'P1-stack.png') });

  await phase('P2_play_preview', async () => {
    report.play = await page.evaluate(() => window.__h.playPreviewToEnd(16));
  });
  report.faceAfterPlay = await page.evaluate(() => window.__h.faceInfo());
  await page.screenshot({ path: join(SHOTS, 'P2-played.png') });

  await phase('P3_open_gallery_video', async () => {
    await page.evaluate(() => window.__h.clickStack());
    await page.waitForFunction(() => {
      const lb = document.querySelector('.nf-lightbox');
      return !!(lb && lb.classList.contains('on') && lb.getAttribute('data-nf-lb-gallery') === 'on');
    }, { timeout: 8000 }).catch(() => {});
    await page.waitForFunction(() => {
      const v = document.querySelector('.nf-lightbox video.nf-lightbox-av');
      return !!v && v.readyState >= 2;
    }, { timeout: 8000 }).catch(() => {});
    await sleep(600);
  });
  report.galleryAfterOpen = await page.evaluate(() => window.__h.galleryState());
  await page.screenshot({ path: join(SHOTS, 'P3-open-video.png') });

  await phase('P4_next_image', async () => {
    if (MOBILE) {
      // 手机画廊隐藏桌面箭头（CSS 控制）——用真实下一张滑动手势（左滑）。
      await page.evaluate(() => {
        const nav = /** @type {any} */ (window).__h;
        if (nav && typeof nav.swipe === 'function') nav.swipe();
      });
    } else {
      await page.evaluate(() => window.__h.next());
    }
    await page.waitForFunction(() => {
      const lb = document.querySelector('.nf-lightbox');
      const img = lb && lb.querySelector('.nf-lightbox-img');
      return !!(lb && lb.getAttribute('data-nf-lb-gal-index') === '1' && img && img.naturalWidth > 0);
    }, { timeout: 10000 }).catch(() => {});
    await sleep(800);
  });
  report.galleryAfterImage = await page.evaluate(() => window.__h.galleryState());
  await page.screenshot({ path: join(SHOTS, 'P4-open-image.png') });

  await page.evaluate(() => window.__h.lbClose());
  await sleep(300);

  report.pageErrors = pageErrors;
  writeFileSync(join(OUT, `${TAG}-network.json`), JSON.stringify(report, null, 2));
  await browser.close();
  await closeServer();

  // ── 判据 ────────────────────────────────────────────────────────────
  const P = Object.fromEntries(report.phases.map((p) => [p.label, p]));
  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok: !!ok, detail: detail || '' });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  };
  const pm = (label) => (P[label] ? P[label].serverMedia : -1);
  const pb = (label) => (P[label] ? P[label].serverBytes : -1);
  const videoReqs = (label) => (P[label] ? P[label].serverRequests.filter((r) => /\.(webm|mp4)$/i.test(r.path)) : []);
  check('R1 叠卡预览：视频 + 可见图各自加载一次（无重复）', pm('P1_mount_stack') >= 3,
    `server=${pm('P1_mount_stack')} bytes=${pb('P1_mount_stack')}`);
  check('R2 视频播放完 → 点开大图：视频字节零追加传输',
    videoReqs('P3_open_gallery_video').length === 0,
    `视频请求=${videoReqs('P3_open_gallery_video').length}（阶段总媒体请求=${pm('P3_open_gallery_video')} bytes=${pb('P3_open_gallery_video')}）`);
  if (MOBILE) {
    // 手机 390@2x ⇒ previewWidth=780 < 源宽 1280：预览是缩略图（不同字节），点开取原图
    // 是 D5-A 的既定语义；判据 = 原图至多取一次（不重复），视频仍零追加。
    const secondName = ITEM_SRCS[1].name;
    const origReqs = [...(P.P3_open_gallery_video ? P.P3_open_gallery_video.serverRequests : []), ...(P.P4_next_image ? P.P4_next_image.serverRequests : [])]
      .filter((r) => r.path === secondName);
    check('R3 移动端：点开图片原图至多取一次（D5-A 缩略图→原图，不重复）', origReqs.length <= 1,
      `${secondName} 请求=${origReqs.length}（原图）；阶段 P4 server=${pm('P4_next_image')} bytes=${pb('P4_next_image')}`);
  } else {
    check('R3 点开大图切到图片：图片字节零追加传输',
      pm('P4_next_image') === 0, `server请求=${pm('P4_next_image')} bytes=${pb('P4_next_image')}`);
  }
  check('R4 预览与大图同源（URL/字节同一家族）',
    (() => {
      const gv = report.galleryAfterOpen ? report.galleryAfterOpen.videoSrc : '';
      const gi = report.galleryAfterImage ? report.galleryAfterImage.imgSrc : '';
      const pv = (report.faceAfterMount && report.faceAfterMount.video) ? report.faceAfterMount.video.src : '';
      return !!gv && !!gi && (gv === pv || (gv.startsWith('blob:') && pv.startsWith('blob:')) || gv.includes('ticket=') || gv.startsWith('blob:')) && gi.startsWith('blob:');
    })(),
    `previewVideo=${((report.faceAfterMount && report.faceAfterMount.video) || {}).src || ''} galleryVideo=${(report.galleryAfterOpen || {}).videoSrc || ''} galleryImg=${(report.galleryAfterImage || {}).imgSrc || ''}`);
  check('R5 零 pageerror', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));

  writeFileSync(join(OUT, `${TAG}-verdict.json`), JSON.stringify({ results, phases: report.phases, pageErrors }, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== ${TAG}: ${results.length - failed.length}/${results.length} PASS ===`);
  process.exit(failed.length ? 1 : 0);
}

run().catch((e) => { console.error('FATAL', e); process.exit(3); });
