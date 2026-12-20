// scripts/tests/session-open-instant.test.mjs — 「点开即见」批 1 行为单测（2026-12-19）。
//
// 覆盖验收项：
//   ① 首屏占位渲染：用会话列表摘要（lastPreview）立刻产出占位载荷 + 占位行 DOM；
//   ② 最近一屏本地缓存：同步先出缓存 / 账号切换收敛 / 按预算裁尾落盘 / 对齐帧收敛；
//   ③ 开关关闭回退旧行为：features.sessionOpenInstant=false 或 window 缝=false 时
//      不产占位（mode=legacy），由既有空线程 + 顶部 .history-loader 承担。
//
// 纯决策助手（chat/sessionOpenInstant.js）直接 import；缓存模块按真实源码 import，
// 仅桩最小的浏览器存储（localStorage/window），不触网、不起浏览器、不写业务数据。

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

const instant = await import(INSTANT_URL);
const fmMsg = await import(FM_MSG_URL);

let cacheSeq = 0;
/** 模拟「整页刷新」：新模块实例（内存 LRU 为空）共享同一 localStorage 底座。 */
async function freshCache() {
  cacheSeq += 1;
  return import(`${CACHE_URL}?case=${cacheSeq}`);
}

function resetStorageAndAccount(acct) {
  localStorageStub.clear();
  fmMsg.setCacheAccount(acct);
}

// ── ① 首屏占位：载荷与渲染 ──────────────────────────────────────────────
test('placeholder: list summary (lastPreview) yields a last-message placeholder', () => {
  const meta = { id: 'bot-sess-1', lastPreview: '  最后一条   摘要\n文本  ', lastMessageAt: 1797000000000 };
  const p = instant.buildLastMessagePlaceholder(meta);
  assert.ok(p);
  assert.equal(p.sessionId, 'bot-sess-1');
  assert.equal(p.text, '最后一条 摘要 文本');
  assert.equal(p.ts, 1797000000000);
});

test('placeholder: no summary / no id returns null; long text is capped', () => {
  assert.equal(instant.buildLastMessagePlaceholder({ id: 's1' }), null);
  assert.equal(instant.buildLastMessagePlaceholder({ id: 's1', lastPreview: '   ' }), null);
  assert.equal(instant.buildLastMessagePlaceholder({ lastPreview: 'x' }), null);
  const long = 'a'.repeat(instant.INSTANT_PLACEHOLDER_TEXT_CAP + 50);
  const p = instant.buildLastMessagePlaceholder({ id: 's1', lastPreview: long });
  assert.equal(p.text.length, instant.INSTANT_PLACEHOLDER_TEXT_CAP + 1);
  assert.ok(p.text.endsWith('…'));
});

test('placeholder: renderInstantPlaceholder builds row/bubble/text with marker + text', () => {
  function makeEl(tag) {
    return {
      tag,
      className: '',
      attrs: {},
      children: [],
      textContent: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      appendChild(child) { this.children.push(child); return child; },
    };
  }
  const doc = { createElement: (tag) => makeEl(tag) };
  const chat = makeEl('div');
  const row = instant.renderInstantPlaceholder(chat, { sessionId: 's1', text: '最后一条摘要' }, doc);
  assert.equal(chat.children.length, 1);
  assert.equal(row, chat.children[0]);
  assert.match(row.className, /session-open-placeholder/);
  assert.equal(row.attrs['data-session-open-placeholder'], '1');
  assert.equal(row.attrs['data-session-id'], 's1');
  const bubble = row.children[0];
  assert.equal(bubble.children[0].textContent, '最后一条摘要');
});

// ── ③ 开关：默认开；关闭回退旧行为 ──────────────────────────────────────
test('switch: default ON; explicit config/window false falls back to legacy (no placeholder)', () => {
  assert.equal(instant.isSessionOpenInstantEnabled({}), true);
  assert.equal(instant.isSessionOpenInstantEnabled({ features: {} }), true);
  assert.equal(instant.isSessionOpenInstantEnabled({ features: { sessionOpenInstant: false } }), false);
  assert.equal(instant.isSessionOpenInstantEnabled({ features: { sessionOpenInstant: true } }), true);
  assert.equal(instant.isSessionOpenInstantEnabled({}, { __NF_SESSION_OPEN_INSTANT__: false }), false);

  const meta = { id: 's1', lastPreview: '摘要' };
  const on = instant.planSessionOpen({ sessionId: 's1', meta, hasCache: false, pending: false, enabled: true });
  assert.equal(on.mode, 'placeholder');
  assert.equal(on.placeholder.text, '摘要');

  const off = instant.planSessionOpen({ sessionId: 's1', meta, hasCache: false, pending: false, enabled: false });
  assert.equal(off.mode, 'legacy');
  assert.equal(off.placeholder, null);

  // 缓存命中优先出缓存（不挂占位）；新会话不挂占位；空摘要走旧行为。
  assert.equal(instant.planSessionOpen({ sessionId: 's1', meta, hasCache: true, pending: false, enabled: true }).mode, 'cache');
  assert.equal(instant.planSessionOpen({ sessionId: 's1', meta, hasCache: false, pending: true, enabled: true }).mode, 'pending');
  assert.equal(instant.planSessionOpen({ sessionId: 's1', meta: { id: 's1' }, hasCache: false, pending: false, enabled: true }).mode, 'legacy');
});

