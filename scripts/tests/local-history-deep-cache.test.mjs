// scripts/tests/local-history-deep-cache.test.mjs — 台账 #5840 批 1 行为单测（2026-12-22）。
//
// 覆盖验收项：
//   ① 持久层加深：IDB 尾窗 25→200 条 / 条目预算 2MB / 60 会话——重启模拟（新模块
//      实例 + 同一 IDB 底座）能从 IDB 命中深窗（localStorage 顶 10 被挤掉后仍命中）；
//   ② 大消息预算裁尾：超 2MB 预算时按条裁尾、至少保留最后一条（尾窗不丢）；
//   ③ 上翻补页落盘：prependCachedSessionHistory 此前纯内存（重启即丢、重进重拉），
//      现补持久化——IDB 行含补页消息、offset 对齐、hasMore 收敛；
//   ④ 账号分区：切换账号后旧账号条目不可用且被顺手清除（绝不跨账号串消息）；
//   ⑤ pickLocalHistoryHit 纯选择器：IDB 优先、lpc 兜底、关闭/空数组不算命中。
//
// 缓存模块按真实源码 import，仅桩最小浏览器存储（localStorage/window/indexedDB），
// 不触网、不起浏览器、不写业务数据。IDB 桩以 queueMicrotask 派发事件（与模块
// 「请求对象创建后同步赋 handler」的用法匹配）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const INSTANT_URL = pathToFileURL(join(ROOT, 'src/main/resources/web/js/chat/sessionOpenInstant.js')).href;
const CACHE_URL = pathToFileURL(join(ROOT, 'src/main/resources/web/js/chat/sessionHistoryCache.js')).href;
const FM_MSG_URL = pathToFileURL(join(ROOT, 'src/main/resources/web/js/fmMessageCache.js')).href;

function makeStorage() {
  /** @type {Map<string, string>} */
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
    _map: store,
  };
}

const localStorageStub = makeStorage();
const sessionStorageStub = makeStorage();
globalThis.localStorage = localStorageStub;
globalThis.sessionStorage = sessionStorageStub;
globalThis.window = {
  localStorage: localStorageStub,
  sessionStorage: sessionStorageStub,
  location: { protocol: 'http:', search: '', href: 'http://127.0.0.1/' },
  history: { replaceState() {} },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
  __NF_DEVICE_ID__: '',
};
globalThis.document = {
  addEventListener() {},
  documentElement: {},
  querySelectorAll: () => [],
  createElement: () => ({}),
};

// ── 最小 IndexedDB 桩（单库单 store；行按 rec.key 存 Map） ──────────────────
const idbRowsByName = new Map(); // dbName -> Map(key -> record)

function makeTx(rows) {
  const doneReq = (result) => {
    const r = { result };
    queueMicrotask(() => {
      try { r.onsuccess && r.onsuccess({ target: r }); } catch { /* stub swallows */ }
    });
    return r;
  };
  return {
    objectStore: () => ({
      put: (rec) => { rows.set(rec.key, rec); return doneReq(undefined); },
      get: (key) => doneReq(rows.get(key)),
      delete: (key) => { rows.delete(key); return doneReq(undefined); },
      clear: () => { rows.clear(); return doneReq(undefined); },
      count: () => doneReq(rows.size),
      index: () => ({
        openCursor: () => {
          const creq = {};
          const sorted = [...rows.values()].sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
          let i = 0;
          const step = () => {
            try {
              if (i >= sorted.length) {
                creq.onsuccess && creq.onsuccess({ target: { result: null } });
                return;
              }
              const rec = sorted[i];
              creq.onsuccess && creq.onsuccess({
                target: {
                  result: {
                    delete: () => { rows.delete(rec.key); },
                    continue: () => { i += 1; queueMicrotask(step); },
                  },
                },
              });
            } catch { /* stub swallows */ }
          };
          queueMicrotask(step);
          return creq;
        },
      }),
    }),
  };
}

