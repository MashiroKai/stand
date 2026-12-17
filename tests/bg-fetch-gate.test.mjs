// bg-fetch-gate.test.mjs — 后台并发闸 / 超时 / 用户请求优先（#5213）
//
// 现场（2026-12-17 22:22–22:23）：浏览器对同源 HTTP/1.1 只有 6 条连接。链接预览
// （/api/link/unfurl 逐条并发）、额度探测（每 provider 一条 POST）、delegate 链镜像、
// wiki 图谱同时占满连接池时，用户点击后的投影刷新只能排队几十秒 ⇒「点了没用」。
//
// 本测试锁 bgFetch.js 的五条不变量：
//   ① 后台请求全局并发 ≤ 2（默认）；
//   ② 后台请求超时即 abort 并释放槽位（队列继续前进，不永挂）；
//   ③ fetchWithTimeout（用户操作）不进后台队列：后台两条占满时它仍立刻发出；
//   ④ fetchWithTimeout 超时同样 abort（用户操作有界，不无限等待）；
//   ⑤ 关键后台调用点确实走 bgFetch / 用户写路确实带超时（源码契约，防回退）。
//
// 纯 node:test + 假 fetch，零网络零浏览器。Run: node --test tests/bg-fetch-gate.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bgFetch,
  fetchWithTimeout,
  _setMaxBgForTests,
  _activeBgForTests,
} from '../src/main/resources/web/js/bgFetch.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const realFetch = globalThis.fetch;