// ── ② 缓存：纯助手（裁尾 / 账号 / 收敛）──────────────────────────────────
test('trimTailToBudget keeps newest messages within budget and advances offset', () => {
  const msgs = [
    { text: 'old-huge' },
    { text: 'mid' },
    { text: 'last' },
  ];
  const measure = (m) => m.text.length + 1;
  const kept = instant.trimTailToBudget(msgs, 10, 12, measure);
  assert.deepEqual(kept.messages.map((m) => m.text), ['mid', 'last']);
  assert.equal(kept.offset, 11);
  // 单条自身超预算 ⇒ 空数组（调用方跳过落盘，不半写损坏快照）。
  const none = instant.trimTailToBudget([{ text: 'x'.repeat(100) }], 0, 10, measure);
  assert.deepEqual(none.messages, []);
});

test('account usability: tag must match current account (legacy no-tag = empty account)', () => {
  const snap = { messages: [1], acct: 'dev|a@x' };
  assert.equal(instant.isSnapshotUsableForAccount(snap, 'dev|a@x'), true);
  assert.equal(instant.isSnapshotUsableForAccount(snap, 'dev|b@x'), false);
  assert.equal(instant.isSnapshotUsableForAccount(snap, ''), false);
  const legacy = { messages: [1] };
  assert.equal(instant.isSnapshotUsableForAccount(legacy, ''), true);
  assert.equal(instant.isSnapshotUsableForAccount(legacy, 'dev|a@x'), false);
  assert.equal(instant.isSnapshotUsableForAccount(null, ''), false);
});

test('classifyHistoryFrameForCache: unchanged keep / appendDelta append / full replace / stale+error ignore', () => {
  const prev = { sessionId: 's1', messages: [1, 2], total: 2, offset: 0 };
  const f = instant.classifyHistoryFrameForCache;
  assert.equal(f(prev, { status: 'ok', unchanged: true }), 'keep');
  assert.equal(f(prev, { status: 'ok', appendDelta: true, messages: [3], total: 3, offset: 2 }), 'append');
  assert.equal(f(null, { status: 'ok', appendDelta: true, messages: [3], total: 3, offset: 2 }), 'ignore');
  assert.equal(f(prev, { status: 'ok', messages: [1, 2], total: 2, offset: 0 }), 'replace');
  assert.equal(f(prev, { status: 'ok', messages: [], total: 0, offset: 0 }), 'replace');
  assert.equal(f(prev, { status: 'ok', messages: [9], total: 10, offset: 0 }), 'ignore'); // 非尾页不回写尾缓存
  assert.equal(f(prev, { status: 'ok', messages: [9], total: 10, offset: 9, requestedBeforeIndex: 10 }), 'ignore');
  assert.equal(f(prev, { status: 'error', ok: false }), 'ignore');
  assert.equal(f(prev, { status: 'ok', messages: [9], total: 10, offset: 8, requestedBeforeIndex: null }), 'ignore');
  assert.equal(f(prev, { status: 'ok', messages: [9], total: 10, offset: 9, requestedBeforeIndex: null }), 'replace');
});

