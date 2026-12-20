#!/usr/bin/env node
// s0-3-offline-media.spec.mjs — 段 0 S0-3 媒体离线三项机检（零端口装置）。
//
// 判据（追踪报告 §2 S0-3）：
//   ② 断网打开已浏览媒体成功、未浏览媒体给明确离线提示（2 张截图）；
//   ③ 清缓存后行为可预测（nfCacheReset 后占用读数 entries=0 / bytes=0）。
//
// 装置：apiStubs 给 /api/nf-ticket（固定票表）与 /api/nf-file（favicon-192.png 字节）
// 走真实账本链（nfTicket mint → nfFileCache 入账 → 灯箱 presentImage）；断网用
// context.setOffline(true) + 后注册路由 abort('/api/nf-*') 双保险（navigator.onLine=false）。
//
// 用法：node tests/s0-3-offline-media.spec.mjs [--evidence-dir <dir>]

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const argv = process.argv.slice(2);
const evIdx = argv.indexOf('--evidence-dir');
const EVIDENCE = evIdx >= 0
  ? argv[evIdx + 1]
  : (process.env.S0_EVIDENCE_DIR || join(ROOT, '..', '..', 'tmp', 'app-stage0-pwa-20261219', 'evidence', 's0-3-offline-media'));
mkdirSync(EVIDENCE, { recursive: true });

let failures = 0;
const readings = [];
function check(name, cond, detail) {
  readings.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  — ' + JSON.stringify(detail) : ''}`);
  if (!cond) failures += 1;
}

const CACHED_PATH = '/tmp/s0-cached.png';
const UNCACHED_PATH = '/tmp/s0-uncached.png';
const PNG = readFileSync(join(WEB, 'favicon-192.png'));
const API_STUBS = {
  '/api/neblink/status': { body: { loggedIn: true, relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] } },
  '/api/bots': { body: { bots: [] } },
  '/api/nf-ticket': {
    body: {
      tickets: {
        [CACHED_PATH]: { t: 's0-tok-cached', exp: Date.now() + 1800000, size: PNG.length, cid: '' },
        [UNCACHED_PATH]: { t: 's0-tok-uncached', exp: Date.now() + 1800000, size: PNG.length, cid: '' },
      },
    },
  },
  '/api/nf-file': { raw: PNG, contentType: 'image/png' },
  '/api/nf-obj': { raw: PNG, contentType: 'image/png' },
};
const CONFIG = { llm: { providers: {} }, features: { bot: true } };