globalThis.indexedDB = {
  open(name) {
    const req = { result: null };
    queueMicrotask(() => {
      if (!idbRowsByName.has(name)) idbRowsByName.set(name, new Map());
      const db = {
        objectStoreNames: { contains: () => true },
        transaction: () => makeTx(idbRowsByName.get(name)),
      };
      req.result = db;
      try { req.onupgradeneeded && req.onupgradeneeded({ target: req }); } catch { /* stub */ }
      try { req.onsuccess && req.onsuccess({ target: req }); } catch { /* stub */ }
    });
    return req;
  },
};

/** 让 IDB 微任务链（open→put→count→cursor）全部落定。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const instant = await import(INSTANT_URL);
const fmMsg = await import(FM_MSG_URL);

let cacheSeq = 0;
/** 模拟「整页重启」：新模块实例（内存 LRU 为空）共享同一 localStorage + IDB 底座。 */
async function freshCache() {
  cacheSeq += 1;
  return import(`${CACHE_URL}?case=${cacheSeq}`);
}

function mkMsgs(n, startId = 0) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ i: startId + i, role: i % 2 ? 'user' : 'assistant', text: `m-${startId + i}` });
  return out;
}

/** 从 IDB 桩里按 sessionId 找行（nfSessionHistIdbV1 单库）。 */
function idbRowBySessionId(sessionId) {
  for (const rows of idbRowsByName.values()) {
    for (const rec of rows.values()) {
      if (rec && rec.sessionId === sessionId) return rec;
    }
  }
  return null;
}

test('deep persist: 260-msg session keeps a 200-msg tail in IDB (restart simulation hits it)', async () => {
  localStorageStub.clear();
  fmMsg.setCacheAccount('a1');
  const cache = await freshCache();
  cache.setCachedSessionHistory('s-deep', {
    messages: mkMsgs(260),
    total: 260,
    offset: 0,
    hasMore: false,
    pageFingerprint: { v: 260 },
  });
  // 挤掉 localStorage 顶 10 同步快照里的 s-deep（IDB 上限 60，不受影响）
  for (let i = 0; i < 11; i++) {
    cache.setCachedSessionHistory(`filler-${i}`, { messages: mkMsgs(1, i), total: 1, offset: 0, hasMore: false });
  }
  await settle();

  const fresh = await freshCache();
  const hit = await fresh.getCachedSessionHistoryAsync('s-deep');
  assert.ok(hit, 'restart: deep tail must be served from IDB after localStorage eviction');
  assert.equal(hit.messages.length, 200);
  assert.equal(hit.offset, 60);
  assert.equal(hit.total, 260);
  assert.deepEqual(hit.pageFingerprint, { v: 260 });
  assert.equal(hit.messages[0].i, 60, 'oldest retained = #60 (head trimmed)');
  assert.equal(hit.messages[199].i, 259, 'newest retained = last message');
});

test('budget guard: oversized messages trim by bytes but always keep the newest tail', async () => {
  localStorageStub.clear();
  fmMsg.setCacheAccount('a1');
  const cache = await freshCache();
  const big = [];
  for (let i = 0; i < 200; i++) big.push({ i, role: 'assistant', text: 'x'.repeat(20 * 1024) }); // ~20KB × 200 ≈ 4MB
  cache.setCachedSessionHistory('s-big', { messages: big, total: 200, offset: 0, hasMore: false, pageFingerprint: { v: 200 } });
  await settle();

  const row = idbRowBySessionId('s-big');
  assert.ok(row, 'big session must still persist (trimmed), never skipped whole');
  assert.ok(row.messages.length < 200, 'budget must trim below 200 entries');
  assert.ok(row.messages.length >= 1, 'at least the last message survives');
  assert.equal(row.messages[row.messages.length - 1].i, 199, 'tail (newest) preserved');
});

