// sw-session-dead-recovery.spec.mjs — 2026-12-23 console-styles-link 排障批回归。
//
// 现场（2026-12-23 15:17 作者手机 iPhone Safari @ link.mystand.space 截图 +
// 15:30 本机 curl 实证）：中继（link 域 Caddy/OIDC 层）对未认证静态资产回
// 403 JSON（GET /css/base.css → 403 application/json；同刻 /api/health → 200
// 透传；引擎本体不设门、恒 200——localhost:6138 与 Host 头双验证）。
// 生产死锁链：09:15 换包 → manifest sha 变 → 壳内旧缓存键失效 → 资产走同源
// 兜底 fetch 撞 403 → boot gate 失败卡「页面样式加载失败」；「重试」的壳永远
// 来自 SW 缓存（导航面不验会话）→ 资产再 403 → 死循环 = 作者「一直进不去」，
// 唯一人工逃生门是「绕过缓存重试」（?nfsw=0）。
//
// 修复件（src/main/resources/web/sw.js）：同源资产 401/403 ⇒ SW 一次性
// client.navigate('/api/auth/login?return_to=<原路径>')，5 分钟冷却防循环。
//
// 本 spec 用真 sw.js + node http harness + Playwright：
//   B（入清单键面 · 换包 sha 变链路）：manifest v2 (sha X) 资产 200 装缓存 →
//      翻 v3 (sha Y) + 资产 403（模拟换包后会话死）→ reload → 断言自动落到
//      /api/auth/login?return_to=%2F；随后回 '/' 再撞 403 → 冷却内不二次重定向；
//   A（未入清单面，新浏览器实例 = 新 SW = 绕开 B 的冷却）：资产 403 + 空
//      manifest → 断言同样落登录页；
//   负面（B 前半）：资产 200 全程零重定向。
//
// Run: node tests/sw-session-dead-recovery.spec.mjs
//      NFSW_SPEC_ENGINE=chromium 可强制换引擎（缺省 webkit 优先，launch 失败自动兜底）

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit, chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const SW_PATH = join(HERE, '..', 'src', 'main', 'resources', 'web', 'sw.js');
const SW_CODE = readFileSync(SW_PATH, 'utf8');

const ok = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  — ' + JSON.stringify(detail) : ''}`);
  if (!cond) process.exitCode = 1;
};

const ASSET_V2 = 'body{color:teal}';
const ASSET_V3 = 'body{color:red}';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const LOGIN_MARKER = 'LOGIN_PAGE_RECOVERY_MARKER';

const INDEX = `<!doctype html><meta charset="utf-8"><title>console</title>
<link rel="stylesheet" href="/css/app.css">
<body>console boot
<script>
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
</script></body>`;

// —— harness 状态（场景间显式翻转，断言依据 server 侧请求账本）——
let assetDead = false; // false → /css/app.css 200 text/css；true → 403 application/json（中继死会话形状）
let assetBody = ASSET_V2;
let manifestVersion = 'v0';
let manifestFiles = {}; // 例：{ 'css/app.css': { sha256, size } }
const assetLog = []; // { url, status }
const loginHits = []; // { return_to }

const srv = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/sw.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(SW_CODE);
    return;
  }
  if (u.pathname === '/api/static-manifest') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ version: manifestVersion, files: manifestFiles }));
    return;
  }
  if (u.pathname === '/css/app.css') {
    if (assetDead) {
      // 中继 403 形状（2026-12-23 15:30 实测）：application/json 25B，非重定向
      assetLog.push({ url: req.url, status: 403 });
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'forbidden' }));
      return;
    }
    assetLog.push({ url: req.url, status: 200 });
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(assetBody);
    return;
  }
  if (u.pathname === '/api/auth/login') {
    loginHits.push({ return_to: u.searchParams.get('return_to') });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`<html><body>${LOGIN_MARKER}</body></html>`);
    return;
  }
  if (u.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(INDEX);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('nf');
});

async function waitControlled(page) {
  let controlled = false;
  for (let i = 0; i < 40 && !controlled; i++) {
    await page.waitForTimeout(150);
    controlled = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return false;
      const reg = await navigator.serviceWorker.getRegistration();
      return !!(reg && reg.active && navigator.serviceWorker.controller);
    });
    if (!controlled && i === 8) await page.reload();
  }
  return controlled;
}

/** 轮询等待页面 URL 前缀命中（client.navigate 是 SW 侧异步动作，无导航事件可挂）。 */
async function waitForUrlPrefix(page, prefix, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (page.url().startsWith(prefix)) return true;
    await page.waitForTimeout(200);
  }
  return page.url().startsWith(prefix);
}

/** 生产里 manifest 由 app 侧拉 /api/static-manifest 后 postMessage 同步给 SW
 *  （SET_ASSET_CONFIG）——本 harness 用同一消息面驱动，保证走 sha 键面。 */
const syncManifest = (page, version, files) =>
  page.evaluate(async ({ version, files }) => {
    const reg = await navigator.serviceWorker.getRegistration();
    reg.active.postMessage({
      type: 'SET_ASSET_CONFIG',
      manifest: { version, files },
      cdnEnabled: false,
      cdnBase: '',
      loopbackBase: '',
      loopbackFiles: {},
    });
  }, { version, files });

