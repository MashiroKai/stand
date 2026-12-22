// canvas-takeover-stale-chunk-selfheal.spec.mjs — #5885 接管壳换代自愈回归。
//
// 现场（daemon.out 2026-12-22 20:24:27-20:25:21 + 作者 20:25 实拍）：引擎 16:07
// 换装 beta.2 后旧壳点击接管 → import('./viewers/browserTakeover.js') 的 hash
// chunk（beta.1 产 browserTakeover-OCJ4SUK4.js）已被换代物理删除 → 404 七连 →
// 死卡，「重试」重跑必败链路。且 sw.js 对 `/` 的 SWR 缓存优先（navigateResponse）
// 会把普通 location.reload() 再送回旧壳 —— 自愈重载必须走 `?nfsw=` 逃生门
// （SW 零接管 → no-cache index 直连网络拿新壳）。
//
// 本 spec 三段（真 chromium + 静态 harness）：
//   A. 成功腿：DevTree 下 importBrowserTakeoverViewer() 返回模块对象（含挂载函数）。
//   B. 自愈重载语义（staleShellBypassReload 直测）：
//      · 防环闸扣住（20s 内刚刷过）⇒ false 且不发起导航；
//      · 闸开 ⇒ true，页面重载到 ?nfsw=<ts>、ticket 参数被剥、其余 query 保留；
//      · 重载后防环闸立即扣住（防循环实证）。
//      注：为什么不用「模块文件 404」模拟失败腿 —— DevTree 裸 ESM 图里 canvas.js 的
//      静态闭包经 activityBar→sidebar→chat.js 静态到达 browserTakeover.js（BFS 实测），
//      文件级 sabotage 会连带打断 canvas.js 整个导入；生产打包图里该 chunk 是点击时
//      懒取（app-*.js 动态 import 实测 + 报障现场 7× 404），import 拒绝→reloading/null
//      的接线是一行三元式，由 A 腿（真实 import 成功）+ build-web 严格闸覆盖。
//   C. swReg 被阻塞升级重试腿（#5885 追补）：INDEX_UPDATED 在阻塞期到达 →
//      'notified' 且挂起重试；阻塞清零后 ~2s 补刷新；同一 hash 去重；
//      resetIndexUpdateStateForTest 撤销挂起后不再补刷。
//
// Run: node tests/canvas-takeover-stale-chunk-selfheal.spec.mjs

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');

// harness 页：引入 worktree 源码树的 canvas.js 与 swReg.js，暴露测试缝。
const PAGE = `<!doctype html><meta charset="utf-8"><title>selfheal harness</title><body>harness
<script type="module">
  try {
    const canvas = await import('/src/main/resources/web/js/canvas.js');
    window.__hooks = canvas._canvasTakeoverSelfHealTestHooks;
    const sw = await import('/src/main/resources/web/js/swReg.js');
    window.__sw = sw;
  } catch (e) {
    window.__importError = String((e && e.message) || e);
  }
  window.__blockers = [];
  window.__reloaded = 0;
  window.__notified = 0;
  window.__booted = true;
</script>`;

const ok = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  — ' + JSON.stringify(detail) : ''}`);
  if (!cond) process.exitCode = 1;
};