test('prepend persists: scroll-up older pages survive restart with aligned offset/hasMore', async () => {
  localStorageStub.clear();
  fmMsg.setCacheAccount('a1');
  const cache = await freshCache();
  cache.setCachedSessionHistory('s2', {
    messages: mkMsgs(80, 40),
    total: 120,
    offset: 40,
    hasMore: true,
    pageFingerprint: { v: 120 },
  });
  await settle();

  // 重启：新实例从本地层取回（localStorage 50 尾条）进内存，再上翻补 40 条旧页
  const fresh = await freshCache();
  const hit = await fresh.getCachedSessionHistoryAsync('s2');
  assert.ok(hit && hit.messages.length === 50, 'restart first serve = localStorage 50-tail');
  fresh.prependCachedSessionHistory('s2', mkMsgs(40, 0), 0, false);
  await settle();

  const row = idbRowBySessionId('s2');
  assert.ok(row, 'prepend must persist to IDB');
  assert.equal(row.messages.length, 90, '90 = 40 prepended older + 50 cached tail');
  assert.equal(row.offset, 0);
  assert.equal(row.hasMore, false);
  assert.equal(row.messages[0].i, 0, 'oldest prepended message present');

  // 再重启（localStorage 被清）：IDB 深窗独立可服务
  localStorageStub.clear();
  const fresh2 = await freshCache();
  const hit2 = await fresh2.getCachedSessionHistoryAsync('s2');
  assert.ok(hit2 && hit2.messages.length === 90, 'IDB layer serves the deep tail alone');
  assert.equal(hit2.offset, 0);
  assert.equal(hit2.hasMore, false);
});

test('account partition: entries of another account are unusable and cleaned up on read', async () => {
  localStorageStub.clear();
  fmMsg.setCacheAccount('a1');
  const cache = await freshCache();
  cache.setCachedSessionHistory('s-acct', { messages: mkMsgs(3), total: 3, offset: 0, hasMore: false });
  await settle();
  assert.ok(idbRowBySessionId('s-acct'), 'row exists under acct a1');

  fmMsg.setCacheAccount('b2');
  const fresh = await freshCache();
  const hit = await fresh.getCachedSessionHistoryAsync('s-acct');
  assert.equal(hit, null, 'another account must not see the entry');
  await settle();
  assert.ok(!idbRowBySessionId('s-acct'), 'mismatched row is cleaned up on read');
});

test('prepend on unknown session is a no-op (no crash, no phantom rows)', async () => {
  localStorageStub.clear();
  fmMsg.setCacheAccount('a1');
  const cache = await freshCache();
  assert.doesNotThrow(() => cache.prependCachedSessionHistory('ghost', mkMsgs(5), 0, false));
  await settle();
  assert.equal(idbRowBySessionId('ghost'), null);
});

test('pickLocalHistoryHit: IDB first, lpc fallback, disabled/empty never wins', () => {
  const idbHit = { messages: mkMsgs(3), pageFingerprint: { v: 1 } };
  const lpcHit = { messages: mkMsgs(2), pageFingerprint: { v: 2 } };
  assert.equal(instant.pickLocalHistoryHit({ idbHit, lpcEnabled: true, lpcHit }), idbHit);
  assert.equal(instant.pickLocalHistoryHit({ lpcEnabled: true, lpcHit }), lpcHit);
  assert.equal(instant.pickLocalHistoryHit({ lpcEnabled: false, lpcHit }), null);
  // IDB 空数组不算命中 ⇒ 落到有效的 lpc 兜底（优先链继续，不是直接放弃）
  assert.equal(instant.pickLocalHistoryHit({ idbHit: { messages: [] }, lpcEnabled: true, lpcHit }), lpcHit);
  assert.equal(instant.pickLocalHistoryHit({ idbHit, lpcEnabled: true, lpcHit: { messages: [] } }), idbHit);
  assert.equal(instant.pickLocalHistoryHit(null), null);
  assert.equal(instant.pickLocalHistoryHit({}), null);
});
