// sw-ticket-navigation.spec.mjs — #5177 Mac Safari 本机票「刚生成就被判已用」回归。
//
// 现场（Mac 端引擎日志 2026-12-17 16:14:11 / 16:14:37）：
//   console ticket redeemed ... origin=local-ticket ua=Safari loopback=true
//   GET /?ticket=…  status=303   （第一拨：票被销毁）
//   GET /?ticket=…  status=403   （~25ms 后第二拨到同一 URL：Ticket rejected）
//
// 机制：本机票导航 `GET /?ticket=` 经 SW 接管后，`fetch(event.request)` 继承导航请求的
// `redirect: "manual"`，只拿回 opaqueredirect（WebKit 实测 type=opaqueredirect, status=0）。
// Safari 对 opaqueredirect 导航会重拨原始 URL —— 第一拨已烧票，第二拨撞 403「已用」。
// 修法 = SW 对带 `ticket` 的导航零接管（直接 return，让浏览器导航栈自己走 303 + Set-Cookie）。
//
// 本 spec 用真 `sw.js` 起 node http harness + Playwright WebKit：
//   1. 先访问 `/` 让 SW 注册并受控；
//   2. 再导航 `/?ticket=T1`（一次性 303 + Set-Cookie，二次复用 403）；
//   3. 断言：票请求只到一次、是浏览器文档导航（sec-fetch-dest=document，不是 SW fetch 的
//      empty）、303 后跟 `/` 且最终 URL 是 `/`、未出现 403「Ticket rejected」。
//
// Run: node tests/sw-ticket-navigation.spec.mjs

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const SW_PATH = join(HERE, '..', 'src', 'main', 'resources', 'web', 'sw.js');
const SW_CODE = readFileSync(SW_PATH, 'utf8');

const ok = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  — ' + JSON.stringify(detail) : ''}`);
  if (!cond) process.exitCode = 1;
};

const INDEX = `<!doctype html><meta charset="utf-8"><title>console</title><body>console boot
<script>
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
</script></body>`;

const log = [];
const usedTickets = new Set();

const srv = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const entry = {
    url: req.url,
    cookie: req.headers.cookie || '',
    dest: req.headers['sec-fetch-dest'] || null,
    mode: req.headers['sec-fetch-mode'] || null,
    status: null,
  };
  log.push(entry);
  if (u.pathname === '/sw.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
    res.end(SW_CODE);
    return;
  }
  if (u.pathname === '/api/static-manifest') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version: 'v1', files: {} }));
    return;
  }
  if (u.pathname === '/' && u.searchParams.has('ticket')) {
    const t = u.searchParams.get('ticket');
    if (usedTickets.has(t)) {
      // 第二拨 = 票已烧（生产里就是 403「Ticket rejected」结果页）
      entry.status = 403;
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>Ticket rejected</h1><p>The ticket is unknown, already used, or revoked.</p>');
    } else {
      usedTickets.add(t);
      entry.status = 303;
      res.writeHead(303, { Location: '/', 'Set-Cookie': 'sid=s1; Path=/; HttpOnly; SameSite=Lax' });
      res.end();
    }
    return;
  }
  if (u.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(INDEX);
    return;
  }
  res.writeHead(404);
  res.end('nf');
});

await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const base = `http://127.0.0.1:${port}`;

let browser;
try {
  browser = await webkit.launch({ headless: true });
} catch (e) {
  console.log(`SKIP  webkit browser unavailable (${String(e && e.message).slice(0, 120)})`);
  srv.close();
  process.exit(0);
}

try {
  const context = await browser.newContext();
  const page = await context.newPage();

  // 1. First visit: register the SW and become controlled (the state a returning Mac console is in).
  await page.goto(base + '/');
  let controlled = false;
  for (let i = 0; i < 40 && !controlled; i++) {
    await page.waitForTimeout(150);
    controlled = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return false;
      const reg = await navigator.serviceWorker.getRegistration();
      return !!(reg && reg.active && navigator.serviceWorker.controller);
    });
    // A freshly activated SW controls the next navigation; reload once it is active.
    if (!controlled && i === 8) await page.reload();
  }
  ok('SW is active and controls the console origin before the ticket navigation', controlled);

  // 2. `stand token` style navigation: one-shot ticket, 303 + Set-Cookie, second use => 403.
  usedTickets.delete('T1');
  log.length = 0;
  await page.goto(base + '/?ticket=T1');
  await page.waitForTimeout(400);

  const ticketReqs = log.filter((e) => e.url.includes('ticket='));
  const redeemed = ticketReqs.filter((e) => e.status === 303);
  const rejected = ticketReqs.filter((e) => e.status === 403);
  ok('the ticket URL reaches the server exactly once (no second burned-ticket request)', ticketReqs.length === 1,
    ticketReqs.map((e) => [e.url, e.status]));
  ok('the ticket request is the browser document navigation, not an SW fetch (sec-fetch-dest=document)',
    ticketReqs[0] && ticketReqs[0].dest === 'document', ticketReqs[0]);
  ok('the ticket request carries no stale cookie', ticketReqs[0] && ticketReqs[0].cookie === '', ticketReqs[0] && ticketReqs[0].cookie);
  ok('after the 303 the redirected document loads with the new session cookie',
    log.some((e) => e.url === '/' && e.cookie.includes('sid=s1')), log.map((e) => [e.url, e.cookie]));
  ok('final URL is the clean console root (ticket gone from URL)', page.url() === base + '/', page.url());
  const body = await page.evaluate(() => document.body.innerText);
  ok('console shell rendered (not a 403 "Ticket rejected" page)',
    body.includes('console boot') && !body.includes('Ticket rejected'), body.slice(0, 60));
  ok('the one-shot ticket was redeemed (303) and never hit 403', redeemed.length === 1 && rejected.length === 0,
    { redeemed: redeemed.length, rejected: rejected.length });
} finally {
  await browser.close();
  srv.close();
}