// ── ② 缓存：真实模块行为（先出缓存 / 刷新后同步命中 / 账号收敛 / 覆写与追加）──
test('cache: cache-first hit is synchronous and survives a page reload via localStorage snapshot', async () => {
  resetStorageAndAccount('acct-1');
  const cache = await freshCache();
  cache.setCachedSessionHistory('s1', {
    messages: [{ type: 'user', text: 'A' }, { type: 'ai', text: 'B' }],
    total: 2,
    offset: 0,
    hasMore: false,
    pageFingerprint: { total: 2, last: 2, lastAt: 123 },
  });
  const memHit = cache.getCachedSessionHistory('s1');
  assert.equal(memHit.messages.length, 2);
  assert.equal(memHit.total, 2);

  const reloaded = await freshCache();
  const syncHit = reloaded.getCachedSessionHistory('s1'); // 同步（非 Promise）首屏缓存
  assert.ok(syncHit);
  assert.equal(syncHit.messages[1].text, 'B');
  assert.deepEqual(syncHit.pageFingerprint, { total: 2, last: 2, lastAt: 123 });
});

test('cache: out-of-order/older frames do not overwrite tail; delete/recall full frame replaces; append converges', async () => {
  resetStorageAndAccount('acct-1');
  const cache = await freshCache();
  cache.setCachedSessionHistory('s2', {
    messages: [{ type: 'user', text: 'm1' }, { type: 'ai', text: 'm2' }],
    total: 2, offset: 0, hasMore: false,
  });
  // 乱序/旧页帧：classify=ignore ⇒ 调用方不动缓存。
  const olderFrame = { status: 'ok', messages: [{ type: 'user', text: 'old' }], total: 5, offset: 2, requestedBeforeIndex: 2 };
  assert.equal(instant.classifyHistoryFrameForCache(cache.getCachedSessionHistory('s2'), olderFrame), 'ignore');
  assert.equal(cache.getCachedSessionHistory('s2').messages.length, 2);
  // 追加（appendDelta）：尾接且 total 前进。
  const appended = cache.appendCachedSessionHistory('s2', [{ type: 'ai', text: 'm3' }], 3, { total: 3, last: 3, lastAt: 456 });
  assert.equal(appended.messages.length, 3);
  assert.equal(appended.total, 3);
  assert.deepEqual(appended.pageFingerprint, { total: 3, last: 3, lastAt: 456 });
  // 删除/撤回（全量帧，含更短的替换）：整替缓存，不残留旧条目。
  cache.setCachedSessionHistory('s2', {
    messages: [{ type: 'user', text: 'm1-edited' }],
    total: 1, offset: 0, hasMore: false,
  });
  const replaced = cache.getCachedSessionHistory('s2');
  assert.equal(replaced.messages.length, 1);
  assert.equal(replaced.messages[0].text, 'm1-edited');
  assert.equal(replaced.total, 1);
});

test('cache: account switch is a partition boundary (no cross-account reads, foreign entries purged on write)', async () => {
  resetStorageAndAccount('dev|a@example.com');
  const cacheA = await freshCache();
  cacheA.setCachedSessionHistory('sa', { messages: [{ type: 'user', text: 'acct-A-secret' }], total: 1, offset: 0, hasMore: false });
  assert.ok(cacheA.getCachedSessionHistory('sa'));

  // 切账号 B：新模块实例（模拟刷新后仍读到同 localStorage 底座）不得读到 A 的条目。
  fmMsg.setCacheAccount('dev|b@example.com');
  const cacheB = await freshCache();
  assert.equal(cacheB.getCachedSessionHistory('sa'), null);
  cacheB.setCachedSessionHistory('sb', { messages: [{ type: 'user', text: 'acct-B' }], total: 1, offset: 0, hasMore: false });
  assert.ok(cacheB.getCachedSessionHistory('sb'));

  // 切回 A：B 的条目不可见；写入 B 时已顺手清掉 A 的旧条目（不跨账号留存）。
  fmMsg.setCacheAccount('dev|a@example.com');
  const cacheA2 = await freshCache();
  assert.equal(cacheA2.getCachedSessionHistory('sb'), null);
  assert.equal(cacheA2.getCachedSessionHistory('sa'), null);
});

test('cache: oversized entries are trimmed to the recent screen tail instead of skipped', async () => {
  resetStorageAndAccount('acct-trim');
  const huge = { type: 'tool', text: 'H'.repeat(80 * 1024) };
  const last = { type: 'ai', text: '最近一条要留住' };
  const cache = await freshCache();
  cache.setCachedSessionHistory('big', { messages: [huge, last], total: 2, offset: 0, hasMore: false });

  const reloaded = await freshCache();
  const hit = reloaded.getCachedSessionHistory('big');
  assert.ok(hit, 'trimmed tail snapshot must still be persisted');
  assert.equal(hit.messages.length, 1);
  assert.equal(hit.messages[0].text, '最近一条要留住');
  assert.equal(hit.offset, 1);
  assert.equal(hit.hasMore, true);
});
