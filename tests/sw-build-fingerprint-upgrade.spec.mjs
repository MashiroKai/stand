// sw-build-fingerprint-upgrade.spec.mjs — 同 VERSION 热更的「旧页自动升级」判路
// （作者 2026-12-13 12:33 裁定转修）。
//
// 锁定（`swReg.js` 升级腿 + `main.js` serverConfig 接线，真实页面内驱动）：
//  ① 实测读数：本页注入构建指纹 ≠ 引擎当前指纹（**VERSION 未变也算旧页**）时，
//     即使后台有活跃 Delegate（`activeDelegates > 0`）与其他会话在流式输出，只要
//     用户当前打开的会话空闲 ⇒ 走同一让位判据 ⇒ 自动升级刷新（整页 reload）；
//  ② 反证：当前打开的会话确实在流式输出 ⇒ 升级刷新被安全延迟（只提示，不打断）；
//  ③ 接线：真 WS `serverConfig` 帧（`webFingerprint` 不匹配）即触发 ①，不经测试缝。
//
// Run: npx playwright test tests/sw-build-fingerprint-upgrade.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'resources', 'web');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const OWN_FP = 'aaaaaaaaaaaaaaaa';
const NEXT_FP = 'bbbbbbbbbbbbbbbb';

/** 夹具：本页注入的构建指纹固定为 OWN_FP（引擎 serve 时注入的那个值），WS 帧按需推。 */
async function bootApp(page) {
  await page.addInitScript((ownFp) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    window.__WEB_FINGERPRINT__ = ownFp;
  }, OWN_FP);

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    if (p.startsWith('/api/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  /** 供测试后置推帧（`serverConfig` 的 webFingerprint 就是引擎当前构建指纹）。 */
  const push = { send: () => {} };
  await page.routeWebSocket(/\/ws/, (ws) => {
    push.send = (obj) => ws.send(JSON.stringify(obj));
    ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    ws.send(JSON.stringify({
      type: 'sessionList', sessions: [{ id: 'root', name: 'root', agentName: 'Nebula' }],
      folders: [], activeId: 'root',
    }));
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'getConfig') ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') {
        ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'root', name: 'root', agentName: 'Nebula' }], folders: [], activeId: 'root' }));
      } else if (msg.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: msg.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
    });
  });

  await page.goto('http://localhost:1/');
  await page.waitForFunction(async () => {
    const s = (await import('/js/state.js')).default;
    return s.ws && s.ws.readyState === 1;
  }, null, { timeout: 15000 });
  // 开场门（nf-boot-gate）本身就是一条合法阻塞项——必须等它落下再判升级，
  // 否则测的是「启动中」而不是「后台繁忙」。
  await page.waitForFunction(() => !document.documentElement.classList.contains('nf-boot-gate'), null, { timeout: 20000 });
  return push;
}

/** 页面内的 LEDGER 键（同一「旧页→新构建」只兑现一次刷新）——测试按需清掉。 */
async function clearUpgradeLedger(page) {
  await page.evaluate(() => {
    for (const k of Object.keys(sessionStorage)) {
      if (k.startsWith('stand_sw_index_upgraded')) sessionStorage.removeItem(k);
    }
  });
}

test('① stale build fingerprint + background delegate + idle open session ⇒ automatic upgrade reload', async ({ page }) => {
  await bootApp(page);

  // 后台在跑（Delegate + 别的会话流式），用户当前打开的会话空闲
  const gate = await page.evaluate(async (nextFp) => {
    const state = (await import('/js/state.js')).default;
    state.activeSessionId = 'sess-open';
    state.busySessionIds.add('sess-delegate-a');
    state.busySessionIds.add('sess-delegate-b');
    state.activeDelegates = 3;
    const sw = await import('/js/swReg.js');
    return {
      activeDelegates: state.activeDelegates,
      busySessionIds: [...state.busySessionIds],
      openSessionStreaming: sw.isCurrentSessionStreaming(),
      blockers: sw.getIndexUpdateBlockers(),
      own: sw.ownBuildFingerprint(),
      verdict: sw.buildUpgradeVerdict(sw.ownBuildFingerprint(), nextFp),
    };
  }, NEXT_FP);

  expect(gate.activeDelegates).toBe(3);
  expect(gate.busySessionIds).toEqual(['sess-delegate-a', 'sess-delegate-b']);
  expect(gate.openSessionStreaming).toBe(false);
  expect(gate.blockers).toEqual([]);              // 后台流量不再产生任何阻塞项
  expect(gate.own).toBe(OWN_FP);
  expect(gate.verdict).toBe('stale');             // VERSION 未变也认得出旧页

  let navigations = 0;
  page.on('framenavigated', () => { navigations += 1; });

  const outcome = await page.evaluate(async (nextFp) => {
    const sw = await import('/js/swReg.js');
    return sw.handleBuildUpgrade(nextFp);
  }, NEXT_FP);
  expect(outcome).toBe('reloaded');

  await expect.poll(() => navigations, { timeout: 10000 }).toBeGreaterThan(0);
  // 换代后本页指纹已等于引擎读数（本夹具恒注入 OWN_FP，故这里只核判路仍可用）
  await page.waitForFunction(async () => {
    const s = (await import('/js/state.js')).default;
    return s.ws && s.ws.readyState === 1;
  }, null, { timeout: 15000 });
});

test('② negative control: the open session streaming still defers the upgrade reload', async ({ page }) => {
  await bootApp(page);
  await clearUpgradeLedger(page);

  const gate = await page.evaluate(async (nextFp) => {
    const state = (await import('/js/state.js')).default;
    state.activeSessionId = 'sess-open';
    state.busySessionIds.add('sess-open');       // 当前会话自己正在流式输出
    state.busySessionIds.add('sess-delegate');
    state.activeDelegates = 2;
    const sw = await import('/js/swReg.js');
    return {
      openSessionStreaming: sw.isCurrentSessionStreaming(),
      blockers: sw.getIndexUpdateBlockers(),
      outcome: sw.handleBuildUpgrade(nextFp),
    };
  }, NEXT_FP);

  expect(gate.openSessionStreaming).toBe(true);
  expect(gate.blockers).toContain('streaming-reply');
  expect(gate.outcome).toBe('notified');

  let navigations = 0;
  page.on('framenavigated', () => { navigations += 1; });
  // 只提示（`notified` 已在页内读数断言；提示面按当前窗口形态落在 toast 或 canvas
  // 通知位上，形态无关，这里只核「没有刷新」这一件事实）
  await page.waitForTimeout(1200);
  expect(navigations).toBe(0);                    // 不打断当前流式输出
});

test('③ wiring: a WS serverConfig frame with a mismatched webFingerprint triggers the same upgrade path', async ({ page }) => {
  const push = await bootApp(page);
  await clearUpgradeLedger(page);

  await page.evaluate(async () => {
    const state = (await import('/js/state.js')).default;
    state.activeSessionId = 'sess-open';
    state.busySessionIds.add('sess-delegate');
    state.activeDelegates = 1;
  });

  let navigations = 0;
  page.on('framenavigated', () => { navigations += 1; });
  push.send({ type: 'serverConfig', webFingerprint: NEXT_FP });

  await expect.poll(() => navigations, { timeout: 10000 }).toBeGreaterThan(0);
});
