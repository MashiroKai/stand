// media-fav-path-leg.spec.mjs — /api/media 列表行 path 字段 → 画廊收藏真腿接线验收
// （收藏真腿接线 2026-12-20，同一合入列车 20261220a 全量门覆盖）。
//
// 判据：
//   · 列表行带 path（本地确有文件）→ 画廊该行收藏钮可点（enabled + add 文案），
//     点击后收藏身份 = 该绝对路径（popFavoriteStar / canvas 收藏同口径）。
//   · 列表行无 path → 收藏钮保持置灰 + 原因 title（lightbox.favUnavailable），
//     工具栏形状稳定（台账 #5591 纪律）；
//   · 显示腿不因 path 出现而改变：大图字节仍走 /api/media/{itemId}（src 断言）。
//
// Run: node tests/media-fav-path-leg.spec.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const WEB_ROOT = path.join(ROOT, 'src', 'main', 'resources', 'web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

function makePng(w, h, [r, g, b]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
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
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PATH_ROW = 'D:/stand-data/demo/it-a.png'; // 行 A：后端给 path（本地绝对路径，收藏身份口径）
const bytesA = makePng(360, 260, [58, 155, 118]);
const bytesB = makePng(300, 380, [52, 112, 205]);
const listRows = [
  { itemId: 'it-a', media_kind: 'image', origin: 'user', name: 'a.png', ts: 1000, available: true, msgKey: 'mk-a', ord: 0, role: 'user', path: PATH_ROW },
  { itemId: 'it-b', media_kind: 'image', origin: 'archive', name: 'b.png', ts: 2000, available: true, msgKey: 'mk-b', ord: 1, role: 'user' },
];

let serverFavs = [];

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  if (p === '/host.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
      <link rel="stylesheet" href="/css/base.css">
      <link rel="stylesheet" href="/css/design-system.css">
      <link rel="stylesheet" href="/css/canvasFavorites.css">
      <link rel="stylesheet" href="/css/lightbox.css">
    </head><body style="margin:0;background:var(--color-bg,#f6f7f9);">
      <div id="app" style="height:100vh;"></div>
    </body></html>`);
    return;
  }
  if (p === '/api/media' && !u.searchParams.get('id2')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ items: listRows, hasMore: false, nextCursor: '', status: 'ready' }));
    return;
  }
  const itemMatch = p.match(/^\/api\/media\/([^/]+)$/);
  if (itemMatch) {
    const buf = decodeURIComponent(itemMatch[1]) === 'it-a' ? bytesA : bytesB;
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': buf.length });
    res.end(buf);
    return;
  }
  if (p === '/api/canvas-favorites/mutate' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body || '{}');
        const entry = parsed.entry || {};
        if (parsed.op === 'add' && entry.path) serverFavs = [entry, ...serverFavs.filter((e) => e.path !== entry.path)];
        else if (parsed.op === 'remove' && entry.path) serverFavs = serverFavs.filter((e) => e.path !== entry.path);
      } catch { /* ignore */ }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, list: serverFavs }));
    });
    return;
  }
  if (p === '/api/canvas-favorites') {
    if (req.method === 'PUT') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        try { serverFavs = JSON.parse(body || '{}').list || []; } catch { /* ignore */ }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ list: serverFavs }));
    return;
  }
  if (p === '/api/nf-ticket' && req.method === 'POST') {
    // 防御性腿：显示若被误切到票据路径（回归信号），这里给空票据让它红在 src 断言上。
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ tickets: {} }));
    return;
  }
  const rel = p.replace(/^\/+/, '');
  const full = path.join(WEB_ROOT, rel);
  if (!full.startsWith(WEB_ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/host.html`;
const browser = await chromium.launch({ headless: true });

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(baseUrl, { waitUntil: 'networkidle' });

  const labels = await page.evaluate(async () => {
    const { initLightbox } = await import('/js/lightbox.js');
    initLightbox();
    const { fetchMediaPage } = await import('/js/mediaApi.js');
    const pg = await fetchMediaPage({ scope: 'bot', id: 's1' });
    const { t } = await import('/js/i18n.js');
    globalThis.__favLegItems = pg.items;
    return { add: t('chat.popFav.add'), unavailable: t('lightbox.favUnavailable') };
  });
  assert.equal(labels.add.length > 0, true, 'add-favorite label must resolve');
  assert.equal(labels.unavailable.length > 0, true, 'unavailable reason must resolve');

  const openAt = (i) => page.evaluate(async (idx) => {
    const { openImageGallery } = await import('/js/lightbox.js');
    return openImageGallery(globalThis.__favLegItems, idx);
  }, i);

  const readState = () => page.evaluate(() => {
    const fav = document.querySelector('.nf-lightbox .nf-lightbox-fav');
    const img = document.querySelector('.nf-lightbox .nf-lightbox-img');
    const overlay = document.querySelector('.nf-lightbox');
    return {
      favLeg: overlay ? overlay.dataset.nfLbFav || '' : '',
      visible: fav ? getComputedStyle(fav).display !== 'none' : false,
      disabled: fav ? fav.disabled : null,
      title: fav ? fav.title : '',
      pressed: fav ? fav.getAttribute('aria-pressed') : null,
      on: fav ? fav.classList.contains('is-on') : false,
      imgSrc: img ? img.getAttribute('src') || '' : '',
      loaded: img ? img.classList.contains('loaded') : false,
    };
  });

  // ── 行 A（带 path）：收藏可点，显示腿仍走 /api/media/{itemId} ──
  assert.equal(await openAt(0), true, 'gallery must open');
  await page.waitForSelector('.nf-lightbox.on .nf-lightbox-img.loaded', { timeout: 10000 });
  const s0 = await readState();
  assert.equal(s0.favLeg, 'on', 'path row must arm the favorite leg');
  assert.equal(s0.visible, true);
  assert.equal(s0.disabled, false, 'path row: favorite must be clickable');
  assert.equal(s0.title, labels.add);
  assert.equal(s0.pressed, 'false');
  assert.ok(s0.imgSrc.includes('/api/media/it-a'), `display leg must stay on /api/media (got ${s0.imgSrc})`);

  await page.locator('.nf-lightbox .nf-lightbox-fav').click();
  await page.waitForTimeout(200);
  const s1 = await readState();
  assert.equal(s1.pressed, 'true', 'path row: favorite toggled on');
  assert.equal(s1.on, true);
  assert.ok(serverFavs.some((e) => e.path === PATH_ROW), `favorites store must hold the path identity (got ${JSON.stringify(serverFavs)})`);

  // ── 行 B（无 path）：保持置灰 + 原因 title，工具栏形状稳定 ──
  assert.equal(await openAt(1), true);
  await page.waitForSelector('.nf-lightbox.on .nf-lightbox-img.loaded', { timeout: 10000 });
  const s2 = await readState();
  assert.equal(s2.favLeg, 'off', 'pathless row must not arm the favorite leg');
  assert.equal(s2.visible, true, 'toolbar shape stays stable (grayed, not hidden)');
  assert.equal(s2.disabled, true, 'pathless row: favorite grayed out');
  assert.equal(s2.title, labels.unavailable);
  assert.equal(s2.pressed, 'false');
  assert.ok(s2.imgSrc.includes('/api/media/it-b'), `pathless display leg unchanged (got ${s2.imgSrc})`);

  // ── 滑回行 A：收藏态保持（身份 = path）──
  assert.equal(await openAt(0), true);
  await page.waitForSelector('.nf-lightbox.on .nf-lightbox-img.loaded', { timeout: 10000 });
  const s3 = await readState();
  assert.equal(s3.disabled, false);
  assert.equal(s3.pressed, 'true', 'favorite state persists for the path row');

  await page.locator('.nf-lightbox-close').click();
  console.log('PASS media-fav-path-leg: 列表行带 path → 收藏可点（身份=path）；无 path 行置灰+原因；显示腿不变');
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}