// 静态服务（双根：仓库根 → web 源码根；canvas 依赖链里有以 web 根为基准的绝对
// 路径，如 /vendor/*、/js/locales/* —— 与引擎静态面的双根布局一致）。
const WEB_ROOT = resolve(root, 'src/main/resources/web');
// 防穿越闸（平台无关）：resolve 在 Windows 产生反斜杠，startsWith(root + '/') 恒假。
const under = (base, p) => p === base || p.startsWith(base + sep);
async function serveFile(pathname) {
  const fromRoot = resolve(root, '.' + pathname);
  if (under(root, fromRoot)) {
    try { return await readFile(fromRoot); } catch { /* fall through */ }
  }
  const fromWeb = resolve(WEB_ROOT, '.' + pathname);
  if (under(WEB_ROOT, fromWeb)) return await readFile(fromWeb);
  throw Error('outside roots');
}
const failedRequests = [];
const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/harness') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(PAGE);
      return;
    }
    const name = resolve(root, '.' + u.pathname);
    if (!under(root, name)) throw Error('path');
    const type = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' }[extname(name)] || 'application/octet-stream';
    const data = await serveFile(u.pathname);
    res.writeHead(200, { 'Content-Type': type });
    res.end(data);
  } catch {
    failedRequests.push(req.url);
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });

  // ── A. 成功腿（sabotage 关）────────────────────────────────────────────
  await page.goto(`${base}/harness?ticket=T1&keep=1`);
  await page.waitForFunction(() => window.__booted === true);
  ok('harness booted without import error', (await page.evaluate(() => !window.__importError)), await page.evaluate(() => window.__importError));
  if (await page.evaluate(() => !!window.__importError)) {
    console.log('  failed requests:', JSON.stringify(failedRequests));
  }  const modOk = await page.evaluate(() => !!window.__hooks && typeof window.__hooks.importBrowserTakeoverViewer === 'function');
  ok('self-heal test hooks exposed', modOk);
  const successLeg = await page.evaluate(async () => {
    const mod = await window.__hooks.importBrowserTakeoverViewer();
    return mod && typeof mod === 'object' && typeof mod.mountCanvasBrowserStream === 'function';
  });
  ok('A: success leg returns module (dev tree serves the chunk)', successLeg === true);

  // ── B. 自愈重载语义（staleShellBypassReload 直测）─────────────────────
  // B1. 防环闸扣住（预种新鲜时间戳）⇒ false，不导航。
  await page.evaluate(() => {
    sessionStorage.setItem('stand_chunk_reload_at', String(Date.now()));
  });
  const guarded = await page.evaluate(() => {
    const before = location.href;
    const r = window.__hooks.staleShellBypassReload();
    return { r, urlUnchanged: location.href === before };
  });
  ok('B1: guard-blocked reload returns false', guarded.r === false, guarded.r);
  ok('B1: guard-blocked reload does not navigate', guarded.urlUnchanged === true);

  // B2. 闸开（时间戳拨旧）⇒ true + 重载到 ?nfsw=<ts>、ticket 剥掉、keep 保留。
  await page.evaluate(() => {
    sessionStorage.setItem('stand_chunk_reload_at', String(Date.now() - 30_000));
  });
  const reloadLeg = await page.evaluate(() => window.__hooks.staleShellBypassReload());
  ok('B2: open-guard reload returns true', reloadLeg === true, reloadLeg);
  await page.waitForURL(/nfsw=/, { timeout: 5000 });
  const after = new URL(page.url());
  ok('B2: reload URL carries nfsw cache-bust', after.searchParams.has('nfsw'));
  ok('B2: one-shot ticket param stripped', !after.searchParams.has('ticket'));
  ok('B2: unrelated query preserved', after.searchParams.get('keep') === '1');

  // B3. 重载后的新页面：防环闸（刚写入的时间戳）立即扣住 —— 防循环实证。
  await page.waitForFunction(() => window.__booted === true, { timeout: 10_000 });
  const loopGuard = await page.evaluate(async () => {
    const stampedAt = Number(sessionStorage.getItem('stand_chunk_reload_at') || '0');
    const fresh = Date.now() - stampedAt < 20_000;
    const r = await window.__hooks.staleShellBypassReload();
    return { fresh, r };
  });
  ok('B3: fresh guard stamp survives the reload', loopGuard.fresh === true);
  ok('B3: immediate re-entry is blocked (no reload loop)', loopGuard.r === false, loopGuard.r);

  // ── C. swReg 被阻塞升级的重试腿 ────────────────────────────────────────
  // C1. 阻塞期到达 → 'notified' + 挂起；阻塞清零 → ~2s 内补刷新一次。
  await page.evaluate(() => {
    window.__blockers = ['boot-in-progress'];
    window.__reloaded = 0;
    window.__notified = 0;
  });
  const blocked = await page.evaluate(() => window.__sw.handleSwMessage(
    { type: 'INDEX_UPDATED', hash: 'h-defer-1' },
    {
      getBlockers: () => window.__blockers,
      reload: () => { window.__reloaded += 1; },
      notify: () => { window.__notified += 1; },
    }
  ));
  ok('C1: blocked INDEX_UPDATED → notified (not silently dropped)', blocked === 'notified', blocked);
  await page.evaluate(() => { window.__blockers = []; });
  await page.waitForFunction(() => window.__reloaded >= 1, null, { timeout: 6000 });
  const c1 = await page.evaluate(() => ({ reloaded: window.__reloaded, notified: window.__notified }));
  ok('C1: deferred reload fired exactly once after blockers cleared', c1.reloaded === 1, c1);
  ok('C1: toast was shown at block time', c1.notified === 1, c1);

  // C2. 同一 hash 去重（台账）照旧 —— 60s 内二次投递 'ignored'。
  const dedup = await page.evaluate(() => window.__sw.handleSwMessage(
    { type: 'INDEX_UPDATED', hash: 'h-defer-1' },
    { getBlockers: () => [], reload: () => { window.__reloaded += 1; }, notify: () => {} }
  ));
  ok('C2: same-hash re-delivery deduped by ledger', dedup === 'ignored', dedup);

  // C3. reset 撤销挂起：阻塞到达 → armed → reset → 阻塞清零后不再补刷。
  await page.evaluate(() => {
    window.__blockers = ['boot-in-progress'];
    const before = window.__reloaded;
    window.__sw.handleSwMessage(
      { type: 'INDEX_UPDATED', hash: 'h-defer-2' },
      { getBlockers: () => window.__blockers, reload: () => { window.__reloaded += 1; }, notify: () => {} }
    );
    window.__sw.resetIndexUpdateStateForTest();
    window.__blockers = [];
    window.__reloadedAtReset = before;
  });
  await page.waitForTimeout(2600);
  const c3 = await page.evaluate(() => window.__reloaded);
  ok('C3: reset cancels the deferred reload (no extra reload)', c3 === 1, c3);

  console.log('\ncanvas-takeover-stale-chunk-selfheal: done');
} finally {
  if (browser) await browser.close().catch(() => {});
  server.close();
}