const count403 = () => assetLog.filter((e) => e.status === 403).length;

await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const base = `http://127.0.0.1:${port}`;
const LOGIN_PREFIX = `${base}/api/auth/login`;

let engineName = process.env.NFSW_SPEC_ENGINE || 'webkit';
let browser = null;
{
  const impls = engineName === 'chromium' ? { chromium } : { webkit, chromium };
  let lastErr = null;
  for (const [name, impl] of Object.entries(impls)) {
    try {
      browser = await impl.launch({ headless: true });
      engineName = name;
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!browser) {
    console.log(`SKIP  playwright browser unavailable (${String(lastErr && lastErr.message).slice(0, 120)})`);
    srv.close();
    process.exit(0);
  }
}
console.log(`# engine=${engineName}`);

try {
  // ── 场景 B：入清单键面 · 换包 sha 变 → 死会话 403 → 自愈重定向 ──
  assetDead = false;
  assetBody = ASSET_V2;
  manifestVersion = 'v2';
  manifestFiles = { 'css/app.css': { sha256: sha256(ASSET_V2), size: ASSET_V2.length } };

  const ctxB = await browser.newContext();
  const pageB = await ctxB.newPage();
  await pageB.goto(base + '/');
  const controlledB = await waitControlled(pageB);
  ok('B0 SW active and controls the origin', controlledB);

  // B1 负面：会话活着（资产 200）——重载后留在原地，绝不误弹登录。
  // 先按生产形状同步 manifest（SET_ASSET_CONFIG）⇒ 资产走 sha 键面（键未命中 →
  // 同源兜底 200 → 按 (relPath, shaX) 落盘）。
  await syncManifest(pageB, 'v2', { 'css/app.css': { sha256: sha256(ASSET_V2), size: ASSET_V2.length } });
  await pageB.waitForTimeout(400);
  await pageB.reload();
  await pageB.waitForTimeout(2000);
  ok('B1 assets 200 → page stays on console (no spurious redirect)', pageB.url() === base + '/', pageB.url());
  ok('B1 asset served 200 at least once', assetLog.some((e) => e.status === 200));

  // B2 换包（sha X→Y）+ 会话死（资产 403）——复现生产死锁链的资产腿。
  // SET_ASSET_CONFIG(v3) 同时会把旧 sha 键当非活跃哈希清掉（touchAndEnforceLru），
  // 与生产换包后的缓存失效形状一致。
  const b403Before = count403();
  assetDead = true;
  manifestVersion = 'v3';
  manifestFiles = { 'css/app.css': { sha256: sha256(ASSET_V3), size: ASSET_V3.length } };
  await syncManifest(pageB, 'v3', { 'css/app.css': { sha256: sha256(ASSET_V3), size: ASSET_V3.length } });
  await pageB.waitForTimeout(400);
  await pageB.reload();
  const landedB = await waitForUrlPrefix(pageB, LOGIN_PREFIX);
  ok('B2 keyed asset 403 → SW auto-navigates to login', landedB, pageB.url());
  ok('B2 landed on the login marker page', (await pageB.textContent('body')).includes(LOGIN_MARKER));
  ok('B2 server actually saw the keyed-miss network 403', count403() > b403Before,
     { before: b403Before, after: count403() });
  ok('B2 login URL carries return_to=/ (back to console after re-auth)',
     loginHits.length > 0 && loginHits[loginHits.length - 1].return_to === '/', loginHits);

  // B3 冷却：回控制台再撞 403，5 分钟内不得二次重定向（防循环闸）
  await pageB.goto(base + '/');
  await pageB.waitForTimeout(2500);
  ok('B3 repeat 403 within cooldown does NOT redirect again', pageB.url() === base + '/', pageB.url());
  await ctxB.close();

  // ── 场景 A：未入清单面（空 manifest）· 新浏览器实例 = 新 SW = 冷却归零 ──
  assetDead = true;
  manifestVersion = 'v4';
  manifestFiles = {};
  const browserA = await (engineName === 'chromium' ? chromium : webkit).launch({ headless: true });
  try {
    const ctxA = await browserA.newContext();
    const pageA = await ctxA.newPage();
    await pageA.goto(base + '/');
    await waitControlled(pageA);
    await pageA.reload();
    const landedA = await waitForUrlPrefix(pageA, LOGIN_PREFIX);
    ok('A1 unkeyed asset 403 → SW auto-navigates to login', landedA, pageA.url());
    ok('A1 landed on the login marker page', (await pageA.textContent('body')).includes(LOGIN_MARKER));
    ok('A1 login URL carries return_to=/', loginHits.some((h) => h.return_to === '/'), loginHits);
    await ctxA.close();
  } finally {
    await browserA.close();
  }
} finally {
  await browser.close();
  srv.close();
}
console.log(`# asset 403 count=${assetLog.filter((e) => e.status === 403).length}, login hits=${loginHits.length}`);
