#!/usr/bin/env node
// chat-image-cid-cache-network.spec.mjs — 聊天媒体面内容寻址（cid）腿网络读数装置
// （作者 2026-12-16 22:46 反馈：「都显示了 但是加载很慢 明明上面已经有同样的文件
// 缓存了 但是还是加载了很久 我们能不能对数据进行缓存加对象存储复用？」）
//
// 断言面（真 HTTP 服务器 + 真 Chromium + CDP Network，路由/头语义逐字镜像网关）：
//   · POST /api/nf-ticket            → { tickets: { path: { t, exp, size, cid } } }
//   · GET  /api/nf-obj/<cid>/<name>  → 原图/缩略（?w=）；强 ETag + immutable；
//                                      凭据 = 会话 cookie（URL 无 ticket/token）
//   · GET  /api/nf-file?path&ticket  → 既有票据腿（Range 206；private, no-cache）
//
// 判据（EXIT 0 = 全绿）：
//   K1  Pop 叠卡脸：3 张图各恰一次 `/api/nf-obj/<cid>/<name>?w=<previewWidth>`
//       （immutable + 强 ETag；URL 不含 ticket/token；凭据在 Cookie 头）
//   K2  灯箱点开原图：`/api/nf-obj/<cid>/<name>`（无 ?w=、无 ticket；取原件恰一次）
//   K3  同路径第二次点开：零服务端媒体请求、零字节（账本命中）
//   K4  消息内联图（同 path，Pop 已加载过）：零媒体请求、零 nf-ticket 请求（账本
//       同一 `nf:<path>@w<W>` 键命中）；内联图 src blob 且 data-nf-md-path 正确；
//       data-nf-md-fb 是 cid-first URL（无 ticket）
//   K5  另一浏览上下文（新页面，无账本）：同 path 内联图命中浏览器 HTTP 缓存
//       → 0 服务端媒体字节请求（同 cid URL = 同一条 cid 记录）
//   K6  点开消息内联图（跨腿 叠卡脸/灯箱 → 内联图 → 灯箱）：同一 cid；零媒体请求
//   K7  Card/iframe 腿（injectTickets）：URL = `/api/nf-obj/<cid>/<name>`；
//       Card 已取 ⇒ 灯箱同对象零服务端媒体请求（跨腿同 cid 记录）
//   K8  md 图片候选级联（alt）：alt URL 为 cid URL；切换后 data-nf-md-path 同步
//       为真实生效路径；图真出帧
//   K9  范围边界：视频仍走 `/api/nf-file?...&ticket=`（Range 腿保留）
//   K10 无 cid 回落（>64MiB 等价物）：诚实回落 `/api/nf-file?...&ticket=` 且出图
//   K11 零 pageerror
//
// 跑法：node tests/chat-image-cid-cache-network.spec.mjs
//       OUT=<dir> TAG=after …；BEFORE_TREE=<broken-tree> 可验红
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { join, resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TREE = process.env.BEFORE_TREE || resolve(HERE, '..');
const WEB = resolve(TREE, 'src/main/resources/web');
const PORT = Number(process.env.PORT || 8469);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.OUT || resolve(TREE, 'test-results/chat-image-cid-cache');
const TAG = process.env.TAG || 'after';
const SHOTS = join(OUT, `${TAG}-shots`);
mkdirSync(SHOTS, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon',
};

// ── PNG 生成（同 pop-media-preview-reuse.spec.mjs 的 makePng 形制）──────────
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
  const raw = Buffer.alloc((1 + w * 4) * h);
  for (let y = 0; y < h; y++) {
    const rowStart = y * (1 + w * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < w; x++) {
      const o = rowStart + 1 + x * 4;
      // 轻微渐变（真可压缩非空图；同色大图仍很小）
      raw[o] = (rgba[0] + ((x + y) & 7)) & 0xff;
      raw[o + 1] = rgba[1];
      raw[o + 2] = rgba[2];
      raw[o + 3] = rgba[3];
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
function pngHeight(buf) {
  if (buf.length < 24 || buf[0] !== 137 || buf[1] !== 80) return 0;
  return buf.readUInt32BE(20);
}

// ── 虚拟文件（真实作者复现路径字形：C:/Users/admin/.stand/...）─────────────────
// 源宽 1536 > 视口 1280 ⇒ Pop 脸取缩略（?w=1280），点开取原图（1536）——D5-A 同形。
const files = new Map();   // virtual path → { buf, cid, noCid, failGet, mtimeMs, etag, width, height }
const cidToEntry = new Map();
let fseq = 0;
function addFile(vp, buf, opts = {}) {
  const cid = createHash('sha256').update(buf).digest('hex').slice(0, 32);
  const mtimeMs = Date.UTC(2026, 11, 16, 14, 40, 0) + (++fseq) * 1000;
  const entry = {
    path: vp, buf, cid, noCid: !!opts.noCid, failGet: !!opts.failGet,
    mtimeMs, etag: `"${buf.length}-${mtimeMs}"`, width: pngWidth(buf), height: pngHeight(buf),
  };
  files.set(vp, entry);
  if (!opts.failGet) cidToEntry.set(cid, entry);
  return entry;
}
const DIR = 'C:/Users/admin/.stand/pop-test';
const SHOTS_SRC = [
  { name: 'shot-1.png', color: [220, 60, 60, 255] },
  { name: 'shot-2.png', color: [60, 180, 90, 255] },
  { name: 'shot-3.png', color: [60, 110, 220, 255] },
].map(({ name, color }) => addFile(`${DIR}/${name}`, makePng(1536, 1024, color)));
const NOCID = addFile(`${DIR}/nocid.png`, makePng(400, 300, [230, 180, 40, 255]), { noCid: true });
const CARD_IMG = addFile(`${DIR}/card.png`, makePng(1536, 1024, [40, 190, 190, 255]));
const CASCADE_DOC = '/tmp/proj/.stand/docs/design/doc.md';
const CASCADE_BAD = addFile('/tmp/proj/.stand/docs/design/cascade.png', makePng(320, 240, [10, 20, 30, 255]), { failGet: true });
const CASCADE_OK = addFile('/tmp/proj/.stand/docs/attachments/cascade.png', makePng(360, 240, [140, 80, 210, 255]));
// 视频：仍走票据/Range 腿（不内容寻址）
const VIDEO_BUF = readFileSync(resolve(TREE, 'tests/fixtures/pop-artifacts/clip.webm'));
const VIDEO = addFile(`${DIR}/clip.webm`, VIDEO_BUF);
// 注意：视频文件虽在 files 表（可铸票拿票），前端 isStreamingPath 保证不出 cid URL。

// ── 服务器（NfFileRoutes 语义镜像）──────────────────────────────────────────
const VALID_SESSION = 'SESS-VALID';
const SESSION_COOKIE = 'stand_session';
const IMMUTABLE = 'private, max-age=31536000, immutable';
const reqLog = [];
const tickets = new Map();
let ticketSeq = 0;
let objBodyRequests = 0;
let objBodyBytes = 0;
let fileBodyRequests = 0;
let fileBodyBytes = 0;
let mediaRequests = 0;
const thumbCidOf = (cid, w) => createHash('sha256').update(`${cid}:${w}`).digest('hex').slice(0, 32);
const thumbCache = new Map();

function cookiesOf(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

const server = createServer((req, res) => {
  const u = new URL(req.url || '/', BASE);
  const p = decodeURIComponent(u.pathname);
  const entry = {
    m: req.method, p, q: u.search, range: req.headers.range || '',
    ts: Date.now(), bytes: 0, status: 0, cc: '', etag: '', media: false,
    path: '', cid: '', w: 0, hasCookie: !!cookiesOf(req)[SESSION_COOKIE],
    hasAuth: !!req.headers.authorization,
  };
  reqLog.push(entry);
  const finish = (code, headers, body) => {
    entry.status = code;
    entry.cc = headers['Cache-Control'] || '';
    entry.etag = headers['ETag'] || '';
    entry.bytes = body ? body.length : 0;
    res.writeHead(code, headers);
    res.end(body || undefined);
  };
  const isMediaPath = p === '/api/nf-file' || p.startsWith('/api/nf-obj/') || p.startsWith('/uploads/');
  if (isMediaPath) { mediaRequests += 1; entry.media = true; }

  // ── 铸票：凭据 = 会话 cookie；应答并键 cid（>64MiB 等价物 noCid 不带 cid）──
  if (p === '/api/nf-ticket' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (cookiesOf(req)[SESSION_COOKIE] !== VALID_SESSION) {
        return finish(401, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }, Buffer.from('credential-required'));
      }
      let parsed = {};
      try { parsed = JSON.parse(raw || '{}'); } catch { parsed = {}; }
      const paths = Array.isArray(parsed.paths) ? parsed.paths : [];
      const outTickets = {}; const rejected = [];
      for (const fp of paths) {
        const f = files.get(fp);
        if (!f) { rejected.push({ path: fp, reason: 'not-found' }); continue; }
        const tk = 'TK' + (++ticketSeq);
        tickets.set(tk, fp);
        const row = { t: tk, exp: Date.now() + 1800_000, size: f.buf.length };
        if (!f.noCid) row.cid = f.cid;
        outTickets[fp] = row;
      }
      finish(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        Buffer.from(JSON.stringify({ tickets: outTickets, rejected })));
    });
    return;
  }

  // ── 内容寻址出口（既有端点）：凭据 = cookie；强 ETag；immutable；?w= 缩略腿 ──
  if (p.startsWith('/api/nf-obj/')) {
    const segs = p.split('/').filter(Boolean); // ['api','nf-obj',cid,name]
    const cid = segs[2] || '';
    entry.cid = cid;
    const jar = cookiesOf(req);
    if (!Object.prototype.hasOwnProperty.call(jar, SESSION_COOKIE)) {
      return finish(401, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Nf-Reason': 'credential-required' }, Buffer.from('authentication required'));
    }
    if (jar[SESSION_COOKIE] !== VALID_SESSION) {
      return finish(403, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Nf-Reason': 'credential-required' }, Buffer.from('Invalid session'));
    }
    if (!/^[0-9a-f]{32}$/.test(cid)) return finish(404, { 'Cache-Control': 'no-store' }, Buffer.from(''));
    const f = cidToEntry.get(cid);
    if (!f) return finish(404, { 'Cache-Control': 'no-store' }, Buffer.from(''));
    entry.path = f.path;
    const wRaw = Number(u.searchParams.get('w'));
    const w = Number.isFinite(wRaw) && wRaw >= 1 && wRaw <= 4096 ? Math.round(wRaw) : 0;
    entry.w = w;
    let body = f.buf, etag = `"${f.cid}"`;
    let ctype = MIME[extname(f.path)] || 'application/octet-stream';
    if (w && f.width > w) {
      const tc = thumbCidOf(f.cid, w);
      if (!thumbCache.has(tc)) {
        const h = Math.max(1, Math.round(f.height * (w / f.width)));
        thumbCache.set(tc, makePng(w, h, [90, 120, 160, 255]));
      }
      body = thumbCache.get(tc);
      etag = `"${tc}"`;
      ctype = 'image/png';
    }
    const lm = new Date(f.mtimeMs).toUTCString();
    const inm = req.headers['if-none-match'];
    if (inm && inm.split(',').map((s) => s.trim()).includes(etag)) {
      return finish(304, { ETag: etag, 'Cache-Control': IMMUTABLE, 'Last-Modified': lm }, Buffer.alloc(0));
    }
    if (entry.status === 0) { objBodyRequests += 1; objBodyBytes += body.length; }
    return finish(200, {
      'Content-Type': ctype, ETag: etag, 'Cache-Control': IMMUTABLE,
      'Last-Modified': lm, 'Content-Length': String(body.length),
    }, body);
  }

  // ── 既有票据路由（Range/视频/无 cid 回落；逐字保留）────────────────────
  if (p === '/api/nf-file') {
    const tk = u.searchParams.get('ticket') || '';
    if (!tk) return finish(401, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }, Buffer.from("Missing 'ticket' parameter"));
    const fp = tickets.get(tk);
    if (!fp) return finish(403, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Nf-Reason': 'invalid-ticket' }, Buffer.from('invalid-ticket'));
    const f = files.get(fp);
    if (!f) return finish(404, { 'Content-Type': 'text/plain' }, Buffer.from('not found'));
    entry.path = fp;
    const ctype = MIME[extname(fp)] || 'application/octet-stream';
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range) {
      let start, end;
      if (range[1] === '') { start = Math.max(0, f.buf.length - Number(range[2])); end = f.buf.length - 1; }
      else { start = Number(range[1]); end = range[2] === '' ? f.buf.length - 1 : Math.min(Number(range[2]), f.buf.length - 1); }
      const slice = f.buf.subarray(start, end + 1);
      fileBodyRequests += 1; fileBodyBytes += slice.length;
      return finish(206, {
        'Content-Type': ctype, 'Cache-Control': 'private, no-cache', ETag: f.etag,
        'Last-Modified': new Date(f.mtimeMs).toUTCString(), 'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${f.buf.length}`, 'Content-Length': String(slice.length),
      }, slice);
    }
    if (entry.status === 0) { fileBodyRequests += 1; fileBodyBytes += f.buf.length; }
    return finish(200, {
      'Content-Type': ctype, 'Cache-Control': 'private, no-cache', ETag: f.etag,
      'Last-Modified': new Date(f.mtimeMs).toUTCString(), 'Accept-Ranges': 'bytes',
      'Content-Length': String(f.buf.length),
    }, f.buf);
  }

  if (p === '/__stats') {
    return finish(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      Buffer.from(JSON.stringify({ media: mediaRequests, objBodyRequests, objBodyBytes, fileBodyRequests, fileBodyBytes })));
  }
  if (p === '/__reset') {
    mediaRequests = 0; objBodyRequests = 0; objBodyBytes = 0; fileBodyRequests = 0; fileBodyBytes = 0;
    reqLog.length = 0;
    return finish(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, Buffer.from('{"ok":true}'));
  }
  if (p === '/' || p === '/host.html') {
    return finish(200, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Set-Cookie': `${SESSION_COOKIE}=${VALID_SESSION}; Path=/; HttpOnly`,
    }, Buffer.from(SHELL));
  }
  if (p === '/harness.js') {
    return finish(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' }, Buffer.from(HARNESS_JS));
  }

  const file = join(WEB, p);
  if (!file.startsWith(WEB)) return finish(403, {}, Buffer.from('forbidden'));
  try {
    const buf = readFileSync(file);
    return finish(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }, buf);
  } catch { return finish(404, { 'Content-Type': 'text/plain' }, Buffer.from('not found')); }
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
#chat{padding:16px;max-width:1000px;margin:0 auto}</style>
</head><body>
<div id="chat"></div>
<script type="module" src="/harness.js"></script>
</body></html>`;

const HARNESS_JS = `
import { initLightbox, openImageGallery, closeLightbox } from '/js/lightbox.js';
import { buildPopArtifactRow } from '/js/popArtifacts.js';
import { enhanceChatMarkdownImages } from '/js/chatMdImages.js';
import { resolveRelativeImages } from '/js/mdImagePass.js';
import { nfCacheStats, nfCacheReset } from '/js/nfFileCache.js';
import * as nfTicket from '/js/nfTicket.js';
initLightbox();
const chat = document.getElementById('chat');
let frame = null;
const fetchLog = [];
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : (input && input.url) || String(input);
  fetchLog.push({ url, cache: (init && init.cache) || '', range: (init && init.headers && init.headers.Range) || '' });
  return nativeFetch(input, init);
};
window.__h = {
  resetFetchLog() { fetchLog.length = 0; },
  fetchLog() { return fetchLog.slice(); },
  async resetLedger() { await nfCacheReset(); return true; },
  mountPop(items) {
    chat.innerHTML = '';
    document.querySelectorAll('iframe').forEach((f) => f.remove());
    const row = buildPopArtifactRow({ items, fileRefs: { failed: 0 } }, { ts: Date.now() });
    if (!row) return false;
    chat.appendChild(row);
    return true;
  },
  faceInfo() {
    const imgs = [...document.querySelectorAll('.pop-stack-area img.pop-img, .pop-media-flat img.pop-img')];
    const vids = [...document.querySelectorAll('.pop-stack-area video.pop-video, .pop-media-flat video.pop-video')];
    return {
      images: imgs.map((i) => ({ src: i.currentSrc || i.src || '', w: i.naturalWidth, h: i.naturalHeight })),
      videos: vids.map((v) => ({ src: v.currentSrc || v.src || '', ready: v.readyState })),
    };
  },
  clickStack() {
    const view = document.querySelector('.pop-stack-view');
    if (!view) return false;
    view.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return true;
  },
  galleryState() {
    const lb = document.querySelector('.nf-lightbox');
    const i = lb && lb.querySelector('.nf-lightbox-img');
    return {
      open: !!(lb && lb.classList.contains('on') && lb.getAttribute('data-nf-lb-gallery') === 'on'),
      index: lb ? lb.getAttribute('data-nf-lb-gal-index') : null,
      imgSrc: i ? (i.currentSrc || i.src || '') : '',
      imgW: i ? i.naturalWidth : 0,
      imgH: i ? i.naturalHeight : 0,
    };
  },
  lbClose() { closeLightbox(); },
  async addChatBubble(path, alt) {
    const bubble = document.createElement('div');
    bubble.className = 'bubble ai';
    bubble.dataset.probe = alt || 'inline';
    bubble.innerHTML = '<p><img class="nf-zoom-img" alt="' + (alt || 'inline') + '" src="' + path + '"></p>';
    chat.appendChild(bubble);
    await enhanceChatMarkdownImages(bubble);
    return true;
  },
  inlineInfo(alt) {
    const img = [...document.querySelectorAll('#chat img.nf-zoom-img')].find((i) => i.getAttribute('alt') === alt);
    if (!img) return null;
    return {
      src: img.currentSrc || img.src || '',
      w: img.naturalWidth, h: img.naturalHeight,
      path: img.dataset.nfMdPath || '',
      fb: img.dataset.nfMdFb || '',
      alt: img.dataset.nfMdAlt || '',
      altPaths: img.dataset.nfMdAltPaths || '',
      failed: !!img.closest('.nf-md-img-fail, [data-nf-md-img-fail]'),
    };
  },
  clickInline(alt) {
    const img = [...document.querySelectorAll('#chat img.nf-zoom-img')].find((i) => i.getAttribute('alt') === alt);
    if (!img) return false;
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return true;
  },
  async cardLeg(path) {
    const tickets = await nfTicket.mintTickets([path]);
    const html = '<!doctype html><html><body><img id="ci" src="/api/nf-file?path=' +
      encodeURIComponent(path) + '"></body></html>';
    return { cid: nfTicket.cidOf(path), srcdoc: nfTicket.injectTickets(html, tickets) };
  },
  mountCardFrame(srcdoc) {
    if (frame) { frame.remove(); frame = null; }
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.style.width = '220px'; frame.style.height = '160px'; frame.style.border = '0';
    frame.srcdoc = srcdoc;
    document.body.appendChild(frame);
    return true;
  },
  cardFrameImgSrc() {
    try {
      const img = frame && frame.contentDocument && frame.contentDocument.querySelector('img');
      return img ? (img.currentSrc || img.src || '') : '';
    } catch (e) { return ''; }
  },
  cardFrameImgLoaded() {
    try {
      const img = frame && frame.contentDocument && frame.contentDocument.querySelector('img');
      return !!(img && img.naturalWidth > 0);
    } catch (e) { return false; }
  },
  openGallery(path) {
    openImageGallery([{ kind: 'image', name: path.split('/').pop(), path }], 0);
    return true;
  },
  async resolveCascade(docPath, ref) {
    const bubble = document.createElement('div');
    bubble.className = 'bubble ai';
    bubble.innerHTML = '<p><img class="nf-zoom-img" alt="cascade-img" src="' + ref + '"></p>';
    chat.appendChild(bubble);
    await resolveRelativeImages(bubble, { docPath, pane: bubble });
    return true;
  },
  cascadeInfo() {
    const img = document.querySelector('#chat img.nf-zoom-img[alt="cascade-img"]');
    if (!img) return null;
    return {
      src: img.currentSrc || img.src || '',
      w: img.naturalWidth,
      path: img.dataset.nfMdPath || '',
      alt: img.dataset.nfMdAlt || '',
      altPaths: img.dataset.nfMdAltPaths || '',
    };
  },
  cacheStats() { return nfCacheStats(); },
  resPerf() {
    const all = performance.getEntriesByType('resource');
    return all.map((e) => ({
      name: e.name, transferSize: e.transferSize, encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize, duration: Math.round(e.duration),
    }));
  },
  cidOf(path) { return nfTicket.cidOf(path); },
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
    events.push({ id: e.requestId, url: e.request.url, type: e.type,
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
      ev.fromCache = !!e.response.fromDiskCache || !!e.response.fromServiceWorker;
      const h = {};
      for (const [k, v] of Object.entries(e.response.headers || {})) h[k.toLowerCase()] = v;
      ev.headers = h;
    }
  });
  cdp.on('Network.loadingFinished', (e) => {
    const ev = events.find((x) => x.id === e.requestId);
    if (ev) ev.encoded = e.encodedDataLength;
  });
  return { events };
}
const isMediaReq = (url) => /\/api\/nf-file|\/api\/nf-obj\/|\/uploads\//.test(url);

async function run() {
  await listen();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const { events } = await attachCdp(page);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  const report = { tree: TREE, tag: TAG, port: PORT, phases: [], pageErrors: [], urls: {} };
  async function phase(name, fn) {
    events.length = 0;
    const before = reqLog.length;
    const statsBefore = { objBodyRequests, objBodyBytes, fileBodyRequests, fileBodyBytes };
    await fn();
    await sleep(450);
    const media = events.filter((e) => isMediaReq(e.url));
    const srv = reqLog.slice(before).filter((r) => r.media);
    const s = {
      label: name,
      cdpMediaRequests: media.length,
      serverMedia: srv.length,
      serverBytes: srv.reduce((a, r) => a + r.bytes, 0),
      objBodyRequests: objBodyRequests - statsBefore.objBodyRequests,
      objBodyBytes: objBodyBytes - statsBefore.objBodyBytes,
      fileBodyRequests: fileBodyRequests - statsBefore.fileBodyRequests,
      bytes: media.reduce((a, e) => a + (e.encoded || 0), 0),
      urls: media.map((e) => ({
        url: e.url, status: e.status, fromCache: !!(e.servedFromCache || e.fromCache),
        encoded: e.encoded, cc: e.headers && e.headers['cache-control'], etag: e.headers && e.headers.etag,
      })),
      serverRequests: srv.map((r) => ({
        p: r.p, q: r.q.slice(0, 100), range: r.range, status: r.status, bytes: r.bytes,
        cc: r.cc, etag: r.etag, path: r.path.split('/').pop(), cid: r.cid, w: r.w,
        hasCookie: r.hasCookie, hasAuth: r.hasAuth,
      })),
    };
    report.phases.push(s);
    console.log(`\n── ${name} ── 服务端媒体请求=${s.serverMedia} bytes=${s.serverBytes}（objBody=${s.objBodyRequests}/${s.objBodyBytes}B fileBody=${s.fileBodyRequests}/${s.fileBodyBytes}B；CDP ${s.cdpMediaRequests} req）`);
    for (const u of s.urls) console.log(`   ${u.status} cache=${u.fromCache ? 'HIT' : '-'} ${u.encoded || 0}B cc=${u.cc || '-'} ${u.url.slice(0, 130)}`);
    return s;
  }

  const items3 = SHOTS_SRC.map((f) => ({ kind: 'image', name: f.path.split('/').pop(), path: f.path, mime: 'image/png' }));
  const shot1 = `C:/Users/admin/.stand/pop-test/shot-1.png`;
  const shot2 = `C:/Users/admin/.stand/pop-test/shot-2.png`;

  // 视口 1280×800 dpr1 ⇒ previewWidth() = 1280
  const W = 1280;

  await page.goto(BASE + '/host.html', { waitUntil: 'load' });
  await sleep(450);

  // ── K1：Pop 叠卡脸 3 张图（cid + ?w=1280）────────────────────────────────
  await phase('P1_pop_stack_faces', async () => {
    await page.evaluate((it) => window.__h.mountPop(it), items3);
    await page.waitForFunction(() => {
      const im = [...document.querySelectorAll('.pop-stack-area img.pop-img')];
      return im.length >= 3 && im.every((i) => i.naturalWidth > 0);
    }, { timeout: 15000 }).catch(() => {});
    await page.screenshot({ path: join(SHOTS, 'P1-pop-stack.png') });
  });
  report.faceAfterMount = await page.evaluate(() => window.__h.faceInfo());
  report.cids = await page.evaluate((ps) => ps.map((p) => window.__h.cidOf(p)), [shot1, shot2]);
  await sleep(700); // 等账本异步落盘（nfCachePut void）

  // ── K2：点开叠卡 → 灯箱取原图（无 ?w=、无 ticket）────────────────────────
  await phase('P2_open_original_from_stack', async () => {
    await page.evaluate(() => window.__h.clickStack());
    await page.waitForFunction(() => {
      const s = window.__h.galleryState();
      return s.open && s.imgW === 1536;
    }, { timeout: 12000 }).catch(() => {});
    await page.screenshot({ path: join(SHOTS, 'P2-lightbox-original.png') });
  });
  report.galleryAfterOpen = await page.evaluate(() => window.__h.galleryState());

  // ── K3：同路径第二次点开（关掉重开）：零服务端媒体请求 ────────────────────
  await page.evaluate(() => window.__h.lbClose());
  await sleep(300);
  await phase('P3_reopen_stack_second', async () => {
    await page.evaluate(() => window.__h.clickStack());
    await page.waitForFunction(() => {
      const s = window.__h.galleryState();
      return s.open && s.imgW > 0;
    }, { timeout: 8000 }).catch(() => {});
  });
  report.gallerySecond = await page.evaluate(() => window.__h.galleryState());
  await page.evaluate(() => window.__h.lbClose());
  await sleep(300);
  await sleep(500); // 等 P2 原图账本落盘

  // ── K4：消息内联图（同 path，Pop 脸已加载过）→ 零媒体/零铸票请求 ───────────
  const nonMediaBefore = reqLog.length;
  await phase('P4_chat_inline_same_path', async () => {
    await page.evaluate(([path]) => window.__h.addChatBubble(path, 'inline-shot1'), [shot1]);
    await page.waitForFunction(() => {
      const i = window.__h.inlineInfo('inline-shot1');
      return !!(i && i.w > 0 && i.src.startsWith('blob:'));
    }, { timeout: 10000 }).catch(() => {});
  });
  report.phaseP4NonMedia = reqLog.slice(nonMediaBefore).filter((r) => !r.media).map((r) => ({ p: r.p, q: r.q }));
  report.inlineShot1 = await page.evaluate(() => window.__h.inlineInfo('inline-shot1'));
  await page.screenshot({ path: join(SHOTS, 'P4-chat-inline.png') });

  // ── K6：点开消息内联图（跨腿 → 灯箱）：同 cid；原图账本命中零请求 ──────────
  await phase('P6_click_inline_to_lightbox', async () => {
    await page.evaluate(() => window.__h.clickInline('inline-shot1'));
    await page.waitForFunction(() => {
      const s = window.__h.galleryState();
      return s.open && s.imgW === 1536;
    }, { timeout: 10000 }).catch(() => {});
  });
  report.galleryFromInline = await page.evaluate(() => window.__h.galleryState());
  await page.evaluate(() => window.__h.lbClose());
  await sleep(250);

  // ── K8：md 候选级联（alt）：alt URL = cid URL；切换后 nfMdPath 同步 ────────
  await phase('P8_md_cascade_alt_cid', async () => {
    await page.evaluate((docPath) => window.__h.resolveCascade(docPath, 'cascade.png'), CASCADE_DOC);
    await page.waitForFunction(() => {
      const i = window.__h.cascadeInfo();
      return !!(i && i.w > 0 && i.path.endsWith('/attachments/cascade.png'));
    }, { timeout: 12000 }).catch(() => {});
    await page.screenshot({ path: join(SHOTS, 'P8-cascade.png') });
  });
  report.cascade = await page.evaluate(() => window.__h.cascadeInfo());

  // ── K7：Card/iframe 腿（injectTickets）→ 同对象灯箱零服务端媒体请求 ────────
  report.cardLeg = await page.evaluate((p) => window.__h.cardLeg(p), CARD_IMG.path);
  await phase('P7a_card_frame_load', async () => {
    await page.evaluate((s) => window.__h.mountCardFrame(s), report.cardLeg.srcdoc);
    await page.waitForFunction(() => window.__h.cardFrameImgLoaded(), { timeout: 8000 }).catch(() => {});
    await page.screenshot({ path: join(SHOTS, 'P7-card-frame.png') });
  });
  report.cardFrameSrc = await page.evaluate(() => window.__h.cardFrameImgSrc());
  await sleep(300);
  await phase('P7b_card_then_lightbox', async () => {
    await page.evaluate((p) => window.__h.openGallery(p), CARD_IMG.path);
    await page.waitForFunction(() => {
      const s = window.__h.galleryState();
      return s.open && s.imgW === 1536;
    }, { timeout: 10000 }).catch(() => {});
  });
  report.galleryShot2 = await page.evaluate(() => window.__h.galleryState());
  await page.evaluate(() => window.__h.lbClose());
  await sleep(250);

  // ── K9：视频仍走票据腿（Range 语义保留，不内容寻址）──────────────────────
  await phase('P9_video_ticket_leg', async () => {
    await page.evaluate((path) => {
      window.__h.mountPop([{ kind: 'video', name: 'clip.webm', path, mime: 'video/webm' }]);
    }, `${DIR}/clip.webm`);
    await page.waitForFunction(() => {
      const f = window.__h.faceInfo();
      return f.videos.length >= 1 && f.videos[0].ready >= 1;
    }, { timeout: 15000 }).catch(() => {});
  });
  report.videoFace = await page.evaluate(() => window.__h.faceInfo());

  // ── K10：无 cid（>64MiB 等价物）诚实回落票据 URL 且出图 ──────────────────
  await phase('P10_nocid_ticket_fallback', async () => {
    await page.evaluate((path) => {
      window.__h.mountPop([{ kind: 'image', name: 'nocid.png', path, mime: 'image/png' }]);
    }, NOCID.path);
    await page.waitForFunction(() => {
      const f = window.__h.faceInfo();
      return f.images.length >= 1 && f.images[0].w > 0;
    }, { timeout: 10000 }).catch(() => {});
  });
  report.nocidFace = await page.evaluate(() => window.__h.faceInfo());

  // ── K5：另一浏览上下文（新页面，无账本）：同 path 内联图命中浏览器缓存 ────
  const page2 = await context.newPage();
  const cdp2 = await attachCdp(page2);
  await page2.goto(BASE + '/host.html', { waitUntil: 'load' });
  await sleep(400);
  // 清掉应用账本（CacheStorage/localStorage 跨页共享）⇒ 只剩浏览器 HTTP 缓存这一层；
  // 若同 cid URL 命中的是 HTTP 缓存，服务端媒体请求仍应为 0。
  await page2.evaluate(() => window.__h.resetLedger());
  await sleep(150);
  const before2 = reqLog.length;
  cdp2.events.length = 0;
  await page2.evaluate(() => window.__h.resetFetchLog());
  await page2.evaluate(([path]) => window.__h.addChatBubble(path, 'inline-shot1-p2'), [shot1]);
  await page2.waitForFunction(() => {
    const i = window.__h.inlineInfo('inline-shot1-p2');
    return !!(i && i.w > 0);
  }, { timeout: 10000 }).catch(() => {});
  await sleep(450);
  const srv2 = reqLog.slice(before2).filter((r) => r.media);
  const media2 = cdp2.events.filter((e) => isMediaReq(e.url));
  report.phaseP5 = {
    label: 'P5_second_context_browser_cache',
    serverMedia: srv2.length,
    serverBytes: srv2.reduce((a, r) => a + r.bytes, 0),
    serverRequests: srv2.map((r) => ({ p: r.p, q: r.q.slice(0, 100), status: r.status, bytes: r.bytes, cid: r.cid, w: r.w })),
    cdpUrls: media2.map((e) => ({
      url: e.url, status: e.status, fromCache: !!(e.servedFromCache || e.fromCache),
      encoded: e.encoded, cc: e.headers && e.headers['cache-control'], etag: e.headers && e.headers.etag,
    })),
  };
  report.inlineShot1P2 = await page2.evaluate(() => window.__h.inlineInfo('inline-shot1-p2'));
  report.p5Perf = await page2.evaluate(() => window.__h.resPerf());
  report.p5FetchLog = await page2.evaluate(() => window.__h.fetchLog());
  console.log(`\n── P5_second_context_browser_cache ── serverMedia=${report.phaseP5.serverMedia} cdp=${media2.length}`);
  for (const u of report.phaseP5.cdpUrls) console.log(`   ${u.status} cache=${u.fromCache ? 'HIT' : '-'} ${u.encoded || 0}B ${u.url.slice(0, 130)}`);
  await page2.close();

  report.pageErrors = pageErrors;
  writeFileSync(join(OUT, `${TAG}-network.json`), JSON.stringify(report, null, 2));
  await browser.close();
  await closeServer();

  // ── 判据 ────────────────────────────────────────────────────────────────
  const P = Object.fromEntries(report.phases.map((p) => [p.label, p]));
  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok: !!ok, detail: detail || '' });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  };
  const urlsOf = (label) => (P[label] ? P[label].urls.map((u) => u.url) : []);
  const srvOf = (label) => (P[label] ? P[label].serverRequests : []);
  const objReqs = (label) => srvOf(label).filter((r) => r.p.startsWith('/api/nf-obj/'));
  const noCred = (u) => !/[?&](ticket|token)=/.test(u);

  const cid1 = report.cids[0];
  const cid2 = report.cids[1];
  const p1 = objReqs('P1_pop_stack_faces');
  check('K1 Pop 叠卡脸 = 3× /api/nf-obj/<cid>/<name>?w=1280（immutable + 强 ETag；URL 无凭据）',
    P.P1_pop_stack_faces && P.P1_pop_stack_faces.serverMedia === 3 &&
      p1.length === 3 && p1.every((r) => r.w === W && /^[0-9a-f]{32}$/.test(r.cid) && noCred(r.p + r.q)) &&
      P.P1_pop_stack_faces.urls.every((u) => /\/api\/nf-obj\/[0-9a-f]{32}\//.test(u.url) && /[?&]w=1280/.test(u.url) &&
        /immutable/.test(u.cc || '') && /^"[0-9a-f]{32}"$/.test(u.etag || '')),
    `server=${P.P1_pop_stack_faces && P.P1_pop_stack_faces.serverMedia} urls=${JSON.stringify(urlsOf('P1_pop_stack_faces'))}`);

  const p2 = objReqs('P2_open_original_from_stack');
  const p2shot1 = p2.filter((r) => r.cid === cid1 && r.w === 0);
  check('K2 灯箱点开原图 = /api/nf-obj/<cid>/<name>（无 ?w=、无 ticket；原件恰一次）',
    p2shot1.length === 1 && p2shot1[0].w === 0 && noCred(p2shot1[0].p + p2shot1[0].q) &&
      p2.every((r) => /^[0-9a-f]{32}$/.test(r.cid) && noCred(r.p + r.q)) &&
      report.galleryAfterOpen && report.galleryAfterOpen.imgW === 1536 &&
      report.faceAfterMount && report.faceAfterMount.images.filter((i) => i.w > 0).length >= 3,
    `reqs=${JSON.stringify(p2)} galleryW=${report.galleryAfterOpen && report.galleryAfterOpen.imgW}`);

  check('K3 同路径第二次点开：零服务端媒体请求、零字节',
    P.P3_reopen_stack_second && P.P3_reopen_stack_second.serverMedia === 0 && P.P3_reopen_stack_second.serverBytes === 0 &&
      report.gallerySecond && report.gallerySecond.imgW > 0,
    `server=${P.P3_reopen_stack_second && P.P3_reopen_stack_second.serverMedia} bytes=${P.P3_reopen_stack_second && P.P3_reopen_stack_second.serverBytes} w=${report.gallerySecond && report.gallerySecond.imgW}`);

  const inline1 = report.inlineShot1 || {};
  check('K4 消息内联图（同 path，Pop 已加载）：零媒体请求 + 零铸票；fb 为 cid URL；路径正确',
    P.P4_chat_inline_same_path && P.P4_chat_inline_same_path.serverMedia === 0 &&
      report.phaseP4NonMedia.filter((r) => r.p === '/api/nf-ticket').length === 0 &&
      inline1.w > 0 && String(inline1.src || '').startsWith('blob:') &&
      inline1.path === shot1 && /\/api\/nf-obj\/[0-9a-f]{32}\//.test(inline1.fb || '') && noCred(inline1.fb || ''),
    `serverMedia=${P.P4_chat_inline_same_path && P.P4_chat_inline_same_path.serverMedia} nonMedia=${JSON.stringify(report.phaseP4NonMedia)} inline=${JSON.stringify(inline1)}`);

  const s2 = (report.phaseP5 && report.phaseP5.cdpUrls) || [];
  const fetch2 = (report.p5FetchLog || []).filter((f) => /\/api\/nf-(file|obj)/.test(f.url || ''));
  const inline2 = report.inlineShot1P2 || {};
  check('K5 新页面（无账本）同 path 内联图：请求同一 cid URL（?w=1280），浏览器 HTTP 缓存命中 → 0 服务端媒体请求',
    report.phaseP5 && report.phaseP5.serverMedia === 0 &&
      inline2.w > 0 && String(inline2.src || '').startsWith('blob:') &&
      fetch2.length > 0 && fetch2.every((f) => f.url.includes(`/api/nf-obj/${cid1}/shot-1.png?w=1280`)) &&
      fetch2.every((f) => !/[?&](ticket|token)=/.test(f.url)) &&
      (s2.length === 0 || s2.every((u) => u.url.includes(`/api/nf-obj/${cid1}/shot-1.png?w=1280`))),
    `server=${report.phaseP5 && report.phaseP5.serverMedia} fetch=${JSON.stringify(fetch2)} inline=${JSON.stringify(inline2)} cdp=${JSON.stringify(s2.map((u) => ({ u: u.url.slice(0, 100), c: u.fromCache, e: u.encoded })))}`);

  const p6obj = objReqs('P6_click_inline_to_lightbox');
  check('K6 点开消息内联图（跨腿）：同 cid；被点图原图账本命中零请求（无 ticket 腿）',
    p6obj.every((r) => r.cid !== cid1) &&
      !srvOf('P6_click_inline_to_lightbox').some((r) => r.p === '/api/nf-file') &&
      report.galleryFromInline && report.galleryFromInline.imgW === 1536,
    `obj=${JSON.stringify(p6obj)} w=${report.galleryFromInline && report.galleryFromInline.imgW}`);

  const cardSrc = report.cardFrameSrc || '';
  const p7b = objReqs('P7b_card_then_lightbox');
  check('K7 Card/iframe 腿 = /api/nf-obj/<cid>/<name>；Card 已取 ⇒ 灯箱同对象零服务端媒体请求',
    cardSrc.includes(`/api/nf-obj/${CARD_IMG.cid}/card.png`) && noCred(cardSrc) &&
      P.P7a_card_frame_load && P.P7a_card_frame_load.serverMedia === 1 &&
      P.P7b_card_then_lightbox && P.P7b_card_then_lightbox.serverMedia === 0 && p7b.length === 0 &&
      report.galleryShot2 && report.galleryShot2.imgW === 1536,
    `cardSrc=${cardSrc} p7a=${P.P7a_card_frame_load && P.P7a_card_frame_load.serverMedia} p7b=${P.P7b_card_then_lightbox && P.P7b_card_then_lightbox.serverMedia}`);

  const cas = report.cascade || {};
  const casAlt = (() => { try { return JSON.parse(decodeURIComponent(cas.alt || '[]')); } catch { return []; } })();
  const casAltPaths = (() => { try { return JSON.parse(decodeURIComponent(cas.altPaths || '[]')); } catch { return []; } })();
  check('K8 md 候选级联：alt = cid URL（无票据）；切换后 nfMdPath 同步真实路径；图出帧',
    cas.w > 0 && cas.path === CASCADE_OK.path &&
      Array.isArray(casAltPaths) &&
      objReqs('P8_md_cascade_alt_cid').some((r) => r.cid === CASCADE_OK.cid && r.w === W && r.status === 200 && noCred(r.p + r.q)) &&
      objReqs('P8_md_cascade_alt_cid').some((r) => r.cid === CASCADE_BAD.cid && r.status === 404) &&
      !srvOf('P8_md_cascade_alt_cid').some((r) => r.p === '/api/nf-file'),
    `cascade=${JSON.stringify(cas)} reqs=${JSON.stringify(objReqs('P8_md_cascade_alt_cid'))}`);

  const videoFace = (report.videoFace && report.videoFace.videos && report.videoFace.videos[0]) || {};
  check('K9 视频仍走 /api/nf-file?...&ticket=（不内容寻址；Range 语义保留）',
    /\/api\/nf-file\?path=/.test(videoFace.src || '') && /[?&]ticket=/.test(videoFace.src || '') &&
      !/\/api\/nf-obj\//.test(videoFace.src || '') &&
      P.P9_video_ticket_leg && P.P9_video_ticket_leg.serverRequests.some((r) => r.p === '/api/nf-file' && r.hasCookie),
    `videoSrc=${videoFace.src} srv=${JSON.stringify(srvOf('P9_video_ticket_leg'))}`);

  const nocidFace = (report.nocidFace && report.nocidFace.images && report.nocidFace.images[0]) || {};
  const p10 = srvOf('P10_nocid_ticket_fallback');
  check('K10 无 cid 回落：/api/nf-file?...&ticket= 且出图（零 nf-obj 请求）',
    nocidFace.w > 0 &&
      p10.some((r) => r.p === '/api/nf-file' && r.status === 200 && /ticket=/.test(r.q)) &&
      !p10.some((r) => r.p.startsWith('/api/nf-obj/')),
    `face=${JSON.stringify(nocidFace)} srv=${JSON.stringify(p10)}`);

  // K1b 凭据面：所有 /api/nf-obj 请求都带 Cookie、无 ticket/token query、无 Authorization 泄漏
  const allObj = report.phases.flatMap((p) => p.serverRequests.filter((r) => r.p.startsWith('/api/nf-obj/')));
  check('K11 内容寻址请求：全部带会话 Cookie、URL 无 ticket/token、不用 Authorization',
    allObj.length > 0 && allObj.every((r) => r.hasCookie && noCred(r.p + r.q) && !r.hasAuth),
    `n=${allObj.length} bad=${JSON.stringify(allObj.filter((r) => !r.hasCookie || !noCred(r.p + r.q) || r.hasAuth).slice(0, 3))}`);

  check('K12 零 pageerror', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));

  writeFileSync(join(OUT, `${TAG}-verdict.json`), JSON.stringify({ results, phases: report.phases, pageErrors }, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== ${TAG}: ${results.length - failed.length}/${results.length} PASS ===`);
  process.exit(failed.length ? 1 : 0);
}

run().catch((e) => { console.error('FATAL', e); process.exit(3); });
