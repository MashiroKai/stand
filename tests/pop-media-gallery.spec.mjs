// pop-media-gallery.spec.mjs — 会话级跨卡片/跨消息媒体连续切换、视频播放、首尾边界、预取与票据自愈验收
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { chromium } from '../node_modules/playwright/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.join(REPO_ROOT, 'src', 'main', 'resources', 'web');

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
    for (let x = 0; x < w; x++) raw.set(rgba, rowStart + 1 + x * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
};

function startTestServer() {
  const files = new Map();
  const tickets = new Map();
  const cidToPath = new Map();
  const failOncePaths = new Map(); // path -> remaining 403 count
  const byteRequests = new Map(); // path -> count
  let tSeq = 0;
  const shaCid = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32);

  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const p = u.pathname;
    if (p === '/host.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
        <link rel="stylesheet" href="/css/base.css">
        <link rel="stylesheet" href="/css/design-system.css">
        <link rel="stylesheet" href="/css/chat.css">
        <link rel="stylesheet" href="/css/lightbox.css">
        <link rel="stylesheet" href="/css/mobileLayer.css">
      </head><body style="margin:0;">
        <div id="messages" class="messages"></div>
      </body></html>`);
      return;
    }
    if (p === '/api/nf-ticket' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        const paths = Array.isArray(body.paths) ? body.paths : [];
        const out = {};
        for (const fp of paths) {
          const buf = files.get(fp);
          if (!buf) continue;
          const tok = `tok-${++tSeq}`;
          tickets.set(tok, fp);
          const cid = shaCid(buf);
          cidToPath.set(cid, fp);
          out[fp] = { t: tok, exp: Date.now() + 1800000, size: buf.length, cid };
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ tickets: out }));
      });
      return;
    }
    if (p === '/api/nf-file' || p.startsWith('/api/nf-obj/')) {
      const tok = u.searchParams.get('ticket') || '';
      const objMatch = p.match(/^\/api\/nf-obj\/([^/]+)/);
      const objCid = objMatch ? decodeURIComponent(objMatch[1]) : '';
      const fp = tickets.get(tok) || u.searchParams.get('path') || (objCid ? cidToPath.get(objCid) : '') || '';
      const remFail = failOncePaths.get(fp) || 0;
      if (remFail > 0) {
        failOncePaths.set(fp, remFail - 1);
        res.writeHead(403);
        res.end('transient-403');
        return;
      }
      const buf = files.get(fp);
      if (!buf) { res.writeHead(404); res.end('not found'); return; }
      byteRequests.set(fp, (byteRequests.get(fp) || 0) + 1);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(buf);
      return;
    }
    const rel = p.replace(/^\/+/, '');
    const full = path.join(WEB_ROOT, rel);
    if (full.startsWith(WEB_ROOT) && fs.existsSync(full) && fs.statSync(full).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
      return;
    }
    res.writeHead(404); res.end('404');
  });

  return {
    server,
    files,
    failOncePaths,
    byteRequests,
    shaCid,
    async start() {
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      return `http://127.0.0.1:${server.address().port}/host.html`;
    },
    stop() { server.close(); },
  };
}

async function seedSessionStream(page, { includeAsk = true } = {}) {
  await page.evaluate(async ({ includeAsk }) => {
    const { initLightbox } = await import('/js/lightbox.js');
    const { buildUserMediaRow, buildPopArtifactRow } = await import('/js/popArtifacts.js');
    const { showOptions } = await import('/js/chat.js');
    initLightbox();
    const msgs = document.getElementById('messages');
    // 0: User attachment (flat)
    msgs.appendChild(buildUserMediaRow([{ type: 'image', name: 'u1.png', path: '/tmp/u1.png' }]));
    // 1: Markdown bubble image (.nf-zoom-img)
    const row = document.createElement('div');
    row.className = 'row ai';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const mdImg = document.createElement('img');
    mdImg.className = 'nf-zoom-img';
    mdImg.alt = 'md1.png';
    mdImg.dataset.nfMdPath = '/tmp/md1.png';
    mdImg.src = '/api/nf-file?path=' + encodeURIComponent('/tmp/md1.png');
    bubble.appendChild(mdImg);
    row.appendChild(bubble);
    msgs.appendChild(row);
    // 2, 3: Pop stack 1 (2 images)
    msgs.appendChild(buildPopArtifactRow({
      items: [
        { kind: 'image', name: 'p1.png', path: '/tmp/p1.png' },
        { kind: 'image', name: 'p2.png', path: '/tmp/p2.png' },
      ],
    }));
    // 4, 5: Pop stack 2 (video + image)
    msgs.appendChild(buildPopArtifactRow({
      items: [
        { kind: 'video', name: 'clip.webm', path: '/tmp/clip.webm' },
        { kind: 'image', name: 'p3.png', path: '/tmp/p3.png' },
      ],
    }));
    // Ask card (must NOT enter session gallery stream)
    if (includeAsk) {
      showOptions(msgs, [{
        question: 'Q',
        options: [{
          label: 'Opt',
          preview: { type: 'media', items: [{ kind: 'image', name: 'ask.png', path: '/tmp/ask.png' }] },
        }],
      }], () => {}, 'OK');
    }
  }, { includeAsk });
}