const pw = loadPlaywright();
const { browser } = await launchBrowser(pw.mod.playwright || pw.mod);
try {
  const s = await createSession(browser, {
    width: 1440, height: 900, colorScheme: 'dark', locale: 'zh-CN', apiStubs: API_STUBS,
  });
  await s.boot({ sessionId: 's0-root', sessions: [{ id: 's0-root', name: 'Nebula', agentName: 'Nebula' }], config: CONFIG, messages: [] });

  const openLb = async (path) => {
    await s.page.evaluate(async (p) => {
      const lb = await import('/js/lightbox.js');
      lb.closeLightbox();
      lb.openLightbox('/api/nf-file?path=' + encodeURIComponent(p), 's0 media', p);
    }, path);
  };
  const lbState = () => s.page.evaluate(() => {
    const overlay = document.querySelector('.nf-lightbox');
    const img = document.querySelector('.nf-lightbox-img');
    const status = document.querySelector('.nf-lightbox-status');
    return {
      open: !!overlay && overlay.classList.contains('on'),
      imgLoaded: !!img && img.classList.contains('loaded') && img.naturalWidth > 0,
      imgW: img ? img.naturalWidth : 0,
      statusVisible: !!status && getComputedStyle(status).display !== 'none',
      statusText: status ? (status.textContent || '').trim() : '',
      statusClass: status ? status.className : '',
      online: navigator.onLine,
    };
  });

  // ── ① 在线打开第一张图（入账） ────────────────────────────────────────────
  await openLb(CACHED_PATH);
  let st = null;
  for (let i = 0; i < 40; i++) {
    st = await lbState();
    const stats = await s.page.evaluate(async () => (await import('/js/nfFileCache.js')).nfCacheStats());
    if (st.imgLoaded && stats.entries > 0) break;
    await s.page.waitForTimeout(150);
  }
  const statsAfterOnline = await s.page.evaluate(async () => (await import('/js/nfFileCache.js')).nfCacheStats());
  check('online: cached-candidate image opens and is written to nf cache ledger',
    !!st && st.imgLoaded && st.imgW > 0 && statsAfterOnline.entries > 0,
    { st, entries: statsAfterOnline.entries, bytes: statsAfterOnline.bytes });
  await settle(s.page, 300);
  await s.page.evaluate(async () => { const lb = await import('/js/lightbox.js'); lb.closeLightbox(); });
  await settle(s.page, 200);

  // ── ② 断网：已浏览媒体（账本命中）仍能打开 ─────────────────────────────────
  await s.page.context().setOffline(true);
  await s.page.route('**/api/nf-*', (route) => route.abort('internetdisconnected'));
  await settle(s.page, 200);
  const offlineFlag = await s.page.evaluate(() => navigator.onLine);
  check('offline emulation active (navigator.onLine === false)', offlineFlag === false, { navigatorOnLine: offlineFlag });

  await openLb(CACHED_PATH);
  for (let i = 0; i < 40; i++) {
    st = await lbState();
    if (st.imgLoaded) break;
    await s.page.waitForTimeout(150);
  }
  check('offline: previously viewed media opens from cache', !!st && st.open && st.imgLoaded && !st.statusVisible,
    st);
  await settle(s.page, 300);
  await s.page.screenshot({ path: join(EVIDENCE, 's0-3-offline-cached-media.png'), animations: 'disabled', scale: 'css' });
  await s.page.evaluate(async () => { const lb = await import('/js/lightbox.js'); lb.closeLightbox(); });
  await settle(s.page, 200);

  // ── ③ 断网：未浏览媒体 → 明确离线提示 ─────────────────────────────────────
  await openLb(UNCACHED_PATH);
  for (let i = 0; i < 120; i++) { // legacyFetch 退避 300+1000+3000ms
    st = await lbState();
    if (st.statusVisible && /离线|offline/i.test(st.statusText)) break;
    await s.page.waitForTimeout(250);
  }
  check('offline: never-viewed media shows explicit offline copy',
    !!st && st.statusVisible && /网络不可用（离线）/.test(st.statusText),
    st);
  await settle(s.page, 200);
  await s.page.screenshot({ path: join(EVIDENCE, 's0-3-offline-uncached-media.png'), animations: 'disabled', scale: 'css' });

  // ── ④ 清缓存 → 占用读数归零 ────────────────────────────────────────────────
  const beforeClear = await s.page.evaluate(async () => (await import('/js/nfFileCache.js')).nfCacheStats());
  const afterClear = await s.page.evaluate(async () => {
    const m = await import('/js/nfFileCache.js');
    await m.nfCacheReset();
    return m.nfCacheStats();
  });
  check('cache stats non-zero before clear', beforeClear.entries > 0 && beforeClear.bytes > 0,
    { entries: beforeClear.entries, bytes: beforeClear.bytes });
  check('clear cache resets usage readings to zero', afterClear.entries === 0 && afterClear.bytes === 0,
    { entries: afterClear.entries, bytes: afterClear.bytes });
  check('media page zero JS errors', s.errors.filter((e) => !/ResizeObserver loop/i.test(e)).length === 0, s.errors.slice(0, 3));

  await s.close();
  writeFileSync(join(EVIDENCE, 'readings.json'), JSON.stringify({ generatedAt: new Date().toISOString(), readings }, null, 2));
  console.log(`\n${failures === 0 ? 'ALL PASSED' : 'FAILURES: ' + failures} (${readings.length} checks) — evidence: ${EVIDENCE}`);
  process.exitCode = failures ? 1 : 0;
} finally {
  await browser.close();
}
