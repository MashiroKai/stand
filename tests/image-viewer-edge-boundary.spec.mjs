// image-viewer-edge-boundary.spec.mjs — 台账 #5839 图片查看器边界回归（独立 node 脚本，
// 不 import @playwright/test ⇒ 永不进 playwright 收集面，`node tests/…` 直跑）。
//
// 钉死的产品语义（作者 2026-12-22 13:59 令）：
//   · 灯箱画廊（聊天点开图片的全屏浏览 + mediaCursor 全历史游标）中间可以一直
//     上滑/下滑（到窗口边缘自动加载更早页 = 无限上滑），这个保留；
//   · 但**最后一张之后必须有边界**：继续切下一张（下滑/下一张方向）= 停住 +
//     边界反馈（data-nf-lb-edge="last" + 提示文案），不得回到前面的图片；
//   · 最早一张同理（data-nf-lb-edge="first"）：hasMore=false 后不得再动。
//
// 用 mediaApi 自带的显式 mock（localStorage nf_media_mock=1，250 项、m:<n> 游标），
// 走**真入口** routeMediaClick（mediaScopeContext → createMediaCursor → openImageGallery），
// 桌面键盘/滚轮 + CDP 真触屏两路驱动，读数 = data-nf-lb-gal-index / -total / -edge /
// 当前画面字节（img currentSrc），任何「无手势对应的索引跳变 / 端点回绕」即 FAIL。
// 截图：SHOT_DIR（改前/改后样张，默认仓库外）。

import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'file:///D:/stand/stand/node_modules/playwright/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.join(REPO_ROOT, 'src', 'main', 'resources', 'web');
const SHOT_DIR = process.env.STAND_EDGE_SHOT_DIR || 'D:/stand-tmp/image-viewer-edge-5839';
const MOCK_COUNT = Number(process.env.STAND_EDGE_MOCK_COUNT || 250);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function startServer() {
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
        <body>
        <div id="messages"></div>
        <script type="module">
          localStorage.setItem('nf_media_mock', '1');
          localStorage.setItem('nf_media_mock_count', '${MOCK_COUNT}');
          const state = (await import('/js/state.js')).default;
          state.activeSessionId = 'probe-s1';
          state.sessions = [{ id: 'probe-s1', name: 'probe', sessionKind: 'bot' }];
          // 视图迁移跟踪（读数用；不改产品行为）。
          window.__trace = [];
          await import('/js/lightbox.js').then((m) => m.initLightbox());
          const lbEl = () => document.querySelector('.nf-lightbox');
          new MutationObserver(() => {
            const lb = lbEl();
            if (lb) window.__trace.push({ t: Date.now() % 100000, kind: 'view', index: Number(lb.getAttribute('data-nf-lb-gal-index')), total: Number(lb.getAttribute('data-nf-lb-gal-total')), edge: lb.getAttribute('data-nf-lb-edge') || '' });
          }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-nf-lb-gal-index', 'data-nf-lb-gal-total', 'data-nf-lb-edge'] });
          window.__seedDom = async () => {
            const { routeMediaClick } = await import('/js/mediaOpenRoute.js');
            window.__routeMediaClick = routeMediaClick;
            const msgs = document.getElementById('messages');
            // 6 条历史行（ts 对齐 mock 54..59 号，名字对齐 ⇒ matchDom 按名+ts 合并）+
            // 1 条**无 ts** 的新行（mock 里没有对应 itemId —— mergeItems 尾项规则腿）。
            const mk = (name, ts) => {
              const row = document.createElement('div');
              row.className = 'row';
              if (ts) row.dataset.ts = String(ts);
              const img = document.createElement('img');
              img.className = 'nf-zoom-img';
              img.alt = name;
              img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220"><rect width="320" height="220" fill="#333"/><text x="12" y="40" fill="#fff" font-size="20">' + name + '</text></svg>');
              row.appendChild(img);
              msgs.appendChild(row);
              return img;
            };
            const items = [];
            for (let i = 54; i <= 59; i++) {
              const ts = 1760000000000 + i * 60000;
              items.push(mk('mock-' + i + '.svg', ts));
            }
            items.push(mk('dom-tail-no-ts.svg', 0));
            window.__domImgs = items;
          };
        </script></body></html>`);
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
    async start() {
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      return `http://127.0.0.1:${server.address().port}/host.html`;
    },
    stop() { server.close(); },
  };
}