function makeGate() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function abortError() {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

/** 装一个可手工放行的假 fetch：记录并发峰值/启动顺序，支持按 URL 前缀挂起或报错。 */
function installFetch({ hangPrefixes = [], hangAll = false } = {}) {
  const state = { active: 0, maxActive: 0, started: [], gates: new Map(), released: false };
  globalThis.fetch = async (url, init = {}) => {
    state.active += 1;
    state.maxActive = Math.max(state.maxActive, state.active);
    state.started.push(url);
    try {
      const shouldHang = hangAll || hangPrefixes.some((p) => String(url).startsWith(p));
      if (shouldHang && !state.released) {
        const gate = makeGate();
        state.gates.set(url, gate);
        const settled = gate.promise.then(() => ({ ok: true, url, status: 200 }));
        if (init && init.signal) {
          await new Promise((resolve, reject) => {
            if (init.signal.aborted) return reject(abortError());
            init.signal.addEventListener('abort', () => reject(abortError()), { once: true });
            settled.then(resolve, reject);
          });
        } else {
          await settled;
        }
      }
      return { ok: true, url, status: 200 };
    } finally {
      state.active -= 1;
    }
  };
  return {
    state,
    release(url) {
      const g = state.gates.get(url);
      if (g) g.resolve();
    },
    releaseAll() {
      state.released = true;
      for (const g of state.gates.values()) g.resolve();
    },
  };
}

test.afterEach(() => {
  globalThis.fetch = realFetch;
  _setMaxBgForTests(2);
});

test('① 后台并发 ≤ 2：6 条 bgFetch 同时排队，同时只有 2 条在飞', async () => {
  const env = installFetch({ hangAll: true });
  const urls = Array.from({ length: 6 }, (_, i) => `/bg-${i}`);
  const ps = urls.map((u) => bgFetch(u));
  await tick();
  assert.equal(env.state.started.length, 2, 'only two background requests launch at once');
  assert.equal(env.state.maxActive, 2);
  assert.equal(_activeBgForTests(), 2);
  env.releaseAll();
  await Promise.all(ps);
  await tick();
  assert.equal(env.state.maxActive, 2, 'peak concurrency never exceeds the cap');
  assert.equal(_activeBgForTests(), 0);
});

test('② 后台超时即 abort：abort 后槽位释放，队列里的下一条继续前进', async () => {
  const env = installFetch({ hangPrefixes: ['/hang'] });
  const slow = bgFetch('/hang-1', {}, { timeoutMs: 25 });
  const queued = bgFetch('/ok-2', {}, { timeoutMs: 1000 });
  await assert.rejects(slow, (e) => e && e.name === 'AbortError');
  const res = await queued;
  await tick();
  assert.equal(res.url, '/ok-2');
  assert.equal(_activeBgForTests(), 0, 'slot is released after timeout');
  assert.equal(env.state.maxActive <= 2, true);
});

test('③ 用户请求优先：后台两条占满时 fetchWithTimeout 立刻发出（不进队列）', async () => {
  const env = installFetch({ hangPrefixes: ['/bg'] });
  const a = bgFetch('/bg-a');
  const b = bgFetch('/bg-b');
  await tick();
  assert.equal(_activeBgForTests(), 2, 'background slots are both occupied');
  const before = env.state.started.length;
  const userRes = await fetchWithTimeout('/user-op', {}, 1000);
  assert.equal(userRes.url, '/user-op');
  assert.ok(env.state.started.slice(before).includes('/user-op'), 'user request is dispatched immediately');
  assert.equal(env.state.maxActive, 3, 'user request ran alongside the full background pool');
  env.releaseAll();
  await Promise.all([a, b]);
});

test('④ 用户请求有界：fetchWithTimeout 超时 abort 并抛出 AbortError', async () => {
  installFetch({ hangAll: true });
  await assert.rejects(fetchWithTimeout('/user-hang', {}, 25), (e) => e && e.name === 'AbortError');
});

// ⑤ 源码契约：关键后台调用点走 bgFetch、用户写路带超时（防回退）
test('⑤ 关键后台调用点走 bgFetch，删 provider 写路带回执/超时', () => {
  const read = (rel) => readFileSync(new URL(`../src/main/resources/web/js/${rel}`, import.meta.url), 'utf8');
  const link = read('linkLayer.js');
  assert.match(link, /import\s+\{\s*bgFetch\s*\}\s+from\s+'\.\/bgFetch\.js'/, 'linkLayer imports bgFetch');
  assert.match(link, /bgFetch\('\/api\/link\/unfurl/, 'linkLayer fetchUnfurl goes through bgFetch');
  assert.match(link, /timeoutMs:\s*20_000/, 'link unfurl has a bounded timeout');

  const quota = read('sidebar/quotaChip.js');
  assert.match(quota, /import\s+\{\s*bgFetch\s*\}\s+from\s+'\.\.\/bgFetch\.js'/);
  assert.match(quota, /bgFetch\(/, 'quota probes go through bgFetch');
  assert.match(quota, /\/api\/provider\/quota[\s\S]{0,400}names/, 'quota probes batch into one names request');

  const chain = read('delegateChainProvider.js');
  assert.match(chain, /import\s+\{\s*bgFetch\s*\}\s+from\s+'\.\/bgFetch\.js'/);
  assert.match(chain, /const MAX_INFLIGHT = 2\b/, 'chain detail fan-out is capped at 2');
  assert.match(chain, /bgFetch\(url,[\s\S]{0,120}timeoutMs:\s*45_000/, 'chain mirror fetch has a bounded timeout');

  const md = read('viewers/markdown.js');
  assert.match(md, /import\s+\{\s*bgFetch\s*\}\s+from\s+'\.\.\/bgFetch\.js'/);
  assert.match(md, /bgFetch\(\s*'\/api\/wiki\/graph'/, 'wiki graph cold build goes through bgFetch');

  const panel = read('sidebar/providerPanel.js');
  assert.match(panel, /flushConfigToServerWithAck/, 'provider panel waits for a WS ack with timeout');
  assert.match(panel, /fetchWithTimeout\(/, 'provider panel user fetches are bounded');
  const ui = read('sidebar/providersUi.js');
  assert.match(ui, /export function flushConfigToServerWithAck/, 'flushConfigToServerWithAck is exported');

  const ws = read('sidebar/webSearchSettings.js');
  assert.match(ws, /import\s+\{\s*fetchWithTimeout\s*\}\s+from\s+'\.\.\/bgFetch\.js'/);
  const mp = read('modelPanel.js');
  assert.match(mp, /import\s+\{\s*fetchWithTimeout\s*\}\s+from\s+'\.\/bgFetch\.js'/);
});
