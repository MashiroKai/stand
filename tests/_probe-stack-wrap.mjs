// _probe-stack-wrap.mjs — 台账 #5839 对照取证：媒体叠卡 switchFront 在 HEAD（#5825 修前）
// 与 #5825 修复文件叠加态下的首尾行为。读数 = popQuoteState().index + data-nf-stack-edge。
// 用法：node tests/_probe-stack-wrap.mjs <webRoot> <shotDir> <tag>
//   <webRoot> = 服务的 web 资源根（HEAD 原样，或叠加 #5825 两文件的临时副本）。

import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'file:///D:/stand/stand/node_modules/playwright/index.mjs';

const WEB_ROOT = path.resolve(process.argv[2]);
const SHOT_DIR = process.argv[3];
const TAG = process.argv[4] || 'run';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const p = u.pathname;
    if (p === '/host.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <link rel="stylesheet" href="/css/base.css">
        <link rel="stylesheet" href="/css/design-system.css">
        <link rel="stylesheet" href="/css/chat.css">
        <link rel="stylesheet" href="/css/lightbox.css">
        <body><div id="messages"></div>
        <script type="module">
          await import('/js/lightbox.js').then((m) => m.initLightbox());
          window.__seed = async () => {
            const { buildPopArtifactRow } = await import('/js/popArtifacts.js');
            const msgs = document.getElementById('messages');
            msgs.appendChild(buildPopArtifactRow({ items: [
              { kind: 'image', name: 's-a.png', path: '/tmp/s-a.png' },
              { kind: 'image', name: 's-b.png', path: '/tmp/s-b.png' },
              { kind: 'image', name: 's-c.png', path: '/tmp/s-c.png' },
              { kind: 'image', name: 's-d.png', path: '/tmp/s-d.png' },
            ]}));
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
    async start() { await new Promise((r) => server.listen(0, '127.0.0.1', r)); return 'http://127.0.0.1:' + server.address().port + '/host.html'; },
    stop() { server.close(); },
  };
}

const srv = startServer();
const baseUrl = await srv.start();
const browser = await chromium.launch({ headless: true });
const out = [];
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', (e) => console.log('PAGE-ERROR:', e.message));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('CONSOLE:', m.text()); });
  page.on('requestfailed', (r) => console.log('REQ-FAIL:', r.url(), r.failure() && r.failure().errorText));
  page.on('response', (r) => { if (r.status() >= 400) console.log('HTTP', r.status(), r.url()); });
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__seed());
  await page.waitForSelector('.pop-stack-view img.pop-img', { timeout: 10000 });

  const read = () => page.evaluate(() => {
    const s = document.querySelector('.pop-stack-area');
    return { index: s && s.popQuoteState ? s.popQuoteState().index : -1, edge: s?.getAttribute('data-nf-stack-edge') || '' };
  });
  const log = (step, st) => { out.push({ step, ...st }); console.log(`[${TAG}] ${step.padEnd(26)} front=${st.index} edge=${st.edge || '-'}`); };

  log('open (front=0)', await read());

  // 上一张方向（右拖 dx>0 = step -1）×2：front 0 → 应停在 0（修前：回绕到末张 3）
  for (let i = 1; i <= 2; i++) {
    const box = await page.locator('.pop-stack-view').boundingBox();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    log(`prev-past-first #${i}`, await read());
  }
  await page.screenshot({ path: path.join(SHOT_DIR, `stack-first-edge-${TAG}.png`) });

  // 下一张方向（左拖 dx<0 = step +1）×6：front 0..3，到 3 后再滑（修前：回绕到 0）
  for (let i = 1; i <= 6; i++) {
    const box = await page.locator('.pop-stack-view').boundingBox();
    await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    log(`next-past-last #${i}`, await read());
  }
  await page.screenshot({ path: path.join(SHOT_DIR, `stack-last-edge-${TAG}.png`) });
} finally {
  await browser.close().catch(() => {});
  srv.stop();
}
fs.writeFileSync(path.join(SHOT_DIR, `stack-readings-${TAG}.json`), JSON.stringify(out, null, 2));