async function cdpSwipe(client, x0, y0, x1, y1, steps = 8) {
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 1 }] });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: Math.round(x0 + (x1 - x0) * t), y: Math.round(y0 + (y1 - y0) * t), id: 1 }],
    });
    await new Promise((r) => setTimeout(r, 14));
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(SHOT_DIR, { recursive: true });
const srv = startServer();
const baseUrl = await srv.start();
const browser = await chromium.launch({ headless: true });
const readings = [];
let failures = 0;

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { failures += 1; console.log('PAGE-ERROR:', e.message); });
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__seedDom());
  await page.waitForSelector('#messages img.nf-zoom-img', { timeout: 10000 });

  const read = () => page.evaluate(() => {
    const lb = document.querySelector('.nf-lightbox');
    const img = lb && lb.querySelector('.nf-lightbox-img');
    return {
      on: !!(lb && lb.classList.contains('on')),
      index: lb ? Number(lb.getAttribute('data-nf-lb-gal-index')) : -1,
      total: lb ? Number(lb.getAttribute('data-nf-lb-gal-total')) : -1,
      edge: (lb && lb.getAttribute('data-nf-lb-edge')) || '',
      src: (img && (img.currentSrc || img.src).slice(-40)) || '',
    };
  });

  const log = (step, st) => {
    readings.push({ step, ...st });
    console.log(`[read] ${step.padEnd(34)} index=${st.index} total=${st.total} edge=${st.edge || '-'} src=${st.src}`);
  };

  // ── 场景 A：点开 DOM 里最新图（mock-59，合并后位于窗口旧端）→ 先一路「下一张」
  // 走到真末位（edge=last），再在末位连按：必须停住（作者令「到最后一张就结束了」）。
  await page.evaluate(() => {
    const img = window.__domImgs[5];
    window.__routeMediaClick({ kind: 'image', name: img.alt, src: img.src }, () => {}, () => {}, undefined, undefined, img, {});
  });
  await page.waitForSelector('.nf-lightbox.on[data-nf-lb-gallery="on"] .nf-lightbox-img.loaded', { timeout: 15000 });
  await sleep(700); // 首页拉取 + 合并 + 订阅同步
  log('A0 open newest indexed', await read());

  // 一路 next 直到 edge=last（游标多页历史里列表会边走边长，步数给足）
  let reached = false;
  for (let i = 0; i < 130; i++) {
    const st = await read();
    if (st.edge === 'last') { reached = true; break; }
    await page.keyboard.press('ArrowRight');
    await sleep(140);
  }
  await sleep(400);
  const last0 = await read();
  log('A0e reached last edge', last0);
  if (!reached || last0.index !== last0.total - 1) { failures += 1; console.log(`FAIL: never reached last edge (reached=${reached} idx=${last0.index}/${last0.total})`); }

  // 末位连按 5 次：每次都必须停在原地且给 last 边界反馈（不得回绕/跳变）
  for (let i = 1; i <= 5; i++) {
    await page.keyboard.press('ArrowRight');
    await sleep(350);
    const st = await read();
    log(`A${i} next past end #${i}`, st);
    if (st.index !== st.total - 1) { failures += 1; console.log(`FAIL: next#${i} index moved to ${st.index}/${st.total} (wrap/jump)`); }
    if (st.edge !== 'last') { failures += 1; console.log(`FAIL: next#${i} edge=${st.edge || 'none'} (expect last)`); }
  }

  // 上滑方向（上一张）×300：应穿过全部 mock 历史（多页自动加载更早页逐页续滑），
  // 到 mock-0 后停住给 first；读数只看落点。
  for (let i = 0; i < 300; i++) {
    await page.keyboard.press('ArrowLeft');
    await sleep(90);
  }
  await sleep(500);
  log('A6 prev to oldest', await read());
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('ArrowLeft');
    await sleep(300);
    const st = await read();
    log(`A7-${i} prev past oldest #${i + 1}`, st);
    if (st.index !== 0) { failures += 1; console.log(`FAIL: prev-past-oldest#${i} index=${st.index} (wrap/jump)`); }
  }

  // ── 场景 B：真触屏，点开**无 ts 尾项**（作者「最后面一张」候选 = 列表末位）─────
  const mob = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const mpage = await mob.newPage();
  mpage.on('pageerror', (e) => { failures += 1; console.log('PAGE-ERROR(mobile):', e.message); });
  await mpage.goto(baseUrl, { waitUntil: 'networkidle' });
  await mpage.evaluate(() => window.__seedDom());
  await mpage.waitForSelector('#messages img.nf-zoom-img', { timeout: 10000 });
  await mpage.evaluate(() => document.body.classList.add('mobile-layer'));
  await mpage.evaluate(() => {
    const img = window.__domImgs[6];
    window.__routeMediaClick({ kind: 'image', name: img.alt, src: img.src }, () => {}, () => {}, undefined, undefined, img, {});
  });
  await mpage.waitForSelector('.nf-lightbox.on[data-nf-lb-gallery="on"] .nf-lightbox-img.loaded', { timeout: 15000 });
  await sleep(700);
  const mread = () => mpage.evaluate(() => {
    const lb = document.querySelector('.nf-lightbox');
    const img = lb && lb.querySelector('.nf-lightbox-img');
    return {
      on: !!(lb && lb.classList.contains('on')),
      index: lb ? Number(lb.getAttribute('data-nf-lb-gal-index')) : -1,
      total: lb ? Number(lb.getAttribute('data-nf-lb-gal-total')) : -1,
      edge: (lb && lb.getAttribute('data-nf-lb-edge')) || '',
      src: (img && (img.currentSrc || img.src).slice(-40)) || '',
    };
  });
  const mlog = (step, st) => { readings.push({ step: 'm:' + step, ...st }); console.log(`[read] m:${step.padEnd(32)} index=${st.index} total=${st.total} edge=${st.edge || '-'} src=${st.src}`); };
  mlog('B0 open dom tail (no ts)', await mread());

  const client = await mpage.context().newCDPSession(mpage);
  const box = await mpage.locator('.nf-lightbox').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  // 下一张方向 = 触屏左滑（dx<0 ⇒ dir=+1）。在末位连滑 3 次：必须停住 + last 反馈。
  for (let i = 1; i <= 3; i++) {
    await cdpSwipe(client, cx + 140, cy, cx - 140, cy);
    await sleep(500);
    const st = await mread();
    mlog(`B${i} touch next at end #${i}`, st);
    if (st.index !== st.total - 1) { failures += 1; console.log(`FAIL: touch-next#${i} index=${st.index}/${st.total} (wrap/jump)`); }
    if (st.edge !== 'last') { failures += 1; console.log(`FAIL: touch-next#${i} edge=${st.edge || 'none'} (expect last)`); }
  }
  await mpage.screenshot({ path: path.join(SHOT_DIR, 'mobile-last-edge.png') });

  // 触屏上一张方向（右滑）×8：从尾项走回 mock-59..54（无自动加载：不在窗口边），
  // 再往回才触发 ensureOlder；只读数不断言中途序列。
  for (let i = 0; i < 8; i++) {
    await cdpSwipe(client, cx - 140, cy, cx + 140, cy);
    await sleep(420);
  }
  mlog('B4 after 8 prev swipes', await mread());

  // ── 场景 C：点开**中部**已索引图（mock-57）+ 游标首页合并落地 —— 当前项身份必须
  // 跟随合并（禁止「开着开着跳回更早的图」的索引失保跳变，作者「回到前面的图片」候选根因）。
  await page.evaluate(() => {
    const img = window.__domImgs[3];
    window.__routeMediaClick({ kind: 'image', name: img.alt, src: img.src }, () => {}, () => {}, undefined, undefined, img, {});
  });
  await page.waitForSelector('.nf-lightbox.on[data-nf-lb-gallery="on"] .nf-lightbox-img.loaded', { timeout: 15000 });
  await sleep(900); // 首页 fetch + merge + 订阅同步全落
  const c0 = await read();
  log('C0 open middle (mock-57)', c0);
  if (!/mock-57/.test(decodeURIComponent(c0.src))) { failures += 1; console.log(`FAIL: C0 identity lost on open-merge: src=${c0.src}`); }
  await sleep(700);
  const c1 = await read();
  log('C1 after merge settle', c1);
  if (!/mock-57/.test(decodeURIComponent(c1.src))) { failures += 1; console.log(`FAIL: C1 identity lost after merge settle: src=${c1.src}`); }

  await ctx.close(); await mob.close();
} finally {
  await browser.close().catch(() => {});
  srv.stop();
}

console.log('==================================================');
console.log(failures === 0 ? 'EDGE-BOUNDARY PROBE: ALL PASS' : `EDGE-BOUNDARY PROBE: ${failures} FAILURE(S)`);
fs.writeFileSync(path.join(SHOT_DIR, 'readings.json'), JSON.stringify(readings, null, 2));
process.exit(failures === 0 ? 0 : 1);