const srv = startTestServer();
srv.files.set('/tmp/u1.png', makePng(40, 30, [20, 100, 200, 255]));
srv.files.set('/tmp/md1.png', makePng(50, 50, [200, 180, 40, 255]));
srv.files.set('/tmp/p1.png', makePng(60, 60, [220, 60, 60, 255]));
srv.files.set('/tmp/p2.png', makePng(60, 80, [60, 180, 90, 255]));
srv.files.set('/tmp/clip.webm', fs.readFileSync(path.join(REPO_ROOT, 'tests/fixtures/pop-artifacts/clip.webm')));
srv.files.set('/tmp/p3.png', makePng(80, 60, [140, 80, 210, 255]));
srv.files.set('/tmp/ask.png', makePng(30, 30, [99, 99, 99, 255]));

const baseUrl = await srv.start();
const browser = await chromium.launch({ headless: true });

try {
  // ── T1: 跨卡片、跨消息连续切换 + 桌面方向键与左右箭头 + 首尾边界 ──
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await seedSessionStream(page);
    await page.waitForSelector('.pop-stack-view img.pop-img[src^="blob:"]', { timeout: 10000 });

    // Click p1.png (index 2 of 6 across session)
    await page.locator('.pop-artifact:not(.user) .pop-stack-view').first().click();
    await page.waitForSelector('.nf-lightbox.on[data-nf-lb-gallery="on"] .nf-lightbox-img.loaded', { timeout: 10000 });

    const state = () => page.evaluate(() => {
      const lb = document.querySelector('.nf-lightbox');
      const prev = /** @type {HTMLButtonElement|null} */ (lb?.querySelector('.nf-lightbox-nav.prev'));
      const next = /** @type {HTMLButtonElement|null} */ (lb?.querySelector('.nf-lightbox-nav.next'));
      const vid = /** @type {HTMLVideoElement|null} */ (lb?.querySelector('video.nf-lightbox-av'));
      return {
        on: lb?.classList.contains('on'),
        index: Number(lb?.getAttribute('data-nf-lb-gal-index')),
        total: Number(lb?.getAttribute('data-nf-lb-gal-total')),
        pagerEl: !!lb?.querySelector('.nf-lightbox-pager'),
        prevDisabled: !!prev?.disabled,
        nextDisabled: !!next?.disabled,
        hasVideo: !!vid,
        videoControls: !!vid?.controls,
        videoReady: vid ? vid.readyState : 0,
      };
    });

    let s = await state();
    assert.equal(s.total, 6, 'Ask card media must be excluded; session total should be 6');
    assert.equal(s.index, 2);
    assert.equal(s.pagerEl, false, 'bottom counter removed (P1): no .nf-lightbox-pager node');
    assert.equal(s.prevDisabled, false);
    assert.equal(s.nextDisabled, false);

    // Next button -> index 3 (p2.png)
    await page.locator('.nf-lightbox-nav.next').click();
    await page.waitForFunction(() => document.querySelector('.nf-lightbox')?.getAttribute('data-nf-lb-gal-index') === '3');
    assert.equal((await state()).pagerEl, false);

    // ArrowRight -> index 4 (clip.webm video across Pop stack boundary!)
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.nf-lightbox video.nf-lightbox-av')?.readyState >= 2, { timeout: 10000 });
    s = await state();
    assert.equal(s.index, 4);
    assert.equal(s.pagerEl, false);
    assert.equal(s.hasVideo, true);
    assert.equal(s.videoControls, true);

    // ArrowRight -> index 5 (p3.png, last item)
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.nf-lightbox')?.getAttribute('data-nf-lb-gal-index') === '5');
    s = await state();
    assert.equal(s.pagerEl, false);
    assert.equal(s.nextDisabled, true, 'last item next button must be disabled');

    // Boundary: clicking disabled next or pressing ArrowRight stays at 5 and does NOT close lightbox
    await page.locator('.nf-lightbox-nav.next').click({ force: true });
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    s = await state();
    assert.equal(s.on, true);
    assert.equal(s.index, 5);

    // ArrowLeft all the way back to index 0 (u1.png)
    for (let k = 5; k > 0; k--) {
      await page.keyboard.press('ArrowLeft');
    }
    await page.waitForFunction(() => document.querySelector('.nf-lightbox')?.getAttribute('data-nf-lb-gal-index') === '0');
    s = await state();
    assert.equal(s.pagerEl, false);
    assert.equal(s.prevDisabled, true, 'first item prev button must be disabled');

    // Boundary: clicking disabled prev or pressing ArrowLeft stays at 0 and does NOT close lightbox
    await page.locator('.nf-lightbox-nav.prev').click({ force: true });
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(100);
    s = await state();
    assert.equal(s.on, true);
    assert.equal(s.index, 0);

    console.log('PASS T1: 跨卡片跨消息连续切换 + 桌面方向键与左右箭头 + 首尾边界');
    await ctx.close();
  }

  // ── T2: 手机 390 触摸滑动切换（图片 ↔ 视频） ──
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.body.classList.add('mobile-layer'));
    await seedSessionStream(page);
    await page.waitForSelector('.pop-stack-view img.pop-img[src^="blob:"]', { timeout: 10000 });

    // Click md1.png (index 1)
    await page.locator('img.nf-zoom-img').click();
    await page.waitForSelector('.nf-lightbox.on[data-nf-lb-gallery="on"]', { timeout: 10000 });

    const navHidden = await page.evaluate(() => getComputedStyle(document.querySelector('.nf-lightbox-nav.next')).display === 'none');
    assert.equal(navHidden, true, 'mobile must hide desktop nav arrows');

    const swipe = async (dx) => {
      await page.evaluate(async (delta) => {
        const ov = document.querySelector('.nf-lightbox');
        const x0 = 200, y0 = 360;
        const dispatch = (type, x, y) => ov.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
        }));
        dispatch('pointerdown', x0, y0);
        dispatch('pointermove', x0 + delta * 0.4, y0);
        dispatch('pointermove', x0 + delta, y0);
        dispatch('pointerup', x0 + delta, y0);
      }, dx);
      await page.waitForTimeout(150);
    };

    // Swipe left 3 times: 1 -> 2 -> 3 -> 4 (video)
    await swipe(-140);
    await swipe(-140);
    await swipe(-140);
    await page.waitForFunction(() => document.querySelector('.nf-lightbox')?.getAttribute('data-nf-lb-gal-index') === '4');
    await page.waitForFunction(() => document.querySelector('.nf-lightbox video.nf-lightbox-av')?.readyState >= 2, { timeout: 10000 });

    // Swipe left on video -> 5 (p3.png)
    await swipe(-140);
    await page.waitForFunction(() => document.querySelector('.nf-lightbox')?.getAttribute('data-nf-lb-gal-index') === '5');

    // Swipe right -> back to 4 (video)
    await swipe(140);
    await page.waitForFunction(() => document.querySelector('.nf-lightbox')?.getAttribute('data-nf-lb-gal-index') === '4');

    console.log('PASS T2: 手机 390 触摸滑动切换（含图片↔视频连续切换）');
    await ctx.close();
  }

  // ── T3: 相邻项预取 + 票据自愈 + 内容版本校验 (contentCid) ──
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await seedSessionStream(page, { includeAsk: false });
    await page.waitForSelector('.pop-stack-view img.pop-img[src^="blob:"]', { timeout: 10000 });
    // 显式等待 p2 预览水合完成（初始 hydration 晚于首个 blob 时，后续失效/覆盖会被
    // 迟到的旧字节写回，造成 60x80 旧预览常驻的竞态）。
    await page.waitForFunction(() => {
      const p2 = Array.from(document.querySelectorAll('img.pop-img')).find((i) => i.alt === 'p2.png');
      return !!p2 && p2.complete && p2.naturalWidth === 60 && String(p2.src).startsWith('blob:');
    }, { timeout: 10000 });

    // Reset byte request counters after initial hydration
    srv.byteRequests.clear();
    // Arm transient 403 on video (/tmp/clip.webm) so switching to it must self-heal!
    srv.failOncePaths.set('/tmp/clip.webm', 1);

    // Open index 0 (u1.png) -> triggers prefetch of index 1 (md1.png)
    await page.locator('.row.user-media .pop-media-flat').click();
    await page.waitForSelector('.nf-lightbox.on[data-nf-lb-gallery="on"] .nf-lightbox-img.loaded', { timeout: 10000 });
    await page.waitForTimeout(300);
    assert.ok((srv.byteRequests.get('/tmp/md1.png') || 0) >= 1, 'adjacent item md1.png should be prefetched');
    const beforeSwitchCount = srv.byteRequests.get('/tmp/md1.png');

    // Switch to index 1 (md1.png) -> hits cache with 0 extra byte requests!
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.nf-lightbox')?.getAttribute('data-nf-lb-gal-index') === '1');
    await page.waitForTimeout(200);
    assert.equal(srv.byteRequests.get('/tmp/md1.png'), beforeSwitchCount, 'switching to prefetched item must hit cache with zero extra byte requests');

    // Overwrite /tmp/p2.png on disk before switching to index 3 -> contentCid changes!
    // 引擎写路径的真形 = nf-cache-invalidate（前端账本逐出）+ 新一轮票据 metadata 刷新
    // （freshMeta ⇒ cid 跟着内容变）；测试显式触发两者，避免等 TTL/事件竟态。
    const p2Before = srv.byteRequests.get('/tmp/p2.png') || 0;
    const newP2 = makePng(64, 64, [10, 240, 240, 255]);
    srv.files.set('/tmp/p2.png', newP2);
    const p2Cid = srv.shaCid(newP2);
    await page.evaluate(async (p) => {
      const cache = await import('/js/nfFileCache.js');
      await cache.nfCacheInvalidatePath(p);
      const ticket = await import('/js/nfTicket.js');
      await ticket.contentAddressedUrl(p, undefined, { freshMeta: true });
    }, '/tmp/p2.png');
    await page.keyboard.press('ArrowRight'); // 2 (p1)
    await page.waitForFunction(() => document.querySelector('.nf-lightbox')?.getAttribute('data-nf-lb-gal-index') === '2');
    // 显式等待 index 2 的相邻项预取把 p2 新字节水合进账本（contentCid = 新 cid 且字节
    // 真能解码为 64×64），再切过去——切图瞬间 presentImage 的同步账本快路必须有货。
    // 注意：不能把 async 谓词交给 waitForFunction（Playwright 不等其 Promise，首个 poll
    // 即真 ⇒ 竞态）；用 Node 侧轮询 evaluate 显式等账本就绪。
    let p2Ready = false;
    for (let i = 0; i < 100 && !p2Ready; i++) {
      p2Ready = await page.evaluate(async ({ p, cid }) => {
        const cache = await import('/js/nfFileCache.js');
        const blob = await cache.nfCachedBlob('nf:' + p, cid);
        if (!blob) return false;
        const bmp = await createImageBitmap(blob);
        return bmp.width === 64 && bmp.height === 64;
      }, { p: '/tmp/p2.png', cid: p2Cid });
      if (!p2Ready) await page.waitForTimeout(100);
    }
    assert.ok(p2Ready, 'p2 prefetch must hydrate new bytes (64x64) into the cache ledger before switching');
    await page.keyboard.press('ArrowRight'); // 3 (p2)
    await page.waitForFunction(() => document.querySelector('.nf-lightbox')?.getAttribute('data-nf-lb-gal-index') === '3');
    await page.waitForFunction(() => {
      const img = /** @type {HTMLImageElement|null} */ (document.querySelector('.nf-lightbox-img.loaded'));
      return img && img.naturalWidth === 64;
    }, { timeout: 10000 });
    assert.ok((srv.byteRequests.get('/tmp/p2.png') || 0) > p2Before, 'contentCid change must invalidate stale cache and fetch updated file');

    // Switch to index 4 (clip.webm) with transient 403 armed:
    // 预览脸已 hydrated ⇒ 同源复用接管该元素，点开零追加请求（不消费 failOnce）；
    // 这正是作者 2026-12-16 10:21「预览已加载/已播，点开又重下」缺陷的回归面。
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.nf-lightbox video.nf-lightbox-av')?.readyState >= 2, { timeout: 10000 });
    assert.equal(srv.failOncePaths.get('/tmp/clip.webm'), 1,
      'hydrated preview video must be reused as-is (zero new request on open)');

    // 预览元素终态失败（无可用句柄）时，画廊旧腿仍须取数并经 reMint 自愈（原 T3 语义）：
    // 无 previewEl 的裸视频项直开画廊（不经过 Pop 预览元素复用面）；用新路径避开旧 URL 缓存。
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.nf-lightbox.on'));
    srv.files.set('/tmp/clip2.webm', srv.files.get('/tmp/clip.webm'));
    srv.failOncePaths.set('/tmp/clip2.webm', 1);
    await page.evaluate(async () => {
      const { openImageGallery } = await import('/js/lightbox.js');
      openImageGallery([{ kind: 'video', name: 'clip2.webm', path: '/tmp/clip2.webm' }], 0);
    });
    await page.waitForFunction(() => document.querySelector('.nf-lightbox video.nf-lightbox-av')?.readyState >= 2, { timeout: 10000 });
    assert.equal(srv.failOncePaths.get('/tmp/clip2.webm'), 0, 'transient 403 on video must self-heal via reMint');

    console.log('PASS T3: 相邻项预取 + 票据自愈 + 内容版本校验 (contentCid)');
    await ctx.close();
  }

  console.log('\nALL POP-MEDIA-GALLERY TESTS PASSED');
} finally {
  await browser.close();
  srv.stop();
}
